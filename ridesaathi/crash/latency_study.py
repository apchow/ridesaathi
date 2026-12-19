"""How early can the phone decide? A latency study of the crash check (SIMULATED data).

Run:  python -m ridesaathi.crash.latency_study      (about a minute on a laptop CPU)
Writes outputs/latency_study.json and outputs/latency_study.png. Changes nothing in the app.

The app decides 4.5 s after the impact peak: features.py looks for "still afterwards?" in a window
2.0-4.5 s after the peak. Here the same nine features are computed as if the phone had to decide d
seconds after the peak, from only the samples it would have by then. The post window becomes
[min(2.0, d - 0.5), d]; the impact window (0.3 s before to 1.5 s after the peak) and the pre window
are unchanged. For each d a forest is trained with the recipe in model.py, its threshold is picked on
the validation set with the same rule, and it is tested on the held-out and stress sets of model.py.

features.py is not touched: extract_at(trace, 4.5) gives exactly features.extract(trace), so the
4.5 s row reproduces outputs/crash_report.json.

Results at short delays depend on simulated timings, not measurements: in simulate.py a crashed bike
slides or tumbles for 0.5-2.0 s and goes still 2.0 s after the impact (80% of crashes); the hard
non-crash events go still 0.5 s after the hit; GPS speed updates once a second.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

from .features import TRIGGER_G, extract, triggered
from .model import (OUT, TEST_SETS, THRESHOLD, VALIDATION, fit_forest, make_training_set, node_count,
                    pick_threshold, wilson_interval)
from .simulate import CLASSES, CRASH_CLASSES, make_dataset, simulate

DELAYS = (1.5, 2.0, 2.5, 3.0, 3.5, 4.5)  # seconds after the impact peak
APP_DELAY = 4.5  # what the app does today
FAST_DELAY = 2.0  # the fast lane looks this early
FAST_FALSE_START_BUDGET = 0.001  # fast-lane threshold: at most 1 in 1,000 validation non-crash events start early
VOICE_COUNTDOWN_S = 20.0  # the "Are you okay?" check before the SOS goes out
STUDY_SETS = ("held_out", "stress_very_rough", "stress_loose_mount")
# Timing checks: the same roads as training, but one simulated timing changed (models are NOT retrained on these).
TIMING_SETS = [
    ("timing_crash_settles_1s", "timing check A: crashed bikes go still 1.0 s after the impact (simulator: 2.0 s)",
     dict(n_per_class=200, seed=37, roughness_range=(0.05, 0.45), crash_still_after_s=1.0), "recall"),
    ("timing_events_settle_1p5s", "timing check B: stops, drops and tip-overs go still 1.5 s after the hit (simulator: 0.5 s)",
     dict(n_per_class=200, seed=41, roughness_range=(0.05, 0.45), other_still_after_s=1.5), "false_alarm_rate"),
]


def post_window(delay_s: float) -> tuple[float, float]:
    return (min(2.0, delay_s - 0.5), delay_s)


def _angle_deg(a, b):
    a = a / (np.linalg.norm(a) + 1e-9)
    b = b / (np.linalg.norm(b) + 1e-9)
    return float(np.degrees(np.arccos(np.clip(np.dot(a, b), -1, 1))))


def extract_at(trace: dict, delay_s: float = APP_DELAY) -> np.ndarray:
    """features.extract, deciding delay_s seconds after the peak with only the samples seen by then."""
    fs = trace["fs"]
    acc, gyro, speed = trace["acc"], trace["gyro"], trace["speed"]
    p = int(np.argmax(np.linalg.norm(acc, axis=1)))
    n = min(len(acc), p + int(round(delay_s * fs)))  # samples the phone has at decision time
    acc, gyro, speed = acc[:n], gyro[:n], speed[:n]
    amag = np.linalg.norm(acc, axis=1)
    gmag = np.linalg.norm(gyro, axis=1)

    def win(a, b):
        lo = min(max(0, p + int(a * fs)), n - 5)
        hi = max(min(n, p + int(b * fs)), lo + 5)
        return slice(lo, hi)

    pre, post = win(-2.5, -0.5), win(*post_window(delay_s))
    imp = win(-0.3, 1.5)
    grav_pre = acc[pre].mean(axis=0)
    grav_post = acc[post].mean(axis=0)
    jerk = np.abs(np.diff(amag[imp])) * fs if amag[imp].size > 1 else np.array([0.0])
    return np.array(
        [
            amag.max(),
            gmag[imp].max(),
            (amag[imp] > TRIGGER_G).sum() / fs,
            _angle_deg(grav_pre, grav_post),
            amag[post].std(),
            gmag[post].mean(),
            float(np.mean(speed[pre])),
            float(np.mean(speed[post])),
            float(jerk.max()),
        ],
        dtype=np.float32,
    )


def _featurise(traces) -> dict:
    """Features at every delay, labels and trigger flags; the traces themselves are not kept."""
    X = {d: np.stack([extract_at(t, d) for t in traces]) for d in DELAYS}
    labels = np.array([t["label"] for t in traces])
    return {"X": X, "labels": labels, "y": np.isin(labels, list(CRASH_CLASSES)),
            "trig": np.array([triggered(t) for t in traces])}


def _rates(pred, s) -> dict:
    y = s["y"]
    tp, fp = int(pred[y].sum()), int(pred[~y].sum())
    nc, nn = int(y.sum()), int((~y).sum())
    per = {c: round(float(pred[s["labels"] == c].mean()), 4) for c in CLASSES}
    return {"recall": round(tp / nc, 4), "false_alarm_rate": round(fp / nn, 4),
            "recall_ci95": [round(v, 4) for v in wilson_interval(tp, nc)],
            "false_alarm_ci95": [round(v, 4) for v in wilson_interval(fp, nn)], "per_class": per}


def _timing(clf) -> dict:
    """Compute cost of one decision in Python on this machine (the wait for the post window dominates)."""
    rng = np.random.default_rng(0)
    tr = simulate("crash_fall", rng)
    f = extract(tr)
    reps = 300
    t0 = time.perf_counter()
    for _ in range(reps):
        extract(tr)
    t_feat = (time.perf_counter() - t0) / reps
    t0 = time.perf_counter()
    for _ in range(50):
        clf.predict_proba(f[None, :])
    t_skl = (time.perf_counter() - t0) / 50
    trees = [(e.tree_.feature, e.tree_.threshold, e.tree_.children_left, e.tree_.children_right,
              e.tree_.value[:, 0, 1] / e.tree_.value[:, 0, :].sum(axis=1)) for e in clf.estimators_]
    x = [float(v) for v in f]
    trees_py = [tuple(a.tolist() for a in t) for t in trees]

    def walk():  # what the phone's JavaScript does: one root-to-leaf walk per tree
        s = 0.0
        for feat, thr, left, right, prob in trees_py:
            i = 0
            while left[i] != -1:
                i = left[i] if x[feat[i]] <= thr[i] else right[i]
            s += prob[i]
        return s / len(trees_py)

    assert abs(walk() - clf.predict_proba(f[None, :])[0, 1]) < 1e-9
    t0 = time.perf_counter()
    for _ in range(reps):
        walk()
    t_walk = (time.perf_counter() - t0) / reps
    return {"features_ms": round(1e3 * t_feat, 3), "forest_sklearn_ms": round(1e3 * t_skl, 3),
            "forest_plain_python_tree_walk_ms": round(1e3 * t_walk, 3),
            "note": "Python 3 on the machine that ran the study; the browser engine was not timed here"}


def run(out: Path = OUT, verbose: bool = True) -> dict:
    t_start = time.time()
    say = print if verbose else (lambda *a, **k: None)
    say("Simulating and computing features at", ", ".join(f"{d} s" for d in DELAYS), "...")
    say("  columns: held-out / very rough / loose mount / timing check (A for caught, B for false alarms)")
    train = _featurise(make_training_set())
    val = _featurise(make_dataset(**VALIDATION))
    tests = {k: _featurise(make_dataset(**kw)) for k, _, kw in TEST_SETS if k in STUDY_SETS}
    tests.update({k: _featurise(make_dataset(**kw)) for k, _, kw, _ in TIMING_SETS})
    desc = {k: d for k, d, _ in TEST_SETS} | {k: d for k, d, _, _ in TIMING_SETS}

    per_delay, probs, models = [], {}, {}
    for d in DELAYS:
        clf = fit_forest(train["X"][d], train["y"].astype(int), seed=1)
        pv = clf.predict_proba(val["X"][d])[:, 1]
        crash, trig = val["y"], val["trig"]
        thr = pick_threshold(pv[crash & trig], int((crash & ~trig).sum()))
        row = {"delay_s": d, "post_window_s": list(post_window(d)), "threshold": thr, "node_count": node_count(clf),
               "validation": _rates((pv >= thr) & trig, val), "results": {}}
        probs[d] = {"val": pv}
        for k, s in tests.items():
            p = clf.predict_proba(s["X"][d])[:, 1]
            probs[d][k] = p
            row["results"][k] = _rates((p >= thr) & s["trig"], s)
        per_delay.append(row)
        models[d] = clf
        res = row["results"]
        say(f"  decide at {d:.1f} s (threshold {thr:.2f}): caught " + " / ".join(
            f"{res[k]['recall']:.1%}" for k in (*STUDY_SETS, "timing_crash_settles_1s")) + "; false alarms " + " / ".join(
            f"{res[k]['false_alarm_rate']:.2%}" for k in (*STUDY_SETS, "timing_events_settle_1p5s")))

    by_d = {r["delay_s"]: r for r in per_delay}
    if by_d[APP_DELAY]["threshold"] != THRESHOLD:
        say(f"  NOTE: the {APP_DELAY} s threshold ({by_d[APP_DELAY]['threshold']}) differs from model.THRESHOLD ({THRESHOLD})")

    # Fast lane: start the voice check at FAST_DELAY when the early model is already very sure;
    # everything else waits for the APP_DELAY decision.
    t_full = by_d[APP_DELAY]["threshold"]
    pv_fast, nonc = probs[FAST_DELAY]["val"], ~val["y"]
    grid = np.round(np.arange(0.50, 1.0001, 0.01), 2)
    ok = [g for g in grid if ((pv_fast >= g) & val["trig"])[nonc].mean() <= FAST_FALSE_START_BUDGET]
    t_fast = float(min(ok)) if ok else 1.0
    fast = {"delay_s": FAST_DELAY, "threshold": t_fast, "full_delay_s": APP_DELAY, "full_threshold": t_full,
            "threshold_rule": f"lowest threshold (0.01 steps) at which at most {FAST_FALSE_START_BUDGET:.1%} of "
                              "validation non-crash events would start the check early",
            "sets": {}}
    for k in ["validation", *tests]:
        s = val if k == "validation" else tests[k]
        pf = probs[FAST_DELAY]["val" if k == "validation" else k]
        pfull = probs[APP_DELAY]["val" if k == "validation" else k]
        early = (pf >= t_fast) & s["trig"]
        full = (pfull >= t_full) & s["trig"]
        y = s["y"]
        either = early | full
        caught = either[y]
        decided = np.where(early, FAST_DELAY, APP_DELAY)[y & full]  # crashes whose SOS the full model confirms
        fast["sets"][k] = {
            "crashes_started_early": round(float(early[y].mean()), 4),
            "non_crash_started_early": round(float(early[~y].mean()), 4),
            "keep_policy": {"recall": round(float(caught.mean()), 4), "false_alarm_rate": round(float(either[~y].mean()), 4)},
            "confirm_policy": {"recall": round(float(full[y].mean()), 4), "false_alarm_rate": round(float(full[~y].mean()), 4),
                               "prompts_withdrawn_non_crash": round(float((early & ~full)[~y].mean()), 4),
                               "crashes_started_early_then_withdrawn": round(float((early & ~full)[y].mean()), 4)},
            "app_today": {"recall": round(float(full[y].mean()), 4), "false_alarm_rate": round(float(full[~y].mean()), 4)},
            "mean_check_start_s_for_confirmed_crashes": round(float(decided.mean()), 2) if decided.size else None,
            "mean_time_to_sos_if_rider_silent_s": round(float(decided.mean() + VOICE_COUNTDOWN_S), 2) if decided.size else None,
        }
    say(f"  fast lane at {FAST_DELAY} s, threshold {t_fast:.2f}: " + ", ".join(
        f"{k} {v['crashes_started_early']:.0%} of crashes early, {v['non_crash_started_early']:.2%} false starts"
        for k, v in fast["sets"].items()))

    report = {
        "warning": "SIMULATED traces only. These are not field accuracy figures, and the timings after an impact "
                   "are simulator assumptions, not measurements.",
        "question": "How soon after the impact can the phone decide, and what does deciding sooner cost?",
        "method": {"delays_s": list(DELAYS), "post_window_rule": "[min(2.0, d - 0.5), d] seconds after the peak",
                   "impact_window_s": [-0.3, 1.5], "pre_window_s": [-2.5, -0.5],
                   "only_samples_up_to_the_decision": True,
                   "per_delay": "own forest (model.py recipe) and own threshold (model.py rule, validation set)",
                   "sets": {k: desc[k] for k in STUDY_SETS},
                   "timing_checks": {k: {"set": desc[k], "watch": watch, "options": {a: b for a, b in kw.items() if a.endswith("_s")}}
                                     for k, _, kw, watch in TIMING_SETS},
                   "simulated_timings": {"crash_still_after_s": 2.0, "crash_slide_s": [0.5, 2.0],
                                         "hard_negative_still_after_s": 0.5, "gps_update_hz": 1}},
        "per_delay": per_delay,
        "fast_lane": fast,
        "compute_per_decision": _timing(models[APP_DELAY]),
        "voice_countdown_s": VOICE_COUNTDOWN_S,
        "runtime_s": None,
    }
    report["conclusion"] = _conclusion(report)
    report["runtime_s"] = round(time.time() - t_start, 1)
    out = Path(out)
    out.mkdir(exist_ok=True)
    (out / "latency_study.json").write_text(json.dumps(report, indent=2))
    plot(report, out / "latency_study.png")
    for v in report["conclusion"].values():
        say(" ", v)
    say(f"Wrote {out / 'latency_study.json'} and {out / 'latency_study.png'} in {report['runtime_s']} s")
    return report


def _conclusion(r: dict) -> dict:
    """Plain-language findings, every number taken from the study itself."""
    by_d = {x["delay_s"]: x["results"] for x in r["per_delay"]}
    a, f, m = by_d[APP_DELAY], by_d[FAST_DELAY], by_d[2.5]
    fl = r["fast_lane"]["sets"]
    t_fast = r["fast_lane"]["threshold"]
    pct = lambda v, k=1: f"{100 * v:.{k}f}%"
    single_fast = (
        f"Deciding once at {FAST_DELAY} s matches {APP_DELAY} s on held-out data (caught {pct(f['held_out']['recall'])} vs "
        f"{pct(a['held_out']['recall'])}, false alarms {pct(f['held_out']['false_alarm_rate'], 2)} vs "
        f"{pct(a['held_out']['false_alarm_rate'], 2)}) but is fragile: if crashed bikes go still at 1.0 s instead of 2.0 s it "
        f"catches {pct(f['timing_crash_settles_1s']['recall'])} (at {APP_DELAY} s: {pct(a['timing_crash_settles_1s']['recall'])}); "
        f"if stops, drops and tip-overs take 1.5 s to go still, false alarms are "
        f"{pct(f['timing_events_settle_1p5s']['false_alarm_rate'])} (at {APP_DELAY} s: "
        f"{pct(a['timing_events_settle_1p5s']['false_alarm_rate'], 2)}); on very rough roads "
        f"{pct(f['stress_very_rough']['false_alarm_rate'])} vs {pct(a['stress_very_rough']['false_alarm_rate'])}.")
    single_mid = (
        f"Deciding once at 2.5 s held up in every check here: caught {pct(m['held_out']['recall'])} held-out and "
        f"{pct(m['timing_crash_settles_1s']['recall'])} in timing check A; false alarms {pct(m['held_out']['false_alarm_rate'], 2)} "
        f"held-out, {pct(m['timing_events_settle_1p5s']['false_alarm_rate'], 2)} in timing check B, "
        f"{pct(m['stress_very_rough']['false_alarm_rate'])} on very rough roads and {pct(m['stress_loose_mount']['false_alarm_rate'])} "
        f"with a loose mount. But it judges stillness from only 0.5 s of data, which has not been tried on real rides.")
    fast = (
        f"Fast lane with confirmation: start the voice check at {FAST_DELAY} s when the {FAST_DELAY} s model gives >= {t_fast:.2f}; "
        f"the {APP_DELAY} s model still makes the SOS decision and withdraws the check if it disagrees. SOS decisions are exactly "
        f"today's. Crashes that hear the check {APP_DELAY - FAST_DELAY:.1f} s sooner: {pct(fl['held_out']['crashes_started_early'], 1)} "
        f"held-out, {pct(fl['timing_crash_settles_1s']['crashes_started_early'], 1)} in timing check A. Check started and then withdrawn "
        f"for non-crash events: {pct(fl['held_out']['confirm_policy']['prompts_withdrawn_non_crash'], 1)} held-out, "
        f"{pct(fl['timing_events_settle_1p5s']['confirm_policy']['prompts_withdrawn_non_crash'], 1)} in timing check B, "
        f"{pct(fl['stress_very_rough']['confirm_policy']['prompts_withdrawn_non_crash'], 1)} on very rough roads, "
        f"{pct(fl['stress_loose_mount']['confirm_policy']['prompts_withdrawn_non_crash'], 1)} with a loose mount. Time to SOS for a silent rider: "
        f"{fl['held_out']['mean_time_to_sos_if_rider_silent_s']} s instead of {APP_DELAY + VOICE_COUNTDOWN_S} s.")
    rec = (
        f"Recommendation: keep the {APP_DELAY} s decision for the SOS and add the fast lane. It cannot catch fewer crashes "
        f"than today and costs only withdrawn prompts. Do not replace {APP_DELAY} s with a single {FAST_DELAY} s decision: it "
        f"depends on post-impact timings the simulator assumes. A single 2.5 s decision is the next thing to test on real rides. "
        f"Either way the saving is 2.0-2.5 s against a {VOICE_COUNTDOWN_S:.0f} s voice countdown, so the countdown, not the "
        f"model, sets how fast an SOS goes out. Compute is not the bottleneck: about "
        f"{r['compute_per_decision']['features_ms'] + r['compute_per_decision']['forest_plain_python_tree_walk_ms']:.2f} ms "
        f"per decision in plain Python.")
    return {"single_decision_at_2.0s": single_fast, "single_decision_at_2.5s": single_mid, "fast_lane": fast,
            "recommendation": rec}


def plot(r: dict, path: Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    ink, ink2, rule_c, grid_c = "#191919", "#666666", "#bdbdbd", "#e6e6e6"
    main = [("held_out", "Held-out (same roads as training)", "#257de0", "o"),
            ("stress_very_rough", "Stress: very rough roads (0.45-0.60)", "#f47230", "s"),
            ("stress_loose_mount", "Stress: loose phone mount", "#00b894", "^")]
    timing_a = ("timing_crash_settles_1s", "Crashed bike goes still at 1.0 s", "#f2a600", "D")
    timing_b = ("timing_events_settle_1p5s", "Stop / drop / tip-over goes still at 1.5 s", "#ee7fac", "v")
    d = [x["delay_s"] for x in r["per_delay"]]
    val = lambda key, metric: [100 * x["results"][key][metric] for x in r["per_delay"]]
    fig, axes = plt.subplots(2, 2, figsize=(11.5, 8.2))
    panels = [
        (axes[0, 0], "recall", "Crashes caught (%)", main),
        (axes[0, 1], "false_alarm_rate", "False alarms (% of non-crash events)", main),
        (axes[1, 0], "recall", "Timing check A: crashes caught (%) if crashed bikes\ngo still at 1.0 s (simulator: 2.0 s)", [main[0], timing_a]),
        (axes[1, 1], "false_alarm_rate", "Timing check B: false alarms (%) if stops, drops and\ntip-overs go still at 1.5 s (simulator: 0.5 s)", [main[0], timing_b]),
    ]
    for ax, metric, title, series in panels:
        for key, label, colour, marker in series:
            ax.plot(d, val(key, metric), color=colour, lw=2, marker=marker, ms=7, markeredgecolor="white",
                    markeredgewidth=1.2, label=label, zorder=3)
        ax.axvline(APP_DELAY, color=ink2, lw=1, ls="--", zorder=1)
        ax.axvline(FAST_DELAY, color=ink2, lw=1, ls=":", zorder=1)
        ax.set_title(title, color=ink, fontsize=10.5, loc="left")
        ax.set_xticks(d)
        ax.grid(axis="y", color=grid_c, lw=0.8)
        ax.set_axisbelow(True)
        for side in ("top", "right"):
            ax.spines[side].set_visible(False)
        for side in ("left", "bottom"):
            ax.spines[side].set_color(rule_c)
        ax.tick_params(colors=ink2, labelsize=9)
    for ax in axes[1]:
        ax.set_xlabel("Decision time after the impact peak (s)", color=ink2, fontsize=9.5)

    lo = min(min(val(k, "recall")) for k, *_ in main)
    axes[0, 0].set_ylim(np.floor(2 * lo) / 2 - 1.0, 100.25)
    axes[0, 0].set_yticks(np.arange(np.floor(2 * lo) / 2 - 1.0, 100.01, 0.5))
    y0 = axes[0, 0].get_ylim()[0]
    axes[0, 0].text(FAST_DELAY + 0.05, y0 + 0.1, "fast lane (2.0 s)", color=ink2, fontsize=8.5, va="bottom")
    axes[0, 0].text(APP_DELAY - 0.05, y0 + 0.1, "app today (4.5 s)", color=ink2, fontsize=8.5, va="bottom", ha="right")
    axes[0, 1].set_ylim(0, max(5, 1.15 * max(max(val(k, "false_alarm_rate")) for k, *_ in main)))
    axes[1, 0].set_ylim(np.floor(min(val(timing_a[0], "recall")) / 5) * 5 - 2, 101)
    axes[1, 1].set_ylim(0, max(5, 1.15 * max(val(timing_b[0], "false_alarm_rate"))))
    # direct labels where the two lines are far apart (left end), in text inks
    a_y = val(timing_a[0], "recall")[0]
    axes[1, 0].annotate(timing_a[1], (d[0], a_y), xytext=(10, -4), textcoords="offset points", color=ink, fontsize=8.5, va="top")
    axes[1, 0].annotate("Held-out, simulator timing", (d[-1], val("held_out", "recall")[-1]), xytext=(-6, -10),
                        textcoords="offset points", color=ink, fontsize=8.5, ha="right", va="top")
    b_y = val(timing_b[0], "false_alarm_rate")[0]
    axes[1, 1].annotate(timing_b[1], (d[0], b_y), xytext=(10, 2), textcoords="offset points", color=ink, fontsize=8.5)
    axes[1, 1].annotate("Held-out, simulator timing", (d[-1], val("held_out", "false_alarm_rate")[-1]), xytext=(-6, 9),
                        textcoords="offset points", color=ink, fontsize=8.5, ha="right")

    handles, labels = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper left", ncol=3, frameon=False, fontsize=9, labelcolor=ink,
               bbox_to_anchor=(0.01, 0.962))
    fig.suptitle("How soon after the impact can the phone decide?  SIMULATED traces; every point is its own model and threshold",
                 color=ink, fontsize=12, x=0.01, ha="left", y=0.985)
    fig.text(0.01, 0.008, "Post window [min(2.0, d - 0.5), d] s after the peak. Each set: 600 crashes, 1,400 non-crash events. "
             "Timing checks use the same trained models; their timings are assumptions, not measurements.",
             color=ink2, fontsize=8)
    fig.tight_layout(rect=(0, 0.025, 1, 0.935), h_pad=2.2)
    fig.savefig(path, dpi=150, facecolor="white")
    plt.close(fig)


if __name__ == "__main__":
    run()
