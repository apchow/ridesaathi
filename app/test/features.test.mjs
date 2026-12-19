import test from "node:test";
import assert from "node:assert/strict";
import { FEATURE_NAMES, TRIGGER_G, angleDeg, extract, pairwiseSum32, traceFromArrays, triggered } from "../js/engine/features.js";
import { close, decodeTrace, fixtures, readAppJSON } from "./helpers.mjs";

const fx = fixtures();

test("feature names and trigger match the Python module", () => {
  assert.deepEqual([...FEATURE_NAMES], fx.crash.feature_names);
  assert.equal(TRIGGER_G, fx.crash.trigger_g);
});

test("features match Python on every fixture trace (abs/rel 1e-4)", (t) => {
  const traces = fx.crash.traces;
  assert.ok(traces.length >= 80, "at least 80 fixture traces");
  assert.equal(new Set(traces.map((r) => r.label)).size, 10, "all 10 classes");
  assert.ok(traces.some((r) => r.rough), "rough-road traces included");
  let identical = 0;
  let maxRel = 0;
  for (const rec of traces) {
    const f = extract(decodeTrace(rec));
    assert.equal(f.length, 9);
    for (let i = 0; i < 9; i++) {
      const want = rec.features[i];
      assert.ok(close(f[i], want, 1e-4), `${rec.label} ${FEATURE_NAMES[i]}: js ${f[i]} python ${want}`);
      if (f[i] === want) identical++;
      maxRel = Math.max(maxRel, Math.abs(f[i] - want) / Math.max(1e-12, Math.abs(want)));
    }
  }
  t.diagnostic(`bit-identical ${identical}/${traces.length * 9} feature values; max relative difference ${maxRel.toExponential(2)}`);
});

test("8 of the 9 features are bit-identical to numpy (all but the arccos angle)", () => {
  for (const rec of fx.crash.traces) {
    const f = extract(decodeTrace(rec));
    for (let i = 0; i < 9; i++) {
      if (i === 3) continue; // numpy's float32 arccos may be a SIMD approximation (about 1 ulp)
      assert.equal(f[i], rec.features[i], `${rec.label} ${FEATURE_NAMES[i]}`);
    }
  }
});

test("triggered() matches Python", () => {
  for (const rec of fx.crash.traces) assert.equal(triggered(decodeTrace(rec)), rec.triggered, rec.label);
});

test("feature values are float32 (Math.fround fixed points)", () => {
  const f = extract(decodeTrace(fx.crash.traces[0]));
  for (const v of f) assert.equal(Math.fround(v), v);
});

test("traceFromArrays reads the demo traces (nested arrays)", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  for (const name of ["pothole", "crash_fall"]) {
    const tr = demo.traces[name];
    const trace = traceFromArrays(tr.acc, tr.gyro, tr.speed_kmh, demo.fs);
    assert.equal(trace.acc.length, tr.acc.length * 3);
    assert.equal(trace.speed.length, tr.speed_kmh.length);
    assert.ok(triggered(trace), `${name} crosses the 2.5 g trigger`);
    assert.ok(Math.abs(extract(trace)[0] - demo.expected[`${name === "pothole" ? "pothole" : "fall"}_peak_g`]) < 2e-3);
  }
});

test("pairwise float32 sum agrees with exact sums on small integers", () => {
  for (const n of [1, 7, 8, 9, 127, 128, 129, 300, 1000]) {
    const a = Float32Array.from({ length: n }, (_, i) => (i % 7) - 3);
    let exact = 0;
    for (const v of a) exact += v;
    assert.equal(pairwiseSum32(a, 0, n), exact, `n=${n}`);
  }
});

test("angle between gravity vectors: same, opposite, perpendicular, zero", () => {
  assert.equal(angleDeg(0, 0, 1, 0, 0, 1), 0);
  assert.ok(Math.abs(angleDeg(0, 0, 1, 0, 0, -1) - 180) < 1e-4);
  assert.ok(Math.abs(angleDeg(0, 0, 1, 0, 1, 0) - 90) < 1e-4);
  assert.ok(Math.abs(angleDeg(0, 0, 0, 0, 0, 1) - 90) < 1e-4); // zero vector, as numpy (+1e-9 guard)
});
