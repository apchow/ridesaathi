"""Time-to-collision alerts from dashcam detections.

Works with any detector that gives per-frame boxes with a track id. TTC comes
from how fast a vehicle's box grows: for an object closing at a steady speed,
TTC ~= h / (dh/dt). We fit ln(h) over the last ~0.5 s so one noisy box does
not trigger an alert.

Alerts are kept rare on purpose (Indian mixed traffic is dense, and riders tune
out a device that beeps all the time):
  * only objects in the rider's path (central corridor of the frame),
  * only when TTC is under the threshold AND the box is growing steadily,
  * one alert per object per cooldown, and a global minimum gap between alerts,
  * nothing at all when detector confidence is low (night, rain, glare), the
    app says "camera alerts paused" once instead of guessing.
"""
from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass, field

import numpy as np


@dataclass
class Detection:
    t: float  # seconds
    track_id: int
    x1: float
    y1: float
    x2: float
    y2: float
    score: float
    cls: str = "vehicle"


@dataclass
class AlertConfig:
    frame_w: int = 1280
    frame_h: int = 720
    ttc_alert_s: float = 2.0
    path_half_width_m: float = 1.5  # rider's path: 1.5 m either side of the camera axis
    assumed_vehicle_h_m: float = 1.5  # used to turn pixels into metres (a rough guess for cars)
    min_history_s: float = 0.4
    fit_window_s: float = 0.6
    min_score: float = 0.5
    per_object_cooldown_s: float = 5.0
    global_gap_s: float = 3.0
    low_conf_pause_frac: float = 0.6  # if >60% of recent boxes are low-confidence, pause


@dataclass
class Alert:
    t: float
    track_id: int
    ttc_s: float
    kind: str = "vehicle_closing_ahead"


@dataclass
class TTCAlerter:
    cfg: AlertConfig = field(default_factory=AlertConfig)

    def __post_init__(self):
        self.hist = defaultdict(lambda: deque(maxlen=120))
        self.last_alert_obj: dict[int, float] = {}
        self.last_alert_t = -1e9
        self.recent_scores = deque(maxlen=60)
        self.paused = False
        self.events: list[dict] = []

    def _in_corridor(self, d: Detection) -> bool:
        # Lateral offset in metres from box centre, scaled by box height (a car of known
        # height gives the range). A far car in the next lane looks central in pixels,
        # so a pixel-only corridor raises false alarms; metres do not.
        h = max(d.y2 - d.y1, 1.0)
        cx = (d.x1 + d.x2) / 2
        lateral_m = (cx - self.cfg.frame_w / 2) * self.cfg.assumed_vehicle_h_m / h
        return abs(lateral_m) <= self.cfg.path_half_width_m

    def ttc(self, track_id: int) -> float | None:
        h = self.hist[track_id]
        if len(h) < 3 or h[-1][0] - h[0][0] < self.cfg.min_history_s:
            return None
        t_end = h[-1][0]
        pts = [(t, hh) for t, hh in h if t >= t_end - self.cfg.fit_window_s]
        if len(pts) < 3:
            return None
        ts = np.array([p[0] for p in pts])
        lh = np.log(np.array([p[1] for p in pts]))
        slope = np.polyfit(ts - ts[0], lh, 1)[0]  # d ln h / dt
        if slope <= 1e-3:
            return None  # not closing in
        return float(1.0 / slope)

    def update(self, dets: list[Detection]) -> list[Alert]:
        out: list[Alert] = []
        for d in dets:
            self.recent_scores.append(d.score)
        if len(self.recent_scores) >= 20:
            low = np.mean(np.array(self.recent_scores) < self.cfg.min_score)
            was = self.paused
            self.paused = low > self.cfg.low_conf_pause_frac
            if self.paused != was and dets:
                self.events.append({"t": dets[0].t, "event": "camera_alerts_paused" if self.paused else "camera_alerts_resumed"})
        for d in dets:
            if d.score < self.cfg.min_score:
                continue
            self.hist[d.track_id].append((d.t, max(d.y2 - d.y1, 1.0)))
            if self.paused or not self._in_corridor(d):
                continue
            ttc = self.ttc(d.track_id)
            if ttc is None or ttc > self.cfg.ttc_alert_s:
                continue
            if d.t - self.last_alert_obj.get(d.track_id, -1e9) < self.cfg.per_object_cooldown_s:
                continue
            if d.t - self.last_alert_t < self.cfg.global_gap_s:
                continue
            a = Alert(t=d.t, track_id=d.track_id, ttc_s=round(ttc, 2))
            self.last_alert_obj[d.track_id] = d.t
            self.last_alert_t = d.t
            out.append(a)
        return out


# ---- synthetic scenarios used by tests and the demo -------------------------------------------

def synthetic_track(kind: str, fps: int = 15, seconds: float = 6.0, track_id: int = 1, seed: int = 0,
                    cfg: AlertConfig | None = None) -> list[list[Detection]]:
    """Pinhole-camera boxes for a car ahead. kind: closing | steady | passing | night."""
    cfg = cfg or AlertConfig()
    rng = np.random.default_rng(seed)
    f = 900.0  # focal length in px
    car_h = 1.5  # m
    frames = []
    for i in range(int(fps * seconds)):
        t = i / fps
        if kind in ("closing", "night"):
            dist = max(30.0 - 8.0 * t, 2.0)  # closing at 8 m/s (about 29 km/h)
            lateral = 0.0
        elif kind == "steady":
            dist, lateral = 20.0, 0.0
        elif kind == "passing":
            dist, lateral = max(25.0 - 8.0 * t, 2.0), 3.5  # in the next lane
        else:
            raise ValueError(kind)
        h = f * car_h / dist * (1 + rng.normal(0, 0.03))
        w = h * 1.2
        cx = cfg.frame_w / 2 + f * lateral / dist
        y2 = cfg.frame_h / 2 + f * 1.2 / dist
        score = rng.uniform(0.2, 0.45) if kind == "night" else rng.uniform(0.7, 0.95)
        frames.append([Detection(t, track_id, cx - w / 2, y2 - h, cx + w / 2, y2, float(score))])
    return frames


def run_frames(frames, cfg: AlertConfig | None = None):
    al = TTCAlerter(cfg or AlertConfig())
    alerts = []
    for dets in frames:
        alerts += al.update(dets)
    return alerts, al.events


def load_detections_csv(path) -> list[list[Detection]]:
    """Read detector output (one row per box) so a real dashcam clip can be scored.

    Columns: t,track_id,x1,y1,x2,y2,score[,cls]. Any detector + tracker that writes
    this works (for example a YOLO model with ByteTrack; check that model's licence,
    several popular ones are AGPL-3.0). Rows are grouped into frames by t.
    """
    import csv

    frames: dict[float, list[Detection]] = {}
    with open(path, newline="") as f:
        for r in csv.DictReader(f):
            d = Detection(float(r["t"]), int(r["track_id"]), float(r["x1"]), float(r["y1"]),
                          float(r["x2"]), float(r["y2"]), float(r["score"]), r.get("cls") or "vehicle")
            frames.setdefault(d.t, []).append(d)
    return [frames[t] for t in sorted(frames)]
