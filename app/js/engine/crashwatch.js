// Live crash watch: phone motion stream in, crash decisions out.
//
// Same decision as the batch code (ridesaathi/crash/classify_csv.py + features.py + the forest):
//   * motion samples at any rate are resampled to a uniform 100 Hz grid by linear interpolation
//     (as load_csv.py does), GPS speed is held from the latest fix;
//   * a trigger is |a| > 2.5 g; the peak is the largest |a| within 1 s after the first crossing;
//   * at tPeak + postS (4.6 s) the features are computed on [tPeak - 3 s, tPeak + postS] and the
//     forest gives the crash probability. If that window holds a bigger peak later than the anchor
//     (a pothole and then the real fall a second later), the anchor moves to it and the decision
//     waits for its full window, so the features are those of the biggest hit, as in the batch code.
//   * after a crash decision new triggers are ignored for refractoryS (the rider is being asked
//     "Are you okay?"); after a non-crash decision the watch re-arms at once, so a fall right after
//     a pothole is not missed.
//   * fast lane (optional, opts.fastForest = crash_model_fast.json): at tPeak + 2.0 s the fast model
//     (ridesaathi/crash/latency_study.py) looks at the samples so far; if it is sure (probability >=
//     its threshold, 0.55) an "early" decision {stage: "early", isCrash: true, ...} starts the voice
//     check 2.6 s sooner. The tPeak + postS decision still comes as {stage: "final", ...}; if it says
//     "not a crash" after an early start it carries withdrawn: true (the check should be cancelled).
//     Without a fast forest every decision is {stage: "final"} as before.
// Per sample the work is a few float32 operations on preallocated typed arrays (no allocation).

import { extract, extractAt, TRIGGER_G } from "./features.js";
import { severityOf } from "./forest.js";
import { pyRoundInt } from "./pyfmt.js";

const f32 = Math.fround;
const clock = () => (globalThis.performance ? globalThis.performance.now() : Date.now());
const num = (v) => {
  const x = +v; // null -> 0, undefined -> NaN
  return Number.isFinite(x) ? x : 0;
};

export class CrashWatch {
  /**
   * @param forest  a Forest from forest.js (predictProba, threshold, triggerG)
   * @param opts    fs (grid rate, Hz), preS / postS (window around the peak), refractoryS,
   *                bufferS (ring length), maxGapS (a longer pause in samples starts a new segment),
   *                triggerG, threshold (default: the forest's),
   *                fastForest (crash_model_fast.json; enables the early stage), fastDelayS (default:
   *                the fast forest's decide_at_s, 2.0), fastThreshold (default: the fast forest's, 0.55)
   */
  constructor(forest, {
    fs = 100, preS = 3, postS = 4.6, refractoryS = 5, bufferS = 12, maxGapS = 1,
    peakSearchS = 1, maxReanchor = 3, triggerG, threshold, fastForest = null, fastDelayS, fastThreshold,
  } = {}) {
    if (!forest || typeof forest.predictProba !== "function") {
      throw new TypeError("CrashWatch needs a Forest (await loadForest('data/crash_model.json'))");
    }
    this.forest = forest;
    this.fs = fs;
    this.preN = Math.round(preS * fs);
    this.postN = Math.round(postS * fs);
    this.searchN = Math.round(peakSearchS * fs);
    this.refractoryS = refractoryS;
    this.maxGapS = maxGapS;
    this.maxReanchor = maxReanchor;
    this.triggerG = triggerG ?? forest?.triggerG ?? TRIGGER_G;
    this.threshold = threshold ?? forest?.threshold ?? 0.5;
    this.fastForest = fastForest;
    this.fastDelayS = fastDelayS ?? fastForest?.decideAtS ?? 2.0;
    this.fastN = pyRoundInt(this.fastDelayS * fs); // extract_at keeps samples before p + round(delay * fs)
    this.fastThreshold = fastThreshold ?? fastForest?.threshold ?? 0.55;
    if (fastForest && this.fastN >= this.postN) throw new RangeError("the fast lane must decide before postS");
    this.cap = Math.max(Math.ceil(bufferS * fs), this.preN + this.postN + this.searchN + 2);
    const cap = this.cap;
    this.acc = new Float32Array(cap * 3);
    this.gyro = new Float32Array(cap * 3);
    this.speed = new Float32Array(cap);
    this.amag = new Float32Array(cap);
    this._wAcc = new Float32Array(cap * 3);
    this._wGyro = new Float32Array(cap * 3);
    this._wSpeed = new Float32Array(cap);
    this._feat = new Float64Array(9);
    this._fastFeat = new Float64Array(9);
    this._best = 0;
    this._cur = new Float64Array(6);
    this._prev = new Float64Array(6);
    this._spT = [];
    this._spV = [];
    this._listeners = [];
    this._triggerListeners = [];
    this.reset();
  }

  reset() {
    this.k = 0; // grid samples written so far (index of the next one)
    this.segStart = 0; // first grid index of the current unbroken stretch of samples
    this.t0 = NaN; // time of grid index segStart
    this.lastT = NaN; // time of the last raw sample
    this.speedNow = 0;
    this._spT.length = 0;
    this._spV.length = 0;
    this._spHead = 0;
    this.pending = false;
    this.crossIdx = -1;
    this.peakIdx = -1;
    this.peakVal = 0;
    this.reanchors = 0;
    this.fastDone = false;
    this.early = null; // the early decision of the pending event, if one was made
    this.fastProb = null;
    this.armT = -Infinity;
    this.lastG = 0;
    this.lastDecision = null;
    this._decision = null;
  }

  /** Register a decision callback; returns a function that removes it. */
  onDecision(cb) {
    this._listeners.push(cb);
    return () => { this._listeners = this._listeners.filter((f) => f !== cb); };
  }

  /** Called at the moment of a trigger ({tCross, g}), before the decision; returns an unsubscribe. */
  onTrigger(cb) {
    this._triggerListeners.push(cb);
    return () => { this._triggerListeners = this._triggerListeners.filter((f) => f !== cb); };
  }

  get state() {
    return this.pending ? "pending" : "idle";
  }

  /** Time (s) of grid index i of the current segment. */
  timeOf(i) {
    return this.t0 + (i - this.segStart) / this.fs;
  }

  /** GPS speed in km/h at time t (seconds, same clock as pushMotion); held until the next fix. */
  pushSpeed(t, kmh) {
    const tt = t === null || t === undefined || !Number.isFinite(+t) ? -Infinity : +t;
    this._spT.push(tt);
    this._spV.push(num(kmh));
  }

  /**
   * One motion sample: t in seconds (any rate, increasing), acceleration including gravity in g,
   * rotation rate in deg/s. Returns the decision made during this call, or null.
   */
  pushMotion(t, ax, ay, az, gx, gy, gz) {
    t = +t;
    if (!Number.isFinite(t)) return null;
    const c = this._cur;
    c[0] = num(ax); c[1] = num(ay); c[2] = num(az); c[3] = num(gx); c[4] = num(gy); c[5] = num(gz);
    this._decision = null;
    if (Number.isNaN(this.lastT)) {
      this._startSegment(t);
    } else if (!(t > this.lastT)) {
      return null; // repeated or out-of-order timestamp
    } else if (t - this.lastT > this.maxGapS) {
      this._finishPending();
      this._startSegment(t);
    } else {
      const p = this._prev;
      const t1 = this.lastT;
      const span = t - t1;
      for (;;) {
        const tg = this.t0 + (this.k - this.segStart) / this.fs;
        if (tg > t) break;
        if (tg === t) {
          this._write(tg, c[0], c[1], c[2], c[3], c[4], c[5]);
        } else {
          const w = (tg - t1) / span;
          this._write(tg, p[0] + (c[0] - p[0]) * w, p[1] + (c[1] - p[1]) * w, p[2] + (c[2] - p[2]) * w,
            p[3] + (c[3] - p[3]) * w, p[4] + (c[4] - p[4]) * w, p[5] + (c[5] - p[5]) * w);
        }
      }
    }
    this.lastT = t;
    this._prev.set(c);
    return this._decision;
  }

  /** End of stream: decide a pending event now with the samples there are. Returns it or null. */
  flush() {
    this._decision = null;
    this._finishPending();
    return this._decision;
  }

  /** Copy the most recent |a| values (g, oldest first) into `out`; returns how many were copied. */
  copyRecentG(out) {
    const n = Math.min(out.length, this.k - this.segStart, this.cap);
    for (let i = 0; i < n; i++) out[i] = this.amag[(this.k - n + i) % this.cap];
    return n;
  }

  _startSegment(t) {
    this.segStart = this.k;
    this.t0 = t;
    const c = this._cur;
    this._write(t, c[0], c[1], c[2], c[3], c[4], c[5]);
  }

  _write(tg, ax, ay, az, gx, gy, gz) {
    const k = this.k;
    const j = k % this.cap;
    const j3 = 3 * j;
    const acc = this.acc;
    const gyro = this.gyro;
    acc[j3] = ax; acc[j3 + 1] = ay; acc[j3 + 2] = az;
    gyro[j3] = gx; gyro[j3 + 1] = gy; gyro[j3 + 2] = gz;
    const spT = this._spT;
    if (this._spHead < spT.length) {
      while (this._spHead < spT.length && spT[this._spHead] <= tg) this.speedNow = this._spV[this._spHead++];
      if (this._spHead === spT.length) {
        spT.length = 0;
        this._spV.length = 0;
        this._spHead = 0;
      }
    }
    this.speed[j] = this.speedNow;
    const x = acc[j3], y = acc[j3 + 1], z = acc[j3 + 2];
    const g = f32(Math.sqrt(f32(f32(f32(x * x) + f32(y * y)) + f32(z * z))));
    this.amag[j] = g;
    this.lastG = g;
    this.k = k + 1;

    if (!this.pending) {
      if (g > this.triggerG && tg > this.armT) {
        this.pending = true;
        this.crossIdx = k;
        this.peakIdx = k;
        this.peakVal = g;
        this.reanchors = 0;
        this.fastDone = false;
        this.early = null;
        this.fastProb = null;
        for (const cb of this._triggerListeners) cb({ tCross: tg, g });
      }
      return;
    }
    if (k < this.crossIdx + this.searchN && g > this.peakVal) {
      this.peakIdx = k;
      this.peakVal = g;
    }
    if (this.fastForest && !this.fastDone && k >= this.peakIdx + this.fastN) this._fast(k);
    if (k >= this.peakIdx + this.postN) this._decide(k, false);
  }

  /** Index of the largest |a| (the first one) in grid indices [lo, hi]; its value goes to this._best. */
  _argmax(lo, hi) {
    const cap = this.cap;
    const am = this.amag;
    let p = lo;
    let best = am[lo % cap];
    for (let i = lo + 1; i <= hi; i++) {
      const v = am[i % cap];
      if (v > best) {
        best = v;
        p = i;
      }
    }
    this._best = best;
    return p;
  }

  /** Contiguous copy of grid indices [lo, hi] as a trace. */
  _window(lo, hi) {
    const cap = this.cap;
    const n = hi - lo + 1;
    const j0 = lo % cap;
    const first = Math.min(n, cap - j0);
    this._wAcc.set(this.acc.subarray(3 * j0, 3 * (j0 + first)), 0);
    this._wGyro.set(this.gyro.subarray(3 * j0, 3 * (j0 + first)), 0);
    this._wSpeed.set(this.speed.subarray(j0, j0 + first), 0);
    if (first < n) {
      const rest = n - first;
      this._wAcc.set(this.acc.subarray(0, 3 * rest), 3 * first);
      this._wGyro.set(this.gyro.subarray(0, 3 * rest), 3 * first);
      this._wSpeed.set(this.speed.subarray(0, rest), first);
    }
    return {
      fs: this.fs,
      acc: this._wAcc.subarray(0, 3 * n),
      gyro: this._wGyro.subarray(0, 3 * n),
      speed: this._wSpeed.subarray(0, n),
    };
  }

  // Fast lane: the samples before peak + fastDelayS, as latency_study.extract_at sees them.
  _fast(k) {
    const end = k - 1;
    const lo = Math.max(this.peakIdx - this.preN, this.segStart, end - this.cap + 1);
    const p = this._argmax(lo, end);
    const best = this._best;
    if (p > this.peakIdx && this.reanchors < this.maxReanchor) {
      this.peakIdx = p; // a bigger hit came later: both stages wait for it
      this.peakVal = best;
      this.reanchors++;
      return;
    }
    const trace = this._window(lo, end);
    const start = clock();
    const features = extractAt(trace, this.fastDelayS, this._fastFeat);
    const probability = this.fastForest.predictProba(features);
    const latencyMs = clock() - start;
    this.fastDone = true;
    this.fastProb = probability;
    if (probability < this.fastThreshold) return;
    const d = {
      stage: "early",
      tPeak: this.timeOf(p),
      tDecided: this.timeOf(k),
      tTrigger: this.timeOf(this.crossIdx),
      probability,
      threshold: this.fastThreshold,
      severity: severityOf(features),
      features: Float64Array.from(features),
      isCrash: true,
      latencyMs,
      peakG: best,
      flushed: false,
    };
    this.early = d;
    this.lastDecision = d;
    this._decision = d;
    for (const cb of this._listeners) cb(d);
  }

  _finishPending() {
    if (this.pending && this.k > 0) this._decide(this.k - 1, true);
  }

  _decide(kEnd, final) {
    const lo = Math.max(this.peakIdx - this.preN, this.segStart, kEnd - this.cap + 1);
    const p = this._argmax(lo, kEnd);
    const best = this._best;
    if (!final && p > this.peakIdx && this.reanchors < this.maxReanchor) {
      // a bigger hit came after the anchor: decide on it, with its full window
      this.peakIdx = p;
      this.peakVal = best;
      this.reanchors++;
      if (!this.early) this.fastDone = false; // the fast lane may look again at the new peak
      return null;
    }
    const trace = this._window(lo, kEnd);
    const start = clock();
    const features = extract(trace, this._feat);
    const probability = this.forest.predictProba(features);
    const latencyMs = clock() - start;
    const isCrash = probability >= this.threshold;
    const tDecided = this.timeOf(kEnd);
    const d = {
      stage: "final",
      tPeak: this.timeOf(p),
      tDecided,
      tTrigger: this.timeOf(this.crossIdx),
      probability,
      threshold: this.threshold,
      severity: severityOf(features),
      features: Float64Array.from(features),
      isCrash,
      latencyMs,
      peakG: best,
      flushed: final,
      early: this.early !== null, // an early decision came before this one
      withdrawn: this.early !== null && !isCrash, // ...and this one says it was not a crash
      earlyProbability: this.fastProb, // fast-lane probability (null without a fast forest)
    };
    this.pending = false;
    this.armT = tDecided + (isCrash ? this.refractoryS : 0);
    this.lastDecision = d;
    this._decision = d;
    for (const cb of this._listeners) cb(d);
    return d;
  }
}
