// A ride: joins the sensors (live phone sensors or the simulated demo feed) to
// the engines (crash model, hard-brake detector, speed nudges, camera TTC) and to
// the hub's state machine. Live and demo rides use exactly the same code path;
// only the source of the samples and the clock differ.

import { Hub } from "./hub.js";
import { store } from "./store.js";
import * as voice from "./voice.js";
import { buildSos, deliver, queue, flushOutbox } from "./sos.js";
import { detectServer, postRide } from "./api.js";
import { batteryPercent } from "./live.js";

/** Seconds since start; a demo clock can run faster and pause. */
export class Clock {
  constructor(speed = 1) {
    this.speed = speed;
    this._wall0 = performance.now();
    this._sim0 = 0;
    this.paused = false;
  }
  now() {
    if (this.paused) return this._sim0;
    return this._sim0 + ((performance.now() - this._wall0) / 1000) * this.speed;
  }
  pause() {
    if (!this.paused) { this._sim0 = this.now(); this.paused = true; }
  }
  resume() {
    if (this.paused) { this._wall0 = performance.now(); this.paused = false; }
  }
  setSpeed(s) {
    this._sim0 = this.now();
    this._wall0 = performance.now();
    this.speed = s;
  }
}

/** The live clock is the performance clock, the same one devicemotion samples use. */
export class LiveClock {
  constructor() { this.speed = 1; this.paused = false; }
  now() { return performance.now() / 1000; }
  pause() {}
  resume() {}
  setSpeed() {}
}

const CAMERA_CARD_S = 7; // how long the vehicle-closing card stays up (clock seconds)
const NUDGE_CARD_S = 12;
const RIDE_SAMPLE_GAP_S = 0.9;

function distToSegmentM(lat, lon, a, b) {
  // flat-earth metres around the point; fine over a few km
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  const ax = (a[1] - lon) * kx, ay = (a[0] - lat) * ky, bx = (b[1] - lon) * kx, by = (b[0] - lat) * ky;
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let u = L2 ? -(ax * dx + ay * dy) / L2 : 0;
  u = Math.max(0, Math.min(1, u));
  const px = ax + u * dx, py = ay + u * dy;
  return { d: Math.hypot(px, py), lat: lat + py / ky, lon: lon + px / kx };
}

export class Ride {
  /**
   * @param {object} o
   * @param {"live"|"demo"} o.mode
   * @param {object} o.eng          engine adapter
   * @param {object} o.clock        Clock or LiveClock
   * @param {object|null} o.hotspots hotspots.json shape
   * @param {Array} o.hospitals
   * @param {object|null} o.city
   * @param {object|null} o.route   demo_route.json (demo only)
   */
  constructor({ mode, eng, clock, hotspots, hospitals, city, route }) {
    this.mode = mode;
    this.eng = eng;
    this.clock = clock;
    this.hotspots = hotspots;
    this.hospitals = hospitals || [];
    this.city = city;
    this.route = route;
    this.hub = new Hub({ windowS: mode === "demo" ? 20 : store.settings.cancelS });
    this.startedAt = Date.now() / 1000;
    this.timeline = [];
    this._listeners = new Set();

    this.crash = null;
    this.brake = eng.newBrake();
    this.nudge = hotspots && hotspots.hotspots ? eng.newNudge(hotspots.hotspots) : null;
    this.ttc = null;
    this._ttcEvents = 0;

    this.speedKmh = 0;
    this.fix = null;
    this.path = []; // positions for the map
    this.track = []; // 1 Hz samples for the optional ride upload
    this.nearMisses = [];
    this.motionWall = 0;
    this.motionCount = 0;
    this.gpsWall = 0;
    this.signal = mode === "live" ? navigator.onLine !== false : true;
    this.deadZone = null; // {inZone, distM}
    this.cameraAlert = null;
    this.nudgeShown = null;
    this.sos = null;
    this.sosPhase = null; // sending | queued | manual | sent
    this.delivery = null;
    this._check = null;
    this._retryAt = 0;
    this.relay = null;

    if (route && route.samples) this._prepRoute(route.samples);

    this.hub.on((ev) => this._onHub(ev));
    this._onOnline = () => this._signalChange();
    if (mode === "live") {
      window.addEventListener("online", this._onOnline);
      window.addEventListener("offline", this._onOnline);
    }
  }

  // ---- plumbing ---------------------------------------------------------------------------
  on(cb) {
    this._listeners.add(cb);
    return () => this._listeners.delete(cb);
  }
  _emit(kind, detail = {}) {
    const item = { t: Math.round(this.clock.now() * 100) / 100, wall: Date.now(), kind, ...detail };
    this.timeline.push(item);
    for (const cb of this._listeners) {
      try { cb(kind, detail, this); } catch (e) { console.error(e); }
    }
  }
  now() {
    return this.clock.now();
  }
  get lang() {
    return store.settings.voiceLang;
  }

  setForest(forest, fastForest = null) {
    if (this.crash || !forest) return;
    this.forest = forest;
    this.fastForest = fastForest;
    if (Number.isFinite(forest.threshold)) this.hub.crashThreshold = forest.threshold;
    this.crash = this.eng.newCrashWatch(forest, (d) => this._onDecision(d), fastForest);
  }

  // ---- inputs -----------------------------------------------------------------------------
  /** Motion sample in g and deg/s; t on the same clock as pushSpeed. */
  motion(t, ax, ay, az, gx, gy, gz) {
    this.motionWall = performance.now();
    this.motionCount++;
    if (this.crash) this.crash.pushMotion(t, ax, ay, az, gx, gy, gz);
  }

  /** Speed for the crash model; display=true also updates the speed panel. */
  speed(t, kmh, { display = false } = {}) {
    if (this.crash) this.crash.pushSpeed(t, kmh);
    if (display) this._setSpeed(kmh);
  }

  _setSpeed(kmh) {
    const v = Math.max(0, kmh);
    if (Math.round(v) !== Math.round(this.speedKmh)) {
      this.speedKmh = v;
      this._emit("speed", { kmh: v });
    } else this.speedKmh = v;
  }

  /**
   * A GPS fix {t, tMono?, lat, lon, speed_mps, heading_deg, accuracy, signal?}.
   * t: seconds for the hard-brake detector; tMono: clock time for the crash model.
   */
  gps(fix, { pushSpeed = true, index = null, display = true } = {}) {
    this.gpsWall = performance.now();
    this.fix = fix;
    const kmh = (fix.speed_mps || 0) * 3.6;
    if (display) this._setSpeed(kmh);
    if (pushSpeed && this.crash) this.crash.pushSpeed(fix.tMono ?? fix.t, kmh);
    const last = this.path[this.path.length - 1];
    if (!last || Math.abs(last[0] - fix.lat) + Math.abs(last[1] - fix.lon) > 2e-6) this.path.push([fix.lat, fix.lon]);
    if (this.path.length > 4000) this.path.splice(0, this.path.length - 4000);

    const tUnix = this.mode === "demo" ? this.startedAt + fix.t : fix.t;
    const lastT = this.track.length ? this.track[this.track.length - 1].t : -1e9;
    if (tUnix - lastT >= RIDE_SAMPLE_GAP_S) {
      this.track.push({ t: Math.round(tUnix * 10) / 10, lat: +fix.lat.toFixed(6), lon: +fix.lon.toFixed(6), speed_mps: +(fix.speed_mps || 0).toFixed(2) });
    }

    if (this.mode === "demo" && "signal" in fix) {
      if (fix.signal !== this.signal) {
        this.signal = fix.signal;
        this._emit(fix.signal ? "signal_back" : "signal_lost", {});
      }
    }
    this.deadZone = this.mode === "demo" ? this._deadZoneFromRoute(index) : this._deadZoneFromCity(fix);

    if (this.hub.state !== "RIDING") return;
    // near-miss: hard brakes (kept on this phone)
    const hb = this.brake.push({ t: tUnix, lat: fix.lat, lon: fix.lon, speed_mps: fix.speed_mps || 0 });
    if (hb) {
      const ev = { ...hb, at: Date.now() / 1000, demo: this.mode === "demo" };
      this.nearMisses.push(ev);
      if (this.mode === "live") store.logNearMiss(ev);
      this._emit("hard_brake", { event: ev });
    }
    // speed nudges near hotspots
    if (this.nudge && store.settings.nudges) {
      const n = this.nudge.update({ t: tUnix, lat: fix.lat, lon: fix.lon, speed_mps: fix.speed_mps || 0, heading_deg: fix.heading_deg });
      if (n) {
        this.nudgeShown = { ...n, at: this.now() };
        this._emit("nudge", { hotspot_id: n.hotspot && n.hotspot.id, distance_m: Math.round(n.distance_m), target_kmh: n.target_kmh });
        voice.speak("nudge", { lang: this.lang, vars: { kmh: n.target_kmh } });
      }
    }
  }

  /** Detections for one camera frame (demo feed): [{t, trackId, x1, y1, x2, y2, score, cls}] */
  cameraFrame(dets, { frameW = 1280, frameH = 720 } = {}) {
    if (!store.settings.cameraAlerts) return;
    if (!this.ttc) this.ttc = this.eng.newTTC({ frameW, frameH });
    const alerts = this.ttc.update(dets) || [];
    const evs = this.ttc.events || [];
    for (; this._ttcEvents < evs.length; this._ttcEvents++) {
      const e = evs[this._ttcEvents];
      if (e.event === "camera_alerts_paused") this.cameraPaused();
    }
    for (const a of alerts) this.cameraAlertIn({ t: a.t, ttc_s: a.ttc_s, trackId: a.trackId ?? a.track_id });
  }

  /** A vehicle-closing alert (from the demo TTC feed or the live camera module). */
  cameraAlertIn(a) {
    const t = this.now();
    if (this.hub.onCameraAlert(t, a.ttc_s)) {
      this.cameraAlert = { ttc_s: a.ttc_s, trackId: a.trackId, at: t };
      this._emit("camera_alert", { ttc_s: a.ttc_s });
    }
  }

  cameraPaused() {
    this.hub.onCameraPaused(this.now());
    this._emit("camera_paused", {});
  }

  // ---- crash decisions --------------------------------------------------------------------
  _onDecision(d) {
    const t = this.now();
    const stage = d.stage === "early" ? "early" : "final";
    this._emit("decision", { stage, probability: d.probability, severity: d.severity, isCrash: !!d.isCrash, withdrawn: !!d.withdrawn, latencyMs: d.latencyMs, tPeak: d.tPeak, tDecided: d.tDecided });
    const r = this.hub.onDecision(t, { ...d, stage });
    if (r === "no_crash") this._emit("bump_ignored", { probability: d.probability });
    else if (r === "withdrawn") this._emit("check_withdrawn", { probability: d.probability });
    else if (r === "confirmed") this._emit("crash_confirmed", { probability: d.probability, severity: d.severity });
  }

  // ---- hub events -> voice, SOS --------------------------------------------------------------
  _onHub(ev) {
    if (ev.kind === "state") {
      this._emit("state", { from: ev.from, to: ev.to });
      if (ev.from === "CHECKING") this._stopCheckIO();
      if (ev.to === "CHECKING") this._startCheckIO();
    } else if (ev.kind === "helmet_audio") {
      if (ev.prompt === "vehicle_ahead") voice.speak("vehicle_ahead", { lang: this.lang });
      else if (ev.prompt === "camera_paused") voice.speak("camera_paused", { lang: this.lang, interrupt: false });
      else if (ev.prompt === "cancelled") voice.speak("cancelled", { lang: this.lang });
      else if (ev.prompt === "sos_sent") voice.speak("sos_sent", { lang: this.lang });
    } else if (ev.kind === "cancelled_by_rider") {
      this._emit("cancelled", { how: ev.how });
    } else if (ev.kind === "check_withdrawn") {
      voice.stopSpeaking();
    } else if (ev.kind === "sos_triggered") {
      this._buildAndSend(ev.t);
    } else if (ev.kind === "sos_sent") {
      this.sosPhase = "sent";
      this._emit("sos_sent", { route: ev.route });
      voice.speak("delivered", { lang: this.lang, interrupt: false });
    } else if (ev.kind === "sos_queued_relay") {
      this.sosPhase = "queued";
      this._emit("sos_queued", { reason: ev.reason });
    } else if (ev.kind === "sos_manual") {
      this.sosPhase = "manual";
      this._emit("sos_manual", { reason: ev.reason });
    } else if (ev.kind === "sos_closed_by_rider") {
      this.sosPhase = null;
      this._emit("sos_closed", { was: ev.was });
    }
  }

  _startCheckIO() {
    const lang = this.lang;
    const io = { listener: null, headset: null, cancelled: false };
    this._check = io;
    voice.vibrate([500, 200, 500, 200, 500]);
    this._emit("check_started", { window_s: this.hub.check.windowS, probability: this.hub.check.probability, severity: this.hub.check.severity });
    io.headset = voice.armHeadsetButton(() => this.riderOkay("headset button"));
    // Listen only after the prompt ends, so the phone does not hear itself say "I am okay".
    voice.speak("check", { lang, vars: { s: Math.round(this.hub.check.windowS) } }).then(() => {
      if (io.cancelled || this.hub.state !== "CHECKING") return;
      io.listener = voice.listenForOkay({
        lang,
        onOkay: (tr) => this.riderOkay(`voice: "${tr}"`),
        onState: (s) => this._emit("voice_listen", { state: s }),
      });
    });
  }

  _stopCheckIO() {
    const io = this._check;
    if (!io) return;
    io.cancelled = true;
    try { io.listener && io.listener.stop(); } catch { /* ignore */ }
    try { io.headset && io.headset.stop(); } catch { /* ignore */ }
    this._check = null;
  }

  riderOkay(how = "screen") {
    return this.hub.onRiderResponse(this.now(), how);
  }

  sendHelpNow() {
    return this.hub.requestHelp(this.now());
  }

  /** "I'm okay, cancel SOS" or closing the emergency screen. */
  closeSos(how = "screen") {
    if (this.sos && this.mode === "live") store.outboxRemove(this.sos.packetHex);
    this.relay = null;
    const ok = this.hub.cancelSos(this.now(), how);
    if (ok) { this.sos = null; this.delivery = null; }
    return ok;
  }

  async _buildAndSend(t) {
    const h = this.hub.sos;
    const loc = this.fix || {};
    const battery = this.mode === "demo" ? 64 : await batteryPercent();
    let sos;
    try {
      sos = buildSos(this.eng, {
        tUnix: Date.now() / 1000, lat: loc.lat, lon: loc.lon, severity: h.severity, probability: h.probability,
        unanswered: h.unanswered, hospitals: this.hospitals, contacts: store.contacts, batteryPct: battery,
        demo: this.mode === "demo",
      });
    } catch (e) {
      console.error("SOS build failed", e);
      this._emit("sos_error", { message: String(e && e.message) });
      this.hub.manual(this.now(), "build failed");
      return;
    }
    sos.impactWall = Date.now() - (this.now() - h.checkStartedAt) * 1000 / Math.max(this.clock.speed || 1, 1e-6);
    sos.reason = h.reason;
    sos.windowS = this.hub.check ? this.hub.check.windowS : this.hub.windowS;
    this.sos = sos;
    const hasSignal = this.mode === "demo" ? this.signal : navigator.onLine !== false;
    this.sosPhase = hasSignal ? "sending" : "queued";
    this._emit("sos_built", { id: sos.id, hospital: sos.hospital && sos.hospital.name, severity: sos.bundle.severity, hasSignal });
    if (!hasSignal && this.mode === "live") queue(sos, "direct");
    this.hub.sosBuilt(this.now(), { lat: sos.bundle.lat, lon: sos.bundle.lon, severity: sos.bundle.severity, hospital: sos.hospital && sos.hospital.hospital_id, packet_hex: sos.packetHex }, { hasSignal });
    if (hasSignal) await this._sendDirect();
  }

  async _sendDirect() {
    const sos = this.sos;
    if (!sos) return;
    const r = await deliver(sos, "direct");
    if (!this.sos || this.sos !== sos) return;
    if (r.ok) {
      this.delivery = { via: "direct", msg_id: r.msg_id, duplicate: r.duplicate, at: Date.now(), server: true };
      this.hub.sent(this.now(), "mobile network", { msg_id: r.msg_id });
    } else if (r.reason === "no-server") {
      if (this.mode === "demo") {
        this.delivery = { via: "direct", at: Date.now(), server: false, simulated: true };
        this.hub.sent(this.now(), "mobile network (simulated)");
      } else {
        this.hub.manual(this.now(), "no server: this page cannot reach 108 by itself");
      }
    } else {
      if (this.mode === "live") queue(sos, "direct");
      this.hub.queued(this.now(), r.reason === "offline" ? "no signal" : "server unreachable");
    }
  }

  /** Live: signal came back (online event) or a periodic retry. */
  async _signalChange() {
    this.signal = navigator.onLine !== false;
    this._emit(this.signal ? "signal_back" : "signal_lost", {});
    if (this.signal && this.hub.state === "QUEUED") await this._retryQueued();
  }

  async _retryQueued() {
    if (this.mode !== "live" || !this.sos || this.hub.state !== "QUEUED") return;
    const mine = this.sos.packetHex;
    const res = await flushOutbox((item, r) => {
      if (item.packet_hex === mine && this.hub.state === "QUEUED") {
        this.delivery = { via: "direct", msg_id: r.msg_id, at: Date.now(), server: true, afterSignal: true };
        this.hub.sent(this.now(), "mobile network, when signal returned", { msg_id: r.msg_id });
      }
    });
    if (res.server === false && this.hub.state === "QUEUED" && navigator.onLine !== false) {
      voice.speak("signal_back", { lang: this.lang });
      this.hub.manual(this.now(), "signal back, no server: call 108 and text contacts");
    }
  }

  /** Demo: a passing app phone carried the SOS out of the dead zone (simulated) and reached signal. */
  async relayDelivered({ delayMin, simulated = true } = {}) {
    if (this.hub.state !== "QUEUED" || !this.sos) return;
    const sos = this.sos;
    const r = await deliver(sos, "relay");
    if (this.sos !== sos || this.hub.state !== "QUEUED") return;
    const deliveredWall = (sos.impactWall || Date.now()) + (delayMin || 0) * 60000;
    this.delivery = { via: "relay", simulated, delayMin, at: deliveredWall, server: !!r.ok, msg_id: r.msg_id, duplicate: r.duplicate };
    this.hub.sent(this.now(), "relayed by a passing app phone", { relay_delay_min: delayMin, simulated, msg_id: r.msg_id });
  }

  /** Called by the UI loop (every ~50 ms). */
  tick() {
    const t = this.now();
    this.hub.tick(t);
    if (this.cameraAlert && t - this.cameraAlert.at > CAMERA_CARD_S) this.cameraAlert = null;
    if (this.nudgeShown && t - this.nudgeShown.at > NUDGE_CARD_S) this.nudgeShown = null;
    if (this.mode === "live" && this.hub.state === "QUEUED" && navigator.onLine !== false && performance.now() > this._retryAt) {
      this._retryAt = performance.now() + 15000;
      this._retryQueued();
    }
  }

  // ---- dead zones ---------------------------------------------------------------------------
  _prepRoute(samples) {
    const n = samples.length;
    this._cum = new Float64Array(n);
    for (let i = 1; i < n; i++) {
      const a = samples[i - 1], b = samples[i];
      this._cum[i] = this._cum[i - 1] + this.eng.haversineM(a.lat, a.lon, b.lat, b.lon);
    }
    this._nextOff = new Int32Array(n).fill(-1);
    let next = -1;
    for (let i = n - 1; i >= 0; i--) {
      if (samples[i].signal === false) next = i;
      this._nextOff[i] = next;
    }
  }

  _deadZoneFromRoute(i) {
    const s = this.route && this.route.samples;
    if (!s || i == null) return null;
    if (s[i].signal === false) return { inZone: true, distM: 0 };
    const j = this._nextOff[i];
    if (j < 0) return null;
    return { inZone: false, distM: this._cum[j] - this._cum[i] };
  }

  _deadZoneFromCity(fix) {
    if (navigator.onLine === false) return { inZone: true, distM: 0, offline: true };
    const zones = (this.city && this.city.dead_zones) || [];
    let best = null;
    for (const z of zones) {
      const c = z.coords || [];
      for (let k = 1; k < c.length; k++) {
        const r = distToSegmentM(fix.lat, fix.lon, c[k - 1], c[k]);
        if (!best || r.d < best.d) best = r;
      }
    }
    if (!best) return null;
    if (best.d < 60) return { inZone: true, distM: 0 };
    if (best.d > 8000) return null;
    if (fix.heading_deg != null && best.d > 300) {
      const b = this.eng.bearingDeg(fix.lat, fix.lon, best.lat, best.lon);
      const diff = Math.abs(((b - fix.heading_deg + 540) % 360) - 180);
      if (diff > 70) return null;
    }
    return { inZone: false, distM: best.d };
  }

  // ---- end ----------------------------------------------------------------------------------
  /** Optional upload of this ride for the near-miss map (only if the rider turned it on). */
  async uploadRide() {
    if (!store.settings.shareRides || this.track.length < 10) return null;
    if (!(await detectServer())) return null;
    try {
      const r = await postRide({ device: store.deviceId(), samples: this.track });
      this._emit("ride_uploaded", { samples: this.track.length, hard_brakes: r && r.hard_brakes });
      return r;
    } catch {
      return null;
    }
  }

  dispose() {
    this._stopCheckIO();
    window.removeEventListener("online", this._onOnline);
    window.removeEventListener("offline", this._onOnline);
    this._listeners.clear();
  }
}
