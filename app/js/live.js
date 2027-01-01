// Real phone sensors for a live ride: motion (DeviceMotionEvent), GPS
// (watchPosition), screen wake lock and battery level. Each returns a stop function.

export const G = 9.80665;

/**
 * iOS 13+ asks for motion permission and only from a tap. Call this synchronously
 * inside the click handler (before any await). Resolves "granted" | "denied" | "unsupported".
 */
export function requestMotionPermission() {
  if (typeof DeviceMotionEvent === "undefined") return Promise.resolve("unsupported");
  if (typeof DeviceMotionEvent.requestPermission === "function") {
    try {
      return DeviceMotionEvent.requestPermission().catch(() => "denied");
    } catch {
      return Promise.resolve("denied");
    }
  }
  return Promise.resolve("granted");
}

/**
 * onSample(t, axG, ayG, azG, gxDegS, gyDegS, gzDegS) with t in seconds (performance clock).
 * accelerationIncludingGravity is m/s^2; the crash model wants g. rotationRate is deg/s:
 * beta is about x, gamma about y, alpha about z.
 */
export function startMotion(onSample) {
  const handler = (e) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    const r = e.rotationRate || {};
    onSample(performance.now() / 1000, a.x / G, a.y / G, a.z / G, r.beta || 0, r.gamma || 0, r.alpha || 0);
  };
  window.addEventListener("devicemotion", handler);
  return () => window.removeEventListener("devicemotion", handler);
}

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = Math.PI / 180;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function bearingDeg(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/**
 * onFix({t, tMono, lat, lon, speed_mps, heading_deg, accuracy}); t is unix seconds,
 * tMono the performance clock. Speed and heading are computed from positions when
 * the phone does not report them.
 */
export function startGps(onFix, onError) {
  if (!("geolocation" in navigator)) {
    onError && onError({ code: "unsupported", message: "No GPS in this browser" });
    return () => {};
  }
  let prev = null;
  const id = navigator.geolocation.watchPosition(
    (p) => {
      const c = p.coords;
      const t = (p.timestamp || Date.now()) / 1000;
      let speed = Number.isFinite(c.speed) ? c.speed : null;
      let heading = Number.isFinite(c.heading) ? c.heading : null;
      if (prev && t > prev.t) {
        const d = haversineM(prev.lat, prev.lon, c.latitude, c.longitude);
        const dt = t - prev.t;
        if (speed == null && dt >= 0.5) speed = d / dt;
        if (heading == null && d > 3) heading = bearingDeg(prev.lat, prev.lon, c.latitude, c.longitude);
      }
      const fix = {
        t, tMono: performance.now() / 1000, lat: c.latitude, lon: c.longitude,
        speed_mps: speed ?? (prev ? prev.speed_mps : 0),
        heading_deg: heading ?? (prev ? prev.heading_deg : null),
        accuracy: c.accuracy,
      };
      prev = fix;
      onFix(fix);
    },
    (err) => onError && onError(err),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

/** Keep the screen on during a ride (re-acquired when the page becomes visible again). */
export async function keepScreenOn() {
  if (!("wakeLock" in navigator)) return { stop() {}, ok: false };
  let lock = null;
  const req = async () => {
    try { lock = await navigator.wakeLock.request("screen"); } catch { lock = null; }
  };
  await req();
  const onVis = () => {
    if (document.visibilityState === "visible" && (!lock || lock.released)) req();
  };
  document.addEventListener("visibilitychange", onVis);
  return {
    ok: !!lock,
    stop() {
      document.removeEventListener("visibilitychange", onVis);
      try { lock && lock.release(); } catch { /* ignore */ }
    },
  };
}

export async function batteryPercent() {
  try {
    if (navigator.getBattery) {
      const b = await navigator.getBattery();
      return Math.round(b.level * 100);
    }
  } catch { /* ignore */ }
  return 100;
}
