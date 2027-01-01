import json

import numpy as np
import pytest

from ridesaathi.nearmiss import blackspot
from ridesaathi.nearmiss.city import City, from_latlon, to_latlon
from ridesaathi.nearmiss.detect import hard_brakes
from ridesaathi.nearmiss.fleet import FleetParams, simulate_fleet
from ridesaathi.nearmiss.hotspots import NearMissMap, load_telemetry_csv, main as hotspots_cli, to_geojson


def _straight(v, trip=1, t0=0.0):
    t = t0 + np.arange(len(v), dtype=float)
    x = np.cumsum(v)
    lat, lon = to_latlon(x, np.zeros_like(x))
    return np.full(len(v), trip), t, lat, lon, np.asarray(v, float)


def test_hard_brake_found_where_vehicle_slowed_most():
    v = [10, 10, 10, 6.5, 3.0, 1.5, 1.2, 4, 8, 10]
    ev = hard_brakes(*_straight(v))
    assert len(ev) == 1
    e = ev[0]
    assert e["v_min_mps"] == 1.2 and e["peak_decel_mps2"] == 3.5
    assert abs(e["heading_deg"] - 90) < 1  # driving east


def test_gentle_brake_slow_start_and_gaps_ignored():
    assert hard_brakes(*_straight([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0])) == []  # 1 m/s^2
    assert hard_brakes(*_straight([4, 3.5, 0.2, 0, 0])) == []  # from under 15 km/h
    trip, t, lat, lon, v = _straight([10, 10, 2, 2])
    t[2:] += 10  # a data gap is not a brake
    assert hard_brakes(trip, t, lat, lon, v) == []


def test_two_trips_not_joined():
    a = _straight([10, 10, 10], trip=1)
    b = _straight([1, 1, 1], trip=2, t0=3)
    joined = [np.concatenate([x, y]) for x, y in zip(a, b)]
    assert hard_brakes(*joined) == []


@pytest.fixture(scope="module")
def week():
    city = City(seed=0)
    data, _ = simulate_fleet(city, FleetParams(days=7, seed=1))
    return city, data


def test_engine_finds_planted_points_in_a_week(week):
    city, data = week
    m = NearMissMap.for_city(city)
    m.add_trips(data["trip"], data["t"], data["lat"], data["lon"], data["speed"])
    doc = m.score()
    hits, found = 0, set()
    for h in doc["hotspots"]:
        x, y = from_latlon(h["lat"], h["lon"])
        d, zid = min((float(np.hypot(x - z.x, y - z.y)), z.id) for z in city.zones)
        if d <= 50:
            hits += 1
            found.add(zid)
    assert len(found) >= 8  # of 10 planted points
    assert hits / len(doc["hotspots"]) >= 0.8
    assert doc["summary"]["score_ms"] < 500
    assert {"midblock_per_1000_passes", "junction_per_1000_passes", "stop_per_1000_passes"} <= set(doc["baseline"])
    json.dumps(doc)  # serialisable


def test_incremental_equals_batch_and_save_load(week, tmp_path):
    city, data = week
    first = data["day"] < 3
    a = NearMissMap.for_city(city)
    a.add_trips(*(data[k] for k in ("trip", "t", "lat", "lon", "speed")))
    b = NearMissMap.for_city(city)
    for sel in (first, ~first):
        b.add_trips(*(data[k][sel] for k in ("trip", "t", "lat", "lon", "speed")))
    for g in ("passes", "events", "stops", "hn"):
        assert np.array_equal(getattr(a, g), getattr(b, g)), g
    b.save(tmp_path / "m.npz")
    c = NearMissMap.load(tmp_path / "m.npz")
    c.label = b.label
    assert c.score()["hotspots"] == b.score()["hotspots"]


def test_csv_cli_and_geojson(tmp_path):
    rows = ["trip,t,lat,lon,speed_kmh"]
    for trip in range(40):
        for i, v in enumerate([36, 36, 36, 20, 5, 4, 20, 36, 36]):
            rows.append(f"bus{trip},{1000 * trip + i},{12.95:.6f},{79.19 + i * 0.00009:.6f},{v}")
    p = tmp_path / "fleet.csv"
    p.write_text("# test\n" + "\n".join(rows) + "\n")
    d = load_telemetry_csv(p)
    assert abs(d["speed"].max() - 10) < 1e-9  # km/h converted to m/s
    out = tmp_path / "h.json"
    doc = hotspots_cli([str(p), "--out", str(out), "--geojson", str(tmp_path / "h.geojson")])
    assert doc["summary"]["hard_brakes"] == 40
    gj = json.loads((tmp_path / "h.geojson").read_text())
    assert gj["type"] == "FeatureCollection"
    assert to_geojson(doc)["features"] == gj["features"]


def test_blackspot_rule_is_slow_and_monotonic():
    r = blackspot.simulate([1.0] * 5, runs=4000)
    shares = [y["share_identified"] for y in r["by_year"]]
    assert shares == sorted(shares) and shares[0] < 0.1 and shares[-1] < 0.7
