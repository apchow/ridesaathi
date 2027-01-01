# RideSaathi: idea submission (Stage 1)

Paste each section into the matching field of the submission form. Every number marked *simulated* comes from this repository, not from the field.

## 1. Theme

Theme 03: Emergency Care that Saves Crash Victims (crash detection, emergency alerts, ambulance routing).

## 2. Problem definition

When a two-wheeler rider crashes alone on a rural road, especially at night or where there is no mobile signal, nobody may know for a long time, and the golden hour is lost. Even when help is called, the victim is often taken to the nearest clinic rather than a hospital that can treat trauma.

## 3. Road users and place

Who: two-wheeler riders who travel alone: delivery riders, students and rural commuters. They were 46.2% of India's road deaths in 2024 (MoRTH figures quoted by the organisers).
Where: rural roads and highways, which had 70.8% of road deaths, and stretches with no mobile signal.
When: at night and on quiet roads, when there is no passer-by to see the fall or call 108/112.

## 4. Proposed solution

RideSaathi turns the rider's own phone into a crash and hazard assist, using what riders already carry: the phone on its mount, a Bluetooth helmet headset and, optionally, a dashcam. All detection runs on the phone, offline.

1. A model on the phone's motion sensors tells a fall or collision apart from a pothole, speed breaker, hard brake or dropped phone.
2. The helmet asks "Are you okay?" in Hindi or English. The rider has 20 seconds to cancel by voice or button.
3. If there is no answer, it sends an SOS with location, time, severity, the last 10 s of dashcam video and a suggested hospital.
4. With no signal, the phone passes the SOS over Bluetooth to any passing vehicle with the app, which delivers it once it reaches signal.
5. It suggests a hospital that can treat trauma (CT, 24x7 trauma care) when it is within 20 extra minutes of the nearest one, and otherwise the nearest one with a transfer flag.
6. While riding, it gives a short voice alert only when a vehicle ahead is closing in under 2 seconds, and pauses alerts when the camera cannot see well.

## 5. Novelty

- Works with a phone and gear riders already own. No new vehicle hardware and no subscription.
- Store-and-forward SOS over Bluetooth through passing riders, for dead zones where phone crash detection and eCall cannot send.
- Trauma-capable routing that weighs extra travel time against hospital capability, given to the dispatcher as a suggestion.
- A voice check in Indian languages through the helmet, so a false alarm costs the rider one word, not an ambulance trip.
- Honest about limits: camera alerts switch off in low visibility instead of guessing.

## 6. Road safety impact

Target outcome: shorter time from a solo crash to the alert reaching help, and more serious crash victims reaching a trauma-capable hospital within the first hour.
How we measure it in a pilot (20 to 30 riders on one rural corridor, 4 weeks; staged SOS drops, no real 108 calls):
- time from a staged fall to the SOS reaching the test inbox, inside and outside signal;
- share of staged SOS drops in dead zones delivered within 30 minutes;
- false crash alarms per 100 km and how many the rider cancels;
- hazard alerts per hour of riding (target: rare enough that riders keep them on).

## 7. Evidence

- Organisers' figures (MoRTH 2024): two-wheeler riders 46.2% of road deaths; 70.8% of deaths on rural roads; crash severity 36.3 deaths per 100 accidents in 2024, up from 21.6 in 2005.
- Sangli, Maharashtra study (PMC11896012): only 20.6% of victims reached hospital within the first hour; the main causes of delay were transport (33%), money (30.5%) and not knowing where to go (14.6%).
- Our proof of concept (*simulated* data): the crash model catches 99.8% of simulated crashes with 0.1% false alarms on held-out traces, against 53% for a threshold rule, which misses crashes where the bike stays upright. On rougher roads than in training, false alarms rise to 7.5%, 23% for a pothole followed by a stop and 25.5% for a parked bike tipping over. We report this as a known failure.
- Relay (*simulated*, stated assumptions): with 2% of vehicles carrying the app, 52% of SOS messages leave a dead zone within 30 minutes on a quiet road (60 vehicles/h), and 97% on a road with 300 vehicles/h.
- Real two-wheeler motion data (JIIT New Delhi, IEEE DataPort, CC BY 4.0) is the next test set.

## 8. Feasibility

Who deploys it: first, delivery fleets and riding groups, who can require it for their riders; then state emergency services (108) as a source of located, graded SOS alerts, and insurers or two-wheeler makers who can bundle it.
Rough cost: the app is free to the rider; the base version needs only a phone mount (a few hundred rupees, approximate). A helmet headset (from about ₹1,500) and a Wi-Fi dashcam are optional and often already owned. The optional pilot helmet pod (ESP32, motion sensor, battery) is under ₹1,000 in parts (approximate). Detection needs no server; only SOS delivery uses the network.
What it takes after the pilot: a verified hospital capability list per district, agreement with a 108 operator on the alert format, and real-road data to retrain the crash model.
