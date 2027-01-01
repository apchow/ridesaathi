// Replay a video through the app's own camera pipeline in Node, with no browser.
//
//   node tools/replay_video_node.mjs VIDEO.mp4 OUT.json [FPS] [MAX_SECONDS]
//
// Uses the same camera.js (detector, IoU tracker, TTC alerter, pause rules) as the app, on
// TF.js's CPU backend. ffmpeg decodes the video to RGBA frames at FPS (default 5) and the
// frames are fed on the video's own clock, so the result does not depend on how fast this
// machine is. Small DOM stand-ins (script loading, a 2D canvas that draws, resizes and reads pixels)
// replace the browser. Needs ffmpeg on PATH. Slow: a few seconds of CPU per frame.
// Also records the mean brightness (luma, 0-255) of each frame, the number the "too dark"
// pause in camera.js reads.
import fs from "node:fs";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const [, , videoPath, outPath, fpsArg, maxArg] = process.argv;
if (!videoPath || !outPath) {
  console.error("usage: node tools/replay_video_node.mjs VIDEO OUT.json [FPS] [MAX_SECONDS]");
  process.exit(2);
}
const FPS = +fpsArg || 5;
const MAX_S = +maxArg || Infinity;

// ---- DOM stand-ins ------------------------------------------------------------------
globalThis.window = globalThis;
globalThis.self = globalThis;

class FakeCtx {
  constructor(c) { this.c = c; this.fillStyle = "#000"; }
  getImageData() { return { data: this.c.data, width: this.c.width, height: this.c.height }; }
  fillRect(x, y, w, h) {
    const m = /^#(.)(.)(.)$/.exec(this.fillStyle);
    const v = m ? m.slice(1).map((s) => parseInt(s + s, 16)) : [0, 0, 0];
    const { data, width } = this.c;
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
      const k = (j * width + i) * 4;
      data[k] = v[0]; data[k + 1] = v[1]; data[k + 2] = v[2]; data[k + 3] = 255;
    }
  }
  // drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh) with bilinear sampling, like a browser canvas
  drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh) {
    const out = this.c.data, W = this.c.width;
    const s = src.data, SW = src.width, SH = src.height;
    for (let j = 0; j < dh; j++) {
      const fy = Math.min(Math.max(sy + ((j + 0.5) * sh) / dh - 0.5, 0), SH - 1);
      const y0 = Math.floor(fy), y1 = Math.min(y0 + 1, SH - 1), wy = fy - y0;
      for (let i = 0; i < dw; i++) {
        const fx = Math.min(Math.max(sx + ((i + 0.5) * sw) / dw - 0.5, 0), SW - 1);
        const x0 = Math.floor(fx), x1 = Math.min(x0 + 1, SW - 1), wx = fx - x0;
        const o = ((dy + j) * W + dx + i) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const a = s[(y0 * SW + x0) * 4 + ch], b = s[(y0 * SW + x1) * 4 + ch];
          const c = s[(y1 * SW + x0) * 4 + ch], d = s[(y1 * SW + x1) * 4 + ch];
          out[o + ch] = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
        }
        out[o + 3] = 255;
      }
    }
  }
}
class FakeCanvas {
  set width(v) { this._w = v; this._alloc(); }
  get width() { return this._w || 0; }
  set height(v) { this._h = v; this._alloc(); }
  get height() { return this._h || 0; }
  _alloc() { if (this._w && this._h) this.data = new Uint8Array(this._w * this._h * 4); }
  getContext() { return (this._ctx ||= new FakeCtx(this)); }
}
globalThis.document = {
  createElement(tag) {
    if (tag === "canvas") return new FakeCanvas();
    if (tag === "script") return { set src(u) { this._src = u; } };
    throw new Error("no stand-in for <" + tag + ">");
  },
  head: {
    appendChild(s) {
      try {
        vm.runInThisContext(fs.readFileSync(fileURLToPath(s._src), "utf8"), { filename: s._src });
        setTimeout(() => s.onload && s.onload());
      } catch (e) {
        setTimeout(() => s.onerror && s.onerror(e));
      }
    },
  },
};

// ---- frames from ffmpeg -------------------------------------------------------------
const probe = await new Promise((res, rej) => {
  const p = spawn("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", videoPath]);
  let o = ""; p.stdout.on("data", (d) => (o += d)); p.on("close", (c) => (c ? rej(new Error("ffprobe failed")) : res(o.trim())));
});
const [VW, VH] = probe.split(",").map(Number);
const FRAME = VW * VH * 4;
const ff = spawn("ffmpeg", ["-v", "error", "-i", videoPath, "-vf", `fps=${FPS}`, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
let buf = Buffer.alloc(0), ended = false, waiting = null;
ff.stdout.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  if (buf.length >= FRAME * 3) ff.stdout.pause();
  if (waiting && buf.length >= FRAME) { const w = waiting; waiting = null; w(); }
});
ff.stdout.on("end", () => { ended = true; if (waiting) { const w = waiting; waiting = null; w(); } });
async function readFrame() {
  while (buf.length < FRAME && !ended) { ff.stdout.resume(); await new Promise((r) => (waiting = r)); }
  if (buf.length < FRAME) return null;
  const f = new Uint8Array(buf.subarray(0, FRAME));
  buf = buf.subarray(FRAME);
  if (buf.length < FRAME * 3) ff.stdout.resume();
  return f;
}

// ---- run the app's pipeline ---------------------------------------------------------
const cameraUrl = new URL("../app/js/camera.js", import.meta.url);
const { startCameraAlerts } = await import(cameraUrl.href);
// tf.io's HTTP loader cannot read file: URLs, so hand it the model from disk.
const modelDir = fileURLToPath(new URL("../app/vendor/coco-ssd/lite_mobilenet_v2/", import.meta.url));
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => {
  const s = String(u);
  if (s.startsWith("file:")) {
    const p = fileURLToPath(s);
    const body = fs.readFileSync(p);
    return new Response(body, { status: 200, headers: { "content-type": p.endsWith(".json") ? "application/json" : "application/octet-stream" } });
  }
  return realFetch(u, init);
};

const el = { width: VW, height: VH, data: null };
let i = 0, lastT = 0;
const lumas = [];
const source = {
  element: el,
  async nextFrame() {
    if (i / FPS >= MAX_S) return null;
    const f = await readFrame();
    if (!f) return null;
    el.data = f;
    let sum = 0, n = 0;
    for (let k = 0; k < f.length; k += 4 * 37) { sum += 0.299 * f[k] + 0.587 * f[k + 1] + 0.114 * f[k + 2]; n++; }
    lumas.push(+(sum / n).toFixed(1));
    lastT = i / FPS;
    i++;
    if (i % 25 === 0) process.stderr.write(`  ${i} frames\n`);
    return { t: lastT };
  },
  stop() { ff.kill(); },
};
const alerts = [], statuses = [], dets = [];
const onStatus = (s) => {
  const L = statuses[statuses.length - 1];
  if (!L || L.state !== s.state || L.reason !== (s.reason || null)) statuses.push({ video_t: +lastT.toFixed(2), state: s.state, reason: s.reason || null, message: s.message });
};
const handle = await startCameraAlerts({
  source,
  onAlert: (a) => alerts.push({ video_t: +lastT.toFixed(2), ...a }),
  onStatus,
  onDetections: (d, info) => dets.push({ video_t: +lastT.toFixed(2), paused: info.paused, dets: d.map((x) => ({ ...x, x1: Math.round(x.x1), y1: Math.round(x.y1), x2: Math.round(x.x2), y2: Math.round(x.y2), score: +x.score.toFixed(3) })) }),
  options: { maxFps: FPS, backend: "cpu", modelUrl: pathToFileURL(modelDir + "model.json").href },
});
if (!handle.ok) { console.error("camera pipeline failed", statuses); process.exit(1); }
await handle.done;
const result = { video: videoPath.split("/").pop(), fps: FPS, frames: i, width: VW, height: VH, backend: handle.stats.backend, alerts, statuses, suppressed_person_alerts: handle.stats.suppressed_person_alerts || 0, lumas, dets };
fs.writeFileSync(outPath, JSON.stringify(result));
console.log(JSON.stringify({ video: result.video, frames: i, alerts: alerts.length, statuses: statuses.map((s) => `${s.video_t}:${s.state}${s.reason ? "/" + s.reason : ""}`) }));
