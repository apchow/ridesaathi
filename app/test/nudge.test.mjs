import test from "node:test";
import assert from "node:assert/strict";
import { destinationPoint } from "../js/engine/geo.js";
import { NudgeEngine } from "../js/engine/nudge.js";

const BASE = { lat: 12.95, lon: 79.19 };
const at = (east, north) => {
  const p = destinationPoint(BASE.lat, BASE.lon, 90, east);
  return destinationPoint(p.lat, p.lon, 0, north);
};
const hs = (id, east, north, extra = {}) => ({ id, ...at(east, north), radius_m: 40, nudge_kmh: 20, rate_ratio: 5, street: "test", ...extra });

/** Ride along y = north metres from x0 to x1 (east), 1 fix per second. */
function ride(engine, { x0 = 0, x1 = 600, north = 0, kmh = 36, heading = null, t0 = 0 } = {}) {
  const v = kmh / 3.6;
  const dir = Math.sign(x1 - x0);
  const out = [];
  for (let i = 0, x = x0; dir > 0 ? x <= x1 : x >= x1; i++, x += dir * v) {
    const p = at(x, north);
    const r = engine.update({ t: t0 + i, lat: p.lat, lon: p.lon, speed_mps: v, heading_deg: heading ?? (dir > 0 ? 90 : 270) });
    if (r) out.push({ ...r, x, t: t0 + i });
  }
  return out;
}

test("approaching a hotspot on the same road: one nudge, about 250 m before it", () => {
  const e = new NudgeEngine([hs("N1", 500, 3)]);
  const got = ride(e);
  assert.equal(got.length, 1);
  assert.equal(got[0].hotspot.id, "N1");
  assert.equal(got[0].target_kmh, 20);
  assert.ok(got[0].distance_m <= 250 && got[0].distance_m > 230, `distance ${got[0].distance_m}`);
  assert.equal(got[0].speed_kmh, 36);
});

test("moving away from a hotspot: no nudge", () => {
  const e = new NudgeEngine([hs("N1", -100, 0)]);
  assert.equal(ride(e, { x0: 0, x1: 500 }).length, 0);
});

test("parallel road 60 m off: no nudge", () => {
  const e = new NudgeEngine([hs("N1", 300, 60)]);
  assert.equal(ride(e, { x0: 0, x1: 600, north: 0 }).length, 0);
});

test("slow rider (below the hotspot's speed or 15 km/h): no nudge", () => {
  assert.equal(ride(new NudgeEngine([hs("N1", 300, 0)]), { kmh: 18 }).length, 0);
  assert.equal(ride(new NudgeEngine([hs("N1", 300, 0, { nudge_kmh: 10 })]), { kmh: 14 }).length, 0);
  assert.equal(ride(new NudgeEngine([hs("N1", 300, 0, { nudge_kmh: 10 })]), { kmh: 16 }).length, 1);
});

test("cooldown: no repeat within 60 s, again on a later pass", () => {
  const e = new NudgeEngine([hs("N1", 300, 0)]);
  assert.equal(ride(e, { x0: 0, x1: 400 }).length, 1);
  assert.equal(ride(e, { x0: 0, x1: 400, t0: 30 }).length, 0, "30 s later: still cooling down");
  assert.equal(ride(e, { x0: 0, x1: 400, t0: 200 }).length, 1, "200 s later: nudged again");
});

test("heading missing: taken from the previous fix", () => {
  const e = new NudgeEngine([hs("N1", 400, 0)]);
  const v = 10;
  let got = null;
  for (let i = 0; i < 40 && !got; i++) {
    const p = at(i * v, 0);
    got = e.update({ t: i, lat: p.lat, lon: p.lon, speed_mps: v, heading_deg: null });
  }
  assert.ok(got && got.hotspot.id === "N1");
});

test("two hotspots ahead: the nearer one first", () => {
  const e = new NudgeEngine([hs("FAR", 450, 0), hs("NEAR", 300, 0)]);
  const got = ride(e, { x0: 0, x1: 500 });
  assert.deepEqual(got.map((g) => g.hotspot.id), ["NEAR", "FAR"]);
});
