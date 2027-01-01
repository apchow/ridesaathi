// Export the RideSaathi pitch deck to PDF (16:9 pages) and PNG thumbnails.
//
//   node docs/deck/export.mjs                 light PDF + slide-NN.png + contact sheet + dark PDF
//   node docs/deck/export.mjs --light-only    skip the dark PDF
//   node docs/deck/export.mjs --no-png        PDFs only
//
// Writes, next to this file:
//   RideSaathi_deck.pdf        light ("day") theme, one 1920x1080 page per slide
//   RideSaathi_deck_dark.pdf   dark ("night") theme
//   slide-01.png ... 1920x1080 each, and contact_sheet.png (all slides in a grid)
//   data.js                    snapshot of the result files, so index.html also works from file://
//
// It serves the repository root on a local port (the deck reads ../../outputs/*.json and
// ../../app/data/*.json with fetch, which browsers block on file://), opens the deck in
// Chromium with Playwright, waits until every number and image has loaded, then prints.
// Needs Node 22 and Playwright with its Chromium (no install step is run here).

import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const args = new Set(process.argv.slice(2));
const WANT_DARK = !args.has('--light-only');
const WANT_PNG = !args.has('--no-png');

// Same list as SRC in deck.js (paths relative to docs/deck/).
const SOURCES = {
  crash: ['../../outputs/crash_report.json'],
  relay: ['../../outputs/relay_sweep.json'],
  latency: ['../../outputs/latency_study.json'],
  realdata: ['../../outputs/real_data_check.json'],
  nearmiss: ['../../app/data/nearmiss_eval.json', '../../outputs/nearmiss_eval.json'],
  hotspots: ['../../app/data/hotspots.json'],
  city: ['../../app/data/city.json'],
};
const SHOT_DIR = path.join(ROOT, 'docs', 'screenshots');

// ---------------------------------------------------------------- 1. snapshot for file:// viewing
function writeSnapshot() {
  const files = {};
  const status = {};
  for (const [key, paths] of Object.entries(SOURCES)) {
    status[key] = null;
    for (const rel of paths) {
      const abs = path.resolve(HERE, rel);
      if (!fs.existsSync(abs)) continue;
      try {
        files[rel] = JSON.parse(fs.readFileSync(abs, 'utf8'));
        status[key] = path.relative(ROOT, abs);
        break;
      } catch (e) {
        console.warn(`  ! ${path.relative(ROOT, abs)} is not valid JSON: ${e.message}`);
      }
    }
  }
  const screenshots = fs.existsSync(SHOT_DIR)
    ? fs.readdirSync(SHOT_DIR).filter((n) => /\.(png|jpe?g|webp)$/i.test(n)).sort()
    : [];
  const snap = { generated: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), files, screenshots };
  fs.writeFileSync(
    path.join(HERE, 'data.js'),
    '// Written by docs/deck/export.mjs. Snapshot of the result files, used only when index.html is opened\n' +
      '// from disk (file://). Over http the deck reads the live files instead. Do not edit by hand.\n' +
      'window.DECK_SNAPSHOT = ' + JSON.stringify(snap) + ';\n',
  );
  return { status, screenshots };
}

// ---------------------------------------------------------------- 2. static server (repo root)
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json',
};
function serve() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const abs = path.resolve(ROOT, '.' + decodeURIComponent(url.pathname));
      if (!abs.startsWith(ROOT)) { res.writeHead(403).end(); return; }
      if (!fs.existsSync(abs)) { res.writeHead(404).end('not found'); return; }
      const st = fs.statSync(abs);
      if (st.isDirectory()) {
        const names = fs.readdirSync(abs).sort();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end('<!doctype html><ul>' + names.map((n) => `<li><a href="${encodeURIComponent(n)}">${n}</a></li>`).join('') + '</ul>');
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(abs).pipe(res);
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------- 3. render
async function openDeck(browser, base, theme) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/data\.js|404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(`${base}/docs/deck/index.html?export=1&theme=${theme}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__deckReady === true, null, { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  return { page, errors };
}

async function main() {
  console.log('RideSaathi deck export');
  const { status, screenshots } = writeSnapshot();
  for (const [k, v] of Object.entries(status)) console.log(`  ${v ? 'ok     ' : 'PENDING'} ${k.padEnd(9)} ${v || SOURCES[k].map((p) => p.replace(/^(\.\.\/)+/, '')).join(' or ')}`);
  console.log(`  screenshots: ${screenshots.length ? screenshots.join(', ') : 'none yet (docs/screenshots/)'}`);

  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    // light: PDF + PNGs
    const { page, errors } = await openDeck(browser, base, 'light');
    const status2 = await page.evaluate(() => window.__deckStatus);
    const n = await page.locator('.slide').count();
    await page.emulateMedia({ media: 'screen' });
    await page.pdf({ path: path.join(HERE, 'RideSaathi_deck.pdf'), width: '1920px', height: '1080px', printBackground: true, preferCSSPageSize: true });
    console.log(`  wrote docs/deck/RideSaathi_deck.pdf (${n} slides)`);
    if (WANT_PNG) {
      for (const f of fs.readdirSync(HERE)) if (/^slide-\d+\.png$/.test(f)) fs.unlinkSync(path.join(HERE, f));
      const handles = await page.locator('.slide').elementHandles();
      for (let i = 0; i < handles.length; i++) {
        await handles[i].screenshot({ path: path.join(HERE, `slide-${String(i + 1).padStart(2, '0')}.png`) });
      }
      console.log(`  wrote docs/deck/slide-01.png ... slide-${String(n).padStart(2, '0')}.png`);
      // contact sheet
      const sheet = await browser.newPage({ viewport: { width: 1800, height: 800 }, deviceScaleFactor: 1 });
      const imgs = Array.from({ length: n }, (_, i) => `${base}/docs/deck/slide-${String(i + 1).padStart(2, '0')}.png`);
      await sheet.setContent(`<!doctype html><body style="margin:0;background:#1b2421;padding:24px;display:grid;grid-template-columns:repeat(4,1fr);gap:18px;font:600 15px/1 system-ui;color:#c9cfc6">` +
        imgs.map((u, i) => `<figure style="margin:0"><img src="${u}" style="width:100%;display:block;border-radius:8px"><figcaption style="padding-top:7px">${i + 1}</figcaption></figure>`).join('') + '</body>');
      await sheet.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
      await sheet.screenshot({ path: path.join(HERE, 'contact_sheet.png'), fullPage: true });
      await sheet.close();
      console.log('  wrote docs/deck/contact_sheet.png');
    }
    if (errors.length) console.log('  page errors:\n    ' + errors.join('\n    '));
    console.log(`  loaded in page: ${status2.loaded.join(', ')}${status2.missing.length ? ' · pending: ' + status2.missing.join(', ') : ''}`);
    await page.close();

    if (WANT_DARK) {
      const dark = await openDeck(browser, base, 'dark');
      await dark.page.pdf({ path: path.join(HERE, 'RideSaathi_deck_dark.pdf'), width: '1920px', height: '1080px', printBackground: true, preferCSSPageSize: true });
      console.log('  wrote docs/deck/RideSaathi_deck_dark.pdf');
      await dark.page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
