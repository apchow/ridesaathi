// End-to-end check of the city dashboard and the SOS test inbox against the real pilot server.
//
//   node e2e/dashboards.mjs            (needs Python with the repo's requirements and Playwright's Chromium)
//
// Starts `python -m ridesaathi.server` on a free port with a temporary inbox, opens both pages in
// Chromium, checks that they render and update live, and writes screenshots to docs/screenshots/:
// city_light.png, city_dark.png (1440x900), inbox_light.png, inbox_dark.png (1280x800), all at 2x.
// Everything shown is simulated or sample data; the inbox is a test inbox.

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = path.join(ROOT, "docs", "screenshots");
const PY = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  return !!ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

// ---- SOS packet, byte for byte as ridesaathi/relay/packet.py ----------------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function packet({ msgId = randomBytes(8), tUnix, lat, lon, severity, clip = true, unanswered = true, hospitalIndex = null, hops = 0, battery = 100 }) {
  const b = Buffer.alloc(32);
  b.writeUInt8(0x52, 0);
  b.writeUInt8(1, 1);
  msgId.copy(b, 2);
  b.writeUInt32BE(Math.floor(tUnix) >>> 0, 10);
  b.writeInt32BE(Math.round(lat * 1e6), 14);
  b.writeInt32BE(Math.round(lon * 1e6), 18);
  b.writeUInt8(["low", "moderate", "high"].indexOf(severity), 22);
  b.writeUInt8((clip ? 1 : 0) | (unanswered ? 2 : 0), 23);
  b.writeUInt16BE(hospitalIndex == null ? 0xffff : hospitalIndex, 24);
  b.writeUInt8(hops, 26);
  b.writeUInt8(battery, 27);
  b.writeUInt32BE(crc32(b.subarray(0, 28)), 28);
  return { hex: b.toString("hex"), msgId: msgId.toString("hex"), msgBytes: msgId };
}

/** Hospital choice from the repo's router (SAMPLE list), the same suggestion the rider app makes. */
function chooseHospital(lat, lon, severity) {
  const code = `import json; from ridesaathi.routing.router import choose, load
hs = load(); c = choose(${lat}, ${lon}, ${JSON.stringify(severity)}, hs)
by = {h.id: (i, h) for i, h in enumerate(hs)}; i, h = by[c["hospital_id"]]; n = by[c["nearest_id"]][1]
c.update(nearest_name=n.name, trauma_level=h.trauma_level, ct_24x7=h.ct_24x7, neurosurgery=h.neurosurgery)
print(json.dumps({"index": i, "hospital": c}))`;
  return JSON.parse(execFileSync(PY, ["-c", code], { cwd: ROOT, encoding: "utf8" }));
}

/** 60 s along 4th Main at 36 km/h with one hard brake to a stop near a planted crossing (simulated). */
function hardBrakeRide(device) {
  const M_LAT = 111320, M_LON = M_LAT * Math.cos((12.95 * Math.PI) / 180);
  const v = [...Array(12).fill(10), 6, 2, 0, 0, 0, 3, 6, 9, ...Array(40).fill(10)];
  let x = 20;
  const t0 = Math.floor(Date.now() / 1000);
  return {
    device, samples: v.map((s, i) => {
      const sample = { t: t0 + i, lat: 12.95 + 600 / M_LAT, lon: 79.19 + x / M_LON, speed_mps: s };
      x += s;
      return sample;
    }),
  };
}

async function api(base, method, p, body) {
  const r = await fetch(base + p, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json() };
}

function lum(rgb) {
  const [r, g, b] = rgb.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => v / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function watchPage(page, base, label) {
  const errors = [], foreign = [];
  page.on("pageerror", (e) => errors.push(`${label}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${label}: ${m.text()}`); });
  page.on("request", (r) => {
    const u = r.url();
    if (!u.startsWith(base) && !u.startsWith("data:") && !u.startsWith("blob:")) foreign.push(u);
  });
  return { errors, foreign };
}

// ------------------------------------------------------------------------------------------------
async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(path.join(os.tmpdir(), "ridesaathi-e2e-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/`;
  const server = spawn(PY, ["-m", "ridesaathi.server", "--port", String(port), "--inbox", path.join(tmp, "inbox.jsonl"), "--quiet"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let serverLog = "";
  server.stdout.on("data", (d) => { serverLog += d; });
  server.stderr.on("data", (d) => { serverLog += d; });
  let browser;
  try {
    // ---- server up, engine ready ----
    let health = null;
    for (let i = 0; i < 100 && !health; i++) {
      try { health = (await api(base, "GET", "api/health")).json; } catch { await sleep(200); }
    }
    if (!check("server answers /api/health", health && health.ok, health ? `port ${port}` : serverLog.slice(-400))) throw new Error("server did not start");
    const t0 = Date.now();
    while (health.engine === "loading" && Date.now() - t0 < 180_000) {
      await sleep(500);
      health = (await api(base, "GET", "api/health")).json;
    }
    check("near-miss engine live", health.engine === "live", `engine ${health.engine}${health.engine_error ? `: ${health.engine_error}` : ""}`);
    const doc = (await api(base, "GET", "api/hotspots")).json;
    const city = JSON.parse(readFileSync(path.join(ROOT, "app", "data", "city.json"), "utf8"));
    const nZones = city.simulation_truth.zones.length;

    browser = await chromium.launch();

    // ================================== city dashboard ==================================
    const cctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "light", acceptDownloads: true });
    const cp = await cctx.newPage();
    const cw = watchPage(cp, base, "city");
    await cp.goto(base + "city.html");
    await cp.waitForSelector("body[data-ready='1']", { timeout: 15000 });
    const roads = await cp.locator("#map line.road").count();
    check("map draws every street", roads === city.streets.length, `${roads} of ${city.streets.length}`);
    const hsN = await cp.locator("#map g.hs").count();
    check("map draws every hotspot", hsN === doc.hotspots.length && hsN > 0, `${hsN} circles, ${doc.hotspots.length} hotspots`);
    const heatN = await cp.locator("#map g[filter] circle").count();
    check("heat layer drawn", heatN === doc.heat.length && heatN > 0, `${heatN} cells`);
    const rows = await cp.locator("#hot-table tbody tr[data-id]").count();
    check("ranked table has a row per hotspot", rows === doc.hotspots.length, `${rows} rows`);
    const lines = await cp.locator("#chart path.line").count(), dots = await cp.locator("#chart circle.dot").count();
    check("comparison chart drawn", lines >= 2 && dots >= 4, `${lines} lines, ${dots} points`);
    const kpi = await cp.locator("#k-found").textContent();
    check("headline KPI from the evaluation", /\d+ days?/.test(kpi), kpi);

    // hover a hotspot: tooltip
    await cp.locator("#map g.hs").first().hover();
    const tip = await cp.locator("#map-tip").textContent();
    check("hotspot tooltip on hover", (await cp.locator("#map-tip").isVisible()) && tip.includes("normal hard braking"), tip.slice(0, 60));
    await cp.mouse.move(5, 5);

    // exports
    let [dl] = await Promise.all([cp.waitForEvent("download"), cp.click("#export-geojson")]);
    const gj = JSON.parse(readFileSync(await dl.path(), "utf8"));
    check("GeoJSON export downloads", gj.type === "FeatureCollection" && gj.features.length === doc.hotspots.length &&
      gj.features.every((f) => f.geometry.type === "Point" && f.properties.rate_ratio > 0) && gj.simulated === true,
    `${dl.suggestedFilename()}, ${gj.features.length} features`);
    [dl] = await Promise.all([cp.waitForEvent("download"), cp.click("#export-csv")]);
    const csv = readFileSync(await dl.path(), "utf8").trim().split("\n");
    check("CSV export downloads", csv[0].startsWith("id,lat,lon,street") && csv.length === doc.hotspots.length + 1, `${dl.suggestedFilename()}, ${csv.length - 1} rows`);

    // simulation check
    await cp.click("label.switch");
    const rings = await cp.locator("#map circle.truth").count();
    const summary = await cp.locator("#truth-summary").textContent();
    check("simulation check shows planted points", rings === nZones && summary.includes(`of ${nZones}`), summary.slice(0, 70));
    await cp.click("label.switch");

    // live: a ride uploaded from "a phone" reaches the dashboard over the event stream
    const tripsBefore = await cp.locator("#k-trips").textContent();
    const tR = Date.now();
    const ride = await api(base, "POST", "api/rides", hardBrakeRide("anon-e2e"));
    check("POST /api/rides finds the hard brake", ride.status === 200 && ride.json.hard_brakes === 1 && ride.json.applied, JSON.stringify(ride.json).slice(0, 90));
    await cp.waitForFunction((b) => document.querySelector("#k-trips").textContent !== b, tripsBefore, { timeout: 3000 });
    const liveMs = Date.now() - tR;
    const conn = await cp.locator("#conn").textContent();
    check("dashboard updates live from the uploaded ride", conn.includes("1 ride uploaded"), `${liveMs} ms, "${conn}"`);

    await sleep(4200); // let the row flash and the toast finish before the picture
    await cp.screenshot({ path: path.join(SHOTS, "city_light.png") });
    await cp.click("[data-theme-choice='dark']");
    await sleep(300);
    const cityBg = await cp.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check("city dark theme renders", (await cp.getAttribute("html", "data-theme")) === "dark" && lum(cityBg) < 0.05, cityBg);
    await cp.screenshot({ path: path.join(SHOTS, "city_dark.png") });
    await cp.click("[data-theme-choice='auto']");
    check("city: no console errors", cw.errors.length === 0, cw.errors.join(" | ").slice(0, 200));
    check("city: no third-party requests", cw.foreign.length === 0, cw.foreign.slice(0, 3).join(", "));
    await cctx.close();

    // ================================== SOS test inbox ==================================
    const ictx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "light" });
    const ip = await ictx.newPage();
    const iw = watchPage(ip, base, "inbox");
    await ip.goto(base + "inbox.html");
    await ip.waitForSelector("#conn.live", { timeout: 8000 });
    check("inbox empty state explains how to send one", (await ip.locator("#list").textContent()).includes("rider app"));
    check("inbox banner: nothing reaches 108 or 112", (await ip.locator(".banner").textContent()).includes("Nothing here reaches 108 or 112"));

    const now = Date.now() / 1000;
    // 1) relayed out of the highway's no-signal stretch: the 32-byte packet only, 2 hops, 22 minutes late
    const relayAt = [12.958983, 79.2381];
    const rh = chooseHospital(...relayAt, "moderate");
    const relay = packet({ tUnix: now - 22 * 60 - 7, lat: relayAt[0], lon: relayAt[1], severity: "moderate", hospitalIndex: rh.index, hops: 2, battery: 41 });
    let tS = Date.now();
    let res = await api(base, "POST", "api/sos", { packet_hex: relay.hex, via: "relay", bundle: {} });
    await ip.waitForSelector(`article[data-id="${relay.msgId}"]`, { timeout: 1000 });
    const relayMs = Date.now() - tS;
    check("relayed SOS appears within 1 s", res.json.ok && relayMs < 1000, `${relayMs} ms`);
    // 2) direct from the rider app, with the bundle it builds (app/js/sos.js)
    const directAt = [12.9553898, 79.1957];
    const dh = chooseHospital(...directAt, "high");
    const direct = packet({ tUnix: now - 23.4, lat: directAt[0], lon: directAt[1], severity: "high", hospitalIndex: dh.index, battery: 63 });
    const bundle = {
      lat: directAt[0], lon: directAt[1], location_known: true, t: Math.floor(now - 23.4), severity: "high", probability: 0.997,
      unanswered: true, hospital: dh.hospital, clip: "last 10 s kept on this phone", battery_pct: 63, app: "rider-web", demo: true,
      contacts: [{ name: "Asha", relation: "Mother", sample: true }, { name: "Rohan", relation: "Brother", sample: true }],
    };
    tS = Date.now();
    res = await api(base, "POST", "api/sos", { packet_hex: direct.hex, via: "direct", bundle });
    await ip.waitForSelector(`article[data-id="${direct.msgId}"]`, { timeout: 1000 });
    const directMs = Date.now() - tS;
    check("direct SOS appears within 1 s", res.json.ok && directMs < 1000, `${directMs} ms`);
    const first = await ip.locator("#list article.sos").first().getAttribute("data-id");
    check("newest first", first === direct.msgId);
    const card = ip.locator(`article[data-id="${direct.msgId}"]`);
    const txt = await card.textContent();
    check("card shows severity, no-answer flag, hospital and SMS",
      /high/i.test(txt) && txt.includes("Rider did not answer") && txt.includes(dh.hospital.name) && txt.includes("RideSaathi SOS"), dh.hospital.name);
    const href = await card.locator("a", { hasText: "Open map" }).getAttribute("href");
    check("Open map link", href.startsWith("https://www.openstreetmap.org/?mlat=12.95539&mlon=79.19570#map=16/"), href);
    // 3) another passing phone delivers the relayed SOS again: merged, not repeated
    const copy = packet({ msgId: relay.msgBytes, tUnix: now - 22 * 60 - 7, lat: relayAt[0], lon: relayAt[1], severity: "moderate", hospitalIndex: rh.index, hops: 3, battery: 41 });
    res = await api(base, "POST", "api/sos", { packet_hex: copy.hex, via: "relay", bundle: {} });
    await ip.waitForFunction((id) => (document.querySelector(`article[data-id="${id}"]`) || {}).textContent?.includes("Copies 2"), relay.msgId, { timeout: 1500 });
    check("duplicate relay copy merged", res.json.duplicate === true && (await ip.locator("#list article.sos").count()) === 2);
    // 4) a corrupted packet is refused
    const bad = relay.hex.slice(0, 30) + (relay.hex[30] === "0" ? "1" : "0") + relay.hex.slice(31);
    res = await api(base, "POST", "api/sos", { packet_hex: bad, via: "relay" });
    check("corrupted packet rejected (400)", res.status === 400 && /CRC/.test(res.json.error), res.json.error);
    // packet details
    await card.locator("summary").click();
    const segs = await card.locator(".hex span").count();
    check("packet hex and decoded fields", segs === 11 && (await card.locator(".fields tbody tr").count()) === 11, `${segs} fields`);
    await card.locator("summary").click();

    await sleep(3200); // arrival highlight settles
    await ip.screenshot({ path: path.join(SHOTS, "inbox_light.png") });
    await ip.click("[data-theme-choice='dark']");
    await sleep(300);
    const inboxBg = await ip.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check("inbox dark theme renders", lum(inboxBg) < 0.05, inboxBg);
    await ip.screenshot({ path: path.join(SHOTS, "inbox_dark.png") });
    await ip.click("[data-theme-choice='auto']");
    check("inbox: no console errors", iw.errors.length === 0, iw.errors.join(" | ").slice(0, 200));
    check("inbox: no third-party requests", iw.foreign.length === 0, iw.foreign.slice(0, 3).join(", "));

    // server absent: the page says how to start it
    const op = await ictx.newPage();
    await op.route("**/api/**", (r) => r.abort());
    await op.goto(base + "inbox.html");
    await op.waitForSelector(".empty.offline", { timeout: 5000 });
    check("inbox without server says how to start it", (await op.locator(".empty.offline").textContent()).includes("Start the server: python -m ridesaathi.server"));
    await ictx.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
    rmSync(tmp, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${path.relative(ROOT, SHOTS)}/{city,inbox}_{light,dark}.png`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
