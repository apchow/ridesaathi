# RideSaathi build contracts

How the parts of the app fit together: data files, JavaScript module APIs, the server API and who owns which file. Everything is plain HTML, CSS and ES modules: **no build step, no framework, no npm dependencies at runtime** (except the optional camera detector in `app/vendor/`).

## Product in one line

RideSaathi covers a two-wheeler rider **before** a crash (near-miss hotspots learned from fleet hard-braking, speed nudges), **during** (vehicle-closing alert) and **after** (crash check, "Are you okay?", SOS that relays out of dead zones, trauma-aware hospital suggestion).

## Pages

| Page | Who uses it | Owner |
|---|---|---|
| `app/index.html` | Rider, on the phone (mobile first, works on desktop) | UI agent |
| `app/city.html` | City road engineer: near-miss hotspot dashboard | Server/dashboard agent |
| `app/inbox.html` | Pilot SOS test inbox (stands in for the 108 dispatcher; no real dispatch) | Server/dashboard agent |

All pages use `app/css/tokens.css` (design tokens, light/dark, shared components). Do not edit `tokens.css`; add page CSS in your own file. Light is default; dark follows `prefers-color-scheme` or `html[data-theme="dark"]`; `html[data-theme="light"]` forces light.

## Units and conventions

- Time `t`: seconds (float). Wall-clock values are unix seconds.
- Acceleration in **g**, rotation in **deg/s**, speed in **m/s** unless a name says `kmh`.
- Coordinates: `lat`, `lon` in degrees (WGS84).
- Every number shown to users that comes from simulation is labelled as simulated or sample.

## Data files (`app/data/`)

### `crash_model.json` (engine agent, from `ridesaathi/export_app.py`)
```json
{"features": ["peak_acc_g", "..."], "threshold": 0.5, "trigger_g": 2.5, "n_trees": 200,
 "trees": [{"f": [0, -2, ...], "t": [3.1, 0, ...], "l": [1, -1, ...], "r": [2, -1, ...], "p": [0.0, 0.93, ...]}]}
```
Node arrays per tree: `f` feature index (`-2` at a leaf), `t` threshold (go left if `value <= t`, with `value` rounded to float32), `l`/`r` child index (`-1` at a leaf), `p` crash probability at the node (normalised leaf value). Forest probability = mean of leaf `p` over trees (same as scikit-learn `predict_proba`).

### `hospitals.json` (engine agent)
`[{"id": "H1", "name": "...", "lat": 12.92, "lon": 79.13, "trauma_level": "none|level1|level2", "ct_24x7": false, "neurosurgery": false, "blood_bank": false}]`, from `data/sample/hospitals_SAMPLE.csv`. SAMPLE data.

### `demo_sensors.json` (engine agent)
```json
{"fs": 100,
 "traces": {"pothole": {"acc": [[ax, ay, az], ...], "gyro": [[gx, gy, gz], ...], "speed_kmh": [...]},
            "crash_fall": {...}},
 "camera": {"fps": 15, "frame_w": 1280, "frame_h": 720,
            "frames": [[{"t": 0.0, "trackId": 1, "x1": 0, "y1": 0, "x2": 0, "y2": 0, "score": 0.9, "cls": "car"}], ...]},
 "relay": {"delay_min": 22.6, "note": "one draw of ridesaathi.relay.sim (300 vehicles/h, 2% adoption)"},
 "expected": {"pothole_prob": 0.0, "fall_prob": 1.0, "fall_severity": "high", "camera_alert_ttc_s": 1.9}}
```
Traces are 8 s at 100 Hz from `ridesaathi.crash.simulate`, peak near 3 s.

### `city.json` (me, from `ridesaathi.nearmiss.evaluate`)
Synthetic city geometry: `streets` (`[{name, coords: [[lat, lon], [lat, lon]]}]`), `highway` (`{name, coords}`), `signals` (`[[lat, lon]]`), `dead_zones` (`[{name, coords: [[lat, lon], [lat, lon]]}]`, a stretch of the highway with no mobile signal), `bbox` (`[lat0, lon0, lat1, lon1]`), `simulation_truth.zones` (planted conflict points: `{id, lat, lon, street, kind, p_conflict, serious_crashes_per_year}`; shown only behind a "simulation check" toggle, never used by the engine).

### `hotspots.json` (me, from `ridesaathi.nearmiss`; the server returns the same shape at `/api/hotspots`)
```json
{"generated": "ISO time", "source": "text", "simulated": true,
 "summary": {"trips": 0, "km": 0, "points": 0, "hard_brakes": 0, "windows_scored": 0, "hotspots": 0},
 "baseline": {"midblock_per_1000_passes": 0, "junction_per_1000_passes": 0},
 "hotspots": [{"id": "N1", "lat": 0, "lon": 0, "radius_m": 40, "street": "4th Main, between 2nd and 3rd Cross",
               "type": "midblock", "rate_ratio": 6.3, "prob_above_2x": 0.999, "events": 41, "passes": 612,
               "per_1000_passes": 67.0, "nudge_kmh": 20, "suggested_fix": "Raised zebra crossing with a speed table"}],
 "heat": [{"lat": 0, "lon": 0, "ratio": 2.1, "passes": 300}]}
```
`rate_ratio` = hard braking here divided by what is normal for this kind of spot (midblock or junction), shrunk towards 1 when there is little data (empirical Bayes). `nudge_kmh` = speed the rider app suggests when approaching.

### `demo_route.json` (me)
```json
{"samples": [{"t": 0, "lat": 0, "lon": 0, "speed_mps": 0, "heading_deg": 90, "signal": true}],
 "beats": {"nudge_hotspot_id": "N3", "hard_brake_t": 0, "camera_t": 0, "pothole_t": 0, "signal_lost_t": 0, "fall_t": 0},
 "note": "..."}
```
1 Hz samples of a simulated ride: city streets past a hotspot (with a hard brake there), then out onto the highway into the no-signal stretch, ending at the fall.

### `nearmiss_eval.json` (me)
Near-miss engine vs the 3-year blackspot rule on the synthetic city: zones found per week of fleet data, blackspot identification by year, assumptions.

## JavaScript engine API (`app/js/engine/`, engine agent)

Pure functions/classes, no DOM, run in browsers and Node 22 (ES modules). Each mirrors a Python module and is checked against fixtures exported from Python (`app/test/fixtures.json`, `node --test app/test/`).

```js
// features.js  (mirrors ridesaathi/crash/features.py)
export const FEATURE_NAMES;           // 9 names, same order as Python
export const TRIGGER_G = 2.5;
export function extract(trace);       // -> Float64Array(9), each value Math.fround()ed
export function triggered(trace);     // -> boolean
// trace = {fs: 100, acc: Float32Array(n*3) interleaved g, gyro: Float32Array(n*3) deg/s, speed: Float32Array(n) km/h}
export function traceFromArrays(acc, gyro, speedKmh, fs = 100); // [[x,y,z]...] -> trace

// forest.js  (mirrors scikit-learn RandomForestClassifier.predict_proba)
export async function loadForest(url = "data/crash_model.json"); // -> Forest
export function forestFromJSON(obj);  // -> Forest
// Forest: .predictProba(features) -> number, .threshold
export function crashProbability(forest, trace); // 0 if !triggered(trace)
export function severityOf(features); // "high" if orientation change > 45 deg or peak > 6 g, else "moderate"

// crashwatch.js  (live: phone motion stream -> decisions)
export class CrashWatch {
  constructor(forest, {fs = 100, preS = 3, postS = 4.6} = {});
  pushMotion(t, ax, ay, az, gx, gy, gz); // t seconds; acc g; gyro deg/s; any rate, resampled to 100 Hz
  pushSpeed(t, kmh);
  onDecision(cb); // cb({tPeak, tDecided, probability, severity, features, isCrash, latencyMs})
}

// ttc.js  (mirrors ridesaathi/hazard/ttc.py)
export class TTCAlerter { constructor(cfg = {}); update(dets) /* -> alerts */; events; paused; }
// det: {t, trackId, x1, y1, x2, y2, score, cls}; alert: {t, trackId, ttc_s, kind: "vehicle_closing_ahead"}

// router.js  (mirrors ridesaathi/routing/router.py)
export function chooseHospital(lat, lon, severity, hospitals);
// -> {hospital_id, name, eta_min, why, nearest_id, nearest_name, nearest_eta_min, extra_min_vs_nearest,
//     transfer_needed, trauma_level, ct_24x7, neurosurgery, nearest_ct_24x7, nearest_neurosurgery}

// packet.js  (mirrors ridesaathi/relay/packet.py, byte for byte)
export class SosPacket { static create({tUnix, lat, lon, severity, ...}); encode(); static decode(bytes); hex(); smsText(hospitalName); relayed(); }
export class RelayInbox { receive(bytes); flush(); get size(); }
export function crc32(bytes);

// brake.js  (mirrors ridesaathi/nearmiss/detect.py)
export function detectHardBrakes(samples);  // samples: [{trip, t, lat, lon, speed_mps}] -> events
export class HardBrakeDetector { constructor(); push({t, lat, lon, speed_mps}); } // streaming; returns event or null

// nudge.js  (rider app speed nudges near hotspots)
export class NudgeEngine {
  constructor(hotspots, {lookaheadM = 250, coneDeg = 40, cooldownS = 60, minSpeedKmh = 15} = {});
  update({t, lat, lon, speed_mps, heading_deg}); // -> {hotspot, distance_m, speed_kmh, target_kmh} or null
}

// geo.js
export function haversineM(lat1, lon1, lat2, lon2); export function bearingDeg(lat1, lon1, lat2, lon2);
```

## Server API (`ridesaathi/server.py`, server/dashboard agent; Python standard library only)

`python -m ridesaathi.server [--host 0.0.0.0] [--port 8000] [--cert cert.pem --key key.pem]` serves `app/` at `/` and:

| Method, path | Body / response |
|---|---|
| `GET /api/health` | `{"ok": true}` |
| `GET /api/hotspots` | the `hotspots.json` shape, recomputed when rides are uploaded |
| `POST /api/rides` | `{"device": "anon-xxxx", "samples": [{"t","lat","lon","speed_mps"}]}` -> `{"ok": true, "hard_brakes": n, "hotspots": n}` |
| `POST /api/sos` | `{"packet_hex": "64 hex chars", "bundle": {...}, "via": "direct" or "relay"}` -> `{"ok": true, "msg_id": "...", "duplicate": false}`; 400 if the CRC fails |
| `GET /api/sos` | `{"items": [...newest first]}`: each item has `received_at`, `via`, `packet` (decoded fields), `bundle` |
| `GET /api/stream` | Server-sent events: `sos` and `hotspots` events, so pages update in under a second |

SOS messages go to `outputs/sos_inbox.jsonl`: a **test inbox**. Nothing is sent to 108 or 112.

The near-miss state the server keeps is `ridesaathi.nearmiss.hotspots.NearMissMap` (see that module): `NearMissMap.load(path)`, `.add_trips(trip, t, lat, lon, speed)` (returns hard-brake events), `.score()` (returns the `hotspots.json` dict).

## File ownership while building

| Owner | Files |
|---|---|
| Me (lead) | `ridesaathi/nearmiss/*`, `app/css/tokens.css`, `app/fonts/*`, `app/data/{city,hotspots,demo_route,nearmiss_eval}.json`, `docs/dev_contracts.md`, README, CI, `.gitignore` |
| Engine agent | `app/js/engine/*`, `app/test/*`, `ridesaathi/export_app.py`, `app/data/{crash_model,hospitals,demo_sensors}.json`, `tests/test_export_app.py` |
| UI agent | `app/index.html`, `app/css/app.css`, `app/js/*.js` (not `engine/`, `camera.js`, `city.js`, `inbox.js`), `app/manifest.webmanifest`, `app/sw.js`, `app/icons/*`, `e2e/rider_app.mjs` |
| Server/dashboard agent | `ridesaathi/server.py`, `tests/test_server.py`, `app/city.html`, `app/inbox.html`, `app/js/city.js`, `app/js/inbox.js`, `app/css/dashboard.css`, `e2e/dashboards.mjs` |
| Camera agent | `app/js/camera.js`, `app/vendor/*`, `app/camera-test.html`, `e2e/camera.mjs` |
