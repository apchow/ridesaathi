# RideSaathi: before, during and after a two-wheeler crash

A personal project by Apoorv Chowdhary.

RideSaathi is a phone web app for two-wheeler riders, built mobile-first so it can be wrapped as a native app, plus a near-miss engine for cities:

- **Before a crash.** The near-miss engine finds dangerous spots, such as unmarked pedestrian crossings, from the hard braking already present in fleet GPS. It does this weeks after data starts flowing, instead of after years of fatal crashes. Riders hear a speed nudge when they approach a hotspot; city engineers get a dashboard with suggested fixes.
- **During.** The phone camera runs an on-device vehicle detector and says "Vehicle closing ahead" when time to contact drops under 2 s.
- **After.** The phone's motion sensors tell a fall from a pothole. The helmet asks "Are you okay?" in Hindi or English. If nobody answers, a 32-byte SOS goes out; with no signal, it waits on the phone (and, in the native app, relays through passing riders' phones). It suggests a hospital that can treat trauma, not just the nearest clinic.

It **assists** riders, responders and cities. It does not replace 108 or 112.

> **Read this first.** Most result numbers here come from **simulated** data or stated assumptions, and are labelled so. The real-data numbers are: crash false alarms on 4.8 hours of public real two-wheeler riding (no crashes in it), and camera replays of real road video. None of it is field accuracy, and real crash recall is not measured. The roadmap says what it would take to get real figures.

| Rider app (day) | Rider app (night) |
|---|---|
| ![Rider app, day](docs/screenshots/all_light.png) | ![Rider app, night](docs/screenshots/all_dark.png) |

| City near-miss dashboard | SOS test inbox |
|---|---|
| ![City dashboard](docs/screenshots/city_light.png) | ![SOS inbox](docs/screenshots/inbox_dark.png) |

## The problem

- Two-wheeler riders were **46.2%** of India's road deaths in 2024, and **70.8%** of road deaths were on rural roads (MoRTH figures, as quoted on the [IIT Madras CoERS road safety page](https://coers.iitm.ac.in/road-safety-hackathon-2027/)).
- In a Sangli, Maharashtra study, only **20.6%** of crash victims reached hospital within the first hour. Delay came from transport (33%), money (30.5%) and not knowing where to go (14.6%) (PMC11896012).
- A spot becomes an official blackspot only after serious crashes pile up over 3 years (MoRTH definition: about 500 m with 5 fatal or grievous crashes, or 10 deaths, in 3 calendar years). Meanwhile the GPS of buses, autos, cabs and delivery bikes already shows where vehicles brake hard for people crossing.

## How it works

1. **Sense.** The phone samples its motion sensors at 100 Hz and GPS; an optional dashcam (or the phone camera) gives vehicle boxes from an on-device detector.
2. **Decide on the phone.** `crash/features.py` turns each 8 s window into nine features and `crash/model.py` (random forest) scores it; `hazard/ttc.py` turns growing boxes into time-to-collision and rate-limits alerts.
3. **Ask the rider.** In the Python engine, `fusion.py` records simulated prompt and delivery events in a timeline log (using prompt strings/WAVs from `voice/prompts.py`) with a 20 s cancel window; the browser rider app (`app/`) plays the live check UI, while native Bluetooth headset I/O is proposed for the wrapped mobile build.
4. **Send.** With signal, the SOS goes to contacts and a dispatcher (`app/` posts to `/api/sos`). Without signal, the web app queues locally until signal returns, while `relay/sim.py` simulates store-and-forward Bluetooth relay across passing app phones (proposed for the native wrapper).
5. **Suggest a hospital.** For **high-severity** crashes, `routing/router.py` prefers a level 1-2 trauma-capable hospital if it is within 20 extra minutes of the nearest hospital; for lower severities, `choose()` picks the nearest hospital with a blood bank.

## Run it

Tested with Python 3.13 and Node 22 on Linux, CPU only.

```bash
pip install -r requirements.txt
python -m ridesaathi.crash.model      # train + evaluate the crash model
python -m ridesaathi.relay.sim        # dead-zone relay sweep
python -m ridesaathi.routing.router   # hospital choice for a sample location
python -m ridesaathi.voice.prompts    # rebuild helmet prompts as WAV (needs espeak-ng)
python demo.py                        # end-to-end simulated timelines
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
| `pytest` | crash model, near-miss engine, server API, packet, relay, router, export | 67 passed |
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

## Results (mostly simulated; real-data checks are marked)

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

Random forest on 9 motion features. It is trained on simulated crash and non-crash traces only. No real recording is in training, so every real ride below is unseen test data. The threshold (0.31) is chosen on a simulated validation set for 99% recall. 2,000 simulated test traces per set.

| Simulated test set | Crashes caught | False alarms | Simple rule: caught |
|---|---|---|---|
| Same kinds of roads as training | 99.8% | 0.07% | 52% |
| Rough roads | 99.8% | 0.9% | 55% |
| Stress: very rough roads (harder than training) | 100% | 10.5% | 49% |
| Stress: loose phone mount (not in training) | 99.8% | 18.6% | 54% |

A loose mount is the worst case found: the phone slipping in its holder after a pothole looks like a fall. The answer is a locking mount and a warning when the phone's tilt shifts during a ride. Full write-up: `docs/crash_model.md`. Check on real recordings: `docs/real_data_check.md`.

### Check on real riding (no crashes in it)

About 4.8 hours (100 km) of public real two-wheeler recordings from Indonesia and Poland, plus 1.9 hours of car driving. None of it is used in training. A "voice check" is any "Are you okay?" the rider hears: from the early check at 2 s or the full model at 4.5 s. Details and licences: `docs/real_data_check.md`.

| Two-wheeler riding | Hours | Hits above 2.5 g | Voice checks (per hour) | Would reach the SOS countdown |
|---|---|---|---|---|
| Indonesia, handlebar / pocket / not stated | 4.6 | 362 | 60 (13.0) | 17 |
| Poland, asphalt and cobblestones | 0.15 | 46 | 20 (133) | 12 |
| **All two-wheeler** | **4.8** | **408** | **80 (16.8, 95% CI 13.3-20.8)** | **29** |
| Cars | 1.9 | 1 | 0 | 0 |

About 17 "Are you okay?" checks an hour is the honest figure for a model that has never seen real riding. An earlier version that also trained on the Indonesian rides got this down to about 5 an hour, but that dataset has no licence file, so we took it out. Licensed real no-crash riding (for example from a pilot fleet) is the next fix. Fast riding on cobblestones in Poland is the worst case: 20 checks in 9 minutes. Each check costs the rider one "I'm okay"; no SOS goes out unless the rider stays silent for 20 s. No real crash recordings were reachable, so real crash recall is not measured yet.

### Camera on real night footage (one clip, no accuracy claim)

We ran the app's own camera code, with default settings, over one real handlebar-camera recording at night (5 min 28 s on a busy street). It raised 6 alerts; by eye, none is a clear closing hazard. Five were parked or kerb-side motorbikes or people at the roadside, and one was a shadow. The alerter never paused, even on the dark stretches (this run predates the new "too dark" pause below), and auto-rickshaws are not detected. This is the most useful finding so far: parked vehicles and lane width need fixing before any pilot. Details, timestamps and the 10 demo moments: `docs/demo_clips.md`. Rebuild with `tools/`.

### Camera on real daytime road video (4 clips, 2 minutes)

The same camera code, replayed in Node over four public car dashcam clips (MIT, © Udacity; highway, country road, shade and glare): vehicles detected in 299 of 623 frames, **0 alerts, 0 pauses**. No near-miss happens in these clips, so this shows the alert stays quiet in normal traffic, not that it catches a hazard. The camera now also pauses when the picture is too dark (brightness below 30 for 2 s); it paused correctly on a darkened copy and never on the daytime clips, but it is not yet tuned on real night video. Details: `docs/camera.md`, `outputs/camera_real_clips.json`.

### Speed

| Step | Time |
|---|---|
| "Are you okay?" starts after an impact | **about 2 s** (early check), confirmed by the full model at 4.6 s |
| One crash decision on the phone (features + forest, JS) | 0.014 ms (Node 22 on this machine) |
| Rider app first render / crash model ready | 140 ms / 194 ms (headless Chromium, localhost) |
| SOS POST to the inbox page (server-sent event) | 1.6 ms median (localhost) |
| Re-score the city near-miss map | about 20 ms |
| Camera detector per frame | 611 ms median in headless Chromium with a software GPU (not a phone; phone speed to be measured on the demo phone) |

The early check is a second, faster model that decides 2.0 s after the impact; the SOS still needs the full model's confirmation, so it cannot send more false SOS than before. It can start more voice checks, though, and the real-ride table above counts them. Study: `outputs/latency_study.png`.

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
| `tools/` | Replays a real video through the app's camera code and cuts annotated demo clips |
| `docs/` | Architecture, crash model, camera, real-data check, real-footage findings, internal API contracts, screenshots |

## Where it fails

| Situation | What happens | What we do about it |
|---|---|---|
| Night, rain, glare, dirty lens | Camera detection becomes unreliable; on our one real night clip, 6 alerts and all were false | Camera alerts pause when the picture is too dark or the detector is unsure, and say so; crash detection does not use the camera. The dark pause is checked on a darkened clip, not yet tuned on real night video |
| Loose phone mount, very rough roads | More false crash alarms (18.6% and 10.5% in simulated stress tests) | Early check is withdrawn if the full model disagrees; 20 s voice cancel; locking mount |
| Real roads | 16.8 "Are you okay?" checks per hour on 4.8 h of real riding the model never saw (13 on Indonesian rides; far more on fast cobblestone riding) | Train on licensed real no-crash riding from the pilot; 20 s cancel means no false SOS |
| Phone in a bag or pocket | Motion signals differ from training | Needs real data; app asks for mount use |
| Rider alone, no signal, quiet road | Relay may take over an hour | Shown honestly; SOS sends as soon as anyone passes or signal returns |
| Bluetooth relay in a browser | Browsers cannot advertise over BLE | Web app queues and sends when signal returns; the native wrap adds BLE relay |
| Phone destroyed or thrown far away | No SOS | Optional helmet pod with its own sensor is a pilot item |
| Forged SOS packets | A false dispatch | Not handled yet: packets need signing and a gateway check |
| Near-miss map on a real city | Simulated city only so far; real streets and fleets differ | Engine runs on any telemetry CSV; pilot with one fleet |
| Wrong hospital data | Wrong suggestion | List must be checked with hospitals; it is only a suggestion |

## Cost

The rider app costs a rider nothing beyond a phone mount (approximate, a few hundred rupees). A Bluetooth helmet headset (approximate, from ₹1,500) and a dashcam are optional. The near-miss engine runs on telemetry fleets already collect, on one small server. All prices are estimates to be confirmed.

## Roadmap

Not built yet, roughly in order:

1. **Real data.** Train on licensed real no-crash riding and measure false checks per 100 km; check crash recall with staged falls. Real crash recall is unmeasured today.
2. **Camera.** Label a real clip set, ignore vehicles that do not close on the rider, steady boxes against handlebar wobble, tune the dark pause on real night video, add an auto-rickshaw class.
3. **Native wrapper.** Bluetooth relay between phones and headset input/output.
4. **Safety of SOS.** Sign packets and check them at a gateway; add a consent screen and retention policy for ride data.
5. **Hospitals and dispatch.** Replace the made-up list with one checked with hospitals; integrate with a real emergency gateway only with the authority's approval.
6. **Pilot.** One fleet's GPS logs for one ward, then 20 to 30 riders, with every figure reported, failures included.

No real 108 or 112 call is placed; SOS messages go to a local test inbox.

## Data, tools and licences

| Item | Source | Licence |
|---|---|---|
| Motion traces, fleet telemetry, city | Simulated in this repo | MIT (this repo) |
| Hospital list | Made up (`data/sample/hospitals_SAMPLE.csv`) | MIT (this repo) |
| Real motion recordings (test only; none used in training) | See `data/real/README.md` | Per dataset, listed there; the Indonesian set has no licence file |
| TensorFlow.js, COCO-SSD | npm / Google storage, vendored in `app/vendor/` | Apache-2.0 |
| Fonts: Oswald, Inter, IBM Plex Mono, Noto Sans Devanagari | Google Fonts, bundled in `app/fonts/` | SIL Open Font License 1.1 |
| numpy, scipy, scikit-learn, matplotlib, joblib, pytest | PyPI | BSD / PSF-style |
| Voice prompt WAVs | Generated with espeak-ng (a tool we run) | espeak-ng GPL-3.0, not bundled |
| Road statistics | MoRTH 2024, as quoted on the IIT Madras CoERS road safety page; Sangli study PMC11896012 | Cited |

## Licence

MIT, see `LICENSE`.
