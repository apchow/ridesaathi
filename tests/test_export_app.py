"""The phone app's exported data (ridesaathi/export_app.py), written into a temporary directory.

A small forest is trained here to keep the test fast; the checks are the same for the real one.
"""
import json

import numpy as np
import pytest

from ridesaathi import export_app as ex
from ridesaathi.crash.features import FEATURE_NAMES, extract, triggered
from ridesaathi.crash.latency_study import extract_at
from ridesaathi.crash.model import THRESHOLD, train
from ridesaathi.crash.simulate import CLASSES, make_dataset
from ridesaathi.hazard.ttc import Detection, run_frames
from ridesaathi.relay.packet import SosPacket
from ridesaathi.routing.router import choose, load


@pytest.fixture(scope="module")
def exported(tmp_path_factory):
    out = tmp_path_factory.mktemp("app_data")
    clf = train(seed=1, n_per_class=60)
    fast = ex.train_fast(n_per_class=60)
    rep = ex.export_all(out, out / "fixtures.json", clf=clf, fast_clf=fast, t_fast=0.55,
                        verify_traces=make_dataset(6, seed=41))
    return out, (clf, fast), rep


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_json_forest_equals_sklearn_on_held_out_traces(exported):
    out, (clf, fast), rep = exported
    held_out = make_dataset(15, seed=77) + make_dataset(5, seed=78, roughness_range=(0.3, 0.45))
    for name, model_clf, featurize, thr in (("crash_model.json", clf, extract, THRESHOLD),
                                            ("crash_model_fast.json", fast, lambda t: extract_at(t, 2.0), 0.55)):
        model = _read(out / name)
        assert model["features"] == FEATURE_NAMES and model["n_trees"] == len(model_clf.estimators_)
        assert model["threshold"] == thr and "SIMULATED" in model["note"]
        X = np.stack([featurize(t) for t in held_out])
        assert np.array_equal(ex.json_forest_proba(model, X), model_clf.predict_proba(X)[:, 1])  # bit for bit
    assert _read(out / "crash_model_fast.json")["decide_at_s"] == 2.0
    assert _read(out / "crash_model_fast.json")["post_window"] == [1.5, 2.0]
    for key in ("crash_model", "crash_model_fast"):
        assert rep[key]["check"]["identical"] == rep[key]["check"]["n"]


def test_leaf_and_split_encoding(exported):
    out, (clf, _), _ = exported
    tree, est = _read(out / "crash_model.json")["trees"][0], clf.estimators_[0].tree_
    leaf = est.children_left == -1
    assert [f == -2 for f in tree["f"]] == list(leaf)
    assert np.array_equal(np.array(tree["t"])[~leaf], est.threshold[~leaf])  # full float64 precision
    assert all(0 <= p <= 1 for p in tree["p"])


def test_demo_sensors_expectations_hold(exported):
    out, (clf, fast), _ = exported
    demo = _read(out / "demo_sensors.json")
    e = demo["expected"]
    assert "SIMULATED" in demo["note"] and demo["fs"] == 100
    for name, key in (("pothole", "pothole"), ("crash_fall", "fall")):
        tr = demo["traces"][name]
        trace = {"fs": demo["fs"], "acc": np.asarray(tr["acc"], np.float32),
                 "gyro": np.asarray(tr["gyro"], np.float32), "speed": np.asarray(tr["speed_kmh"], np.float32)}
        assert len(tr["acc"]) == len(tr["speed_kmh"]) == 800 and triggered(trace)
        f = extract(trace)
        assert abs(ex.proba(clf, f) - e[f"{key}_prob"]) < 1e-4
        assert abs(ex.proba(fast, extract_at(trace, 2.0)) - e[f"{key}_fast_prob"]) < 1e-4
        assert abs(np.argmax(np.linalg.norm(trace["acc"], axis=1)) / 100 - e[f"{key}_peak_t_s"]) < 0.006
        assert e[f"{key}_peak_t_s"] + e["decision_after_peak_s"] < 8.0  # decided inside the trace
    assert e["pothole_prob"] < THRESHOLD <= e["fall_prob"]
    assert not e["pothole_is_crash"] and e["fall_is_crash"] and e["fall_severity"] == "high"
    assert e["pothole_fast_prob"] < e["fast_threshold"] <= e["fall_fast_prob"]
    assert not e["pothole_early"] and e["fall_early"] and e["fast_decide_at_s"] == 2.0

    cam = demo["camera"]
    frames = [[Detection(d["t"], d["trackId"], d["x1"], d["y1"], d["x2"], d["y2"], d["score"], d["cls"]) for d in fr]
              for fr in cam["frames"]]
    alerts, _ = run_frames(frames)
    assert len(alerts) == 1 and alerts[0].ttc_s == e["camera_alert_ttc_s"] and 1.8 <= alerts[0].ttc_s <= 2.0
    assert alerts[0].t == e["camera_alert_t_s"]
    assert 20 < demo["relay"]["delay_min"] < 25 and "SIMULATED" in demo["relay"]["note"]


def test_hospitals_are_the_sample_list(exported):
    out, _, _ = exported
    hs = _read(out / "hospitals.json")
    assert [h["id"] for h in hs] == [h.id for h in load()]
    assert all(h["sample"] for h in hs)


def test_fixtures_are_self_consistent(exported):
    out, (clf, fast), rep = exported
    fx = _read(out / "fixtures.json")
    traces = fx["crash"]["traces"]
    assert len(traces) >= 80 and {t["label"] for t in traces} == set(CLASSES)
    assert any(0.3 <= t["roughness"] <= 0.45 for t in traces)
    dec = fx["crash"]["decimals"]
    for t in traces[::7]:  # rebuilding the trace from the stored integers gives the stored features
        trace = {"fs": 100, "acc": (np.asarray(t[f"acc_e{dec['acc']}"]) / 10 ** dec["acc"]).astype(np.float32).reshape(-1, 3),
                 "gyro": (np.asarray(t[f"gyro_e{dec['gyro']}"]) / 10 ** dec["gyro"]).astype(np.float32).reshape(-1, 3),
                 "speed": np.repeat(np.asarray(t["speed_1hz"], np.float32), 100)[:t["n"]]}
        assert np.array_equal(extract(trace), np.asarray(t["features"], np.float32))
        assert t["forest_prob"] == ex.proba(clf, t["features"])
        assert np.array_equal(extract_at(trace, 2.0), np.asarray(t["fast_features"], np.float32))
        assert t["fast_forest_prob"] == ex.proba(fast, t["fast_features"])
    by_id = {h.id: h for h in load()}
    for c in fx["router"]["cases"][::11]:
        hs = list(by_id.values()) if c["hospital_ids"] is None else [by_id[i] for i in c["hospital_ids"]]
        r = choose(c["lat"], c["lon"], c["severity"], hs)
        assert all(c["expected"][k] == v for k, v in r.items())
    for c in fx["packet"]["cases"]:
        assert SosPacket.decode(bytes.fromhex(c["hex"])).encode().hex() == c["hex"]
    assert rep["fixtures"]["ttc_cases"] >= 8 and rep["fixtures"]["brake_events"] >= 8
