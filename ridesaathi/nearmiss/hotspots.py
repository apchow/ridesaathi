"""Near-miss hotspots from GPS telemetry: hard braking per vehicle that passes,
compared with what is normal for that kind of spot.

Why per pass: a busy road has more hard brakes simply because more vehicles
use it. Counting brakes alone would flag every busy road. We divide by
exposure (how many trips passed) and compare with the normal rate for the same
kind of spot: mid-block (where an unmarked crossing hides), junction, or a
place where vehicles normally stop (signals, stop lines, bus stops), where
some hard braking is routine. All three are recognised from the data itself
(junction: traffic through the cell moves along more than one axis; stop
place: 15% or more of vehicles come to a full stop), so no road map is needed.

How (all on a 20 m grid, so any city's telemetry works):
  1. Exposure: each trip counts once in every cell it passes. Hard brakes
     (detect.py) count in the cell where the vehicle slowed most.
  2. Each cell is scored over its 3x3 neighbourhood (60 m), because braking for
     one crossing spreads over a few metres.
  3. Expected brakes = passes x normal rate for that kind of spot.
  4. Empirical Bayes: relative risk ~ Gamma(alpha, alpha), Poisson counts. A
     spot is flagged when P(risk > 2x normal) >= 0.95 and it has >= 4 brakes,
     so a spot seen by a handful of vehicles is not over-flagged.
  5. Neighbouring flagged cells merge into one hotspot.

State is a few count grids, so new data is added in O(new points) and a full
re-score takes milliseconds. The server keeps one NearMissMap in memory.

Run on any telemetry CSV (columns trip,t,lat,lon,speed_mps):
  python -m ridesaathi.nearmiss.hotspots fleet.csv --geojson hotspots.geojson
"""
from __future__ import annotations

import argparse
import json
import math
import time
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.special import gammaincc

from .detect import hard_brakes

ROOT = Path(__file__).resolve().parents[2]
BASE_PATH = ROOT / "outputs" / "nearmiss_base.npz"
M_PER_DEG_LAT = 111_320.0


@dataclass
class HotspotParams:
    min_passes: int = 30
    flag_ratio: float = 2.0
    flag_prob: float = 0.95
    min_events: int = 4
    mixed_heading_R: float = 0.7  # below this, traffic in the cell runs along several axes: a junction
    junction_radius_cells: int = 1  # 20 m around a junction counts as junction
    stop_share: float = 0.15  # if 15%+ of vehicles stop here (signal, stop line, bus stop), compare with such places
    heat_min_ratio: float = 1.5


def suggested_fix(kind: str, ratio: float) -> str:
    if kind == "junction":
        return "Junction safety audit: pedestrian refuge, tighter corners, sight lines"
    if kind == "stop":
        return "Signal/stop-line audit: pedestrian phase, all-red time, stop-line position"
    if ratio >= 4:
        return "Raised zebra crossing with a speed table, signs and lighting"
    return "Marked zebra crossing with signs and lighting; check sight lines"


class NearMissMap:
    def __init__(self, origin_lat: float, origin_lon: float, width_m: float, height_m: float, cell_m: float = 20.0):
        self.origin_lat, self.origin_lon = float(origin_lat), float(origin_lon)
        self.cell_m = float(cell_m)
        self.m_per_deg_lon = M_PER_DEG_LAT * math.cos(math.radians(self.origin_lat))
        self.shape = (int(math.ceil(height_m / cell_m)), int(math.ceil(width_m / cell_m)))  # rows=y, cols=x
        z = lambda dt: np.zeros(self.shape, dtype=dt)
        self.passes = z(np.int32)
        self.events = z(np.int32)
        self.hc = z(np.float32)  # sum cos(2*heading) over passes with a heading
        self.hs = z(np.float32)
        self.hn = z(np.int32)
        self.stops = z(np.int32)  # passes that came to a full stop in the cell (signals, stop lines, bus stops)
        self.ex = z(np.float64)  # sums of event positions (metres), for hotspot centroids
        self.ey = z(np.float64)
        self.counters = {"trips": 0, "points": 0, "km": 0.0, "hard_brakes": 0}
        self.label = None  # optional fn(lat, lon) -> street label
        self.source = "telemetry"

    # ---- geometry --------------------------------------------------------------------------------
    @classmethod
    def for_city(cls, city, pad_m: float = 100.0) -> "NearMissMap":
        from .city import from_latlon, to_latlon
        lat0, lon0 = to_latlon(-pad_m, -pad_m)
        m = cls(float(lat0), float(lon0), city.highway_end_x + 2 * pad_m, city.height + 2 * pad_m)
        m.label = lambda la, lo: city.describe(*map(float, from_latlon(la, lo)))
        m.source = "SIMULATED fleet telemetry on the synthetic city"
        return m

    def _xy(self, lat, lon):
        return ((np.asarray(lon, float) - self.origin_lon) * self.m_per_deg_lon,
                (np.asarray(lat, float) - self.origin_lat) * M_PER_DEG_LAT)

    def _latlon(self, x, y):
        return self.origin_lat + np.asarray(y) / M_PER_DEG_LAT, self.origin_lon + np.asarray(x) / self.m_per_deg_lon

    def _cells(self, x, y):
        cx = np.floor(np.asarray(x) / self.cell_m).astype(np.int64)
        cy = np.floor(np.asarray(y) / self.cell_m).astype(np.int64)
        ok = (cx >= 0) & (cy >= 0) & (cx < self.shape[1]) & (cy < self.shape[0])
        return cy, cx, ok

    # ---- ingest ----------------------------------------------------------------------------------
    def add_trips(self, trip, t, lat, lon, speed) -> list[dict]:
        """Add telemetry (samples of one trip contiguous and time-ordered). Returns the hard-brake events found."""
        trip = np.asarray(trip)
        t = np.asarray(t, float)
        lat = np.asarray(lat, float)
        lon = np.asarray(lon, float)
        speed = np.asarray(speed, float)
        n = len(t)
        if n == 0:
            return []
        evs = hard_brakes(trip, t, lat, lon, speed)
        x, y = self._xy(lat, lon)

        # exposure: densify segments so a fast vehicle does not skip a cell
        same = np.zeros(n, bool)
        same[:-1] = (trip[1:] == trip[:-1]) & (np.diff(t) > 0) & (np.diff(t) <= 2.5)
        dx = np.zeros(n)
        dy = np.zeros(n)
        dx[:-1] = np.where(same[:-1], x[1:] - x[:-1], 0.0)
        dy[:-1] = np.where(same[:-1], y[1:] - y[:-1], 0.0)
        step = np.hypot(dx, dy)
        # heading over a ~4 s baseline (2 samples each side, same trip) so GPS noise does not
        # make every cell look like a junction
        brk = np.ones(n, bool)
        brk[1:] = ~same[:-1]
        start = np.maximum.accumulate(np.where(brk, np.arange(n), 0))
        endbrk = np.ones(n, bool)
        endbrk[:-1] = ~same[:-1]
        end = np.minimum.accumulate(np.where(endbrk, np.arange(n), n - 1)[::-1])[::-1]
        i = np.arange(n)
        j1 = np.maximum(i - 2, start)
        j2 = np.minimum(i + 2, end)
        hx, hy = x[j2] - x[j1], y[j2] - y[j1]
        heading_ok = np.hypot(hx, hy) >= 8.0
        ang2 = 2 * np.arctan2(hy, hx)
        mid = same & (step > 0.5 * self.cell_m) & (step < 80)
        px = np.concatenate([x, x[mid] + dx[mid] / 2])
        py = np.concatenate([y, y[mid] + dy[mid] / 2])
        _, tripi = np.unique(trip, return_inverse=True)
        tripi = np.concatenate([tripi, tripi[mid]])
        a2 = np.concatenate([ang2, ang2[mid]])
        hok = np.concatenate([heading_ok, heading_ok[mid]])
        cy, cx, ok = self._cells(px, py)
        ncell = self.shape[0] * self.shape[1]
        flat = (cy * self.shape[1] + cx)[ok]
        key = tripi[ok].astype(np.int64) * ncell + flat
        # prefer a sample with a valid heading for each (trip, cell)
        stopped = np.concatenate([speed < 1.0, np.zeros(int(mid.sum()), bool)])[ok]
        order = np.lexsort((~hok[ok], key))
        key_s = key[order]
        first = np.ones(len(key_s), bool)
        first[1:] = key_s[1:] != key_s[:-1]
        sel = order[first]
        cells = flat[sel]
        self.passes += np.bincount(cells, minlength=ncell).reshape(self.shape).astype(np.int32)
        any_stop = np.maximum.reduceat(stopped[order].astype(np.int8), np.flatnonzero(first)) > 0 if len(order) else np.zeros(0, bool)
        self.stops += np.bincount(cells[any_stop], minlength=ncell).reshape(self.shape).astype(np.int32)
        hv = hok[ok][sel]
        aa = a2[ok][sel]
        self.hc += np.bincount(cells[hv], weights=np.cos(aa[hv]), minlength=ncell).reshape(self.shape).astype(np.float32)
        self.hs += np.bincount(cells[hv], weights=np.sin(aa[hv]), minlength=ncell).reshape(self.shape).astype(np.float32)
        self.hn += np.bincount(cells[hv], minlength=ncell).reshape(self.shape).astype(np.int32)

        if evs:
            ex, ey = self._xy([e["lat"] for e in evs], [e["lon"] for e in evs])
            ecy, ecx, eok = self._cells(ex, ey)
            np.add.at(self.events, (ecy[eok], ecx[eok]), 1)
            np.add.at(self.ex, (ecy[eok], ecx[eok]), ex[eok])
            np.add.at(self.ey, (ecy[eok], ecx[eok]), ey[eok])

        self.counters["trips"] += int(len(np.unique(trip)))
        self.counters["points"] += int(n)
        dtt = np.zeros(n)
        dtt[:-1] = np.where(same[:-1], np.diff(t), 0.0)
        self.counters["km"] += float((speed * dtt).sum() / 1000)  # speed x time: GPS jitter at stops adds nothing
        self.counters["hard_brakes"] += len(evs)
        return evs

    # ---- scoring ---------------------------------------------------------------------------------
    def score(self, params: HotspotParams | None = None) -> dict:
        p = params or HotspotParams()
        t0 = time.perf_counter()
        k3 = np.ones((3, 3))
        E = ndimage.convolve(self.events.astype(np.float64), k3, mode="constant")
        P = ndimage.maximum_filter(self.passes, size=3, mode="constant").astype(np.float64)
        with np.errstate(invalid="ignore", divide="ignore"):
            R = np.hypot(self.hc, self.hs) / np.maximum(self.hn, 1)
        mixed = (self.hn >= 10) & (R < p.mixed_heading_R)
        junction = ndimage.maximum_filter(mixed.astype(np.uint8), size=2 * p.junction_radius_cells + 1) > 0
        with np.errstate(invalid="ignore", divide="ignore"):
            share = np.where(self.passes >= 10, self.stops / np.maximum(self.passes, 1), 0.0)
        stopzone = ndimage.maximum_filter(share, size=3) >= p.stop_share
        kind = np.where(stopzone, 2, np.where(junction, 1, 0))  # 0 midblock, 1 junction, 2 stop-controlled
        elig = P >= p.min_passes

        flagged = np.zeros(self.shape, bool)
        mean = np.ones(self.shape)
        prob = np.zeros(self.shape)
        base = {}
        for _ in range(2):  # second pass: normal rates without the flagged spots
            mu = np.zeros(self.shape)
            alpha = {}
            for name, mask in (("midblock", kind == 0), ("junction", kind == 1), ("stop", kind == 2)):
                m = elig & mask & ~flagged
                rate = E[m].sum() / P[m].sum() if P[m].sum() > 0 else 0.0
                base[name] = rate
                mu[elig & mask] = P[elig & mask] * max(rate, 1e-6)
                mm = elig & mask
                if mm.sum() > 10:
                    r = E[mm] / mu[mm]
                    excess = np.var(r) - np.mean(1 / mu[mm])
                    alpha[name] = float(np.clip(1 / max(excess, 1e-2), 0.5, 100))
                else:
                    alpha[name] = 2.0
            a0 = np.choose(kind, [alpha["midblock"], alpha["junction"], alpha["stop"]])
            a = a0[elig] + E[elig]
            b = a0[elig] + mu[elig]
            mean = np.ones(self.shape)
            mean[elig] = a / b
            prob = np.zeros(self.shape)
            prob[elig] = gammaincc(a, p.flag_ratio * b)  # P(risk > 2x normal | data); only cells with traffic
            flagged = elig & (prob >= p.flag_prob) & (E >= p.min_events)

        lab, nlab = ndimage.label(flagged, structure=np.ones((3, 3)))
        hotspots = []
        for k in range(1, nlab + 1):
            comp = lab == k
            peak = np.unravel_index(np.argmax(np.where(comp, mean, -1)), self.shape)
            area = ndimage.binary_dilation(comp, structure=np.ones((3, 3)))
            cnt = self.events[area].sum()
            if cnt > 0:
                hx, hy = self.ex[area].sum() / cnt, self.ey[area].sum() / cnt
            else:
                hx, hy = (peak[1] + 0.5) * self.cell_m, (peak[0] + 0.5) * self.cell_m
            la, lo = self._latlon(hx, hy)
            kind_name = ("midblock", "junction", "stop")[int(kind[peak])]
            ratio = float(mean[peak])
            ev, ps = int(E[peak]), int(P[peak])
            hotspots.append({
                "lat": round(float(la), 6), "lon": round(float(lo), 6), "radius_m": 40,
                "street": self.label(float(la), float(lo)) if self.label else f"{float(la):.5f}, {float(lo):.5f}",
                "type": kind_name, "rate_ratio": round(ratio, 2), "prob_above_2x": round(float(prob[comp].max()), 4),
                "events": ev, "passes": ps, "per_1000_passes": round(1000 * ev / max(ps, 1), 1),
                "nudge_kmh": 20 if ratio >= 4 else 25, "suggested_fix": suggested_fix(kind_name, ratio),
            })
        hotspots.sort(key=lambda h: (-h["rate_ratio"], -h["events"]))
        for i, h in enumerate(hotspots, 1):
            h["id"] = f"N{i}"
            h.update({k: h.pop(k) for k in list(h) if k != "id"})  # id first when serialised

        heat = []
        ys, xs = np.nonzero(elig & (mean >= p.heat_min_ratio))
        order = np.argsort(-mean[ys, xs])[:600]
        for yy, xx in zip(ys[order], xs[order]):
            la, lo = self._latlon((xx + 0.5) * self.cell_m, (yy + 0.5) * self.cell_m)
            heat.append({"lat": round(float(la), 6), "lon": round(float(lo), 6),
                         "ratio": round(float(mean[yy, xx]), 2), "passes": int(P[yy, xx])})
        return {
            "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "source": self.source,
            "simulated": self.source.startswith("SIMULATED"),
            "summary": {"trips": self.counters["trips"], "km": round(self.counters["km"], 1),
                        "points": self.counters["points"], "hard_brakes": self.counters["hard_brakes"],
                        "windows_scored": int(elig.sum()), "hotspots": len(hotspots),
                        "score_ms": round(1000 * (time.perf_counter() - t0), 1)},
            "baseline": {"midblock_per_1000_passes": round(float(1000 * base.get("midblock", 0)), 2),
                         "junction_per_1000_passes": round(float(1000 * base.get("junction", 0)), 2),
                         "stop_per_1000_passes": round(float(1000 * base.get("stop", 0)), 2)},
            "params": asdict(p),
            "hotspots": [{"id": h["id"], **{k: v for k, v in h.items() if k != "id"}} for h in hotspots],
            "heat": heat,
        }

    # ---- persistence -----------------------------------------------------------------------------
    def save(self, path=BASE_PATH):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        meta = {"origin": [self.origin_lat, self.origin_lon], "cell_m": self.cell_m, "shape": list(self.shape),
                "counters": self.counters, "source": self.source}
        np.savez_compressed(path, passes=self.passes, events=self.events, hc=self.hc, hs=self.hs, hn=self.hn, stops=self.stops,
                            ex=self.ex, ey=self.ey, meta=json.dumps(meta))

    @classmethod
    def load(cls, path=BASE_PATH) -> "NearMissMap":
        z = np.load(path)
        meta = json.loads(str(z["meta"]))
        h, w = meta["shape"]
        m = cls(meta["origin"][0], meta["origin"][1], w * meta["cell_m"], h * meta["cell_m"], meta["cell_m"])
        for k in ("passes", "events", "hc", "hs", "hn", "stops", "ex", "ey"):
            setattr(m, k, z[k])
        m.counters = meta["counters"]
        m.source = meta.get("source", "telemetry")
        return m


def default_map(path=BASE_PATH, days: int = 28) -> NearMissMap:
    """The synthetic city's map: loaded from cache, or built from the simulated fleet (about 20 s)."""
    from .city import City, from_latlon
    city = City()
    path = Path(path)
    if path.exists():
        m = NearMissMap.load(path)
        m.label = lambda la, lo: city.describe(*map(float, from_latlon(la, lo)))
        return m
    from .fleet import FleetParams, simulate_fleet
    data, _ = simulate_fleet(city, FleetParams(days=days))
    m = NearMissMap.for_city(city)
    m.add_trips(data["trip"], data["t"], data["lat"], data["lon"], data["speed"])
    m.save(path)
    return m


def load_telemetry_csv(path) -> dict:
    """Read trip,t,lat,lon,speed_mps (or speed_kmh). Lines starting with '#' are comments."""
    import csv
    with open(path, newline="") as f:
        rows = list(csv.DictReader(line for line in f if not line.startswith("#")))
    if not rows:
        raise ValueError(f"{path} has no rows")
    kmh = "speed_kmh" in rows[0]
    trip_col = "trip" if "trip" in rows[0] else "vehicle_id"
    out = {"trip": np.array([r[trip_col] for r in rows]), "t": np.array([float(r["t"]) for r in rows]),
           "lat": np.array([float(r["lat"]) for r in rows]), "lon": np.array([float(r["lon"]) for r in rows])}
    sp = np.array([float(r["speed_kmh" if kmh else "speed_mps"]) for r in rows])
    out["speed"] = sp / 3.6 if kmh else sp
    order = np.lexsort((out["t"], out["trip"]))
    return {k: v[order] for k, v in out.items()}


def to_geojson(doc: dict) -> dict:
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [h["lon"], h["lat"]]},
         "properties": {k: v for k, v in h.items() if k not in ("lat", "lon")}} for h in doc["hotspots"]]}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Score near-miss hotspots from a telemetry CSV.")
    ap.add_argument("csv")
    ap.add_argument("--cell", type=float, default=20.0)
    ap.add_argument("--out", default="hotspots.json")
    ap.add_argument("--geojson")
    a = ap.parse_args(argv)
    d = load_telemetry_csv(a.csv)
    lat0, lon0 = d["lat"].min() - 0.001, d["lon"].min() - 0.001
    m = NearMissMap(lat0, lon0, (d["lon"].max() - lon0 + 0.001) * M_PER_DEG_LAT * math.cos(math.radians(lat0)),
                    (d["lat"].max() - lat0 + 0.001) * M_PER_DEG_LAT, a.cell)
    m.add_trips(d["trip"], d["t"], d["lat"], d["lon"], d["speed"])
    doc = m.score()
    Path(a.out).write_text(json.dumps(doc, indent=1))
    if a.geojson:
        Path(a.geojson).write_text(json.dumps(to_geojson(doc)))
    s = doc["summary"]
    print(f"{s['trips']} trips, {s['km']} km, {s['hard_brakes']} hard brakes -> {s['hotspots']} hotspots; wrote {a.out}")
    return doc


if __name__ == "__main__":
    main()
