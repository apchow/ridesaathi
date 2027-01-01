"""Near-miss engine: find dangerous spots (such as unmarked pedestrian crossings)
from the hard braking already recorded in fleet and rider GPS traces, before
they become fatal blackspots.

  city.py      synthetic city used for testing (street grid, signals, planted conflict points)
  fleet.py     simulated fleet telemetry: 1 Hz GPS position and speed per trip
  detect.py    hard-brake events from GPS speed
  hotspots.py  exposure-normalised hotspot scoring (empirical Bayes), works on any telemetry CSV
  blackspot.py the current practice baseline: wait for 3 years of serious crashes
  evaluate.py  how fast each approach finds the planted danger spots
"""
