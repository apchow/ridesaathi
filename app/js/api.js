// Data files and the optional same-origin server (ridesaathi/server.py).
// The app works fully without the server (static hosting); it only adds a test
// SOS inbox, live hotspots and ride uploads.

export async function fetchJSON(url, { timeoutMs = 5000, method = "GET", body } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      signal: ctl.signal,
      cache: method === "GET" ? "no-cache" : "no-store",
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} for ${url}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

let serverP = null;
/** Resolves true when /api/health answers {ok: true} quickly. Cached; call refresh to re-check. */
export function detectServer({ refresh = false, timeoutMs = 1200 } = {}) {
  if (refresh || !serverP) {
    serverP = fetchJSON("api/health", { timeoutMs })
      .then((j) => !!(j && j.ok))
      .catch(() => false);
  }
  return serverP;
}

const dataCache = new Map();
export function loadData(name) {
  if (!dataCache.has(name)) {
    const p = fetchJSON(`data/${name}`, { timeoutMs: 20000 }).catch((e) => {
      dataCache.delete(name);
      throw e;
    });
    dataCache.set(name, p);
  }
  return dataCache.get(name);
}

/** Hotspots from the server when it is there (recomputed from uploaded rides), else the bundled file. */
export async function loadHotspots() {
  if (await detectServer()) {
    try {
      const h = await fetchJSON("api/hotspots", { timeoutMs: 3000 });
      if (h && Array.isArray(h.hotspots)) return { ...h, from: "server" };
    } catch { /* fall back to the bundled file */ }
  }
  const h = await loadData("hotspots.json");
  return { ...h, from: "file" };
}

export function postSos(payload) {
  return fetchJSON("api/sos", { method: "POST", body: payload, timeoutMs: 6000 });
}

export function postRide(payload) {
  return fetchJSON("api/rides", { method: "POST", body: payload, timeoutMs: 15000 });
}
