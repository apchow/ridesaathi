# What we flag, what we fix in this build, what is next

RideSaathi is evaluated on the same things a judge will check: does it work, is it honest about what is tested, does it help the problem, and can it be built on. This page lists each flag, its status in the submitted build, and what we do next. Nothing here is hidden in the deck; the deck links here.

## 1. Camera alerts on real footage (most important)

| Flag | Evidence | Status in this build | Next |
|---|---|---|---|
| Alerts fire on parked or kerb-side vehicles | One real night recording (5 min 28 s): 6 alerts; by eye, 5 were parked bikes or people at the roadside, 1 a dark shadow | Partly fixed: alerts now come only from vehicles; people are still detected and drawn, but no longer trigger "Vehicle closing ahead" (3 of the 6 alerts were on people). The parked-bike alerts remain | Ground-truth labels on a clip set; tune lane width and ignore vehicles that do not move toward the rider |
| Handheld or bicycle wobble moves the camera | Visible in the footage; the box jumps between frames | Not fixed | Stabilise boxes over a longer window before any closing-speed estimate |
| Never paused in low light | Dark stretches raised no pause | **Partly fixed:** a "too dark" pause (frame brightness below 30 for 2 s) pauses alerts and says so; it works on a darkened clip and never fired on 2 min of real daytime video | Tune the brightness level on the real night clip and more night footage |
| No auto-rickshaw class | Detector has no class for three-wheelers | Not fixed; stated in the README | Add a three-wheeler class or fine-tune on local traffic |
| Alert count is not an accuracy figure | Six alerts in 5.5 min is a count, not a hit rate; the team reads it as a good rate, but we have no labels yet | Stated as a count only | Label every alert in a clip set and report precision and misses |
| No real road video tested beyond one clip | Earlier: one daytime highway clip and one night clip | **Improved:** four more real daytime clips (2 min, MIT-licensed) replayed through the app's camera code: 0 alerts, 0 pauses (`outputs/camera_real_clips.json`) | Two-wheeler and Indian-traffic clips with labelled near-misses |

## 2. Crash detection

| Flag | Evidence | Status | Next |
|---|---|---|---|
| False "Are you okay?" checks on real riding | 4.8 h of public recordings (no crashes). Counting the early check too, the previous model started 80 checks (16.8 per hour) | **Fixed in part (v3):** 376 real no-crash moments added to training. 25 checks (5.2 per hour); on Indonesian rides the model never saw, 7 in 4.6 h (1.5 per hour) | Fast riding on cobblestones (Poland, never trained on) still gives 18 checks in 9 min; real riding on more road types, ideally Indian, from the pilot |
| No real crash recordings | None reachable from the build machine | Real crash recall is not measured | Staged-fall datasets, or the pilot |
| Simulated training data | Crashes are still simulated; non-crash examples are now partly real (Indonesian rides) | Labelled everywhere; Indonesia scored leave one session out so the check stays honest | Real crash data from staged falls; real negatives from the pilot |
| Early check was not counted in false checks | The 2.0 s early check can start a voice check the full model later withdraws; earlier counts left these out | **Fixed:** the real-data check now counts every check the rider hears | - |

## 3. Near-miss engine (city)

| Flag | Evidence | Status | Next |
|---|---|---|---|
| Synthetic city only | All results use a made-up city and fleet | Labelled SIMULATED; blackspot baseline uses assumed crash rates | One real fleet's GPS logs in a ward; check hotspots on the ground |
| Stop-controlled class is a guess | Signal and bus-stop class is inferred from stopping share | Stated | Validate against signal maps |

## 4. SOS and relay

| Flag | Evidence | Status | Next |
|---|---|---|---|
| Bluetooth relay between phones | Browsers cannot advertise over BLE | Web app queues and sends on signal; relay model is simulated | Native app with BLE |
| SOS packets are not signed | Anyone could send a fake SOS | Stated in the README and architecture | Per-install keys checked at a gateway |
| The app does not call 108 or 112 | By design: it assists, a dispatcher decides | Stated on every dispatch screen | Integrate with the real gateway only with the authority's approval |

## 5. Hospital suggestion

| Flag | Evidence | Status | Next |
|---|---|---|---|
| Hospital list is made up | `data/sample/hospitals_SAMPLE.csv` | Labelled SAMPLE | A state trauma-care list checked with hospitals |

## 6. Privacy

| Flag | Evidence | Status | Next |
|---|---|---|---|
| Demo footage shows faces and number plates | Night street recording | The clips are not in the repository | Blur before any public sharing |
| Ride data upload | Off by default | Opt-in in settings; no ride data is stored on disk by the server | A consent screen and retention policy |

## What we ask judges to check

1. Run `python -m ridesaathi.server` and open the rider app; tap "Try the demo ride".
2. Read `docs/demo_clips.md`: the camera's results on real footage, including the failures.
3. Read `docs/real_data_check.md`: the false-check rate on real riding.
4. Run the tests: `python -m pytest -q` and `node --test app/test/`.
