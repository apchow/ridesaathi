# RideSaathi: before, during and after a two-wheeler crash

Entry for the IIT Madras Road Safety Hackathon 2027.

RideSaathi is a phone web app for two-wheeler riders, built mobile-first so it can be wrapped as a native app, plus a near-miss engine for cities:

- **Before a crash.** The near-miss engine finds dangerous spots, such as unmarked pedestrian crossings, from the hard braking already present in fleet GPS. It does this weeks after data starts flowing, instead of after years of fatal crashes. Riders hear a speed nudge when they approach a hotspot; city engineers get a dashboard with suggested fixes.
- **During.** The phone camera runs an on-device vehicle detector and says "Vehicle closing ahead" when time to contact drops under 2 s.
- **After.** The phone's motion sensors tell a fall from a pothole. The helmet asks "Are you okay?" in Hindi or English. If nobody answers, a 32-byte SOS goes out; with no signal, it waits on the phone (and, in the native app, relays through passing riders' phones). It suggests a hospital that can treat trauma, not just the nearest clinic.

It **assists** riders, responders and cities. It does not replace 108 or 112.

> **Read this first.** Every result number in this repository comes from **simulated** data or stated assumptions, and is labelled so. None of it is field accuracy. The pilot plan says how we would get real figures.

| Rider app (day) | Rider app (night) |
|---|---|
| ![Rider app, day](docs/screenshots/all_light.png) | ![Rider app, night](docs/screenshots/all_dark.png) |

| City near-miss dashboard | SOS test inbox |
|---|---|
| ![City dashboard](docs/screenshots/city_light.png) | ![SOS inbox](docs/screenshots/inbox_dark.png) |

## The problem

- Two-wheeler riders were **46.2%** of India's road deaths in 2024, and **70.8%** of road deaths were on rural roads (MoRTH figures quoted on the hackathon page).
- In a Sangli, Maharashtra study, only **20.6%** of crash victims reached hospital within the first hour. Delay came from transport (33%), money (30.5%) and not knowing where to go (14.6%) (PMC11896012).
- A spot becomes an official blackspot only after serious crashes pile up over 3 years (MoRTH definition: about 500 m with 5 fatal or grievous crashes, or 10 deaths, in 3 calendar years). Meanwhile the GPS of buses, autos, cabs and delivery bikes already shows where vehicles brake hard for people crossing.

**Pitch video (3 min, three.js animation with narration and sound effects):** [docs/video/RideSaathi_pitch_animated.mp4](docs/video/RideSaathi_pitch_animated.mp4) · **Pitch deck PDF (14 pages):** [docs/deck/RideSaathi_deck.pdf](docs/deck/RideSaathi_deck.pdf) · **Slide video:** [docs/deck/RideSaathi_pitch.mp4](docs/deck/RideSaathi_pitch.mp4) · **What we flag and what we fix:** [docs/evaluation_flags.md](docs/evaluation_flags.md)

## Run it

Tested with Python 3.13 and Node 22 on Linux, CPU only.

```bash
pip install -r requirements.txt
```

```bash
python -m ridesaathi.server
```

Then open:
- http://127.0.0.1:8000/ : the rider app. Tap **Try the demo ride** (or open `/?demo=1&speed=10`) to watch the whole chain on simulated sensors: speed nudge at a hotspot, camera alert, pothole ignored, fall, "Are you okay?", SOS in a dead zone, delivery, hospital suggestion.
- http://127.0.0.1:8000/city.html : the city near-miss dashboard.
- http://127.0.0.1:8000/inbox.html : the SOS test inbox. Run the demo ride and the SOS lands here.

The rider app also works without the server (any static host, or offline once installed). On a phone, motion sensors and GPS need HTTPS: `python -m ridesaathi.server --help` explains `--cert/--key` and a self-signed certificate. **Start ride** then uses the real sensors.

Everything in the demo runs through the same engines as live mode, fed with simulated sensor data.

## Tests and checks

```bash
python -m pytest -q
```

```bash
node --test app/test/
```

```bash
node e2e/rider_app.mjs
```

```bash
node e2e/dashboards.mjs
```

| Suite | What it covers | Result |
|---|---|---|
| `pytest` | crash model, near-miss engine, server API, packet, relay, router, export | 65 passed |
| `node --test app/test/` | browser engines match the Python byte for byte or to 1e-4 (features, forest, early check, TTC, router, packet, hard brakes, nudges) | 65 passed |
| `e2e/rider_app.mjs` | demo ride end to end, cancel path, live mode via sensor hooks, offline SOS then send, dark theme | 6 of 6 |
| `e2e/dashboards.mjs` | city map, table, chart, GeoJSON export, live SOS arrival, dark theme, no third-party requests | 31 of 31 |
| `e2e/camera.mjs` | detector, tracker and TTC on a synthetic approach, steady car, next-lane car, live camera start/stop, 30 s real highway clip (needs `CAMERA_TEST_IMAGE`; no photo is kept in the repo) | all passed: 1 alert when closing, 0 otherwise |

Rebuild the data and results:

```bash
python -m ridesaathi.crash.model
```

```bash
python -m ridesaathi.nearmiss.evaluate
```

```bash
python -m ridesaathi.export_app
```

```bash
node docs/deck/export.mjs
```

## Results (all simulated)

### Near-miss engine: found in days, not years

Synthetic 10x10-block city with 10 planted unmarked-crossing points; 150 simulated fleet vehicles, 1 Hz GPS (about 9,000 km a week). The engine never sees where the points are.

| Data collected | Planted spots found | Hotspots that are real |
|---|---|---|
| 3 days | 50% | 83% |
| 7 days | **100%** | 100% |
| 28 days | 100% | 91% |
| Held-out cities (never used for any choice), 7 / 14 days | 70-100% / 90-100% | 91-100% |
| Smaller fleet (50 vehicles), 28 days | 90% | 100% |

The 3-year blackspot rule, with assumed crash rates at the same spots, identifies **42%** of them after 3 years, after about **34 serious crashes** there. Plot: `outputs/nearmiss_eval.png`. Method: hard braking per vehicle that passes, compared with what is normal for that kind of spot (mid-block, junction, or a place where vehicles stop anyway), with empirical-Bayes shrinkage so a spot with little data is not over-flagged. Details: `docs/architecture.md`.

### Crash detection

Random forest on 9 motion features, trained on simulated traces; threshold chosen on a validation set (99% recall target). 2,000 test traces per set.

| Test set | Crashes caught | False alarms | Simple rule: caught |
|---|---|---|---|
| Same kinds of roads as training | 99.8% | 0.07% | 52% |
| Rough roads | 99.8% | 0.9% | 55% |
| Stress: very rough roads (harder than training) | 100% | 10.5% | 49% |
| Stress: loose phone mount (not in training) | 99.8% | 18.6% | 54% |

A loose mount is the worst case found: the phone slipping in its holder after a pothole looks like a fall. The answer is a locking mount and a warning when the phone's tilt shifts during a ride. Full write-up: `docs/crash_model.md`. Check on real recordings: `docs/real_data_check.md`.

### Check on real riding (no crashes in it)

The crash model was run, untuned, on about 4.8 hours (about 100 km) of public real two-wheeler recordings from Indonesia and Poland, plus 1.9 hours of car driving. Details and licences: `docs/real_data_check.md`.

| | Hits above 2.5 g | False "Are you okay?" checks | Per hour |
|---|---|---|---|
| Two-wheeler riding, all | 408 | 29 | **6.1** (95% CI 4.1-8.7) |
| Cars | 1 | 0 | 0 |

So the current threshold (0.31, chosen on simulated data for 99% recall) is too eager on real roads: 28 of the 29 false checks scored 0.31-0.41. At 0.40 the same data gives 0.6 per hour, at a simulated recall of 99.2%. We have **not** changed the threshold on this data (it is our only real test set). Each false check costs the rider one "I'm okay", and no SOS goes out unless the rider stays silent for 20 s. No real crash recordings were reachable, so real crash recall is not measured yet.

### Camera on real night footage (one clip, no accuracy claim)

We ran the app's own camera code, with default settings, over one real handlebar-camera recording at night (5 min 28 s on a busy street). It raised 6 alerts; by eye, none is a clear closing hazard. Five were parked or kerb-side motorbikes or people at the roadside, and one was a shadow. The alerter never paused, even on the dark stretches, and auto-rickshaws are not detected. This is the most useful finding so far: parked vehicles and lane width need fixing before any pilot. Details, timestamps and the 10 demo moments: `docs/demo_clips.md`. Rebuild with `tools/`.

### Speed

| Step | Time |
|---|---|
| "Are you okay?" starts after an impact | **about 2 s** (early check), confirmed by the full model at 4.6 s |
| One crash decision on the phone (features + forest, JS) | 0.014 ms (Node 22 on this machine) |
| Rider app first render / crash model ready | 140 ms / 194 ms (headless Chromium, localhost) |
| SOS POST to the inbox page (server-sent event) | 1.6 ms median (localhost) |
| Re-score the city near-miss map | about 20 ms |
| Camera detector per frame | 611 ms median in headless Chromium with a software GPU (not a phone; phone speed to be measured on the demo phone) |

The early check is a second, faster model that decides 2.0 s after the impact; the SOS still needs the full model's confirmation, so it cannot send more false SOS than before. Study: `outputs/latency_study.png`.

### Dead-zone relay (Monte Carlo, assumptions in `ridesaathi/relay/sim.py`)

Share of SOS messages delivered within 30 minutes:

| Vehicles per hour each way | 0.5% have app | 1% | 2% | 5% | 10% |
|---|---|---|---|---|---|
| 60 (quiet rural road) | 17% | 31% | 52% | 84% | 97% |
| 300 | 60% | 84% | 97% | 100% | 100% |
| 1,000 (busy highway) | 95% | 100% | 100% | 100% | 100% |

On a quiet road with few app users, delivery can take over an hour.

### Hospital choice (SAMPLE data)

For a high-severity crash it prefers a level 1-2 trauma centre with 24x7 CT if that adds no more than 20 minutes over the nearest hospital; otherwise the nearest, flagged "transfer needed". The hospital list is made up.

## Layout

| Path | What it is |
|---|---|
| `app/index.html`, `app/js/` | Rider web app (PWA): ride monitor, camera alert, rider check, offline relay, dispatch, near-miss map, settings; light and dark |
| `app/js/engine/` | On-phone engines in plain JS, ports of the Python: crash features + forest + early check, TTC, router, SOS packet, hard brakes, nudges |
| `app/js/camera.js`, `app/vendor/` | On-device vehicle detection (TensorFlow.js + COCO-SSD lite, Apache-2.0), tracker, TTC alerts |
| `app/city.html`, `app/inbox.html` | City near-miss dashboard; SOS test inbox |
| `ridesaathi/server.py` | Pilot server, Python standard library: static app, `/api/sos`, `/api/rides`, `/api/hotspots`, `/api/stream` |
| `ridesaathi/nearmiss/` | Near-miss engine, fleet simulator, blackspot baseline, evaluation |
| `ridesaathi/crash/` | Crash simulator, features, model, latency study, real-data check |
| `ridesaathi/hazard/`, `relay/`, `routing/`, `voice/`, `fusion.py` | TTC, SOS packet + relay model, hospital router, voice prompts, state machine |
| `ridesaathi/export_app.py` | Exports the models and demo data the app uses |
| `tools/` | Replays a real video through the app's camera code and cuts annotated demo clips; renders the pitch video and its sound |
| `docs/video/` | The three.js pitch video: page, narration, clip frames, and the rendered MP4 |
| `docs/` | Write-up, architecture, crash model, camera, real-data check, pitch deck (`docs/deck/`), demo script, judge Q&A |

## Where it fails

| Situation | What happens | What we do about it |
|---|---|---|
| Night, rain, glare, dirty lens | Camera detection becomes unreliable | Camera alerts pause and say so; crash detection does not use the camera |
| Loose phone mount, very rough roads | More false crash alarms (18.6%, 10.5% in stress tests) | Early check is withdrawn if the full model disagrees; 20 s voice cancel; locking mount |
| Real roads (untuned check) | About 6 false voice checks per hour of riding at today's threshold | Choose the threshold with pilot data; add a speed gate for phone handling; 20 s cancel means no false SOS |
| Phone in a bag or pocket | Motion signals differ from training | Needs real data; app asks for mount use |
| Rider alone, no signal, quiet road | Relay may take over an hour | Shown honestly; SOS sends as soon as anyone passes or signal returns |
| Bluetooth relay in a browser | Browsers cannot advertise over BLE | Web app queues and sends when signal returns; the native wrap adds BLE relay |
| Phone destroyed or thrown far away | No SOS | Optional helmet pod with its own sensor is a pilot item |
| Forged SOS packets | A false dispatch | Not handled yet: packets need signing and a gateway check |
| Near-miss map on a real city | Simulated city only so far; real streets and fleets differ | Engine runs on any telemetry CSV; pilot with one fleet |
| Wrong hospital data | Wrong suggestion | List must be checked with hospitals; it is only a suggestion |

## Cost

The rider app costs a rider nothing beyond a phone mount (approximate, a few hundred rupees). A Bluetooth helmet headset (approximate, from ₹1,500) and a dashcam are optional. The near-miss engine runs on telemetry fleets already collect, on one small server. All prices are estimates to be confirmed.

## Pilot plan (four weeks after shortlisting)

1. Week 1: one fleet shares GPS logs for one ward; map no-signal stretches on one rural corridor; confirm trauma capability with the hospitals on it.
2. Weeks 2-3: 20 to 30 riders use the app; log false crash alarms per 100 km, cancels and hazard alerts per hour; walk the top near-miss hotspots with the city's engineers.
3. Week 3: staged SOS drops in no-signal stretches; measure delivery times.
4. Week 4: report every figure, including failures.

No real 108 call is placed in the pilot. SOS messages go to a test inbox the team controls.

## Data, tools and licences

| Item | Source | Licence |
|---|---|---|
| Motion traces, fleet telemetry, city | Simulated in this repo | MIT (this repo) |
| Hospital list | Made up (`data/sample/hospitals_SAMPLE.csv`) | MIT (this repo) |
| Real motion recordings (check only) | See `docs/real_data_check.md` | Per dataset, listed there |
| TensorFlow.js, COCO-SSD | npm / Google storage, vendored in `app/vendor/` | Apache-2.0 |
| Fonts: Oswald, Inter, IBM Plex Mono, Noto Sans Devanagari | Google Fonts, bundled in `app/fonts/` | SIL Open Font License 1.1 |
| numpy, scipy, scikit-learn, matplotlib, joblib, pytest | PyPI | BSD / PSF-style |
| Voice prompt WAVs | Generated with espeak-ng (a tool we run) | espeak-ng GPL-3.0, not bundled |
| Road statistics | IIT Madras hackathon page (MoRTH 2024); Sangli study PMC11896012 | Cited |

## Team

| Name | Role |
|---|---|
| Apoorv | Lead, Integration ,API |
| Ratujeet |Demo, Footage , Presentation|
|Sharan |Connections ,Code|
|Adamya |Testing, Evaluation|

## Licence

MIT, see `LICENSE`.
