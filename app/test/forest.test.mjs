import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { FEATURE_NAMES } from "../js/engine/features.js";
import { assessTrace, crashProbability, forestFromJSON, loadForest, severityOf } from "../js/engine/forest.js";
import { crashForest, decodeTrace, fixtures, readAppJSON } from "./helpers.mjs";

const fx = fixtures();
const forest = crashForest();

test("crash_model.json: format, simulated-data note, threshold", () => {
  const m = readAppJSON("data/crash_model.json");
  assert.deepEqual(m.features, [...FEATURE_NAMES]);
  assert.equal(m.n_trees, m.trees.length);
  assert.match(m.note, /SIMULATED/);
  assert.equal(m.threshold, fx.crash.threshold, "fixtures and model come from the same export");
  assert.equal(forest.nTrees, m.n_trees);
  assert.equal(forest.threshold, m.threshold);
  for (const t of m.trees.slice(0, 5)) {
    for (let i = 0; i < t.f.length; i++) {
      if (t.f[i] === -2) assert.ok(t.l[i] === -1 && t.r[i] === -1 && t.p[i] >= 0 && t.p[i] <= 1);
      else assert.ok(t.l[i] > i && t.r[i] > i);
    }
  }
});

test("forest probabilities are bit-identical to scikit-learn (fixture traces and 700 feature vectors)", (t) => {
  let n = 0;
  for (const rec of fx.crash.traces) {
    assert.equal(forest.predictProba(rec.features), rec.forest_prob, rec.label);
    n++;
  }
  const V = fx.crash.forest_vectors;
  for (let i = 0; i < V.X.length; i++) {
    assert.equal(forest.predictProba(V.X[i]), V.prob[i], `vector ${i}`);
    n++;
  }
  t.diagnostic(`${n} probabilities identical to predict_proba`);
});

test("crash probability and decision from raw traces match Python for 100% of fixtures", (t) => {
  let maxDiff = 0;
  let same = 0;
  for (const rec of fx.crash.traces) {
    const trace = decodeTrace(rec);
    const p = crashProbability(forest, trace);
    maxDiff = Math.max(maxDiff, Math.abs(p - rec.prob));
    const a = assessTrace(forest, trace);
    assert.equal(a.probability, p);
    assert.equal(a.isCrash, rec.is_crash, `${rec.label}: js p=${p} python p=${rec.prob}`);
    assert.equal(a.severity, rec.severity, rec.label);
    assert.equal(severityOf(rec.features), rec.severity);
    same++;
  }
  t.diagnostic(`decisions identical ${same}/${fx.crash.traces.length}; max probability difference ${maxDiff}`);
  assert.ok(maxDiff <= 0.02, "probabilities agree (one tree flip at most)");
});

test("crashProbability is 0 when nothing crossed the trigger", () => {
  const quiet = fx.crash.traces.find((r) => !r.triggered);
  assert.equal(crashProbability(forest, decodeTrace(quiet)), 0);
});

test("loadForest reads the model from a file path in Node", async () => {
  const path = fileURLToPath(new URL("../data/crash_model.json", import.meta.url));
  const f = await loadForest(path);
  assert.equal(f.predictProba(fx.crash.traces[0].features), fx.crash.traces[0].forest_prob);
});

test("forestFromJSON rejects broken models", () => {
  assert.throws(() => forestFromJSON({ trees: [] }));
  assert.throws(() => forestFromJSON({ features: ["a"], trees: [{ f: [0, -2], t: [1, 0], l: [5, -1], r: [1, -1], p: [0, 1] }] }));
});
