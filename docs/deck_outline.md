# RideSaathi deck outline (10 slides)

1. **Title.** RideSaathi: a phone-based crash and hazard assist for two-wheeler riders. Theme 3, Emergency care. Team names.
2. **The problem.** Two-wheeler riders were 46.2% of road deaths in 2024; 70.8% of deaths were on rural roads. In Sangli, only 20.6% of victims reached hospital within an hour; transport delay was the top cause (33%). One picture: a lone rider on a rural road at night, no signal bars.
3. **Who we help.** Riders who travel alone: delivery riders, students, rural commuters. What they already carry: a phone, often a Bluetooth headset, sometimes a dashcam.
4. **The idea in one picture.** The architecture diagram (`docs/architecture.md`): dashcam + phone sensors + helmet headset, all decisions on the phone, network only for SOS.
5. **Crash detection that knows a pothole.** The scenario A plot; held-out results; the rule baseline misses upright crashes (catches 16.5%).
6. **"Are you okay?" then SOS.** The 20 s voice check in Hindi and English (play 3 seconds of a WAV), the SOS bundle, trauma-aware hospital choice.
7. **No signal? Passing riders carry it.** The relay sweep plot. Honest line: on quiet roads with few app users it can take over an hour.
8. **What is new.** Compared with Ride Vision (camera + mirror LEDs, eCall planned), ordinary dashcams and phone crash detection: phone-only, works with gear riders already own, Bluetooth relay in dead zones, trauma-capable routing, Indian languages.
9. **Where it fails, and cost.** The failures table (night/rain camera pause, rough-road false alarms at 23-25% for two hard cases on simulated rough roads, phone thrown away, quiet roads). Cost: nothing beyond a mount; optional parts with approximate prices.
10. **Pilot and ask.** Four-week corridor pilot with 20-30 riders; what we will measure; what we need (a riding group or delivery fleet, hospital confirmation, real crash data access).
