"""Hard-brake events from ordinary GPS telemetry (1 Hz position and speed).

This is what fleets and phones already record. No new hardware.

An event is a 1-second speed drop of at least HARD_BRAKE_MPS2 (3.0 m/s^2, about
0.3 g) starting from at least 15 km/h, with a total drop of at least 9 km/h.
Commercial telematics systems flag "harsh braking" at roughly 0.3-0.45 g; we
take the low end so that near-misses are not missed. Consecutive braking
seconds are one event.

The event is placed where the vehicle reached its lowest speed within 4 s after
the braking started: where it stopped or slowed for whatever was in the road,
which is close to the conflict point.

The same algorithm runs on the phone in app/js/engine/brake.js; tests check
that both give the same events.
"""
from __future__ import annotations

import numpy as np

HARD_BRAKE_MPS2 = 3.0
MIN_SPEED_BEFORE_MPS = 15 / 3.6
MIN_DROP_MPS = 9 / 3.6
LOOKAHEAD_S = 4
MAX_DT_S = 2.5  # a gap longer than this in the data splits the trace

EVENT_FIELDS = ("trip", "t", "lat", "lon", "v_before_mps", "v_min_mps", "peak_decel_mps2", "heading_deg")


def _heading(lat0, lon0, lat1, lon1) -> float:
    """Compass heading in degrees from point 0 to point 1 (flat-earth, short distances)."""
    dy = (lat1 - lat0) * 111_320.0
    dx = (lon1 - lon0) * 111_320.0 * np.cos(np.radians((lat0 + lat1) / 2))
    if abs(dx) + abs(dy) < 1e-9:
        return float("nan")
    return float((np.degrees(np.arctan2(dx, dy)) + 360.0) % 360.0)


def hard_brakes(trip, t, lat, lon, speed) -> list[dict]:
    """Find hard-brake events.

    trip: trip or vehicle id per sample (samples of one trip must be contiguous and time-ordered)
    t: seconds; lat, lon: degrees; speed: m/s.
    """
    trip = np.asarray(trip)
    t = np.asarray(t, dtype=float)
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    v = np.asarray(speed, dtype=float)
    n = len(t)
    if n < 2:
        return []
    dt = np.diff(t)
    same = (trip[1:] == trip[:-1]) & (dt > 0.2) & (dt <= MAX_DT_S)
    with np.errstate(divide="ignore", invalid="ignore"):
        dec = np.where(same, (v[:-1] - v[1:]) / np.where(dt > 0, dt, 1), 0.0)
    cand = same & (dec >= HARD_BRAKE_MPS2)
    idx = np.flatnonzero(cand)
    events = []
    i = 0
    while i < len(idx):
        j = i
        while j + 1 < len(idx) and idx[j + 1] == idx[j] + 1:
            j += 1
        start = idx[i]  # sample before the first braking second
        end = idx[j] + 1  # sample after the last braking second
        if v[start] >= MIN_SPEED_BEFORE_MPS:
            # lowest speed within LOOKAHEAD_S samples after the brake, same trip, no gaps
            m = end
            k = end
            while k + 1 < n and k + 1 - end <= LOOKAHEAD_S and same[k]:
                k += 1
                if v[k] < v[m]:
                    m = k
            if v[start] - v[m] >= MIN_DROP_MPS:
                h = _heading(lat[start], lon[start], lat[m], lon[m])
                if np.isnan(h) and start > 0 and same[start - 1]:
                    h = _heading(lat[start - 1], lon[start - 1], lat[start], lon[start])
                events.append({
                    "trip": trip[start].item() if hasattr(trip[start], "item") else trip[start],
                    "t": float(t[m]), "lat": float(lat[m]), "lon": float(lon[m]),
                    "v_before_mps": round(float(v[start]), 3), "v_min_mps": round(float(v[m]), 3),
                    "peak_decel_mps2": round(float(dec[start:end].max()), 3),
                    "heading_deg": None if np.isnan(h) else round(h, 1),
                })
        i = j + 1
    return events
