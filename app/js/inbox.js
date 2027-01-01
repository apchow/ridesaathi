// SOS TEST inbox: what a 108 dispatcher's screen would show during the pilot. Nothing here reaches
// 108 or 112. Live over server-sent events (api/stream), with polling of api/sos every 2 s as a
// fallback. Needs the pilot server: python -m ridesaathi.server

const THEME_KEY = "rs.dashTheme";
const SOUND_KEY = "rs.inboxSound";
const POLL_MS = 2000;
const NEW_TAG_MS = 60_000;

const $ = (sel, root = document) => root.querySelector(sel);

const state = {
  items: new Map(), // msg_id -> item
  order: [], // msg_ids, newest first
  fresh: new Map(), // msg_id -> time it arrived live (for the NEW tag)
  loaded: false,
  online: null,
  es: null,
  pollTimer: null,
  healthTimer: null,
  unseen: 0,
  sound: false,
  audio: null,
};

// ------------------------------------------------------------------------------------------------
// helpers (all text goes through textContent)
// ------------------------------------------------------------------------------------------------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
function put(node, ...kids) {
  node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
}
async function getJSON(url, timeoutMs = 4000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { cache: "no-store", signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

const tFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const dFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
function fmtClock(unix) {
  if (!Number.isFinite(unix)) return "–";
  const d = new Date(unix * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today ? tFmt.format(d) : `${dFmt.format(d)}, ${tFmt.format(d)}`;
}
function fmtDelay(s) {
  if (!Number.isFinite(s)) return "–";
  if (s < -5) return "clock skew";
  s = Math.max(0, s);
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60), r = Math.round(s % 60);
    return r ? `${m} min ${r} s` : `${m} min`;
  }
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return `${h} h ${String(m).padStart(2, "0")} min`;
}
const TRAUMA = { level1: "Level 1", level2: "Level 2", none: "None" };

// ------------------------------------------------------------------------------------------------
// theme + sound
// ------------------------------------------------------------------------------------------------
function applyTheme(choice) {
  const root = document.documentElement;
  if (choice === "light" || choice === "dark") root.setAttribute("data-theme", choice);
  else root.removeAttribute("data-theme");
  for (const b of document.querySelectorAll("[data-theme-choice]")) b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice));
}
function initTheme() {
  let c = "auto";
  try { c = localStorage.getItem(THEME_KEY) || "auto"; } catch { /* private mode */ }
  applyTheme(c);
  for (const b of document.querySelectorAll("[data-theme-choice]")) {
    b.addEventListener("click", () => {
      try { localStorage.setItem(THEME_KEY, b.dataset.themeChoice); } catch { /* private mode */ }
      applyTheme(b.dataset.themeChoice);
    });
  }
}
function setSound(on) {
  state.sound = on;
  const b = $("#sound");
  b.setAttribute("aria-pressed", String(on));
  b.querySelector("span").textContent = on ? "Sound on" : "Sound off";
  b.querySelector(".waves").style.opacity = on ? "1" : "0.25";
  try { localStorage.setItem(SOUND_KEY, on ? "1" : "0"); } catch { /* private mode */ }
}
function initSound() {
  let on = false;
  try { on = localStorage.getItem(SOUND_KEY) === "1"; } catch { /* private mode */ }
  setSound(on);
  $("#sound").addEventListener("click", () => {
    setSound(!state.sound);
    if (state.sound) beep(); // the click also unlocks audio in the browser
  });
}
function beep() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    state.audio = state.audio || new AC();
    const ac = state.audio;
    if (ac.state === "suspended") ac.resume();
    const t0 = ac.currentTime + 0.01;
    [[880, 0, 0.13], [660, 0.17, 0.2]].forEach(([f, dt, len]) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + len);
      o.connect(g).connect(ac.destination);
      o.start(t0 + dt);
      o.stop(t0 + dt + len + 0.02);
    });
  } catch { /* audio is a nice-to-have */ }
}

// ------------------------------------------------------------------------------------------------
// cards
// ------------------------------------------------------------------------------------------------
const FIELDS = [ // [first byte, last byte, label, class for the hex colouring]
  [0, 1, "magic, version", "f0"], [2, 9, "message id", "f1"], [10, 13, "crash time (unix s)", "f2"],
  [14, 17, "latitude × 10⁶", "f2"], [18, 21, "longitude × 10⁶", "f2"], [22, 22, "severity", "f3"],
  [23, 23, "flags", "f3"], [24, 25, "hospital index", "f3"], [26, 26, "relay hops", "f3"],
  [27, 27, "battery %", "f3"], [28, 31, "CRC32 of bytes 0-27", "f4"],
];

function fieldValue(i, p, item) {
  switch (i) {
    case 0: return "0x52 'R', version 1";
    case 1: return p.msg_id;
    case 2: return `${p.t_unix} (${fmtClock(p.t_unix)})`;
    case 3: return p.lat.toFixed(6);
    case 4: return p.lon.toFixed(6);
    case 5: return p.severity;
    case 6: return `${p.flags}: ${[p.clip_on_phone ? "clip on phone" : "no clip", p.unanswered ? "rider did not answer" : "rider answered"].join(", ")}`;
    case 7: return p.hospital_index == null ? "none" : `${p.hospital_index}${item.hospital && item.hospital.name ? ` (${item.hospital.name})` : ""}`;
    case 8: return String(p.hops);
    case 9: return `${p.battery_pct}%`;
    case 10: return "checked by the server";
    default: return "";
  }
}

function hospitalBlock(item) {
  const h = item.hospital;
  if (!h || !h.name) {
    return el("div", { class: "hosp none" }, el("div", { class: "label", text: "Suggested hospital" }),
      el("div", { text: "None in the packet. The dispatcher decides." }));
  }
  const facts = [];
  if (Number.isFinite(h.eta_min)) facts.push([`${Math.round(h.eta_min)} min`, "drive (estimate)"]);
  if (h.trauma_level) facts.push([TRAUMA[h.trauma_level] || h.trauma_level, "trauma care"]);
  if (h.ct_24x7 != null) facts.push([h.ct_24x7 ? "24x7" : "No", "CT scan"]);
  if (h.neurosurgery != null) facts.push([h.neurosurgery ? "Yes" : "No", "neurosurgery"]);
  const why = [];
  if (h.why) why.push(h.why.charAt(0).toUpperCase() + h.why.slice(1) + ".");
  if (h.nearest_name && h.nearest_name !== h.name && Number.isFinite(h.extra_min_vs_nearest)) {
    why.push(`${Math.round(h.extra_min_vs_nearest)} min longer than the nearest, ${h.nearest_name}${Number.isFinite(h.nearest_eta_min) ? ` (${Math.round(h.nearest_eta_min)} min)` : ""}.`);
  }
  if (h.transfer_needed) why.push("Transfer to a trauma centre likely needed.");
  if (h.source && h.source !== "bundle") why.push("Named from the hospital index in the packet: a Bluetooth relay carries no bundle.");
  why.push("A suggestion; the dispatcher decides.");
  return el("div", { class: "hosp" },
    el("div", { class: "label", text: "Suggested hospital" }),
    el("div", { class: "hn", text: h.name }),
    facts.length ? el("div", { class: "hf" }, facts.map(([v, l]) => el("div", {}, el("div", { class: "fv", text: v }), el("div", { class: "fl", text: l })))) : null,
    why.length ? el("div", { class: "why", text: why.join(" ") }) : null);
}

function card(item, isNew) {
  const p = item.packet;
  const b = item.bundle || {};
  const sev = ["high", "moderate", "low"].includes(p.severity) ? p.severity : "high";
  const delay = item.received_at - p.t_unix;
  const osm = `https://www.openstreetmap.org/?mlat=${p.lat.toFixed(5)}&mlon=${p.lon.toFixed(5)}#map=16/${p.lat.toFixed(5)}/${p.lon.toFixed(5)}`;
  const relay = item.via === "relay";
  const fresh = state.fresh.get(p.msg_id);
  const showNew = fresh && Date.now() - fresh < NEW_TAG_MS;
  const meta = [el("span", {}, "Battery ", el("b", { text: `${p.battery_pct}%` }))];
  meta.push(el("span", {}, "Dashcam clip ", el("b", { text: p.clip_on_phone ? "on the rider's phone" : "none" })));
  if (Number.isFinite(b.probability)) {
    const pr = Math.round(b.probability * 1000) / 10;
    meta.push(el("span", {}, "Crash model ", el("b", { text: `${Number.isInteger(pr) ? pr.toFixed(0) : pr.toFixed(1)}%` })));
  }
  if (Array.isArray(b.contacts) && b.contacts.length) {
    meta.push(el("span", {}, "SMS to ", el("b", { text: `${b.contacts.length} contact${b.contacts.length === 1 ? "" : "s"}` }), b.contacts.every((c) => c.sample) ? " (sample)" : ""));
  }
  if (item.copies > 1) {
    const v = item.copy_vias || {};
    const parts = Object.entries(v).map(([k, n]) => `${n} ${k}`);
    meta.push(el("span", {}, "Copies ", el("b", { text: String(item.copies) }), parts.length ? ` (first + ${parts.join(", ")})` : ""));
  }
  const hex = item.packet_hex || "";
  const hexEl = el("div", { class: "hex", "aria-label": "packet bytes in hex" },
    FIELDS.map(([a, z, label, cls]) => el("span", { class: cls, title: `bytes ${a}-${z}: ${label}`, text: hex.slice(a * 2, (z + 1) * 2) })).flatMap((s) => [s, " "]));
  const rows = FIELDS.map(([a, z, label], i) => el("tr", {},
    el("td", { class: "b", text: a === z ? `${a}` : `${a}-${z}` }), el("td", { text: label }), el("td", { class: "mono", text: fieldValue(i, p, item) })));

  return el("article", {
    class: `card sos sev-${sev}${isNew ? " is-new" : ""}`, "data-id": p.msg_id,
    "aria-label": `${sev} severity SOS received ${fmtClock(item.received_at)}`,
  },
    el("div", { class: "row1" },
      el("span", { class: `sev ${sev}`, text: sev }),
      p.unanswered ? el("span", { class: "flag", text: "Rider did not answer" }) : el("span", { class: "flag ok", text: "Rider answered the check" }),
      el("span", { class: "right" },
        showNew ? el("span", { class: "newtag", text: "NEW" }) : null,
        b.demo ? el("span", { class: "demotag", text: "Demo ride" }) : null,
        el("span", { class: `via${relay ? " relay" : ""}`, text: relay ? `Relay · ${p.hops} hop${p.hops === 1 ? "" : "s"}` : "Direct" }))),
    el("div", { class: "body" },
      el("div", {},
        el("div", { class: "times" },
          el("div", {}, el("div", { class: "tl", text: "Crash" }), el("div", { class: "tv", text: fmtClock(p.t_unix) })),
          el("div", {}, el("div", { class: "tl", text: "Received" }), el("div", { class: "tv", text: fmtClock(item.received_at) })),
          el("div", {}, el("div", { class: "tl", text: "Delay" }), el("div", { class: "tv", text: fmtDelay(delay) }))),
        el("div", { class: "loc" },
          el("span", { class: "mono", text: `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}` }),
          el("a", { href: osm, target: "_blank", rel: "noopener noreferrer", text: "Open map ↗" })),
        el("div", { class: "meta" }, meta)),
      hospitalBlock(item)),
    el("div", { class: "sms" }, el("b", { text: "SMS" }), item.sms_text || ""),
    el("details", {},
      el("summary", { text: `Packet · 32 bytes · id ${p.msg_id.slice(0, 8)}` }),
      hexEl,
      el("div", { class: "fields" }, el("table", { class: "data" },
        el("thead", {}, el("tr", {}, el("th", { text: "Bytes" }), el("th", { text: "Field" }), el("th", { text: "Decoded" }))),
        el("tbody", {}, rows)))),
  );
}

// ------------------------------------------------------------------------------------------------
// list state
// ------------------------------------------------------------------------------------------------
function upsert(item, live) {
  const id = item && item.packet && item.packet.msg_id;
  if (!id) return false;
  const isNew = !state.items.has(id);
  state.items.set(id, item);
  if (isNew) {
    state.order.push(id);
    if (live && state.loaded) {
      state.fresh.set(id, Date.now());
      if (document.hidden) state.unseen += 1;
      if (state.sound) beep();
    }
  }
  state.order.sort((a, b) => (state.items.get(b).received_at || 0) - (state.items.get(a).received_at || 0));
  return isNew;
}

function render(newIds = new Set()) {
  const list = $("#list");
  if (state.online === false && !state.items.size) {
    put(list, el("div", { class: "card empty offline" },
      el("div", { class: "big" }, "Start the server: ", el("code", { text: "python -m ridesaathi.server" })),
      el("p", { text: "This inbox needs the pilot server, which receives SOS messages and pushes them here live. Run the command in the project folder; this page reconnects by itself." })));
  } else if (!state.items.size) {
    put(list, el("div", { class: "card empty" },
      el("div", { class: "big", text: "No SOS yet" }),
      el("p", {}, "Run the demo ride in the ", el("a", { href: "index.html", text: "rider app" }),
        ". It ends in a simulated fall; when nobody answers the 20-second check, the SOS appears here in under a second."),
      el("p", {}, "Or from a terminal: ", el("code", { text: "python -m ridesaathi.server --send-test-sos" }))));
  } else {
    // keep open <details> and avoid re-creating untouched cards
    const existing = new Map([...list.querySelectorAll("article.sos")].map((a) => [a.dataset.id, a]));
    const nodes = state.order.map((id) => {
      const old = existing.get(id);
      const it = state.items.get(id);
      const sig = `${it.copies}|${state.fresh.has(id) && Date.now() - state.fresh.get(id) < NEW_TAG_MS}`;
      if (old && old.dataset.sig === sig && !newIds.has(id)) return old;
      const n = card(it, newIds.has(id));
      n.dataset.sig = sig;
      if (old && old.querySelector("details[open]")) n.querySelector("details").open = true;
      return n;
    });
    put(list, nodes);
  }
  renderStats();
}

function renderStats() {
  const items = [...state.items.values()];
  const unans = items.filter((i) => i.packet.unanswered).length;
  const relay = items.filter((i) => i.via === "relay").length;
  const delays = items.map((i) => i.received_at - i.packet.t_unix).filter(Number.isFinite).sort((a, b) => a - b);
  const med = delays.length ? delays[Math.floor((delays.length - 1) / 2)] : null;
  $("#s-total").textContent = String(items.length);
  $("#s-unans").textContent = String(unans);
  $("#s-relay").textContent = String(relay);
  $("#s-delay").textContent = med == null ? "–" : fmtDelay(med);
  $("#count").textContent = items.length ? `${items.length} message${items.length === 1 ? "" : "s"}, newest first` : "";
  document.title = `${state.unseen ? `(${state.unseen}) ` : ""}SOS test inbox · RideSaathi pilot`;
}

function setConn(kind, text) {
  const c = $("#conn");
  c.className = `conn ${kind}`;
  c.textContent = text;
}

// ------------------------------------------------------------------------------------------------
// transport: server-sent events, polling as the fallback, health checks while offline
// ------------------------------------------------------------------------------------------------
async function resync(live) {
  const j = await getJSON("api/sos?limit=200");
  const added = new Set();
  for (const it of j.items || []) if (upsert(it, live)) added.add(it.packet.msg_id);
  state.online = true;
  render(live && state.loaded ? added : new Set());
  state.loaded = true;
  return added;
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(async () => {
    try {
      await resync(true);
      if (!state.es || state.es.readyState !== 1) setConn("warn", "Polling every 2 s");
    } catch {
      state.online = false;
      setConn("off", "Server not running");
      render();
    }
  }, POLL_MS);
}
function stopPolling() {
  clearInterval(state.pollTimer);
  state.pollTimer = null;
}

function startStream() {
  if (!("EventSource" in window)) {
    startPolling();
    return;
  }
  const es = (state.es = new EventSource("api/stream"));
  es.addEventListener("open", () => {
    stopPolling();
    setConn("live", "Live");
    resync(true).catch(() => {});
  });
  es.addEventListener("sos", (e) => {
    try {
      const it = JSON.parse(e.data);
      if (upsert(it, true)) render(new Set([it.packet.msg_id]));
      else render();
    } catch (err) {
      console.error("bad sos event", err);
    }
  });
  es.addEventListener("sos_copy", (e) => {
    try {
      upsert(JSON.parse(e.data), true);
      render();
    } catch (err) {
      console.error("bad sos_copy event", err);
    }
  });
  es.addEventListener("error", () => {
    setConn("warn", "Reconnecting…");
    startPolling(); // EventSource retries by itself; poll meanwhile so nothing waits
  });
}

async function connect() {
  try {
    const h = await getJSON("api/health", 2000);
    if (!h || !h.ok) throw new Error("not ok");
  } catch {
    state.online = false;
    setConn("off", "Server not running");
    render();
    clearTimeout(state.healthTimer);
    state.healthTimer = setTimeout(connect, 3000);
    return;
  }
  state.online = true;
  try {
    await resync(false);
  } catch { /* the stream's open handler retries */ }
  setConn("warn", "Connecting…");
  startStream();
}

function main() {
  initTheme();
  initSound();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      state.unseen = 0;
      renderStats();
    }
  });
  setInterval(() => { // drop NEW tags after a minute
    const now = Date.now();
    let changed = false;
    for (const [id, t] of state.fresh) if (now - t >= NEW_TAG_MS) { state.fresh.delete(id); changed = true; }
    if (changed) render();
  }, 5000);
  render();
  connect();
}

main();
