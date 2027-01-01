// City engineer dashboard: near-miss hotspots from fleet hard braking (simulated city and fleet).
//
// Data: GET api/hotspots, then live updates over api/stream, when ridesaathi.server is running;
// otherwise the bundled data/hotspots.json. Geometry and the simulation check come from
// data/city.json, the weeks-vs-years comparison from data/nearmiss_eval.json.
// The map is drawn from city.json: no map tiles, no third-party requests.

const SVGNS = "http://www.w3.org/2000/svg";
const THEME_KEY = "rs.dashTheme";
const MATCH_M = 50; // a hotspot "finds" a planted point within 50 m (same rule as ridesaathi.nearmiss.evaluate)
const M_LAT = 111320;

const $ = (sel, root = document) => root.querySelector(sel);
const nfInt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const fmtInt = (x) => (x == null || !Number.isFinite(+x) ? "–" : nfInt.format(+x));
const fmtBig = (x) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)} million` : fmtInt(x));
const fmtPct = (p) => {
  if (p == null || !Number.isFinite(p)) return "–";
  const v = Math.round(p * 1000) / 10; // one decimal unless it is a whole number: 42.5%, 100%
  return `${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)}%`;
};
const fmtConf = (p) => (p == null ? "–" : p >= 0.9995 ? ">99.9%" : `${(p * 100).toFixed(1)}%`);
const fmtRatio = (r) => (r == null ? "–" : r >= 10 ? `${r.toFixed(0)}×` : `${r.toFixed(1)}×`);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TYPE_NAME = { midblock: "Mid-block", junction: "Junction", stop: "Stop line / signal" };
const typeName = (t) => TYPE_NAME[t] || t || "–";

const state = {
  city: null, doc: null, ev: null, server: false, source: "file", conn: "loading",
  selected: null, userSelected: false, truth: false, proj: null, matches: null,
};

// ------------------------------------------------------------------------------------------------
// small DOM helpers (all text goes through textContent)
// ------------------------------------------------------------------------------------------------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k === "style") n.setAttribute("style", v);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
function sv(tag, attrs = {}, text) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}
/** replaceChildren without the "null" text nodes it would make for skipped (null/false) children */
function put(node, ...kids) {
  node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
}
const fmt1 = (x) => (x == null || !Number.isFinite(+x) ? "–" : (+x).toFixed(1));
function setText(sel, text) {
  const n = $(sel);
  if (n && n.textContent !== text) {
    n.textContent = text;
    return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------------------
// theme: Auto (system) / Day / Night, remembered on this device
// ------------------------------------------------------------------------------------------------
function themeChoice() {
  try { return localStorage.getItem(THEME_KEY) || "auto"; } catch { return "auto"; }
}
function applyTheme(choice) {
  const root = document.documentElement;
  if (choice === "light" || choice === "dark") root.setAttribute("data-theme", choice);
  else root.removeAttribute("data-theme");
  for (const b of document.querySelectorAll("[data-theme-choice]")) {
    b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice));
  }
}
function isDark() {
  const t = document.documentElement.getAttribute("data-theme");
  if (t === "dark") return true;
  if (t === "light") return false;
  return matchMedia("(prefers-color-scheme: dark)").matches;
}
function initTheme(onChange) {
  applyTheme(themeChoice());
  for (const b of document.querySelectorAll("[data-theme-choice]")) {
    b.addEventListener("click", () => {
      const c = b.dataset.themeChoice;
      try { localStorage.setItem(THEME_KEY, c); } catch { /* private mode */ }
      applyTheme(c);
      onChange();
    });
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", onChange);
}

// ------------------------------------------------------------------------------------------------
// data
// ------------------------------------------------------------------------------------------------
async function getJSON(url, timeoutMs = 5000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { cache: "no-cache", signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

function blackspotRows(ev) {
  const b = ev && ev.blackspot;
  const rows = Array.isArray(b) ? b : (b && b.by_year) || [];
  return rows.filter((r) => Number.isFinite(r.year) && Number.isFinite(r.share_identified));
}
const dayOf = (r) => (Number.isFinite(r.day) ? r.day : Number.isFinite(r.week) ? r.week * 7 : null);

// ------------------------------------------------------------------------------------------------
// colour: "semantic heat" ramp for x-normal hard braking, log scale; its own steps per theme
// (light: pale amber to deep red; dark: dim amber to bright red-orange, so more = more contrast)
// ------------------------------------------------------------------------------------------------
const RAMP = {
  light: ["#f1d38c", "#e8a446", "#d4692d", "#b03526", "#7a1820"],
  dark: ["#5e4521", "#9b6826", "#d1772f", "#ef5d3e", "#ff9e80"],
};
const R_LO = 1.5, R_HI = 24;
const heatT = (r) => clamp(Math.log(Math.max(r, 1e-9) / R_LO) / Math.log(R_HI / R_LO), 0, 1);
function hex2rgb(h) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }
function heatColor(ratio, dark = isDark()) {
  const stops = dark ? RAMP.dark : RAMP.light;
  const t = heatT(ratio) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(t));
  const f = t - i;
  const a = hex2rgb(stops[i]), b = hex2rgb(stops[i + 1]);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(",")})`;
}
function inkOn(rgb) { // white or near-black label on a fill
  const [r, g, b] = rgb.match(/\d+/g).map(Number).map((v) => v / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? "#1c2321" : "#ffffff";
}

// ------------------------------------------------------------------------------------------------
// geometry: equirectangular metres; the highway east of the city is drawn compressed
// ------------------------------------------------------------------------------------------------
const VW = 820, VH = 530;
function projection(city) {
  const [lat0, lon0, lat1, lon1] = city.bbox;
  const mLon = M_LAT * Math.cos((lat0 * Math.PI) / 180);
  const W = (lon1 - lon0) * mLon, H = (lat1 - lat0) * M_LAT;
  const hw = (city.highway && city.highway.coords) || [];
  const xEndM = Math.max(W, ...hw.map((c) => (c[1] - lon0) * mLon));
  const L = 78, T = 36, B = 18;
  const S = VH - T - B;
  const s = S / Math.max(W, H);
  const knee = W + 230; // metres east of the west edge drawn to scale; beyond it, compressed
  const xKnee = L + knee * s;
  const xRight = VW - 26;
  const k = xEndM > knee ? (xRight - xKnee) / (xEndM - knee) : s;
  const X = (mx) => (mx <= knee ? L + mx * s : xKnee + (mx - knee) * k);
  const p = (lat, lon) => [X((lon - lon0) * mLon), T + (H - (lat - lat0) * M_LAT) * s];
  return { p, X, s, k, knee, xKnee, xRight, W, H, L, T, S, mLon, lat0, lon0, lat1, lon1, xEndM };
}
function distM(a, b) {
  const mLon = M_LAT * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lat - b.lat) * M_LAT, (a.lon - b.lon) * mLon);
}
function matchTruth(hotspots, zones) {
  const byHotspot = new Map(), byZone = new Map();
  for (const h of hotspots) {
    let best = null;
    for (const z of zones) {
      const d = distM(h, z);
      if (!best || d < best.d) best = { z, d };
    }
    if (best && best.d <= MATCH_M) {
      byHotspot.set(h.id, best);
      const prev = byZone.get(best.z.id);
      if (!prev || best.d < prev.d) byZone.set(best.z.id, { h, d: best.d });
    }
  }
  return { byHotspot, byZone };
}

// ------------------------------------------------------------------------------------------------
// map
// ------------------------------------------------------------------------------------------------
function renderMap() {
  const svg = $("#map");
  const city = state.city;
  put(svg, sv("desc", { id: "map-desc" }, "Map of the synthetic city with near-miss hotspots. The ranked table below lists every hotspot."));
  if (!city || !Array.isArray(city.bbox)) {
    const t = sv("text", { x: VW / 2, y: VH / 2, "text-anchor": "middle", class: "maplabel" },
      "City geometry (data/city.json) not found. Run: python -m ridesaathi.nearmiss.evaluate");
    svg.append(t);
    return;
  }
  const P = (state.proj = projection(city));
  const dark = isDark();
  const defs = sv("defs");
  const blur = sv("filter", { id: "heatblur", x: "-50%", y: "-50%", width: "200%", height: "200%" });
  blur.append(sv("feGaussianBlur", { stdDeviation: "3.4" }));
  const hatch = sv("pattern", { id: "deadhatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
  hatch.append(sv("rect", { width: 2.2, height: 6, fill: "var(--map-dead)", opacity: 0.55 }));
  defs.append(blur, hatch);
  svg.append(defs);

  // ground
  const [gx0, gy0] = [P.L - 16, P.T - 14];
  svg.append(sv("rect", { class: "ground", x: gx0, y: gy0, width: VW - gx0 - 6, height: P.S + 28, rx: 10 }));

  // highway (and its no-signal stretch)
  const hw = (city.highway && city.highway.coords) || [];
  if (hw.length >= 2) {
    const pts = hw.map((c) => P.p(c[0], c[1]));
    const d = `M${pts.map((q) => q.map((v) => v.toFixed(1)).join(",")).join("L")}`;
    svg.append(sv("path", { d, class: "hwy-casing", "stroke-width": 9 }), sv("path", { d, class: "hwy", "stroke-width": 7 }));
    const y = pts[0][1];
    for (const dz of city.dead_zones || []) {
      const a = P.p(dz.coords[0][0], dz.coords[0][1]), b = P.p(dz.coords[dz.coords.length - 1][0], dz.coords[dz.coords.length - 1][1]);
      svg.append(sv("rect", { x: a[0], y: y - 13, width: b[0] - a[0], height: 26, fill: "url(#deadhatch)", rx: 3 }));
      svg.append(sv("line", { x1: a[0], y1: y, x2: b[0], y2: y, class: "dead", "stroke-width": 3 }));
      const kmA = ((dz.coords[0][1] - P.lon0) * P.mLon - P.W) / 1000;
      const kmB = ((dz.coords[dz.coords.length - 1][1] - P.lon0) * P.mLon - P.W) / 1000;
      const cx = (a[0] + b[0]) / 2;
      svg.append(sv("text", { x: cx, y: y - 22, "text-anchor": "middle", class: "maplabel dead-l" }, "No mobile signal"));
      svg.append(sv("text", { x: cx, y: y + 28, "text-anchor": "middle", class: "maplabel" }, `${kmA.toFixed(1)}–${kmB.toFixed(1)} km past the city`));
    }
    // compression break and distance ticks beyond the city edge
    const bx = P.xKnee;
    svg.append(sv("line", { x1: bx - 4, y1: y + 9, x2: bx, y2: y - 9, class: "break" }), sv("line", { x1: bx + 1, y1: y + 9, x2: bx + 5, y2: y - 9, class: "break" }));
    for (const km of [2, 4, 6]) {
      const mx = P.W + km * 1000;
      if (mx > P.xEndM) continue;
      const x = P.X(mx);
      svg.append(sv("line", { x1: x, y1: y + 5, x2: x, y2: y + 9, class: "break" }));
    }
    svg.append(sv("text", { x: P.X(P.W) + 8, y: y - 12, class: "maplabel strong" }, "Highway →"));
    svg.append(sv("text", { x: P.xRight, y: y + 44, "text-anchor": "end", class: "maplabel" }, "not to scale past the break"));
  }

  // scale bar and north arrow, in the empty corner east of the grid
  {
    const x0 = P.xRight - 500 * P.s, yb = P.T + P.S - 8;
    svg.append(sv("line", { x1: x0, y1: yb, x2: P.xRight, y2: yb, class: "break" }),
      sv("line", { x1: x0, y1: yb - 4, x2: x0, y2: yb, class: "break" }), sv("line", { x1: P.xRight, y1: yb - 4, x2: P.xRight, y2: yb, class: "break" }),
      sv("text", { x: (x0 + P.xRight) / 2, y: yb - 7, "text-anchor": "middle", class: "maplabel" }, "500 m"));
    const nx = P.xRight - 8, ny = P.T + 6;
    svg.append(sv("path", { d: `M${nx},${ny} l5,13 l-5,-3 l-5,3 z`, fill: "var(--muted)" }),
      sv("text", { x: nx, y: ny + 26, "text-anchor": "middle", class: "maplabel" }, "N"));
  }

  // streets: casing, then road
  const streets = city.streets || [];
  const gStreets = sv("g");
  for (const st of streets) {
    const [a, b] = [P.p(st.coords[0][0], st.coords[0][1]), P.p(st.coords[st.coords.length - 1][0], st.coords[st.coords.length - 1][1])];
    gStreets.append(sv("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: "casing", "stroke-width": 6.5 }));
  }
  for (const st of streets) {
    const [a, b] = [P.p(st.coords[0][0], st.coords[0][1]), P.p(st.coords[st.coords.length - 1][0], st.coords[st.coords.length - 1][1])];
    gStreets.append(sv("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: "road", "stroke-width": 4.5 }));
  }
  svg.append(gStreets);

  // street names: Mains on the left, Crosses on top
  const gLab = sv("g");
  for (const st of streets) {
    const [a, b] = [st.coords[0], st.coords[st.coords.length - 1]];
    const horizontal = Math.abs(a[0] - b[0]) < 1e-7;
    if (horizontal) {
      const [, y] = P.p(a[0], Math.min(a[1], b[1]));
      gLab.append(sv("text", { x: P.L - 22, y: y + 3.5, "text-anchor": "end", class: "maplabel" }, st.name));
    } else {
      const [x] = P.p(Math.max(a[0], b[0]), a[1]);
      gLab.append(sv("text", { x, y: P.T - 21, "text-anchor": "middle", class: "maplabel" }, st.name.replace(/ Cross$/, "")));
    }
  }
  gLab.append(sv("text", { x: P.L - 22, y: P.T - 21, "text-anchor": "end", class: "maplabel strong" }, "Cross →"));
  svg.append(gLab);

  // signals
  const gSig = sv("g");
  for (const [la, lo] of city.signals || []) {
    const [x, y] = P.p(la, lo);
    gSig.append(sv("circle", { cx: x, cy: y, r: 3.6, class: "signal" }), sv("circle", { cx: x, cy: y, r: 1.3, class: "signal-dot" }));
  }
  svg.append(gSig);

  // heat (20 m cells, blurred), hottest drawn last
  const heat = (state.doc && state.doc.heat) || [];
  const cellM = inferCellM(heat);
  const gHeat = sv("g", { filter: "url(#heatblur)", "aria-hidden": "true" });
  const order = heat.map((c, i) => i).sort((a, b) => heat[a].ratio - heat[b].ratio); // hottest drawn last
  for (const i of order) {
    const c = heat[i];
    const [x, y] = P.p(c.lat, c.lon);
    const t = heatT(c.ratio);
    gHeat.append(sv("circle", {
      cx: x.toFixed(1), cy: y.toFixed(1), r: Math.max(2.4, cellM * P.s * (0.8 + 1.1 * t)).toFixed(1),
      fill: heatColor(c.ratio, dark), "fill-opacity": (0.1 + 0.8 * t ** 1.2).toFixed(2),
    }));
  }
  svg.append(gHeat);

  // simulation check: planted conflict points (never used by the engine)
  const zones = (city.simulation_truth && city.simulation_truth.zones) || [];
  const hotspots = (state.doc && state.doc.hotspots) || [];
  state.matches = matchTruth(hotspots, zones);
  if (state.truth) {
    const gT = sv("g", { "aria-hidden": "true" });
    for (const z of zones) {
      const [x, y] = P.p(z.lat, z.lon);
      const found = state.matches.byZone.has(z.id);
      gT.append(sv("circle", { cx: x, cy: y, r: 21, class: `truth${found ? "" : " missed"}` }));
      const top = y - 17 < P.T + 4; // near the top edge: label below, clear of the street names
      gT.append(sv("text", { x: x + 17, y: top ? y + 27 : y - 17, class: "truth-l" }, z.id));
    }
    svg.append(gT);
  }

  // hotspots
  const gH = sv("g");
  for (const h of hotspots) {
    const [x, y] = P.p(h.lat, h.lon);
    const r = 6 + Math.sqrt(Math.max(0, h.events || 0)) * 1.2;
    const fill = heatColor(h.rate_ratio, dark);
    const g = sv("g", {
      class: `hs${state.selected === h.id ? " selected" : ""}`, tabindex: 0, role: "button", "data-id": h.id,
      "aria-label": `${h.id}: ${h.street}. ${fmtRatio(h.rate_ratio)} normal hard braking, ${h.events} hard brakes in ${h.passes} passes.`,
      transform: `translate(${x.toFixed(1)},${y.toFixed(1)})`,
    });
    g.append(sv("circle", { r: r + 7, class: "hit" }), sv("circle", { r: r + 4.5, class: "sel" }), sv("circle", { r, class: "mark", fill }));
    g.append(sv("text", { y: 3.5, "text-anchor": "middle", fill: inkOn(fill) }, h.id.replace(/^N/, "")));
    g.addEventListener("pointerenter", () => showHotspotTip(h, g));
    g.addEventListener("pointerleave", () => hideTip("#map-tip"));
    g.addEventListener("focus", () => showHotspotTip(h, g));
    g.addEventListener("blur", () => hideTip("#map-tip"));
    g.addEventListener("click", () => select(h.id, true));
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(h.id, true); }
    });
    gH.append(g);
  }
  // selected on top
  const selG = [...gH.children].find((n) => n.getAttribute("data-id") === state.selected);
  if (selG) gH.append(selG);
  svg.append(gH);

  renderTruthSummary(zones, hotspots);
  renderMapLegend(dark);
}

function inferCellM(heat) {
  if (heat.length < 2) return 20;
  const lats = [...new Set(heat.map((c) => c.lat))].sort((a, b) => a - b);
  let best = Infinity;
  for (let i = 1; i < lats.length; i++) {
    const d = (lats[i] - lats[i - 1]) * M_LAT;
    if (d > 1 && d < best) best = d;
  }
  return Number.isFinite(best) ? clamp(best, 5, 100) : 20;
}

function renderTruthSummary(zones, hotspots) {
  const box = $("#truth-summary");
  if (!state.truth || !zones.length) {
    box.hidden = true;
    return;
  }
  const found = state.matches.byZone.size;
  const unmatched = hotspots.filter((h) => !state.matches.byHotspot.has(h.id)).length;
  put(box, 
    el("b", { text: `${found} of ${zones.length}` }), " planted conflict points found (a hotspot within 50 m). ",
    el("b", { text: String(unmatched) }), ` flagged spot${unmatched === 1 ? " has" : "s have"} no planted point nearby. `,
    "Rings: planted points (dashed = not found). The engine never sees them.",
  );
  box.hidden = false;
}

function renderMapLegend(dark) {
  const box = $("#map-legend");
  const stops = (dark ? RAMP.dark : RAMP.light).join(",");
  const ramp = el("span", { class: "ramp" },
    el("span", { class: "bar", style: `background: linear-gradient(90deg, ${stops})` }),
    el("span", { class: "ticks" }, ...[1.5, 3, 6, 12, 24].map((v) => el("span", { text: `${v}×` }))));
  const sizes = document.createElementNS(SVGNS, "svg");
  sizes.setAttribute("width", "78");
  sizes.setAttribute("height", "26");
  let cx = 8;
  for (const ev of [5, 20, 50]) {
    const r = (6 + Math.sqrt(ev) * 1.2) * 0.62;
    sizes.append(sv("circle", { cx: cx + r, cy: 13, r, fill: "none", stroke: "var(--muted)", "stroke-width": 1.2 }));
    cx += 2 * r + 5;
  }
  const sig = document.createElementNS(SVGNS, "svg");
  sig.setAttribute("width", "12");
  sig.setAttribute("height", "12");
  sig.append(sv("circle", { cx: 6, cy: 6, r: 4.2, class: "signal" }), sv("circle", { cx: 6, cy: 6, r: 1.5, class: "signal-dot" }));
  const items = [
    el("span", { class: "it" }, ramp, el("span", { text: "× normal hard braking (colour)" })),
    el("span", { class: "it" }, sizes, el("span", { text: "hard brakes (size)" })),
    el("span", { class: "it" }, sig, el("span", { text: "signalised junction" })),
  ];
  if (state.truth) {
    const tr = document.createElementNS(SVGNS, "svg");
    tr.setAttribute("width", "16");
    tr.setAttribute("height", "16");
    tr.append(sv("circle", { cx: 8, cy: 8, r: 6.5, class: "truth" }));
    items.push(el("span", { class: "it" }, tr, el("span", { text: "planted point (simulation only)" })));
  }
  put(box, ...items);
}

// ------------------------------------------------------------------------------------------------
// tooltips
// ------------------------------------------------------------------------------------------------
function placeTip(tip, wrap, x, y) {
  const w = wrap.clientWidth;
  tip.hidden = false;
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = x + 16, top = y - th / 2;
  if (left + tw > w - 4) left = x - tw - 16;
  top = clamp(top, 4, Math.max(4, wrap.clientHeight - th - 4));
  tip.style.left = `${Math.max(4, left)}px`;
  tip.style.top = `${top}px`;
}
function hideTip(sel) {
  const t = $(sel);
  if (t) t.hidden = true;
}
function showHotspotTip(h, g) {
  const tip = $("#map-tip"), wrap = $("#map-wrap"), svg = $("#map");
  const m = svg.getScreenCTM();
  const box = wrap.getBoundingClientRect();
  const [x, y] = state.proj.p(h.lat, h.lon);
  const pt = new DOMPoint(x, y).matrixTransform(m);
  const match = state.truth && state.matches && state.matches.byHotspot.get(h.id);
  put(tip, 
    el("div", { class: "t-h", text: `${h.id} · ${typeName(h.type)}` }),
    el("div", { text: h.street }),
    el("div", { style: "margin:6px 0 4px" }, el("span", { class: "t-v", text: fmtRatio(h.rate_ratio) }), " normal hard braking"),
    el("div", { class: "t-row" }, "Hard brakes / passes", el("b", { text: `${fmtInt(h.events)} / ${fmtInt(h.passes)}` })),
    el("div", { class: "t-row" }, "Per 1,000 passes", el("b", { text: fmt1(h.per_1000_passes) })),
    el("div", { class: "t-row" }, "Sure it is above 2×", el("b", { text: fmtConf(h.prob_above_2x) })),
    el("div", { class: "t-row" }, "Rider nudge", el("b", { text: `${h.nudge_kmh} km/h` })),
    match ? el("div", { style: "margin-top:5px;color:var(--map-truth)", text: `Simulation check: planted point ${match.z.id}, ${match.d.toFixed(0)} m away` }) : null,
  );
  placeTip(tip, wrap, pt.x - box.left, pt.y - box.top);
}

// ------------------------------------------------------------------------------------------------
// selection, detail card, table
// ------------------------------------------------------------------------------------------------
function select(id, byUser = false) {
  state.selected = id;
  if (byUser) state.userSelected = true;
  for (const g of document.querySelectorAll("#map .hs")) {
    const on = g.getAttribute("data-id") === id;
    g.classList.toggle("selected", on);
    if (on) g.parentNode.append(g);
  }
  for (const tr of document.querySelectorAll("#hot-table tbody tr[data-id]")) {
    tr.classList.toggle("selected", tr.dataset.id === id);
    tr.setAttribute("aria-selected", String(tr.dataset.id === id));
  }
  renderDetail();
}

function renderDetail() {
  const box = $("#detail");
  const hs = (state.doc && state.doc.hotspots) || [];
  const h = hs.find((x) => x.id === state.selected) || hs[0];
  if (!h) {
    put(box, el("div", { class: "label", text: "Hotspots" }),
      el("div", { class: "where", text: state.doc ? "No hotspot flagged yet." : "No hotspot data." }),
      el("div", { class: "nudge", text: "Spots are flagged once enough vehicles have passed to be sure." }));
    return;
  }
  const color = heatColor(h.rate_ratio);
  const match = state.truth && state.matches && state.matches.byHotspot.get(h.id);
  const isTop = hs[0] && hs[0].id === h.id;
  put(box, 
    el("div", { class: "top" },
      el("span", { class: "label", text: state.userSelected ? "Selected hotspot" : isTop ? "Top hotspot" : "Hotspot" }),
      el("span", { class: "type-chip", text: `${h.id} · ${typeName(h.type)}` })),
    el("div", { class: "where", text: h.street }),
    el("div", { class: "big" },
      el("span", { class: "swatch", style: `background:${color};width:14px;height:14px` }),
      el("span", { class: "v", text: fmtRatio(h.rate_ratio) }),
      el("span", { class: "u", text: `normal hard braking for a ${typeName(h.type).toLowerCase()} spot` })),
    el("div", { class: "facts" },
      el("div", {}, el("div", { class: "fv", text: `${fmtInt(h.events)} / ${fmtInt(h.passes)}` }), el("div", { class: "fl", text: "hard brakes / passes" })),
      el("div", {}, el("div", { class: "fv", text: fmt1(h.per_1000_passes) }), el("div", { class: "fl", text: "per 1,000 passes" })),
      el("div", {}, el("div", { class: "fv", text: fmtConf(h.prob_above_2x) }), el("div", { class: "fl", text: "sure it is above 2×" }))),
    el("div", { class: "fix" }, el("b", { text: "Suggested fix: " }), h.suggested_fix || "–"),
    el("div", { class: "nudge", text: `Riders approaching hear a nudge to slow to ${h.nudge_kmh} km/h.` }),
    match ? el("div", { class: "truthline", text: `Simulation check: planted point ${match.z.id} (${match.z.kind}), ${match.d.toFixed(0)} m away` }) : null,
  );
}

function renderTable(prevDoc) {
  const tbody = $("#hot-table tbody");
  const hs = (state.doc && state.doc.hotspots) || [];
  for (const th of document.querySelectorAll("#hot-table .truth-col")) th.hidden = !state.truth;
  const prev = new Map(((prevDoc && prevDoc.hotspots) || []).map((h) => [h.id, h]));
  if (!hs.length) {
    put(tbody, el("tr", { class: "empty-row" }, el("td", { colspan: 10, text: state.doc ? "No hotspot flagged yet: not enough data." : "No hotspot data found." })));
    return;
  }
  const rows = hs.map((h, i) => {
    const color = heatColor(h.rate_ratio);
    const match = state.matches && state.matches.byHotspot.get(h.id);
    const tr = el("tr", { "data-id": h.id, tabindex: 0, "aria-selected": String(h.id === state.selected) },
      el("td", { class: "rank", text: String(i + 1) }),
      el("td", { class: "where" }, el("span", { class: "swatch", style: `background:${color}` }), h.street),
      el("td", {}, el("span", { class: "type-chip", text: typeName(h.type) })),
      el("td", {}, el("div", { class: "xnorm" }, el("b", { text: fmtRatio(h.rate_ratio) }),
        el("span", { class: "meter" }, el("i", { style: `width:${(heatT(h.rate_ratio) * 100).toFixed(0)}%;background:${color}` })))),
      el("td", { class: "num mono nowrap", text: `${fmtInt(h.events)} / ${fmtInt(h.passes)}` }),
      el("td", { class: "num mono", text: fmt1(h.per_1000_passes) }),
      el("td", { class: "num mono", text: fmtConf(h.prob_above_2x) }),
      el("td", { class: "fixcell", text: h.suggested_fix || "–" }),
      el("td", { class: "mono nowrap", text: `${h.nudge_kmh} km/h` }),
      el("td", { class: `truth-col truthcell${match ? "" : " miss"}`, hidden: !state.truth, text: match ? `${match.z.id} · ${match.d.toFixed(0)} m` : "none within 50 m" }),
    );
    if (h.id === state.selected) tr.classList.add("selected");
    const p = prev.get(h.id);
    if (prevDoc && (!p || p.events !== h.events || p.passes !== h.passes || p.rate_ratio !== h.rate_ratio)) tr.classList.add("flash");
    tr.addEventListener("click", () => select(h.id, true));
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(h.id, true); }
    });
    return tr;
  });
  put(tbody, ...rows);
  const b = (state.doc && state.doc.baseline) || {};
  const parts = [];
  if (b.midblock_per_1000_passes != null) parts.push(`${b.midblock_per_1000_passes} mid-block`);
  if (b.junction_per_1000_passes != null) parts.push(`${b.junction_per_1000_passes} at junctions`);
  if (b.stop_per_1000_passes != null) parts.push(`${b.stop_per_1000_passes} where vehicles stop`);
  setText("#baseline", parts.length ? `Normal hard braking per 1,000 passes: ${parts.join(" · ")}` : "");
}

// ------------------------------------------------------------------------------------------------
// KPIs
// ------------------------------------------------------------------------------------------------
function evalHeadline(ev) {
  if (!ev) return null;
  const rows = (ev.nearmiss || []).filter((r) => dayOf(r) != null);
  if (!rows.length) return null;
  const best = Math.max(...rows.map((r) => r.recall || 0));
  const first = rows.find((r) => (r.recall || 0) >= best - 1e-9);
  const bs = blackspotRows(ev);
  const last = bs[bs.length - 1];
  return {
    recall: best, days: dayOf(first), found: first.found ? first.found.length : null,
    zones: (ev.zones || []).length || null, lastDay: dayOf(rows[rows.length - 1]),
    bsShare: last ? last.share_identified : null, bsYears: last ? last.year : null,
    bsCrashes: last ? last.expected_serious_crashes_at_zones : null,
    vehicles: ev.fleet && ev.fleet.vehicles,
  };
}

function renderKpis(prevDoc) {
  const s = (state.doc && state.doc.summary) || {};
  const ps = (prevDoc && prevDoc.summary) || {};
  const hl = evalHeadline(state.ev);
  const srv = (state.doc && state.doc.server) || {};
  const pulse = (sel, changed) => {
    if (!changed || !prevDoc) return;
    const n = $(sel);
    n.classList.remove("flash-v");
    void n.offsetWidth;
    n.classList.add("flash-v");
  };
  setText("#k-km", s.km != null ? fmtInt(Math.round(s.km)) : "–");
  pulse("#k-km", s.km !== ps.km);
  let base = hl && hl.lastDay ? `${Math.round(hl.lastDay / 7)} weeks` : "simulated";
  if (hl && hl.vehicles) base += `, ${hl.vehicles} vehicles`;
  if (srv.rides_uploaded) base += ` + ${srv.rides_uploaded} uploaded ride${srv.rides_uploaded === 1 ? "" : "s"}`;
  setText("#k-km-s", base);
  setText("#k-trips", fmtInt(s.trips));
  pulse("#k-trips", s.trips !== ps.trips);
  setText("#k-trips-s", s.points ? `${fmtBig(s.points)} GPS points` : "\u00a0");
  setText("#k-brakes", fmtInt(s.hard_brakes));
  pulse("#k-brakes", s.hard_brakes !== ps.hard_brakes);
  const hs = (state.doc && state.doc.hotspots) || [];
  setText("#k-hot", fmtInt(hs.length));
  pulse("#k-hot", prevDoc && hs.length !== ((prevDoc.hotspots || []).length));
  const p = (state.doc && state.doc.params) || {};
  setText("#k-hot-s", `> ${p.flag_ratio || 2}× normal, ${Math.round((p.flag_prob || 0.95) * 100)}% sure`);
  if (hl) {
    setText("#k-found", hl.days != null ? `${hl.days} day${hl.days === 1 ? "" : "s"}` : "–");
    setText("#k-found-s", `of fleet GPS to find ${fmtPct(hl.recall)} of the planted danger spots${hl.found && hl.zones ? ` (${hl.found} of ${hl.zones})` : ""}`);
    setText("#k-black", fmtPct(hl.bsShare));
    setText("#k-black-s", hl.bsYears ? `identified after ${hl.bsYears} years, after about ${Math.round(hl.bsCrashes || 0)} serious crashes there` : "");
  } else {
    setText("#k-found", "–");
    setText("#k-found-s", "evaluation not found (python -m ridesaathi.nearmiss.evaluate)");
    setText("#k-black", "–");
    setText("#k-black-s", "\u00a0");
  }
}

// ------------------------------------------------------------------------------------------------
// chart: share of planted spots identified vs time (log time axis, days)
// ------------------------------------------------------------------------------------------------
const CH = { w: 520, h: 214, l: 40, r: 14, t: 22, b: 34 };
const X_TICKS = [[1, "1 day"], [7, "1 week"], [30, "1 month"], [365, "1 year"], [1095, "3 years"]];
const X_MAX = 1300;
function fmtWhen(day, long = false) {
  if (day >= 365) return `Year ${Math.round(day / 365)}`;
  return long && day % 7 === 0 ? `Day ${day} · week ${day / 7}` : `Day ${day}`;
}

function chartSeries(ev) {
  const engine = (ev.nearmiss || []).map((r) => ({ x: dayOf(r), y: r.recall, r })).filter((q) => q.x >= 1 && Number.isFinite(q.y));
  const held = (ev.held_out || []).map((c) => ({
    name: `Held-out city ${c.city_seed}`,
    pts: (c.rows || []).map((r) => ({ x: dayOf(r), y: r.recall, r })).filter((q) => q.x >= 1 && Number.isFinite(q.y)),
  })).filter((c) => c.pts.length);
  const black = blackspotRows(ev).map((r) => ({ x: Math.round(r.year * 365), y: r.share_identified, r }));
  return { engine, held, black };
}

function renderChart() {
  const svg = $("#chart");
  const ev = state.ev;
  put(svg, );
  const legend = $("#chart-legend");
  if (!ev) {
    svg.append(sv("text", { x: CH.w / 2, y: CH.h / 2, "text-anchor": "middle", class: "tick" }, "Evaluation data (data/nearmiss_eval.json) not found."));
    put(legend, );
    return;
  }
  const S = chartSeries(ev);
  const pw = CH.w - CH.l - CH.r, ph = CH.h - CH.t - CH.b;
  const x = (d) => CH.l + (Math.log10(d) / Math.log10(X_MAX)) * pw;
  const y = (v) => CH.t + (1 - v) * ph;
  // grid + axes
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(sv("line", { x1: CH.l, x2: CH.l + pw, y1: y(v), y2: y(v), class: v === 0 ? "axis" : "grid" }));
    svg.append(sv("text", { x: CH.l - 6, y: y(v) + 3.5, "text-anchor": "end", class: "tick" }, `${v * 100}%`));
  }
  X_TICKS.forEach(([d, lab], i) => {
    svg.append(sv("line", { x1: x(d), x2: x(d), y1: CH.t + ph, y2: CH.t + ph + 4, class: "axis" }));
    svg.append(sv("text", { x: x(d), y: CH.t + ph + 16, "text-anchor": i === X_TICKS.length - 1 ? "end" : i === 0 ? "start" : "middle", class: "tick" }, lab));
  });
  svg.append(sv("text", { x: CH.l + pw, y: CH.h - 2, "text-anchor": "end", class: "tick" }, "time since data collection began (log scale)"));

  const path = (pts) => `M${pts.map((q) => `${x(q.x).toFixed(1)},${y(q.y).toFixed(1)}`).join("L")}`;
  for (const c of S.held) svg.append(sv("path", { d: path(c.pts), class: "line ctx s-engine" }));
  if (S.black.length) svg.append(sv("path", { d: path(S.black), class: "line s-black" }));
  if (S.engine.length) svg.append(sv("path", { d: path(S.engine), class: "line s-engine" }));
  for (const q of S.black) svg.append(sv("circle", { cx: x(q.x), cy: y(q.y), r: 4, class: "dot f-black" }));
  for (const q of S.engine) svg.append(sv("circle", { cx: x(q.x), cy: y(q.y), r: 4, class: "dot f-engine" }));

  // direct labels: the two endpoints that carry the story
  const hl = evalHeadline(ev);
  if (S.engine.length && hl) {
    const fq = S.engine.find((q) => q.x === hl.days) || S.engine[S.engine.length - 1];
    svg.append(sv("text", { x: x(fq.x) - 6, y: y(fq.y) - 9, "text-anchor": "end", class: "dlabel" }, `${fmtPct(fq.y)} in ${fq.x} days`));
    const lq = S.engine[S.engine.length - 1];
    svg.append(sv("text", { x: x(lq.x) + 9, y: y(lq.y) + 4, class: "dlabel" }, "Near-miss engine"));
  }
  if (S.black.length) {
    const lq = S.black[S.black.length - 1];
    const crashes = lq.r.expected_serious_crashes_at_zones;
    svg.append(sv("text", { x: x(lq.x) - 4, y: y(lq.y) - (crashes ? 26 : 12), "text-anchor": "end", class: "dlabel" }, `Blackspot rule: ${fmtPct(lq.y)}`));
    if (crashes) {
      svg.append(sv("text", { x: x(lq.x) - 4, y: y(lq.y) - 12, "text-anchor": "end", class: "dlabel m" }, `after ~${Math.round(crashes)} serious crashes there`));
    }
  }

  // legend (2+ series): line keys
  const rule = ev.blackspot && ev.blackspot.rule;
  put(legend, 
    el("span", { class: "it" }, el("span", { class: "ln", style: "background:var(--c-engine)" }), "Near-miss engine"),
    S.held.length ? el("span", { class: "it" }, el("span", { class: "ln ctx", style: "background:var(--c-engine)" }), `Same engine, ${S.held.length} held-out cities`) : null,
    el("span", { class: "it", title: rule || "" }, el("span", { class: "ln", style: "background:var(--c-blackspot)" }), rule ? `Blackspot rule (${rule.replace(/ on the.*$/, "")})` : "Blackspot rule"),
  );

  // hover layer: crosshair snaps to the nearest checkpoint; one tooltip lists every series
  const xs = [...new Set([...S.engine, ...S.black, ...S.held.flatMap((c) => c.pts)].map((q) => q.x))].sort((a, b) => a - b);
  const xh = sv("line", { y1: CH.t, y2: CH.t + ph, class: "xhair", visibility: "hidden" });
  svg.append(xh);
  const hit = sv("rect", { x: CH.l - 6, y: CH.t - 6, width: pw + 12, height: ph + 12, fill: "transparent", tabindex: 0, "aria-label": "Chart: move to read values; the table view lists them all" });
  svg.append(hit);
  const tip = $("#chart-tip"), wrap = $("#chart-wrap");
  let idx = xs.length - 1;
  const show = (i) => {
    idx = clamp(i, 0, xs.length - 1);
    const d = xs[idx];
    xh.setAttribute("x1", x(d));
    xh.setAttribute("x2", x(d));
    xh.setAttribute("visibility", "visible");
    const at = (pts) => pts.find((q) => q.x === d);
    const e = at(S.engine), b = at(S.black);
    const lastE = S.engine[S.engine.length - 1];
    const rows = [el("div", { class: "t-h", text: fmtWhen(d, true) })];
    const row = (cls, name, val) => el("div", { class: "t-row" }, el("span", {}, el("span", { class: "key", style: `background:var(${cls})` }), name), el("b", { text: val }));
    rows.push(row("--c-engine", "Near-miss engine", e ? `${fmtPct(e.y)}${e.r.found ? ` (${e.r.found.length})` : ""}` : d > lastE.x ? `${fmtPct(lastE.y)} by day ${lastE.x}` : "no check"));
    for (const c of S.held) {
      const q = at(c.pts);
      if (q) rows.push(el("div", { class: "t-row" }, el("span", { text: c.name }), el("b", { text: fmtPct(q.y) })));
    }
    const early = !b && S.black[0] && d < S.black[0].x;
    rows.push(row("--c-blackspot", "Blackspot rule", b ? fmtPct(b.y) : early ? "not yet" : "–"));
    if (early) rows.push(el("div", { class: "t-note", text: "The rule waits for years of serious-crash records." }));
    if (b && b.r.expected_serious_crashes_at_zones) rows.push(el("div", { class: "t-row" }, el("span", { text: "Serious crashes there so far" }), el("b", { text: `~${b.r.expected_serious_crashes_at_zones}` })));
    put(tip, ...rows);
    const m = svg.getScreenCTM(), box = wrap.getBoundingClientRect();
    const pt = new DOMPoint(x(d), CH.t + ph / 3).matrixTransform(m);
    placeTip(tip, wrap, pt.x - box.left, pt.y - box.top);
  };
  const hide = () => { xh.setAttribute("visibility", "hidden"); tip.hidden = true; };
  hit.addEventListener("pointermove", (evt) => {
    const m = svg.getScreenCTM().inverse();
    const p = new DOMPoint(evt.clientX, evt.clientY).matrixTransform(m);
    let bi = 0, bd = Infinity;
    xs.forEach((d, i) => { const dd = Math.abs(x(d) - p.x); if (dd < bd) { bd = dd; bi = i; } });
    show(bi);
  });
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("focus", () => show(idx));
  hit.addEventListener("blur", hide);
  hit.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); show(idx - 1); }
    if (e.key === "ArrowRight") { e.preventDefault(); show(idx + 1); }
  });

  // table view (the accessible twin)
  const det = $("#chart-table");
  const head = ["When", "Near-miss engine", ...S.held.map((c) => c.name), "Blackspot rule"];
  const trs = xs.map((d) => {
    const at = (pts) => { const q = pts.find((p) => p.x === d); return q ? fmtPct(q.y) : "–"; };
    return el("tr", {}, el("td", { text: fmtWhen(d) }), el("td", { class: "num", text: at(S.engine) }),
      ...S.held.map((c) => el("td", { class: "num", text: at(c.pts) })), el("td", { class: "num", text: at(S.black) }));
  });
  const wasOpen = det.open;
  put(det, el("summary", { text: "Table view" }),
    el("table", { class: "data" }, el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { text: h })))), el("tbody", {}, ...trs)),
    el("p", { class: "muted", style: "font-size:12px;margin:6px 0 0", text: "Simulated. The held-out cities were not used to tune the engine." }));
  det.open = wasOpen;
}

// ------------------------------------------------------------------------------------------------
// assumptions, status, exports
// ------------------------------------------------------------------------------------------------
function renderAssumptions() {
  const dl = $("#assumptions");
  const a = (state.ev && state.ev.assumptions) || {};
  const entries = Object.entries(a);
  if (!entries.length) {
    put(dl, el("dt", { text: "Data" }), el("dd", { text: "A synthetic city and simulated fleet telemetry. Not a real place." }));
    return;
  }
  put(dl, ...entries.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: String(v) })]));
  const note = state.city && state.city.note;
  if (note) setText("#map-sub", note.replace(/\.$/, ""));
}

function setConn(kind, text) {
  const c = $("#conn");
  c.className = `conn ${kind}`;
  c.textContent = text;
}
function describeSource() {
  const srv = (state.doc && state.doc.server) || null;
  if (state.source === "server" && srv) {
    const rides = srv.rides_uploaded ? ` · ${srv.rides_uploaded} ride${srv.rides_uploaded === 1 ? "" : "s"} uploaded` : "";
    if (srv.engine === "live") return ["live", `Live engine${rides}`];
    if (srv.engine === "loading") return ["warn", "Engine loading"];
    return ["warn", `Snapshot (engine ${srv.engine})${rides}`];
  }
  return ["", "Snapshot · data/hotspots.json"];
}

function download(name, mime, text) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const stamp = () => new Date().toISOString().slice(0, 10).replace(/-/g, "");
function exportGeoJSON() {
  const d = state.doc;
  const fc = {
    type: "FeatureCollection", simulated: !!d.simulated, generated: d.generated, source: d.source,
    note: "RideSaathi near-miss hotspots. SIMULATED data unless the source says otherwise.",
    features: (d.hotspots || []).map((h) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [h.lon, h.lat] },
      properties: Object.fromEntries(Object.entries({ ...h, simulated: !!d.simulated }).filter(([k]) => k !== "lat" && k !== "lon")),
    })),
  };
  download(`ridesaathi_hotspots${d.simulated ? "_SIMULATED" : ""}_${stamp()}.geojson`, "application/geo+json", JSON.stringify(fc, null, 1));
}
function exportCSV() {
  const d = state.doc;
  const cols = ["id", "lat", "lon", "street", "type", "rate_ratio", "prob_above_2x", "events", "passes", "per_1000_passes", "nudge_kmh", "suggested_fix", "radius_m"];
  const q = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [[...cols, "simulated"].join(",")];
  for (const h of d.hotspots || []) lines.push([...cols.map((c) => q(h[c])), d.simulated ? "true" : "false"].join(","));
  download(`ridesaathi_hotspots${d.simulated ? "_SIMULATED" : ""}_${stamp()}.csv`, "text/csv", lines.join("\n") + "\n");
}

let toastTimer = null;
function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3800);
}

// ------------------------------------------------------------------------------------------------
// render + live updates
// ------------------------------------------------------------------------------------------------
function renderAll(prevDoc = null) {
  const hs = (state.doc && state.doc.hotspots) || [];
  if (!hs.find((h) => h.id === state.selected)) {
    state.selected = hs.length ? hs[0].id : null;
    state.userSelected = false;
  }
  renderKpis(prevDoc);
  renderMap();
  renderTable(prevDoc);
  renderDetail();
  const [kind, text] = describeSource();
  setConn(state.conn === "reconnecting" ? "warn" : kind, state.conn === "reconnecting" ? "Reconnecting…" : text);
  const ok = !!(state.doc && state.doc.hotspots);
  $("#export-geojson").disabled = !ok;
  $("#export-csv").disabled = !ok;
  document.body.dataset.hotspots = String(hs.length);
}

function onDoc(doc) {
  const prev = state.doc;
  state.doc = doc;
  state.source = "server";
  renderAll(prev);
  const a = (prev && prev.server && prev.server.rides_uploaded) || 0, b = (doc.server && doc.server.rides_uploaded) || 0;
  if (prev && b > a) {
    const dB = (doc.summary.hard_brakes || 0) - (prev.summary.hard_brakes || 0);
    const dH = (doc.hotspots || []).length - (prev.hotspots || []).length;
    toast(`Map updated from ${b - a} new ride${b - a === 1 ? "" : "s"}: ${dB} hard brake${dB === 1 ? "" : "s"}` +
      (dH ? `, ${dH > 0 ? "+" : ""}${dH} hotspot${Math.abs(dH) === 1 ? "" : "s"}` : ""));
  }
}

function connectStream() {
  if (!("EventSource" in window)) return;
  const es = new EventSource("api/stream");
  es.addEventListener("open", () => {
    state.conn = "open";
    const [kind, text] = describeSource();
    setConn(kind, text);
  });
  es.addEventListener("hotspots", (e) => {
    try {
      onDoc(JSON.parse(e.data));
    } catch (err) {
      console.error("bad hotspots event", err);
    }
  });
  es.addEventListener("error", () => {
    state.conn = "reconnecting";
    setConn("warn", "Reconnecting…");
  });
}

async function main() {
  initTheme(() => { renderMap(); renderTable(null); renderDetail(); });
  $("#truth-toggle").addEventListener("change", (e) => {
    state.truth = e.target.checked;
    renderMap();
    renderTable(null);
    renderDetail();
  });
  $("#export-geojson").addEventListener("click", exportGeoJSON);
  $("#export-csv").addEventListener("click", exportCSV);
  window.addEventListener("resize", () => { hideTip("#map-tip"); hideTip("#chart-tip"); });

  const health = getJSON("api/health", 1500).then((j) => !!(j && j.ok)).catch(() => false);
  const [server, city, ev] = await Promise.all([
    health, getJSON("data/city.json").catch(() => null), getJSON("data/nearmiss_eval.json").catch(() => null),
  ]);
  state.server = server;
  state.city = city;
  state.ev = ev;
  let doc = null;
  if (server) {
    try {
      doc = await getJSON("api/hotspots", 4000);
      state.source = "server";
    } catch { /* fall back to the bundled file */ }
  }
  if (!doc) {
    doc = await getJSON("data/hotspots.json").catch(() => null);
    state.source = "file";
  }
  state.doc = doc;
  renderAssumptions();
  renderChart();
  renderAll();
  if (!doc) setConn("off", "No hotspot data");
  if (server) connectStream();
  document.body.dataset.ready = "1";
}

main().catch((e) => {
  console.error(e);
  setConn("off", "Error: see console");
});
