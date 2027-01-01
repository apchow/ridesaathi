# RideSaathi architecture

RideSaathi covers a two-wheeler rider **before** a crash (near-miss hotspots learned from hard braking already in fleet GPS, with voice speed nudges), **during** (vehicle-closing alert from the camera) and **after** (crash check on the phone, "Are you okay?" in the helmet, an SOS that relays out of no-signal stretches, a trauma-capable hospital suggestion).

Every decision about the rider is made **on the phone**. The network is used for the SOS, for sharing ride data (opt-in), and for the city's near-miss map.

```mermaid
flowchart LR
  subgraph Phone["Rider's phone: app/index.html (all decisions on the phone)"]
    IMU["Motion sensors 100 Hz<br/>+ GPS 1 Hz"] --> CW["engine/crashwatch.js<br/>crash vs pothole<br/>(random forest, 9 features)"]
    CAM["Phone camera (optional)"] --> DET["camera.js<br/>COCO-SSD on device<br/>+ IoU tracker"] --> TTC["engine/ttc.js<br/>time to collision"]
    IMU --> HB["engine/brake.js<br/>hard-brake detector"]
    IMU --> NUD["engine/nudge.js<br/>speed nudge near hotspots"]
    CW --> HUB["hub.js<br/>state machine"]
    TTC --> HUB
    NUD --> HUB
    HUB --> VOICE["voice.js<br/>helmet prompts EN/HI<br/>'I am okay' + headset button"]
    HUB --> SOS["sos.js + engine/packet.js<br/>32-byte SOS, queue, SMS text<br/>engine/router.js hospital choice"]
  end

  SOS -- "signal" --> SRV
  SOS -- "no signal: queue on phone<br/>(native app: BLE relay via passing phones)" --> SRV
  HB -- "opt-in ride upload" --> SRV

  subgraph Server["ridesaathi/server.py (Python standard library)"]
    SRV["/api/sos · /api/rides · /api/hotspots · /api/stream (SSE)"]
    NM["nearmiss/hotspots.py<br/>NearMissMap: exposure-normalised<br/>empirical-Bayes hotspots"]
    SRV <--> NM
  end

  FLEET["Fleet telemetry CSV<br/>(bus, auto, delivery, cab GPS)"] --> NM
  SRV --> INBOX["app/inbox.html<br/>SOS test inbox<br/>(stands in for the 108 dispatcher)"]
  SRV --> CITY["app/city.html<br/>city engineer dashboard<br/>hotspots, evidence, fixes, GeoJSON"]
  NM -- "hotspots.json" --> NUD
```

## The rider's phone: state machine (`app/js/hub.js`, mirrors `ridesaathi/fusion.py`)

```mermaid
stateDiagram-v2
  [*] --> RIDING
  RIDING --> RIDING: speed nudge / camera alert (voice only)
  RIDING --> CHECKING: crash probability >= threshold
  CHECKING --> RIDING: rider answers (voice, headset button, tap) within the window
  CHECKING --> SOS: no answer
  SOS --> SENT: mobile signal
  SOS --> QUEUED: no signal
  QUEUED --> SENT: signal returns (or a passing app phone carries it out)
```

## Near-miss engine (`ridesaathi/nearmiss/`)

| Step | Module | What it does |
|---|---|---|
| Telemetry in | `hotspots.load_telemetry_csv` | `trip,t,lat,lon,speed_mps` (or `speed_kmh`): what fleets already log |
| Hard brakes | `detect.py` (+ `app/js/engine/brake.js`) | ≥ 3 m/s² (≈0.3 g) over 1 s from ≥ 15 km/h, total drop ≥ 9 km/h; placed where the vehicle slowed most |
| Exposure | `hotspots.NearMissMap.add_trips` | each trip counts once per 20 m cell it passes; also stores travel directions and full stops per cell |
| Kind of spot | `NearMissMap.score` | from the data: junction (traffic along several axes), stop place (≥ 15% of vehicles stop: signals, bus stops), else mid-block |
| Scoring | `NearMissMap.score` | 60 m windows; expected brakes = passes × normal rate for that kind of spot; Poisson-Gamma empirical Bayes; flag if P(risk > 2× normal) ≥ 0.95 and ≥ 4 brakes |
| Output | `hotspots.json`, GeoJSON | ranked hotspots with evidence, suggested fix, nudge speed |
| Baseline | `blackspot.py` | MoRTH-style rule: 5 serious crashes in 3 years on a ~500 m stretch |
| Evaluation | `evaluate.py` | synthetic city with planted unmarked-crossing points, 150-vehicle fleet, held-out cities |

The map state is a handful of count grids, so adding a ride is O(new points) and re-scoring takes about 20 ms; the server keeps one map in memory.

## SOS packet (`ridesaathi/relay/packet.py`, byte-identical in `app/js/engine/packet.js`)

| Bytes | Field |
|---|---|
| 0-1 | magic `R`, version 1 |
| 2-9 | random message id (relayers and the inbox de-duplicate on it) |
| 10-13 | crash time, unix seconds |
| 14-21 | latitude, longitude (× 1e6) |
| 22-23 | severity; flags (clip on phone, rider did not answer) |
| 24-25 | suggested hospital index |
| 26-27 | hop count; victim's battery % |
| 28-31 | CRC32 |

32 bytes fits a Bluetooth LE extended advertisement (255 bytes), not a legacy one (31 bytes). Packets are not signed yet: a real deployment needs per-install keys checked at the gateway.

## What is real and what is simulated

| Part | Status |
|---|---|
| Crash model | Runs on the phone on live motion data. Trained and tested on simulated traces; real-data check in `docs/real_data_check.md` |
| Camera alert | On-device detector + tracker + TTC on the live camera; validated on synthetic approach sequences, not yet on road video (`docs/camera.md`) |
| Speed nudges | Real logic on live GPS; the hotspots come from the simulated city until real telemetry is loaded |
| Near-miss engine | Real algorithm that runs on any telemetry CSV; evaluated on simulated fleets with planted danger spots |
| SOS | Real packet, real queue-and-send on the rider's phone, real delivery to the server's test inbox. Bluetooth relay between phones needs a native app (a browser cannot advertise over BLE); its delivery times are a Monte Carlo model |
| Hospital choice | Real logic on a made-up SAMPLE hospital list, straight-line travel times |
| Voice | Real speech synthesis and recognition where the phone's browser supports them |
