// End-to-end check of camera alerts in headless Chromium: the real detector (COCO-SSD lite on
// TensorFlow.js) -> IoU tracker -> TTC alerter, driven through app/camera-test.html.
//
//   CAMERA_TEST_IMAGE=/path/photo-with-a-car.jpg node e2e/camera.mjs
//
// The photo is zoomed as a camera would see the vehicle getting closer at a known speed, so the
// true time to collision is known. Checks: the detector finds the vehicle; our fast post-processing
// matches the reference coco-ssd detect(); a closing vehicle gives exactly one alert near TTC 2 s
// with one track id; a steady vehicle and one in the next lane give none; the live camera path
// (Chromium's fake camera) runs and stops cleanly; a denied camera gives an error status, not a
// crash. Optional: CAMERA_TEST_VIDEO=/path/clip.mp4 also runs a real video (report only).
// Skips (exit 0) when CAMERA_TEST_IMAGE is not set; exits 1 on any failed check.
// Other env: CAMERA_APP_DIR (default: ./app), CAMERA_E2E_JSON (write the full results there).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = resolve(process.env.CAMERA_APP_DIR || `${ROOT}/app`);
const IMAGE = process.env.CAMERA_TEST_IMAGE;
const VIDEO = process.env.CAMERA_TEST_VIDEO;

if (!IMAGE) {
  console.log("SKIP e2e/camera.mjs: set CAMERA_TEST_IMAGE to a photo with a car, bus or truck in it, e.g.\n" +
    "  CAMERA_TEST_IMAGE=/path/to/road.jpg node e2e/camera.mjs\n(no test photo is kept in the repo: licences)");
  process.exit(0);
}
if (!existsSync(IMAGE)) { console.error(`CAMERA_TEST_IMAGE not found: ${IMAGE}`); process.exit(1); }

const { chromium } = require("playwright");
const results = { image: IMAGE, checks: [] };
let failed = 0;
function check(name, ok, detail = "") {
  results.checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

async function waitForServer(url, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if ((await fetch(url)).ok) return; } catch (e) { /* not yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not start: ${url}`);
}

const port = await freePort();
const server = spawn("python3", ["-m", "http.server", "--bind", "127.0.0.1", "--directory", APP, String(port)], { stdio: "ignore" });
const base = `http://127.0.0.1:${port}`;
let browser;
try {
  await waitForServer(`${base}/camera-test.html`);
  browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await ctx.grantPermissions(["camera"], { origin: base });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${base}/camera-test.html`);
  await page.waitForFunction(() => window.cameraTest && window.cameraTest.ready);

  // 1. Detector loads (lazily) and reports its backend and timings.
  const t0 = Date.now();
  const info = await page.evaluate(() => window.cameraTest.loadDetector());
  results.detector = info;
  check("detector loads", !!info && (info.backend === "webgl" || info.backend === "cpu"),
    `${info && info.backend}, scripts ${info && info.scripts_ms} ms, model ${info && info.model_ms} ms, warm-up ${info && info.warmup_ms} ms, total ${info && info.total_ms} ms (wall ${Date.now() - t0} ms)`);

  // 2. The photo: the detector must find a vehicle to approach.
  await page.click('[data-src="synthetic"]');
  await page.setInputFiles("#imgInput", IMAGE);
  await page.waitForFunction(() => window.cameraTest.photo() !== null);
  const photo = await page.evaluate(() => window.cameraTest.photo());
  results.photo = photo;
  const tgt = photo && photo.target;
  check("detector finds a vehicle in the photo", !!tgt && tgt.score >= 0.5,
    tgt ? `${tgt.cls} ${tgt.score.toFixed(2)}, box height ${Math.round(tgt.y2 - tgt.y1)} px of ${photo.height}` : "none");
  if (!tgt) throw new Error("no vehicle in the test photo: use a photo with a clear car, bus or truck");

  // 3. Our post-processing (GPU class filter + JS NMS on a 300x300 canvas) vs the reference
  //    coco-ssd detect() (full-size input, its own NMS) on the same photo.
  const ref = await page.evaluate(async () => {
    const load = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    await load("vendor/tfjs/tf-backend-cpu.es2017.min.js"); // coco-ssd runs its NMS on the CPU backend
    await load("vendor/coco-ssd/coco-ssd.min.js");
    const m = await window.cocoSsd.load({ modelUrl: new URL("vendor/coco-ssd/lite_mobilenet_v2/model.json", location.href).href });
    const img = document.createElement("img");
    img.src = URL.createObjectURL(document.querySelector("#imgInput").files[0]);
    await img.decode();
    const out = await m.detect(img, 20, 0.5);
    m.dispose();
    return out.map((o) => ({ cls: o.class, score: o.score, x1: o.bbox[0], y1: o.bbox[1], x2: o.bbox[0] + o.bbox[2], y2: o.bbox[1] + o.bbox[3] }));
  });
  const KEEP = ["person", "bicycle", "car", "motorcycle", "bus", "truck"];
  const iou = (a, b) => { const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1); return w <= 0 || h <= 0 ? 0 : (w * h) / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - w * h); };
  const refKeep = ref.filter((r) => KEEP.includes(r.cls));
  const ours = photo.dets;
  const matched = refKeep.map((r) => Math.max(0, ...ours.map((o) => iou(o, r))));
  results.reference = { ref, matched };
  check("matches reference coco-ssd detect() on the photo", refKeep.length > 0 && matched.every((v) => v >= 0.6),
    `${refKeep.length} reference boxes (score >= 0.5), best IoU with ours: ${matched.map((v) => v.toFixed(2)).join(", ")}`);

  // 4. Closing at 29 km/h from 30 m: one alert when the true TTC is near 2 s, one track id.
  const closing = await page.evaluate(() => window.cameraTest.runSynthetic({ d0: 30, speedMps: 29 / 3.6, lateralM: 0, fps: 15, realtime: false, roi: "center", shakePx: 2, seed: 1 }));
  results.closing = closing;
  const al = closing.alerts;
  const tf = closing.frames.filter((f) => f.target);
  const firstSeen = tf[0];
  const upTo = al.length ? tf.filter((f) => f.t <= al[0].t) : tf;
  const ids = [...new Set(upTo.map((f) => f.target.trackId))];
  check("closing vehicle: exactly one alert", al.length === 1, `${al.length} alert(s)`);
  if (al.length) {
    const a = al[0];
    // An ideal detector would alert at a true TTC of about 1.7 s (the alerter's 0.6 s line fit lags
    // by about 0.3 s). SSD boxes do not grow exactly in proportion to the vehicle (they snap between
    // anchor sizes, about +-5-10 %), which moves the alert by a few tenths of a second either way.
    check("closing vehicle: alert when the true TTC is 1.2-2.6 s", a.trueTTC >= 1.2 && a.trueTTC <= 2.6,
      `alert at t=${a.t.toFixed(2)} s, true TTC ${a.trueTTC.toFixed(2)} s (distance ${a.d.toFixed(1)} m), estimated TTC ${a.ttc_s.toFixed(2)} s; true TTC hits 2.0 s at t=${closing.params.expected_t_ttc2.toFixed(2)} s`);
    check("closing vehicle: estimated TTC within 0.6 s of the truth", Math.abs(a.ttc_s - a.trueTTC) <= 0.6, `${a.ttc_s.toFixed(2)} vs ${a.trueTTC.toFixed(2)} s`);
  }
  check("closing vehicle: tracker keeps one id", ids.length === 1,
    `ids ${ids.join(",")}; vehicle first detected at ${firstSeen ? firstSeen.d.toFixed(1) + " m (box " + Math.round(firstSeen.target.h) + " px, score " + firstSeen.target.score.toFixed(2) + ")" : "never"}; detected in ${tf.length}/${closing.frames.length} frames`);

  // 5. A vehicle that keeps its distance (12 m): no alert.
  const steady = await page.evaluate(() => window.cameraTest.runSynthetic({ d0: 12, speedMps: 0, lateralM: 0, fps: 15, realtime: false, roi: "center", shakePx: 2, seed: 2 }));
  results.steady = steady;
  const sDet = steady.frames.filter((f) => f.target).length;
  check("steady vehicle: detected but no alert", steady.alerts.length === 0 && sDet >= steady.frames.length * 0.8,
    `${steady.alerts.length} alert(s), detected in ${sDet}/${steady.frames.length} frames`);

  // 6. Closing as fast but 3.5 m to the side (next lane): no alert.
  const passing = await page.evaluate(() => window.cameraTest.runSynthetic({ d0: 30, speedMps: 29 / 3.6, lateralM: 3.5, fps: 15, realtime: false, roi: "full", shakePx: 2, seed: 3 }));
  results.passing = passing;
  const pDet = passing.frames.filter((f) => f.target).length;
  check("vehicle in the next lane: no alert", passing.alerts.length === 0 && pDet > 10,
    `${passing.alerts.length} alert(s), detected in ${pDet}/${passing.frames.length} frames`);

  // Timing on this machine.
  const inf = [closing, steady, passing].flatMap((r) => r.frames.map((f) => f.infer_ms)).filter((x) => x > 0);
  results.timing = { backend: info.backend, infer_ms_median: median(inf), infer_ms_p90: [...inf].sort((a, b) => a - b)[Math.floor(inf.length * 0.9)], frames: inf.length };
  const gl = await page.evaluate(() => { const g = document.createElement("canvas").getContext("webgl2"); const e = g && g.getExtension("WEBGL_debug_renderer_info"); return g ? g.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : g.RENDERER) : "none"; });
  results.timing.renderer = gl;
  console.log(`INFO  inference: median ${Math.round(results.timing.infer_ms_median)} ms, p90 ${Math.round(results.timing.infer_ms_p90)} ms per frame over ${inf.length} frames (${info.backend}; renderer: ${gl})`);

  // 7. Live camera path with Chromium's fake camera: opens, runs, stops and releases the camera.
  const live = await page.evaluate(async () => {
    await window.cameraTest.stop();
    const m = await import("./js/camera.js");
    const states = [];
    let frames = 0;
    const h = await m.startCameraAlerts({ onStatus: (s) => states.push(s.state + (s.reason ? ":" + s.reason : "")), onDetections: () => { frames += 1; } });
    const t0 = performance.now();
    while (frames < 3 && performance.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 100));
    const tracks = h.video && h.video.srcObject ? h.video.srcObject.getTracks() : [];
    const wh = h.video ? [h.video.videoWidth, h.video.videoHeight] : null;
    h.stop();
    await h.done;
    return { ok: h.ok, frames, states, size: wh, ended: tracks.map((t) => t.readyState), leftover: document.querySelectorAll("body > video").length };
  });
  results.live = live;
  check("live camera: starts, processes frames, stops and releases the camera",
    live.ok && live.frames >= 3 && live.ended.length > 0 && live.ended.every((s) => s === "ended") && live.leftover === 0,
    `${live.frames} frames at ${live.size && live.size.join("x")}, states ${[...new Set(live.states)].join(" > ")}, tracks ${live.ended.join(",")}`);

  // 8. Camera permission denied: error status, no exception. (A browser without the flag that
  //    accepts camera prompts; headless Chromium then denies the prompt.)
  const b2 = await chromium.launch({ args: ["--use-fake-device-for-media-stream"] });
  const p2 = await (await b2.newContext()).newPage();
  await p2.goto(`${base}/camera-test.html`);
  const denied = await p2.evaluate(async () => {
    const m = await import("./js/camera.js");
    const states = [];
    const h = await m.startCameraAlerts({ onStatus: (s) => states.push(s) });
    return { ok: h.ok, error: h.error, last: states[states.length - 1] };
  });
  await b2.close();
  results.denied = denied;
  check("camera denied: error status, no crash", denied.ok === false && denied.last.state === "error" && /permission|camera/.test(denied.error),
    `${denied.error}: "${denied.last.message}"`);

  // 9. Optional: a real road video, every frame on a simulated clock (report only).
  if (VIDEO) {
    await page.click('[data-src="file"]');
    await page.setInputFiles("#fileInput", VIDEO);
    const secs = +(process.env.CAMERA_TEST_VIDEO_SECONDS || 20);
    const vr = await page.evaluate(async (secs) => {
      // secs = wall-clock budget for the video run
      const r = window.cameraTest.runFile(true, 10);
      setTimeout(() => window.cameraTest.stop(), secs * 1000);
      return r;
    }, secs);
    const vf = vr ? vr.frames : [];
    const withVeh = vf.filter((f) => f.dets.some((d) => ["car", "bus", "truck", "motorcycle"].includes(d.cls) && d.score >= 0.5)).length;
    const paused = vr ? vr.statuses.filter((s, i, a) => s.state === "paused" && (i === 0 || a[i - 1].state !== "paused")).length : 0;
    results.video = { file: VIDEO, frames: vf.length, frames_with_vehicle: withVeh, alerts: vr ? vr.alerts : [], paused_events: paused };
    console.log(`INFO  real video: ${vf.length} frames processed (10 fps, first ${Math.round(vf.length / 10)} s), vehicle (score >= 0.5) in ${withVeh}, alerts ${vr ? vr.alerts.length : 0}, pause events ${paused}`);
  }

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  check("run", false, e.stack || e.message);
} finally {
  if (browser) await browser.close();
  server.kill();
}
if (process.env.CAMERA_E2E_JSON) writeFileSync(process.env.CAMERA_E2E_JSON, JSON.stringify(results, null, 1));
console.log(failed ? `\n${failed} check(s) failed` : "\nall camera checks passed");
process.exit(failed ? 1 : 0);
