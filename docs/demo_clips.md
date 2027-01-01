# Demo clips: real night footage through the camera engine

How to rebuild them: see `tools/` (replay_video.mjs, make_overlay.py, make_demo_clips.sh). The clips themselves are not in the repository, because faces and number plates are visible; blur them before sharing.

Source: one handlebar-mounted phone video, night street, 5 min 28 s (WhatsApp export, 480x854, 30 fps).
Run: offline replay of the app's own camera code (COCO-SSD lite on WebGL, IoU tracker, TTC alerter, default settings), sampled at 5 frames/s on the video's clock. Detections and alerts are drawn on the frames. Nothing was tuned on this footage.

Whole-video result: 6 alerts, 162 of 1,643 sampled frames with a detection, classes person 88, motorcycle 54, bicycle 19, car 6, truck 2. The alerter never paused, even on the dark stretches. No auto-rickshaw class exists, so auto-rickshaws are not counted.

Honest read of the 6 alerts (checked by eye on the frames): none is a clear closing hazard. Five are a parked or kerb-side motorbike or a person at the roadside, and one is a dark shadow on the road. This is the finding to show, and the first thing to fix (lane width and parked vehicles).

| # | Clip | Start in video | What it shows | What the app did | Use it to show |
|---|---|---|---|---|---|
| 01 | dark_start_glare | 0:00 | Almost black, headlight glare, blur | Nothing detected; no pause | The camera is weak in the dark |
| 02 | roadside_pedestrian_alert | 0:58 | Quiet road; a person at the roadside | Alert at 1:01.8, TTC 2.0 s (person 4-5 m) | A false alert on a pedestrian that is not approaching |
| 03 | pedestrians_no_alert | 1:30 | People standing at the kerb | Boxes drawn, no alert | Detections without alerts |
| 04 | quiet_then_parked_scooter | 2:08 | Scooters parked at the kerb | Boxes on parked bikes | Parked vehicles are seen clearly |
| 05 | parked_bikes_at_kerb_alert | 2:16 | Motorbikes at the kerb, one on the left | Alerts at 2:20 and 2:32 (TTC 1.0 s and 0.6 s) | The main false-alarm case: parked bikes |
| 06 | busy_traffic_no_alert | 2:44 | Scooters and motorbikes in the road | Many boxes, no alert | Dense traffic handled without alerts |
| 07 | clear_road_quiet | 3:28 | Empty road | Nothing | The quiet baseline |
| 08 | dark_silhouette_alert | 4:38 | A dark silhouette on the road | Alert at 4:43.8, TTC 0.9 s (person 0.89) | Uncertain: may be a person or a shadow |
| 09 | late_traffic_no_alert | 5:00 | Car and motorcycle ahead | Boxes on car and motorcycle, no alert | Traffic ahead without a closing alert |
| 10 | rough_road_nothing_seen | 3:42 | Broken, rough road surface | Nothing detected | A limit: road damage is not a vehicle |

Not in these clips: a turn (the camera has no turn detection), a clear closing car (none in this footage), any fall or crash (the video has no motion sensors, so the crash check cannot run on it).

Before sharing outside the team: faces and number plates are visible. Blur them first.
