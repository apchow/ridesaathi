// Trauma-aware hospital suggestion, a port of ridesaathi/routing/router.py.
//
// Travel time = straight-line distance x 1.4 detour factor / 40 km/h (assumptions; a real version
// would use a road router). Severity "high": prefer a level 1/2 trauma centre with 24x7 CT if it costs
// at most 20 extra minutes over the nearest hospital, else the nearest one with "transfer needed".
// Otherwise: nearest hospital with a blood bank, then nearest at all. The result is a suggestion for
// the 108 dispatcher, never an instruction. Hospitals come from app/data/hospitals.json (SAMPLE data).

import { pyRound } from "./pyfmt.js";

export const DETOUR = 1.4;
export const SPEED_KMH = 40.0;
export const MAX_EXTRA_MIN_FOR_TRAUMA = 20.0;
const D2R = Math.PI / 180;

/** Same arithmetic as router.haversine_km (R = 6371 km). */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R;
  const p2 = lat2 * D2R;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * D2R;
  const s1 = Math.sin(dp / 2);
  const s2 = Math.sin(dl / 2);
  const a = s1 * s1 + Math.cos(p1) * Math.cos(p2) * (s2 * s2);
  return 2 * 6371.0 * Math.asin(Math.sqrt(a));
}

/** Estimated ambulance travel time in minutes. */
export function etaMin(lat, lon, h) {
  return ((haversineKm(lat, lon, h.lat, h.lon) * DETOUR) / SPEED_KMH) * 60;
}

function out(h, t, nearest, nearestT, why, transferNeeded = false) {
  return {
    hospital_id: h.id,
    name: h.name,
    eta_min: pyRound(t, 1),
    why,
    nearest_id: nearest.id,
    nearest_name: nearest.name,
    nearest_eta_min: pyRound(nearestT, 1),
    extra_min_vs_nearest: pyRound(t - nearestT, 1),
    transfer_needed: transferNeeded,
    trauma_level: h.trauma_level,
    ct_24x7: !!h.ct_24x7,
    neurosurgery: !!h.neurosurgery,
    nearest_ct_24x7: !!nearest.ct_24x7,
    nearest_neurosurgery: !!nearest.neurosurgery,
  };
}

/**
 * Suggest a hospital for a crash at (lat, lon). severity: "high" or anything else.
 * hospitals: [{id, name, lat, lon, trauma_level, ct_24x7, neurosurgery, blood_bank}]
 */
export function chooseHospital(lat, lon, severity, hospitals) {
  if (!hospitals || hospitals.length === 0) throw new Error("no hospitals to choose from");
  const ranked = hospitals.map((h) => ({ t: etaMin(lat, lon, h), h })).sort((a, b) => a.t - b.t);
  const nearest = ranked[0];
  if (severity === "high") {
    const trauma = ranked.filter(({ h }) => (h.trauma_level === "level1" || h.trauma_level === "level2") && h.ct_24x7);
    if (trauma.length && trauma[0].t - nearest.t <= MAX_EXTRA_MIN_FOR_TRAUMA) {
      return out(trauma[0].h, trauma[0].t, nearest.h, nearest.t, "trauma centre within the extra-time limit");
    }
    return out(nearest.h, nearest.t, nearest.h, nearest.t, "no trauma centre close enough; stabilise first", true);
  }
  const bb = ranked.find(({ h }) => h.blood_bank);
  if (bb) return out(bb.h, bb.t, nearest.h, nearest.t, "nearest with a blood bank");
  return out(nearest.h, nearest.t, nearest.h, nearest.t, "nearest");
}

/** Load the SAMPLE hospital list (browser: relative URL; Node: file path). */
export async function loadHospitals(url = "data/hospitals.json") {
  const { loadJSON } = await import("./forest.js");
  return loadJSON(url);
}
