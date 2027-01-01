// Hard-brake events from ordinary 1 Hz GPS (position and speed): the same algorithm as
// ridesaathi/nearmiss/detect.py, as a batch function and as a streaming detector for live GPS.
//
// An event is a speed drop of at least 3.0 m/s^2 (about 0.3 g) between consecutive fixes, starting
// from at least 15 km/h, with a total drop of at least 9 km/h. Consecutive braking intervals are one
// event, placed where the speed was lowest within 4 fixes after the braking (where the vehicle
// stopped or slowed for whatever was in the road). A gap of more than 2.5 s, fixes closer than 0.2 s,
// or a change of trip id breaks the series.
// event: {trip, t, lat, lon, v_before_mps, v_min_mps, peak_decel_mps2, heading_deg}

import { pyRound } from "./pyfmt.js";

export const HARD_BRAKE_MPS2 = 3.0;
export const MIN_SPEED_BEFORE_MPS = 15 / 3.6;
export const MIN_DROP_MPS = 9 / 3.6;
export const LOOKAHEAD_S = 4;
export const MAX_DT_S = 2.5;
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Compass heading (degrees) from point 0 to point 1, flat-earth; NaN if they coincide. */
export function headingDeg(lat0, lon0, lat1, lon1) {
  const dy = (lat1 - lat0) * 111320.0;
  const dx = (lon1 - lon0) * 111320.0 * Math.cos(((lat0 + lat1) / 2) * D2R);
  if (Math.abs(dx) + Math.abs(dy) < 1e-9) return NaN;
  return (Math.atan2(dx, dy) * R2D + 360.0) % 360.0;
}

function makeEvent(start, before, m, peak) {
  if (!(start.v >= MIN_SPEED_BEFORE_MPS) || !(start.v - m.v >= MIN_DROP_MPS)) return null;
  let h = headingDeg(start.lat, start.lon, m.lat, m.lon);
  if (Number.isNaN(h) && before) h = headingDeg(before.lat, before.lon, start.lat, start.lon);
  return {
    trip: start.trip,
    t: m.t,
    lat: m.lat,
    lon: m.lon,
    v_before_mps: pyRound(start.v, 3),
    v_min_mps: pyRound(m.v, 3),
    peak_decel_mps2: pyRound(peak, 3),
    heading_deg: Number.isNaN(h) ? null : pyRound(h, 1),
  };
}

function interval(a, b) {
  const dt = b.t - a.t;
  const same = a.trip === b.trip && dt > 0.2 && dt <= MAX_DT_S;
  const dec = same ? (a.v - b.v) / (dt > 0 ? dt : 1) : 0;
  return { same, dec };
}

function sample(s) {
  return { trip: s.trip, t: +s.t, lat: +s.lat, lon: +s.lon, v: s.speed_mps ?? s.speed ?? s.v };
}

/** Batch detection over samples [{trip, t, lat, lon, speed_mps}] (each trip contiguous, in time order). */
export function detectHardBrakes(samples) {
  const s = samples.map(sample);
  const n = s.length;
  if (n < 2) return [];
  const same = new Array(n - 1);
  const dec = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const r = interval(s[i], s[i + 1]);
    same[i] = r.same;
    dec[i] = r.dec;
  }
  const idx = [];
  for (let i = 0; i < n - 1; i++) if (same[i] && dec[i] >= HARD_BRAKE_MPS2) idx.push(i);
  const events = [];
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1) j++;
    const start = idx[i];
    const end = idx[j] + 1;
    if (s[start].v >= MIN_SPEED_BEFORE_MPS) {
      let m = end;
      let k = end;
      while (k + 1 < n && k + 1 - end <= LOOKAHEAD_S && same[k]) {
        k++;
        if (s[k].v < s[m].v) m = k;
      }
      let peak = -Infinity;
      for (let q = start; q < end; q++) if (dec[q] > peak) peak = dec[q];
      const before = start > 0 && same[start - 1] ? s[start - 1] : null;
      const ev = makeEvent(s[start], before, s[m], peak);
      if (ev) events.push(ev);
    }
    i = j + 1;
  }
  return events;
}

/**
 * Streaming version for live GPS: push fixes as they arrive; gives exactly the events the batch
 * function gives for the same fixes. An event is known once 4 fixes after the braking have arrived
 * (or the series breaks), so it comes about 4 s after the braking ended.
 */
export class HardBrakeDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this.prev = null; // last fix
    this.prev2 = null; // the fix before it
    this.prevSame = false; // was the interval prev2 -> prev unbroken?
    this.run = null; // braking run in progress: {start, before, peak}
    this.lookaheads = []; // runs that ended, waiting for their lowest speed: {run, end, m, count}
    this.queue = []; // finished events not yet returned by push()
    this.count = 0;
  }

  /** Add one fix {t, lat, lon, speed_mps[, trip]}; returns all events completed by it. */
  pushAll(fix) {
    const s = sample(fix);
    const done = [];
    const p = this.prev;
    if (p) {
      const { same, dec } = interval(p, s);
      // runs that already ended look one fix further for their lowest speed
      const keep = [];
      for (const L of this.lookaheads) {
        if (same && L.count < LOOKAHEAD_S) {
          L.count++;
          if (s.v < L.m.v) L.m = s;
          if (L.count < LOOKAHEAD_S) {
            keep.push(L);
            continue;
          }
        }
        const ev = makeEvent(L.run.start, L.run.before, L.m, L.run.peak);
        if (ev) done.push(ev);
      }
      this.lookaheads = keep;
      const cand = same && dec >= HARD_BRAKE_MPS2;
      if (cand) {
        if (this.run) {
          if (dec > this.run.peak) this.run.peak = dec;
        } else {
          this.run = { start: p, before: this.prevSame ? this.prev2 : null, peak: dec };
        }
      } else if (this.run) {
        // the run ended at p; its lookahead starts with this interval
        const L = { run: this.run, m: p, count: 0 };
        this.run = null;
        if (same) {
          L.count = 1;
          if (s.v < L.m.v) L.m = s;
        }
        if (same && L.count < LOOKAHEAD_S) {
          this.lookaheads.push(L);
        } else {
          const ev = makeEvent(L.run.start, L.run.before, L.m, L.run.peak);
          if (ev) done.push(ev);
        }
      }
      this.prevSame = same;
    }
    this.prev2 = p;
    this.prev = s;
    this.count++;
    return done;
  }

  /** Add one fix; returns the next finished event or null (more than one can finish at a gap). */
  push(fix) {
    for (const ev of this.pushAll(fix)) this.queue.push(ev);
    return this.queue.length ? this.queue.shift() : null;
  }

  /** End of data: finish what is pending (as the batch function does at the last fix). */
  flush() {
    const done = this.queue.splice(0);
    if (this.run && this.prev) {
      // the data ended inside a braking run: its lowest speed is the last fix
      this.lookaheads.push({ run: this.run, m: this.prev, count: 0 });
      this.run = null;
    }
    for (const L of this.lookaheads) {
      const ev = makeEvent(L.run.start, L.run.before, L.m, L.run.peak);
      if (ev) done.push(ev);
    }
    this.lookaheads = [];
    return done;
  }
}
