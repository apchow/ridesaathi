// Near-miss map: an SVG drawing of the synthetic city (city.json) with the
// hotspots (hotspots.json or /api/hotspots), the no-signal stretch, the rider's
// position and route, and the near-misses this phone logged.

const NS = "http://www.w3.org/2000/svg";

function el(name, attrs = {}, parent) {
  const e = document.createElementNS(NS, name);
  for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

export function ratioClass(r) {
  if (r >= 4) return "hi";
  if (r >= 2) return "mid";
  return "lo";
}

/** Equirectangular metres around the city's south-west corner; y grows southwards (screen). */
export function projector(city) {
  const [lat0, lon0, lat1] = city.bbox;
  const kx = 111320 * Math.cos((((lat0 + lat1) / 2) * Math.PI) / 180), ky = 110574;
  return (lat, lon) => [(lon - lon0) * kx, (lat1 - lat) * ky];
}

function extentOf(points, P) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [la, lo] of points) {
    const [x, y] = P(la, lo);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/**
 * Draw (or redraw) the map into an <svg>.
 * view: "city" (the street grid) | "route" (city + highway + rider)
 */
export function drawMap(svg, { city, hotspots, path = [], rider = null, logged = [], view = "city", focusId = null, widthPx = 350 }) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  if (!city) return;
  const P = projector(city);
  const [lat0, lon0, lat1, lon1] = city.bbox;
  let pts = [[lat0, lon0], [lat1, lon1]];
  if (view === "route") {
    pts = pts.concat(city.highway ? city.highway.coords : []);
    if (path.length) pts = pts.concat(path);
    if (rider) pts.push([rider.lat, rider.lon]);
  }
  const e = extentOf(pts, P);
  const w0 = e.x1 - e.x0, h0 = e.y1 - e.y0;
  const pad = Math.max(w0, h0) * 0.05;
  const vb = { x: e.x0 - pad, y: e.y0 - pad, w: w0 + 2 * pad, h: h0 + 2 * pad };
  const minH = vb.w * 0.42;
  if (vb.h < minH) { vb.y -= (minH - vb.h) / 2; vb.h = minH; }
  const heightPx = Math.round(Math.min(380, Math.max(170, (widthPx * vb.h) / vb.w)));
  svg.setAttribute("viewBox", `${vb.x.toFixed(1)} ${vb.y.toFixed(1)} ${vb.w.toFixed(1)} ${vb.h.toFixed(1)}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg.style.height = heightPx + "px";
  const pxPerM = Math.min(widthPx / vb.w, heightPx / vb.h);
  const m = (px) => px / pxPerM; // pixels -> metres at this zoom

  const line = (coords) => coords.map(([la, lo], i) => { const [x, y] = P(la, lo); return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`; }).join("");

  // streets
  el("path", { d: (city.streets || []).map((s) => line(s.coords)).join(""), class: "m-street", "vector-effect": "non-scaling-stroke" }, svg);
  // highway
  if (city.highway) el("path", { d: line(city.highway.coords), class: "m-highway", "vector-effect": "non-scaling-stroke" }, svg);
  // no-signal stretch
  for (const z of city.dead_zones || []) {
    el("path", { d: line(z.coords), class: "m-dead", "vector-effect": "non-scaling-stroke" }, svg);
    if (view === "route") {
      const mid = z.coords[Math.floor(z.coords.length / 2)] || z.coords[0];
      const a = P(z.coords[0][0], z.coords[0][1]), b = P(z.coords[z.coords.length - 1][0], z.coords[z.coords.length - 1][1]);
      const t = el("text", { x: ((a[0] + b[0]) / 2).toFixed(1), y: (a[1] - m(9)).toFixed(1), class: "m-label m-dead-label", "font-size": m(10).toFixed(1), "text-anchor": "middle" }, svg);
      t.textContent = "NO SIGNAL";
      void mid;
    }
  }
  // signals
  for (const [la, lo] of city.signals || []) {
    const [x, y] = P(la, lo);
    el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: m(2.2).toFixed(1), class: "m-signal" }, svg);
  }
  // heat (windows with raised hard braking)
  const heat = (hotspots && hotspots.heat) || [];
  for (const h of heat) {
    if (!(h.ratio >= 1.5)) continue;
    const [x, y] = P(h.lat, h.lon);
    el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: m(3.2).toFixed(1), class: `m-heat ${ratioClass(h.ratio)}` }, svg);
  }
  // route travelled
  if (path.length > 1) el("path", { d: line(path), class: "m-route", "vector-effect": "non-scaling-stroke" }, svg);
  // hotspots
  const hs = (hotspots && hotspots.hotspots) || [];
  hs.forEach((h, i) => {
    const [x, y] = P(h.lat, h.lon);
    const r = m(5 + 2.2 * Math.sqrt(Math.max(1, h.rate_ratio)));
    const g = el("g", { class: `m-hot ${ratioClass(h.rate_ratio)}${focusId === h.id ? " focus" : ""}`, "data-id": h.id }, svg);
    el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: r.toFixed(1), "vector-effect": "non-scaling-stroke" }, g);
    if (i < 3 || focusId === h.id) {
      const t = el("text", { x: (x + r + m(3)).toFixed(1), y: (y + m(3.5)).toFixed(1), class: "m-label", "font-size": m(10).toFixed(1) }, g);
      t.textContent = h.id;
    }
  });
  // near-misses logged on this phone
  for (const ev of logged) {
    const [x, y] = P(ev.lat, ev.lon);
    const s = m(4);
    el("path", { d: `M${x - s} ${y - s}L${x + s} ${y + s}M${x - s} ${y + s}L${x + s} ${y - s}`, class: "m-logged", "vector-effect": "non-scaling-stroke" }, svg);
  }
  // rider
  if (rider) {
    const [x, y] = P(rider.lat, rider.lon);
    const g = el("g", { class: "m-rider" }, svg);
    if (rider.heading_deg != null) {
      const a = (rider.heading_deg * Math.PI) / 180, L = m(15);
      const tip = [x + Math.sin(a) * L, y - Math.cos(a) * L];
      const l = [x + Math.sin(a - 2.5) * m(6), y - Math.cos(a - 2.5) * m(6)];
      const r = [x + Math.sin(a + 2.5) * m(6), y - Math.cos(a + 2.5) * m(6)];
      el("path", { d: `M${tip[0]} ${tip[1]}L${l[0]} ${l[1]}L${r[0]} ${r[1]}Z`, class: "m-rider-dir" }, g);
    }
    el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: m(6).toFixed(1), class: "m-rider-dot", "vector-effect": "non-scaling-stroke" }, g);
  }
}

/** Hotspots sorted by distance from a point (or by risk when there is no point). */
export function nearestHotspots(hotspots, at, haversineM, n = 5) {
  const hs = (hotspots && hotspots.hotspots) || [];
  if (!at) return hs.slice().sort((a, b) => b.rate_ratio - a.rate_ratio).slice(0, n).map((h) => ({ h, d: null }));
  return hs.map((h) => ({ h, d: haversineM(at.lat, at.lon, h.lat, h.lon) })).sort((a, b) => a.d - b.d).slice(0, n);
}
