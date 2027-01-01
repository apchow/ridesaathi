// Offline replay of the app's camera pipeline over a folder of frames, on the video's own clock.
//
//   1. extract frames:  ffmpeg -i VIDEO -vf fps=5 -q:v 3 frames/f%05d.jpg
//   2. serve the app:   python3 -m http.server 8790 --directory app
//   3. replay:          node tools/replay_video.mjs frames 5 results.json [frame_count] [port]
//
// Uses the same camera.js, detector, tracker and TTC alerter as the app, with default settings.
// Needs Playwright with Chromium (npm i playwright && npx playwright install chromium).
import { chromium } from 'playwright';
import fs from 'node:fs';

const [, , framesDir, fpsArg, outPath, limitArg, portArg] = process.argv;
if (!framesDir || !outPath) {
  console.error('usage: node tools/replay_video.mjs FRAMES_DIR FPS OUT.json [FRAME_COUNT] [PORT]');
  process.exit(2);
}
const FPS = +fpsArg || 5;
const PORT = +portArg || 8790;
const available = fs.readdirSync(framesDir).filter((f) => /^f\d{5}\.jpg$/.test(f)).length;
const LIMIT = Math.min(+limitArg || available, available);

const b = await chromium.launch({ args: ['--no-sandbox'] });
const p = await b.newPage();
await p.route('**/frames/*.jpg', (r) => {
  const n = r.request().url().split('/').pop();
  r.fulfill({ path: `${framesDir}/${n}`, contentType: 'image/jpeg' });
});
await p.goto(`http://127.0.0.1:${PORT}/camera-test.html`);
const result = await p.evaluate(async ({ FPS, LIMIT }) => {
  const { startCameraAlerts } = await import('/js/camera.js');
  const img = document.createElement('img');
  let i = 0, lastT = 0, stopped = false;
  const alerts = [], statuses = [], dets = [];
  const source = {
    element: img,
    async nextFrame() {
      if (stopped || i >= LIMIT) return null;
      const n = String(i + 1).padStart(5, '0');
      i++;
      await new Promise((res, rej) => {
        img.onload = res;
        img.onerror = () => rej(new Error('frame ' + n));
        img.src = `/frames/f${n}.jpg`;
      });
      lastT = (i - 1) / FPS;
      return { t: lastT };
    },
    stop() { stopped = true; },
  };
  const last = () => statuses[statuses.length - 1];
  const onAlert = (a) => alerts.push({ video_t: +lastT.toFixed(2), ...a });
  const onStatus = (s) => {
    const L = last();
    if (!L || L.state !== s.state || L.reason !== s.reason || L.message !== s.message)
      statuses.push({ video_t: +lastT.toFixed(2), ...s });
  };
  const onDetections = (d) => dets.push({ video_t: +lastT.toFixed(2), dets: JSON.parse(JSON.stringify(d)) });
  const handle = await startCameraAlerts({ source, onAlert, onStatus, onDetections, options: { maxFps: FPS } });
  await handle.done;
  return { fps: FPS, frames: i, alerts, statuses, dets, backend: handle.stats && handle.stats.backend };
}, { FPS, LIMIT });

fs.writeFileSync(outPath, JSON.stringify(result));
const withDets = result.dets.filter((c) => (Array.isArray(c.dets) ? c.dets : c.dets.dets || []).length > 0).length;
console.log(`frames ${result.frames}  alerts ${result.alerts.length}  frames_with_detections ${withDets}  backend ${result.backend}`);
await b.close();
