"""Train and evaluate the crash classifier; a plain rule baseline is kept beside it.

Run:  python -m ridesaathi.crash.model
Writes outputs/crash_report.json and outputs/crash_model.joblib (about 15 s on a laptop CPU).

Version 2. The nine features in features.py are unchanged; what changed (details in docs/crash_model.md):
- Training covers road roughness 0.05-0.45 (v1: 0.05-0.25) and has 1.5x more of the three hard
  non-crash events: a pothole then a stop, a parked bike tipping over, a phone dropped at a stop.
- 100 trees, depth up to 12, at least 3 training traces per leaf (v1: 200 trees of depth 8).
- The alarm threshold is picked on a separate validation set (v1: fixed at 0.5).
- Two stress sets unlike anything in training: very rough roads (0.45-0.60) and a loose phone mount.
Version 3 (this file). Same features, forest and threshold rule as v2, plus 376 REAL no-crash windows in
training: every hit above 2.5 g in the Indonesian motorcycle recordings (data/real/no_crash_windows_indonesia.csv,
written by real_check.py --write-negatives). Crashes are still only simulated, so the threshold is still picked
on simulated validation crashes. real_check.py tests v3 on the Indonesian rides leave-one-session-out (a model
that never saw that session) and on Poland and the car drives, which v3 never saw at all.
Simulated test-set numbers below are SIMULATED. None of them is field accuracy.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import confusion_matrix

from .features import FEATURE_NAMES, extract, triggered
from .simulate import CLASSES, CRASH_CLASSES, LOOSE_MOUNT_EFFECTS, make_dataset, simulate

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "outputs"
VERSION = 3
REAL_NEGATIVES = ROOT / "data" / "real" / "no_crash_windows_indonesia.csv"

# Training recipe (v2)
TRAIN_ROUGHNESS = (0.05, 0.45)
HARD_NEGATIVES = ("pothole_then_stop", "tipover_parked", "phone_drop_at_stop")
HARD_NEGATIVE_FACTOR = 1.5
N_PER_CLASS = 1000
FOREST = dict(n_estimators=100, max_depth=12, min_samples_leaf=3, class_weight="balanced")
MAX_NODES = 25_000  # the forest is exported to JSON for the phone's browser

# Threshold: the highest one at which the validation set gives one-sided 95% confidence that crash
# recall is at least 99% (Wilson lower bound). Picked by pick_threshold() on VALIDATION; main() re-checks it.
RECALL_TARGET = 0.99
CONFIDENCE_Z = 1.645
VALIDATION = dict(n_per_class=500, seed=5, roughness_range=TRAIN_ROUGHNESS)
THRESHOLD = 0.30  # probability of crash needed to start the "Are you okay?" check

# Previous model (v1), kept only for the before/after comparison
V1_THRESHOLD = 0.5

# Test sets. Seeds differ from training (1) and validation (5). The two stress sets were defined after the
# recipe and threshold were fixed, and were not used for any choice.
TEST_SETS = [
    ("held_out", "held-out, same roads as training (roughness 0.05-0.45)",
     dict(n_per_class=200, seed=23, roughness_range=(0.05, 0.45))),
    ("stress_very_rough", "stress: very rough roads (0.45-0.60), rougher than any training trace",
     dict(n_per_class=200, seed=29, roughness_range=(0.45, 0.60))),
    ("stress_loose_mount", "stress: loose phone mount (wobble, rattle, slip), never in training",
     dict(n_per_class=200, seed=31, roughness_range=(0.05, 0.45), mount="loose")),
    ("smooth", "smoother roads (0.05-0.25): the v1 held-out set",
     dict(n_per_class=200, seed=7)),
    ("rough", "rough roads (0.30-0.45): the v1 stress set, now inside the training range",
     dict(n_per_class=200, seed=11, roughness_range=(0.3, 0.45))),
]
# Which part of a loose mount causes its false alarms: the same traces with one effect left out (diagnosis only).
LOOSE_ABLATION = dict(n_per_class=100, seed=53, roughness_range=TRAIN_ROUGHNESS, mount="loose")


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


def make_training_set(n_per_class: int = N_PER_CLASS, seed: int = 1, roughness_range=TRAIN_ROUGHNESS,
                      hard_negative_factor: float = HARD_NEGATIVE_FACTOR) -> list[dict]:
    """n_per_class traces of each class, hard_negative_factor x as many of each hard non-crash event."""
    rng = np.random.default_rng(seed)
    traces = []
    for label in CLASSES:
        k = int(round(n_per_class * (hard_negative_factor if label in HARD_NEGATIVES else 1)))
        traces += [simulate(label, rng, rng.uniform(*roughness_range)) for _ in range(k)]
    return traces


def fit_forest(X: np.ndarray, y: np.ndarray, seed: int = 1) -> RandomForestClassifier:
    clf = RandomForestClassifier(random_state=seed, n_jobs=-1, **FOREST).fit(X, y)
    return clf.set_params(n_jobs=None)  # single-trace predictions on the phone path stay single-threaded


def load_real_negatives(exclude_sessions=(), path: Path = REAL_NEGATIVES, prefix: str = "") -> tuple[np.ndarray, list[str]]:
    """Feature rows of the real no-crash windows and the session of each row (sessions in exclude_sessions left out).
    prefix="fast_" gives the same windows as the fast lane sees them (2.0 s after the peak)."""
    if not Path(path).exists():
        return np.zeros((0, len(FEATURE_NAMES))), []
    lines = [ln for ln in Path(path).read_text().splitlines() if ln and not ln.startswith("#")]
    head = lines[0].split(",")
    if any(prefix + k not in head for k in FEATURE_NAMES):  # an older file without these columns
        return np.zeros((0, len(FEATURE_NAMES))), []
    cols = [head.index(prefix + k) for k in FEATURE_NAMES]
    rows, sess = [], []
    for ln in lines[1:]:
        v = ln.split(",")
        if v[0] in exclude_sessions:
            continue
        rows.append([float(v[c]) for c in cols])
        sess.append(v[0])
    return np.array(rows, dtype=float).reshape(-1, len(FEATURE_NAMES)), sess


def train(seed: int = 1, n_per_class: int = N_PER_CLASS, roughness_range=TRAIN_ROUGHNESS,
          hard_negative_factor: float = HARD_NEGATIVE_FACTOR, real_negatives: bool = True,
          exclude_sessions=()) -> RandomForestClassifier:
    """The shipped recipe (v3): simulated traces plus the real no-crash windows (label 0).
    real_negatives=False gives the v2 recipe; exclude_sessions leaves real sessions out (for held-out tests)."""
    X, y, _ = to_xy(make_training_set(n_per_class, seed, roughness_range, hard_negative_factor))
    if real_negatives:
        Xr, _ = load_real_negatives(exclude_sessions)
        X, y = np.vstack([X, Xr]), np.concatenate([y, np.zeros(len(Xr), dtype=y.dtype)])
    return fit_forest(X, y, seed)


def train_v2(seed: int = 1) -> RandomForestClassifier:
    """The previous model (v2): the same recipe on simulated traces only."""
    return train(seed=seed, real_negatives=False)


def train_v1(seed: int = 1, n_per_class: int = 400) -> RandomForestClassifier:
    """The previous model, unchanged: smoother roads only, 200 trees of depth 8, threshold 0.5."""
    X, y, _ = to_xy(make_dataset(n_per_class, seed))
    return RandomForestClassifier(n_estimators=200, max_depth=8, random_state=seed, class_weight="balanced").fit(X, y)


def node_count(clf) -> int:
    return int(sum(e.tree_.node_count for e in clf.estimators_))


def wilson_interval(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """Wilson score interval for k successes out of n."""
    if n == 0:
        return 0.0, 1.0
    p = k / n
    centre = p + z * z / (2 * n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (centre - half) / (1 + z * z / n), (centre + half) / (1 + z * z / n)


def pick_threshold(p_crash, n_missed_by_trigger: int = 0, recall_target: float = RECALL_TARGET,
                   z: float = CONFIDENCE_Z) -> float:
    """Highest threshold, rounded down to 0.01, at which the validation crashes still give one-sided
    confidence z that recall >= recall_target.

    p_crash: model probability for each validation crash that passed the 2.5 g trigger.
    n_missed_by_trigger: validation crashes that never passed the trigger (always missed).
    """
    p = np.sort(np.asarray(p_crash, dtype=float))
    n = len(p) + n_missed_by_trigger
    misses = n_missed_by_trigger
    while misses + 1 <= n and wilson_interval(n - (misses + 1), n, z)[0] >= recall_target:
        misses += 1
    below = min(max(misses - n_missed_by_trigger, 0), len(p) - 1)  # crashes allowed under the threshold
    return math.floor(p[below] * 100 + 1e-9) / 100


def predict_proba(clf, trace: dict) -> float:
    if not triggered(trace):
        return 0.0
    return float(clf.predict_proba(extract(trace)[None, :])[0, 1])


def _rates(pred, y):
    tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
    return tn, fp, fn, tp


def evaluate(clf, traces, name: str, threshold: float | None = None, xy=None) -> dict:
    threshold = THRESHOLD if threshold is None else threshold
    X, y, labels = xy if xy is not None else to_xy(traces)
    trig = np.array([triggered(t) for t in traces])
    p = clf.predict_proba(X)[:, 1]
    pred = ((p >= threshold) & trig).astype(int)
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
    tn, fp, fn, tp = _rates(pred, y)
    rtn, rfp, rfn, rtp = _rates(rule, y)
    ci = lambda k, n: [round(v, 4) for v in wilson_interval(int(k), int(n))]
    return {
        "set": name,
        "n": int(len(y)),
        "threshold": threshold,
        "model": {"recall": round(tp / (tp + fn), 4), "false_alarm_rate": round(fp / (fp + tn), 4),
                  "tp": int(tp), "fp": int(fp), "fn": int(fn), "tn": int(tn),
                  "recall_ci95": ci(tp, tp + fn), "false_alarm_ci95": ci(fp, fp + tn)},
        "rule_baseline": {"recall": round(rtp / (rtp + rfn), 4), "false_alarm_rate": round(rfp / (rfp + rtn), 4)},
        "per_class": per_class,
    }


def validation_check(clf, traces=None) -> dict:
    """Re-pick the threshold on the validation set; also the recall / false-alarm trade-off there."""
    traces = traces if traces is not None else make_dataset(**VALIDATION)
    X, y, _ = to_xy(traces)
    trig = np.array([triggered(t) for t in traces])
    p = clf.predict_proba(X)[:, 1]
    crash = y == 1
    picked = pick_threshold(p[crash & trig], int((crash & ~trig).sum()))
    sweep = []
    for t in [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, picked, 0.45, 0.5, 0.6, 0.7]:
        pred = (p >= t) & trig
        sweep.append({"threshold": round(float(t), 2), "recall": round(float(pred[crash].mean()), 4),
                      "false_alarm_rate": round(float(pred[~crash].mean()), 4)})
    sweep = sorted({s["threshold"]: s for s in sweep}.values(), key=lambda s: s["threshold"])
    at = (p >= THRESHOLD) & trig
    return {"set": f"validation: {VALIDATION['n_per_class']} per class, seed {VALIDATION['seed']}, "
                   f"roughness {VALIDATION['roughness_range'][0]}-{VALIDATION['roughness_range'][1]}",
            "n_crashes": int(crash.sum()), "n_non_crashes": int((~crash).sum()),
            "picked_threshold": picked, "threshold_in_code": THRESHOLD,
            "recall_at_threshold": round(float(at[crash].mean()), 4),
            "false_alarm_rate_at_threshold": round(float(at[~crash].mean()), 4),
            "sweep": sweep}


def loose_mount_ablation(clf) -> dict:
    rows = []
    for left_out in (None, *LOOSE_MOUNT_EFFECTS):
        effects = tuple(e for e in LOOSE_MOUNT_EFFECTS if e != left_out)
        r = evaluate(clf, make_dataset(**LOOSE_ABLATION, loose_effects=effects), f"loose mount without {left_out}")
        rows.append({"left_out": left_out, **_summary(r)})
    return {"set": f"loose mount, {LOOSE_ABLATION['n_per_class']} per class, seed {LOOSE_ABLATION['seed']}, roughness "
                   f"{TRAIN_ROUGHNESS[0]}-{TRAIN_ROUGHNESS[1]}; same traces and random numbers, one effect left out",
            "rows": rows}


def _summary(r: dict) -> dict:
    """Overall and per-class rates of one evaluate() result, for the before/after table."""
    pc = {c: v.get("model_false_alarm_rate", v.get("model_detected_as_crash")) for c, v in r["per_class"].items()}
    return {"recall": r["model"]["recall"], "false_alarm_rate": r["model"]["false_alarm_rate"], "per_class": pc}


def main(out: Path = OUT) -> dict:
    out = Path(out)
    out.mkdir(exist_ok=True)
    clf, v2, v1 = train(), train_v2(), train_v1()
    n_real = len(load_real_negatives()[0])
    check = validation_check(clf)
    results, before_after = [], []
    for key, desc, kw in TEST_SETS:
        traces = make_dataset(**kw)
        xy = to_xy(traces)
        r3 = evaluate(clf, traces, desc, THRESHOLD, xy)
        r2 = evaluate(v2, traces, desc, THRESHOLD, xy)
        r1 = evaluate(v1, traces, desc, V1_THRESHOLD, xy)
        results.append(r3)
        before_after.append({"key": key, "set": desc, "n": r3["n"], "v1": _summary(r1), "v2": _summary(r2),
                             "v3": _summary(r3), "rule_baseline": r3["rule_baseline"]})
    report = {
        "warning": "Test sets are SIMULATED traces only. These are not field accuracy figures. Training also has "
                   f"{n_real} real no-crash windows; real_check.py measures the model on real rides.",
        "version": VERSION,
        "threshold": THRESHOLD,
        "features": FEATURE_NAMES,
        "importances": dict(zip(FEATURE_NAMES, [round(float(v), 4) for v in clf.feature_importances_])),
        "results": results,
        "model": {"type": "RandomForestClassifier", **FOREST, "node_count": node_count(clf),
                  "max_depth_reached": int(max(e.tree_.max_depth for e in clf.estimators_)),
                  "node_budget": MAX_NODES},
        "training": {"seed": 1, "n_per_class": N_PER_CLASS,
                     "real_no_crash_windows": n_real, "real_no_crash_source": str(REAL_NEGATIVES.relative_to(ROOT)), "roughness_range": list(TRAIN_ROUGHNESS),
                     "hard_negatives": list(HARD_NEGATIVES), "hard_negative_factor": HARD_NEGATIVE_FACTOR,
                     "n_traces": int(sum(round(N_PER_CLASS * (HARD_NEGATIVE_FACTOR if c in HARD_NEGATIVES else 1))
                                         for c in CLASSES))},
        "threshold_choice": {"rule": "highest threshold (rounded down to 0.01) at which the validation crashes "
                                     "give one-sided 95% confidence (Wilson lower bound) that crash recall >= 99%",
                             "recall_target": RECALL_TARGET, "confidence_z": CONFIDENCE_Z, "validation": check},
        "before_after": before_after,
        "loose_mount_ablation": loose_mount_ablation(clf),
        "v2": {"description": "previous model: the same recipe on simulated traces only", "threshold": THRESHOLD,
               "node_count": node_count(v2)},
        "v1": {"description": "first model: roughness 0.05-0.25, 400 per class, 200 trees of depth 8",
               "threshold": V1_THRESHOLD, "node_count": node_count(v1)},
        "test_sets": [{"key": k, "set": d, **{a: (list(b) if isinstance(b, tuple) else b) for a, b in kw.items()}}
                      for k, d, kw in TEST_SETS],
    }
    joblib.dump(clf, out / "crash_model.joblib")
    (out / "crash_report.json").write_text(json.dumps(report, indent=2))
    _print(report)
    return report


def _print(report: dict) -> None:
    m, ch = report["model"], report["threshold_choice"]["validation"]
    print(f"RideSaathi crash model v{report['version']} (test sets SIMULATED; not field accuracy; "
          f"{report['training']['real_no_crash_windows']} real no-crash windows in training)")
    print(f"  forest: {m['n_estimators']} trees, depth <= {m['max_depth_reached']}, {m['node_count']:,} nodes "
          f"(budget {m['node_budget']:,}; v1 had {report['v1']['node_count']:,})")
    print(f"  threshold {report['threshold']}: validation re-pick {ch['picked_threshold']}, "
          f"validation recall {ch['recall_at_threshold']:.2%}, false alarms {ch['false_alarm_rate_at_threshold']:.2%}")
    if ch["picked_threshold"] != report["threshold"]:
        print("  NOTE: the validation re-pick differs from THRESHOLD in model.py; check the library versions")
    print(f"  {'test set':<72} {'v3 caught':>9} {'v3 false':>9} {'v2 caught':>9} {'v2 false':>9} {'rule':>6}")
    for b in report["before_after"]:
        print(f"  {b['set']:<72} {b['v3']['recall']:>9.1%} {b['v3']['false_alarm_rate']:>9.1%} "
              f"{b['v2']['recall']:>9.1%} {b['v2']['false_alarm_rate']:>9.1%} {b['rule_baseline']['recall']:>6.1%}")
    ab = report["loose_mount_ablation"]["rows"]
    print("  loose mount, false alarms with one effect left out: " + ", ".join(
        f"{'none left out' if a['left_out'] is None else 'no ' + a['left_out']} {a['false_alarm_rate']:.1%}" for a in ab))
    print("  false alarms on the hard non-crash events, v3 (v2):")
    for c in HARD_NEGATIVES:
        cells = [f"{b['key']} {b['v3']['per_class'][c]:.1%} ({b['v2']['per_class'][c]:.1%})" for b in report["before_after"]]
        print(f"    {c:<19} " + ", ".join(cells))


if __name__ == "__main__":
    main()
