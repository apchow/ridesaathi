// Time-to-collision alerts from dashcam detections, a port of ridesaathi/hazard/ttc.py.
//
// TTC comes from how fast a vehicle's box grows: TTC ~= h / (dh/dt), from a least-squares line
// through ln(box height) over the last 0.6 s. Alerts stay rare on purpose: only vehicles in the
// rider's path (lateral offset in metres), only when TTC is under 2 s, one alert per vehicle per 5 s,
// 3 s between any two alerts, and nothing at all when most recent boxes are low-confidence (night,
// rain, glare): the alerter says "camera alerts paused" once instead of guessing.
// det:   {t, trackId, x1, y1, x2, y2, score, cls}
// alert: {t, trackId, ttc_s, kind: "vehicle_closing_ahead"}

import { pyRound } from "./pyfmt.js";

export const DEFAULT_TTC_CONFIG = Object.freeze({
  frameW: 1280,
  frameH: 720,
  ttcAlertS: 2.0,
  pathHalfWidthM: 1.5, // rider's path: 1.5 m either side of the camera axis
  assumedVehicleHM: 1.5, // turns pixels into metres (a rough guess for cars)
  minHistoryS: 0.4,
  fitWindowS: 0.6,
  minScore: 0.5,
  perObjectCooldownS: 5.0,
  globalGapS: 3.0,
  lowConfPauseFrac: 0.6, // if more than 60% of recent boxes are low-confidence, pause
  historyLen: 120, // boxes kept per track (Python deque maxlen)
  scoresLen: 60, // recent scores kept for the pause rule
  maxTracks: 256, // least recently seen tracks are forgotten beyond this (Python keeps all)
});

const SNAKE = {
  frame_w: "frameW", frame_h: "frameH", ttc_alert_s: "ttcAlertS", path_half_width_m: "pathHalfWidthM",
  assumed_vehicle_h_m: "assumedVehicleHM", min_history_s: "minHistoryS", fit_window_s: "fitWindowS",
  min_score: "minScore", per_object_cooldown_s: "perObjectCooldownS", global_gap_s: "globalGapS",
  low_conf_pause_frac: "lowConfPauseFrac",
};

function normalise(cfg) {
  const out = { ...DEFAULT_TTC_CONFIG };
  for (const [k, v] of Object.entries(cfg || {})) {
    const key = SNAKE[k] || k;
    if (key in out && v !== undefined && v !== null) out[key] = v;
  }
  return out;
}

class Track {
  constructor(cap) {
    this.cap = cap;
    this.t = new Float64Array(cap);
    this.h = new Float64Array(cap);
    this.start = 0;
    this.len = 0;
  }

  push(t, h) {
    const i = (this.start + this.len) % this.cap;
    this.t[i] = t;
    this.h[i] = h;
    if (this.len < this.cap) this.len++;
    else this.start = (this.start + 1) % this.cap;
  }
}

export class TTCAlerter {
  constructor(cfg = {}) {
    this.cfg = normalise(cfg);
    this.tracks = new Map();
    this.lastAlertObj = new Map();
    this.lastAlertT = -1e9;
    this._low = new Uint8Array(this.cfg.scoresLen);
    this._lowHead = 0;
    this._nScores = 0;
    this._nLow = 0;
    this.paused = false;
    this.events = [];
    this._xs = new Float64Array(this.cfg.historyLen);
    this._ys = new Float64Array(this.cfg.historyLen);
  }

  _pushScore(score) {
    const low = score < this.cfg.minScore ? 1 : 0;
    const cap = this._low.length;
    if (this._nScores === cap) {
      this._nLow -= this._low[this._lowHead];
    } else {
      this._nScores++;
    }
    this._low[this._lowHead] = low;
    this._nLow += low;
    this._lowHead = (this._lowHead + 1) % cap;
  }

  _inCorridor(d) {
    // lateral offset in metres from the box centre, scaled by box height (a car of known height
    // gives the range); a pixel-only corridor would alarm on far cars in the next lane
    const h = Math.max(d.y2 - d.y1, 1.0);
    const cx = (d.x1 + d.x2) / 2;
    const lateralM = ((cx - this.cfg.frameW / 2) * this.cfg.assumedVehicleHM) / h;
    return Math.abs(lateralM) <= this.cfg.pathHalfWidthM;
  }

  /** Current TTC (s) of a track, or null if it is not closing in or there is too little history. */
  ttc(trackId) {
    const tr = this.tracks.get(trackId);
    if (!tr || tr.len < 3) return null;
    const cap = tr.cap;
    const tFirst = tr.t[tr.start];
    const tEnd = tr.t[(tr.start + tr.len - 1) % cap];
    if (tEnd - tFirst < this.cfg.minHistoryS) return null;
    const from = tEnd - this.cfg.fitWindowS;
    const xs = this._xs;
    const ys = this._ys;
    let n = 0;
    for (let i = 0; i < tr.len; i++) {
      const j = (tr.start + i) % cap;
      const t = tr.t[j];
      if (t >= from) {
        xs[n] = t;
        ys[n] = Math.log(tr.h[j]);
        n++;
      }
    }
    if (n < 3) return null;
    // least-squares slope of ln(h) against time (np.polyfit degree 1), centred for accuracy
    const x0 = xs[0];
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) {
      mx += xs[i] - x0;
      my += ys[i];
    }
    mx /= n;
    my /= n;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - x0 - mx;
      sxy += dx * (ys[i] - my);
      sxx += dx * dx;
    }
    if (!(sxx > 0)) return null;
    const slope = sxy / sxx; // d ln h / dt
    if (slope <= 1e-3) return null; // not closing in
    return 1.0 / slope;
  }

  _track(id) {
    let tr = this.tracks.get(id);
    if (tr) {
      this.tracks.delete(id); // keep the map in least-recently-seen order
    } else {
      tr = new Track(this.cfg.historyLen);
      if (this.tracks.size >= this.cfg.maxTracks) {
        const oldest = this.tracks.keys().next().value;
        this.tracks.delete(oldest);
        this.lastAlertObj.delete(oldest);
      }
    }
    this.tracks.set(id, tr);
    return tr;
  }

  /** One camera frame's detections (array, may be empty). Returns the alerts raised. */
  update(dets) {
    const out = [];
    const cfg = this.cfg;
    for (const d of dets) this._pushScore(d.score);
    if (this._nScores >= 20) {
      const low = this._nLow / this._nScores;
      const was = this.paused;
      this.paused = low > cfg.lowConfPauseFrac;
      if (this.paused !== was && dets.length) {
        this.events.push({ t: dets[0].t, event: this.paused ? "camera_alerts_paused" : "camera_alerts_resumed" });
      }
    }
    for (const d of dets) {
      if (d.score < cfg.minScore) continue;
      this._track(d.trackId).push(d.t, Math.max(d.y2 - d.y1, 1.0));
      if (this.paused || !this._inCorridor(d)) continue;
      const ttc = this.ttc(d.trackId);
      if (ttc === null || ttc > cfg.ttcAlertS) continue;
      const lastObj = this.lastAlertObj.has(d.trackId) ? this.lastAlertObj.get(d.trackId) : -1e9;
      if (d.t - lastObj < cfg.perObjectCooldownS) continue;
      if (d.t - this.lastAlertT < cfg.globalGapS) continue;
      this.lastAlertObj.set(d.trackId, d.t);
      this.lastAlertT = d.t;
      out.push({ t: d.t, trackId: d.trackId, ttc_s: pyRound(ttc, 2), kind: "vehicle_closing_ahead" });
    }
    return out;
  }
}

/** Run a list of frames through a fresh alerter: {alerts, events}. */
export function runFrames(frames, cfg = {}) {
  const al = new TTCAlerter(cfg);
  const alerts = [];
  for (const dets of frames) for (const a of al.update(dets)) alerts.push(a);
  return { alerts, events: al.events };
}
