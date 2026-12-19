// RideSaathi rider app: boot, screens, settings and the wiring between a ride
// (live sensors or the simulated demo) and the UI. The markup of every screen is
// static in index.html, so the first paint needs no JavaScript; this module fills
// in real state and loads the crash model after the first frame.

import { store } from "./store.js";
import { detectServer, loadData, loadHotspots } from "./api.js";
import * as voice from "./voice.js";
import * as live from "./live.js";
import { $, $$, esc, setText, setHidden, setClass, fmtClock, fmtDist, fmtRatio, haversineM, afterPaint, toast, clearToasts } from "./ui.js";

performance.mark("rs-js-start");

const params = new URLSearchParams(location.search);
const app = $("#app");

const S = {
  tab: "monitor",
  mode: "idle", // idle | live | demo
  model: "loading", // loading | ready | error
  modelMs: null,
  server: null,
  eng: null,
  ride: null,
  demo: null,
  demoSpeed: 1,
  ff: true,
  stops: [],
  tickTimer: null,
  motionPerm: null,
  gpsState: "off",
  camera: { state: "off" },
  cameraCtl: null,
  screen: null,
  screens: [],
  mapView: "city",
  mapFocus: null,
  mapDrawnAt: 0,
  listen: null,
  lastSr: 0,
};

// ---- boot: engines + crash model after first paint -------------------------------------------
const engP = afterPaint().then(() => import("./engines.js")).then((m) => (S.eng = m.eng));
const forestP = engP
  .then((eng) => {
    const t0 = performance.now();
    return Promise.all([eng.loadForest("data/crash_model.json"), eng.loadFastForest("data/crash_model_fast.json")]).then(([f, fast]) => {
      S.modelMs = Math.round(performance.now() - t0);
      S.fastForest = fast;
      return f;
    });
  })
  .then((f) => {
    performance.mark("rs-model-ready");
    S.model = "ready";
    S.forest = f;
    if (S.ride) S.ride.setForest(f, S.fastForest);
    requestRender();
    return f;
  })
  .catch((e) => {
    console.error("crash model failed", e);
    S.model = "error";
    requestRender();
    throw e;
  });
forestP.catch(() => {});

// ---- theme ---------------------------------------------------------------------------------
const darkMQ = matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const t = store.settings.theme;
  const root = document.documentElement;
  if (t === "day") root.setAttribute("data-theme", "light");
  else if (t === "night") root.setAttribute("data-theme", "dark");
  else root.removeAttribute("data-theme");
  requestRender();
}
function isDark() {
  const t = document.documentElement.getAttribute("data-theme");
  if (t) return t === "dark";
  return darkMQ.matches;
}
darkMQ.addEventListener?.("change", () => requestRender());

// ---- render scheduling ------------------------------------------------------------------------
let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    try { render(); } catch (e) { console.error(e); }
  });
}

function screenFor() {
  const r = S.ride;
  if (r) {
    const st = r.hub.state;
    if (st === "CHECKING") return "check";
    if (st === "QUEUED") return "relay";
    if (st === "SOS") return r.sosPhase === "manual" ? "dispatch" : "relay";
    if (st === "SENT") return "dispatch";
  }
  return S.tab;
}

function scrollTop() { window.scrollTo(0, 0); app.scrollTop = 0; }
const EMERGENCY = new Set(["check", "relay", "dispatch"]);
function showScreen(name) {
  if (S.screen === name) return;
  const prev = S.screen;
  S.screen = name;
  for (const sec of $$(".screen")) setHidden(sec, sec.dataset.name !== name);
  app.classList.toggle("has-tabs", !EMERGENCY.has(name));
  for (const b of $$(".tabbar button")) {
    if (b.dataset.go === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  S.screens.push({ kind: "screen", screen: name, wall: Date.now(), t: S.ride ? Math.round(S.ride.now() * 100) / 100 : null });
  if (EMERGENCY.has(name)) {
    clearToasts();
    scrollTop();
    const h = $(`#screen-${name} h1`);
    if (h && prev !== name) setTimeout(() => h.focus({ preventScroll: true }), 30);
  } else if (prev && EMERGENCY.has(prev)) {
    scrollTop();
  }
  if (name === "map") drawMapNow();
  if (name === "settings") renderSettings();
}

// ---- render ---------------------------------------------------------------------------------------
function render() {
  const name = screenFor();
  showScreen(name);
  const dark = isDark();
  const tc = name === "check" ? (dark ? "#3a1d1f" : "#f4d5d0") : dark ? "#0f1b19" : "#efe5d1";
  for (const m of $$('meta[name="theme-color"]')) if (m.content !== tc) m.content = tc;
  renderBadge();
  if (name === "monitor") renderMonitor(dark);
  else if (name === "check") renderCheck();
  else if (name === "relay") renderRelay();
  else if (name === "dispatch") renderDispatch();
  else if (name === "map" && S.ride && performance.now() - S.mapDrawnAt > 1000) drawMapNow();
}

function renderBadge() {
  const on = S.mode === "demo";
  setHidden($("#demoBadge"), !on);
  app.classList.toggle("has-demo", on);
  if (!on) return;
  const ff = S.demo && S.demo.ffActive;
  setText($("#demoSpeed"), ff ? `${S.demoSpeed}× ⏩` : `${S.demoSpeed}×`);

}

const PILL = (el, cls, text) => { setClass(el, `pill ${cls}`); setText(el, text); };

function motionStatus(r) {
  if (!r) return ["off", "Off"];
  const fresh = performance.now() - r.motionWall < 2000;
  if (S.mode === "demo") return fresh ? ["ok", "Active"] : ["off", "Stopped"];
  if (S.motionPerm === "denied") return ["danger", "Blocked"];
  if (S.motionPerm === "unsupported" && !fresh) return ["danger", "Not available"];
  return fresh ? ["ok", "Active"] : ["warn", "Waiting…"];
}
function gpsStatus(r) {
  if (!r) return ["off", "Off"];
  if (S.mode === "demo") return r.fix ? ["ok", "Locked"] : ["warn", "Searching…"];
  const fresh = r.fix && performance.now() - r.gpsWall < 15000;
  if (!fresh) {
    if (S.gpsState === "denied") return ["danger", "Blocked"];
    if (S.gpsState === "unsupported") return ["danger", "Not available"];
    return ["warn", "Searching…"];
  }
  if (r.fix.accuracy != null && r.fix.accuracy >= 30) return ["warn", `Weak · ${Math.round(r.fix.accuracy)} m`];
  return ["ok", "Locked"];
}
function cameraStatus(r) {
  if (!store.settings.cameraAlerts) return ["off", "Alerts off"];
  if (!r) return ["off", "On with the ride"];
  if (S.mode === "demo") return ["ok", "Alerts on"];
  const c = S.camera || {};
  if (c.state === "running") return ["ok", c.fps ? `Alerts on · ${Math.round(c.fps)} fps` : "Alerts on"];
  if (c.state === "loading") return ["warn", "Starting…"];
  if (c.state === "paused") return ["warn", "Paused · can't see"];
  if (c.state === "error") return ["warn", "Unavailable"];
  return ["off", "Off"];
}
function setStatus(dotSel, valSel, [cls, text]) {
  setClass($(dotSel), `dot ${cls}`);
  setText($(valSel), text);
}

function renderMonitor(dark) {
  const r = S.ride;
  const kmh = r ? r.speedKmh : 0;
  const shown = Math.round(kmh);
  setText($("#speedNum"), String(shown));
  if (performance.now() - S.lastSr > 5000) { setText($("#speedSr"), `Speed ${shown} km/h`); S.lastSr = performance.now(); }
  const bars = $("#speedBar").children;
  for (let i = 0; i < 10; i++) {
    const f = Math.max(0, Math.min(1, (kmh - i * 10) / 10)).toFixed(2);
    if (bars[i].style.getPropertyValue("--f") !== f) bars[i].style.setProperty("--f", f);
  }
  const target = r && r.nudgeShown ? r.nudgeShown.target_kmh : null;
  $("#speedPanel").classList.toggle("over", target != null && kmh > target + 2);

  // panel text
  let txt;
  if (S.model === "loading") txt = "Loading crash model…";
  else if (S.model === "error") txt = "The crash model did not load. Reload the page; call 108 if you need help.";
  else if (!r) txt = "Crash detection is ready. Start a ride to turn it on.";
  else if (S.mode === "demo" && S.demo && S.demo.finished) txt = "Demo ride finished. Crash detection used the same model as a live ride.";
  else if (motionStatus(r)[0] === "ok") txt = "Crash detection is on and reading your phone's motion sensors.";
  else txt = "Crash detection is on, waiting for the phone's motion sensors.";
  setText($("#speedText"), txt);

  // pill
  const pill = $("#monPill");
  if (!r) {
    if (S.model === "loading") PILL(pill, "warn", "Loading");
    else if (S.model === "error") PILL(pill, "danger", "Model error");
    else PILL(pill, "info", "Ready");
  } else if (S.model !== "ready") PILL(pill, "warn", "Loading");
  else if (motionStatus(r)[0] === "ok") PILL(pill, "ok", "Protected");
  else if (S.mode === "demo") PILL(pill, "info", "Demo ended");
  else PILL(pill, "warn", "No motion data");

  // alert cards
  const cam = r && r.cameraAlert;
  const nudge = r && r.nudgeShown;
  const camCard = $("#camCard"), nudgeCard = $("#nudgeCard");
  if (cam) {
    setText($("#camTtc"), `${(Math.round(cam.ttc_s * 10) / 10).toFixed(1)} s`);
    if (camCard.hidden) { camCard.hidden = false; camCard.classList.add("enter"); }
  } else setHidden(camCard, true);
  if (nudge && !cam) {
    const h = nudge.hotspot || {};
    const title = h.type === "junction" ? "Risky junction ahead" : h.type === "stop" ? "Hard-braking spot ahead" : "Pedestrian conflict zone ahead";
    setText($("#nudgeTitle"), title);
    setText($("#nudgeKmh"), `Slow to ${nudge.target_kmh}`);
    const d = Math.max(10, Math.round((nudge.distance_m || 0) / 10) * 10);
    setText($("#nudgeBody"), `In ${d} m · ${h.rate_ratio ? fmtRatio(h.rate_ratio) + " normal hard braking here" : "known near-miss spot"}`);
    if (nudgeCard.hidden) { nudgeCard.hidden = false; nudgeCard.classList.add("enter"); }
  } else setHidden(nudgeCard, true);

  // strip
  const strip = $("#monStrip");
  setClass(strip, cam || nudge ? "strip warn" : "strip");
  setText($("#monContext"), cam ? "Camera alert" : nudge ? "Speed nudge" : dark ? "Night" : "Day");

  // system status
  setStatus("#stMotionDot", "#stMotion", motionStatus(r));
  setStatus("#stGpsDot", "#stGps", gpsStatus(r));
  const vs = voice.voiceStatus(store.settings.voiceLang);
  setStatus("#stVoiceDot", "#stVoice", [vs.ok ? (vs.warn ? "warn" : "ok") : "warn", vs.text]);
  setStatus("#stCamDot", "#stCam", cameraStatus(r));

  // signal banner
  const banner = $("#signalBanner");
  const dz = r ? r.deadZone : null;
  const offline = navigator.onLine === false && S.mode !== "demo";
  const showBanner = !cam && !nudge && ((dz && (dz.inZone || dz.distM <= 5000)) || offline);
  if (showBanner) {
    const demo = S.mode === "demo";
    let title, body;
    if (offline || (dz && dz.offline)) {
      title = "You're offline";
      body = "If you fall, your SOS is saved on this phone and sends the moment signal returns.";
    } else if (dz.inZone) {
      title = "No mobile signal here";
      body = demo ? "If you fall here, your SOS relays through passing RideSaathi phones." : "If you fall here, your SOS is saved on this phone and sends when signal returns.";
    } else {
      title = `Signal drops in about ${fmtDist(dz.distM)}`;
      body = demo ? "If you fall there, your SOS relays through passing RideSaathi phones." : "If you fall there, your SOS is saved on this phone and sends when signal returns.";
    }
    setText($("#signalTitle"), title);
    setText($("#signalBody"), body);
  }
  setHidden(banner, !showBanner);

  // actions
  const idle = !r;
  const demoDone = S.mode === "demo" && S.demo && S.demo.finished && r && r.hub.state === "RIDING";
  setHidden($("#startRide"), !(idle || demoDone));
  setText($("#startRide"), demoDone ? "Replay the demo ride" : "Start ride");
  setHidden($("#idleRow"), !idle);
  setHidden($("#call108"), idle);
  setHidden($("#endRide"), S.mode !== "live");
}

function renderCheck() {
  const r = S.ride;
  if (!r || r.hub.state !== "CHECKING") return;
  const rem = r.hub.remaining(r.now());
  const win = r.hub.check.windowS;
  const n = Math.ceil(rem - 1e-6);
  setText($("#cdNum"), String(n));
  setText($("#cdUnit"), r.hub.check.waiting ? "confirming…" : n === 1 ? "second left" : "seconds left");
  $("#cdBar").style.transform = `scaleX(${(rem / win).toFixed(4)})`;
  if (n % 5 === 0) setText($("#cdSr"), `${n} seconds left`);
  const l = S.listen;
  setHidden($("#cdListen"), l !== "listening");
  setText($("#cdListen"), "Listening for “I am okay” · “मैं ठीक हूँ”");
}

function stepHtml(state, t, m, extra = "") {
  return `<li class="${state}"><span class="ic" aria-hidden="true"></span><div><div class="t">${esc(t)}</div><div class="m">${esc(m)}</div>${extra}</div></li>`;
}

function renderRelay() {
  const r = S.ride;
  if (!r) return;
  const sos = r.sos;
  const demo = r.mode === "demo";
  const sending = r.hub.state === "SOS";
  setText($("#relayTitle"), sending ? "Sending your SOS" : "SOS ready, waiting for signal");
  PILL($("#relayPill"), sending ? "info" : "warn", sending ? "Sending" : "No signal");
  setText($("#relayContext"), sending ? "Sending" : "Offline relay");
  setText($("#relayLead"), demo
    ? "Your phone is broadcasting over Bluetooth. A passing RideSaathi phone will deliver it once it reaches signal."
    : sending
      ? "Sending over the mobile network."
      : "Your SOS is saved on this phone and sends the moment signal returns. Relay through passing riders needs the native app: a browser can't broadcast over Bluetooth.");
  setHidden($("#relayCallout"), sending || !demo);
  const hs = r.hub.sos || {};
  const win = sos ? sos.windowS : r.hub.windowS;
  const impact = sos ? sos.impactWall : Date.now();
  const sev = sos ? sos.bundle.severity : hs.severity || "high";
  const prog = demo && S.demo ? S.demo.relayProgress() : 0;
  const steps = [
    stepHtml("done", "Impact detected", fmtClock(impact)),
    hs.unanswered === false
      ? stepHtml("done", "Help requested by the rider", "“Send help now” pressed")
      : stepHtml("done", `No reply in ${Math.round(win)} seconds`, "Helmet check expired"),
    sos ? stepHtml("done", "SOS built", `Location, severity ${sev}, last 10 s of dashcam`) : stepHtml("now", "Building the SOS", "Location, severity, hospital"),
  ];
  if (demo) {
    steps.push(stepHtml(sending ? "now" : "now", sending ? "Sending over the mobile network" : "Broadcasting over Bluetooth",
      sending ? "Trying now" : prog > 0.5 ? "A passing rider picked it up" : "Searching for passing riders",
      sending ? "" : `<div class="relay-bar" aria-hidden="true"><i style="--p:${prog.toFixed(3)}"></i></div>`));
    steps.push(stepHtml("", "Delivered to 108 and contacts", "Waiting"));
  } else {
    steps.push(stepHtml("now", sending ? "Sending over the mobile network" : "Waiting for signal",
      sending ? "Trying the server now" : navigator.onLine === false ? "Saved on this phone, retries when signal returns" : "Server not reachable, retrying every 15 s"));
    steps.push(stepHtml("", "Delivered to the SOS inbox", "Waiting"));
  }
  const html = steps.join("");
  const ol = $("#relaySteps");
  if (ol._html !== html) { ol.innerHTML = html; ol._html = html; }
  const sim = $("#relaySim");
  if (demo && !sending) {
    setText(sim, `Simulated relay: ${S.demo ? S.demo.relayDelayMin : 22.6} min wait shown in seconds.`);
    setHidden(sim, false);
  } else setHidden(sim, true);
}

const LEVEL = { level1: "Level 1", level2: "Level 2", none: "None" };
function renderDispatch() {
  const r = S.ride;
  const sos = r && r.sos;
  if (!sos) return;
  const demo = r.mode === "demo";
  const d = r.delivery || {};
  const manual = r.sosPhase === "manual";
  const n = store.contacts.length;
  const strip = $("#dispStrip");
  if (manual) {
    setClass(strip, "strip danger");
    PILL($("#dispPill"), "danger", "SOS ready");
    setText($("#dispTitle"), "Call 108 now");
    setText($("#dispLead"), "This page can't reach 108 or text your contacts by itself. Your SOS message is ready: tap below.");
    setHidden($("#dispSim"), true);
  } else {
    setClass(strip, "strip primary");
    PILL($("#dispPill"), "ok", "SOS delivered");
    setText($("#dispTitle"), "Help is being alerted");
    const when = fmtClock(d.at || Date.now());
    const how = d.via === "relay" ? "carried by a passing phone" : "over the mobile network";
    if (demo) {
      setText($("#dispLead"), `Sent to the 108 dispatcher and ${n} contact${n === 1 ? "" : "s"} at ${when}, ${how}.`);
      let note = d.via === "relay" ? `Simulated: carried out ${d.delayMin} min later. Nothing reaches 108 in this demo.` : "Simulated: nothing reaches 108 in this demo.";
      if (d.server) note += ` Delivered for real to the pilot test inbox${d.msg_id ? ` (${String(d.msg_id).slice(0, 8)})` : ""}.`;
      setText($("#dispSim"), note);
    } else {
      setText($("#dispLead"), `Sent to the RideSaathi SOS inbox at ${when}, ${how}.`);
      setText($("#dispSim"), "Pilot: the test inbox stands in for the 108 dispatcher. Call 108 and text your contacts yourself.");
    }
    setHidden($("#dispSim"), false);
  }
  const h = sos.hospital;
  setHidden($("#hospCard"), !h);
  if (h) {
    const sev = sos.bundle.severity;
    setText($("#hospChip"), h.transfer_needed ? "Stabilise here, transfer needed" : sev === "high" ? "Suggested for severe injury" : "Suggested: nearest with a blood bank");
    setText($("#hospName"), h.name);
    setText($("#hospEta"), `${Math.round(h.eta_min)} min`);
    setText($("#hospLevel"), LEVEL[h.trauma_level] || "–");
    setText($("#hospCt"), h.ct_24x7 ? "24x7" : "No");
    let why;
    const extra = Math.round(h.extra_min_vs_nearest || 0);
    if (h.transfer_needed) why = "No trauma centre within 20 extra minutes: stabilise at the nearest hospital, then transfer.";
    else if (h.hospital_id === h.nearest_id) why = "This is also the nearest hospital.";
    else if (sev === "high") why = `${extra} min longer than the nearest hospital, within the 20 minute limit for trauma care.`;
    else why = `${extra} min longer than the nearest hospital, which has no blood bank.`;
    setText($("#hospWhy"), why);
    const same = h.hospital_id === h.nearest_id;
    setHidden($("#nearestCard"), same);
    if (!same) {
      setText($("#nearestName"), `Nearest: ${h.nearest_name || h.nearest_id}`);
      setText($("#nearestMeta"), `${Math.round(h.nearest_eta_min)} min · ${h.nearest_ct_24x7 ? "CT 24x7" : "no CT"} · ${h.nearest_neurosurgery ? "neurosurgery" : "no neurosurgery"}`);
    }
  } else setHidden($("#nearestCard"), true);
  const tc = $("#textContacts");
  const href = smsHrefFor(sos);
  if (tc.getAttribute("href") !== href) tc.setAttribute("href", href);
  setText(tc, `Text ${n ? n + " contact" + (n === 1 ? "" : "s") : "contacts"}`);
  setText($("#closeEmergency"), demo ? "Close" : "I'm safe, close this");
}

function smsHrefFor(sos) {
  const nums = store.contacts.map((c) => c.phone).filter(Boolean);
  return `sms:${nums.join(",")}?&body=${encodeURIComponent(sos.smsText)}`;
}

// ---- settings ---------------------------------------------------------------------------------------
function renderSettings() {
  $("#setCamera").checked = !!store.settings.cameraAlerts;
  $("#setCarry").checked = !!store.settings.carrySos;
  $("#setNudges").checked = !!store.settings.nudges;
  $("#setShare").checked = !!store.settings.shareRides;
  pressSeg("#setLang", store.settings.voiceLang);
  pressSeg("#setCancel", String(store.settings.cancelS));
  pressSeg("#setTheme", store.settings.theme);
  renderContacts();
  setText($("#abModel"), S.model === "ready" ? `Ready${S.fastForest ? " · fast lane on" : ""}${S.modelMs != null ? ` · loaded in ${S.modelMs} ms` : ""}` : S.model === "error" ? "Failed to load" : "Loading…");
  setText($("#abServer"), S.server == null ? "Checking…" : S.server ? "Connected · test inbox" : "None (static page)");
  setText($("#abNear"), String(store.nearmiss.length));
  setText($("#abOutbox"), String(store.outbox.length));
}
function pressSeg(sel, v) {
  for (const b of $$(`${sel} button`)) b.setAttribute("aria-pressed", String(b.dataset.v === v));
}
function renderContacts() {
  const ul = $("#contactList");
  ul.innerHTML = store.contacts.map((c) => `
    <li><button class="contact-btn" type="button" data-id="${esc(c.id)}" aria-label="Edit ${esc(c.name)}">
      <span class="avatar" aria-hidden="true">${esc((c.name || "?").trim().charAt(0).toUpperCase())}</span>
      <span class="c-name">${esc(c.name)}${c.sample ? '<span class="c-tag">Sample</span>' : ""}</span>
      <span class="c-rel">${esc(c.relation || "")}</span>
    </button></li>`).join("");
}

function openContact(id) {
  const dlg = $("#contactDialog");
  const f = $("#contactForm");
  const c = store.contacts.find((x) => x.id === id) || { id: "", name: "", relation: "", phone: "" };
  f.name.value = c.sample ? c.name : c.name;
  f.relation.value = c.relation || "";
  f.phone.value = c.phone || "";
  f.dataset.id = c.id || "";
  setText($("#cdTitle"), id ? "Edit contact" : "Add contact");
  setHidden($("#cdRemove"), !id);
  if (typeof dlg.showModal === "function") dlg.showModal();
  else dlg.setAttribute("open", "");
}

// ---- map --------------------------------------------------------------------------------------------
let mapMod = null;
async function drawMapNow() {
  S.mapDrawnAt = performance.now();
  try {
    mapMod = mapMod || (await import("./map.js"));
    const [city, hotspots] = await Promise.all([loadData("city.json"), S.ride && S.ride.hotspots ? S.ride.hotspots : loadHotspots()]);
    const svg = $("#mapSvg");
    const rider = S.ride && S.ride.fix ? S.ride.fix : null;
    const logged = [...(S.ride ? S.ride.nearMisses : []), ...(S.mode === "demo" ? [] : store.nearmiss)];
    mapMod.drawMap(svg, {
      city, hotspots, path: S.ride ? S.ride.path : [], rider, logged,
      view: S.mapView, focusId: S.mapFocus, widthPx: svg.clientWidth || 350,
    });
    setText($("#mapSource"), hotspots.from === "server" ? "Live from server" : "Bundled data");
    PILL($("#mapPill"), "warn", hotspots.simulated ? "Simulated data" : "Fleet data");
    const sm = hotspots.summary || {};
    setText($("#mapFine"), `${(sm.trips || 0).toLocaleString("en-IN")} ${hotspots.simulated ? "simulated " : ""}trips, ${(sm.hard_brakes || 0).toLocaleString("en-IN")} hard brakes, ${sm.hotspots ?? (hotspots.hotspots || []).length} hotspots. A ratio compares hard braking at a spot with what is normal for that kind of spot (mid-block, junction or stop).`);
    const inCity = rider && rider.lat >= city.bbox[0] - 0.05 && rider.lat <= city.bbox[2] + 0.05 && rider.lon >= city.bbox[1] - 0.05 && rider.lon <= city.bbox[3] + 0.1;
    const near = mapMod.nearestHotspots(hotspots, inCity ? rider : null, haversineM, 5);
    setText($("#hotHead"), inCity ? "Nearest hotspots" : "Riskiest hotspots");
    const html = near.map(({ h, d }) => `
      <li><button class="hot-btn" type="button" data-id="${esc(h.id)}" aria-pressed="${S.mapFocus === h.id}">
        <span class="hot-dot ${mapMod.ratioClass(h.rate_ratio)}" aria-hidden="true"></span>
        <span class="hot-main"><span class="hot-street">${esc(h.street)}</span>
        <span class="hot-meta" style="display:block">${esc(fmtRatio(h.rate_ratio))} normal hard braking · slow to ${esc(h.nudge_kmh)} km/h</span></span>
        <span class="hot-dist">${d == null ? esc(h.id) : esc(fmtDist(d))}</span>
      </button></li>`).join("");
    const ul = $("#hotList");
    if (ul._html !== html) { ul.innerHTML = html; ul._html = html; }
  } catch (e) {
    console.error("map", e);
    setText($("#mapFine"), "Map data did not load.");
  }
}

// ---- rides ---------------------------------------------------------------------------------------------
async function loadRideModules() {
  const [rideM, eng] = await Promise.all([import("./ride.js"), engP]);
  return { rideM, eng };
}

function attachRide(ride, demo = null) {
  S.ride = ride;
  S.demo = demo;
  if (S.forest) ride.setForest(S.forest, S.fastForest);
  ride.on((kind, d) => onRideEvent(kind, d));
  clearInterval(S.tickTimer);
  S.tickTimer = setInterval(() => {
    try {
      if (S.demo) S.demo.tick();
      if (S.ride) S.ride.tick();
    } catch (e) {
      console.error(e);
    }
    requestRender();
  }, 50);
  requestRender();
}

function onRideEvent(kind, d) {
  const demo = S.mode === "demo";
  if (kind === "bump_ignored") {
    toast("Bump ignored", `Crash probability ${(+d.probability).toFixed(2)}${demo ? " · simulated pothole" : ""}. No alert.`);
  } else if (kind === "hard_brake") {
    const e = d.event || {};
    // Above ~0.9 g this is no longer braking (tyres cannot do it): an impact, handled by the crash check.
    if (!(e.peak_decel_mps2 > 9) && S.ride && S.ride.hub.state === "RIDING") toast("Near-miss logged", `Hard brake ${e.peak_decel_mps2 != null ? (+e.peak_decel_mps2).toFixed(1) + " m/s² " : ""}from ${Math.round((e.v_before_mps || 0) * 3.6)} km/h. Kept on this phone.`);
  } else if (kind === "camera_paused") {
    toast("Camera alerts paused", "The camera can't see well. Crash detection is not affected.");
  } else if (kind === "ride_uploaded") {
    toast("Ride shared", `${d.samples} points sent for the near-miss map, no name attached.`);
  } else if (kind === "voice_listen") {
    S.listen = d.state;
  } else if (kind === "check_started") {
    S.listen = null;
  } else if (kind === "cancelled") {
    toast("Alert cancelled", d.how && d.how !== "screen" ? `By ${d.how}. Ride safe.` : "Ride safe.");
  } else if (kind === "check_withdrawn") {
    toast("Not a crash after all", `Check withdrawn (full model: ${(+d.probability).toFixed(2)}). Ride safe.`);
  } else if (kind === "state" && d.to === "RIDING" && S.tab !== "monitor" && d.from !== "CHECKING") {
    S.tab = "monitor";
  }
  requestRender();
}

async function startLive(permP) {
  if (S.ride) return;
  S.mode = "live";
  S.motionPerm = null;
  S.gpsState = "searching";
  requestRender();
  const { rideM, eng } = await loadRideModules();
  const [hotspots, hospitals, city] = await Promise.all([
    loadHotspots().catch(() => null),
    loadData("hospitals.json").catch(() => []),
    loadData("city.json").catch(() => null),
  ]);
  const ride = new rideM.Ride({ mode: "live", eng, clock: new rideM.LiveClock(), hotspots, hospitals, city });
  attachRide(ride);
  S.motionPerm = await permP;
  if (S.motionPerm !== "denied") S.stops.push(live.startMotion((t, ax, ay, az, gx, gy, gz) => ride.motion(t, ax, ay, az, gx, gy, gz)));
  S.stops.push(live.startGps(
    (fix) => { S.gpsState = "ok"; ride.gps(fix); },
    (err) => { S.gpsState = err && err.code === 1 ? "denied" : err && err.code === "unsupported" ? "unsupported" : "searching"; requestRender(); },
  ));
  live.keepScreenOn().then((wl) => S.stops.push(() => wl.stop()));
  if (store.settings.cameraAlerts) startCamera();
  voice.speak("ride_start", { lang: store.settings.voiceLang });
  requestRender();
}

async function startCamera() {
  if (S.cameraCtl || S.mode !== "live") return;
  S.camera = { state: "loading" };
  const video = $("#dashcam");
  try {
    const mod = await import("./camera.js");
    if (S.mode !== "live") return;
    video.hidden = false;
    let last = null;
    S.cameraCtl = await mod.startCameraAlerts({
      video,
      onAlert: (a) => S.ride && S.ride.cameraAlertIn(a),
      onStatus: (st) => {
        S.camera = st || { state: "error" };
        if (st && st.state === "paused" && last === "running" && S.ride) S.ride.cameraPaused();
        last = st && st.state;
        requestRender();
      },
    });
  } catch (e) {
    console.warn("camera alerts unavailable", e);
    S.camera = { state: "error", message: String((e && e.message) || e) };
    video.hidden = true;
  }
  requestRender();
}

function stopCamera() {
  try { S.cameraCtl && S.cameraCtl.stop(); } catch { /* ignore */ }
  S.cameraCtl = null;
  S.camera = { state: "off" };
  setHidden($("#dashcam"), true);
}

async function endRide() {
  const r = S.ride;
  for (const s of S.stops) { try { s(); } catch { /* ignore */ } }
  S.stops = [];
  stopCamera();
  clearInterval(S.tickTimer);
  S.tickTimer = null;
  if (r) {
    r.uploadRide().then((res) => { if (res) toast("Ride shared", `${r.track.length} points sent for the near-miss map.`); });
    r.dispose();
  }
  S.ride = null;
  S.demo = null;
  S.mode = "idle";
  requestRender();
}

async function startDemo(speed = 1, { ff = true } = {}) {
  if (S.ride) await endRide();
  S.mode = "demo";
  S.demoSpeed = speed;
  S.ff = ff;
  const u = new URL(location.href);
  u.searchParams.set("demo", "1");
  u.searchParams.set("speed", String(speed));
  if (!ff) u.searchParams.set("ff", "0"); else u.searchParams.delete("ff");
  history.replaceState(null, "", u);
  setText($("#speedText"), "Loading the demo ride…");
  requestRender();
  const { rideM, eng } = await loadRideModules();
  const [route, sensors, hotspots, hospitals, city, demoM] = await Promise.all([
    loadData("demo_route.json"), loadData("demo_sensors.json"), loadHotspots().catch(() => null),
    loadData("hospitals.json").catch(() => []), loadData("city.json").catch(() => null), import("./demo.js"),
  ]);
  await forestP;
  const clock = new rideM.Clock(speed);
  const ride = new rideM.Ride({ mode: "demo", eng, clock, hotspots, hospitals, city, route });
  const demo = new demoM.DemoPlayer({ ride, route, sensors, fastForward: ff, baseSpeed: speed });
  attachRide(ride, demo);
}

// ---- UI events ------------------------------------------------------------------------------------------
function bind() {
  for (const b of $$(".tabbar button")) {
    b.addEventListener("click", () => { S.tab = b.dataset.go; requestRender(); });
  }
  $("#startRide").addEventListener("click", () => {
    if (S.mode === "demo") { startDemo(S.demoSpeed, { ff: S.ff }); return; }
    const permP = live.requestMotionPermission(); // must be called inside the tap (iOS)
    voice.unlockAudio();
    startLive(permP).catch((e) => { console.error(e); toast("Could not start the ride", String(e.message || e)); endRide(); });
  });
  $("#tryDemo").addEventListener("click", () => {
    voice.unlockAudio();
    startDemo(1).catch((e) => { console.error(e); toast("Demo did not load", String(e.message || e)); });
  });
  $("#endRide").addEventListener("click", () => endRide());
  $("#demoExit").addEventListener("click", () => { location.href = location.pathname; });
  $("#demoSpeed").addEventListener("click", () => {
    const seq = [1, 2, 5, 10, 20];
    const i = seq.indexOf(S.demoSpeed);
    S.demoSpeed = seq[(i + 1) % seq.length];
    if (S.demo) S.demo.setBaseSpeed(S.demoSpeed);
    const u = new URL(location.href);
    u.searchParams.set("speed", String(S.demoSpeed));
    history.replaceState(null, "", u);
    requestRender();
  });
  $("#imOkay").addEventListener("click", () => { S.ride && S.ride.riderOkay("screen"); requestRender(); });
  $("#sendHelp").addEventListener("click", () => { S.ride && S.ride.sendHelpNow(); requestRender(); });
  $("#cancelSos").addEventListener("click", () => { S.ride && S.ride.closeSos("screen"); S.tab = "monitor"; requestRender(); });
  $("#closeEmergency").addEventListener("click", () => {
    if (S.ride && S.ride.hub.state === "SENT" || S.ride && S.ride.sosPhase === "manual") {
      if (S.mode === "live" && !confirm("Close the emergency screen? Your SOS has been prepared; call 108 if you still need help.")) return;
      S.ride.closeSos("screen");
      S.tab = "monitor";
      requestRender();
    }
  });
  $("#shareLoc").addEventListener("click", async () => {
    const sos = S.ride && S.ride.sos;
    if (!sos) return;
    const text = sos.smsText;
    try {
      if (navigator.share) { await navigator.share({ title: "RideSaathi SOS", text, url: sos.mapsUrl }); return; }
    } catch (e) { if (e && e.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(`${text} ${sos.mapsUrl}`); toast("Location copied", "Paste it into any chat or SMS."); }
    catch { toast("Your location", sos.mapsUrl, 8000); }
  });

  // settings
  const tog = (id, key, after) => $(id).addEventListener("change", (e) => { store.set(key, e.target.checked); after && after(e.target.checked); });
  tog("#setCamera", "cameraAlerts", (on) => { if (S.mode === "live") { if (on) startCamera(); else stopCamera(); } requestRender(); });
  tog("#setCarry", "carrySos");
  tog("#setNudges", "nudges");
  tog("#setShare", "shareRides", (on) => { if (on) toast("Ride sharing on", "Only position and speed, once a second, sent when a ride ends. No name."); });
  const seg = (id, key, conv, after) => $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    store.set(key, conv(b.dataset.v));
    pressSeg(id, b.dataset.v);
    after && after(b.dataset.v);
  });
  seg("#setLang", "voiceLang", String, (v) => { voice.speak("vehicle_ahead", { lang: v }); requestRender(); });
  seg("#setCancel", "cancelS", Number, (v) => { if (S.ride && S.mode === "live" && S.ride.hub.state === "RIDING") S.ride.hub.windowS = Number(v); });
  seg("#setTheme", "theme", String, () => applyTheme());
  $("#contactList").addEventListener("click", (e) => { const b = e.target.closest(".contact-btn"); if (b) openContact(b.dataset.id); });
  $("#addContact").addEventListener("click", () => openContact(null));
  $("#contactDialog").addEventListener("close", () => {
    const dlg = $("#contactDialog"), f = $("#contactForm");
    const id = f.dataset.id || null;
    if (dlg.returnValue === "save") {
      const saved = store.saveContact({ id, name: f.name.value, relation: f.relation.value, phone: f.phone.value });
      if (saved && id && id.startsWith("sample-")) { /* edited sample: now a real contact */ }
    } else if (dlg.returnValue === "remove" && id) store.removeContact(id);
    renderContacts();
  });

  // map
  $("#mapView").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    S.mapView = b.dataset.v;
    pressSeg("#mapView", S.mapView);
    drawMapNow();
  });
  $("#hotList").addEventListener("click", (e) => {
    const b = e.target.closest(".hot-btn");
    if (!b) return;
    S.mapFocus = S.mapFocus === b.dataset.id ? null : b.dataset.id;
    drawMapNow();
  });
  $("#mapSvg").addEventListener("click", (e) => {
    const g = e.target.closest(".m-hot");
    if (g) { S.mapFocus = g.dataset.id; drawMapNow(); }
  });

  store.on((what) => {
    if (what === "contacts" || what === "outbox" || what === "nearmiss") { if (S.screen === "settings") renderSettings(); }
    requestRender();
  });
  window.addEventListener("online", () => { requestRender(); flushLeftovers(); });
  window.addEventListener("offline", () => requestRender());
  addEventListener("resize", () => { if (S.screen === "map") drawMapNow(); });
}

/** An SOS saved on an earlier visit (no signal then) is sent as soon as possible. */
async function flushLeftovers() {
  if (!store.outbox.length || (S.ride && S.ride.hub.state === "QUEUED")) return;
  const { flushOutbox } = await import("./sos.js");
  const res = await flushOutbox();
  if (res.sent) toast("Saved SOS sent", `${res.sent} SOS from earlier reached the inbox.`);
  else if (res.server === false && res.left) toast("SOS saved on this phone", "It could not be sent from this page. Call 108 if help is still needed.", 6000);
}

// ---- test and demo hooks (used by e2e/rider_app.mjs) --------------------------------------------------------
window.__ridesaathi = {
  /** Feed one motion sample as a DeviceMotionEvent would: m/s^2 (with gravity) and deg/s. */
  injectMotion(t, ax, ay, az, gx, gy, gz) {
    if (!S.ride || S.mode !== "live") throw new Error("start a live ride first");
    S.ride.motion(t, ax / live.G, ay / live.G, az / live.G, gx, gy, gz);
  },
  /** Feed one GPS fix {t, lat, lon, speed_mps, heading_deg, accuracy}; t on the same clock as injectMotion. */
  injectGPS(fix) {
    if (!S.ride || S.mode !== "live") throw new Error("start a live ride first");
    S.gpsState = "ok";
    S.ride.gps({ ...fix });
  },
  get hub() { return S.ride ? S.ride.hub : null; },
  get ride() { return S.ride; },
  state() {
    const r = S.ride;
    return {
      mode: S.mode, screen: S.screen, model: S.model, modelMs: S.modelMs, server: S.server,
      hubState: r ? r.hub.state : null, speedKmh: r ? Math.round(r.speedKmh * 10) / 10 : 0,
      remaining: r && r.hub.state === "CHECKING" ? r.hub.remaining(r.now()) : null,
      sosPhase: r ? r.sosPhase : null, hospital: r && r.sos && r.sos.hospital ? r.sos.hospital.name : null,
      delivery: r ? r.delivery : null, demoFinished: !!(S.demo && S.demo.finished), simT: r ? r.now() : null,
      theme: document.documentElement.getAttribute("data-theme") || "auto", dark: isDark(),
      outbox: store.outbox.length, spoken: voice.spoken.length, fastLane: !!S.fastForest,
      checkStage: r && r.hub.check ? r.hub.check.stage : null, checkConfirmed: r && r.hub.check ? !!r.hub.check.confirmed : null,
    };
  },
  timeline() {
    const items = [...S.screens, ...(S.ride ? S.ride.timeline : [])];
    return items.sort((a, b) => a.wall - b.wall);
  },
  demo: {
    pause() { S.ride && S.ride.clock.pause(); },
    resume() { S.ride && S.ride.clock.resume(); },
    setSpeed(s) { S.demoSpeed = s; if (S.demo) S.demo.setBaseSpeed(s); },
  },
  startDemo: (speed = 1, opts) => startDemo(speed, opts),
  startLive: () => startLive(live.requestMotionPermission()),
  endRide,
  go(tab) { S.tab = tab; clearToasts(); requestRender(); },
  clearToasts,
  modelReady: forestP.then(() => true, () => false),
  marks() {
    const get = (n) => { const e = performance.getEntriesByName(n)[0]; return e ? Math.round(e.startTime) : null; };
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    return { firstRender: get("rs-first-render"), modelReady: get("rs-model-ready"), jsStart: get("rs-js-start"), fcp: fcp ? Math.round(fcp.startTime) : null, modelMs: S.modelMs };
  },
};

// ---- go ---------------------------------------------------------------------------------------------------
bind();
applyTheme();
render();
requestAnimationFrame(() => performance.mark("rs-first-render"));
renderSettings();

detectServer().then((ok) => {
  S.server = ok;
  if (S.screen === "settings") renderSettings();
  if (store.outbox.length) flushLeftovers();
});

if ("serviceWorker" in navigator && location.protocol !== "file:" && !params.has("nosw")) {
  addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

if (params.get("demo") === "1") {
  const sp = Math.max(0.25, Math.min(100, parseFloat(params.get("speed")) || 1));
  startDemo(sp, { ff: params.get("ff") !== "0" }).catch((e) => { console.error(e); toast("Demo did not load", String(e.message || e)); });
} else if (params.get("tab")) {
  S.tab = ["monitor", "map", "settings"].includes(params.get("tab")) ? params.get("tab") : "monitor";
  requestRender();
}
