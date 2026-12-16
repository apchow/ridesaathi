"""Simulated two-wheeler motion traces for crash-vs-road-event classification.

IMPORTANT: these traces are SIMULATED. They follow the broad shape of each
event (a short vertical spike for a pothole, two bumps for a speed breaker, a
large multi-axis impact followed by a lasting change in orientation and
stillness for a fall), but they are not recordings. Accuracy measured on them
is NOT field accuracy. See README "Results and where it fails".

Each trace is 8 s at 100 Hz with the event peak near t = 3 s.
Channels: ax, ay, az (g, phone frame, z up when mounted), gx, gy, gz (deg/s),
speed (km/h, from GPS, 1 Hz held).
"""
from __future__ import annotations

import numpy as np

FS = 100  # Hz
DURATION_S = 8.0
EVENT_T = 3.0
N = int(FS * DURATION_S)

CLASSES = [
    "normal",
    "pothole",
    "speed_breaker",
    "hard_brake",
    "phone_drop_at_stop",
    "pothole_then_stop",
    "tipover_parked",
    "crash_fall",
    "crash_collision",
    "crash_upright",
]
CRASH_CLASSES = {"crash_fall", "crash_collision", "crash_upright"}
# Hard cases on purpose:
#  pothole_then_stop  - big hit, then the rider stops to look (still, speed 0, but bike upright)
#  tipover_parked     - bike falls over on its stand while parked (orientation changes, but speed was 0)
#  crash_upright      - rider thrown off but the bike stays upright or leans on a kerb (small tilt)
# Any trace may also lose GPS (speed reads 0 throughout), as happens under trees and in cuttings.
GPS_DROPOUT_P = 0.1


def _road_noise(rng, roughness):
    """Broadband vibration; roughness ~0.05 (smooth) to 0.35 (broken rural road)."""
    acc = rng.normal(0, roughness, size=(N, 3))
    acc[:, 2] *= 1.6  # vertical vibration dominates
    gyro = rng.normal(0, 6 + 40 * roughness, size=(N, 3))
    return acc, gyro


def _rotate_gravity(roll_deg, pitch_deg):
    r, p = np.radians(roll_deg), np.radians(pitch_deg)
    # gravity vector in phone frame after roll (about x) and pitch (about y)
    return np.stack([-np.sin(p), np.sin(r) * np.cos(p), np.cos(r) * np.cos(p)], axis=-1)


def _pulse(t, t0, width):
    return np.exp(-0.5 * ((t - t0) / width) ** 2)


def simulate(label: str, rng: np.random.Generator, roughness: float | None = None) -> dict:
    if label not in CLASSES:
        raise ValueError(label)
    if roughness is None:
        roughness = rng.uniform(0.05, 0.25)
    t = np.arange(N) / FS
    acc_n, gyro_n = _road_noise(rng, roughness)
    roll = np.full(N, rng.normal(0, 3))
    pitch = np.full(N, rng.normal(0, 3))
    extra_acc = np.zeros((N, 3))
    extra_gyro = np.zeros((N, 3))
    speed_before = rng.uniform(20, 70)
    speed = np.full(N, speed_before)
    still_after = False
    t0 = EVENT_T + rng.normal(0, 0.1)

    if label == "normal":
        pass
    elif label == "pothole":
        amp = rng.uniform(1.5, 5.0)
        extra_acc[:, 2] += amp * _pulse(t, t0, rng.uniform(0.02, 0.05))
        extra_acc[:, 0] += 0.4 * amp * _pulse(t, t0 + 0.02, 0.03) * rng.choice([-1, 1])
        extra_gyro[:, 1] += rng.uniform(40, 140) * _pulse(t, t0, 0.04)
        speed[t > t0] -= rng.uniform(0, 5)
    elif label == "speed_breaker":
        gap = rng.uniform(1.2, 1.4) / max(speed_before / 3.6, 3)  # wheelbase / speed
        gap = max(gap, 0.08) * rng.uniform(1, 4)
        amp = rng.uniform(1.0, 3.5)
        for k, tk in enumerate([t0, t0 + gap]):
            extra_acc[:, 2] += amp * (1 - 0.2 * k) * _pulse(t, tk, rng.uniform(0.05, 0.12))
            extra_gyro[:, 1] += rng.uniform(30, 110) * (-1) ** k * _pulse(t, tk, 0.08)
        speed[t > t0 - 1.5] = np.maximum(speed_before - rng.uniform(10, 25), 8)
    elif label == "hard_brake":
        dur = rng.uniform(1.0, 3.0)
        decel = rng.uniform(0.5, 1.0)
        mask = (t > t0) & (t < t0 + dur)
        extra_acc[mask, 0] -= decel
        pitch[mask] += rng.uniform(2, 8)
        speed = np.where(t > t0, np.maximum(speed_before - decel * 9.81 * 3.6 * (t - t0), rng.uniform(0, 15)), speed)
    elif label == "phone_drop_at_stop":
        speed[:] = 0.0
        speed_before = 0.0
        ff = (t > t0 - 0.35) & (t < t0)
        acc_n[ff] *= 0.1
        extra_acc[ff, 2] -= 1.0  # free fall cancels gravity
        amp = rng.uniform(4, 18)
        extra_acc += amp * _pulse(t, t0, 0.015)[:, None] * rng.normal(0, 1, 3)
        extra_gyro += rng.uniform(100, 500) * _pulse(t, t0 - 0.1, 0.12)[:, None] * rng.normal(0, 1, 3)
        new_roll = rng.choice([0, 180, 90]) + rng.normal(0, 10)
        roll[t > t0] = new_roll
        still_after = True
    elif label == "pothole_then_stop":
        amp = rng.uniform(3.0, 6.0)
        extra_acc[:, 2] += amp * _pulse(t, t0, rng.uniform(0.02, 0.05))
        extra_gyro[:, 1] += rng.uniform(60, 180) * _pulse(t, t0, 0.05)
        speed = np.where(t > t0 + rng.uniform(1.0, 2.0), 0.0, speed)
        roll[t > t0 + 1.5] += rng.uniform(-12, 12)  # rider leans the bike on a foot
        still_after = True
    elif label == "tipover_parked":
        speed[:] = 0.0
        speed_before = 0.0
        amp = rng.uniform(2.6, 7.0)
        extra_acc += amp * _pulse(t, t0, 0.04)[:, None] * np.array([0.3, 1.0, 0.6])
        extra_gyro[:, 0] += rng.uniform(80, 250) * _pulse(t, t0 - 0.3, 0.25)
        ramp = np.clip((t - (t0 - 0.6)) / 0.6, 0, 1)
        roll = roll + ramp * rng.choice([-1, 1]) * rng.uniform(60, 95)
        still_after = True
    elif label in CRASH_CLASSES:
        if label == "crash_upright":
            amp = rng.uniform(2.6, 8.0)
            axis_w = np.array([1.0, 0.5, 0.5])
            roll_rate = rng.uniform(40, 200)
        elif label == "crash_fall":
            amp = rng.uniform(3.0, 9.0)
            axis_w = np.array([0.6, 1.0, 0.8])
            roll_rate = rng.uniform(150, 450)
        else:
            amp = rng.uniform(6.0, 20.0)
            axis_w = np.array([1.0, 0.7, 0.7])
            roll_rate = rng.uniform(200, 700)
        dirs = rng.normal(0, 1, 3) * axis_w
        dirs /= np.linalg.norm(dirs)
        extra_acc += amp * _pulse(t, t0, rng.uniform(0.03, 0.08))[:, None] * dirs
        # tumbling / sliding for 0.5 to 2 s
        slide = rng.uniform(0.5, 2.0)
        sm = (t > t0) & (t < t0 + slide)
        extra_acc[sm] += rng.normal(0, rng.uniform(0.5, 1.5), size=(sm.sum(), 3))
        extra_gyro += roll_rate * _pulse(t, t0 + 0.2, 0.25)[:, None] * rng.normal(0, 1, 3)
        if label == "crash_upright":
            final_roll = rng.choice([-1, 1]) * rng.uniform(5, 35)
        else:
            final_roll = rng.choice([-1, 1]) * rng.uniform(55, 100)
        ramp = np.clip((t - t0) / max(slide, 0.3), 0, 1)
        roll = roll * (1 - ramp) + final_roll * ramp
        pitch = pitch + ramp * rng.normal(0, 20)
        speed = np.where(t > t0 + 1.0, 0.0, speed)
        # a conscious rider may get up and move the phone: not always still
        still_after = rng.random() > 0.2

    grav = _rotate_gravity(roll, pitch)
    acc = grav + acc_n + extra_acc
    gyro = gyro_n + extra_gyro
    if still_after:
        after = t > t0 + (2.0 if label in CRASH_CLASSES else 0.5)
        acc[after] = grav[after] + rng.normal(0, 0.01, size=(after.sum(), 3))
        gyro[after] = rng.normal(0, 0.8, size=(after.sum(), 3))
    if rng.random() < GPS_DROPOUT_P:
        speed = np.zeros_like(speed)
    # GPS speed is ~1 Hz: hold each second's value
    speed_1hz = speed[(np.arange(N) // FS) * FS]
    return {
        "label": label,
        "fs": FS,
        "acc": acc.astype(np.float32),
        "gyro": gyro.astype(np.float32),
        "speed": speed_1hz.astype(np.float32),
        "roughness": float(roughness),
    }


def make_dataset(n_per_class: int, seed: int, roughness_range=(0.05, 0.25)):
    rng = np.random.default_rng(seed)
    traces = []
    for label in CLASSES:
        for _ in range(n_per_class):
            traces.append(simulate(label, rng, rng.uniform(*roughness_range)))
    return traces
