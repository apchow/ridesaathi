# RideSaathi: a phone-based crash and hazard assist for two-wheeler riders

Entry for the IIT Madras Road Safety Hackathon 2027, **Theme 3: Emergency care for crash victims**.

RideSaathi turns a rider's own phone into the hub of a small safety kit: a dashcam (or the phone camera), the phone's motion sensors and GPS, and a Bluetooth helmet headset. Every decision is made on the phone. The network is used only to deliver an SOS.

It **assists** riders and responders. It does not prevent crashes, and it does not replace 108 or 112.

> **Read this first.** Every number in this repository comes from **simulated** data or from stated assumptions. None of it is field accuracy. The pilot plan below is how we would get real figures.

## The problem

- Two-wheeler riders were **46.2%** of India's road deaths in 2024, and **70.8%** of road deaths were on rural roads (figures quoted on the hackathon page, from MoRTH).
- In a study in Sangli, Maharashtra, only **20.6%** of crash victims reached hospital within the first hour. The main causes of delay were transport (33%), money (30.5%) and not knowing where to go (14.6%) (PMC11896012).
- A rider who falls alone on a rural stretch at night, especially where there is no mobile signal, may not be found for a long time.

## What it does

1. **Crash check on the phone.** A model reads the phone's motion sensors and tells a fall or collision apart from a pothole, speed breaker, hard brake or a dropped phone.
2. **"Are you okay?" in the helmet**, in Hindi or English. The rider has 20 seconds to cancel by voice or the headset button.
3. **SOS bundle**: location, time, severity, the last 10 s of dashcam video and a suggested hospital.
4. **No signal? Relay it.** The phone advertises the SOS over Bluetooth. Any passing vehicle with the app picks it up and sends it as soon as that phone reaches signal.
5. **Send to a hospital that can treat trauma**, not just the nearest clinic, as a suggestion to the dispatcher.
6. **Hazard alerts while riding**: a short voice alert when a vehicle ahead is closing in under 2 s. Alerts are rare on purpose, and pause when the camera cannot see well.

## Quick start

Tested with Python 3.13 on Linux, CPU only, no GPU. All the commands together take about 15 seconds.

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -m ridesaathi.crash.model      # train + evaluate the crash model
python -m ridesaathi.relay.sim        # dead-zone relay sweep
python -m ridesaathi.routing.router   # hospital choice for a sample location
python -m ridesaathi.voice.prompts    # helmet prompts as WAV (needs espeak-ng)
python -m ridesaathi.relay.packet     # encode a 32-byte SOS packet and its SMS text
python -m ridesaathi.crash.classify_csv data/sample/ride_SAMPLE.csv   # run the model over a whole ride
python demo.py                        # end-to-end timelines used in the video
pytest -q                             # 19 tests
```

Everything shown in the demo video is produced by `demo.py` and the commands above. The same commands run on every push in GitHub Actions (`.github/workflows/tests.yml`).

**Documents:** [submission write-up](docs/writeup.md) · [architecture and SOS packet format](docs/architecture.md) · [deck outline](docs/deck_outline.md) · [demo video script](docs/demo_script.md) · [phone screen mockups](docs/mockups/png/all_screens.png) (design only; open `docs/mockups/index.html` in a browser)

**Try it on your own ride:** record the phone's accelerometer and gyroscope (any sensor-logger app that exports CSV), then run `python -m ridesaathi.crash.classify_csv your.csv --columns ax=accX,ay=accY,az=accZ,gx=gyroX,gy=gyroY,gz=gyroZ` with your column names. Acceleration must be in g and rotation in deg/s (see `ridesaathi/crash/load_csv.py`).

## Layout

| Path | What it is |
|---|---|
| `ridesaathi/crash/simulate.py` | Simulated 8 s, 100 Hz motion traces for 10 kinds of event, including hard cases |
| `ridesaathi/crash/features.py` | Nine features: peak g, rotation, time above 2.5 g, tilt change, stillness after, speed before/after, jerk |
| `ridesaathi/crash/model.py` | Random forest vs a simple rule baseline; held-out and stress tests |
| `ridesaathi/crash/load_csv.py` | Loads a real recording (CSV) into the same format |
| `ridesaathi/crash/classify_csv.py` | Runs the model over a whole recording, one result per hit above 2.5 g |
| `ridesaathi/hazard/ttc.py` | Time-to-collision from how fast a vehicle's box grows; rate limits; pause in low confidence; detections CSV loader |
| `ridesaathi/voice/prompts.py` | Hindi and English helmet prompts |
| `ridesaathi/relay/packet.py` | 32-byte SOS packet for Bluetooth LE, SMS text, relay inbox (de-duplication, hop limit) |
| `ridesaathi/relay/sim.py` | Monte Carlo of store-and-forward SOS in no-signal stretches |
| `ridesaathi/routing/router.py` | Trauma-aware hospital choice on a SAMPLE list |
| `ridesaathi/fusion.py` | The phone hub's state machine |
| `demo.py` | Three end-to-end scenarios |
| `data/sample/ride_SAMPLE.csv` | A 24 s simulated ride (pothole, speed breaker, fall) in the CSV format |

## Results (simulated)

### Crash detection

Trained on simulated traces (400 per class), tested on 2,000 new ones. A crash alert starts the 20 s voice check, so a false alarm costs the rider a "cancel", not an ambulance.

| Test set | Model: crashes caught | Model: false alarms | Rule baseline: caught | Rule: false alarms |
|---|---|---|---|---|
| Held-out, same road roughness | 99.8% | 0.1% | 53% | 0% |
| Stress: rougher roads than in training | 100% | 7.5% | 55% | 0% |

What this shows and what it does not:

- The rule baseline (peak above 3 g, tilt above 35°, still afterwards, moving before) misses most crashes where the bike stays upright (it catches 16.5%). The model catches them.
- On rougher roads than it was trained on, the model's false alarms rise sharply for **a pothole followed by a stop (23%)** and **a parked bike tipping over (25.5%)**. These look like crashes to the sensors. On real roads we expect this to be worse, not better.
- The simulated traces are cleaner than real data. These figures are an upper bound on what the approach can do, not a claim about the field.

### Dashcam hazard alert (synthetic boxes)

| Scenario | Result |
|---|---|
| Car ahead closing at about 29 km/h | One alert at TTC 1.9 s |
| Car ahead at steady distance | No alert |
| Car closing in the next lane | No alert (lateral offset is measured in metres, not pixels) |
| Night: detector confidence low | No alert; "camera alerts paused" once |

No object detector is bundled. `ttc.py` reads any detector's boxes from a CSV (`t,track_id,x1,y1,x2,y2,score`). It has not yet been run on a real clip.

### Dead-zone relay (Monte Carlo, assumptions in `relay/sim.py`)

Share of SOS messages delivered within 30 minutes:

| Vehicles per hour each way | 0.5% have app | 1% | 2% | 5% | 10% |
|---|---|---|---|---|---|
| 60 (quiet rural road) | 17% | 31% | 52% | 84% | 97% |
| 300 | 60% | 84% | 97% | 100% | 100% |
| 1,000 (busy highway) | 95% | 100% | 100% | 100% | 100% |

The relay helps most on busy roads, which are also where a passer-by is most likely to stop and call for help. On a quiet road with few app users, delivery can take over an hour. Plot: `outputs/relay_sweep.png`.

### Hospital choice (SAMPLE data)

For a high-severity crash at the sample point, the router picks a level-2 trauma centre with 24x7 CT at about 24 minutes, over the nearest health centre at about 13 minutes. It goes to a trauma centre only if the extra time is 20 minutes or less; otherwise it picks the nearest hospital and flags that a transfer is needed. The hospital list is made up.

### Whole-ride check (simulated sample ride)

`classify_csv` on `data/sample/ride_SAMPLE.csv` finds three hits above 2.5 g. The pothole (5.1 g) and the speed breaker (5.5 g) score 0.0 and 0.005; the fall (7.9 g) scores 1.0 and is the only one that starts the voice check.

### SOS packet

32 bytes: message id, time, location, severity, flags, suggested hospital, hop count, battery and a CRC. That fits a Bluetooth LE extended advertisement (255 bytes) but not a legacy one (31 bytes). Packets are **not signed**, so anyone could forge one; a real deployment needs per-install keys checked at the gateway. Layout: `docs/architecture.md`.

## Where it fails

| Situation | What happens | What we do about it |
|---|---|---|
| Night, rain, glare, dirty lens | Camera detection becomes unreliable | Camera alerts pause and say so; crash detection does not use the camera |
| Rough rural roads | More false crash alarms (see stress test) | The 20 s voice cancel; pilot measures alarms per 100 km |
| Phone in a bag or pocket, not on the mount | Motion signals differ from training | Needs real data; app asks for mount use |
| Rider unconscious and alone, no signal, quiet road | Relay may take over an hour | Shows the limit honestly; SOS still sends as soon as anyone passes |
| Phone destroyed or thrown far away | No SOS | Optional helmet pod with its own sensor is a pilot item |
| Forged SOS packets | A false dispatch | Not handled yet: packets need signing and a gateway check |
| Wrong hospital data | Wrong suggestion | Hospital list must be checked with hospitals; it is only a suggestion to the dispatcher |
| Battery | Camera + GPS drain the phone | Camera is optional; crash detection alone uses little power (to be measured) |

## Cost

The base version costs a rider nothing beyond a phone mount (approximate, a few hundred rupees). A Bluetooth helmet headset (approximate, from ₹1,500) and a Wi-Fi dashcam are optional, and many riders already own them. The pilot helmet pod (ESP32 board, motion sensor, battery) is approximately under ₹1,000 in parts. All prices are estimates to be confirmed with shop quotes. Detection needs no server.

## Pilot plan (four weeks after shortlisting)

1. Week 1: map no-signal stretches on one rural corridor; confirm trauma capability with the hospitals on it.
2. Weeks 2-3: 20 to 30 riders use the app; log false crash alarms per 100 km, cancels, and hazard alerts per hour.
3. Week 3: staged SOS drops in no-signal stretches; measure time until a passing app phone carries the SOS to signal.
4. Week 4: report every figure, including failures.

No real 108 call is placed in the pilot. SOS messages go to a test inbox the team controls.

## Data, tools and licences

| Item | Source | Licence |
|---|---|---|
| Motion traces | Simulated in this repo | MIT (this repo) |
| Hospital list | Made up for the demo (`data/sample/hospitals_SAMPLE.csv`) | MIT (this repo) |
| Real motion data (next step) | JIIT New Delhi two-wheeler accelerometer traces, IEEE DataPort | CC BY 4.0; not downloaded (needs login) |
| Voice prompts | Generated with espeak-ng | espeak-ng is GPL-3.0; it is a tool we run, not bundled code |
| numpy, scikit-learn, matplotlib, joblib, pytest | PyPI | BSD / PSF-style permissive licences |
| Hindi font in the mockups | Noto Sans Devanagari, Google Fonts | SIL Open Font License 1.1 |
| Road statistics | IIT Madras hackathon page (MoRTH 2024 figures); Sangli study PMC11896012 | Cited, not redistributed |

## Team

| Name | Role |
|---|---|
| _to fill before submission_ | _to fill before submission_ |

## Licence

MIT, see `LICENSE`.
