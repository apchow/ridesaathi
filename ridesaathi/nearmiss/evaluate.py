"""How fast does the near-miss engine find dangerous spots, compared with waiting
for them to become official blackspots? Also writes the data the app uses.

  python -m ridesaathi.nearmiss.evaluate          # about 1-2 minutes

Main city (seed 0): 150 simulated fleet vehicles, 4 weeks. The map is updated
day by day and scored at checkpoints. A hotspot "finds" a planted conflict
point if it is within 50 m. Precision = share of hotspots that are planted
points. The engine's settings were chosen on this city, so we also report two
held-out cities (different streets, signals, conflict points and fleets) that
were never used for any choice (seeds 3 and 4), and a smaller fleet (50 vehicles).

Writes:
  outputs/nearmiss_eval.json, outputs/nearmiss_eval.png
  outputs/nearmiss_base.npz            (the 4-week map; the server loads it)
  app/data/{city,hotspots,nearmiss_eval,demo_route}.json
  data/sample/fleet_SAMPLE.csv         (a small slice of the simulated telemetry)
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

from . import blackspot
from .city import City, from_latlon, to_latlon
from .fleet import FleetParams, simulate_fleet, write_csv
from .hotspots import BASE_PATH, NearMissMap

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "outputs"
APP_DATA = ROOT / "app" / "data"
CHECK_DAYS = [1, 2, 3, 5, 7, 14, 21, 28]
MATCH_M = 50.0


def match(city: City, doc: dict) -> dict:
    found, tp = {}, 0
    for h in doc["hotspots"]:
        x, y = from_latlon(h["lat"], h["lon"])
        d, z = min((float(np.hypot(x - z.x, y - z.y)), z) for z in city.zones)
        if d <= MATCH_M:
            tp += 1
            found.setdefault(z.id, (h["id"], round(d, 1)))
    n = len(doc["hotspots"])
    return {"hotspots": n, "true_hotspots": tp, "recall": round(len(found) / len(city.zones), 3),
            "precision": round(tp / n, 3) if n else None, "found": sorted(found, key=lambda s: int(s[1:])),
            "localisation_m": {k: v[1] for k, v in found.items()}}


def progressive(city: City, data: dict, days=CHECK_DAYS, keep_map=False):
    m = NearMissMap.for_city(city)
    rows, last = [], 0
    first_seen = {}
    t_add = t_score = 0.0
    for d in days:
        sel = (data["day"] >= last) & (data["day"] < d)
        t0 = time.perf_counter()
        m.add_trips(data["trip"][sel], data["t"][sel], data["lat"][sel], data["lon"][sel], data["speed"][sel])
        t1 = time.perf_counter()
        doc = m.score()
        t_add += t1 - t0
        t_score += time.perf_counter() - t1
        r = match(city, doc)
        for z in r["found"]:
            first_seen.setdefault(z, d)
        rows.append({"day": d, **{k: r[k] for k in ("hotspots", "true_hotspots", "recall", "precision", "found")},
                     "fleet_km": round(m.counters["km"]), "hard_brakes": m.counters["hard_brakes"]})
        last = d
    return rows, first_seen, (m, doc) if keep_map else None, {"add_s": round(t_add, 2), "score_s": round(t_score, 2)}


def demo_route(city: City, doc: dict) -> dict:
    """A 1 Hz simulated ride: along a Main road past a midblock hotspot, out onto the highway, into
    the no-signal stretch, where the rider falls."""
    # pick a midblock hotspot on a Main road with room to approach from the west
    cands = []
    for h in doc["hotspots"]:
        x, y = map(float, from_latlon(h["lat"], h["lon"]))
        j = round(y / city.spacing)
        if h["type"] == "midblock" and abs(y - j * city.spacing) < 15 and 500 <= x <= city.width - 300:
            cands.append((-h["rate_ratio"], x, j, h))
    if not cands:
        raise RuntimeError("no suitable midblock hotspot for the demo route")
    _, hx, j, hot = sorted(cands, key=lambda c: c[0])[0]
    y0 = j * city.spacing
    start_x = max(0.0, hx - 700)
    pts = [(start_x, y0), (city.width, y0), (city.width, city.highway_y), (4500.0, city.highway_y)]
    seg = np.hypot(*np.diff(np.array(pts), axis=0).T)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    L = cum[-1]
    s_hot = hx - start_x
    s_turn1, s_turn2 = cum[1], cum[2]
    sg = np.arange(0, L + 1, 1.0)
    cruise = np.where(sg < s_turn2, 9.0, 14.0)  # 32 km/h in town, 50 km/h on the highway
    v = cruise.copy()
    v = np.minimum(v, np.sqrt(1.0 + 2 * 1.2 * sg))

    def slow(s_e, v_min, dec):
        nonlocal v
        b = sg <= s_e
        v[b] = np.minimum(v[b], np.sqrt(v_min ** 2 + 2 * dec * (s_e - sg[b])))
        v[~b] = np.minimum(v[~b], np.sqrt(v_min ** 2 + 2 * 1.2 * (sg[~b] - s_e)))

    slow(s_hot - 60, 5.6, 0.8)   # the rider eases to 20 km/h after the nudge
    slow(s_hot, 1.0, 4.5)        # someone steps out: hard brake, stops in time (a near-miss)
    slow(s_turn1, 4.0, 1.5)
    slow(s_turn2, 4.0, 1.5)
    dt = 1.0 / np.maximum(0.5 * (v[:-1] + v[1:]), 0.3)
    tt = np.concatenate([[0.0], np.cumsum(dt)])
    ts = np.arange(0, tt[-1], 1.0)
    s_t = np.interp(ts, tt, sg)
    v_t = np.interp(s_t, sg, v)
    k = np.clip(np.searchsorted(cum, s_t, side="right") - 1, 0, len(seg) - 1)
    u = (s_t - cum[k]) / seg[k]
    P = np.array(pts)
    xy = P[k] + (P[k + 1] - P[k]) * u[:, None]
    heading = np.degrees(np.arctan2(P[k + 1, 0] - P[k, 0], P[k + 1, 1] - P[k, 1])) % 360
    # 10 s lying still after the fall
    t_fall = float(ts[-1] + 1)
    ts = np.concatenate([ts, t_fall + np.arange(0, 12)])
    xy = np.vstack([xy, np.repeat(xy[-1:], 12, axis=0)])
    v_t = np.concatenate([v_t, np.zeros(12)])
    heading = np.concatenate([heading, np.repeat(heading[-1], 12)])
    lat, lon = to_latlon(xy[:, 0], xy[:, 1])
    signal = ~((xy[:, 0] >= city.dead_zone_x[0]) & (xy[:, 0] <= city.dead_zone_x[1]))
    samples = [{"t": float(t), "lat": round(float(a), 6), "lon": round(float(b), 6), "speed_mps": round(float(s), 2),
                "heading_deg": round(float(h), 1), "signal": bool(g)}
               for t, a, b, s, h, g in zip(ts, lat, lon, v_t, heading, signal)]
    def t_at_x(x_target, after=0.0):
        for smp, (x, y) in zip(samples, xy):
            if smp["t"] >= after and x >= x_target and abs(y - city.highway_y) < 1:
                return smp["t"]
        return None
    t_hot = float(ts[int(np.argmin(np.abs(s_t - s_hot)))])
    return {
        "note": "SIMULATED ride on the synthetic city for the demo. Not a real route.",
        "samples": samples,
        "beats": {"nudge_hotspot_id": hot["id"], "hard_brake_t": t_hot, "camera_t": t_at_x(2300.0),
                  "pothole_t": t_at_x(3000.0), "signal_lost_t": t_at_x(city.dead_zone_x[0]), "fall_t": t_fall},
        "hotspot": {k: hot[k] for k in ("id", "lat", "lon", "street", "rate_ratio", "nudge_kmh")},
    }


def plot(ev: dict, path: Path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(7.5, 3.8))
    days = [r["day"] for r in ev["nearmiss"]]
    ax.plot(days, [100 * r["recall"] for r in ev["nearmiss"]], "o-", c="#0f5c63", label="Near-miss engine (main city)")
    for h in ev["held_out"]:
        ax.plot([r["day"] for r in h["rows"]], [100 * r["recall"] for r in h["rows"]], "o--", c="#6cc08b", alpha=.9,
                label=f"Near-miss engine (held-out city {h['city_seed']})")
    by = ev["blackspot"]["by_year"]
    ax.plot([365 * b["year"] for b in by], [100 * b["share_identified"] for b in by], "s-", c="#a4262c",
            label="Blackspot rule (5 serious crashes in 3 years)")
    ax.set_xscale("log")
    ax.set_xticks([1, 7, 28, 365, 730, 1095])
    ax.set_xticklabels(["1 day", "1 wk", "4 wk", "1 yr", "2 yr", "3 yr"])
    ax.set_ylim(0, 105)
    ax.set_ylabel("Dangerous spots identified (%)")
    ax.set_title("Finding unmarked-crossing danger spots (SIMULATED)")
    ax.grid(alpha=.3)
    ax.legend(fontsize=8, loc="center right")
    fig.tight_layout()
    fig.savefig(path, dpi=150)


def main():
    t0 = time.time()
    OUT.mkdir(exist_ok=True)
    APP_DATA.mkdir(parents=True, exist_ok=True)
    city = City(seed=0)
    params = FleetParams(days=28)
    data, truth = simulate_fleet(city, params)
    rows, first_seen, (m, doc), timing = progressive(city, data, keep_map=True)
    m.save(BASE_PATH)
    print(f"main city: {len(data['t']):,} GPS points, {m.counters['km']:,.0f} km, {m.counters['hard_brakes']:,} hard brakes")
    for r in rows:
        print(f"  day {r['day']:>2}: {r['hotspots']:>2} hotspots, {r['true_hotspots']:>2} real, recall {r['recall']:.0%}, precision {'-' if r['precision'] is None else format(r['precision'], '.0%')}")

    held = []
    for seed in (3, 4):
        c2 = City(seed=seed)
        d2, _ = simulate_fleet(c2, FleetParams(days=28, seed=100 + seed))
        r2, fs2, _, _ = progressive(c2, d2, days=[1, 3, 7, 14, 28])
        held.append({"city_seed": seed, "rows": r2, "first_seen_day": fs2})
        print(f"held-out city {seed}: " + ", ".join(f"day {r['day']} recall {r['recall']:.0%} prec {'-' if r['precision'] is None else format(r['precision'], '.0%')}" for r in r2))
    d3, _ = simulate_fleet(city, FleetParams(days=28, vehicles=50, seed=7))
    r3, fs3, _, _ = progressive(city, d3, days=[1, 3, 7, 14, 28])
    print("50 vehicles: " + ", ".join(f"day {r['day']} recall {r['recall']:.0%} prec {'-' if r['precision'] is None else format(r['precision'], '.0%')}" for r in r3))

    bs = blackspot.simulate([z.serious_crashes_per_year for z in city.zones])
    zones = []
    for z, p3 in zip(city.zones, bs["p_identified_by_year3"]):
        fd = first_seen.get(z.id)
        zones.append({"id": z.id, "street": z.street, "kind": z.kind, "p_conflict": round(z.p_conflict, 3),
                      "serious_crashes_per_year": round(z.serious_crashes_per_year, 2),
                      "first_flagged_day": fd, "first_flagged_week": None if fd is None else int(np.ceil(fd / 7)),
                      "p_blackspot_by_year3": p3})
    km_week = rows[[r["day"] for r in rows].index(7)]["fleet_km"]
    day7 = rows[[r["day"] for r in rows].index(7)]
    worst = max(z["first_flagged_day"] or 999 for z in zones)
    ev = {
        "simulated": True,
        "headline": (f"Simulated city: the near-miss engine found {day7['recall']:.0%} of planted danger spots from "
                     f"7 days of fleet GPS; the blackspot rule would have identified "
                     f"{bs['by_year'][-1]['share_identified']:.0%} of them after 3 years, after about "
                     f"{bs['by_year'][-1]['expected_serious_crashes_at_zones']:.0f} serious crashes there."),
        "assumptions": {
            "city": "synthetic 10x10 street grid, 200 m blocks, 30% of inner junctions signalised; 10 planted unmarked-crossing points",
            "conflict": "a passing vehicle brakes hard at a planted point with probability 1.5-6% (assumed)",
            "fleet": "150 vehicles (buses, autos, delivery bikes, cabs), 6 trips a day, 1 Hz GPS, 4 m position noise",
            "background": "0.04 random hard brakes per km anywhere; signal stops are usually gentle",
            "crashes": "each planted point has 0.4-1.6 serious crashes a year (assumed) + 0.3 a year on the rest of its 500 m stretch",
            "tuning": ("engine settings were chosen on the main city (seed 0); cities 1 and 2 were used to check one later "
                       "change (junction radius 40 m -> 20 m); held-out cities 3 and 4 were never used for any choice"),
        },
        "fleet": {"vehicles": params.vehicles, "trips_per_day": params.vehicles * params.trips_per_vehicle_day,
                  "km_per_week": km_week, "gps_points": int(len(data["t"]))},
        "nearmiss": [{"week": round(r["day"] / 7, 2), **r} for r in rows],
        "held_out": held,
        "small_fleet": {"vehicles": 50, "rows": r3, "first_seen_day": fs3},
        "blackspot": bs,
        "zones": zones,
        "worst_case_first_flag_day": worst,
        "timing": {**timing, "score_ms_last": doc["summary"]["score_ms"]},
    }
    (OUT / "nearmiss_eval.json").write_text(json.dumps(ev, indent=1))
    (APP_DATA / "nearmiss_eval.json").write_text(json.dumps(ev, indent=1))
    plot(ev, OUT / "nearmiss_eval.png")
    (APP_DATA / "city.json").write_text(json.dumps(city.to_json(), separators=(",", ":")))
    (APP_DATA / "hotspots.json").write_text(json.dumps(doc, separators=(",", ":")))
    (APP_DATA / "demo_route.json").write_text(json.dumps(demo_route(city, doc), separators=(",", ":")))
    sample = {k: v[: 12000] for k, v in data.items()}
    write_csv(ROOT / "data" / "sample" / "fleet_SAMPLE.csv", sample)
    print(ev["headline"])
    print(f"wrote outputs/nearmiss_eval.json/.png, {BASE_PATH.relative_to(ROOT)}, app/data/*.json in {time.time() - t0:.0f} s")
    return ev


if __name__ == "__main__":
    main()
