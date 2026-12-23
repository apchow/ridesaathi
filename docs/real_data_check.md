# Does the crash model false-alarm on real roads?

`python -m ridesaathi.crash.real_check` runs the shipped crash model (v3, `outputs/crash_model.joblib`,
threshold 0.30 from `ridesaathi/crash/model.py`) and the early check (fast lane, threshold 0.51) over
**real** phone recordings of normal riding and driving. It writes `outputs/real_data_check.json`.
`--write-negatives` first rebuilds `data/real/no_crash_windows_indonesia.csv` from the downloaded rides.

**None of these recordings contains a crash.** Every hit the model flags is a false alarm.

## What changed in v3, and how we keep the test honest

v1 and v2 were trained on simulated traces only. v3 adds **376 real no-crash moments** (hits above 2.5 g)
from the Indonesian rides to training, as non-crash examples, for both the full model and the early check.
Only derived features are committed (`data/real/no_crash_windows_indonesia.csv`), never the recordings.

Training on the test data would make the numbers meaningless, so:

- **Indonesia is scored leave one session out.** For each of the 7 recording sessions, a model is trained
  without that session (its four phones held out together, since they recorded the same ride) and scores
  only that session. The table below uses those held-out scores.
- **Poland and the car drives are never used in training.** They are the test from a country and road the
  model has not seen.
- **The threshold rule did not change** (highest threshold with 99% recall on the simulated validation set,
  at 95% confidence). It now gives 0.30, against 0.31 for v2. The early check's rule did not change either
  (at most 0.1% of simulated non-crash events start early); it now gives 0.51, against 0.55.

A **voice check** is any "Are you okay?" the rider hears: started by the early check at 2.0 s, or by the full
model at 4.5 s. The full model withdraws an early check it disagrees with, but the rider still heard it, so
it is counted. Earlier versions of this page counted only the full model; the early check alone would have
started 85 checks on these hits with the old model.

## Short answer

| Real data (no crashes) | Hours | km | Hits above 2.5 g | Voice checks v3 | Per hour [95% CI] | Reach SOS countdown v3 | Voice checks, previous model (v2) |
|---|---|---|---|---|---|---|---|
| Motorcycle, phone on the handlebar (Indonesia, held out) | 1.10 | 23.9 | 119 | 4 | 3.6 [1.0-9.3] | 1 | 14 |
| Motorcycle, phone in the shirt pocket (Indonesia, held out) | 1.19 | 21.6 | 51 | 0 | 0 [0-3.1] | 0 | 8 |
| Motorcycle, phone placement not stated (Indonesia, held out) | 2.33 | 48.1 | 192 | 3 | 1.3 [0.3-3.8] | 2 | 38 |
| Motorbike on cobblestone and asphalt, 50-80 km/h (Poland, never trained on) | 0.15 | ~7 (approx.) | 46 | 18 | 120 [71-190] | 9 | 20 |
| **All two-wheeler riding** | **4.78** | **~101** | **408** | **25** | **5.2 [3.4-7.7]** | **12** (2.5/h) | **80** (16.8/h) |
| Car, phone on the windshield (USA, Brazil, Poland) | 1.86 | (1.0 known) | 1 | 0 | 0 [0-2.0] | 0 | 0 |
| Walking with the phone (Indonesia, held out) | 0.14 | - | 14 | 0 | - | 0 | 9 |

- **Real no-crash riding in training works on new rides from the same place.** On Indonesian sessions each
  model never saw, voice checks fell from 60 to 7 over 4.6 hours (1.5 per hour).
- **It does not yet carry over to cobblestones at speed.** Poland went from 20 to 18 voice checks in 9 minutes.
  All 9 hits there that would reach the SOS countdown were on the stone route, with probabilities 0.30-0.39.
  This is the clearest next step: real riding on more road types, ideally Indian ones.
- **The simulated tests barely moved** (see `docs/crash_model.md`): crashes caught stays at 99.8% on every simulated test
  set, and simulated false alarms fell a little on very rough roads (10.9% to 9.1%) and loose mounts
  (18.9% to 17.6%), against v2 retrained in the same run. Each leave-one-session-out model keeps 99.4-99.5% simulated validation recall.

### Threshold vs false alarms (information only, not used to pick the threshold)

| Threshold | Real two-wheeler hits reaching the SOS countdown, per hour | Simulated crash recall (validation) |
|---|---|---|
| 0.20 | 6.9 | 99.7% |
| 0.25 | 4.6 | 99.5% |
| **0.30 (shipped)** | **2.5** | 99.5% |
| 0.35 | 0.6 | 99.3% |
| 0.40 | 0.2 | 99.2% |

The recall column is measured on **simulated** crashes only. No real two-wheeler crash recording was
available, so **real crash recall is not measured**. A false check costs the rider a voice cancel, not
an ambulance; no SOS goes out unless the rider stays silent for 20 s.

## Data used

The full list with licences is in `data/real/README.md`.

- Indonesian motorcycle set (Setiawan et al. 2022). No licence file; the README asks users to cite the paper.
- Polish motorbike and car set (Witulska, CC BY 4.0).
- Austin car drives (Stading, CC BY-NC 4.0).
- comma2k19 example (MIT).
- Brazilian driver-behaviour car trips (Ferreira Júnior et al. 2017, no licence file).

All files are downloaded at run time from pinned GitHub commits and never committed. `--licensed-only`
drops the two sets without a licence file.

## Conversion (units, gravity, axes)

The model needs: acceleration in g **with gravity**, rotation in deg/s, speed in km/h. It works at 100 Hz,
resampled by `load_csv.load`. The converted CSVs go through `load_csv.load` and `classify_csv.events`
exactly as a user's own ride would. Recordings are split at sample gaps longer than 1 s so the loader
does not interpolate across them.

| Source | In the file | Mapping |
|---|---|---|
| Indonesia motorcycle | m/s² with gravity, rad/s, GPS speed in m/s, about 52.6 Hz, no header | ÷9.80665, ×57.296, ×3.6. Time comes from the `timestep` column (ms). We checked the speed unit against speeds computed from the GPS positions (ratio about 1.0). |
| Witulska | G-force in g with gravity (range ±4 g), rad/s, up to 100 Hz, two sensors interleaved | g as is, ×57.296, duplicate timestamps collapsed. There is no GPS. Motorbike speed is set to the **documented** cruise speeds (50/80, 60/60, 50/50 km/h) on the stone and asphalt segments, and **15 km/h assumed** in the car park and U-turn. Cars get speed 0. Two recordings have no gyroscope; they are kept out of the totals. |
| Austin drives | m/s² with gravity **removed** (iOS user acceleration), rad/s | 1 g is added back along the vertical axis estimated from the gyroscope (the axis the car turns about). The sign is chosen to give the larger peak, the worst case. Since \|a\| ≤ 1 g + user acceleration, 5 of the 6 drives can never reach 2.5 g whatever the direction. The time column is 50 Hz: `info.json` says 100 Hz, but the clip-label times agree with 50 Hz. Speed was removed by the publisher, so it is 0. |
| comma2k19 | m/s² with gravity, rad/s, about 104 Hz; CAN speed in m/s | ÷9.80665, ×57.296, ×3.6 |
| Brazil car trips | m/s² with gravity, rad/s, already rotated into an earth frame | ÷9.80665, ×57.296. In the earth frame the tilt-change feature reads about 0. No speed. |

**Phone placement in the Indonesian set.** Placement follows the slot letter in each file name.

- Slot **b** is the handlebar holder in landscape. The README says this for the Samsung A30, and its gravity direction is (0.55, 0, 0.85).
- Slot **d** is the rider's shirt pocket in portrait. The README says this for the Zen Max; in rides M5-3 and M5-4 the Motorola sits in slot d, and its gravity direction matches.
- Slots **a** and **e** are not documented.

The "Zen2" phone's accelerometer clips at ±2 g per axis (\|a\| ≤ 3.46 g). Four phones recorded the same
rides, so 4.6 phone-hours of motorcycle data are about 1.2 hours of actual riding by one rider.

## Limits

- **Small and narrow.** One rider and bike in one city in Indonesia, one motorbike in Poland, and short car drives. **No Indian roads**, no rain, and no pillion data.
- **No real crash.** We found no openly licensed two-wheeler crash or fall recording on a host we can reach. So the real-data check measures false alarms only.
- **Sampling.** The phones sampled at about 50 Hz, against 100 Hz in training, so short peaks may be under-sampled.
- **Witulska speeds are approximate.** The Polish motorbike speeds come from the dataset's notes, not from GPS.
- **Live app differences.** The live app (`app/js/engine/crashwatch.js`) ports the same logic with small differences: a 4.6 s post-window and re-anchoring to a bigger peak. It also has no speed gate, so hits while the phone is handled count, as they do here.

## Searched but not used

Details are in `EXCLUDED` in `real_check.py`.

- **SimRa bicycle rides** (GitHub, CC BY-NC): the accelerometer is stored at 4 Hz and smoothed, so impacts are invisible.
- **IO-VNBD:** the phone data is 10 Hz.
- **Sci. Data 2025 "Harnessing smartphone sensors":** the repository holds code only.
- **Maharifa PTW fall dataset:** the repository has a README but no data.
- **No licence:** cloudpose and NaumanAslam.
- **BicycleCrasher:** real bicycle tip-overs, but no licence and not a phone.
- **Human-fall sets** (UMAFall, SisFall, KFall): a person falling with no riding speed. This is a different mechanism and was not run.

**Best next datasets.** Their hosts were not reachable from the build machine; fetch them on a laptop and add a converter.

1. JIIT two-wheeler accelerometer traces (IEEE DataPort, CC BY 4.0, needs a login).
2. A 50 cc scooter ridden with an iPhone (Sensor Logger, 100 Hz) in Marrakech, Mendeley Data 10.17632/ydxdfm547d.1.
3. **Real staged motorcycle falls** with an IMU at 1 kHz: Boubezoul et al. 2019, *Data in Brief* 23:103828.
4. **Real staged e-scooter falls:** Sanchez-Iborra et al. 2025, Zenodo 10.5281/zenodo.14851613.
5. Bike&Safe (Mendeley Data).

Items 3 and 4 would give the first real crash-recall figure.

Most useful of all would be our own pilot: 20-30 riders on Indian roads, logging alarms per 100 km.
