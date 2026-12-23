# Crash model: data, threshold, results, and how soon it can decide

> Every number on this page comes from **simulated** motion traces (`ridesaathi/crash/simulate.py`), except where it says real. None of it is field accuracy. Read the figures as "what this approach can do on clean simulated data", an upper bound to be checked on real rides.

## v3 (current): real no-crash riding in training

- **What changed:** the same v2 recipe plus **376 real no-crash moments** (hits above 2.5 g) from public Indonesian motorbike rides, labelled non-crash, in both the 4.5 s model and the 2.0 s early check. Only derived features are committed: `data/real/no_crash_windows_indonesia.csv`.
- **Threshold 0.30** (v2: 0.31), picked by the unchanged rule below. The early check's threshold is now 0.51 (v2: 0.55), also by its unchanged rule.
- **Simulated tests, v3 vs v2 retrained in the same run:** crashes caught 99.8% on every set; false alarms on very rough roads 9.1% (v2 10.9%), loose mount 17.6% (v2 18.9%), held-out 0.07% (0.14%), rough 1.1% (1.1%).
- **Real riding** (no crashes in it; Indonesia scored leave one session out, Poland never trained on): "Are you okay?" checks fell from 80 to 25 in 4.8 hours. Details: `docs/real_data_check.md`.
- The sections below describe v2, which v3 builds on; their tables are v2's own numbers.

## In one minute

- **v2 keeps the nine features** and changes the training. It covers rougher roads (0.05-0.45 instead of 0.05-0.25) with 1.5x more of the hard non-crash events. The forest has 100 deeper trees, and the threshold is chosen on a validation set.
- **v1's weak spot is fixed in simulation.** On rough roads (0.30-0.45), false alarms fall from 7.5% to 0.9%. Pothole-then-stop drops from 23% to 3.5%, and a parked bike tipping over from 25.5% to 2.5%. Crashes caught stay at 99.8-100% on every set.
- **Two stress sets, harder than anything trained on, still break it.** Very rough roads give 10.5% false alarms (v1: 21.6%). A loose phone mount gives 18.6% (v1: 21.7%).
- **Threshold 0.31.** It is the highest threshold that gives 95% confidence of at least 99% crash recall on the validation set. At 0.5, validation recall would be 98.9%.
- **The forest has 14,532 nodes** (budget 25,000; v1 had 13,202), so it fits in the phone's browser as JSON.
- **Latency:**
  - Deciding once at 2.0 s looks free in simulation but is fragile.
  - Recommended: a **fast lane**. The voice check starts at 2.0 s when the early model is very sure, and the 4.5 s model still makes the SOS decision.
  - SOS decisions stay exactly as today. 99% of held-out crashes hear the check 2.5 s sooner.

## Data

Each trace is 8 s at 100 Hz: phone acceleration (g), rotation (deg/s) and GPS speed (km/h, updated once a second). The event peak is near 3 s, and 10% of traces lose GPS.

- **Classes (10):**
  - Seven non-crash: normal riding, pothole, speed breaker, hard brake, phone dropped at a stop, pothole then stop, parked bike tipping over.
  - Three crash: a fall, a collision, and a crash where the bike stays upright.
- **Training (v2):** road roughness drawn from 0.05-0.45.
  - 1,000 traces per class, and 1,500 each for the three hard non-crash events (pothole then stop, tip-over, phone drop).
  - 11,500 traces in total, seed 1.
- **Validation:** 500 per class, same roads as training, seed 5. Used only to choose the forest settings and the threshold.
- **Test sets** (200 per class, 2,000 traces each; the seeds are not used anywhere else):

| Set | What it is |
|---|---|
| Held-out | Same roads as training (roughness 0.05-0.45), seed 23 |
| Smooth | Roughness 0.05-0.25: v1's held-out set, unchanged (seed 7) |
| Rough | Roughness 0.30-0.45: v1's stress set, unchanged (seed 11). It is now inside the v2 training range, so it is no longer a stress test. |
| **Stress: very rough** | Roughness 0.45-0.60, rougher than any training trace (seed 29) |
| **Stress: loose mount** | Roughness 0.05-0.45, passed through `loose_mount()` (seed 31). The phone sits loosely in its holder. **Wobble:** the holder resonates at 12-25 Hz, sized 0.6-1.2x the road vibration. **Rattle:** 10 ms knocks of 1-3 g, 3-8 per second on a 0.25 road. **Slip:** after a hit above 3 g, half the time the phone turns 8-25° in the holder and stays turned. Nothing is added while the bike is still. Training never sees this. |

The forest settings and the threshold were fixed before the two stress sets were defined. The stress sets were not used for any choice.

## Features (unchanged) and model

The nine features are in `features.py`; the decision comes 4.5 s after the peak.

- **Impact:** peak g, peak rotation, time above 2.5 g, maximum jerk.
- **Afterwards:** did the phone's tilt change and stay changed? Did it go still (window 2.0-4.5 s after the peak)?
- **Speed:** GPS speed before and after the peak.

The JavaScript engine computes the same features.

**Model:** a scikit-learn random forest with 100 trees, depth up to 12, at least 3 training traces per leaf, and balanced class weights. These settings were picked on the validation set, by false alarms at 99.5% recall, from about 20 training mixes and forest settings. The best few were within noise of each other. This one was the most stable across 4 seeds (0.25-0.36%) and among the smallest.

Feature weight (importance): time above 2.5 g 0.42, tilt change 0.16, jerk 0.16, speed before 0.09, speed after 0.08.

## Threshold: 0.31

**The rule:** take the highest threshold, rounded down to 0.01, at which the validation crashes still give one-sided 95% confidence that recall is at least 99% (Wilson lower bound). With 1,500 validation crashes that allows 8 misses.

Validation trade-off:

| Threshold | 0.20 | 0.25 | **0.31** | 0.45 | 0.50 |
|---|---|---|---|---|---|
| Crashes caught | 99.7% | 99.5% | **99.5%** | 99.0% | 98.9% |
| False alarms | 1.03% | 0.63% | **0.31%** | 0.09% | 0.06% |

`model.py` holds `THRESHOLD = 0.31`, and `python -m ridesaathi.crash.model` re-picks it on validation and reports any difference. The app reads it from `app/data/crash_model.json`.

## Results (v2 vs v1 vs the rule baseline)

| Test set (2,000 traces each) | v2 caught | v2 false alarms (95% CI) | v1 caught | v1 false alarms | Rule caught | Rule false alarms |
|---|---|---|---|---|---|---|
| Held-out, same roads as training | 99.8% | 0.1% (0.0-0.4%) | 99.7% | 1.9% | 52.3% | 0.0% |
| **Stress: very rough roads** | 100.0% | 10.5% (9.0-12.2%) | 99.8% | 21.6% | 49.2% | 0.0% |
| **Stress: loose phone mount** | 99.8% | 18.6% (16.6-20.7%) | 99.8% | 21.7% | 53.7% | 0.0% |
| Smooth roads (v1's held-out set) | 100.0% | 0.0% (0.0-0.3%) | 99.8% | 0.1% | 53.0% | 0.0% |
| Rough roads (v1's stress set) | 99.8% | 0.9% (0.5-1.5%) | 100.0% | 7.5% | 55.0% | 0.0% |

v1: roughness 0.05-0.25, 400 per class, 200 trees of depth 8, threshold 0.5. Held-out crash recall for v2 is 99.83% (95% CI 99.06-99.97%).

Per class: share flagged as a crash, v2 (v1).

| Class | Held-out | Rough 0.30-0.45 | Very rough | Loose mount |
|---|---|---|---|---|
| normal | 0.0% (0.0%) | 0.0% (0.0%) | 3.5% (3.5%) | 1.0% (1.0%) |
| pothole | 0.0% (0.0%) | 0.0% (0.5%) | 3.5% (3.5%) | 27.0% (19.5%) |
| speed_breaker | 0.0% (0.0%) | 0.0% (3.0%) | 4.5% (5.0%) | 31.5% (22.0%) |
| hard_brake | 0.0% (0.5%) | 0.0% (0.5%) | 18.0% (22.0%) | 4.5% (5.0%) |
| phone_drop_at_stop | 0.0% (0.0%) | 0.0% (0.0%) | 1.5% (2.0%) | 4.5% (3.0%) |
| pothole_then_stop | 0.0% (4.0%) | 3.5% (23.0%) | 16.0% (40.0%) | 35.5% (45.5%) |
| tipover_parked | 0.5% (9.0%) | 2.5% (25.5%) | 26.5% (75.0%) | 26.0% (56.0%) |
| crash_fall | 99.5% (99.5%) | 100% (100%) | 100% (99.5%) | 100% (100%) |
| crash_collision | 100% (100%) | 100% (100%) | 100% (100%) | 100% (100%) |
| crash_upright | 100% (99.5%) | 99.5% (100%) | 100% (100%) | 99.5% (99.5%) |

What this shows:

- **Training on rough roads fixes rough roads in simulation.** It does not make the model robust to conditions it has never seen.
- **Very rough roads:** v2 halves the false alarms, but 1 in 10 non-crash events still raises the check.
- **The loose mount is the worst case found.** Ordinary potholes and speed breakers become false alarms (27-32%), more than with v1.
  - An ablation shows the cause: the same 1,000 loose-mount traces (seed 53), each time with one effect left out. False alarms are 20.6% with all three effects, 18.7% without the wobble, 16.0% without the rattle and **5.7% without the slip** (the phone turning in its holder and staying turned). Without the slip, potholes go from 31% to 0% and speed breakers from 37% to 3%.
  - A tilt change while the bike rides on looks to the model like a crash it never saw.
  - What helps:
    - A mount that locks the phone.
    - A check that warns when the phone's resting tilt shifts during a ride.
    - Real loose-mount rides in training.
- **The rule baseline** (peak above 3 g, tilt above 35°, still afterwards, moving before) never false-alarms. It catches only about half of crashes, and about 1 in 6 where the bike stays upright.

## Latency study: how soon after the impact can the phone decide?

`python -m ridesaathi.crash.latency_study` uses its own copy of the feature code. At a decision time d after the peak it sees only the samples up to d, and the "still afterwards?" window becomes [min(2.0, d - 0.5), d]. At d = 4.5 s it matches `features.py` exactly; a test checks this.

Each d gets its own forest and its own threshold, from the same recipe and rule. Two **timing checks** change one simulated timing and reuse the same trained models:

- **A:** a crashed bike goes still 1.0 s after the impact; the simulator uses 2.0 s.
- **B:** stops, drops and tip-overs go still 1.5 s after the hit; the simulator uses 0.5 s.

![Latency study](../outputs/latency_study.png)

| Decide at | Still-window | Threshold | Held-out caught / false | Very rough caught / false | Loose mount caught / false | Timing A caught | Timing B false |
|---|---|---|---|---|---|---|---|
| 1.5 s | 1.0-1.5 s | 0.44 | 100.0% / 0.14% | 99.5% / 16.6% | 99.7% / 16.4% | 82.5% | 28.0% |
| 2.0 s | 1.5-2.0 s | 0.42 | 99.8% / 0.00% | 99.7% / 16.6% | 99.8% / 17.0% | 94.0% | 5.6% |
| 2.5 s | 2.0-2.5 s | 0.33 | 99.7% / 0.07% | 99.8% / 9.1% | 99.7% / 15.2% | 99.8% | 0.43% |
| 3.0 s | 2.0-3.0 s | 0.28 | 99.8% / 0.14% | 100.0% / 11.4% | 99.8% / 17.4% | 99.8% | 0.57% |
| 3.5 s | 2.0-3.5 s | 0.35 | 99.7% / 0.07% | 100.0% / 8.6% | 99.8% / 15.3% | 99.5% | 0.43% |
| **4.5 s (app today)** | 2.0-4.5 s | 0.31 | 99.8% / 0.07% | 100.0% / 10.5% | 99.8% / 18.6% | 99.7% | 0.43% |

**Fast lane:** the voice check starts at 2.0 s when the 2.0 s model gives at least 0.55. That threshold was picked on validation: at most 1 in 1,000 non-crash events start early. Everything else waits for 4.5 s. The 4.5 s model still makes the SOS decision and withdraws the check if it disagrees.

| Set | Crashes that hear the check 2.5 s sooner | Non-crash events where the check starts and is withdrawn |
|---|---|---|
| Held-out | 99.2% | 0.0% |
| Timing check A (crashes settle in 1 s) | 84.5% | 0.1% |
| Timing check B (stops settle in 1.5 s) | 99.3% | 2.0% |
| Stress: very rough | 99.5% | 6.9% |
| Stress: loose mount | 99.7% | 3.6% |

**Conclusion.**

- **Can 4.5 s be cut?** Yes for most crashes, but not by simply deciding at 2.0 s.
- **A single 2.0 s decision is fragile.** It matches 4.5 s on held-out data only because simulated crashes keep moving for 2 s while simulated stops go still in 0.5 s.
  - If crashed bikes settle within 1 s, it catches 94.0% of crashes (4.5 s: 99.7%).
  - If stops take 1.5 s to settle, false alarms reach 5.6% (4.5 s: 0.43%).
  - On very rough roads, 16.6% vs 10.5%.
- **A single 2.5 s decision held up in every check here.** But it judges stillness from 0.5 s of data and has not been tried on real rides. It is the next thing to test.
- **Recommendation: the fast lane with confirmation.**
  - It cannot catch fewer crashes than today, because the SOS decisions are exactly today's.
  - It brings the check 2.5 s sooner for 99% of simulated crashes (84.5% in timing check A).
  - It costs only withdrawn prompts on rough roads and loose mounts.
  - Time to SOS for a silent rider becomes 22.0 s instead of 24.5 s (decision plus the 20 s voice countdown).
- **Why not keep every early start instead of withdrawing?** It would catch the one held-out crash the 4.5 s model misses (100% vs 99.8%), but false alarms rise to 17.4% on very rough roads and 22.2% with a loose mount.
- **Where the time really goes:**
  - Even 2.5 s is small next to the 20 s countdown, so the countdown sets how fast an SOS goes out. Shortening it is a product decision that needs pilot data on how fast riders answer.
  - Compute is not the bottleneck: one decision costs about 0.14 ms for the features and 0.05 ms for a plain-Python walk of the 100 trees. The browser was not timed.

## Limits

- **Everything is simulated.** The traces are cleaner than real sensors, and every post-impact timing (sliding, going still, GPS lag) is an assumption. The timing checks show the early decisions depend on them. Real two-wheeler recordings are needed; the JIIT New Delhi accelerometer traces are the first candidate. Pilot riders should log false alarms per 100 km.
- **Untrained phone positions.** A phone in a pocket, bag or tank pouch, or a loose holder, gives different signals. The loose-mount stress set is one guess at that, and it is the worst case found.
- **The costliest false alarm is a parked bike tipping over.** Nobody is there to cancel the voice check, so the SOS goes out (to the test inbox in the pilot). On very rough roads 26.5% of tip-overs raise the check.
- **The sets are small.** With 600 crashes per test set, recall is known to about ±0.5 percentage points; the CIs are in `outputs/crash_report.json`.
- **The trigger can miss.** A crash whose peak stays under 2.5 g is never classified (none in these sets).

## Reproduce

```bash
python -m ridesaathi.crash.model           # trains v3, v2 and v1, writes outputs/crash_report.json and crash_model.joblib (about 20 s)
python -m ridesaathi.crash.latency_study   # writes outputs/latency_study.json and .png (about 1 minute)
pytest -q tests/test_crash.py              # 10 tests, about 7 s
```
