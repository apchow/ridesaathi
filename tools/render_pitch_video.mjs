// Render docs/video (three.js) to numbered JPEG frames, one per 1/FPS second, then mux with ffmpeg.
//   python3 -m http.server 8800 --directory .            (from the repo root)
//   node tools/render_pitch_video.mjs frames_dir 24 [port]
// Needs Playwright with Chromium.
import { chromium } from 'playwright';
import fs from 'node:fs';
const [, , outDir, fpsArg, portArg] = process.argv;
if (!outDir) { console.error('usage: node tools/render_pitch_video.mjs OUT_DIR [FPS] [PORT]'); process.exit(2); }
const FPS = +fpsArg || 24, PORT = +portArg || 8800;
fs.mkdirSync(outDir, { recursive: true });
const b = await chromium.launch({ args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
p.on('pageerror', (e) => { console.error('page error', e.message); });
await p.goto(`http://127.0.0.1:${PORT}/docs/video/index.html`);
await p.waitForFunction('window.ready', null, { timeout: 300000 });
if ((await p.evaluate('window.ready')) !== true) throw new Error('page failed to load');
const total = await p.evaluate('window.totalDuration');
const n = Math.ceil(total * FPS);
console.log(`rendering ${n} frames (${total.toFixed(1)} s at ${FPS} fps)`);
const t0 = Date.now();
for (let f = 0; f < n; f++) {
  await p.evaluate((t) => window.renderAt(t), f / FPS);
  await p.screenshot({ path: `${outDir}/f${String(f).padStart(6, '0')}.jpg`, type: 'jpeg', quality: 90 });
  if (f % 200 === 0) console.log(`frame ${f}/${n}  ${((Date.now() - t0) / 1000).toFixed(0)} s elapsed`);
}
console.log('done', ((Date.now() - t0) / 1000).toFixed(0), 's');
await b.close();
