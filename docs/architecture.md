# RideSaathi architecture

Everything that decides runs on the rider's phone. The network is used only to deliver an SOS.

```mermaid
flowchart LR
  subgraph Kit["What the rider carries"]
    CAM["Dashcam or phone camera<br/>(optional)"]
    IMU["Phone motion sensors<br/>+ GPS"]
    HS["Bluetooth helmet headset<br/>(speaker, mic, button)"]
  end

  subgraph Phone["Rider's phone: all decisions"]
    TTC["hazard/ttc.py<br/>time-to-collision<br/>pauses in low confidence"]
    CR["crash/model.py<br/>crash vs pothole,<br/>speed breaker, drop"]
    HUB["fusion.py<br/>state machine"]
    RT["routing/router.py<br/>trauma-aware<br/>hospital choice"]
    PKT["relay/packet.py<br/>32-byte SOS packet<br/>+ SMS text"]
  end

  CAM --> TTC
  IMU --> CR
  TTC -- "vehicle closing < 2 s" --> HUB
  CR -- "crash probability" --> HUB
  HUB -- "voice prompts (voice/prompts.py)" --> HS
  HS -- "I'm okay / button" --> HUB
  HUB -- "no answer in 20 s" --> RT --> PKT

  PKT -- "signal" --> GW["SMS to contacts<br/>+ 108/112 gateway"]
  PKT -- "no signal: BLE advertising" --> PASS["Passing phone with the app<br/>RelayInbox: dedupe, hop limit"]
  PASS -- "on reaching signal" --> GW
  GW --> DISP["108 dispatcher<br/>(decides; app only suggests)"]
```

## State machine (`ridesaathi/fusion.py`)

```mermaid
stateDiagram-v2
  [*] --> RIDING
  RIDING --> RIDING: camera alert (voice only)
  RIDING --> CHECKING: crash probability >= 0.5
  CHECKING --> RIDING: rider answers within 20 s
  CHECKING --> SOS: no answer
  SOS --> SENT: mobile signal
  SOS --> QUEUED_RELAY: no signal
  QUEUED_RELAY --> SENT: a passing app phone reaches signal
```

## SOS packet (`ridesaathi/relay/packet.py`)

| Bytes | Field |
|---|---|
| 0-1 | magic `R`, version 1 |
| 2-9 | random message id (relayers de-duplicate on it) |
| 10-13 | crash time, unix seconds |
| 14-21 | latitude, longitude (x 1e6) |
| 22-23 | severity; flags (clip on phone, rider did not answer) |
| 24-25 | suggested hospital index |
| 26-27 | hop count; victim's battery % |
| 28-31 | CRC32 |

32 bytes fits a Bluetooth LE extended advertisement (255 bytes). It is one byte over the legacy 31-byte limit, so phones that only support legacy advertising would need a scan-response split; not built. The packet is not signed (see the module docstring). The dashcam clip stays on the victim's phone.

## What is simulated and what is real

| Part | Status |
|---|---|
| Crash model | Trained and tested on simulated traces; a real-CSV path exists (`classify_csv.py`), not yet run on real rides |
| Hazard alert | Logic runs on synthetic boxes; reads any detector's CSV; no detector bundled |
| Voice prompts | Real WAVs from espeak-ng |
| Relay | Packet format and inbox are real code; delivery times are a Monte Carlo with guessed parameters |
| Routing | Real logic on a made-up hospital list; straight-line travel times |
| Phone app | Not built. This repository is the decision logic a phone app would run |
