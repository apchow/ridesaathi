import numpy as np

from ridesaathi.crash.features import extract, FEATURE_NAMES
from ridesaathi.crash.model import evaluate, train
from ridesaathi.crash.simulate import CLASSES, make_dataset, simulate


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
