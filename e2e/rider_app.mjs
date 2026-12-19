// End-to-end tests of the rider app (app/index.html) in headless Chromium.
//
//   node e2e/rider_app.mjs                 static hosting (python3 -m http.server)
//   node e2e/rider_app.mjs --server        with ridesaathi/server.py (SOS goes to its test inbox)
//   node e2e/rider_app.mjs --screenshots   also writes docs/screenshots/*.png
//
// Tests: (1) demo ride end to end at speed 20, (2) "I'm okay" cancels the check,
// (3) live mode through the window.__ridesaathi hooks: a fall trace injected at 60 Hz
// with GPS starts the rider check, and "Send help now" while offline queues the SOS
// until the browser is back online, (4) dark theme. Exits non-zero on failure.

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const APP = argv.includes("--app") ? path.resolve(argv[argv.indexOf("--app") + 1]) : path.join(ROOT, "app");
const SHOTS = path.join(ROOT, "docs", "screenshots");
const args = new Set(process.argv.slice(2));
const USE_SERVER = args.has("--server");
const SCREENSHOTS = args.has("--screenshots");
const ONLY_SHOTS = args.has("--only-screenshots");

const G = 9.80665;
const results = [];
const timings = {};

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function waitHttp(url, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not start: ${url}`);
}

async function startServer() {
  const port = await freePort();
  const useServer = USE_SERVER && fs.existsSync(path.join(ROOT, "ridesaathi", "server.py"));
  const cmd = useServer
    ? ["python3", ["-m", "ridesaathi.server", "--host", "127.0.0.1", "--port", String(port)], { cwd: ROOT }]
    : ["python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", APP], { cwd: ROOT }];
  const proc = spawn(cmd[0], cmd[1], { ...cmd[2], stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  proc.stderr.on("data", (d) => { err += d; });
  const base = `http://127.0.0.1:${port}/`;
  try {
    await waitHttp(base + "index.html");
  } catch (e) {
    proc.kill();
    throw new Error(`${e.message}\n${err.slice(-2000)}`);
  }
  return { base, proc, kind: useServer ? "ridesaathi.server" : "python3 -m http.server" };
}

async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, err: e });
    console.log(`  FAIL ${name}\n       ${String(e && e.stack || e).split("\n").slice(0, 6).join("\n       ")}`);
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function newPage(browser, { colorScheme = "light", settings = null, offline = false, geolocation = false } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme,
    serviceWorkers: "block", reducedMotion: "reduce",
    ...(geolocation ? { geolocation: { latitude: 12.9590, longitude: 79.2300 }, permissions: ["geolocation"] } : {}),
  });
  if (settings) {
    await ctx.addInitScript((s) => {
      const cur = JSON.parse(localStorage.getItem("rs.settings") || "{}");
      localStorage.setItem("rs.settings", JSON.stringify({ ...cur, ...s }));
    }, settings);
  }
  const page = await ctx.newPage();
  page._errors = [];
  page.on("pageerror", (e) => page._errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/404|Failed to load resource/.test(m.text())) page._errors.push(m.text()); });
  if (offline) await ctx.setOffline(true);
  return { ctx, page };
}

const state = (page) => page.evaluate(() => window.__ridesaathi.state());
const timeline = (page) => page.evaluate(() => window.__ridesaathi.timeline());

function firstIndex(tl, pred) { return tl.findIndex(pred); }

async function main() {
  const srv = await startServer();
  console.log(`RideSaathi rider app e2e · ${srv.kind} at ${srv.base}`);
  const browser = await chromium.launch();
  const sensors = JSON.parse(fs.readFileSync(path.join(APP, "data", "demo_sensors.json"), "utf8"));
  const route = JSON.parse(fs.readFileSync(path.join(APP, "data", "demo_route.json"), "utf8"));
  try {
    if (!ONLY_SHOTS) {
      await test("hub state machine (Node): early check, final confirm or withdraw, SOS only after confirmation", async () => {
        const { Hub } = await import(pathToFileURL(path.join(APP, "js", "hub.js")).href);
        let h = new Hub({ crashThreshold: 0.31, windowS: 20 });
        assert(h.onDecision(10, { stage: "early", isCrash: true, probability: 0.97, severity: "high", tPeak: 8 }) === "check", "early decision should start the check");
        h.tick(31);
        assert(h.state === "CHECKING" && h.check.waiting, "no SOS before the final decision confirms");
        assert(h.onDecision(31.5, { stage: "final", isCrash: true, probability: 0.99, severity: "high", tPeak: 8 }) === "confirmed", "final should confirm");
        assert(h.state === "SOS", "SOS once confirmed after the window");
        h = new Hub({ crashThreshold: 0.31 });
        h.onDecision(10, { stage: "early", isCrash: true, probability: 0.9, severity: "high", tPeak: 8 });
        assert(h.onDecision(12.6, { stage: "final", isCrash: false, withdrawn: true, probability: 0.1, tPeak: 8 }) === "withdrawn" && h.state === "RIDING", "final 'not a crash' should withdraw the check");
        h = new Hub({ crashThreshold: 0.31 });
        h.onDecision(10, { stage: "early", isCrash: true, probability: 0.9, severity: "high", tPeak: 8 });
        h.onRiderResponse(11, "screen");
        assert(h.onDecision(12.6, { stage: "final", isCrash: true, probability: 0.99, tPeak: 8 }) === "ignored" && h.state === "RIDING", "the final decision must not restart a check the rider answered");
        h = new Hub({ crashThreshold: 0.31 });
        assert(h.onDecision(5, { stage: "final", isCrash: false, probability: 0, tPeak: 3 }) === "no_crash", "pothole: no check");
        assert(h.onDecision(9, { isCrash: true, probability: 0.99, severity: "high", tPeak: 7 }) === "check" && h.check.confirmed, "final-only decisions still start a confirmed check");
      });

      await test("load: first render and crash model ready", async () => {
        const { ctx, page } = await newPage(browser);
        await page.goto(srv.base + "index.html");
        await page.waitForFunction(() => window.__ridesaathi && window.__ridesaathi.state().model === "ready", null, { timeout: 15000 });
        const m = await page.evaluate(() => window.__ridesaathi.marks());
        Object.assign(timings, { fcp_ms: m.fcp, first_render_ms: m.firstRender, model_ready_ms: m.modelReady, model_load_ms: m.modelMs });
        const sizes = await page.evaluate(() => performance.getEntriesByType("resource").filter((r) => /\.js$/.test(r.name))
          .reduce((a, r) => a + (r.encodedBodySize || r.transferSize || 0), 0));
        timings.js_bytes_loaded = sizes;
        assert(m.firstRender != null && m.modelReady != null, "performance marks missing");
        assert(await page.isVisible("#screen-monitor"), "monitor not visible");
        assert(page._errors.length === 0, "page errors: " + page._errors.join(" | "));
        await ctx.close();
      });

      await test("demo ride end to end (speed 20): nudge, camera alert, bump ignored, rider check, offline relay, dispatch", async () => {
        const { ctx, page } = await newPage(browser);
        const t0 = Date.now();
        await page.goto(srv.base + "index.html?demo=1&speed=20&ff=0");
        await page.waitForSelector("#demoBadge:not([hidden])");
        await page.waitForSelector("#screen-check:not([hidden])", { timeout: 60000 });
        const cd = await page.textContent("#cdNum");
        assert(Number(cd) > 0 && Number(cd) <= 20, `countdown shows ${cd}`);
        // At 20x the relay screen is up for well under a second; its appearance is checked in the timeline below.
        await page.waitForFunction(() => window.__ridesaathi.timeline().some((e) => e.kind === "screen" && e.screen === "relay"), null, { timeout: 20000, polling: 10 });
        await page.waitForSelector("#screen-dispatch:not([hidden])", { timeout: 30000 });
        timings.demo_speed20_s = (Date.now() - t0) / 1000;
        const hosp = (await page.textContent("#hospName")).trim();
        assert(/Sample/.test(hosp), `hospital name: ${hosp}`);
        const tl = await timeline(page);
        const iN = firstIndex(tl, (e) => e.kind === "nudge");
        const iH = firstIndex(tl, (e) => e.kind === "hard_brake");
        const iC = firstIndex(tl, (e) => e.kind === "camera_alert");
        const iB = firstIndex(tl, (e) => e.kind === "bump_ignored");
        const iK = firstIndex(tl, (e) => e.kind === "screen" && e.screen === "check");
        const iR = firstIndex(tl, (e) => e.kind === "screen" && e.screen === "relay");
        const iD = firstIndex(tl, (e) => e.kind === "screen" && e.screen === "dispatch");
        const seq = { nudge: iN, hard_brake: iH, camera_alert: iC, bump_ignored: iB, check: iK, relay: iR, dispatch: iD };
        for (const [k, v] of Object.entries(seq)) assert(v >= 0, `missing ${k} in the timeline`);
        assert(iN < iC && iC < iB && iB < iK && iK < iR && iR < iD, `wrong order ${JSON.stringify(seq)}`);
        const cam = tl[iC];
        assert(Math.abs(cam.ttc_s - sensors.expected.camera_alert_ttc_s) < 0.15, `camera TTC ${cam.ttc_s}`);
        const bump = tl[iB];
        assert(bump.probability < 0.31, `pothole probability ${bump.probability}`);
        // how soon after the impact the check started
        const peakT = route.beats.fall_t + (sensors.expected.fall_peak_t_s || 3);
        const crashDec = tl.find((e) => e.kind === "decision" && e.isCrash && e.t > route.beats.fall_t);
        const started = tl.find((e) => e.kind === "check_started");
        assert(crashDec && started, "no crash decision / check_started in the timeline");
        const lat = crashDec.tDecided - crashDec.tPeak;
        timings.fall_peak_t = Math.round(peakT * 100) / 100;
        timings.check_stage = crashDec.stage;
        timings.check_decided_after_impact_s = Math.round(lat * 100) / 100;
        timings.check_started_after_impact_s = Math.round((started.t - peakT) * 100) / 100;
        const st0 = await state(page);
        if (st0.fastLane) {
          assert(crashDec.stage === "early" && lat <= 2.3, `fast lane: expected an early decision ~2 s after the impact, got ${crashDec.stage} at ${lat.toFixed(2)} s`);
          assert(tl.some((e) => e.kind === "crash_confirmed"), "the final decision did not confirm the crash");
        } else {
          assert(lat <= 5, `decision ${lat.toFixed(2)} s after the impact`);
        }
        const st = await state(page);
        assert(st.hubState === "SENT", `hub state ${st.hubState}`);
        assert(st.delivery && st.delivery.via === "relay" && st.delivery.simulated, "delivery should be a simulated relay");
        if (USE_SERVER) assert(st.delivery.server === true, "server present but SOS not delivered to /api/sos");
        const lead = await page.textContent("#dispLead");
        assert(/carried by a passing phone/.test(lead), `dispatch lead: ${lead}`);
        assert(/Simulated/.test(await page.textContent("#dispSim")), "simulated label missing");
        assert(page._errors.length === 0, "page errors: " + page._errors.join(" | "));
        timings.demo_sequence = Object.fromEntries(Object.entries(seq).map(([k, v]) => [k, tl[v].t]));
        await ctx.close();
      });

      await test("cancel path: tapping I'm okay during the check returns to riding", async () => {
        const { ctx, page } = await newPage(browser);
        await page.goto(srv.base + "index.html?demo=1&speed=10&ff=0");
        await page.waitForSelector("#screen-check:not([hidden])", { timeout: 90000 });
        await page.click("#imOkay");
        await page.waitForSelector("#screen-monitor:not([hidden])", { timeout: 5000 });
        const st = await state(page);
        assert(st.hubState === "RIDING", `hub state ${st.hubState}`);
        const tl = await timeline(page);
        assert(tl.some((e) => e.kind === "cancelled"), "no cancelled event");
        assert(!tl.some((e) => e.kind === "sos_built"), "an SOS was built after cancelling");
        await ctx.close();
      });

      await test("live mode via hooks: fall at 60 Hz + GPS -> rider check; offline SOS waits, sends when online", async () => {
        const { ctx, page } = await newPage(browser, { settings: { cameraAlerts: false, cancelS: 10 } });
        await page.goto(srv.base + "index.html");
        await page.waitForFunction(() => window.__ridesaathi.state().model === "ready", null, { timeout: 15000 });
        await page.click("#startRide");
        await page.waitForFunction(() => window.__ridesaathi.state().mode === "live");
        await page.waitForFunction(() => !!window.__ridesaathi.ride);
        const tr = sensors.traces.crash_fall;
        const fs100 = sensors.fs || 100;
        const n = tr.acc.length;
        const dur = n / fs100;
        // 2 s of steady riding, then the fall, resampled to 60 Hz like a phone
        const samples = [];
        const T0 = 1000;
        for (let k = 0; k < 120; k++) {
          const a = tr.acc[0], g = tr.gyro[0];
          samples.push([T0 + k / 60, a[0] * G, a[1] * G, a[2] * G, g[0], g[1], g[2]]);
        }
        for (let k = 0; k < Math.floor(dur * 60); k++) {
          const i = Math.min(n - 1, Math.round((k / 60) * fs100));
          const a = tr.acc[i], g = tr.gyro[i];
          samples.push([T0 + 2 + k / 60, a[0] * G, a[1] * G, a[2] * G, g[0], g[1], g[2]]);
        }
        const fall = route.samples[route.samples.length - 1];
        const gps = [];
        for (let s = 0; s <= Math.ceil(2 + dur); s++) {
          const i = Math.min(n - 1, Math.max(0, Math.round((s - 2) * fs100)));
          gps.push({ t: T0 + s, lat: fall.lat, lon: fall.lon - (Math.ceil(2 + dur) - s) * 0.0001, speed_mps: (s < 2 ? tr.speed_kmh[0] : tr.speed_kmh[i]) / 3.6, heading_deg: 90, accuracy: 6 });
        }
        await page.evaluate(({ samples, gps }) => {
          const h = window.__ridesaathi;
          let g = 0;
          for (const s of samples) {
            while (g < gps.length && gps[g].t <= s[0]) h.injectGPS(gps[g++]);
            h.injectMotion(...s);
          }
          while (g < gps.length) h.injectGPS(gps[g++]);
        }, { samples, gps });
        await page.waitForSelector("#screen-check:not([hidden])", { timeout: 5000 });
        const st1 = await state(page);
        assert(st1.hubState === "CHECKING", `hub ${st1.hubState}`);
        assert(st1.remaining > 5 && st1.remaining <= 10, `window ${st1.remaining}`);
        // no signal: "Send help now" must queue the SOS on the phone
        await ctx.setOffline(true);
        await page.click("#sendHelp");
        await page.waitForSelector("#screen-relay:not([hidden])", { timeout: 5000 });
        await page.waitForFunction(() => window.__ridesaathi.state().hubState === "QUEUED", null, { timeout: 5000 });
        const st2 = await state(page);
        assert(st2.outbox === 1, `outbox ${st2.outbox}`);
        // signal returns: the online event flushes the outbox
        await ctx.setOffline(false);
        if (USE_SERVER) {
          await page.waitForFunction(() => window.__ridesaathi.state().hubState === "SENT", null, { timeout: 10000 });
          const st3 = await state(page);
          assert(st3.outbox === 0, "outbox not emptied after delivery");
          const inbox = await (await fetch(srv.base + "api/sos")).json();
          assert(inbox.items && inbox.items.length >= 1, "server inbox empty");
        } else {
          await page.waitForSelector("#screen-dispatch:not([hidden])", { timeout: 10000 });
          const st3 = await state(page);
          assert(st3.sosPhase === "manual", `phase ${st3.sosPhase}`);
          assert(/Sample/.test(await page.textContent("#hospName")), "no hospital on the dispatch screen");
          const href = await page.getAttribute("#textContacts", "href");
          assert(href.startsWith("sms:") && /RideSaathi%20SOS/.test(href), `sms link ${href}`);
        }
        assert(page._errors.length === 0, "page errors: " + page._errors.join(" | "));
        await ctx.close();
      });

      await test("dark theme renders (system dark and the Night setting)", async () => {
        const { ctx, page } = await newPage(browser, { colorScheme: "dark" });
        await page.goto(srv.base + "index.html");
        const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        assert(bg === "rgb(15, 27, 25)", `body background ${bg}`);
        assert(/Night/i.test(await page.textContent("#monContext")), "context should say Night");
        await ctx.close();
        const b = await newPage(browser, { colorScheme: "light", settings: { theme: "night" } });
        await b.page.goto(srv.base + "index.html");
        assert((await b.page.getAttribute("html", "data-theme")) === "dark", "data-theme should be dark");
        const bg2 = await b.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        assert(bg2 === "rgb(15, 27, 25)", `body background ${bg2}`);
        await b.ctx.close();
      });
    }

    if (SCREENSHOTS || ONLY_SHOTS) await screenshots(browser, srv.base);
  } finally {
    await browser.close();
    srv.proc.kill();
  }

  console.log("\ntimings:", JSON.stringify(timings, null, 1));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

// ---- screenshots for the README ---------------------------------------------------------------
async function screenshots(browser, base) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const names = [];
  for (const theme of ["light", "dark"]) {
    const { ctx, page } = await newPage(browser, { colorScheme: theme });
    const shot = async (name) => { await page.evaluate(() => window.__ridesaathi.clearToasts()); await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, `${theme}_${name}.png`) }); names.push(`${theme}_${name}.png`); };
    const H = "window.__ridesaathi";
    await page.goto(base + "index.html?demo=1&speed=10&ff=0");
    await page.waitForFunction(`${H}.state().mode === "demo" && ${H}.state().simT > 0`, null, { timeout: 20000 });
    // monitor in the city, with the "signal drops in about 3 km" banner
    await page.waitForFunction(`${H}.state().simT >= 36`, null, { timeout: 60000, polling: 20 });
    await page.evaluate(`${H}.demo.pause()`);
    await shot("monitor");
    await page.evaluate(`${H}.demo.resume()`);
    // the near-miss map just after the hard brake at the hotspot
    await page.waitForFunction(`${H}.state().simT >= 96`, null, { timeout: 60000, polling: 20 });
    await page.evaluate(`${H}.demo.pause()`);
    await page.evaluate(`${H}.go("map")`);
    await page.waitForTimeout(500);
    await shot("map");
    await page.evaluate(`${H}.go("monitor")`);
    await page.evaluate(`${H}.demo.resume()`);
    // camera alert
    await page.waitForSelector("#camCard:not([hidden])", { timeout: 60000 });
    await page.evaluate(`${H}.demo.pause()`);
    await shot("camera_alert");
    await page.evaluate(`${H}.demo.resume()`);
    // rider check at 14 s left
    await page.waitForFunction(`${H}.state().remaining != null && ${H}.state().remaining <= 14.2`, null, { timeout: 90000, polling: 20 });
    await page.evaluate(`${H}.demo.pause()`);
    await shot("rider_check");
    await page.evaluate(`${H}.demo.resume()`);
    // offline relay
    await page.waitForSelector("#screen-relay:not([hidden])", { timeout: 30000 });
    await page.waitForTimeout(150);
    await page.evaluate(`${H}.demo.pause()`);
    await shot("offline_relay");
    await page.evaluate(`${H}.demo.resume()`);
    // dispatch
    await page.waitForSelector("#screen-dispatch:not([hidden])", { timeout: 30000 });
    await shot("dispatch");
    await ctx.close();
    // settings (fresh, not in a ride)
    const s = await newPage(browser, { colorScheme: theme });
    await s.page.goto(base + "index.html?tab=settings");
    await s.page.waitForSelector("#screen-settings:not([hidden])");
    await s.page.waitForTimeout(300);
    await s.page.screenshot({ path: path.join(SHOTS, `${theme}_settings.png`) });
    names.push(`${theme}_settings.png`);
    await s.ctx.close();
  }
  // contact sheets
  const order = ["monitor", "camera_alert", "rider_check", "offline_relay", "dispatch", "settings", "map"];
  const captions = { monitor: "Ride monitor", camera_alert: "Camera alert", rider_check: "Rider check", offline_relay: "Offline relay", dispatch: "Dispatch", settings: "Settings", map: "Near-miss map" };
  for (const theme of ["light", "dark"]) {
    const imgs = order.map((n) => `<figure><img src="data:image/png;base64,${fs.readFileSync(path.join(SHOTS, `${theme}_${n}.png`)).toString("base64")}"><figcaption>${captions[n]}</figcaption></figure>`).join("");
    const bg = theme === "light" ? "#e6dcc8" : "#0a1311";
    const fg = theme === "light" ? "#1c2321" : "#ebe6d8";
    const html = `<html><body style="margin:0;background:${bg};font:500 22px system-ui;color:${fg}">
      <div style="display:flex;gap:28px;padding:36px 40px 30px">${imgs}</div>
      <style>figure{margin:0;display:flex;flex-direction:column;gap:14px;align-items:center} img{width:390px;height:844px;border-radius:22px;box-shadow:0 10px 30px rgba(0,0,0,.18)} figcaption{font-family:"IBM Plex Mono",monospace;font-size:18px;letter-spacing:.08em;text-transform:uppercase;opacity:.8}</style></body></html>`;
    const ctx = await browser.newContext({ viewport: { width: 40 * 2 + 7 * 390 + 6 * 28, height: 36 + 844 + 14 + 30 + 30 }, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    await p.setContent(html);
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(SHOTS, `all_${theme}.png`), fullPage: true });
    await ctx.close();
  }
  console.log(`  screenshots: ${names.length} + 2 contact sheets in docs/screenshots/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
