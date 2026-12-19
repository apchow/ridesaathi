// Microbenchmarks for the browser engines, run in Node:  node app/test/bench.mjs [--json]
// Per operation: many batches of repeated calls; the table shows the median and 95th percentile of
// the per-call time across batches, in microseconds.
import { CrashWatch } from "../js/engine/crashwatch.js";
import { extract, extractAt } from "../js/engine/features.js";
import { HardBrakeDetector } from "../js/engine/brake.js";
import { NudgeEngine } from "../js/engine/nudge.js";
import { SosPacket } from "../js/engine/packet.js";
import { chooseHospital } from "../js/engine/router.js";
import { TTCAlerter } from "../js/engine/ttc.js";
import { crashForest, decodeTrace, fastForest, fixtures, readAppJSON } from "./helpers.mjs";

if (process.env.NODE_TEST_CONTEXT) {
  // `node --test` without arguments also picks up this file: do not run the benchmarks there
  console.log("bench.mjs: skipped under node --test (run `node app/test/bench.mjs`)");
  process.exit(0);
}

const now = () => Number(process.hrtime.bigint()) / 1e3; // microseconds

function bench(name, fn, { batches = 60, perBatch = 200, warm = 200, unit = "call" } = {}) {
  for (let i = 0; i < warm; i++) fn(i);
  const per = [];
  let k = 0;
  for (let b = 0; b < batches; b++) {
    const t0 = now();
    for (let i = 0; i < perBatch; i++) fn(k++);
    per.push((now() - t0) / perBatch);
  }
  per.sort((a, b) => a - b);
  const q = (p) => per[Math.min(per.length - 1, Math.floor(p * per.length))];
  return { name, unit, median_us: q(0.5), p95_us: q(0.95) };
}

const fx = fixtures();
const forest = crashForest();
const fast = fastForest();
const fall = fx.crash.traces.find((r) => r.label === "crash_fall" && !r.rough);
const trace = decodeTrace(fall);
// the window a CrashWatch decision looks at: 3 s before the peak to 4.6 s after (761 samples)
const p = fall.peak_index;
const lo = Math.max(0, p - 300);
const hi = Math.min(trace.speed.length, p + 461);
const win = {
  fs: 100,
  acc: trace.acc.slice(3 * lo, 3 * hi),
  gyro: trace.gyro.slice(3 * lo, 3 * hi),
  speed: trace.speed.slice(lo, hi),
};
const feats = new Float64Array(9);
const rows = [];

rows.push(bench(`features: extract() on a ${hi - lo}-sample window`, () => extract(win, feats), { perBatch: 100 }));
rows.push(bench(`forest: predictProba() (${forest.nTrees} trees)`, () => forest.predictProba(fall.features), { perBatch: 500 }));
rows.push(bench("crash decision: features + forest", () => forest.predictProba(extract(win, feats)), { perBatch: 100 }));
const early = { ...win, acc: win.acc.subarray(0, 3 * (p - lo + 200)), gyro: win.gyro.subarray(0, 3 * (p - lo + 200)), speed: win.speed.subarray(0, p - lo + 200) };
rows.push(bench(`fast lane decision: extractAt(2.0 s) + fast forest (${fast.nTrees} trees)`, () => fast.predictProba(extractAt(early, 2.0, feats)), { perBatch: 100 }));

// CrashWatch: amortised cost per pushed sample over the 24 s simulated ride (3 decisions inside)
const ride = decodeTrace(fx.ride);
for (const [rate, withFast] of [[100, false], [60, false], [100, true]]) {
  const n = ride.speed.length;
  const samples = [];
  for (let j = 0; ; j++) {
    const t = j / rate;
    if (t > (n - 1) / 100) break;
    const x = t * 100;
    const i0 = Math.min(Math.floor(x), n - 1);
    const i1 = Math.min(i0 + 1, n - 1);
    const w = x - i0;
    const L = (a, c) => a[3 * i0 + c] + (a[3 * i1 + c] - a[3 * i0 + c]) * w;
    samples.push([t, L(ride.acc, 0), L(ride.acc, 1), L(ride.acc, 2), L(ride.gyro, 0), L(ride.gyro, 1), L(ride.gyro, 2)]);
  }
  let decisions = 0;
  const r = bench(`CrashWatch.pushMotion at ${rate} Hz${withFast ? " + fast lane" : ""} (amortised, incl. decisions)`, () => {
    const cw = new CrashWatch(forest, withFast ? { fastForest: fast } : {});
    cw.onDecision(() => decisions++);
    for (let s = 0; s < samples.length; s++) {
      if (s % rate === 0) cw.pushSpeed(samples[s][0], 40);
      const v = samples[s];
      cw.pushMotion(v[0], v[1], v[2], v[3], v[4], v[5], v[6]);
    }
  }, { batches: 30, perBatch: 3, warm: 3 });
  r.median_us /= samples.length;
  r.p95_us /= samples.length;
  r.unit = "sample";
  rows.push(r);
}

// TTC: per camera frame
const ttcCases = Object.fromEntries(fx.ttc.cases.map((c) => [c.name, c.frames]));
for (const [name, label] of [["closing_seed0", "1 vehicle"], ["mixed_three_tracks", "3 vehicles"]]) {
  const frames = ttcCases[name];
  let al = new TTCAlerter();
  rows.push(bench(`TTCAlerter.update per frame (${label})`, (i) => {
    if (i % frames.length === 0) al = new TTCAlerter();
    al.update(frames[i % frames.length]);
  }, { perBatch: frames.length }));
}

// SOS packet
const pkt = SosPacket.create({ tUnix: 1_800_000_000, lat: 12.934567, lon: 79.201234, severity: "high", hospitalIndex: 4, batteryPct: 37 });
const raw = pkt.encode();
rows.push(bench("SosPacket.encode (32 bytes + CRC32)", () => pkt.encode(), { perBatch: 2000 }));
rows.push(bench("SosPacket.decode (CRC check)", () => SosPacket.decode(raw), { perBatch: 2000 }));
rows.push(bench("SosPacket.smsText", () => pkt.smsText("Sample Private Hospital E"), { perBatch: 2000 }));

// Router, brakes, nudges
const hospitals = readAppJSON("data/hospitals.json");
rows.push(bench("chooseHospital (5 SAMPLE hospitals)", (i) => chooseHospital(12.93 + (i % 10) * 0.01, 79.2, i % 2 ? "high" : "moderate", hospitals), { perBatch: 2000 }));
const brakeCase = fx.brake.cases.find((c) => c.name === "single_hard_brake");
const fixes = brakeCase.t.map((t, i) => ({ t, lat: brakeCase.lat[i], lon: brakeCase.lon[i], speed_mps: brakeCase.speed[i] }));
let det = new HardBrakeDetector();
rows.push(bench("HardBrakeDetector.push per GPS fix", (i) => {
  if (i % fixes.length === 0) det = new HardBrakeDetector();
  det.push(fixes[i % fixes.length]);
}, { perBatch: fixes.length }));
const hotspots = Array.from({ length: 30 }, (_, i) => ({ id: `N${i}`, lat: 12.94 + (i % 6) * 0.004, lon: 79.18 + Math.floor(i / 6) * 0.004, radius_m: 40, nudge_kmh: 20 }));
const ne = new NudgeEngine(hotspots, { cooldownS: 0 });
rows.push(bench("NudgeEngine.update (30 hotspots)", (i) => ne.update({ t: i, lat: 12.95, lon: 79.19 + (i % 100) * 1e-5, speed_mps: 10, heading_deg: 90 }), { perBatch: 2000 }));

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const w = Math.max(...rows.map((r) => r.name.length));
  console.log(`${"operation".padEnd(w)}  ${"median us".padStart(10)}  ${"p95 us".padStart(10)}  per`);
  for (const r of rows) {
    console.log(`${r.name.padEnd(w)}  ${r.median_us.toFixed(3).padStart(10)}  ${r.p95_us.toFixed(3).padStart(10)}  ${r.unit}`);
  }
  const d = rows.find((r) => r.name.startsWith("crash decision"));
  console.log(`\nOne full crash decision (features + forest): ${d.median_us.toFixed(1)} us median `
    + `(${(d.median_us / 1000).toFixed(4)} ms); target < 1000 us. Node ${process.version}.`);
}
