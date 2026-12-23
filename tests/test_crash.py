import json
from pathlib import Path

import numpy as np
import pytest

from ridesaathi.crash.features import extract, FEATURE_NAMES
from ridesaathi.crash.model import (HARD_NEGATIVES, OUT, TEST_SETS, THRESHOLD, TRAIN_ROUGHNESS, evaluate,
                                    pick_threshold, train, train_v1, wilson_interval)
from ridesaathi.crash.simulate import CLASSES, CRASH_CLASSES, loose_mount, make_dataset, simulate


def test_features_finite_for_every_class():
    rng = np.random.default_rng(0)
    for c in CLASSES:
        f = extract(simulate(c, rng))
        assert f.shape == (len(FEATURE_NAMES),)
        assert np.all(np.isfinite(f)), c


def test_model_beats_rule_on_held_out_sim():
    clf = train(seed=1, n_per_class=120)
    r = evaluate(clf, make_dataset(60, seed=7), "held-out")
    assert r["model"]["recall"] >= 0.95
    assert r["model"]["false_alarm_rate"] <= 0.05
    assert r["model"]["recall"] > r["rule_baseline"]["recall"]


def test_csv_loader_matches_simulated_trace(tmp_path):
    from ridesaathi.crash.load_csv import load
    tr = simulate("crash_fall", np.random.default_rng(2))
    p = tmp_path / "rec.csv"
    with open(p, "w") as f:
        f.write("t,ax,ay,az,gx,gy,gz,speed\n")
        for i in range(len(tr["acc"])):
            f.write(",".join(map(str, [i / 100, *tr["acc"][i], *tr["gyro"][i], tr["speed"][i]])) + "\n")
    assert np.allclose(extract(load(p)), extract(tr), atol=0.5)


# Sums of |acc|, |gyro| and speed for make_dataset(1, seed=0), computed with the simulator as it was before
# the stress and timing options were added. The JavaScript engine is checked against these traces.
GOLDEN = {"normal": (1014.0201356723846, 25150.015228454024, 34600.79650878906),
          "pothole_then_stop": (1019.5346681605079, 11429.65915652935, 26695.852279663086),
          "crash_fall": (1243.1847413551404, 86401.8942868989, 16102.4169921875),
          "crash_upright": (1196.5620453097508, 39778.135726195294, 26249.534606933594)}


def test_simulator_defaults_unchanged_by_new_options():
    plain = make_dataset(1, seed=0)
    explicit = make_dataset(1, seed=0, mount="rigid", crash_still_after_s=2.0, other_still_after_s=0.5)
    for a, b in zip(plain, explicit):
        for k in ("acc", "gyro", "speed"):
            assert np.array_equal(a[k], b[k])
    for tr in plain:
        if tr["label"] in GOLDEN:
            got = (np.abs(tr["acc"]).astype(np.float64).sum(), np.abs(tr["gyro"]).astype(np.float64).sum(),
                   tr["speed"].astype(np.float64).sum())
            assert np.allclose(got, GOLDEN[tr["label"]], rtol=1e-6), tr["label"]


def test_loose_mount_changes_the_trace_but_not_its_input():
    rng = np.random.default_rng(4)
    tr = simulate("pothole_then_stop", rng, roughness=0.3)
    before = tr["acc"].copy()
    out = loose_mount(tr, rng)
    assert np.array_equal(tr["acc"], before)
    assert out["mount"] == "loose" and out["acc"].shape == before.shape
    assert not np.allclose(out["acc"], before)
    assert np.all(np.isfinite(extract(out)))


def test_stress_sets_are_outside_training_and_harder():
    kinds = {k: kw for k, _, kw in TEST_SETS}
    assert kinds["stress_very_rough"]["roughness_range"][0] >= TRAIN_ROUGHNESS[1]  # rougher than any training trace
    assert kinds["stress_loose_mount"]["mount"] == "loose"  # training never uses the loose mount
    clf = train(seed=1, n_per_class=120)
    held = evaluate(clf, make_dataset(30, seed=43, roughness_range=TRAIN_ROUGHNESS), "held-out")
    for key in ("stress_very_rough", "stress_loose_mount"):
        kw = dict(kinds[key], n_per_class=30, seed=44)
        r = evaluate(clf, make_dataset(**kw), key)
        assert r["model"]["recall"] >= 0.95, key  # crashes are still caught
        assert r["model"]["false_alarm_rate"] > held["model"]["false_alarm_rate"], key  # and it is harder


def test_wider_training_cuts_hard_negative_false_alarms_on_rough_roads():
    rough = make_dataset(40, seed=11, roughness_range=(0.3, 0.45))
    v1 = evaluate(train_v1(seed=1, n_per_class=120), rough, "v1", threshold=0.5)
    v2 = evaluate(train(seed=1, n_per_class=120), rough, "v2")  # the v2 recipe (simulated only; v4 is the same)
    # small models and 40 traces per class: the overall rate is the stable measure (ratio 0.24-0.40 over 3 seeds)
    assert v2["model"]["false_alarm_rate"] <= 0.5 * v1["model"]["false_alarm_rate"]
    hard = lambda r: np.mean([r["per_class"][c]["model_false_alarm_rate"] for c in HARD_NEGATIVES])
    assert hard(v2) <= hard(v1)
    assert v2["model"]["recall"] >= 0.97


def test_threshold_rule_is_highest_with_95pct_confidence_of_99pct_recall():
    low = [0.05, 0.12, 0.2, 0.27, 0.33, 0.38, 0.42, 0.47, 0.52, 0.58]
    p = np.array(low + list(np.linspace(0.6, 1.0, 1490)))  # 1,500 validation crashes
    t = pick_threshold(p)
    assert t == 0.52  # 8 of 1,500 below it is the most that still gives 95% confidence of >= 99% recall
    assert wilson_interval(1500 - int((p < t).sum()), 1500, 1.645)[0] >= 0.99
    assert wilson_interval(1500 - int((p < t + 0.01).sum()), 1500, 1.645)[0] < 0.99  # 0.01 higher is not safe
    assert pick_threshold(p, n_missed_by_trigger=2) == 0.42  # crashes the trigger missed use up the allowance
    assert pick_threshold(np.ones(50)) == 1.0  # every crash certain: catch them all


def test_shipped_threshold_matches_report_and_keeps_recall():
    report = OUT / "crash_report.json"
    model = OUT / "crash_model.joblib"
    if not (report.exists() and model.exists()):
        pytest.skip("run python -m ridesaathi.crash.model first")
    rep = json.loads(report.read_text())
    if rep.get("version") != 4:
        pytest.skip("crash_report.json is from an older model")
    assert rep["threshold"] == THRESHOLD == rep["threshold_choice"]["validation"]["picked_threshold"]
    import joblib
    clf = joblib.load(model)
    r = evaluate(clf, make_dataset(100, seed=47, roughness_range=TRAIN_ROUGHNESS), "fresh held-out")
    assert r["model"]["recall"] >= 0.99
    assert r["model"]["false_alarm_rate"] <= 0.01
    assert sum(e.tree_.node_count for e in clf.estimators_) <= 25_000  # small enough for the phone's browser


def test_latency_features_match_the_app_at_4p5s_and_never_look_ahead():
    from ridesaathi.crash.latency_study import extract_at
    rng = np.random.default_rng(5)
    for c in CLASSES:
        tr = simulate(c, rng, roughness=rng.uniform(0.05, 0.6))
        assert np.array_equal(extract_at(tr, 4.5), extract(tr)), c
        loose = loose_mount(tr, rng)
        assert np.array_equal(extract_at(loose, 4.5), extract(loose)), c
        # decision 2.0 s after the peak: nothing after that may change the features
        # (the peak itself is the largest |acc| in the window, as in features.py, so the future stays below it)
        p = int(np.argmax(np.linalg.norm(tr["acc"], axis=1)))
        future = dict(tr, acc=tr["acc"].copy(), gyro=tr["gyro"].copy(), speed=tr["speed"].copy())
        cut = p + 200
        future["acc"][cut:] = [0.0, 0.0, 1.0]
        future["gyro"][cut:] = 250.0
        future["speed"][cut:] = 99.0
        assert np.array_equal(extract_at(future, 2.0), extract_at(tr, 2.0)), c


def test_no_real_recording_is_in_training():
    """v4 trains on simulated traces only: the Indonesian rides (no licence file) are test data, never training."""
    from ridesaathi import export_app
    from ridesaathi.crash import model
    assert not (model.ROOT / "data" / "real" / "no_crash_windows_indonesia.csv").exists()
    assert not hasattr(model, "load_real_negatives")
    assert export_app._fast_recipe(2.0, None, 1)["real_no_crash_windows"] == 0
    rep_path = OUT / "crash_report.json"
    if rep_path.exists() and json.loads(rep_path.read_text()).get("version") == 4:
        assert json.loads(rep_path.read_text())["training"]["real_no_crash_windows"] == 0


def test_real_rides_report_is_from_the_shipped_model():
    rep_path = OUT / "real_data_check.json"
    if not rep_path.exists():
        pytest.skip("run python -m ridesaathi.crash.real_check first")
    rep = json.loads(rep_path.read_text())
    if "v4" not in rep.get("models_compared", {}):
        pytest.skip("real_data_check.json is from an older model")
    assert "held_out_indonesia" not in rep  # nothing real is in training, so nothing needs holding out
    assert all("scored_by" not in h for h in rep["false_alarms"])
    tw = [g for g in rep["summary"] if g["group"].startswith("ALL TWO-WHEELER")][0]
    assert tw["voice_checks_started"] >= tw["false_alarms"]
