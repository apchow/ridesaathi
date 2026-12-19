# RideSaathi: a phone-based crash and hazard assist for two-wheeler riders

Entry for the IIT Madras Road Safety Hackathon 2027, **Theme 03: Emergency Care that Saves Crash Victims**.

RideSaathi turns a rider's own phone into the hub of a small safety kit: a dashcam (or the phone camera), the phone's motion sensors and GPS, and a Bluetooth helmet headset. Every decision is made on the phone. The network is used only to deliver an SOS.

It **assists** riders and responders. It does not prevent crashes, and it does not replace 108 or 112.

> **Read this first.** Every number in this repository comes from **simulated** data or from stated assumptions. None of it is field accuracy. The pilot plan below is how we would get real figures.

## Demo and pitch

| What | Where |
|---|---|
| Demo video (1:54) | [`docs/RideSaathi_demo.mp4`](docs/RideSaathi_demo.mp4) · public link: _add YouTube/Drive link_ |
| Pitch deck (10 slides) | [`docs/RideSaathi_deck.pdf`](docs/RideSaathi_deck.pdf) ([pptx](docs/RideSaathi_deck.pptx)) |
| Idea submission text | [`docs/idea_submission.md`](docs/idea_submission.md) |

The video and deck are rebuilt from this repository by `python docs/make_video.py` (needs ffmpeg) and `python docs/make_deck.py` (needs `pip install python-pptx`). Everything on screen in the video is real output of `demo.py`, the crash model and the router, plus the helmet prompts in `outputs/voice/`.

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

## How it works

1. **Sense.** The phone samples its motion sensors at 100 Hz and GPS; an optional dashcam (or the phone camera) gives vehicle boxes from any detector.
2. **Decide on the phone.** `crash/features.py` turns each 8 s window into nine features and `crash/model.py` (random forest) scores it; `hazard/ttc.py` turns growing boxes into time-to-collision and rate-limits alerts.
3. **Ask the rider.** `fusion.py` plays the voice check through the helmet (`voice/prompts.py`) and waits 20 s for a voice or button cancel.
4. **Send.** With signal, the SOS goes to contacts and a dispatcher. Without, it is advertised over Bluetooth and carried out by the next passing phone with the app (`relay/sim.py` models this).
5. **Suggest a hospital.** `routing/router.py` picks a trauma-capable hospital if it is within 20 extra minutes of the nearest one.

## Quick start

Tested with Python 3.13 on Linux, CPU only, no GPU. All six commands together take about 10 seconds.

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -m ridesaathi.crash.model      # train + evaluate the crash model
python -m ridesaathi.relay.sim        # dead-zone relay sweep
python -m ridesaathi.routing.router   # hospital choice for a sample location
python -m ridesaathi.voice.prompts    # rebuild helmet prompts as WAV (needs espeak-ng; ready-made in outputs/voice/)
python demo.py                        # end-to-end timelines used in the video
pytest -q                             # 12 tests (pytest.ini puts the repo root on the path)
```

Everything shown in the demo video is produced by `demo.py` and the commands above.

## Layout

| Path | What it is |
|---|---|
| `ridesaathi/crash/simulate.py` | Simulated 8 s, 100 Hz motion traces for 10 kinds of event, including hard cases |
| `ridesaathi/crash/features.py` | Nine features: peak g, rotation, time above 2.5 g, tilt change, stillness after, speed before/after, jerk |
| `ridesaathi/crash/model.py` | Random forest vs a simple rule baseline; held-out and stress tests |
| `ridesaathi/crash/load_csv.py` | Loads a real recording (CSV) into the same format |
| `ridesaathi/hazard/ttc.py` | Time-to-collision from how fast a vehicle's box grows; rate limits; pause in low confidence; detections CSV loader |
| `ridesaathi/voice/prompts.py` | Hindi and English helmet prompts (5 each); WAVs in `outputs/voice/` |
| `ridesaathi/relay/sim.py` | Monte Carlo of store-and-forward SOS in no-signal stretches |
| `ridesaathi/routing/router.py` | Trauma-aware hospital choice on a SAMPLE list |
| `ridesaathi/fusion.py` | The phone hub's state machine |
| `demo.py` | Three end-to-end scenarios |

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

## Where it fails

| Situation | What happens | What we do about it |
|---|---|---|
| Night, rain, glare, dirty lens | Camera detection becomes unreliable | Camera alerts pause and say so; crash detection does not use the camera |
| Rough rural roads | More false crash alarms (see stress test) | The 20 s voice cancel; pilot measures alarms per 100 km |
| Phone in a bag or pocket, not on the mount | Motion signals differ from training | Needs real data; app asks for mount use |
| Rider unconscious and alone, no signal, quiet road | Relay may take over an hour | Shows the limit honestly; SOS still sends as soon as anyone passes |
| Phone destroyed or thrown far away | No SOS | Optional helmet pod with its own sensor is a pilot item |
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
| Road statistics | IIT Madras hackathon page (MoRTH 2024 figures); Sangli study PMC11896012 | Cited, not redistributed |

## Team

Fill one row per member. Check the event's team-size limit before submitting (the 2025 edition allowed teams of at most 2; the 2027 limit is not confirmed here).

| Name | Role in RideSaathi | Institution / organisation | Year or job | Contact (email) |
|---|---|---|---|---|
| _to fill_ | _e.g. crash model and data_ | _to fill_ | _to fill_ | _to fill_ |
| _to fill_ | _e.g. app, voice prompts and demo_ | _to fill_ | _to fill_ | _to fill_ |
| _to fill_ | _e.g. relay, routing and pilot plan_ | _to fill_ | _to fill_ | _to fill_ |
| _to fill_ | _e.g. deck, video and hospital outreach_ | _to fill_ | _to fill_ | _to fill_ |

Delete rows you do not need.

## Licence

MIT, see `LICENSE`.
