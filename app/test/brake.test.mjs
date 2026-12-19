import test from "node:test";
import assert from "node:assert/strict";
import { HardBrakeDetector, detectHardBrakes } from "../js/engine/brake.js";
import { fixtures } from "./helpers.mjs";

const fx = fixtures().brake;
const samplesOf = (c) => c.t.map((t, i) => ({ trip: c.trip[i], t, lat: c.lat[i], lon: c.lon[i], speed_mps: c.speed[i] }));

test("batch hard-brake events identical to nearmiss/detect.py", (t) => {
  let n = 0;
  for (const c of fx.cases) {
    assert.deepEqual(detectHardBrakes(samplesOf(c)), c.events, c.name);
    n += c.events.length;
  }
  assert.ok(n >= 8, "the fixtures contain events");
  assert.ok(fx.cases.some((c) => c.events.some((e) => e.heading_deg === null)), "heading fallback to none covered");
  t.diagnostic(`${n} events in ${fx.cases.length} series identical`);
});

test("streaming detector gives the same events as the batch function", () => {
  for (const c of fx.cases) {
    const det = new HardBrakeDetector();
    const got = [];
    for (const s of samplesOf(c)) {
      const ev = det.push(s);
      if (ev) got.push(ev);
    }
    got.push(...det.flush());
    assert.deepEqual(got, c.events, c.name);
  }
});

test("streaming: an event is known within 4 fixes after the braking", () => {
  const c = fx.cases.find((x) => x.name === "single_hard_brake");
  const det = new HardBrakeDetector();
  let firstAt = -1;
  samplesOf(c).forEach((s, i) => {
    if (det.pushAll(s).length && firstAt < 0) firstAt = i;
  });
  const ev = c.events[0];
  const iMin = c.t.indexOf(ev.t);
  assert.ok(firstAt >= iMin && firstAt - iMin <= 4, `emitted at fix ${firstAt}, minimum at ${iMin}`);
});

test("no events from slow riding or short data", () => {
  assert.deepEqual(detectHardBrakes([]), []);
  assert.deepEqual(detectHardBrakes([{ t: 0, lat: 0, lon: 0, speed_mps: 10 }]), []);
  const slow = Array.from({ length: 30 }, (_, i) => ({ t: i, lat: 12.95, lon: 79.19 + i * 1e-5, speed_mps: i === 15 ? 0 : 3.5 }));
  assert.deepEqual(detectHardBrakes(slow), []);
});
