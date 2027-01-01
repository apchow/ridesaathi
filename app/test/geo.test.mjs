import test from "node:test";
import assert from "node:assert/strict";
import { alongTrackM, angleDiffDeg, bearingDeg, crossTrackM, destinationPoint, haversineM } from "../js/engine/geo.js";

test("haversine: one degree of latitude is about 111.2 km", () => {
  assert.ok(Math.abs(haversineM(12, 79, 13, 79) - 111195) < 5);
  assert.equal(haversineM(12.95, 79.19, 12.95, 79.19), 0);
});

test("bearings point the right way", () => {
  assert.ok(Math.abs(bearingDeg(12.95, 79.19, 12.96, 79.19) - 0) < 1e-9);
  assert.ok(Math.abs(bearingDeg(12.95, 79.19, 12.95, 79.2) - 90) < 0.01);
  assert.ok(Math.abs(bearingDeg(12.95, 79.19, 12.94, 79.19) - 180) < 1e-9);
  assert.ok(Math.abs(bearingDeg(12.95, 79.19, 12.95, 79.18) - 270) < 0.01);
  assert.equal(angleDiffDeg(350, 10), 20);
  assert.equal(angleDiffDeg(90, 270), 180);
});

test("destination point, cross-track and along-track agree", () => {
  const a = { lat: 12.95, lon: 79.19 };
  const p = destinationPoint(a.lat, a.lon, 90, 200);
  assert.ok(Math.abs(haversineM(a.lat, a.lon, p.lat, p.lon) - 200) < 1e-6);
  const q = destinationPoint(p.lat, p.lon, 0, 60); // 60 m north of the eastbound path
  assert.ok(Math.abs(crossTrackM(a.lat, a.lon, 90, q.lat, q.lon) + 60) < 0.1, "left of the path is negative");
  assert.ok(Math.abs(alongTrackM(a.lat, a.lon, 90, q.lat, q.lon) - 200) < 0.1);
  assert.ok(alongTrackM(a.lat, a.lon, 270, q.lat, q.lon) < 0, "behind");
});
