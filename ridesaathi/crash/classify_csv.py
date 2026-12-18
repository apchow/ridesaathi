"""Run the crash model over a whole motion recording (CSV), as the phone would.

The phone watches a rolling buffer. Whenever acceleration passes the trigger
(2.5 g), it takes an 8 s window around the peak (3 s before, 5 s after, the same
shape as the training traces) and asks the model for a crash probability. Peaks
closer than 5 s to an earlier one are treated as the same event.

Run:
  python -m ridesaathi.crash.classify_csv recording.csv
  python -m ridesaathi.crash.classify_csv recording.csv --columns ax=accX,ay=accY,az=accZ
  python -m ridesaathi.crash.classify_csv --make-sample data/sample/ride_SAMPLE.csv

The sample recording is stitched from simulated traces (a pothole, a speed
breaker, then a fall), not a real ride. See load_csv.py for the column format.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import joblib
import numpy as np

from .features import TRIGGER_G
from .load_csv import FS, load
from .model import OUT, THRESHOLD, predict_proba, train

PRE_S, POST_S, MERGE_S = 3.0, 5.0, 5.0


def events(trace: dict, clf) -> list[dict]:
    amag = np.linalg.norm(trace["acc"], axis=1)
    above = np.flatnonzero(amag > TRIGGER_G)
    out, last_peak = [], -np.inf
    i = 0
    while i < len(above):
        start = above[i]
        if (start - last_peak) / FS < MERGE_S:
            i += 1
            continue
        # the peak within 1 s of the first crossing
        seg = slice(start, min(len(amag), start + FS))
        p = start + int(np.argmax(amag[seg]))
        lo, hi = max(0, p - int(PRE_S * FS)), min(len(amag), p + int(POST_S * FS))
        win = {k: trace[k][lo:hi] for k in ("acc", "gyro", "speed")}
        win.update(fs=FS, label="unknown")
        prob = predict_proba(clf, win)
        out.append({"t_s": round(p / FS + trace.get("t0", 0.0), 2), "peak_g": round(float(amag[p]), 2),
                    "crash_prob": round(prob, 3), "starts_check": prob >= THRESHOLD})
        last_peak = p
        i += 1
    return out


def load_model():
    f = OUT / "crash_model.joblib"
    if f.exists():
        return joblib.load(f)
    return train()


def make_sample(path: Path, seed: int = 3) -> Path:
    from .simulate import simulate
    rng = np.random.default_rng(seed)
    parts = [simulate(c, rng, roughness=0.1) for c in ("pothole", "speed_breaker", "crash_fall")]
    acc = np.concatenate([p["acc"] for p in parts])
    gyro = np.concatenate([p["gyro"] for p in parts])
    speed = np.concatenate([p["speed"] for p in parts])
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        f.write("# SIMULATED ride: pothole, speed breaker, fall (8 s each). Not real data.\n")
        f.write("t,ax,ay,az,gx,gy,gz,speed\n")
        for i in range(len(acc)):
            vals = [i / FS, *acc[i], *gyro[i], speed[i]]
            f.write(",".join(f"{v:.4f}" for v in vals) + "\n")
    return path


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("csv", nargs="?")
    ap.add_argument("--columns", default="", help="our=theirs pairs, comma separated")
    ap.add_argument("--make-sample", metavar="PATH")
    a = ap.parse_args(argv)
    if a.make_sample:
        print("wrote", make_sample(Path(a.make_sample)))
        return []
    if not a.csv:
        ap.error("give a CSV path or --make-sample")
    cols = dict(kv.split("=", 1) for kv in a.columns.split(",") if kv)
    res = events(load(a.csv, cols), load_model())
    print(json.dumps(res, indent=2))
    return res


if __name__ == "__main__":
    main()
