"""Load a real motion recording into the same trace format the simulator makes,
so the classifier can be checked on real data.

Expected CSV columns (rename yours to match):
  t        seconds
  ax,ay,az acceleration in g  (multiply m/s^2 by 1/9.81 first)
  gx,gy,gz rotation in deg/s
  speed    km/h (optional; 0 if missing)
Lines starting with '#' are comments and skipped.
The trace is resampled to 100 Hz.

Intended first real source: the JIIT New Delhi two-wheeler accelerometer traces
(CC BY 4.0, IEEE DataPort, needs a free login, so not downloaded here). Their
column names differ; map them with `columns=`. Not yet run on that data.
"""
from __future__ import annotations

import csv
from pathlib import Path

import numpy as np

FS = 100


def load(path: str | Path, columns: dict[str, str] | None = None) -> dict:
    cmap = {k: k for k in ("t", "ax", "ay", "az", "gx", "gy", "gz", "speed")}
    cmap.update(columns or {})
    with open(path, newline="") as f:
        rows = list(csv.DictReader(line for line in f if not line.startswith("#")))
    if not rows:
        raise ValueError(f"{path} has no rows")
    get = lambda k: np.array([float(r.get(cmap[k], 0) or 0) for r in rows])
    t = get("t")
    tt = np.arange(t[0], t[-1], 1 / FS)
    interp = lambda v: np.interp(tt, t, v)
    acc = np.stack([interp(get(k)) for k in ("ax", "ay", "az")], 1)
    gyro = np.stack([interp(get(k)) for k in ("gx", "gy", "gz")], 1)
    speed = interp(get("speed")) if cmap["speed"] in rows[0] else np.zeros(len(tt))
    return {"label": "unknown", "fs": FS, "acc": acc, "gyro": gyro, "speed": speed}
