# RideSaathi pitch notes: likely judge questions

Short, honest answers. Rule for every answer: say what is **built**, what is **simulated**, and what the **pilot** will measure. Never quote a number that is not in the deck or the result files (`outputs/*.json`, `app/data/*.json`); if a judge asks for one we do not have, say so and say how the pilot gets it.

Numbers below are from the result files at the time of writing (crash model report v2, latency study, near-miss evaluation, relay sweep); the deck reads them live, so check the deck if they changed.

## The 30-second answer to "what is it?"

RideSaathi is a phone app and a small server. **Before** a crash, it turns the hard braking that fleets already record into a ranked list of dangerous unmarked crossings, weeks after the data starts flowing, and riders get a voice speed nudge there. **During** a ride, the phone camera warns when a vehicle closes in. **After** a crash, the phone tells a fall from a pothole, asks "Are you okay?" in the helmet, and sends a 32-byte SOS that passing riders can carry out of a no-signal stretch, with a trauma-capable hospital suggested to the dispatcher. Everything about the rider is decided on the phone. All results so far are simulated; a four-week pilot replaces them with measured ones.

## Crash detection

**How many false alarms will riders get?**
On new simulated rides like the training data: 0.1% of non-crash events (95% interval 0 to 0.4%). Outside training it gets worse, and we test that on purpose: on roads rougher than any training trace, 10.5% (a parked bike tipping over 26.5%, hard braking 18%, a pothole then a stop 16%); with a loose phone mount, 18.6% (a pothole then a stop 35.5%, speed breakers 31.5%, potholes 27%, a parked bike tipping over 26%). That is why no alert goes straight to an ambulance: every alert starts a 20-second "Are you okay?" in the helmet, so a false alarm costs the rider one "I am okay" or a button press. The pilot's first metric is false alarms per 100 km on real roads. On 4.8 hours of real public two-wheeler recordings with no crash in them, the model, which never saw any of them, starts 16.8 "Are you okay?" checks an hour. Training on real Indonesian no-crash rides cut that to 5.2, but that data has no licence file, so we took it out; the pilot's licensed rides are the fix. Fast riding on cobblestones is the worst case: 20 checks in 9 minutes.

**99.8% sounds too good.**
It is on simulated traces, which are cleaner than real roads (95% interval 99.1 to 100% on 600 simulated crashes). We say so on the slide. It is an upper bound on what the approach can do, not a field claim. The useful part is the comparison on the same rides: a simple threshold rule (peak g, tilt, stillness) catches 52% overall and only 16% of crashes where the bike stays upright; the model catches those. The alert threshold (0.31) was chosen on a separate validation set, not on the test sets.

**What if the phone is in a pocket or a bag, not on the mount?**
The motion looks different from the mounted phone we trained on, so we do not claim it works there yet. Even a loose mount raises simulated false alarms to 18.6%. The app asks riders to use the mount. Real pocket and bag data is a pilot item; the optional helmet pod (its own motion sensor, under about ₹1,000 in parts, estimate) covers riders who will not mount the phone.

**What if the phone is destroyed or thrown away?**
No SOS. We list it as a failure. The helmet pod is the answer we would test.

**Why a random forest and not deep learning?**
Nine physical features (peak g, rotation, time above 2.5 g, tilt change, stillness after, speed before and after, jerk) are enough to separate the simulated events; the forest (100 trees) is small enough to run in a phone browser, takes about 0.19 ms per decision (measured in plain Python; the browser was not timed), and we can explain each decision. If real data needs more, the feature pipeline is the same.

## The SOS and the relay

**How long does the SOS take?**
With signal: the app decides about 4.5 s after the hit, then the rider has 20 s to cancel, so a silent rider's SOS leaves the phone about 25 s after the crash. Our latency study (`outputs/latency_study.json`, simulated) found a "fast lane" that starts the voice check at about 2 s and keeps the 4.5 s decision for the SOS: about 22 s, with no crashes missed compared with today. It is studied, not yet in the app. The study's own conclusion: the 20 s countdown, not the model, sets how fast an SOS goes out, and compute (about 0.19 ms per decision) is not the bottleneck.

**Why not decide right after the hit?**
Deciding at 1.5 to 2 s works on our simulator, but if real crashed bikes go still sooner than we simulated, a 2 s decision catches 94% instead of 99.7% (82.5% at 1.5 s). Waiting a few seconds is cheap insurance; the fast lane gets most of the speed without that risk.

**What are the limits of the no-signal relay?**
It needs other riders with the app to pass by. Our Monte Carlo (assumptions in `ridesaathi/relay/sim.py`: 70% chance of a handover when two phones pass, carrier at 50 km/h, no-signal stretch 2 to 12 km) says: on a busy road even 1% of vehicles with the app gets most SOS messages out within 30 minutes; on a quiet rural road (60 vehicles an hour) with 1% adoption, half take over 47 minutes and 1 in 10 over two hours. We show that limit on the slide and the app tells the rider. The SOS also goes out on its own the moment the phone itself finds signal.

**Does the Bluetooth relay work in a browser?**
No. A browser can scan for Bluetooth devices on some phones (Web Bluetooth) but cannot advertise, and a relaying phone must advertise. The relay needs the native app. In the web app, the SOS waits on the phone and sends when signal returns; the packet format, de-duplication and hop limit are real code and tested; the relay delivery times are simulated. On Android, extended Bluetooth LE advertising (needed for 32 bytes; the legacy limit is 31) depends on the phone's Bluetooth hardware, so the native app must fall back to a split packet on older phones (not built).

**Could someone fake an SOS?**
Today, yes: packets are not signed. Before any real dispatch, each install needs its own key and the gateway checks the signature. That is on the "where it fails" slide. In the pilot, SOS messages only reach a test inbox.

**Does it replace 108 or 112?**
No. It assists them. The hospital is a suggestion for the dispatcher, who decides. The pilot places no real 108 calls.

## Hospital suggestion

**How is the hospital data verified?**
Today it is a SAMPLE list we made up, and the app says so. Week 1 of the pilot confirms, by calling each hospital on the corridor, what they can treat around the clock (trauma level, CT, neurosurgery, blood bank). Public facility lists can seed it, but we would not trust a list without that check. It stays a suggestion, with the extra minutes over the nearest hospital shown.

**Why not just send the ambulance to the nearest hospital?**
Sometimes that is right, and the router does it: it picks a trauma-capable hospital only if the extra drive is 20 minutes or less, otherwise the nearest one with a "transfer needed" flag. In the Sangli study, not knowing where to go was 14.6% of the delays.

## Near-miss engine (before the crash)

**Does hard braking really predict crashes?**
Harsh braking is a widely used surrogate safety measure in traffic research, but whether it predicts serious crashes on Indian roads is exactly what we have not shown yet. Our evaluation is on a synthetic city where we planted the danger spots, so it shows the engine finds spots where braking is unusual, fast and without many false flags (10 of 10 in 7 days; held-out cities in 14 and 28 days; 2 of 12 flags at 4 weeks were not planted spots). Week 4 of the pilot compares hotspots with the city's recorded crash locations.

**Busy roads have more braking. Won't you just flag busy roads?**
No: the engine counts hard brakes per vehicle that passes, and compares each spot with what is normal for that kind of spot (mid-block, junction, or a place where vehicles stop anyway, like a signal or bus stop). It flags a spot only when the chance that its risk is over twice normal is at least 95% and it has at least 4 brakes, so a spot seen by a handful of vehicles is not over-flagged.

**Where does the fleet data come from?**
From fleets that already log GPS once a second: buses, autos, delivery bikes, cabs. We have no data-sharing agreement with any fleet today; getting eight weeks of one ward's data is one of our asks. The engine reads a plain CSV (trip, time, lat, lon, speed), so any fleet export works.

**A small fleet?**
Slower. With 50 vehicles instead of 150 (simulated), 90% of the planted spots were flagged by day 28 instead of all of them by day 7. Each hotspot carries its confidence, and more fleets feeding the same map make it faster.

**How do cities act on a hotspot?**
The dashboard ranks hotspots and gives the evidence (hard brakes per 1,000 passes against normal, confidence) and a suggested fix: a raised zebra crossing with a speed table, signs and lighting for mid-block spots; a junction safety audit for junctions. It exports GeoJSON and CSV for the city's own GIS. The engineer still visits the site. Then the same data checks the fix: braking at that spot should drop within weeks.

## Privacy

**What ride data leaves the phone?**
Only if the rider turns on "Share anonymous ride data": position and speed once a second, no name, a random device id. Crash detection, the camera and the voice check never need the network. The server folds each uploaded ride into the near-miss map's counts per 20 m cell (passes, hard brakes, travel directions) and remembers only a trip id, so a retried upload is not counted twice; it does not write the trace to disk (`add_ride` in `ridesaathi/server.py`).

**GPS traces can identify where someone lives.**
True, even without a name. For a real deployment we would drop the first and last few hundred metres of every trip on the phone before upload, and keep only the cell counts on the server. Neither is a claim about today's build beyond what is above; it is on the pilot checklist.

**And the dashcam clip?**
It stays on the victim's phone for responders. It is not uploaded.

## Phone, battery, the web app

**Battery?**
Not measured yet; we will not guess. The crash check uses only the motion sensors. The camera is optional and is the heavy part. In the web app the screen stays on during a ride (wake lock), like a navigation app on a mount. The pilot logs battery use per hour with and without the camera.

**Why a web app?**
Anyone can try it from a link, today, with no install: good for a hackathon and a pilot. The native app is needed for the Bluetooth relay and for sensing with the screen off.

**Which phones?**
Any recent phone browser with motion sensors. The camera detector (COCO-SSD) runs on the phone; slower phones run it at fewer frames a second. Per-frame time on phones has not been measured yet: say so, and say the pilot measures it.

## Competition and scale

**Why not just Google Maps?**
Navigation apps warn about speed cameras and reported incidents, and can find the nearest hospital. They do not check a two-wheeler rider for a crash, ask "Are you okay?" in the helmet, carry an SOS out of a no-signal stretch, or tell a city which unmarked crossing is causing hard braking.

**Why not eCall?**
eCall is built into new cars in the EU: it calls emergency services after a car crash over the mobile network. It is for cars, needs a network, and is not on India's two-wheelers. Phone crash detection on some phones and watches is also built mainly for car crashes. RideSaathi is built for a two-wheeler rider on a phone they already own.

**What does it cost to scale?**
For a rider: nothing beyond a phone mount (a few hundred rupees, estimate). For a city: one small server; the map is a few count grids, so adding a ride costs little and re-scoring the whole simulated city took about 0.3 s on a CPU. Detection runs on phones, so the server does not grow with riders' crash checks. SMS to contacts is the main running cost; we have not priced it.

**Who pays?**
Not decided, and we would not pretend otherwise. Candidates: cities (for the hotspot map), fleets (rider safety), insurers. The pilot tests value before price.

**What is new here?**
Each piece exists somewhere: phone crash detection, dashcams, blackspot audits, mesh messaging. The new part is putting them together for Indian two-wheeler riders on phones they own: acting on near-misses instead of deaths, a voice check in the helmet in Hindi or English, an SOS that leaves dead zones through passing riders, and a trauma-aware hospital suggestion for the dispatcher.

## If something breaks during the live demo

- The demo ride is deterministic: reload `?demo=1&speed=2`.
- If the server is down, the rider app still runs the demo from `app/data/`; the SOS waits in "SOS waiting to send" and the inbox shows nothing. Say so and move on to the deck.
- The deck works offline from `RideSaathi_deck.pdf`.
