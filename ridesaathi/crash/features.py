"""Features for telling a crash from potholes, speed breakers, hard braking and a dropped phone.

The detector is triggered by a sharp acceleration peak. It then waits ~4.5 s and
asks three questions the classifier learns to weigh:
  1. How hard and how rotational was the impact?
  2. Did the phone's orientation change and STAY changed (bike on its side)?
  3. Did everything go still and did GPS speed drop to zero while the rider had been moving?
Potholes and speed breakers give big spikes but answer "no" to 2 and 3.
"""
from __future__ import annotations

import numpy as np

FEATURE_NAMES = [
    "peak_acc_g",
    "peak_gyro_dps",
    "time_above_2p5g_s",
    "orientation_change_deg",
    "post_acc_std_g",
    "post_gyro_mean_dps",
    "speed_before_kmh",
    "speed_after_kmh",
    "max_jerk_g_per_s",
]

TRIGGER_G = 2.5


def _angle_deg(a, b):
    a = a / (np.linalg.norm(a) + 1e-9)
    b = b / (np.linalg.norm(b) + 1e-9)
    return float(np.degrees(np.arccos(np.clip(np.dot(a, b), -1, 1))))


def extract(trace: dict) -> np.ndarray:
    fs = trace["fs"]
    acc, gyro, speed = trace["acc"], trace["gyro"], trace["speed"]
    amag = np.linalg.norm(acc, axis=1)
    gmag = np.linalg.norm(gyro, axis=1)
    p = int(np.argmax(amag))
    n = len(amag)

    def win(a, b):
        lo = min(max(0, p + int(a * fs)), n - 5)
        hi = max(min(n, p + int(b * fs)), lo + 5)
        return slice(lo, hi)

    pre, post = win(-2.5, -0.5), win(2.0, 4.5)
    imp = win(-0.3, 1.5)
    grav_pre = acc[pre].mean(axis=0)
    grav_post = acc[post].mean(axis=0)
    jerk = np.abs(np.diff(amag[imp])) * fs if amag[imp].size > 1 else np.array([0.0])
    return np.array(
        [
            amag.max(),
            gmag[imp].max(),
            (amag[imp] > TRIGGER_G).sum() / fs,
            _angle_deg(grav_pre, grav_post),
            amag[post].std(),
            gmag[post].mean(),
            float(np.mean(speed[pre])),
            float(np.mean(speed[post])),
            float(jerk.max()),
        ],
        dtype=np.float32,
    )


def triggered(trace: dict) -> bool:
    return bool(np.linalg.norm(trace["acc"], axis=1).max() > TRIGGER_G)
