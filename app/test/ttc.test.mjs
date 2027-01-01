import test from "node:test";
import assert from "node:assert/strict";
import { TTCAlerter, runFrames } from "../js/engine/ttc.js";
import { fixtures, readAppJSON } from "./helpers.mjs";

const fx = fixtures();

test("TTC alerts and pause events identical to ttc.py for every scenario", (t) => {
  const names = [];
  for (const c of fx.ttc.cases) {
    const { alerts, events } = runFrames(c.frames);
    assert.deepEqual(alerts, c.alerts, `${c.name} alerts`);
    assert.deepEqual(events, c.events, `${c.name} events`);
    names.push(`${c.name}:${alerts.length}`);
  }
  for (const k of ["closing", "steady", "passing", "night"]) assert.ok(fx.ttc.cases.some((c) => c.name.startsWith(k)));
  t.diagnostic(names.join(" "));
});

test("closing car alerts once under 2 s; steady, next-lane and night do not alert", () => {
  const byName = Object.fromEntries(fx.ttc.cases.map((c) => [c.name, c]));
  const closing = runFrames(byName.closing_seed0.frames).alerts;
  assert.equal(closing.length, 1);
  assert.ok(closing[0].ttc_s <= 2.0);
  assert.equal(runFrames(byName.steady_seed0.frames).alerts.length, 0);
  assert.equal(runFrames(byName.passing_seed0.frames).alerts.length, 0);
  const night = new TTCAlerter();
  for (const f of byName.night_seed0.frames) night.update(f);
  assert.equal(night.paused, true);
  assert.equal(night.events[0].event, "camera_alerts_paused");
});

test("demo camera frames: one alert at the expected time and TTC", () => {
  const demo = readAppJSON("data/demo_sensors.json");
  const { alerts } = runFrames(demo.camera.frames, { frameW: demo.camera.frame_w, frameH: demo.camera.frame_h });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].ttc_s, demo.expected.camera_alert_ttc_s);
  assert.equal(alerts[0].t, demo.expected.camera_alert_t_s);
  assert.equal(alerts[0].trackId, demo.expected.camera_alert_track_id);
});

test("config accepts Python-style names", () => {
  const al = new TTCAlerter({ ttc_alert_s: 3.5, frame_w: 640 });
  assert.equal(al.cfg.ttcAlertS, 3.5);
  assert.equal(al.cfg.frameW, 640);
  assert.equal(al.cfg.minScore, 0.5);
});

test("track memory is bounded", () => {
  const al = new TTCAlerter({ maxTracks: 8 });
  for (let i = 0; i < 100; i++) al.update([{ t: i * 0.1, trackId: i, x1: 0, y1: 0, x2: 10, y2: 10, score: 0.9 }]);
  assert.ok(al.tracks.size <= 8);
});
