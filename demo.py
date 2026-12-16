"""End-to-end demo of RideSaathi on SIMULATED data. Everything shown in the
video is produced by this script.

  python demo.py            # prints three timelines, writes outputs/demo_*.json and a plot

Scenario A: a car closes in ahead (camera alert), later the rider falls in a
            dead zone and does not answer, so the SOS goes out by relay.
Scenario B: a deep pothole followed by a stop. No alert. (A false alarm test.)
Scenario C: a fall, but the rider says "I'm okay". Alert cancelled.
"""
from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path

import joblib
import numpy as np

from ridesaathi.crash.model import predict_proba, train
from ridesaathi.crash.simulate import simulate
from ridesaathi.fusion import Hub
from ridesaathi.hazard.ttc import AlertConfig, TTCAlerter, synthetic_track
from ridesaathi.relay.sim import RelayParams, simulate as relay_sim
from ridesaathi.routing.router import choose

OUT = Path("outputs")
LOC = (12.93, 79.20)  # a point among the SAMPLE hospitals; not a real crash site


def model():
    p = OUT / "crash_model.joblib"
    return joblib.load(p) if p.exists() else train()


def severity_of(trace) -> str:
    from ridesaathi.crash.features import extract, FEATURE_NAMES
    f = dict(zip(FEATURE_NAMES, extract(trace)))
    return "high" if f["orientation_change_deg"] > 45 or f["peak_acc_g"] > 6 else "moderate"


def run(name, motion_label, rider_answers, has_signal, seed, with_camera=False):
    rng = np.random.default_rng(seed)
    clf = model()
    hub = Hub()
    t0 = 0.0
    if with_camera:
        al = TTCAlerter(AlertConfig())
        for dets in synthetic_track("closing", seed=seed):
            for a in al.update(dets):
                hub.on_camera_alert(a.t, a.ttc_s)
        t0 = 60.0  # the fall happens a minute later in the ride
    trace = simulate(motion_label, rng)
    p = predict_proba(clf, trace)
    sev = severity_of(trace)
    hub.on_motion(t0 + 3.0, p, sev)
    if rider_answers:
        hub.on_rider_response(t0 + 9.0)
    hosp = choose(*LOC, "high" if sev == "high" else "low")
    delay = None
    if not has_signal:
        delay = float(relay_sim(RelayParams(traffic_vph=300, adoption=0.02), n=1, seed=seed)[0])
    hub.tick(t0 + 3.0 + 21.0, has_signal, LOC, hosp, delay)
    print(f"\n== {name} ==")
    for e in hub.log:
        print(f"  t={e.t:>7.1f}s  {e.kind:<34} {json.dumps(e.detail, ensure_ascii=False)}")
    out = {"scenario": name, "motion_label": motion_label, "crash_prob": p, "final_state": hub.state,
           "events": [asdict(e) for e in hub.log]}
    return out, trace


def plot(trace, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    t = np.arange(len(trace["acc"])) / 100
    fig, ax = plt.subplots(2, 1, figsize=(7, 4), sharex=True)
    ax[0].plot(t, np.linalg.norm(trace["acc"], axis=1))
    ax[0].axhline(2.5, ls="--", c="grey")
    ax[0].set_ylabel("|acc| (g)")
    ax[1].plot(t, np.linalg.norm(trace["gyro"], axis=1), c="tab:orange")
    ax[1].set_ylabel("|gyro| (deg/s)")
    ax[1].set_xlabel("time (s), SIMULATED trace")
    fig.suptitle("Scenario A: fall detected on the phone's motion sensors")
    fig.tight_layout()
    fig.savefig(path, dpi=150)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    a, trace_a = run("A: fall in a dead zone, rider silent", "crash_fall", False, False, seed=3, with_camera=True)
    b, _ = run("B: pothole then stop (should not alert)", "pothole_then_stop", False, True, seed=4)
    c, _ = run("C: fall, rider says I'm okay", "crash_fall", True, True, seed=5)
    (OUT / "demo_timeline.json").write_text(json.dumps([a, b, c], indent=2, ensure_ascii=False))
    plot(trace_a, OUT / "demo_scenario_a.png")
    print("\nWrote outputs/demo_timeline.json and outputs/demo_scenario_a.png")
