// Camera hazard alerts: phone camera -> on-device object detector -> IoU tracker -> TTC alerter.
//
// Detector: COCO-SSD (SSDLite MobileNet v2) on TensorFlow.js, vendored in app/vendor/ and loaded
// only when camera alerts are turned on, so the app's first load stays small. Nothing leaves the
// phone: frames are processed in the browser and dropped.
//
//   const cam = await startCameraAlerts({video, onAlert, onStatus, onDetections});
//   ...
//   cam.stop();
//
// startCameraAlerts never rejects: on failure (no camera, permission denied, no WebGL and no CPU
// backend, model files missing) it calls onStatus({state: "error", reason, message}) and resolves
// with a handle whose ok is false.
import { TTCAlerter } from "./engine/ttc.js";

const VENDOR = new URL("../vendor/", import.meta.url);
const TFJS = ["tfjs/tf-core.es2017.min.js", "tfjs/tf-converter.es2017.min.js"];
const TFJS_WEBGL = "tfjs/tf-backend-webgl.es2017.min.js";
const TFJS_CPU = "tfjs/tf-backend-cpu.es2017.min.js";
export const MODEL_URL = new URL("coco-ssd/lite_mobilenet_v2/model.json", VENDOR).href;
const INPUT = 300; // SSD input size (the graph resizes anything to 300x300; we do it on a canvas)

// COCO ids are 1-based; the model's score tensor has 90 columns, column = id - 1.
const KEEP = [[1, "person"], [2, "bicycle"], [3, "car"], [4, "motorcycle"], [6, "bus"], [8, "truck"]];
export const CLASSES = KEEP.map(([, name]) => name);
const GROUP = { car: "vehicle", truck: "vehicle", bus: "vehicle", motorcycle: "two_wheeler", bicycle: "two_wheeler", person: "person" };
// Typical heights (m). The TTC alerter turns pixels into metres with one height (1.5 m, a car);
// a bus is about twice that, so a bus in the next lane would look like it is in the rider's path.
// Each track's boxes are rescaled to car-equivalent height for the alerter. TTC depends only on
// how fast ln(height) changes, so this rescaling leaves TTC unchanged; it fixes only the lateral
// estimate. The scale is fixed when the track starts, so a car/truck label flip cannot fake growth.
const CLASS_H_M = { car: 1.5, truck: 3.2, bus: 3.1, motorcycle: 1.2, bicycle: 1.1, person: 1.7 };
const LONG_SIDE_FOV_DEG = 66; // typical phone main camera in 16:9 video; only for rough distance

export const DEFAULTS = {
  maxFps: 15, // no need to run faster for TTC; saves battery
  minScore: 0.4, // boxes kept for tracking; the alerter ignores < 0.5 but counts them for its pause
  // (0.3 paused alerts on a sunny highway clip: too many faint far cars counted as "low confidence")
  maxBoxes: 20,
  nmsIou: 0.5,
  roi: "center", // "center": square crop around the rider's path (more pixels per car); "full"
  trackIou: 0.3,
  trackMaxAgeS: 0.5,
  minAlertFps: 4, // the alerter needs 3 boxes inside 0.6 s; below this alerts cannot fire
  // Too dark to see: the low-confidence pause needs boxes, and at night there are often none, so the
  // app would stay silent without saying so. If the mean brightness of the detector's input (0-255)
  // stays under darkLuma for darkHoldS, alerts pause with a notice; they resume above darkLuma + 10.
  // Daytime road video measures about 90-130 here; 30 is close to black. Not yet tuned on real night video.
  darkLuma: 30,
  darkHoldS: 2.0,
  backend: "auto", // "auto" (webgl, else cpu) | "webgl" | "cpu"
  modelUrl: MODEL_URL,
  ttc: {}, // extra TTCAlerter config, e.g. {ttc_alert_s: 2.0}
};

/* ------------------------------------------------------------------ loading the detector -- */

const scripts = new Map();
function loadScript(path) {
  const url = new URL(path, VENDOR).href;
  if (!scripts.has(url)) {
    scripts.set(url, new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = url;
      s.async = false; // download in parallel, run in insertion order (core before the rest)
      s.onload = () => resolve();
      s.onerror = () => { scripts.delete(url); s.remove(); reject(new Error(`could not load ${url}`)); };
      document.head.appendChild(s);
    }));
  }
  return scripts.get(url);
}

async function pickBackend(tf, pref) {
  if (pref !== "cpu") {
    try {
      await loadScript(TFJS_WEBGL);
      if (await tf.setBackend("webgl")) { await tf.ready(); return "webgl"; }
    } catch (e) { /* no WebGL: fall through to CPU */ }
    if (pref === "webgl") throw new Error("WebGL is not available");
  }
  await loadScript(TFJS_CPU);
  if (!(await tf.setBackend("cpu"))) throw new Error("no TensorFlow.js backend could start");
  await tf.ready();
  return "cpu";
}

let detectorPromise = null;

/** Load TF.js + the model once per page (later calls reuse it). Resolves to a Detector. */
export function loadDetector(opts = {}) {
  if (!detectorPromise) {
    detectorPromise = createDetector({ ...DEFAULTS, ...opts }).catch((e) => { detectorPromise = null; throw e; });
  }
  return detectorPromise;
}

/** Free the model's GPU memory (the next loadDetector() loads it again). */
export async function unloadDetector() {
  if (!detectorPromise) return;
  const p = detectorPromise;
  detectorPromise = null;
  try { (await p).dispose(); } catch (e) { /* never loaded */ }
}

async function createDetector(opts) {
  const t0 = performance.now();
  await Promise.all(TFJS.map(loadScript));
  const tf = globalThis.tf;
  if (!tf || !tf.loadGraphModel) throw new Error("TensorFlow.js did not load");
  const backend = await pickBackend(tf, opts.backend);
  const tScripts = performance.now();
  const model = await tf.loadGraphModel(opts.modelUrl);
  const tModel = performance.now();
  const det = new Detector(tf, model, backend);
  det.ctx.fillStyle = "#777";
  det.ctx.fillRect(0, 0, INPUT, INPUT);
  await det.run(det.canvas, 0, 0, INPUT, INPUT, { minScore: 1.1, maxBoxes: 1, nmsIou: 0.5 }); // compiles shaders
  const tWarm = performance.now();
  det.timings = {
    scripts_ms: Math.round(tScripts - t0),
    model_ms: Math.round(tModel - tScripts),
    warmup_ms: Math.round(tWarm - tModel),
    total_ms: Math.round(tWarm - t0),
  };
  return det;
}

class Detector {
  constructor(tf, model, backend) {
    this.tf = tf;
    this.model = model;
    this.backend = backend;
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvas.height = INPUT;
    // CPU backend reads pixels back with getImageData; WebGL uploads the canvas as a texture.
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: backend === "cpu" });
    this.cols = tf.tensor1d(KEEP.map(([id]) => id - 1), "int32");
    this.scoresIdx = 0;
    this.boxesIdx = 1;
    this.outputsChecked = false;
  }

  /**
   * Detect in the (sx, sy, sw, sh) region of a video/canvas/image, returned in source pixels:
   * [{x1, y1, x2, y2, score, cls}], at most maxBoxes, best first.
   */
  async run(source, sx, sy, sw, sh, { minScore, maxBoxes, nmsIou }) {
    const tf = this.tf;
    if (source !== this.canvas) this.ctx.drawImage(source, sx, sy, sw, sh, 0, 0, INPUT, INPUT);
    const input = tf.tidy(() => tf.expandDims(tf.browser.fromPixels(this.canvas), 0));
    let outs;
    try {
      outs = await this.model.executeAsync(input);
    } finally {
      input.dispose();
    }
    if (!this.outputsChecked) this.checkOutputs(outs);
    const scores = outs[this.scoresIdx]; // [1, 1917, 90] sigmoid scores
    const boxes = outs[this.boxesIdx]; // [1, 1917, 1, 4] ymin, xmin, ymax, xmax in 0..1
    const [best, arg] = tf.tidy(() => {
      const s = tf.gather(scores, this.cols, 2); // only the classes we care about
      return [tf.max(s, 2), tf.argMax(s, 2)];
    });
    let bv, av, bx;
    try {
      [bv, av, bx] = await Promise.all([best.data(), arg.data(), boxes.data()]);
    } finally {
      tf.dispose([best, arg, ...outs]);
    }
    const cand = [];
    for (let i = 0; i < bv.length; i++) {
      if (bv[i] < minScore) continue;
      const cls = KEEP[av[i]][1];
      const y1 = sy + Math.max(0, bx[i * 4]) * sh, x1 = sx + Math.max(0, bx[i * 4 + 1]) * sw;
      const y2 = sy + Math.min(1, bx[i * 4 + 2]) * sh, x2 = sx + Math.min(1, bx[i * 4 + 3]) * sw;
      if (x2 - x1 < 2 || y2 - y1 < 2) continue;
      cand.push({ x1, y1, x2, y2, score: bv[i], cls });
    }
    return nms(cand, nmsIou, maxBoxes);
  }

  /** Mean brightness (0-255) of the last frame drawn into the detector's 300x300 input, sampled. */
  meanLuma() {
    const d = this.ctx.getImageData(0, 0, INPUT, INPUT).data;
    let sum = 0, n = 0;
    for (let i = 0; i < d.length; i += 4 * 7) {
      sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      n++;
    }
    return n ? sum / n : 0;
  }

  checkOutputs(outs) {
    // The graph has two outputs; find them by shape so the order cannot surprise us.
    const bi = outs.findIndex((t) => t.shape.length === 4 && t.shape[3] === 4);
    const si = outs.findIndex((t) => t.shape.length === 3 && t.shape[2] >= 90);
    if (bi < 0 || si < 0) throw new Error(`unexpected model outputs ${outs.map((t) => t.shape).join(" | ")}`);
    this.boxesIdx = bi;
    this.scoresIdx = si;
    this.outputsChecked = true;
  }

  dispose() {
    this.cols.dispose();
    this.model.dispose();
  }
}

function iou(a, b) {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter);
}

/** Greedy non-maximum suppression within each class group (car/bus/truck are one group). */
function nms(cand, iouMax, maxOut) {
  cand.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const c of cand) {
    if (keep.length >= maxOut) break;
    if (!keep.some((k) => GROUP[k.cls] === GROUP[c.cls] && iou(k, c) > iouMax)) keep.push(c);
  }
  return keep;
}

/** Region the detector looks at: "center" is a square around the middle of the frame. */
function roiFor(mode, w, h) {
  if (mode !== "center" || w === h) return { x: 0, y: 0, w, h };
  const s = Math.min(w, h);
  return { x: Math.round((w - s) / 2), y: Math.round((h - s) / 2), w: s, h: s };
}

/* ---------------------------------------------------------------------------- tracking -- */

/** Greedy IoU tracker: boxes in consecutive frames that overlap most get the same id. */
export class IoUTracker {
  constructor({ iouMin = 0.3, maxAgeS = 0.5 } = {}) {
    this.iouMin = iouMin;
    this.maxAgeS = maxAgeS;
    this.tracks = [];
    this.nextId = 1;
  }

  /** dets: [{x1, y1, x2, y2, score, cls}] at time t (s). Returns them with trackId (same order). */
  update(t, dets) {
    // A track is dropped once unseen for maxAgeS, but never on a single missed frame
    // (at low frame rates one frame can be longer than maxAgeS).
    this.tracks = this.tracks.filter((tr) => !(t - tr.lastT > this.maxAgeS && tr.missed >= 2));
    const pairs = [];
    this.tracks.forEach((tr, i) => dets.forEach((d, j) => {
      if (GROUP[tr.cls] !== GROUP[d.cls]) return;
      const v = iou(tr.box, d);
      if (v >= this.iouMin) pairs.push([v, i, j]);
    }));
    pairs.sort((a, b) => b[0] - a[0]);
    const usedT = new Set(), owner = new Array(dets.length).fill(null);
    for (const [, i, j] of pairs) {
      if (usedT.has(i) || owner[j]) continue;
      usedT.add(i);
      owner[j] = this.tracks[i];
    }
    this.tracks.forEach((tr, i) => { if (!usedT.has(i)) tr.missed += 1; });
    return dets.map((d, j) => {
      let tr = owner[j];
      if (!tr) {
        tr = { id: this.nextId++, cls: d.cls, hScale: 1.5 / (CLASS_H_M[d.cls] || 1.5), firstT: t, hits: 0 };
        this.tracks.push(tr);
      }
      tr.box = { x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 };
      tr.cls = d.cls;
      tr.lastT = t;
      tr.missed = 0;
      tr.hits += 1;
      return { ...d, trackId: tr.id, hScale: tr.hScale };
    });
  }

  reset() { this.tracks = []; }
}

/* ------------------------------------------------------------------------ frame sources -- */

// A frame source gives {t} (seconds) each time a new frame can be read from `element`.
function liveSource(el) {
  const isVideo = typeof HTMLVideoElement !== "undefined" && el instanceof HTMLVideoElement;
  const isStream = isVideo && !!el.srcObject;
  let latest = null, waiter = null, handle = 0, raf = 0, seq = 0, stopped = false, lastTime = -1;
  const push = (f) => {
    latest = f;
    if (waiter) { const w = waiter; waiter = null; w(f); }
  };
  if (isVideo && "requestVideoFrameCallback" in el) {
    const onFrame = (now, meta) => {
      if (stopped) return;
      const t = isStream ? (meta.captureTime ?? meta.expectedDisplayTime ?? now) / 1000 : meta.mediaTime;
      push({ t, seq: ++seq });
      handle = el.requestVideoFrameCallback(onFrame);
    };
    handle = el.requestVideoFrameCallback(onFrame);
  } else {
    const tick = (now) => {
      if (stopped) return;
      if (!isVideo) push({ t: now / 1000, seq: ++seq });
      else if (el.readyState >= 2 && el.currentTime !== lastTime) {
        lastTime = el.currentTime;
        push({ t: isStream ? now / 1000 : el.currentTime, seq: ++seq });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  return {
    element: el,
    width: () => (isVideo ? el.videoWidth : el.width),
    height: () => (isVideo ? el.videoHeight : el.height),
    ready: () => !isVideo || el.readyState >= 2,
    /** Newest frame not yet handed out (skips frames that arrived while we were busy). */
    next(lastSeq) {
      if (latest && latest.seq !== lastSeq) return Promise.resolve(latest);
      return new Promise((r) => { waiter = r; });
    },
    stop() {
      stopped = true;
      if (handle && el.cancelVideoFrameCallback) el.cancelVideoFrameCallback(handle);
      if (raf) cancelAnimationFrame(raf);
      if (waiter) { const w = waiter; waiter = null; w(null); }
    },
  };
}

// A pull source ({element, nextFrame()}) draws its next frame on demand: deterministic, no
// skipping. Used by the synthetic test so results do not depend on how fast the machine is.
// nextFrame() resolves to {t} (seconds) once the frame is in `element`, or null at the end.
function pullSource(src) {
  let seq = 0;
  const el = src.element;
  return {
    element: el,
    width: () => el.videoWidth || el.width,
    height: () => el.videoHeight || el.height,
    ready: () => true,
    async next() {
      const f = await src.nextFrame();
      return f ? { t: f.t, seq: ++seq, info: f } : null;
    },
    stop() { if (src.stop) src.stop(); },
  };
}

/* ---------------------------------------------------------------------------- camera -- */

function cameraError(e) {
  const name = (e && e.name) || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return ["permission_denied", "Camera permission was not given. Allow the camera for this site to use camera alerts."];
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return ["no_camera", "No camera was found on this device."];
  if (name === "NotReadableError" || name === "AbortError") return ["camera_busy", "The camera is in use by another app."];
  if (name === "NotSupportedError" || name === "TypeError") return ["camera_unsupported", "This browser cannot open the camera here (try Chrome over https)."];
  return ["camera_failed", `The camera could not start (${name || (e && e.message) || "unknown error"}).`];
}

async function openCamera(video) {
  if (!globalThis.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const e = new Error("insecure");
    e.code = ["insecure", "The camera needs a secure page (https or localhost)."];
    throw e;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 30, max: 30 } },
    });
  } catch (e) {
    e.code = cameraError(e);
    throw e;
  }
  let own = false;
  if (!video) {
    // iOS Safari only plays videos that are in the page; keep it invisible.
    video = document.createElement("video");
    video.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0";
    document.body.appendChild(video);
    own = true;
  }
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.autoplay = true;
  video.srcObject = stream;
  try {
    await video.play();
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    if (own) video.remove();
    e.code = ["camera_failed", `The camera preview could not play (${e.name || e.message}).`];
    throw e;
  }
  if (!video.videoWidth) await new Promise((r) => video.addEventListener("loadedmetadata", r, { once: true }));
  return { stream, video, own };
}

/** Rough range and closing speed from box height, a typical object height and a typical lens. */
function roughRange(d, frameW, frameH, ttc) {
  const f = Math.max(frameW, frameH) / 2 / Math.tan((LONG_SIDE_FOV_DEG / 2) * Math.PI / 180);
  const dist = f * (CLASS_H_M[d.cls] || 1.5) / Math.max(d.y2 - d.y1, 1);
  return { distance_m: Math.round(dist), closing_kmh: ttc > 0 ? Math.round((dist / ttc) * 3.6) : null };
}

/** Current TTC estimate of a track from the alerter (for overlays), or null. */
function trackTTC(alerter, trackId) {
  if (typeof alerter.ttc !== "function") return null;
  const v = alerter.ttc(trackId);
  return v === null || v === undefined || !Number.isFinite(v) ? null : v;
}

/**
 * Start camera alerts.
 * @param {object} p
 * @param {HTMLVideoElement} [p.video] element to show the camera in (optional)
 * @param {(a: {t, ttc_s, trackId, cls, kind, distance_m, closing_kmh, box}) => void} [p.onAlert]
 * @param {(s: {state: "loading"|"running"|"paused"|"error", fps, message, reason?, backend?}) => void} [p.onStatus]
 * @param {(dets: object[], info: object) => void} [p.onDetections] every processed frame (overlays)
 * @param {HTMLVideoElement|HTMLCanvasElement|{element, nextFrame}} [p.source] use this instead of the camera
 * @param {object} [p.options] see DEFAULTS
 * @returns {Promise<{stop(): void, ok: boolean, error?: string, done: Promise<void>, stats: object}>}
 */
export async function startCameraAlerts({ video, onAlert, onStatus, onDetections, source, options } = {}) {
  const opt = { ...DEFAULTS, ...(options || {}) };
  const isPull = !!(source && typeof source.nextFrame === "function");
  const simulatedClock = isPull && !source.realtime; // frame times do not depend on our speed
  const stats = { frames: 0, alerts: 0, fps: 0, infer_ms: 0, backend: null, load: null };
  let running = true, cam = null, src = null, lastState = null, lastMsg = null, lastReason = null;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });

  const status = (state, message, extra = {}) => {
    lastState = state;
    lastMsg = message;
    lastReason = extra.reason || null;
    if (onStatus) {
      try {
        onStatus({ state, fps: Math.round(stats.fps * 10) / 10, message, backend: stats.backend, infer_ms: Math.round(stats.infer_ms), ...extra });
      } catch (e) { console.error(e); }
    }
  };
  const release = () => {
    if (src) src.stop();
    if (cam) {
      cam.stream.getTracks().forEach((t) => t.stop());
      if (cam.own) cam.video.remove();
      else cam.video.srcObject = null;
    }
  };
  const fail = (reason, message) => {
    running = false;
    release();
    status("error", message, { reason });
    resolveDone();
    return { ok: false, error: reason, stop() {}, done, stats };
  };

  status("loading", "Starting the camera and the vehicle detector…");
  const [camR, detR] = await Promise.allSettled([
    source ? Promise.resolve(null) : openCamera(video),
    loadDetector({ backend: opt.backend, modelUrl: opt.modelUrl }),
  ]);
  if (camR.status === "fulfilled") cam = camR.value;
  if (camR.status === "rejected") {
    const [reason, message] = camR.reason.code || cameraError(camR.reason);
    return fail(reason, message);
  }
  if (detR.status === "rejected") {
    return fail("detector_failed", `The vehicle detector could not load (${detR.reason.message}).`);
  }
  const det = detR.value;
  stats.backend = det.backend;
  stats.load = det.timings;
  src = isPull ? pullSource(source) : liveSource(source || cam.video);

  let alerter = null, tracker = null, frameW = 0, frameH = 0, eventsSeen = 0, lastT = null;
  let dark = false, darkSince = null;
  const resetPipeline = (w, h) => {
    frameW = w;
    frameH = h;
    alerter = new TTCAlerter({ frame_w: w, frame_h: h, ...opt.ttc });
    tracker = new IoUTracker({ iouMin: opt.trackIou, maxAgeS: opt.trackMaxAgeS });
    eventsSeen = 0;
  };

  const handle = {
    ok: true,
    done,
    stats,
    get video() { return cam ? cam.video : null; },
    stop() {
      if (!running) return;
      running = false;
      release();
      resolveDone();
    },
  };
  if (cam) {
    cam.stream.getVideoTracks().forEach((tr) => tr.addEventListener("ended", () => {
      if (!running) return;
      handle.stop();
      status("error", "The camera stopped.", { reason: "camera_ended" });
    }));
  }

  const watching = det.backend === "cpu" ? "Watching the road (slow mode: no WebGL on this phone)" : "Watching the road";
  const wallTimes = [];
  const loop = async () => {
    let seq = null, lastWall = -1e9, lastStatusWall = 0;
    status("running", watching);
    while (running) {
      const f = await src.next(seq);
      if (!running || !f) break;
      seq = f.seq;
      const now = performance.now();
      const gap = 1000 / opt.maxFps - (now - lastWall);
      if (!isPull && opt.maxFps > 0 && gap > 4) {
        await new Promise((r) => setTimeout(r, gap - 2));
        continue; // then take the newest frame
      }
      if (!src.ready()) continue;
      const w = src.width(), h = src.height();
      if (!w || !h) continue;
      if (w !== frameW || h !== frameH || (lastT !== null && f.t < lastT)) resetPipeline(w, h); // rotation, video loop
      lastT = f.t;
      lastWall = now;
      const roi = roiFor(opt.roi, w, h);
      let dets;
      const t0 = performance.now();
      try {
        dets = await det.run(src.element, roi.x, roi.y, roi.w, roi.h, opt);
      } catch (e) {
        if (!running) break;
        console.error(e);
        running = false;
        release();
        status("error", `The detector failed (${e.message}).`, { reason: "detector_failed" });
        break;
      }
      if (!running) break;
      const inferMs = performance.now() - t0;
      stats.infer_ms = stats.frames ? stats.infer_ms * 0.9 + inferMs * 0.1 : inferMs;
      stats.frames += 1;
      wallTimes.push(performance.now());
      while (wallTimes.length > 2 && wallTimes[wallTimes.length - 1] - wallTimes[0] > 2000) wallTimes.shift();
      if (wallTimes.length > 1) stats.fps = ((wallTimes.length - 1) * 1000) / (wallTimes[wallTimes.length - 1] - wallTimes[0]);

      const tracked = tracker.update(f.t, dets);
      const forAlerter = tracked.map((d) => {
        const cy = (d.y1 + d.y2) / 2, hh = ((d.y2 - d.y1) * d.hScale) / 2;
        return { t: f.t, trackId: d.trackId, x1: d.x1, y1: cy - hh, x2: d.x2, y2: cy + hh, score: d.score, cls: d.cls };
      });
      const alerts = alerter.update(forAlerter);

      // Brightness of what the detector saw (the canvas still holds this frame).
      const luma = det.meanLuma();
      if (luma < opt.darkLuma) {
        if (darkSince === null) darkSince = f.t;
        if (!dark && f.t - darkSince >= opt.darkHoldS) dark = true;
      } else {
        darkSince = null;
        if (dark && luma >= opt.darkLuma + 10) dark = false;
      }

      // Status: the alerter's own low-confidence pause, then "too dark", then "too slow" (no TTC possible).
      for (; eventsSeen < alerter.events.length; eventsSeen++) {
        const ev = alerter.events[eventsSeen];
        if (ev.event === "camera_alerts_paused") {
          status("paused", "Camera alerts paused: the camera cannot see well (dark, rain or glare).", { reason: "low_confidence" });
        }
      }
      const slow = !simulatedClock && stats.frames > 10 && stats.fps < opt.minAlertFps;
      const pauseReason = alerter.paused ? "low_confidence" : dark ? "dark" : slow ? "slow" : null;
      if (pauseReason === "dark" && !(lastState === "paused" && lastReason === "dark")) {
        status("paused", "Camera alerts paused: it is too dark for the camera to see vehicles.", { reason: "dark" });
      } else if (pauseReason === "slow" && !(lastState === "paused" && lastReason === "slow")) {
        status("paused", `Camera alerts paused: this phone is too slow (${stats.fps.toFixed(1)} frames/s, alerts need ${opt.minAlertFps}).`, { reason: "slow" });
      } else if (!pauseReason && lastState === "paused") status("running", watching);

      if (now - lastStatusWall > 1000 && lastState !== "error") {
        lastStatusWall = now;
        status(lastState, lastMsg, lastReason ? { reason: lastReason } : {});
      }

      const out = tracked.map((d) => {
        const ttc = trackTTC(alerter, d.trackId);
        return { t: f.t, trackId: d.trackId, x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, score: d.score, cls: d.cls, ttc_s: ttc === null ? null : Math.round(ttc * 100) / 100 };
      });
      for (const a of alerts) {
        const d = out.find((x) => x.trackId === a.trackId);
        // The alert says "vehicle closing ahead", so only vehicles raise it. Pedestrians are still
        // detected and drawn. (Night footage: 3 of 6 alerts were on people, not vehicles.)
        if (d && GROUP[d.cls] === "person") { stats.suppressed_person_alerts = (stats.suppressed_person_alerts || 0) + 1; continue; }
        // Too dark: the detector's boxes are not trusted, so no alert (the rider has been told).
        if (dark) { stats.suppressed_dark_alerts = (stats.suppressed_dark_alerts || 0) + 1; continue; }
        stats.alerts += 1;
        const rough = d ? roughRange(d, w, h, a.ttc_s) : { distance_m: null, closing_kmh: null };
        if (onAlert) {
          try {
            onAlert({ ...a, cls: d ? d.cls : "vehicle", kind: a.kind || "vehicle_closing_ahead", ...rough, box: d ? [d.x1, d.y1, d.x2, d.y2] : null });
          } catch (e) { console.error(e); }
        }
      }
      if (onDetections) {
        try {
          onDetections(out, { t: f.t, frameW: w, frameH: h, roi, infer_ms: inferMs, fps: stats.fps, paused: alerter.paused || dark, dark, luma: Math.round(luma), frame: f.info || null });
        } catch (e) { console.error(e); }
      }
    }
    running = false;
    resolveDone();
  };
  loop();
  return handle;
}

/** One-off detection on a whole still image, video frame or canvas. Used by the test page. */
export async function detectOnce(el, options = {}) {
  const opt = { ...DEFAULTS, roi: "full", ...options };
  const det = await loadDetector({ backend: opt.backend, modelUrl: opt.modelUrl });
  const w = el.naturalWidth || el.videoWidth || el.width, h = el.naturalHeight || el.videoHeight || el.height;
  const roi = roiFor(opt.roi, w, h);
  return det.run(el, roi.x, roi.y, roi.w, roi.h, opt);
}

/** Load timings and backend of the shared detector (after it has loaded), else null. */
export async function detectorInfo() {
  if (!detectorPromise) return null;
  try {
    const d = await detectorPromise;
    return { backend: d.backend, ...d.timings, tensors: d.tf.memory().numTensors };
  } catch (e) { return null; }
}
