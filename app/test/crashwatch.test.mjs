import test from "node:test";
import assert from "node:assert/strict";
import { CrashWatch } from "../js/engine/crashwatch.js";
import { traceFromArrays } from "../js/engine/features.js";
import { crashForest, decodeTrace, fixtures, readAppJSON, streamTrace } from "./helpers.mjs";

const fx = fixtures();
const forest = crashForest();
const FS = fx.crash.fs;

test("streaming at 100 Hz gives the batch decision for every fixture trace, same probability", (t) => {
  let peaks = 0;
  for (const rec of fx.crash.traces) {
    const ds = streamTrace(decodeTrace(rec), 100);
    assert.equal(ds.some((d) => d.isCrash), rec.is_crash, `${rec.label} (python p=${rec.prob})`);
    if (!rec.triggered) {
      assert.equal(ds.length, 0, `${rec.label}: no trigger, no decision`);
      continue;
    }
    const at = ds.find((d) => Math.abs(d.tPeak - rec.peak_index / FS) < 1e-6);
    assert.ok(at, `${rec.label}: a decision at the batch peak t=${rec.peak_index / FS}`);
    assert.equal(at.probability, rec.prob, `${rec.label}: same probability as Python`);
    assert.equal(at.severity, rec.severity);
    peaks++;
  }
  t.diagnostic(`${peaks} triggered traces: decision at the same peak with a bit-identical probability`);
});

test("streaming at 60 Hz and 50 Hz (phone rates, resampled to 100 Hz) mostly agrees with the batch decision", (t) => {
  for (const rate of [60, 50]) {
    let same = 0;
    let maxDiff = 0;
    const flips = [];
    for (const rec of fx.crash.traces) {
      const ds = streamTrace(decodeTrace(rec), rate);
      const isCrash = ds.some((d) => d.isCrash);
      if (isCrash === rec.is_crash) same++;
      else flips.push(`${rec.label} python p=${rec.prob.toFixed(3)}`);
      if (!rec.triggered) assert.equal(ds.length, 0, "resampling never creates a trigger");
      const at = ds.find((d) => Math.abs(d.tPeak - rec.peak_index / FS) <= 0.05);
      if (at) maxDiff = Math.max(maxDiff, Math.abs(at.probability - rec.prob));
    }
    const n = fx.crash.traces.length;
    t.diagnostic(`${rate} Hz: isCrash identical ${same}/${n}; max probability difference at the peak ${maxDiff.toFixed(3)}`
      + (flips.length ? `; differs: ${flips.join(", ")}` : ""));
    assert.ok(same / n >= 0.95, `${rate} Hz agreement ${same}/${n}`);
  }
});

test("time offset does not change decisions (phone clocks do not start at 0)", () => {
  for (const rec of fx.crash.traces.filter((r) => r.triggered).slice(0, 12)) {
    const a = streamTrace(decodeTrace(rec), 100);
    const b = streamTrace(decodeTrace(rec), 100, { t0: 86400.25 });
    assert.equal(b.length, a.length);
    for (let i = 0; i < a.length; i++) {
      assert.equal(b[i].isCrash, a[i].isCrash);
      assert.ok(Math.abs(b[i].probability - a[i].probability) <= 0.02);
      assert.ok(Math.abs(b[i].tPeak - 86400.25 - a[i].tPeak) < 0.011);
    }
  }
});

test("demo_sensors.json: the pothole is not a crash, the fall is (severity high)", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  assert.match(demo.note, /SIMULATED/);
  const e = demo.expected;
  for (const [name, isCrash, prob] of [["pothole", false, e.pothole_prob], ["crash_fall", true, e.fall_prob]]) {
    const tr = demo.traces[name];
    const trace = traceFromArrays(tr.acc, tr.gyro, tr.speed_kmh, demo.fs);
    const ds = streamTrace(trace, 100);
    assert.equal(ds.length, 1, `${name}: one decision`);
    const d = ds[0];
    assert.equal(d.isCrash, isCrash, name);
    assert.ok(Math.abs(d.probability - prob) <= 6e-5, `${name}: p=${d.probability} expected ${prob}`);
    assert.ok(Math.abs(d.tPeak - e[`${name === "pothole" ? "pothole" : "fall"}_peak_t_s`]) < 0.006);
    assert.ok(!d.flushed, `${name}: decided inside the 8 s trace`);
    if (isCrash) assert.equal(d.severity, e.fall_severity);
    assert.ok(Math.abs(d.tDecided - d.tPeak - e.decision_after_peak_s) < 0.011);
  }
  assert.equal(e.pothole_is_crash, false);
  assert.equal(e.fall_is_crash, true);
});

test("whole simulated ride (pothole, speed breaker, fall): same events as classify_csv.py", () => {
  const ride = fx.ride;
  const trace = decodeTrace(ride);
  const ds = streamTrace(trace, 100);
  assert.equal(ds.length, ride.events.length);
  ride.events.forEach((ev, i) => {
    assert.ok(Math.abs(ds[i].tPeak - ev.t_s) < 0.006, `event ${i} time`);
    assert.equal(ds[i].isCrash, ev.starts_check, `event ${i} decision`);
    assert.ok(Math.abs(ds[i].probability - ev.crash_prob) <= 0.0005 + 1e-12, `event ${i} p=${ds[i].probability} python ${ev.crash_prob}`);
  });
  assert.deepEqual(ds.map((d) => d.isCrash), [false, false, true]);
});

function concat(traces, gapS = 0) {
  // stitch traces (100 Hz) with optional quiet gap of upright stillness between them
  const fs = traces[0].fs;
  const gapN = Math.round(gapS * fs);
  const n = traces.reduce((s, tr) => s + tr.speed.length, 0) + gapN * (traces.length - 1);
  const acc = new Float32Array(3 * n), gyro = new Float32Array(3 * n), speed = new Float32Array(n);
  let o = 0;
  traces.forEach((tr, k) => {
    if (k > 0) {
      for (let i = 0; i < gapN; i++) { acc[3 * (o + i) + 2] = 1; speed[o + i] = 30; }
      o += gapN;
    }
    acc.set(tr.acc, 3 * o); gyro.set(tr.gyro, 3 * o); speed.set(tr.speed, o);
    o += tr.speed.length;
  });
  return { fs, acc, gyro, speed };
}

test("after a crash decision new triggers wait 5 s; after a non-crash decision the watch re-arms at once", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  const tr = (name) => traceFromArrays(demo.traces[name].acc, demo.traces[name].gyro, demo.traces[name].speed_kmh, demo.fs);
  // pothole then the fall: both are judged, the fall is the crash
  const a = streamTrace(concat([tr("pothole"), tr("crash_fall")]), 100);
  assert.deepEqual(a.map((d) => d.isCrash), [false, true]);
  // a fall, then another hit 3.4 s after the first decision: ignored (the rider is being asked)
  const twoFalls = concat([tr("crash_fall"), tr("crash_fall")]);
  const b = streamTrace(twoFalls, 100);
  assert.equal(b.length, 1, "second hit inside the 5 s refractory time is not judged");
  assert.equal(b[0].isCrash, true);
  assert.equal(streamTrace(twoFalls, 100, { opts: { refractoryS: 0 } }).filter((d) => d.isCrash).length, 2);
  const apart = streamTrace(concat([tr("crash_fall"), tr("crash_fall")], 5), 100);
  assert.deepEqual(apart.map((d) => d.isCrash), [true, true], "5 s later the watch is armed again");
});

test("a bigger hit after the first trigger moves the anchor (decision on the biggest hit)", () => {
  // a 3 g bump, then 1.5 s later the demo fall's impact: the decision must be about the fall
  const demo = readAppJSON("data/demo_sensors.json");
  const t = demo.traces.crash_fall;
  const fall = traceFromArrays(t.acc, t.gyro, t.speed_kmh, demo.fs);
  const bumpAt = Math.round((demo.expected.fall_peak_t_s - 1.5) * demo.fs);
  fall.acc[3 * bumpAt + 2] = 3.0;
  const ds = streamTrace(fall, 100);
  assert.equal(ds.length, 1);
  assert.ok(Math.abs(ds[0].tPeak - demo.expected.fall_peak_t_s) < 0.006);
  assert.ok(Math.abs(ds[0].tTrigger - bumpAt / demo.fs) < 0.006, "triggered by the bump");
  assert.equal(ds[0].isCrash, true);
});

test("a pause in the samples flushes a pending event and starts a new segment", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  const t = demo.traces.crash_fall;
  const cw = new CrashWatch(forest);
  const got = [];
  cw.onDecision((d) => got.push(d));
  for (let i = 0; i < 400; i++) cw.pushMotion(i / 100, ...t.acc[i], ...t.gyro[i]);
  assert.equal(cw.state, "pending");
  cw.pushMotion(10, 0, 0, 1, 0, 0, 0); // 6 s without samples (app in the background)
  assert.equal(got.length, 1);
  assert.equal(got[0].flushed, true);
  assert.equal(cw.state, "idle");
  for (let i = 1; i < 200; i++) assert.equal(cw.pushMotion(10 + i / 100, 0, 0, 1, 0, 0, 0), null);
});

test("speed is held from the latest GPS fix, on the motion clock", () => {
  const cw = new CrashWatch(forest);
  cw.pushSpeed(0, 40);
  cw.pushSpeed(0.505, 0);
  for (let i = 0; i <= 100; i++) cw.pushMotion(i / 100, 0, 0, 1, 0, 0, 0);
  const sp = (i) => cw.speed[i % cw.cap];
  assert.equal(sp(0), 40);
  assert.equal(sp(50), 40);
  assert.equal(sp(51), 0);
});

test("resampling: 50 Hz input fills the 100 Hz grid by linear interpolation", () => {
  const cw = new CrashWatch(forest);
  for (let j = 0; j <= 50; j++) cw.pushMotion(j / 50, j / 50, 0, 1, 0, 0, 0);
  assert.equal(cw.k, 101);
  assert.ok(Math.abs(cw.acc[3 * 37] - 0.37) < 1e-6);
  const g = new Float32Array(10);
  assert.equal(cw.copyRecentG(g), 10);
  assert.ok(Math.abs(g[9] - Math.hypot(1, 1)) < 1e-6);
});

test("bad samples are ignored or zeroed, never thrown", () => {
  const cw = new CrashWatch(forest);
  cw.pushMotion(0, 0, 0, 1, 0, 0, 0);
  cw.pushMotion(NaN, 1, 1, 1, 1, 1, 1);
  cw.pushMotion(0.01, null, undefined, "1", NaN, 0, 0);
  cw.pushMotion(0.005, 9, 9, 9, 0, 0, 0); // out of order: ignored
  cw.pushMotion(0.02, 0, 0, 1, 0, 0, 0);
  assert.equal(cw.k, 3);
  assert.equal(cw.acc[3 * 1 + 2], 1);
  assert.equal(cw.state, "idle");
});

test("trigger callback fires before the decision; latency is measured", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  const t = demo.traces.crash_fall;
  const cw = new CrashWatch(forest);
  const seen = [];
  const off = cw.onTrigger((e) => seen.push(["trigger", e.tCross, e.g]));
  cw.onDecision((d) => seen.push(["decision", d.tDecided, d.latencyMs]));
  t.acc.forEach((a, i) => cw.pushMotion(i / 100, ...a, ...t.gyro[i]));
  off();
  assert.equal(seen.length, 2);
  assert.equal(seen[0][0], "trigger");
  assert.ok(seen[0][2] > 2.5);
  assert.equal(seen[1][0], "decision");
  assert.ok(seen[1][2] >= 0 && seen[1][2] < 50, `latency ${seen[1][2]} ms`);
});
