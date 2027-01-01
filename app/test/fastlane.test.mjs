// Fast lane: the 2.0 s model of ridesaathi/crash/latency_study.py (app/data/crash_model_fast.json)
// starts the voice check early; the 4.6 s decision confirms it or withdraws it.
import test from "node:test";
import assert from "node:assert/strict";
import { CrashWatch } from "../js/engine/crashwatch.js";
import { FEATURE_NAMES, extract, extractAt, traceFromArrays, triggered } from "../js/engine/features.js";
import { close, crashForest, decodeTrace, fastForest, fixtures, readAppJSON, streamTrace } from "./helpers.mjs";

const fx = fixtures();
const FAST = fx.crash.fast;
const forest = crashForest();
const fast = fastForest();
const FS = fx.crash.fs;

test("crash_model_fast.json: 2.0 s after the peak, post window 1.5-2.0 s, threshold from the latency study", () => {
  const m = readAppJSON("data/crash_model_fast.json");
  assert.equal(m.decide_at_s, 2.0);
  assert.deepEqual(m.post_window, [1.5, 2.0]);
  assert.equal(m.threshold, FAST.threshold);
  assert.equal(m.full_threshold, fx.crash.threshold);
  assert.match(m.note, /SIMULATED/);
  assert.deepEqual(m.features, [...FEATURE_NAMES]);
  assert.equal(fast.decideAtS, 2.0);
  assert.equal(fast.threshold, FAST.threshold);
});

test("extractAt(trace, 2.0) matches latency_study.extract_at (8 of 9 features bit-identical)", (t) => {
  let identical = 0;
  for (const rec of fx.crash.traces) {
    const f = extractAt(decodeTrace(rec), FAST.delay_s);
    for (let i = 0; i < 9; i++) {
      const want = rec.fast_features[i];
      assert.ok(close(f[i], want, 1e-4), `${rec.label} ${FEATURE_NAMES[i]}: js ${f[i]} python ${want}`);
      if (i !== 3) assert.equal(f[i], want, `${rec.label} ${FEATURE_NAMES[i]}`);
      if (f[i] === want) identical++;
    }
  }
  t.diagnostic(`bit-identical ${identical}/${fx.crash.traces.length * 9} fast-lane feature values`);
});

test("extractAt(trace, 4.5) is exactly extract(trace)", () => {
  for (const rec of fx.crash.traces) {
    const tr = decodeTrace(rec);
    assert.deepEqual(Array.from(extractAt(tr, 4.5)), Array.from(extract(tr)), rec.label);
  }
});

test("fast forest probabilities are bit-identical to scikit-learn; early starts identical for 100% of fixtures", (t) => {
  let n = 0;
  let early = 0;
  for (const rec of fx.crash.traces) {
    assert.equal(fast.predictProba(rec.fast_features), rec.fast_forest_prob, rec.label);
    const tr = decodeTrace(rec);
    const p = triggered(tr) ? fast.predictProba(extractAt(tr, FAST.delay_s)) : 0;
    assert.equal(p, rec.fast_prob, `${rec.label}: fast p from the raw trace`);
    assert.equal(p >= fast.threshold && triggered(tr), rec.fast_early, rec.label);
    early += rec.fast_early;
    n++;
  }
  const V = fx.crash.fast_forest_vectors;
  for (let i = 0; i < V.X.length; i++) assert.equal(fast.predictProba(V.X[i]), V.prob[i], `vector ${i}`);
  t.diagnostic(`${n} traces + ${V.X.length} vectors identical; ${early} early starts`);
});

test("streaming with the fast lane: early at tPeak + 2.0 s exactly when Python says so, final unchanged", (t) => {
  let earlyN = 0, withdrawnN = 0, checked = 0;
  for (const rec of fx.crash.traces) {
    const ds = streamTrace(decodeTrace(rec), 100, { opts: { fastForest: fast } });
    const finals = ds.filter((d) => d.stage === "final");
    const earlies = ds.filter((d) => d.stage === "early");
    assert.equal(finals.some((d) => d.isCrash), rec.is_crash, `${rec.label}: final decision unchanged`);
    assert.ok(earlies.length <= finals.length, "at most one early decision per event");
    if (!rec.triggered) {
      assert.equal(ds.length, 0);
      continue;
    }
    const fin = finals.find((d) => Math.abs(d.tPeak - rec.peak_index / FS) < 1e-6);
    assert.ok(fin, `${rec.label}: final decision at the batch peak`);
    assert.equal(fin.probability, rec.prob);
    if (rec.anchor === rec.peak_index && rec.peak_index + 2 * FS <= rec.n) {
      // the phone's anchor is the trace's peak, so the fast lane sees exactly what extract_at sees
      const e = earlies.find((d) => Math.abs(d.tPeak - rec.peak_index / FS) < 1e-6);
      assert.equal(!!e, rec.fast_early, `${rec.label}: early start (python fast p=${rec.fast_prob})`);
      assert.equal(fin.earlyProbability, rec.fast_prob, `${rec.label}: fast probability`);
      if (e) {
        assert.equal(e.isCrash, true);
        assert.equal(e.probability, rec.fast_prob);
        assert.ok(Math.abs(e.tDecided - e.tPeak - 2.0) < 1e-9, "decided 2.0 s after the peak");
        assert.ok(ds.indexOf(e) < ds.indexOf(fin), "early comes before final");
      }
      checked++;
    }
    assert.equal(fin.early, earlies.some((d) => Math.abs(d.tPeak - fin.tPeak) < 1e-6) || fin.early);
    assert.equal(fin.withdrawn, fin.early && !fin.isCrash);
    earlyN += earlies.length;
    withdrawnN += finals.filter((d) => d.withdrawn).length;
  }
  t.diagnostic(`${checked} traces checked against Python; ${earlyN} early starts, ${withdrawnN} withdrawn by the final decision`);
  assert.ok(checked >= 50);
});

test("demo fall: early check at +2.0 s, confirmed at +4.6 s; demo pothole: nothing early", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  const e = demo.expected;
  const tr = (name) => traceFromArrays(demo.traces[name].acc, demo.traces[name].gyro, demo.traces[name].speed_kmh, demo.fs);
  const fall = streamTrace(tr("crash_fall"), 100, { opts: { fastForest: fast } });
  assert.deepEqual(fall.map((d) => d.stage), ["early", "final"]);
  assert.equal(e.fall_early, true);
  assert.ok(Math.abs(fall[0].probability - e.fall_fast_prob) <= 6e-5);
  assert.ok(Math.abs(fall[0].tDecided - e.fall_peak_t_s - e.fast_decide_at_s) < 0.006);
  assert.equal(fall[1].isCrash, true);
  assert.equal(fall[1].withdrawn, false);
  assert.equal(fall[1].early, true);
  assert.equal(fall[1].severity, "high");
  const pot = streamTrace(tr("pothole"), 100, { opts: { fastForest: fast } });
  assert.deepEqual(pot.map((d) => [d.stage, d.isCrash, d.early, d.withdrawn]), [["final", false, false, false]]);
  assert.equal(e.pothole_early, false);
  assert.ok(Math.abs(pot[0].earlyProbability - e.pothole_fast_prob) <= 6e-5);
});

test("withdrawn: an early start that the final decision does not confirm", () => {
  // a real fixture case, if the models disagree on one (a fall the 4.5 s model scores just under its threshold)
  const rec = fx.crash.traces.find((r) => r.fast_early && !r.is_crash && r.anchor === r.peak_index);
  if (rec) {
    const ds = streamTrace(decodeTrace(rec), 100, { opts: { fastForest: fast } });
    assert.deepEqual(ds.map((d) => d.stage), ["early", "final"]);
    assert.equal(ds[1].isCrash, false);
    assert.equal(ds[1].withdrawn, true);
  }
  // and a forced one: a fast model that is always sure, on the demo pothole
  const demo = readAppJSON("data/demo_sensors.json");
  const t = demo.traces.pothole;
  const sure = { predictProba: () => 0.99, threshold: 0.55, decideAtS: 2.0 };
  const ds = streamTrace(traceFromArrays(t.acc, t.gyro, t.speed_kmh, demo.fs), 100, { opts: { fastForest: sure } });
  assert.deepEqual(ds.map((d) => [d.stage, d.isCrash, d.withdrawn ?? null]), [["early", true, null], ["final", false, true]]);
});

test("without a fast forest every decision is final, as before", () => {
  const rec = fx.crash.traces.find((r) => r.is_crash);
  const ds = streamTrace(decodeTrace(rec), 100);
  assert.ok(ds.length >= 1);
  for (const d of ds) {
    assert.equal(d.stage, "final");
    assert.equal(d.early, false);
    assert.equal(d.withdrawn, false);
    assert.equal(d.earlyProbability, null);
  }
});

test("fast lane settings are checked", () => {
  assert.throws(() => new CrashWatch(null), TypeError);
  assert.throws(() => new CrashWatch(forest, { fastForest: fast, fastDelayS: 5 }), RangeError);
  const cw = new CrashWatch(forest, { fastForest: fast });
  assert.equal(cw.fastN, 200);
  assert.equal(cw.fastThreshold, fast.threshold);
});
