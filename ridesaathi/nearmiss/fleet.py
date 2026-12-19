"""Simulated fleet telemetry on the synthetic city: 1 Hz GPS position and speed
per trip, as buses, autos, delivery bikes and cabs already record it.

Speed along each route is the cruise speed capped by braking/accelerating
envelopes around "slow events":
  * signalised junctions: stop with some probability (dwell 5-45 s), usually gentle braking,
  * turns: slow to about 15 km/h,
  * planted conflict points: a hard brake with probability p_conflict per pass
    (someone crossing where there is no crossing), otherwise sometimes a gentle slow-down,
  * background hard brakes anywhere (dogs, cut-ins, potholes): a Poisson rate per km.
Measured speed and position get GPS noise. The engine only sees trip id, time,
lat, lon and speed: never the events.

All rates are assumptions chosen to be plausible, not measured.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .city import City, to_latlon

VEHICLE_TYPES = {  # cruise speed range m/s, share of fleet
    "bus": ((6.5, 9.0), 0.25),
    "auto": ((7.0, 10.0), 0.30),
    "delivery_bike": ((8.0, 12.0), 0.30),
    "cab": ((8.5, 12.5), 0.15),
}
ACCEL = 1.2  # m/s^2 pulling away
END_DECEL = 1.5


@dataclass
class FleetParams:
    vehicles: int = 150
    trips_per_vehicle_day: int = 6
    days: int = 28
    gps_pos_sigma_m: float = 4.0
    gps_speed_sigma: float = 0.3
    background_hard_brakes_per_km: float = 0.04
    signal_stop_prob: float = 0.45
    seed: int = 1


def _route(city: City, rng) -> np.ndarray:
    """Polyline (k, 2) in metres along the street grid between two random junctions."""
    while True:
        a = (int(rng.integers(0, city.nx)), int(rng.integers(0, city.ny)))
        b = (int(rng.integers(0, city.nx)), int(rng.integers(0, city.ny)))
        if abs(a[0] - b[0]) + abs(a[1] - b[1]) >= 3:
            break
    shape = rng.integers(0, 3)
    if shape == 0:  # x then y
        corners = [a, (b[0], a[1]), b]
    elif shape == 1:  # y then x
        corners = [a, (a[0], b[1]), b]
    else:  # x part, y, rest of x
        mid = int(rng.integers(min(a[0], b[0]), max(a[0], b[0]) + 1))
        corners = [a, (mid, a[1]), (mid, b[1]), b]
    nodes = [corners[0]]
    for c in corners[1:]:
        p = nodes[-1]
        while p != c:
            p = (p[0] + int(np.sign(c[0] - p[0])), p[1] + int(np.sign(c[1] - p[1])))
            nodes.append(p)
    return np.array([city.node_xy(i, j) for i, j in nodes], dtype=float), nodes


def _project_zones(city: City, poly: np.ndarray, cum: np.ndarray):
    """Along-route distance of each conflict zone that lies on the route."""
    out = []
    for z in city.zones:
        for k in range(len(poly) - 1):
            p, q = poly[k], poly[k + 1]
            d = q - p
            L = float(np.hypot(*d))
            if L == 0:
                continue
            u = float(np.dot([z.x - p[0], z.y - p[1]], d) / (L * L))
            if 0 <= u <= 1:
                proj = p + u * d
                if np.hypot(z.x - proj[0], z.y - proj[1]) < 1.0:
                    out.append((z, cum[k] + u * L))
                    break
    return out


def simulate_trip(city: City, rng, params: FleetParams, cruise: float):
    poly, nodes = _route(city, rng)
    seg = np.hypot(*np.diff(poly, axis=0).T)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    L = cum[-1]
    events = []  # (s, v_min, decel, dwell, kind)
    for k in range(1, len(nodes) - 1):
        s = cum[k]
        turn = (nodes[k][0] - nodes[k - 1][0], nodes[k][1] - nodes[k - 1][1]) != \
               (nodes[k + 1][0] - nodes[k][0], nodes[k + 1][1] - nodes[k][1])
        v_min, dec, dwell, kind = cruise, 0.0, 0.0, None
        if nodes[k] in city.signals and rng.random() < params.signal_stop_prob:
            v_min, dec, dwell, kind = 0.0, float(np.clip(rng.normal(1.8, 0.6), 0.8, 5.0)), float(rng.uniform(5, 45)), "signal_stop"
        elif nodes[k] not in city.signals:
            v_min, dec, kind = 0.6 * cruise, 1.0, "junction_slow"
        if turn:
            v_min, dec, kind = min(v_min, 4.0), max(dec, 1.5), kind or "turn"
        if kind:
            events.append((s, v_min, dec, dwell, kind))
    for z, s in _project_zones(city, poly, cum):
        if rng.random() < z.p_conflict:
            v_min = float(rng.uniform(0, 0.35) * cruise)
            events.append((s, v_min, float(rng.uniform(3.2, 6.0)), float(rng.uniform(0, 4)) if v_min < 0.5 else 0.0,
                           f"conflict:{z.id}"))
        elif rng.random() < 0.4:
            events.append((s, 0.7 * cruise, 1.0, 0.0, f"slow:{z.id}"))
    nb = rng.poisson(params.background_hard_brakes_per_km * L / 1000)
    for s in rng.uniform(30, max(L - 30, 31), size=nb):
        events.append((float(s), float(rng.uniform(0, 0.6) * cruise), float(rng.uniform(3.0, 5.5)), 0.0, "background"))

    # speed envelope on a 1 m grid
    sg = np.arange(0.0, L + 1.0, 1.0)
    v = np.full_like(sg, cruise)
    v = np.minimum(v, np.sqrt(0.25 + 2 * ACCEL * sg))
    v = np.minimum(v, np.sqrt(2 * END_DECEL * np.maximum(L - sg, 0.0)))
    for s_e, v_min, dec, _, _ in events:
        before = sg <= s_e
        v[before] = np.minimum(v[before], np.sqrt(v_min ** 2 + 2 * dec * (s_e - sg[before])))
        after = ~before
        v[after] = np.minimum(v[after], np.sqrt(v_min ** 2 + 2 * ACCEL * (sg[after] - s_e)))
    # time to traverse each metre; dwell added at stop points
    dt = 1.0 / np.maximum(0.5 * (v[:-1] + v[1:]), 0.3)
    tt = np.concatenate([[0.0], np.cumsum(dt)])
    dwell_marks = []
    for s_e, v_min, dec, dwell, _ in events:
        if dwell > 0:
            k = int(min(np.searchsorted(sg, s_e), len(sg) - 1))
            tt[k:] += dwell
            dwell_marks.append((tt[k] - dwell, tt[k]))
    ts = np.arange(rng.uniform(0, 1), tt[-1], 1.0)
    s_t = np.interp(ts, tt, sg)
    v_t = np.interp(s_t, sg, v)
    for a, b in dwell_marks:
        v_t[(ts >= a) & (ts <= b)] = 0.0
    # position along the polyline
    k = np.clip(np.searchsorted(cum, s_t, side="right") - 1, 0, len(seg) - 1)
    u = (s_t - cum[k]) / np.where(seg[k] > 0, seg[k], 1)
    xy = poly[k] + (poly[k + 1] - poly[k]) * u[:, None]
    return ts, xy, v_t, events


def simulate_fleet(city: City, params: FleetParams = FleetParams()):
    """Returns dict of arrays: trip, day, t, lat, lon, speed (m/s); plus per-trip truth for checks."""
    rng = np.random.default_rng(params.seed)
    names = list(VEHICLE_TYPES)
    shares = np.array([VEHICLE_TYPES[n][1] for n in names])
    vtype = rng.choice(len(names), size=params.vehicles, p=shares / shares.sum())
    cruise_v = np.array([rng.uniform(*VEHICLE_TYPES[names[i]][0]) for i in vtype])
    out_t, out_x, out_y, out_v, out_trip, out_day = [], [], [], [], [], []
    truth = []
    trip_id = 0
    for day in range(params.days):
        t_day = day * 86400.0
        for veh in range(params.vehicles):
            t_cursor = t_day + 6 * 3600 + rng.uniform(0, 3600)
            for _ in range(params.trips_per_vehicle_day):
                cruise = float(cruise_v[veh] * rng.uniform(0.9, 1.1))
                ts, xy, v, ev = simulate_trip(city, rng, params, cruise)
                n = len(ts)
                out_t.append(t_cursor + ts)
                out_x.append(xy[:, 0] + rng.normal(0, params.gps_pos_sigma_m, n))
                out_y.append(xy[:, 1] + rng.normal(0, params.gps_pos_sigma_m, n))
                out_v.append(np.maximum(v + rng.normal(0, params.gps_speed_sigma, n), 0.0))
                out_trip.append(np.full(n, trip_id, dtype=np.int64))
                out_day.append(np.full(n, day, dtype=np.int16))
                truth.append({"trip": trip_id, "day": day, "events": [(round(e[0], 1), e[4]) for e in ev if e[4]]})
                trip_id += 1
                t_cursor += ts[-1] + rng.uniform(300, 2400)
    x = np.concatenate(out_x)
    y = np.concatenate(out_y)
    lat, lon = to_latlon(x, y)
    return {
        "trip": np.concatenate(out_trip), "day": np.concatenate(out_day), "t": np.concatenate(out_t),
        "lat": lat, "lon": lon, "speed": np.concatenate(out_v).astype(float),
    }, truth


def write_csv(path, data, max_rows: int | None = None):
    """Telemetry CSV in the format the engine reads: trip,t,lat,lon,speed_mps."""
    n = len(data["t"]) if max_rows is None else min(max_rows, len(data["t"]))
    with open(path, "w") as f:
        f.write("# SIMULATED fleet telemetry on a synthetic city (ridesaathi.nearmiss.fleet). Not real vehicles.\n")
        f.write("trip,t,lat,lon,speed_mps\n")
        for i in range(n):
            f.write(f"{data['trip'][i]},{data['t'][i]:.1f},{data['lat'][i]:.6f},{data['lon'][i]:.6f},{data['speed'][i]:.2f}\n")
