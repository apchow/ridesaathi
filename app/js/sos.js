// Build and deliver the SOS: the 32-byte packet (engine/packet.js, byte-identical
// to ridesaathi/relay/packet.py), the bundle (location, time, severity, suggested
// hospital, contacts, clip note) and real store-and-forward on this phone:
// if there is no signal or no server answer, the SOS waits in localStorage and is
// retried when the browser comes back online and every time the app starts.
//
// A browser cannot send an SMS or place a call by itself, so the dispatch screen
// offers one-tap Call 108 and a prefilled SMS to the contacts.

import { store } from "./store.js";
import { detectServer, postSos } from "./api.js";

/**
 * @param {object} eng   engine adapter (engines.js)
 * @returns {{id, packetHex, smsText, bundle, hospital, mapsUrl}}
 */
export function buildSos(eng, { tUnix, lat, lon, severity, probability, unanswered, hospitals, contacts, batteryPct, demo }) {
  const sev = ["low", "moderate", "high"].includes(severity) ? severity : "high";
  const locKnown = Number.isFinite(lat) && Number.isFinite(lon);
  const la = locKnown ? lat : 0, lo = locKnown ? lon : 0;
  let hospital = null, hospitalIndex = null;
  if (hospitals && hospitals.length && locKnown) {
    try {
      hospital = eng.chooseHospital(la, lo, sev, hospitals);
      const i = hospitals.findIndex((h) => h.id === hospital.hospital_id);
      hospitalIndex = i >= 0 ? i : null;
    } catch (e) {
      console.warn("hospital choice failed", e);
    }
  }
  const pkt = eng.createPacket({
    tUnix: Math.floor(tUnix), lat: la, lon: lo, severity: sev,
    clipOnPhone: true, unanswered: !!unanswered, hospitalIndex, hops: 0, batteryPct,
  });
  const packetHex = eng.packetHex(pkt);
  const smsText = eng.smsText(pkt, hospital ? hospital.name : null);
  const bundle = {
    lat: la, lon: lo, location_known: locKnown, t: Math.floor(tUnix), severity: sev,
    probability: Math.round((probability ?? 1) * 1000) / 1000,
    unanswered: !!unanswered,
    hospital,
    contacts: (contacts || []).map((c) => ({ name: c.name, relation: c.relation, sample: !!c.sample })),
    clip: "last 10 s kept on this phone",
    battery_pct: batteryPct,
    app: "rider-web",
    demo: !!demo,
  };
  return {
    id: packetHex.slice(4, 20),
    packetHex,
    smsText,
    bundle,
    hospital,
    mapsUrl: `https://maps.google.com/?q=${la.toFixed(5)},${lo.toFixed(5)}`,
  };
}

/** POST to the server's test inbox. Resolves {ok, msg_id, duplicate} or {ok:false, reason}. */
export async function deliver(sos, via) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, reason: "offline" };
  if (!(await detectServer({ refresh: true }))) return { ok: false, reason: "no-server" };
  try {
    const r = await postSos({ packet_hex: sos.packetHex, bundle: sos.bundle, via });
    return { ok: !!(r && r.ok), msg_id: r && r.msg_id, duplicate: !!(r && r.duplicate) };
  } catch (e) {
    return { ok: false, reason: e.status === 400 ? "rejected" : "network" };
  }
}

export function queue(sos, via = "direct") {
  store.outboxAdd({ packet_hex: sos.packetHex, bundle: sos.bundle, via, queued_at: Date.now() / 1000, sms: sos.smsText });
}

/**
 * Try to send everything waiting in the outbox. onDelivered(item, result) for each.
 * Returns {sent, left, server}.
 */
let flushing = null;
export function flushOutbox(onDelivered) {
  if (flushing) return flushing;
  flushing = (async () => {
    const items = [...store.outbox];
    if (!items.length) return { sent: 0, left: 0, server: null };
    if (navigator.onLine === false) return { sent: 0, left: items.length, server: null };
    const server = await detectServer({ refresh: true });
    if (!server) return { sent: 0, left: items.length, server: false };
    let sent = 0;
    for (const it of items) {
      try {
        const r = await postSos({ packet_hex: it.packet_hex, bundle: it.bundle, via: it.via || "direct" });
        if (r && r.ok) {
          store.outboxRemove(it.packet_hex);
          sent++;
          onDelivered && onDelivered(it, r);
        }
      } catch (e) {
        if (e.status === 400) store.outboxRemove(it.packet_hex); // corrupt: never deliverable
      }
    }
    return { sent, left: store.outbox.length, server: true };
  })().finally(() => { flushing = null; });
  return flushing;
}

/** sms: link with the contacts' numbers (sample contacts have none) and the packet's SMS text. */
export function smsHref(contacts, text) {
  const nums = (contacts || []).map((c) => c.phone).filter(Boolean);
  return `sms:${nums.join(",")}?&body=${encodeURIComponent(text)}`;
}
