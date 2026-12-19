// Demo ride: SIMULATED sensor data fed through the same engines as a live ride.
//
//   demo_route.json  1 Hz GPS samples (speed, heading, mobile signal) of a simulated ride
//   demo_sensors.json 100 Hz motion traces (pothole, crash_fall) and camera boxes (15 fps)
//
// Motion runs continuously at 100 Hz: gentle riding vibration, with the pothole
// and the fall traces streamed in at their beats. Camera boxes go through the TTC
// alerter at their beat. After the fall the hub runs its normal check; no answer
// means an SOS in the no-signal stretch, and a passing app phone (simulated)
// carries it out after relay.delay_min, compressed to a few seconds.

const RELAY_COMPRESSED_S = 7; // clock seconds shown for the simulated relay wait
const FF = 10; // fast-forward factor between events (labelled in the demo badge)

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function asTrace(tr) {
  const acc = tr.acc, gyro = tr.gyro, spd = tr.speed_kmh || [];
  return { n: acc.length, acc, gyro, spd };
}

export class DemoPlayer {
  constructor({ ride, route, sensors, fastForward = true, baseSpeed = 1 }) {
    this.ride = ride;
    this.ff = fastForward;
    this.baseSpeed = baseSpeed;
    this.ffActive = false;
    this.clock = ride.clock;
    this.samples = route.samples;
    this.beats = route.beats || {};
    this.sensors = sensors;
    this.fs = sensors.fs || 100;
    this.i = 0;
    this.m = 0; // motion sample counter
    this.camI = 0;
    this.rand = mulberry32(2027);
    const cam = sensors.camera || {};
    this.cam = { fps: cam.fps || 15, w: cam.frame_w || 1280, h: cam.frame_h || 720, frames: cam.frames || [] };
    const tr = sensors.traces || {};
    this.windows = [];
    if (tr.pothole && this.beats.pothole_t != null) this.windows.push({ name: "pothole", t0: this.beats.pothole_t, ...asTrace(tr.pothole) });
    if (tr.crash_fall && this.beats.fall_t != null) this.windows.push({ name: "fall", t0: this.beats.fall_t, ...asTrace(tr.crash_fall) });
    const ref = tr.pothole || tr.crash_fall;
    this.base = ref ? { acc: ref.acc[0], gyro: ref.gyro[0] } : { acc: [0, 0, 1], gyro: [0, 0, 0] };
    this.relayDelayMin = (sensors.relay && sensors.relay.delay_min) || 22.6;
    this.relayAt = null;
    this.end = this.samples.length ? this.samples[this.samples.length - 1].t : 0;
    this.finished = false;
    // Stretches with something to see run at the chosen speed; quiet riding in between is fast-forwarded.
    const b = this.beats, busy = [];
    if (b.hard_brake_t != null) busy.push([b.hard_brake_t - 40, b.hard_brake_t + 8]);
    if (b.camera_t != null) busy.push([b.camera_t - 6, b.camera_t + 12]);
    if (b.pothole_t != null) busy.push([b.pothole_t - 4, b.pothole_t + 12]);
    if (b.signal_lost_t != null) busy.push([b.signal_lost_t - 18, b.signal_lost_t + 6]);
    if (b.fall_t != null) busy.push([b.fall_t - 5, Infinity]);
    this.busy = busy;
  }

  _quiet(T) {
    if (this.ride.hub.state !== "RIDING" || T < 3) return false;
    for (const [a, z] of this.busy) if (T >= a && T <= z) return false;
    return true;
  }

  _applySpeed() {
    const want = this.baseSpeed * (this.ffActive ? FF : 1);
    if (this.clock.speed !== want) this.clock.setSpeed(want);
  }

  setBaseSpeed(s) {
    this.baseSpeed = s;
    this._applySpeed();
  }

  _windowAt(t) {
    for (const w of this.windows) {
      const k = Math.round((t - w.t0) * this.fs);
      if (k >= 0 && k < w.n) return { w, k };
    }
    return null;
  }

  tick() {
    let T = this.clock.now();
    const ride = this.ride;
    if (this.ff) {
      const q = this._quiet(T);
      if (q !== this.ffActive) { this.ffActive = q; this._applySpeed(); }
    }
    T = this.clock.now();
    // 1) GPS at 1 Hz (route samples)
    while (this.i < this.samples.length && this.samples[this.i].t <= T) {
      const s = this.samples[this.i];
      const inTrace = !!this._windowAt(s.t);
      ride.gps({ t: s.t, lat: s.lat, lon: s.lon, speed_mps: s.speed_mps, heading_deg: s.heading_deg, accuracy: 4, signal: s.signal !== false },
        { pushSpeed: !inTrace, display: !inTrace, index: this.i });
      this.i++;
    }
    // 2) motion at 100 Hz up to now
    let n = 0;
    const tEnd = Math.min(T, this.end + 4);
    while (this.m / this.fs <= tEnd && n < 40000) {
      const t = this.m / this.fs;
      const hit = this._windowAt(t);
      if (hit) {
        const { w, k } = hit;
        const a = w.acc[k], g = w.gyro[k];
        ride.motion(t, a[0], a[1], a[2], g[0], g[1], g[2]);
        if (w.spd.length) ride.speed(t, w.spd[Math.min(k, w.spd.length - 1)], { display: w.name === "fall" });
      } else if (t < (this.beats.fall_t ?? Infinity)) {
        // riding vibration around the phone's resting orientation (simulated)
        const r = this.rand, b = this.base;
        ride.motion(t, b.acc[0] + (r() - 0.5) * 0.08, b.acc[1] + (r() - 0.5) * 0.08, b.acc[2] + (r() - 0.5) * 0.12,
          b.gyro[0] + (r() - 0.5) * 3, b.gyro[1] + (r() - 0.5) * 3, b.gyro[2] + (r() - 0.5) * 3);
      } else {
        // after the fall: the phone lies still on the road
        const w = this.windows.find((x) => x.name === "fall");
        const a = w ? w.acc[w.n - 1] : this.base.acc, g = w ? w.gyro[w.n - 1] : [0, 0, 0];
        ride.motion(t, a[0], a[1], a[2], g[0], g[1], g[2]);
      }
      this.m++;
      n++;
    }
    // 3) camera boxes through the TTC alerter (15 fps)
    const camT = this.beats.camera_t;
    if (camT != null) {
      const F = this.cam.frames;
      while (this.camI < F.length) {
        const fr = F[this.camI] || [];
        const ft = fr.length && fr[0].t != null ? fr[0].t : this.camI / this.cam.fps;
        if (camT + ft > T) break;
        ride.cameraFrame(fr.map((d) => ({ ...d, t: camT + (d.t != null ? d.t : ft), trackId: d.trackId ?? d.track_id })), { frameW: this.cam.w, frameH: this.cam.h });
        this.camI++;
      }
    }
    // 4) simulated relay: a passing RideSaathi phone picks the SOS up and reaches signal
    if (ride.hub.state === "QUEUED") {
      if (this.relayAt == null) this.relayAt = T + RELAY_COMPRESSED_S;
      else if (T >= this.relayAt && !this._relaying) {
        this._relaying = true;
        ride.relayDelivered({ delayMin: this.relayDelayMin, simulated: true }).finally(() => { this._relaying = false; });
      }
    } else if (ride.hub.state === "RIDING") {
      this.relayAt = null;
    }
    if (!this.finished && (ride.hub.state === "SENT" || (T > this.end + 2 && ride.hub.state === "RIDING"))) this.finished = true;
  }

  /** 0..1 through the relay wait (for the progress line on the relay screen). */
  relayProgress() {
    if (this.relayAt == null) return 0;
    return Math.max(0, Math.min(1, 1 - (this.relayAt - this.clock.now()) / RELAY_COMPRESSED_S));
  }
}
