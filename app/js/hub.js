// The phone hub's state machine: a JavaScript mirror of ridesaathi/fusion.py.
//
//   RIDING -> (crash probability >= threshold) -> CHECKING
//     (fast lane: an "early" decision about 2 s after the impact starts the check; the
//      "final" decision at about 4.6 s confirms it or withdraws it quietly)
//   CHECKING: "Are you okay?" in the helmet, a window (default 20 s) to cancel
//   CHECKING -> (rider answers in time) -> CANCELLED -> RIDING
//   CHECKING -> (no answer, or "Send help now") -> SOS: bundle built
//   SOS -> (signal) -> SENT
//   SOS -> (no signal) -> QUEUED -> (delivered later) -> SENT
//
// Camera alerts are spoken only in RIDING and never block an SOS.
// Times are seconds on whatever clock the caller uses (a demo runs a faster one).
// The hub only decides; building and sending the SOS is sos.js / ride.js.

export const CHECK_WINDOW_S = 20;
export const STATES = Object.freeze(["RIDING", "CHECKING", "SOS", "QUEUED", "SENT"]);

const r2 = (x) => Math.round(x * 100) / 100;

export class Hub {
  constructor({ crashThreshold = 0.5, windowS = CHECK_WINDOW_S } = {}) {
    this.crashThreshold = crashThreshold;
    this.windowS = windowS;
    this.state = "RIDING";
    this.log = [];
    this.check = null; // {startedAt, severity, probability, windowS}
    this.sos = null; // {t, unanswered, reason, severity, probability}
    this._listeners = new Set();
  }

  on(cb) {
    this._listeners.add(cb);
    return () => this._listeners.delete(cb);
  }

  emit(t, kind, detail = {}) {
    const ev = { t: r2(t), kind, ...detail };
    this.log.push(ev);
    for (const cb of this._listeners) {
      try { cb(ev, this); } catch (e) { console.error(e); }
    }
    return ev;
  }

  _to(t, state) {
    const from = this.state;
    if (from === state) return;
    this.state = state;
    this.emit(t, "state", { from, to: state });
  }

  onCameraAlert(t, ttcS) {
    if (this.state !== "RIDING") return false;
    this.emit(t, "helmet_audio", { prompt: "vehicle_ahead", ttc_s: ttcS });
    return true;
  }

  onCameraPaused(t) {
    this.emit(t, "helmet_audio", { prompt: "camera_paused" });
  }

  /** A final crash-model decision (as fusion.py on_motion). Returns true when it starts the rider check. */
  onMotion(t, crashProb, severity, extra = {}) {
    if (this.state !== "RIDING") return false;
    this.emit(t, "motion_event", { crash_prob: Math.round(crashProb * 1000) / 1000, severity, ...extra });
    if (crashProb >= this.crashThreshold) {
      this._startCheck(t, { severity, probability: crashProb, confirmed: true, stage: extra.stage || "final", tPeak: extra.tPeak });
      return true;
    }
    return false;
  }

  _startCheck(t, { severity, probability, confirmed, stage, tPeak }) {
    this.check = { startedAt: t, severity, probability, windowS: this.windowS, confirmed, stage, tPeak: tPeak ?? null, waiting: false };
    this._to(t, "CHECKING");
    this.emit(t, "helmet_audio", { prompt: "check", window_s: this.windowS });
  }

  /**
   * A staged decision from CrashWatch: {stage: "early"|"final", probability, severity, isCrash, withdrawn, tPeak}.
   * Early (about 2 s after the impact, fast model very sure): the check starts at once.
   * Final (about 4.6 s, full model): confirms the check, or withdraws it quietly if it was not a crash.
   * An SOS only goes out after a final decision confirmed the crash (or the rider asked for help).
   * Returns "check" | "confirmed" | "withdrawn" | "no_crash" | "ignored".
   */
  onDecision(t, d) {
    const p = Math.round((d.probability ?? 0) * 1000) / 1000;
    const tPeak = Number.isFinite(d.tPeak) ? d.tPeak : null;
    const same = (a, b) => a != null && b != null && Math.abs(a - b) < 1.5;
    if (d.stage === "early") {
      if (this.state !== "RIDING" || !d.isCrash) return "ignored";
      this.emit(t, "motion_event", { stage: "early", crash_prob: p, severity: d.severity });
      this._startCheck(t, { severity: d.severity, probability: d.probability, confirmed: false, stage: "early", tPeak });
      return "check";
    }
    const c = this.check;
    if (this.state === "CHECKING" && c && !c.confirmed && (tPeak == null || c.tPeak == null || same(tPeak, c.tPeak))) {
      if (d.isCrash) {
        c.confirmed = true;
        c.severity = d.severity || c.severity;
        c.probability = d.probability;
        this.emit(t, "crash_confirmed", { crash_prob: p, severity: c.severity });
        if (c.waiting) this._startSos(t, true, "no_answer");
        return "confirmed";
      }
      this._to(t, "RIDING");
      this.emit(t, "check_withdrawn", { crash_prob: p });
      this.check = null;
      return "withdrawn";
    }
    if (this.state !== "RIDING") return "ignored";
    if (this._answered && same(tPeak, this._answered.tPeak)) {
      // the rider already answered the early check for this same impact
      this.emit(t, "motion_event", { stage: "final", crash_prob: p, severity: d.severity, after_answer: true });
      return "ignored";
    }
    return this.onMotion(t, d.probability ?? 0, d.severity, { stage: "final", tPeak }) ? "check" : "no_crash";
  }

  /** Seconds left in the rider check, or null when not checking. */
  remaining(t) {
    if (this.state !== "CHECKING" || !this.check) return null;
    return Math.max(0, this.check.windowS - (t - this.check.startedAt));
  }

  /** "I am okay" by voice, headset button or screen. */
  onRiderResponse(t, how = "screen") {
    if (this.state === "CHECKING" && (t - this.check.startedAt <= this.check.windowS || this.check.waiting)) {
      this._answered = { tPeak: this.check.tPeak };
      this._to(t, "RIDING");
      this.emit(t, "cancelled_by_rider", { how });
      this.emit(t, "helmet_audio", { prompt: "cancelled" });
      this.check = null;
      return true;
    }
    return false;
  }

  /** "Send help now": the rider asks for help before the window runs out. */
  requestHelp(t) {
    if (this.state !== "CHECKING") return false;
    this._startSos(t, false, "rider_requested");
    return true;
  }

  /** Call often. Ends the check window when it runs out. Returns true when an SOS starts. */
  tick(t) {
    if (this.state === "CHECKING" && t - this.check.startedAt > this.check.windowS) {
      if (!this.check.confirmed) {
        // started by the early model: the SOS waits for the full model's confirmation
        if (!this.check.waiting) { this.check.waiting = true; this.emit(t, "awaiting_final", {}); }
        return false;
      }
      this._startSos(t, true, "no_answer");
      return true;
    }
    return false;
  }

  _startSos(t, unanswered, reason) {
    const c = this.check || {};
    this.sos = { t, unanswered, reason, severity: c.severity || "high", probability: c.probability ?? 1, checkStartedAt: c.startedAt ?? t };
    this._to(t, "SOS");
    this.emit(t, "sos_triggered", { reason, unanswered });
  }

  /** The bundle exists (location, time, severity, clip id, suggested hospital). */
  sosBuilt(t, summary, { hasSignal }) {
    if (this.state !== "SOS") return;
    this.emit(t, "sos_built", summary);
    this.emit(t, "helmet_audio", { prompt: "sos_sent" });
    if (hasSignal) this.emit(t, "sos_sending", { route: "mobile network" });
    else this.queued(t, "no signal");
  }

  queued(t, reason) {
    if (this.state !== "SOS") return;
    this._to(t, "QUEUED");
    this.emit(t, "sos_queued_relay", { reason });
  }

  /** No automatic route (static hosting): the rider's phone offers Call 108 / SMS instead. */
  manual(t, reason) {
    if (this.state !== "SOS" && this.state !== "QUEUED") return;
    if (this.state === "QUEUED") this._to(t, "SOS");
    this.emit(t, "sos_manual", { reason });
  }

  sent(t, route, extra = {}) {
    if (this.state !== "SOS" && this.state !== "QUEUED") return;
    this._to(t, "SENT");
    this.emit(t, "sos_sent", { route, ...extra });
  }

  /** "I'm okay, cancel SOS" / closing the emergency: back to riding. */
  cancelSos(t, how = "screen") {
    if (this.state === "RIDING" || this.state === "CHECKING") return false;
    const was = this.state;
    this._to(t, "RIDING");
    this.emit(t, "sos_closed_by_rider", { was, how });
    this.check = null;
    this.sos = null;
    return true;
  }
}
