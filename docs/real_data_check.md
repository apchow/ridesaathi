# Does the crash model false-alarm on real roads?

`python -m ridesaathi.crash.real_check` runs the shipped crash model (v2, `outputs/crash_model.joblib`,
threshold 0.31 from `ridesaathi/crash/model.py`) over **real** phone recordings of normal riding and driving.
It writes `outputs/real_data_check.json` and takes about 30 s once the data is downloaded.

**None of these recordings contains a crash.** Every hit the model flags is a false alarm. We did **not**
tune anything on this data.

## Short answer

| Real data (no crashes) | Hours | km | Hits above 2.5 g | False alarms (v2, threshold 0.31) | Per hour [95% CI] | Per 100 km [95% CI] |
|---|---|---|---|---|---|---|
| Motorcycle, phone on the handlebar (Indonesia) | 1.10 | 23.9 | 119 | 4 | 3.6 [1.0-9.3] | 16.8 [4.6-43] |
| Motorcycle, phone in the shirt pocket (Indonesia) | 1.19 | 21.6 | 51 | 3 | 2.5 [0.5-7.4] | 13.9 [2.9-41] |
| Motorcycle, phone placement not stated (Indonesia) | 2.33 | 48.1 | 192 | 10 | 4.3 [2.1-7.9] | 20.8 [10-38] |
| Motorbike on cobblestone and asphalt, 50-80 km/h (Poland) | 0.15 | ~7 (approx.) | 46 | 12 | 80 [41-140] | 171 (approx.) |
| **All two-wheeler riding** | **4.78** | **~101** | **408** | **29** | **6.1 [4.1-8.7]** | **29 [19-41]** |
| Car, phone on the windshield (USA, Brazil, Poland) | 1.86 | (1.0 known) | 1 | 0 | 0 [0-2.0] | - |

- **The trigger fires often on two-wheelers.** There are about 85 hits above 2.5 g per hour of riding, against about 0.5 per hour in a car. The model has to sort these out.
- **The model rejects about 93% of real hits** (29 of 408 flagged, 7.1%). That still leaves about **6 false "Are you okay?" checks per hour** of riding, or about 29 per 100 km.
- **Almost every false alarm sits just above the threshold.** 28 of the 29 have a probability of 0.31-0.41; one has 0.62.
- **Cobblestone at 50-80 km/h is the worst case:** 12 alarms in 9 minutes.
- **On Indonesian roads**, flagged hits came from potholes (9 of 107 pothole hits), rough surface (2 of 141), speed bumps (1 of 83) and flat road (1 of 6). Another 6 came while the phone was being handled ("human movement" label, e.g. at the start of a ride).
- **The previous model (v1, threshold 0.5) and the plain rule baseline flag none** of the riding hits. The v1 probabilities reach 0.49, so its margin is thin too.

### Threshold vs false alarms (information only, not used to pick the threshold)

| Threshold | Real two-wheeler false alarms per hour | Simulated crash recall (validation) |
|---|---|---|
| 0.25 | 13.0 | 99.5% |
| **0.31 (shipped)** | **6.1** | 99.5% |
| 0.35 | 2.9 | 99.4% |
| 0.40 | 0.6 | 99.2% |
| 0.50 | 0.2 | 98.9% |
| 0.70 | 0 | 97.9% |

The recall column is measured on **simulated** crashes only. No real two-wheeler crash recording was
available, so **real crash recall is not measured**. A false alarm costs the rider a 20 s voice cancel, not
an ambulance. Even so, 6 per hour would annoy riders. This table is for the team to discuss; changing the
threshold because of it would mean tuning on the check data.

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
