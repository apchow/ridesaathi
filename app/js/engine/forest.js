// Random forest inference, matching scikit-learn's RandomForestClassifier.predict_proba exactly.
//
// app/data/crash_model.json (written by ridesaathi/export_app.py) holds per tree the node arrays
// f (feature, -2 at a leaf), t (threshold), l / r (children, -1 at a leaf), p (crash probability at
// a leaf). scikit-learn casts features to float32 and goes left when float32(x) <= t, then adds the
// leaf values tree by tree and divides by the number of trees; this does the same, in the same order.

import { extract, triggered } from "./features.js";

export class Forest {
  constructor({ feat, thr, left, right, val, roots, nFeatures, threshold = 0.5, triggerG = 2.5, features = [],
    decideAtS = null, postWindow = null }) {
    this.feat = feat;
    this.thr = thr;
    this.left = left;
    this.right = right;
    this.val = val;
    this.roots = roots;
    this.nTrees = roots.length;
    this.nFeatures = nFeatures;
    this.threshold = threshold;
    this.triggerG = triggerG;
    this.features = features;
    this.decideAtS = decideAtS; // fast-lane model: seconds after the peak it decides (crash_model_fast.json)
    this.postWindow = postWindow;
    this._x = new Float64Array(nFeatures);
  }

  /** Crash probability for one feature vector (array-like of numbers). */
  predictProba(features) {
    const x = this._x;
    for (let i = 0; i < this.nFeatures; i++) x[i] = Math.fround(features[i]);
    const { feat, thr, left, right, val, roots } = this;
    let s = 0;
    for (let k = 0, nt = roots.length; k < nt; k++) {
      let n = roots[k];
      let f = feat[n];
      while (f >= 0) {
        n = x[f] <= thr[n] ? left[n] : right[n];
        f = feat[n];
      }
      s += val[n];
    }
    return s / roots.length;
  }

  /** Leaf index per tree for one feature vector (handy for explaining a decision). */
  leaves(features) {
    const x = Array.from({ length: this.nFeatures }, (_, i) => Math.fround(features[i]));
    return Array.from(this.roots, (r) => {
      let n = r;
      while (this.feat[n] >= 0) n = x[this.feat[n]] <= this.thr[n] ? this.left[n] : this.right[n];
      return n;
    });
  }
}

/** Build a Forest from the parsed crash_model.json object. */
export function forestFromJSON(obj) {
  const trees = obj.trees;
  if (!Array.isArray(trees) || trees.length === 0) throw new Error("crash model has no trees");
  let total = 0;
  for (const t of trees) total += t.f.length;
  const feat = new Int8Array(total);
  const thr = new Float64Array(total);
  const left = new Int32Array(total);
  const right = new Int32Array(total);
  const val = new Float64Array(total);
  const roots = new Int32Array(trees.length);
  const nFeatures = obj.features ? obj.features.length : 9;
  let off = 0;
  for (let k = 0; k < trees.length; k++) {
    const { f, t, l, r, p } = trees[k];
    const n = f.length;
    if (t.length !== n || l.length !== n || r.length !== n || p.length !== n) {
      throw new Error(`tree ${k}: node arrays differ in length`);
    }
    roots[k] = off;
    for (let i = 0; i < n; i++) {
      const fi = f[i];
      if (fi >= nFeatures) throw new Error(`tree ${k}: feature index ${fi} out of range`);
      feat[off + i] = fi < 0 ? -2 : fi;
      thr[off + i] = t[i];
      left[off + i] = l[i] < 0 ? -1 : off + l[i];
      right[off + i] = r[i] < 0 ? -1 : off + r[i];
      val[off + i] = p[i];
      if (fi >= 0 && (l[i] < 0 || r[i] < 0 || l[i] >= n || r[i] >= n)) {
        throw new Error(`tree ${k}: node ${i} has bad children`);
      }
    }
    off += n;
  }
  return new Forest({
    feat, thr, left, right, val, roots, nFeatures,
    threshold: obj.threshold ?? 0.5,
    triggerG: obj.trigger_g ?? 2.5,
    features: obj.features ?? [],
    decideAtS: obj.decide_at_s ?? null,
    postWindow: obj.post_window ?? null,
  });
}

/** Read JSON from a URL (browser) or a file path / file: URL (Node). */
export async function loadJSON(url) {
  const base = globalThis.location?.href;
  const href = String(url);
  if (base || /^https?:/i.test(href)) {
    const res = await fetch(base ? new URL(href, base) : href);
    if (!res.ok) throw new Error(`${href}: HTTP ${res.status}`);
    return res.json();
  }
  const { readFile } = await import("node:fs/promises");
  return JSON.parse(await readFile(href.startsWith("file:") ? new URL(href) : href, "utf8"));
}

/** Fetch and build the crash model. */
export async function loadForest(url = "data/crash_model.json") {
  return forestFromJSON(await loadJSON(url));
}

/** "high" if the phone ended up turned over (> 45 degrees) or the hit was above 6 g (as demo.py). */
export function severityOf(features) {
  return features[3] > 45 || features[0] > 6 ? "high" : "moderate";
}

/** model.predict_proba for a whole trace: 0 when nothing crossed the trigger. */
export function crashProbability(forest, trace) {
  if (!triggered(trace)) return 0;
  return forest.predictProba(extract(trace));
}

/** Everything about one trace: {triggered, probability, isCrash, severity, features}. */
export function assessTrace(forest, trace) {
  const features = extract(trace);
  const trig = triggered(trace);
  const probability = trig ? forest.predictProba(features) : 0;
  return {
    triggered: trig,
    probability,
    isCrash: trig && probability >= forest.threshold,
    severity: severityOf(features),
    features,
  };
}
