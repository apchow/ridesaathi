"""A synthetic city for testing the near-miss engine.

A street grid ("Main" roads run east-west, "Cross" roads north-south), some
signalised junctions, a highway leaving the city to the east with a mobile
dead zone on it, and planted pedestrian conflict points: places such as a
market frontage or a school bus stop where people cross with no marked
crossing. The engine is never told where the planted points are; the
evaluation checks whether it finds them.

Everything here is made up. The base point sits near the SAMPLE hospital list
so the SOS routing demo has hospitals to choose from. It is not a real city plan.

Coordinates: metres east (x) and north (y) of the base point, converted to
latitude and longitude with a flat-earth approximation (fine over a few km).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

BASE_LAT, BASE_LON = 12.9500, 79.1900
M_PER_DEG_LAT = 111_320.0
M_PER_DEG_LON = M_PER_DEG_LAT * math.cos(math.radians(BASE_LAT))

ZONE_KINDS = [
    "Market frontage, no marked crossing",
    "Bus stop opposite a school",
    "Hospital gate",
    "Temple entrance",
    "Railway station exit",
    "College gate",
    "Vegetable market",
    "Bus depot exit",
    "Hostel opposite a canteen",
    "Weekly market ground",
    "Factory shift gate",
    "Park entrance",
]


def ordinal(n: int) -> str:
    suf = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suf}"


def to_latlon(x, y):
    return BASE_LAT + np.asarray(y) / M_PER_DEG_LAT, BASE_LON + np.asarray(x) / M_PER_DEG_LON


def from_latlon(lat, lon):
    return (np.asarray(lon) - BASE_LON) * M_PER_DEG_LON, (np.asarray(lat) - BASE_LAT) * M_PER_DEG_LAT


@dataclass(frozen=True)
class ConflictZone:
    id: str
    x: float
    y: float
    street: str
    kind: str
    p_conflict: float  # chance that a passing vehicle has to brake hard here (assumption)
    serious_crashes_per_year: float  # fatal or grievous crashes per year (assumption, blackspot baseline)


@dataclass
class City:
    nx: int = 10  # junctions per row
    ny: int = 10  # junctions per column
    spacing: float = 200.0
    n_zones: int = 10
    signal_share: float = 0.3
    zone_offset_m: tuple[float, float] = (70.0, 130.0)  # distance of a planted point from the junction
    highway_end_x: float = 8000.0
    dead_zone_x: tuple[float, float] = (3500.0, 7000.0)  # no mobile signal on this part of the highway
    seed: int = 0
    zones: list[ConflictZone] = field(init=False)
    signals: set[tuple[int, int]] = field(init=False)

    def __post_init__(self):
        rng = np.random.default_rng(self.seed)
        interior = [(i, j) for i in range(1, self.nx - 1) for j in range(1, self.ny - 1)]
        k = int(round(self.signal_share * len(interior)))
        self.signals = {interior[i] for i in rng.choice(len(interior), size=k, replace=False)}
        self.zones = self._plant_zones(rng)

    # geometry -----------------------------------------------------------------------------------
    @property
    def width(self) -> float:
        return (self.nx - 1) * self.spacing

    @property
    def height(self) -> float:
        return (self.ny - 1) * self.spacing

    @property
    def highway_y(self) -> float:
        return (self.ny // 2) * self.spacing

    def node_xy(self, i: int, j: int) -> tuple[float, float]:
        return i * self.spacing, j * self.spacing

    def main_name(self, j: int) -> str:  # east-west road at row j
        return f"{ordinal(j + 1)} Main"

    def cross_name(self, i: int) -> str:  # north-south road at column i
        return f"{ordinal(i + 1)} Cross"

    def describe(self, x: float, y: float) -> str:
        """A street-style label for a point on the grid, for maps and reports."""
        if x > self.width + 1:
            return f"Highway, {(x - self.width) / 1000:.1f} km east of the city"
        ry, rx = y / self.spacing, x / self.spacing
        if abs(ry - round(ry)) * self.spacing < 15:  # on a Main road
            j = int(round(ry))
            i0 = int(math.floor(rx))
            i0 = min(max(i0, 0), self.nx - 2)
            return f"{self.main_name(j)}, between {ordinal(i0 + 1)} and {ordinal(i0 + 2)} Cross"
        i = int(round(rx))
        j0 = min(max(int(math.floor(ry)), 0), self.ny - 2)
        return f"{self.cross_name(i)}, between {ordinal(j0 + 1)} and {ordinal(j0 + 2)} Main"

    def _plant_zones(self, rng) -> list[ConflictZone]:
        zones: list[ConflictZone] = []
        tries = 0
        kinds = list(ZONE_KINDS)
        rng.shuffle(kinds)
        while len(zones) < self.n_zones and tries < 10_000:
            tries += 1
            horizontal = rng.random() < 0.5
            off = rng.uniform(*self.zone_offset_m)
            if horizontal:
                j = int(rng.integers(0, self.ny))
                i = int(rng.integers(0, self.nx - 1))
                x, y = i * self.spacing + off, j * self.spacing
            else:
                i = int(rng.integers(0, self.nx))
                j = int(rng.integers(0, self.ny - 1))
                x, y = i * self.spacing, j * self.spacing + off
            if any(math.hypot(x - z.x, y - z.y) < 300 for z in zones):
                continue
            zones.append(ConflictZone(
                id=f"Z{len(zones) + 1}", x=float(x), y=float(y), street=self.describe(x, y),
                kind=kinds[len(zones) % len(kinds)],
                p_conflict=float(rng.uniform(0.015, 0.06)),
                serious_crashes_per_year=float(rng.uniform(0.4, 1.6)),
            ))
        return zones

    # export -------------------------------------------------------------------------------------
    def to_json(self) -> dict:
        lat0, lon0 = to_latlon(0, 0)
        lat1, lon1 = to_latlon(self.width, self.height)
        streets = []
        for j in range(self.ny):
            la, lo = to_latlon(np.array([0, self.width]), np.array([j * self.spacing] * 2))
            streets.append({"name": self.main_name(j), "coords": [[float(a), float(b)] for a, b in zip(la, lo)]})
        for i in range(self.nx):
            la, lo = to_latlon(np.array([i * self.spacing] * 2), np.array([0, self.height]))
            streets.append({"name": self.cross_name(i), "coords": [[float(a), float(b)] for a, b in zip(la, lo)]})
        la, lo = to_latlon(np.array([self.width, self.highway_end_x]), np.array([self.highway_y] * 2))
        highway = {"name": "Highway", "coords": [[float(a), float(b)] for a, b in zip(la, lo)]}
        dz_lat, dz_lon = to_latlon(np.array(self.dead_zone_x), np.array([self.highway_y] * 2))
        sig = []
        for i, j in sorted(self.signals):
            a, b = to_latlon(*self.node_xy(i, j))
            sig.append([float(a), float(b)])
        truth = []
        for z in self.zones:
            a, b = to_latlon(z.x, z.y)
            truth.append({"id": z.id, "lat": float(a), "lon": float(b), "street": z.street, "kind": z.kind,
                          "p_conflict": round(z.p_conflict, 4),
                          "serious_crashes_per_year": round(z.serious_crashes_per_year, 2)})
        return {
            "note": "SYNTHETIC city for testing. Not a real place, not real roads.",
            "base": [BASE_LAT, BASE_LON],
            "bbox": [float(lat0), float(lon0), float(lat1), float(lon1)],
            "streets": streets,
            "highway": highway,
            "signals": sig,
            "dead_zones": [{"name": "No mobile signal (highway)",
                            "coords": [[float(a), float(b)] for a, b in zip(dz_lat, dz_lon)]}],
            "simulation_truth": {"note": "Planted conflict points. The engine never sees these; "
                                         "they are shown only to check the engine.", "zones": truth},
        }
