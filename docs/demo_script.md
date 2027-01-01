# RideSaathi demo video script

Two cuts: **2 minutes** (the submission video) and **30 seconds** (a teaser or the opening of the live pitch). Everything on screen is the real app running real code on **simulated** data, and the video says so.

## Before you record

```bash
pip install -r requirements.txt
python -m ridesaathi.server            # serves the app on http://127.0.0.1:8000
```

| Window | URL | Size |
|---|---|---|
| Rider app, day | `http://127.0.0.1:8000/?demo=1&speed=2` | phone, 390 x 844 (browser device mode, or a real phone) |
| Rider app, night | same URL with the phone or browser in dark mode | 390 x 844 |
| City dashboard | `http://127.0.0.1:8000/city.html` | 1440 x 900 |
| SOS test inbox | `http://127.0.0.1:8000/inbox.html` | 1440 x 900, next to the phone |
| Deck | `docs/deck/index.html` served from the repo root, e.g. `python -m http.server 8080` then `http://127.0.0.1:8080/docs/deck/` | full screen, 16:9 |

- On a real phone, run `python -m ridesaathi.server --host 0.0.0.0 --cert cert.pem --key key.pem` (phones only give motion sensors and the camera to https pages) and open the phone's browser at the laptop's address.
- `?demo=1` replays a **simulated** ride through the same engines a live ride uses. Quiet riding between events is fast-forwarded 10x; `speed=2` makes the whole demo about 90 seconds. Record it once, end to end, then cut.
- Turn the phone's sound on: the helmet prompts are spoken (English or Hindi, set in Settings).
- The SOS goes to the **test inbox** only. Nothing is sent to 108 or 112.

What the demo ride does (times are simulated seconds into the ride, from `app/data/demo_route.json`):

| Sim time | Beat | What you see and hear |
|---|---|---|
| 0 | Ride starts | Ride monitor: speed card and system status ("Demo · simulated sensors" badge) |
| before 83 | Approaching hotspot N5 | Card: "Pedestrian conflict zone ahead"; voice: "Slow to 20. Crossing ahead." |
| 83 | Hard brake at the hotspot | Logged as a near-miss (Near-miss map tab) |
| 230 | Car closing ahead | Card: "Vehicle closing ahead", seconds to contact; voice: "Vehicle closing ahead." |
| 280 | Pothole | Nothing happens: the crash model scores it as not a crash |
| ~300 | Before the dead zone | Banner: "Signal drops in about 3 km" |
| 316 | Signal lost | "No mobile signal" |
| 387 | Fall | "Are you okay? / क्या आप ठीक हैं?" with a 20 s countdown |
| +20 s | No answer | "SOS ready, waiting for signal" (offline relay screen) |
| +7 s | Relay (simulated, compressed) | "Help is being alerted": suggested trauma centre vs nearest hospital; the SOS appears in the test inbox, marked as relayed |

## The 2-minute video

Captions are short on purpose: put them low on the screen, one at a time. **[SIM]** means the caption carries "simulated".

| Time | Shot | Voiceover | On-screen caption |
|---|---|---|---|
| 0:00–0:08 | Deck slide 1 (title, night). Slow push in on the highway strip. | "It's 11:40 at night. A rider falls on a highway stretch with no mobile signal. Nobody knows." | RideSaathi · before, during and after a crash |
| 0:08–0:16 | Deck slide 2 (two stories), the market road side. | "And on a market road, people cross where there is no crossing. That spot is listed as a blackspot only after years of crashes are counted." | Blackspot (MoRTH definition): 5 fatal or grievous crashes, or 10 deaths, in 3 years |
| 0:16–0:24 | Deck slide 3 (problem). | "Two-wheeler riders are nearly half of India's road deaths, and in one study only one victim in five reached hospital in the golden hour." | 46.2% of road deaths · 20.6% in the golden hour (MoRTH 2024; Sangli study) |
| 0:24–0:30 | Deck slide 5 (one rider, three moments). | "RideSaathi covers the rider before a crash, during it and after it, on the phone they already carry." | Before · During · After |
| 0:30–0:38 | Phone, day theme: start `?demo=1&speed=2`. Ride monitor. | "This is the real app, replaying a simulated ride. Every decision runs on the phone." | Demo ride: simulated sensors, real engines **[SIM]** |
| 0:38–0:46 | Phone: "Pedestrian conflict zone ahead" card; hear the voice. | "Before: near a spot where fleet vehicles keep braking hard, it says, in the helmet, slow to twenty." | Hotspot learned from fleet hard braking **[SIM]** |
| 0:46–0:52 | Phone: "Vehicle closing ahead". | "During: the camera sees a car closing in and speaks once." | Time to collision under 2 s, on the phone |
| 0:52–0:56 | Phone: pothole passes, nothing happens. | "A pothole. No alarm: the model knows it isn't a crash." | Pothole: no alert |
| 0:56–1:00 | Phone: "Signal drops in about 3 km", then "No mobile signal". | "Then the signal drops." | No signal |
| 1:00–1:08 | Phone: "Are you okay? / क्या आप ठीक हैं?" countdown; hear the Hindi prompt. | "After: a fall. The helmet asks, in Hindi or English: are you okay? Twenty seconds to say 'I am okay' or press the button." | 20 s to cancel by voice or headset button |
| 1:08–1:14 | Phone: "SOS ready, waiting for signal". | "No answer, and no signal. The 32-byte SOS waits, and a passing RideSaathi phone carries it out." | Relay by passing riders: native app; times simulated **[SIM]** |
| 1:14–1:22 | Split screen: phone "Help is being alerted" + inbox receiving the SOS. | "The dispatcher's screen gets the location and a hospital that can treat trauma, not just the nearest clinic." | Test inbox only; hospital list is SAMPLE data |
| 1:22–1:36 | City dashboard: map, then the ranked hotspot table, then the "Found in days, not years" chart. | "For the city: the same braking data becomes a ranked list of dangerous crossings with a suggested fix. In our simulated city it found every planted danger spot from one week of fleet GPS." | 10 of 10 spots in 7 days; blackspot rule: 42% after 3 years **[SIM]** |
| 1:36–1:46 | Deck slide 8 (crash) then slide 9 (relay heatmap, the honest-limit callout). | "On simulated rides it catches 99.8 percent of crashes. And we show where it fails: on a quiet road with few app users, the relay can take over an hour." | All results simulated; pilot measures the real ones |
| 1:46–1:54 | Deck slide 13 (cost and pilot). | "It costs a rider nothing beyond a phone mount. Next: four weeks, one corridor, 20 to 30 riders, and every number measured for real." | Four-week pilot · test inbox, no real 108 calls |
| 1:54–2:00 | Deck slide 14 (the ask). Hold. | "RideSaathi. Weeks of braking data, not years of deaths." | github.com/apchow/ridesaathi |

Notes for the edit:

- Read the numbers off the deck, not this script: the deck reads them from the result files, so it is always current. If a number on the deck changed, change the voiceover.
- Show the dark theme once: either record the phone part in night mode, or cut to the night ride monitor for one second at 0:56 ("Then the signal drops").
- Do not show a real phone number, contact or location. The demo uses SAMPLE contacts and a synthetic city.

## The 30-second version

| Time | Shot | Voiceover | Caption |
|---|---|---|---|
| 0:00–0:06 | Deck slide 1, highway strip | "A rider falls alone, at night, with no signal. Nobody knows." | RideSaathi |
| 0:06–0:12 | Phone: "Are you okay? / क्या आप ठीक हैं?" | "RideSaathi notices the fall on the phone and asks, in the helmet." | 20 s to cancel |
| 0:12–0:18 | Phone "SOS ready, waiting for signal", then the inbox receiving it | "No answer, no signal: a passing rider's phone carries the SOS out, with a hospital that can treat trauma." | Relay by passing riders **[SIM]** |
| 0:18–0:25 | City dashboard map and hotspot table | "And the same phones and fleets find dangerous crossings from hard braking, in weeks instead of years of deaths." | Found in days, not years **[SIM]** |
| 0:25–0:30 | Deck slide 14 | "RideSaathi. Before, during and after the crash." | All results simulated until the pilot |
