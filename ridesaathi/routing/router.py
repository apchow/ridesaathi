"""Pick where to send an injured rider: the nearest hospital that can treat the
injury, not just the nearest building with a red cross.

Uses the SAMPLE hospital list in data/sample (made up; see its header). Travel
time = straight-line distance x 1.4 detour factor / 40 km/h average rural
ambulance speed. Both numbers are assumptions; a real version would use a
road-network router (OSRM on OpenStreetMap data, ODbL) and live traffic.

Rule (kept simple so a dispatcher can check it):
  * severity "high" (fall with big rotation, rider unresponsive): prefer level 1/2
    trauma centres with 24x7 CT; accept up to 20 extra minutes over the nearest
    hospital to reach one. If none is within that, send to the nearest hospital
    to stabilise and flag "transfer needed".
  * otherwise: nearest hospital with a blood bank, then nearest at all.
The output is a suggestion for the 108 dispatcher, never an instruction to the
ambulance. The app does not replace 108/112.
"""
from __future__ import annotations

import csv
import math
from dataclasses import dataclass
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "data" / "sample" / "hospitals_SAMPLE.csv"
DETOUR = 1.4
SPEED_KMH = 40.0
MAX_EXTRA_MIN_FOR_TRAUMA = 20.0


@dataclass
class Hospital:
    id: str
    name: str
    lat: float
    lon: float
    trauma_level: str
    ct_24x7: bool
    neurosurgery: bool
    blood_bank: bool


def load(path: Path = DATA) -> list[Hospital]:
    rows = [l for l in path.read_text().splitlines() if l and not l.startswith("#")]
    out = []
    for r in csv.DictReader(rows):
        out.append(Hospital(r["id"], r["name"], float(r["lat"]), float(r["lon"]), r["trauma_level"],
                            r["ct_24x7"] == "yes", r["neurosurgery"] == "yes", r["blood_bank"] == "yes"))
    return out


def haversine_km(lat1, lon1, lat2, lon2) -> float:
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def eta_min(lat, lon, h: Hospital) -> float:
    return haversine_km(lat, lon, h.lat, h.lon) * DETOUR / SPEED_KMH * 60


def choose(lat: float, lon: float, severity: str, hospitals: list[Hospital] | None = None) -> dict:
    hs = hospitals or load()
    ranked = sorted(((eta_min(lat, lon, h), h) for h in hs), key=lambda x: x[0])
    nearest_t, nearest = ranked[0]
    if severity == "high":
        trauma = [(t, h) for t, h in ranked if h.trauma_level in ("level1", "level2") and h.ct_24x7]
        if trauma and trauma[0][0] - nearest_t <= MAX_EXTRA_MIN_FOR_TRAUMA:
            t, h = trauma[0]
            return _out(h, t, nearest, nearest_t, "trauma centre within the extra-time limit")
        return {**_out(nearest, nearest_t, nearest, nearest_t, "no trauma centre close enough; stabilise first"),
                "transfer_needed": True}
    bb = [(t, h) for t, h in ranked if h.blood_bank]
    if bb:
        return _out(bb[0][1], bb[0][0], nearest, nearest_t, "nearest with a blood bank")
    return _out(nearest, nearest_t, nearest, nearest_t, "nearest")


def _out(h: Hospital, t: float, nearest: Hospital, nearest_t: float, why: str) -> dict:
    return {"hospital_id": h.id, "name": h.name, "eta_min": round(t, 1), "why": why,
            "nearest_id": nearest.id, "nearest_eta_min": round(nearest_t, 1),
            "extra_min_vs_nearest": round(t - nearest_t, 1), "transfer_needed": False}


if __name__ == "__main__":
    for sev in ("high", "low"):
        print(sev, choose(12.93, 79.20, sev))
