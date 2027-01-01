// Shared helpers for the engine tests: fixtures (written by `python -m ridesaathi.export_app`),
// app data files and trace decoding.
import { readFileSync } from "node:fs";
import { forestFromJSON } from "../js/engine/forest.js";
import { CrashWatch } from "../js/engine/crashwatch.js";

const APP = new URL("../", import.meta.url);
let fx;
let forest;

export function readAppJSON(rel) {
  return JSON.parse(readFileSync(new URL(rel, APP), "utf8"));
}

export function fixtures() {
  fx ??= JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url), "utf8"));
  return fx;
}

export function crashForest() {
  forest ??= forestFromJSON(readAppJSON("data/crash_model.json"));
  return forest;
}

let fast;
export function fastForest() {
  fast ??= forestFromJSON(readAppJSON("data/crash_model_fast.json"));
  return fast;
}

/** Trace {fs, acc, gyro, speed} from the fixture encoding (integers / 10**decimals, speed per second). */
export function decodeTrace(rec, fs = fixtures().crash.fs, dec = fixtures().crash.decimals) {
  const ka = rec[`acc_e${dec.acc}`];
  const kg = rec[`gyro_e${dec.gyro}`];
  const sa = 10 ** dec.acc;
  const sg = 10 ** dec.gyro;
  const acc = new Float32Array(ka.length);
  const gyro = new Float32Array(kg.length);
  for (let i = 0; i < ka.length; i++) acc[i] = ka[i] / sa;
  for (let i = 0; i < kg.length; i++) gyro[i] = kg[i] / sg;
  const speed = new Float32Array(rec.n);
  for (let i = 0; i < rec.n; i++) speed[i] = rec.speed_1hz[Math.floor(i / fs)];
  return { fs, acc, gyro, speed };
}

/**
 * Stream a 100 Hz trace through a CrashWatch at `rate` Hz (resampled by linear interpolation when
 * rate != fs), with one GPS speed fix per second, then flush. Returns the decisions.
 */
export function streamTrace(trace, rate = trace.fs, { forest = crashForest(), t0 = 0, opts = {} } = {}) {
  const cw = new CrashWatch(forest, opts);
  const out = [];
  cw.onDecision((d) => out.push(d));
  const fs = trace.fs;
  const n = trace.speed.length;
  const a = trace.acc;
  const g = trace.gyro;
  const tEnd = (n - 1) / fs;
  let lastSec = -1;
  for (let j = 0; ; j++) {
    const t = j / rate;
    if (t > tEnd + 1e-9) break;
    const sec = Math.floor(t + 1e-9);
    if (sec !== lastSec) {
      cw.pushSpeed(t0 + sec, trace.speed[Math.min(n - 1, sec * fs)]);
      lastSec = sec;
    }
    if (rate === fs) {
      cw.pushMotion(t0 + t, a[3 * j], a[3 * j + 1], a[3 * j + 2], g[3 * j], g[3 * j + 1], g[3 * j + 2]);
      continue;
    }
    const x = t * fs;
    const i0 = Math.min(Math.floor(x), n - 1);
    const i1 = Math.min(i0 + 1, n - 1);
    const w = x - i0;
    const L = (arr, c) => arr[3 * i0 + c] + (arr[3 * i1 + c] - arr[3 * i0 + c]) * w;
    cw.pushMotion(t0 + t, L(a, 0), L(a, 1), L(a, 2), L(g, 0), L(g, 1), L(g, 2));
  }
  cw.flush();
  return out;
}

/** Relative-or-absolute closeness. */
export function close(a, b, tol = 1e-4) {
  const d = Math.abs(a - b);
  return d <= tol || d <= tol * Math.max(Math.abs(a), Math.abs(b));
}
