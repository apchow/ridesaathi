# Camera alerts: "Vehicle closing ahead" on the phone

The phone's rear camera runs a real object detector in the browser. Its boxes go through a tracker and the same time-to-collision (TTC) logic as `ridesaathi/hazard/ttc.py` (port: `app/js/engine/ttc.js`). Frames never leave the phone.

```
camera (640x360, rear) -> centre square crop -> 300x300 canvas -> COCO-SSD lite (TF.js, WebGL)
  -> keep person/bicycle/car/motorcycle/bus/truck, NMS -> IoU tracker (track ids)
  -> TTCAlerter (TTC = 1 / slope of ln(box height), corridor in metres, rate limits, pause) -> alert
```

## Files

| File | What |
|---|---|
| `app/js/camera.js` | `startCameraAlerts`, detector loading, post-processing, tracker, frame loop |
| `app/camera-test.html` | Test page: phone camera, video file, synthetic approach; boxes, fps, TTC per track, alert log; light/dark |
| `app/vendor/` | TF.js 4.22.0, COCO-SSD 2.2.3, the 8-bit model, licences (`NOTICE`, `LICENSE` files), `coco-ssd/quantize_weights.py` |
| `e2e/camera.mjs` | Headless end-to-end check (below) |
| `outputs/camera_bench.json` | Measured load and inference times |

## Using it in the app

```js
const { startCameraAlerts } = await import("./camera.js"); // lazy: TF.js loads only now
const cam = await startCameraAlerts({
  video,                       // optional <video> to show the camera
  onAlert: (a) => {},          // {t, ttc_s, trackId, cls, kind, distance_m, closing_kmh, box}
  onStatus: (s) => {},         // {state: loading|running|paused|error, fps, message, reason, backend, infer_ms}
  onDetections: (dets, info) => {}, // optional, every processed frame (overlays)
  options: {},                 // see DEFAULTS in camera.js (maxFps 15, roi "center", minScore 0.4, ttc: {...})
});
cam.stop();                    // stops the camera track and the loop
```

- Never rejects. On failure `onStatus({state: "error", reason})` and the handle has `ok: false`. Reasons: `permission_denied`, `no_camera`, `camera_busy`, `camera_unsupported`, `insecure` (camera needs https or localhost), `camera_failed`, `detector_failed`, `camera_ended`.
- `paused` has `reason: "dark"` (mean frame brightness below 30 for 2 s), `reason: "low_confidence"` (the alerter's rule: most recent boxes below 0.5, as at night, in rain or glare) or `reason: "slow"` (under 4 processed frames/s: the alerter needs 3 boxes within 0.6 s, so TTC cannot be computed).
- `source` can replace the camera: a `<video>`/`<canvas>`, or `{element, nextFrame()}` for frame-by-frame runs on a simulated clock (used by the tests).
- `distance_m` and `closing_kmh` are rough: they assume a 66° lens and typical heights per class.

## Design choices

- **Lazy, offline.** Nothing is fetched from the internet. TF.js core, converter and WebGL backend (912 KB) plus the model (4.9 MB) load only when camera alerts start. The CPU backend (126 KB) loads only if WebGL fails. The service worker leaves `/vendor/` to the browser cache.
- **8-bit weights.** The model is 18.0 MB as float32 and 4.7 MB as uint8. On six photos the 8-bit model found the same 9 confident objects as float32 (mean box IoU 0.95, mean score change 0.01). First use downloads 5.8 MB in total (3.4 MB if the host gzips).
- **Our own post-processing** instead of `cocoSsd.detect()`. Only 6 classes are read back from the GPU (46 KB per frame instead of 700 KB), NMS runs in JS within class groups, and there is no backend switching per frame. The e2e test checks the result against the reference `detect()`.
- **Centre square crop.** The rider's path is in the middle. A square crop gives the 300×300 model 1.8× more horizontal pixels per car than squashing the whole 16:9 frame.
- **Class-height normalisation.** The alerter converts pixels to metres with one height (a 1.5 m car). A bus is about 3 m tall, so a bus in the next lane would look as if it were in the rider's path. Each track's boxes are rescaled to car-equivalent height, using the class fixed when the track starts. TTC is unchanged by this, because it depends only on the rate of change of ln h.
- **Frame loop.** Uses `requestVideoFrameCallback` where available and always takes the newest frame, skipping frames when busy. Capped at 15 fps to save battery. Frame times come from camera capture time, or media time for video files.

## Measured (headless Chromium, 4-core cloud VM, no real GPU)

| | |
|---|---|
| Backend | WebGL on SwiftShader (software rendering) |
| Detector load | 8.2 s: scripts 66 ms, model 72 ms (localhost), warm-up/shader compile 8.0 s |
| Inference per frame | median 611 ms, p95 891 ms (189 frames) |
| CPU backend | about 3 s per frame: too slow for alerts, reports `paused/slow` |

**Not measured on a phone yet.** On a phone GPU, expect inference to be one to two orders of magnitude faster and warm-up to take a few seconds, but that is an expectation, not a measurement. The test page shows fps and ms per frame live, so measure it there on the demo phone.

## Tests (`CAMERA_TEST_IMAGE=photo.jpg node e2e/camera.mjs`)

Run with a dashcam photo of a car ahead (kept outside the repo for licence reasons). The synthetic mode zooms the photo the way a pinhole camera (66°, 640×360) sees a vehicle approaching at a known speed, with ±2 px seeded shake, so the true TTC is known. Latest run: **all checks passed**.

- The detector finds the car (score 0.55). Our boxes match the reference `coco-ssd detect()` (IoU 0.71; the two downscale the photo differently).
- **Closing** at 29 km/h from 30 m: exactly 1 alert, at a true TTC of 2.39 s (19.3 m), estimated 1.89 s. One track id throughout; the car was detected in 49 of 49 frames, from 30 m (26 px tall).
- **Steady** car at 12 m: detected in 91 of 91 frames, 0 alerts.
- **Next lane** (3.5 m to the side, closing at 29 km/h): 0 alerts.
- **Live camera path** (Chromium's fake camera): starts, processes frames, `stop()` ends the camera track.
- **Camera unavailable**: error status, no crash.
- **Real dashcam clip** (30 s of highway, 10 fps): a vehicle with score ≥ 0.5 in 130 of 295 frames, 0 alerts, 0 pauses. With a box threshold of 0.3 the same clip paused alerts repeatedly in daylight, so the threshold is now 0.4.

Across 9 more synthetic approaches (3 photos × 18, 29 and 40 km/h), every run gave exactly 1 alert. The alerts came at a true TTC of 1.6 to 3.1 s: early at 18 km/h (2.4 to 3.1 s) and about on time at 29 to 40 km/h. The cause is that SSD boxes do not grow exactly with the vehicle: they snap between anchor sizes (±5 to 10 %), which tilts the alerter's 0.6 s line fit. Longer fit windows (0.8 to 1.2 s) did not clearly help on this data.

## Real road video (Dec 23, no browser)

`tools/replay_video_node.mjs` runs the app's own `camera.js` over a video file in Node (TF.js CPU backend, 5 frames/s on the video's clock), so a clip can be checked on a machine with no browser. Results: `outputs/camera_real_clips.json`.

| Clip (MIT, © Udacity; not committed) | Length | Frames with a vehicle | Alerts | Pauses |
|---|---|---|---|---|
| `CarND-Vehicle-Detection/project_video.mp4`: sunny highway, traffic in the next lanes | 50 s | 165 of 252 | 0 | 0 |
| `CarND-Advanced-Lane-Lines/harder_challenge_video.mp4`: winding road, deep shade and glare | 48 s | 33 of 240 | 0 | 0 |
| `CarND-Advanced-Lane-Lines/challenge_video.mp4`: highway, overpass shadow | 16 s | 58 of 81 | 0 | 0 |
| `CarND-LaneLines-P1/test_videos/challenge.mp4`: highway curve, cars ahead | 10 s | 43 of 50 | 0 | 0 |

So on about 2 minutes of ordinary daytime traffic the alert stayed quiet. These are US car dashcam clips with no near-miss in them: they show the alert does not fire on normal traffic, not that it catches a real hazard, and they are not two-wheeler or Indian traffic.

**"Too dark" pause (new).** `camera.js` now measures the mean brightness of each frame it analyses (0-255; daytime road video reads about 90-130). Below 30 for 2 s of video, camera alerts pause with reason `dark` and the message "Camera alerts paused: it is too dark for the camera to see vehicles"; they resume above 40. It was added because the real night clip in `docs/demo_clips.md` never paused. Checked on a copy of `project_video` darkened from 4 s to 9 s: paused at 6.0 s, resumed at 9.0 s, no alerts. On the four daytime clips the brightness stayed under 30 for at most 0.2 s (tree shade), so none would pause. The threshold is not yet tuned on real night video; rerun the night clip with `node tools/replay_video_node.mjs night.mp4 out.json 5` and read `lumas` and `statuses`.

## Real vs not yet validated

- **Real:** the detector, tracker, TTC logic and alert chain run end to end in the browser, with offline assets. It has been tested on synthetic approaches built from real photos, on one real daytime highway clip in the browser, and on four more real daytime clips in Node (no alerts in any).
- **Not validated:** a real near-miss or closing clip; Indian traffic (autos, dense two-wheelers; COCO has no "auto-rickshaw" class, so they may come out as car or truck or be missed); night, rain and glare (the low-confidence pause never fired on the real night clip; the new dark pause is untested on real night footage); speed on real phones; battery drain.

## Limits

- **Night, rain, glare, dirty lens:** detector confidence drops and alerts pause with a spoken notice. Crash detection does not use the camera.
- **Range:** in clean synthetic frames a car was detected from 30 m (26 px tall). In real clutter, expect less, which limits warning time at high closing speeds.
- **Mount:** the corridor assumes the camera points along the path. A handlebar mount swings with the steering, and vibration adds box jitter. Use a firm mount, landscape, at about chest height.
- **Battery and heat:** camera plus GPU inference is costly. It runs at most 15 fps and stops with the ride; not yet measured.
- **Licences:** TF.js, COCO-SSD and the TF Object Detection API model are Apache-2.0 (see `app/vendor/NOTICE`). The model weights were re-encoded to 8-bit, as stated there. No AGPL models are used.
