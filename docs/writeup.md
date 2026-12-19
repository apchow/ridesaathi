# RideSaathi: submission write-up

**IIT Madras Road Safety Hackathon 2027, Theme 3: Emergency care for crash victims**

> All figures below come from simulated data or stated assumptions. None is field accuracy. Section 7 says how we would get real figures.

## 1. Problem

Two-wheeler riders were 46.2% of India's road deaths in 2024, and 70.8% of road deaths were on rural roads (MoRTH figures, as quoted on the hackathon page). In a Sangli, Maharashtra study, only 20.6% of crash victims reached hospital within the first hour. Transport (33%), money (30.5%) and not knowing where to go (14.6%) were the main causes of delay (PMC11896012).

The case we design for: a rider who falls alone on a rural road, often at night, sometimes where there is no mobile signal. Nobody knows the crash happened, and when help comes it may go to the nearest clinic rather than one that can treat trauma.

## 2. Solution

RideSaathi turns the rider's own phone into the hub of a small safety kit: the phone's motion sensors and GPS, a Bluetooth helmet headset, and an optional dashcam. It is an **assist**: it does not prevent crashes and does not replace 108 or 112.

1. **Crash check on the phone.** A small model reads 8 s of motion data around any hit above 2.5 g and tells a fall or collision apart from a pothole, a speed breaker, hard braking or a dropped phone.
2. **"Are you okay?" in the helmet**, in Hindi or English. Twenty seconds to cancel by voice or the headset button, so a false alarm costs the rider one "cancel", not an ambulance.
3. **SOS**: a 32-byte packet with location, time, severity, battery and a suggested hospital, plus an SMS to emergency contacts. The last 10 s of dashcam video stays on the phone for responders.
4. **No signal? Passing riders carry it.** The phone advertises the packet over Bluetooth LE. Any passing phone with the app stores it once (de-duplicated, hop-limited) and sends it as soon as that phone reaches signal.
5. **Trauma-aware hospital suggestion**: a level 1 or 2 trauma centre with 24x7 CT if it adds no more than 20 minutes, otherwise the nearest hospital with a "transfer needed" flag. The suggestion goes to the dispatcher, who decides.
6. **Hazard alerts while riding**: a short voice alert when a vehicle ahead is closing in under 2 s. Alerts are rare on purpose and pause when the camera cannot see well.

Architecture and the state machine: [`architecture.md`](architecture.md).

## 3. What is built (this repository)

| Component | Code | Status |
|---|---|---|
| Crash classifier + rule baseline | `ridesaathi/crash/` | Working; simulated data |
| Classify a real recording | `ridesaathi/crash/classify_csv.py` | Working on a simulated sample ride; ready for real CSVs |
| Hazard time-to-collision | `ridesaathi/hazard/ttc.py` | Working on synthetic boxes; reads any detector's CSV |
| Helmet prompts (Hindi, English) | `ridesaathi/voice/prompts.py` | Working (espeak-ng) |
| SOS packet, SMS text, relay inbox | `ridesaathi/relay/packet.py` | Working; unsigned |
| Dead-zone relay model | `ridesaathi/relay/sim.py` | Monte Carlo with guessed parameters |
| Hospital choice | `ridesaathi/routing/router.py` | Working on a made-up list |
| Phone hub state machine | `ridesaathi/fusion.py`, `demo.py` | Three end-to-end scenarios |

130 automated tests (65 Python, 65 for the browser engines) run on every push, plus end-to-end browser checks of the rider app and dashboards. The rider app is a working mobile-first web app (`app/index.html`) that can be wrapped as a native app; see the README for how to run it.

## 4. Results (simulated)

**Near-miss engine** (synthetic city, 10 planted unmarked-crossing points, 150 simulated fleet vehicles): all 10 found from 7 days of GPS with no false hotspots; held-out cities 70-100% in 7 days and 90-100% in 14. The 3-year blackspot rule, with assumed crash rates at the same spots, identifies 42% after 3 years, after about 34 serious crashes there.

**Crash detection** (random forest, threshold chosen on validation data; 2,000 test traces per set):

| Test set | Crashes caught | False alarms | Simple rule: caught |
|---|---|---|---|
| Same kinds of roads as training | 99.8% | 0.07% | 52% |
| Rough roads | 99.8% | 0.9% | 55% |
| Stress: very rough roads | 100% | 10.5% | 49% |
| Stress: loose phone mount | 99.8% | 18.6% | 54% |

The simple rule misses crashes where the bike stays upright. A loose mount is the worst case: the phone slipping in its holder looks like a fall. "Are you okay?" starts about 2 s after the impact (early model), and the SOS still needs the full model's confirmation. Real data will be harder than simulated data.

**Dead-zone relay**: share of SOS delivered within 30 minutes.

| Vehicles/hour each way | 1% have the app | 5% | 10% |
|---|---|---|---|
| 60 (quiet rural) | 31% | 84% | 97% |
| 300 | 84% | 100% | 100% |
| 1,000 (highway) | 100% | 100% | 100% |

On a quiet road with few app users, delivery can take over an hour.

**Hospital choice**: for a high-severity crash at the sample point it picks a trauma centre with CT about 24 minutes away over a health centre about 13 minutes away.

## 5. What is new

Phone crash detection exists (several phones and watches ship it), as do dashcams and rider-assist systems such as Ride Vision. RideSaathi combines four things we have not seen together for Indian two-wheeler riders:

- it runs on the phone and gear riders already own, with no subscription or server;
- it carries an SOS out of no-signal stretches through other riders' phones;
- it suggests a hospital that can treat trauma, not just the nearest one;
- it talks to the rider in Indian languages through the helmet.

## 6. Where it fails

| Situation | Effect | Mitigation |
|---|---|---|
| Night, rain, glare | Camera unreliable | Camera alerts pause; crash detection does not use the camera |
| Rough rural roads | More false crash alarms | 20 s voice cancel; pilot measures alarms per 100 km |
| Phone in a pocket or bag | Signals differ from training | Needs real data; app asks for mount use |
| Rider alone, no signal, quiet road | Relay may take over an hour | Stated plainly; SOS still goes when anyone passes |
| Phone destroyed or thrown | No SOS | Optional helmet pod (pilot item) |
| Wrong hospital data | Wrong suggestion | List checked with hospitals; suggestion only |
| Forged SOS packets | False dispatches | Signing per install and gateway checks (not built) |

## 7. Pilot plan (four weeks after shortlisting)

1. Week 1: map no-signal stretches on one rural corridor; confirm trauma capability with hospitals on it.
2. Weeks 2-3: 20-30 riders use the app; log false crash alarms per 100 km, cancels, and hazard alerts per hour.
3. Week 3: staged SOS drops in no-signal stretches; measure time until a passing app phone carries the SOS out.
4. Week 4: report every figure, including failures.

No real 108 call is placed in the pilot; SOS messages go to a test inbox the team controls.

## 8. Cost

The base version costs a rider nothing beyond a phone mount (approximately a few hundred rupees). A Bluetooth helmet headset (approximately from ₹1,500) and a Wi-Fi dashcam are optional. The pilot helmet pod is approximately under ₹1,000 in parts. All prices are estimates to be confirmed with shop quotes.

## 9. Team

See the README.
