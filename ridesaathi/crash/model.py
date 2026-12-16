"""Train and evaluate the crash classifier; a plain rule baseline is kept beside it.

Run:  python -m ridesaathi.crash.model
Writes outputs/crash_report.json and outputs/crash_model.joblib.
"""
from __future__ import annotations

import json
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import confusion_matrix

from .features import FEATURE_NAMES, extract, triggered
from .simulate import CLASSES, CRASH_CLASSES, make_dataset

OUT = Path(__file__).resolve().parents[2] / "outputs"
THRESHOLD = 0.5  # probability of crash needed to start the "Are you okay?" check


def to_xy(traces):
    X = np.stack([extract(t) for t in traces])
    y = np.array([t["label"] in CRASH_CLASSES for t in traces], dtype=int)
    labels = [t["label"] for t in traces]
    return X, y, labels


def rule_baseline(x: np.ndarray) -> int:
    """Transparent rule: hard hit + orientation stays changed + goes still + was moving."""
    f = dict(zip(FEATURE_NAMES, x))
    return int(
        f["peak_acc_g"] > 3.0
        and f["orientation_change_deg"] > 35
        and f["post_gyro_mean_dps"] < 5
        and f["speed_before_kmh"] > 5
    )


def train(seed: int = 1, n_per_class: int = 400) -> RandomForestClassifier:
    X, y, _ = to_xy(make_dataset(n_per_class, seed))
    clf = RandomForestClassifier(n_estimators=200, max_depth=8, random_state=seed, class_weight="balanced")
    clf.fit(X, y)
    return clf


def predict_proba(clf, trace: dict) -> float:
    if not triggered(trace):
        return 0.0
    return float(clf.predict_proba(extract(trace)[None, :])[0, 1])


def evaluate(clf, traces, name: str) -> dict:
    X, y, labels = to_xy(traces)
    trig = np.array([triggered(t) for t in traces])
    p = clf.predict_proba(X)[:, 1]
    pred = ((p >= THRESHOLD) & trig).astype(int)
    rule = np.array([rule_baseline(x) for x in X]) & trig
    per_class = {}
    for c in CLASSES:
        m = np.array([lab == c for lab in labels])
        key = "detected_as_crash" if c in CRASH_CLASSES else "false_alarm_rate"
        per_class[c] = {
            "n": int(m.sum()),
            f"model_{key}": round(float(pred[m].mean()), 4),
            f"rule_{key}": round(float(rule[m].mean()), 4),
        }
    tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
    rtn, rfp, rfn, rtp = confusion_matrix(y, rule, labels=[0, 1]).ravel()
    return {
        "set": name,
        "n": int(len(y)),
        "model": {"recall": round(tp / (tp + fn), 4), "false_alarm_rate": round(fp / (fp + tn), 4),
                  "tp": int(tp), "fp": int(fp), "fn": int(fn), "tn": int(tn)},
        "rule_baseline": {"recall": round(rtp / (rtp + rfn), 4), "false_alarm_rate": round(rfp / (rfp + rtn), 4)},
        "per_class": per_class,
    }


def main():
    OUT.mkdir(exist_ok=True)
    clf = train()
    held_out = make_dataset(200, seed=7)
    rough = make_dataset(200, seed=11, roughness_range=(0.3, 0.45))  # rougher than anything trained on
    report = {
        "warning": "SIMULATED traces only. These are not field accuracy figures.",
        "threshold": THRESHOLD,
        "features": FEATURE_NAMES,
        "importances": dict(zip(FEATURE_NAMES, [round(float(v), 4) for v in clf.feature_importances_])),
        "results": [evaluate(clf, held_out, "held-out, same road roughness"),
                    evaluate(clf, rough, "stress: rougher roads than training")],
    }
    joblib.dump(clf, OUT / "crash_model.joblib")
    (OUT / "crash_report.json").write_text(json.dumps(report, indent=2))
    for r in report["results"]:
        print(f"{r['set']}: model recall {r['model']['recall']:.3f}, false alarms {r['model']['false_alarm_rate']:.3f} | "
              f"rule recall {r['rule_baseline']['recall']:.3f}, false alarms {r['rule_baseline']['false_alarm_rate']:.3f}")
    return report


if __name__ == "__main__":
    main()
