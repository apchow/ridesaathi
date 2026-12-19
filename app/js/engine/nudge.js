// Speed nudges near near-miss hotspots ("slow to 20 km/h, people cross here").
//
// A hotspot (hotspots.json "hotspots" entry: {id, lat, lon, radius_m, nudge_kmh, rate_ratio, street})
// gets a nudge when it is ahead of the rider: within lookaheadM metres, within coneDeg of the heading
// and within the hotspot's radius of the line the rider is travelling on (so a hotspot on a parallel
// street 60 m away does not fire), the rider is faster than both the hotspot's nudge_kmh and
// minSpeedKmh, and that hotspot has not been nudged in the last cooldownS seconds. Riding inside a
// hotspot's radius with its centre not behind also counts. The nearest qualifying hotspot wins.

import { angleDiffDeg, bearingDeg, crossTrackM, haversineM } from "./geo.js";

export class NudgeEngine {
  constructor(hotspots, { lookaheadM = 250, coneDeg = 40, cooldownS = 60, minSpeedKmh = 15, defaultRadiusM = 40 } = {}) {
    this.hotspots = (hotspots || []).filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon));
    this.lookaheadM = lookaheadM;
    this.coneDeg = coneDeg;
    this.cooldownS = cooldownS;
    this.minSpeedKmh = minSpeedKmh;
    this.defaultRadiusM = defaultRadiusM;
    this.lastNudge = new Map();
    this.prev = null;
  }

  setHotspots(hotspots) {
    this.hotspots = (hotspots || []).filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon));
  }

  /**
   * One position fix {t (s), lat, lon, speed_mps, heading_deg}. heading_deg may be null: it is then
   * taken from the previous fix. Returns {hotspot, distance_m, speed_kmh, target_kmh} or null.
   */
  update({ t, lat, lon, speed_mps, heading_deg }) {
    let heading = heading_deg === null || heading_deg === undefined ? NaN : +heading_deg;
    const prev = this.prev;
    if (!Number.isFinite(heading) && prev && haversineM(prev.lat, prev.lon, lat, lon) >= 3) {
      heading = bearingDeg(prev.lat, prev.lon, lat, lon);
    }
    if (!prev || haversineM(prev.lat, prev.lon, lat, lon) >= 3) this.prev = { lat, lon };
    const kmh = (+speed_mps || 0) * 3.6;
    if (!(kmh > this.minSpeedKmh) || !Number.isFinite(heading)) return null;
    let best = null;
    let bestD = Infinity;
    for (const h of this.hotspots) {
      const target = +h.nudge_kmh;
      if (!(kmh > target)) continue;
      const last = this.lastNudge.get(h.id);
      if (last !== undefined && t - last < this.cooldownS) continue;
      const d = haversineM(lat, lon, h.lat, h.lon);
      const radius = Number.isFinite(h.radius_m) ? h.radius_m : this.defaultRadiusM;
      if (d > Math.max(this.lookaheadM, radius) || d >= bestD) continue;
      const off = angleDiffDeg(bearingDeg(lat, lon, h.lat, h.lon), heading);
      const ahead = d <= radius
        ? off <= 90
        : off <= this.coneDeg && Math.abs(crossTrackM(lat, lon, heading, h.lat, h.lon)) <= radius;
      if (!ahead) continue;
      best = h;
      bestD = d;
    }
    if (!best) return null;
    this.lastNudge.set(best.id, t);
    return {
      hotspot: best,
      distance_m: Math.round(bestD),
      speed_kmh: Math.round(kmh * 10) / 10,
      target_kmh: +best.nudge_kmh,
    };
  }
}
