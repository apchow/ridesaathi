// RideSaathi service worker: the rider app works offline after the first visit
// (crash detection and the SOS queue must work in no-signal stretches).
//   app shell, fonts, engine modules, crash model, data: precached on install
//   pages, scripts, styles, data: network first (a few seconds), cache when offline,
//     so a new version is never hidden behind an old cache
//   fonts and icons: cache first, refreshed in the background
//   /api/*: network only, except GET /api/hotspots which falls back to the cache;
//           /api/stream (server-sent events) and all POSTs are never touched

const VERSION = "rs-rider-v1";
const SHELL = [
  "./", "index.html", "manifest.webmanifest",
  "css/tokens.css", "css/app.css",
  "fonts/oswald.css", "fonts/inter.css", "fonts/plexmono.css", "fonts/devanagari.css",
  "fonts/oswald-latin-400-700.woff2", "fonts/inter-latin-400-700.woff2",
  "fonts/plexmono-latin-400.woff2", "fonts/plexmono-latin-500.woff2", "fonts/plexmono-latin-600.woff2",
  "fonts/devanagari-devanagari-400-700.woff2",
  "js/main.js", "js/store.js", "js/api.js", "js/ui.js", "js/voice.js", "js/live.js", "js/hub.js",
  "js/engines.js", "js/ride.js", "js/sos.js", "js/demo.js", "js/map.js",
  "js/engine/features.js", "js/engine/forest.js", "js/engine/crashwatch.js", "js/engine/ttc.js",
  "js/engine/router.js", "js/engine/packet.js", "js/engine/brake.js", "js/engine/nudge.js", "js/engine/geo.js",
  "data/crash_model.json", "data/crash_model_fast.json", "data/hospitals.json", "data/hotspots.json", "data/city.json",
  "data/demo_route.json", "data/demo_sensors.json",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // One missing file must not break offline use of everything else.
    await Promise.allSettled(SHELL.map((u) => cache.add(new Request(u, { cache: "reload" }))));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function networkFirst(req, timeoutMs) {
  const cache = await caches.open(VERSION);
  const net = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") cache.put(req, res.clone());
    return res;
  });
  const fallback = async () => (await cache.match(req, { ignoreSearch: req.mode === "navigate" })) ||
    (req.mode === "navigate" ? await cache.match("index.html") : undefined);
  try {
    const res = await Promise.race([
      net,
      new Promise((resolve) => setTimeout(async () => resolve((await fallback()) || net), timeoutMs)),
    ]);
    return res;
  } catch (e) {
    const hit = await fallback();
    if (hit) return hit;
    throw e;
  }
}

async function cacheFirst(event) {
  const req = event.request;
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  const refresh = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") cache.put(req, res.clone());
    return res;
  });
  if (hit) {
    event.waitUntil(refresh.catch(() => {}));
    return hit;
  }
  return refresh;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/api/")) {
    if (url.pathname.endsWith("/api/hotspots")) event.respondWith(networkFirst(req, 4000));
    return; // health, sos, rides, stream: straight to the network
  }
  if (req.mode === "navigate") { event.respondWith(networkFirst(req, 3000)); return; }
  if (url.pathname.includes("/data/")) { event.respondWith(networkFirst(req, 4000)); return; }
  if (url.pathname.includes("/vendor/")) return; // big camera model files: browser cache only
  if (url.pathname.includes("/fonts/") || url.pathname.includes("/icons/")) { event.respondWith(cacheFirst(event)); return; }
  event.respondWith(networkFirst(req, 2500));
});
