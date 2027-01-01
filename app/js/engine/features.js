// Crash features, an exact port of ridesaathi/crash/features.py.
//
// The Python code runs numpy on float32 arrays, so every step below reproduces numpy's float32
// arithmetic with Math.fround: row norms add x², y², z² in float32; 1-D sums use numpy's pairwise
// summation (8 accumulators, blocks of 128); column means add rows one by one; np.dot on 3-vectors
// accumulates in double (OpenBLAS sdot) and rounds once; std is the population std (ddof = 0);
// window offsets use Python int() truncation and slice clipping. The only step that is not
// bit-identical everywhere is float32 arccos (numpy may use a SIMD approximation): the angle can
// differ by about 1e-6 degrees, far below any tree threshold gap.

import { pyRoundInt } from "./pyfmt.js";

export const FEATURE_NAMES = Object.freeze([
  "peak_acc_g",
  "peak_gyro_dps",
  "time_above_2p5g_s",
  "orientation_change_deg",
  "post_acc_std_g",
  "post_gyro_mean_dps",
  "speed_before_kmh",
  "speed_after_kmh",
  "max_jerk_g_per_s",
]);

export const TRIGGER_G = 2.5;

const f32 = Math.fround;
const EPS9 = f32(1e-9);
const DEG = f32(180 / f32(Math.PI)); // numpy's float32 rad2deg constant (180.0f / NPY_PIf)

// Scratch buffers, grown on demand (the engine is single threaded).
let AMAG = new Float32Array(1024);
let GMAG = new Float32Array(1024);
let TMP = new Float32Array(1024);
const WIN = new Int32Array(6);

function ensure(n) {
  if (AMAG.length < n) {
    const m = Math.max(n, AMAG.length * 2);
    AMAG = new Float32Array(m);
    GMAG = new Float32Array(m);
    TMP = new Float32Array(m);
  }
}

function asF32(a) {
  return a instanceof Float32Array ? a : Float32Array.from(a);
}

/** |v| per row of an interleaved float32 [x, y, z, ...] array, as np.linalg.norm(v, axis=1). */
export function rowNorms(v, out, n) {
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const x = v[j], y = v[j + 1], z = v[j + 2];
    out[i] = f32(Math.sqrt(f32(f32(f32(x * x) + f32(y * y)) + f32(z * z))));
  }
  return out;
}

/** numpy's pairwise float32 sum of a[lo, lo + n). */
export function pairwiseSum32(a, lo, n) {
  if (n < 8) {
    let res = -0;
    for (let i = lo, e = lo + n; i < e; i++) res = f32(res + a[i]);
    return res;
  }
  if (n <= 128) {
    let r0 = a[lo], r1 = a[lo + 1], r2 = a[lo + 2], r3 = a[lo + 3];
    let r4 = a[lo + 4], r5 = a[lo + 5], r6 = a[lo + 6], r7 = a[lo + 7];
    const m = n - (n % 8);
    let i = 8;
    for (; i < m; i += 8) {
      const b = lo + i;
      r0 = f32(r0 + a[b]); r1 = f32(r1 + a[b + 1]); r2 = f32(r2 + a[b + 2]); r3 = f32(r3 + a[b + 3]);
      r4 = f32(r4 + a[b + 4]); r5 = f32(r5 + a[b + 5]); r6 = f32(r6 + a[b + 6]); r7 = f32(r7 + a[b + 7]);
    }
    let res = f32(f32(f32(r0 + r1) + f32(r2 + r3)) + f32(f32(r4 + r5) + f32(r6 + r7)));
    for (; i < n; i++) res = f32(res + a[lo + i]);
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return f32(pairwiseSum32(a, lo, n2) + pairwiseSum32(a, lo + n2, n - n2));
}

/** np.sum on a float32 slice: identity 0 plus the pairwise sum. */
function sum32(a, lo, hi) {
  return f32(0 + pairwiseSum32(a, lo, hi - lo));
}

function mean32(a, lo, hi) {
  return f32(sum32(a, lo, hi) / (hi - lo));
}

function std32(a, lo, hi) {
  const n = hi - lo;
  const m = mean32(a, lo, hi);
  for (let i = 0; i < n; i++) {
    const d = f32(a[lo + i] - m);
    TMP[i] = d * d; // stored as float32
  }
  return f32(Math.sqrt(f32(sum32(TMP, 0, n) / n)));
}

/** float32 norm of a 3-vector via np.dot (double accumulation, one rounding). */
function norm3(x, y, z) {
  return f32(Math.sqrt(f32(f32(x * x) + f32(y * y) + f32(z * z))));
}

/** Angle in degrees between two float32 3-vectors, as features._angle_deg. */
export function angleDeg(a0, a1, a2, b0, b1, b2) {
  const da = f32(norm3(a0, a1, a2) + EPS9);
  const db = f32(norm3(b0, b1, b2) + EPS9);
  const x0 = f32(a0 / da), x1 = f32(a1 / da), x2 = f32(a2 / da);
  const y0 = f32(b0 / db), y1 = f32(b1 / db), y2 = f32(b2 / db);
  let d = f32(f32(x0 * y0) + f32(x1 * y1) + f32(x2 * y2));
  if (d < -1) d = -1;
  else if (d > 1) d = 1;
  return f32(f32(Math.acos(d)) * DEG);
}

// Python: lo = min(max(0, p + int(a*fs)), n - 5); hi = max(min(n, p + int(b*fs)), lo + 5); slice(lo, hi)
function win(slot, p, a, b, fs, n) {
  let lo = Math.min(Math.max(0, p + Math.trunc(a * fs)), n - 5);
  let hi = Math.max(Math.min(n, p + Math.trunc(b * fs)), lo + 5);
  // Python slice normalisation (only matters for traces shorter than 5 samples)
  if (lo < 0) lo = Math.max(0, lo + n);
  if (hi < 0) hi = Math.max(0, hi + n);
  if (lo > n) lo = n;
  if (hi > n) hi = n;
  if (hi < lo) hi = lo;
  WIN[slot] = lo;
  WIN[slot + 1] = hi;
}

/**
 * The 9 features of features.py for a trace {fs, acc, gyro, speed}: acc and gyro are interleaved
 * Float32Array(n * 3) in g and deg/s, speed Float32Array(n) in km/h. Returns Float64Array(9) of
 * float32 values (written into `out` if given).
 */
export function extract(trace, out = new Float64Array(9)) {
  return featuresCore(trace, -1, out);
}

/**
 * ridesaathi/crash/latency_study.extract_at: the same features as if the phone decided delayS seconds
 * after the peak, from only the samples it has by then. p is the peak of the whole trace; samples from
 * p + round(delayS * fs) on are dropped; the post window is [min(2.0, delayS - 0.5), delayS] after the
 * peak. extractAt(trace, 4.5) equals extract(trace).
 */
export function extractAt(trace, delayS, out = new Float64Array(9)) {
  return featuresCore(trace, delayS, out);
}

// delayS < 0: features.extract; otherwise latency_study.extract_at(trace, delayS)
function featuresCore(trace, delayS, out) {
  const fs = trace.fs || 100;
  const acc = asF32(trace.acc);
  const gyro = asF32(trace.gyro);
  const speed = asF32(trace.speed);
  const nAll = Math.floor(acc.length / 3);
  ensure(nAll);
  const amag = rowNorms(acc, AMAG, nAll);

  let p = 0;
  let best = amag[0];
  for (let i = 1; i < nAll; i++) {
    if (amag[i] > best) {
      best = amag[i];
      p = i;
    }
  }
  let n = nAll;
  let postA = 2.0;
  let postB = 4.5;
  if (delayS >= 0) {
    n = Math.min(nAll, p + pyRoundInt(delayS * fs)); // Python: int(round(delay_s * fs))
    postA = Math.min(2.0, delayS - 0.5);
    postB = delayS;
  }
  let peak = best; // max over the samples kept: the global peak unless the cut falls before it
  if (p >= n) {
    peak = -Infinity;
    for (let i = 0; i < n; i++) if (amag[i] > peak) peak = amag[i];
  }
  win(0, p, -2.5, -0.5, fs, n); // pre
  win(2, p, postA, postB, fs, n); // post
  win(4, p, -0.3, 1.5, fs, n); // impact
  const preLo = WIN[0], preHi = WIN[1], postLo = WIN[2], postHi = WIN[3], impLo = WIN[4], impHi = WIN[5];
  // |gyro| is only read in the impact and post windows
  const gmag = GMAG;
  for (let i = Math.min(impLo, postLo), e = Math.max(impHi, postHi), j = 3 * i; i < e; i++, j += 3) {
    const x = gyro[j], y = gyro[j + 1], z = gyro[j + 2];
    gmag[i] = f32(Math.sqrt(f32(f32(f32(x * x) + f32(y * y)) + f32(z * z))));
  }

  // gravity direction before and after: column means (rows added one by one, float32)
  let a0 = 0, a1 = 0, a2 = 0, b0 = 0, b1 = 0, b2 = 0;
  for (let i = preLo, j = 3 * preLo; i < preHi; i++, j += 3) {
    a0 = f32(a0 + acc[j]); a1 = f32(a1 + acc[j + 1]); a2 = f32(a2 + acc[j + 2]);
  }
  for (let i = postLo, j = 3 * postLo; i < postHi; i++, j += 3) {
    b0 = f32(b0 + acc[j]); b1 = f32(b1 + acc[j + 1]); b2 = f32(b2 + acc[j + 2]);
  }
  const nPre = preHi - preLo, nPost = postHi - postLo;
  const orient = angleDeg(f32(a0 / nPre), f32(a1 / nPre), f32(a2 / nPre),
                          f32(b0 / nPost), f32(b1 / nPost), f32(b2 / nPost));

  let gmax = -Infinity;
  let above = 0;
  for (let i = impLo; i < impHi; i++) {
    if (gmag[i] > gmax) gmax = gmag[i];
    if (amag[i] > TRIGGER_G) above++;
  }
  let jerk = 0;
  if (impHi - impLo > 1) {
    const fs32 = f32(fs);
    jerk = -Infinity;
    for (let i = impLo + 1; i < impHi; i++) {
      const j = f32(Math.abs(f32(amag[i] - amag[i - 1])) * fs32);
      if (j > jerk) jerk = j;
    }
  }

  out[0] = peak;
  out[1] = gmax;
  out[2] = f32(above / fs);
  out[3] = orient;
  out[4] = std32(amag, postLo, postHi);
  out[5] = mean32(gmag, postLo, postHi);
  out[6] = mean32(speed, preLo, preHi);
  out[7] = mean32(speed, postLo, postHi);
  out[8] = jerk;
  return out;
}

/** True if any |acc| exceeds the 2.5 g trigger (features.triggered). */
export function triggered(trace) {
  const acc = asF32(trace.acc);
  const n = Math.floor(acc.length / 3);
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const x = acc[j], y = acc[j + 1], z = acc[j + 2];
    if (f32(Math.sqrt(f32(f32(f32(x * x) + f32(y * y)) + f32(z * z)))) > TRIGGER_G) return true;
  }
  return false;
}

/** Build a trace from nested [[x, y, z], ...] arrays (as in demo_sensors.json). */
export function traceFromArrays(acc, gyro, speedKmh, fs = 100) {
  const n = acc.length;
  const a = new Float32Array(n * 3);
  const g = new Float32Array(n * 3);
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const ai = acc[i], gi = gyro[i];
    a[3 * i] = ai[0]; a[3 * i + 1] = ai[1]; a[3 * i + 2] = ai[2];
    g[3 * i] = gi[0]; g[3 * i + 1] = gi[1]; g[3 * i + 2] = gi[2];
    s[i] = speedKmh ? speedKmh[i] || 0 : 0;
  }
  return { fs, acc: a, gyro: g, speed: s };
}
