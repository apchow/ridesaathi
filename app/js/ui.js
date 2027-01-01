// Small DOM and formatting helpers.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** Set textContent only when it changes (cheap to call every frame). */
export function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

export function setHidden(el, hidden) {
  if (el && el.hidden !== !!hidden) el.hidden = !!hidden;
}

export function setClass(el, cls) {
  if (el && el.className !== cls) el.className = cls;
}

export function fmtClock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function fmtDist(m) {
  if (m >= 950) return `${Math.max(1, Math.round(m / 1000))} km`;
  return `${Math.max(100, Math.round(m / 100) * 100)} m`;
}

export function fmtRatio(r) {
  return r >= 3 ? `${Math.round(r)}x` : `${r.toFixed(1)}x`;
}

export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = Math.PI / 180;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const afterPaint = () =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

let toastTimer = null;
const toastQueue = [];
/** A short message above the tab bar. Messages queue; each shows ~3.5 s. */
export function toast(title, body = "", ms = 3500) {
  toastQueue.push({ title, body, ms });
  if (!toastTimer) nextToast();
}
function nextToast() {
  const el = document.getElementById("toast");
  const item = toastQueue.shift();
  if (!el) return;
  if (!item) {
    el.hidden = true;
    toastTimer = null;
    return;
  }
  el.innerHTML = item.body ? `<b>${esc(item.title)}</b>${esc(item.body)}` : esc(item.title);
  el.hidden = false;
  el.style.animation = "none";
  void el.offsetWidth;
  el.style.animation = "";
  toastTimer = setTimeout(nextToast, item.ms);
}

export function clearToasts() {
  toastQueue.length = 0;
  clearTimeout(toastTimer);
  toastTimer = null;
  const el = document.getElementById("toast");
  if (el) el.hidden = true;
}
