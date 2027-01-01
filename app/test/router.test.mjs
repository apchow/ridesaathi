import test from "node:test";
import assert from "node:assert/strict";
import { chooseHospital, haversineKm } from "../js/engine/router.js";
import { fixtures, readAppJSON } from "./helpers.mjs";

const fx = fixtures();

test("hospitals.json is the SAMPLE list the router fixtures use", () => {
  const hs = readAppJSON("data/hospitals.json");
  assert.equal(hs.length, fx.router.hospitals.length);
  hs.forEach((h, i) => {
    assert.equal(h.sample, true);
    const { sample, ...rest } = h;
    assert.deepEqual(rest, fx.router.hospitals[i]);
  });
});

test("chooseHospital output identical to router.choose (+ the app's extra fields)", (t) => {
  const byId = Object.fromEntries(fx.router.hospitals.map((h) => [h.id, h]));
  let n = 0;
  for (const c of fx.router.cases) {
    const list = c.hospital_ids ? c.hospital_ids.map((id) => byId[id]) : fx.router.hospitals;
    assert.deepEqual(chooseHospital(c.lat, c.lon, c.severity, list), c.expected,
      `${c.lat},${c.lon} ${c.severity} ${c.hospital_ids}`);
    n++;
  }
  const kinds = new Set(fx.router.cases.map((c) => c.expected.why));
  assert.ok(kinds.size >= 4, "every branch of the rule is covered");
  t.diagnostic(`${n} cases identical; branches: ${[...kinds].join(" | ")}`);
});

test("high severity prefers a trauma centre within 20 extra minutes", () => {
  const r = chooseHospital(12.93, 79.2, "high", readAppJSON("data/hospitals.json"));
  assert.ok(["H3", "H4", "H5"].includes(r.hospital_id));
  assert.ok(r.extra_min_vs_nearest <= 20);
  assert.equal(r.transfer_needed, false);
  assert.ok(Math.abs(haversineKm(12.92, 79.13, 12.92, 79.13)) === 0);
});
