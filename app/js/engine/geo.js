// Small geodesy helpers (spherical Earth). Pure functions, no DOM.
// Distances in metres, angles in degrees, latitude/longitude in WGS84 degrees.

export const EARTH_R_M = 6371000;
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Great-circle distance in metres (haversine). */
export function haversineM(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R;
  const p2 = lat2 * D2R;
  const s1 = Math.sin((p2 - p1) / 2);
  const s2 = Math.sin(((lon2 - lon1) * D2R) / 2);
  const a = s1 * s1 + Math.cos(p1) * Math.cos(p2) * s2 * s2;
  return 2 * EARTH_R_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial great-circle bearing from point 1 to point 2, degrees clockwise from north in [0, 360). */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R;
  const p2 = lat2 * D2R;
  const dl = (lon2 - lon1) * D2R;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const b = (Math.atan2(y, x) * R2D + 360) % 360;
  return b === 360 ? 0 : b;
}

/** Smallest absolute difference between two bearings, in [0, 180]. */
export function angleDiffDeg(a, b) {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Point reached from (lat, lon) after distM metres on the initial bearing. Returns {lat, lon}. */
export function destinationPoint(lat, lon, bearing, distM) {
  const d = distM / EARTH_R_M;
  const th = bearing * D2R;
  const p1 = lat * D2R;
  const l1 = lon * D2R;
  const sp2 = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th);
  const p2 = Math.asin(Math.max(-1, Math.min(1, sp2)));
  const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sp2);
  return { lat: p2 * R2D, lon: ((((l2 * R2D) + 540) % 360) - 180) };
}

/**
 * Signed distance (m) of point P from the great circle that leaves (lat, lon) on `headingDeg`.
 * Positive: P is to the right of the path; negative: to the left.
 */
export function crossTrackM(lat, lon, headingDeg, latP, lonP) {
  const d13 = haversineM(lat, lon, latP, lonP) / EARTH_R_M;
  const dth = (bearingDeg(lat, lon, latP, lonP) - headingDeg) * D2R;
  return Math.asin(Math.max(-1, Math.min(1, Math.sin(d13) * Math.sin(dth)))) * EARTH_R_M;
}

/** Distance (m) along the path from (lat, lon) on `headingDeg` to the point abeam P (negative if P is behind). */
export function alongTrackM(lat, lon, headingDeg, latP, lonP) {
  const d13 = haversineM(lat, lon, latP, lonP) / EARTH_R_M;
  const dth = (bearingDeg(lat, lon, latP, lonP) - headingDeg) * D2R;
  const dxt = Math.asin(Math.max(-1, Math.min(1, Math.sin(d13) * Math.sin(dth))));
  const c = Math.cos(d13) / Math.cos(dxt);
  const dat = Math.acos(Math.max(-1, Math.min(1, c))) * EARTH_R_M;
  return Math.cos(dth) < 0 ? -dat : dat;
}
