# RideSaathi demo video script (2 minutes)

Everything on screen comes from this repository (`python demo.py` and the module commands in the README).

## 0:00-0:20 Problem (20 s)
**Screen:** slide 2 statistics, then a rural road with no signal bars.
**Voice:** "Nearly half of India's road deaths are two-wheeler riders, and most deaths happen on rural roads. In one Maharashtra study only one victim in five reached hospital within the first hour. If you fall alone, out of signal, nobody may know."

## 0:20-1:30 Working solution (70 s)
**0:20-0:30 Screen:** architecture diagram.
**Voice:** "RideSaathi runs on the rider's own phone, with the helmet headset and an optional dashcam. Every decision happens on the phone."

**0:30-0:45 Screen:** terminal, `python demo.py`, scenario A's first line (vehicle closing alert); play `vehicle_ahead_hi.wav`.
**Voice:** "While riding, it speaks up only when a vehicle ahead is closing in under two seconds, and it pauses instead of guessing at night."

**0:45-1:05 Screen:** the scenario A plot, then the motion event and the check prompt; play `check_hi.wav`.
**Voice:** "Here the rider falls. The model reads the motion sensors and tells a fall from a pothole. Scenario B, a pothole and a stop, raises nothing. Then the helmet asks: are you okay? The rider has twenty seconds to cancel, as in scenario C."

**1:05-1:30 Screen:** scenario A's SOS lines, then the relay sweep plot, then the router output.
**Voice:** "No answer, and no signal. The phone passes the SOS over Bluetooth to a passing rider with the app, who delivers it on reaching signal; in this run, 22 minutes later. It suggests a trauma centre with a CT scanner, not just the nearest clinic."

## 1:30-2:00 Impact and next steps (30 s)
**Screen:** failures table, then the pilot plan.
**Voice:** "All these figures are simulated, and we show where it fails: rough roads raise false alarms, and quiet roads slow the relay. Next is a four-week pilot with 20 to 30 riders on one rural corridor, measuring false alarms per 100 km and relay delivery times. The code, results and costs are all in the repository."
