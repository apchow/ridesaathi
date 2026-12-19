// The SOS bundle on the wire, byte for byte the same as ridesaathi/relay/packet.py.
//
// Layout (big-endian, 32 bytes): 0 magic 0x52 'R' | 1 version 1 | 2-9 message id (random; relayers
// de-duplicate on it) | 10-13 crash time, unix s (uint32) | 14-17 latitude x 1e6 (int32) |
// 18-21 longitude x 1e6 (int32) | 22 severity (0 low, 1 moderate, 2 high) | 23 flags (bit0 clip on
// phone, bit1 rider did not answer) | 24-25 suggested hospital index (uint16, 0xFFFF none) |
// 26 hop count | 27 battery % | 28-31 CRC32 of bytes 0-27 (zlib.crc32).
// The CRC catches corrupted reads; it is not a security feature (anyone can forge a packet).

import { pyFixed, pyRoundInt } from "./pyfmt.js";

export const MAGIC = 0x52;
export const VERSION = 1;
export const MAX_HOPS = 4;
export const NO_HOSPITAL = 0xffff;
export const SIZE = 32;
export const SEVERITIES = Object.freeze(["low", "moderate", "high"]);
export const BLE_EXTENDED_ADV_MAX = 255;
export const SMS_MAX = 160;

export class PacketError extends Error {
  constructor(message) {
    super(message);
    this.name = "PacketError";
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE, as zlib.crc32) of bytes[start, end). */
export function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function toHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

export function fromHex(hex) {
  const h = String(hex).trim();
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new PacketError("not a hex string");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function asBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return Uint8Array.from(data);
  if (typeof data === "string") return fromHex(data);
  throw new PacketError("expected bytes");
}

function randomId() {
  const id = new Uint8Array(8);
  globalThis.crypto.getRandomValues(id);
  return id;
}

export class SosPacket {
  constructor({ msgId, tUnix, lat, lon, severity, clipOnPhone = true, unanswered = true,
    hospitalIndex = null, hops = 0, batteryPct = 100 }) {
    this.msgId = asBytes(msgId).slice();
    this.tUnix = tUnix;
    this.lat = lat;
    this.lon = lon;
    this.severity = severity;
    this.clipOnPhone = !!clipOnPhone;
    this.unanswered = !!unanswered;
    this.hospitalIndex = hospitalIndex === undefined ? null : hospitalIndex;
    this.hops = hops;
    this.batteryPct = batteryPct;
    Object.freeze(this);
  }

  /** New SOS (as SosPacket.new in Python): random 8-byte id unless msgId is given. */
  static create({ tUnix, lat, lon, severity, msgId, ...rest }) {
    return new SosPacket({ msgId: msgId ?? randomId(), tUnix: Math.trunc(tUnix), lat, lon, severity, ...rest });
  }

  get msgIdHex() {
    return toHex(this.msgId);
  }

  encode() {
    const sev = SEVERITIES.indexOf(this.severity);
    if (sev < 0) throw new PacketError(`unknown severity ${JSON.stringify(this.severity)}`);
    if (!(this.lat >= -90 && this.lat <= 90 && this.lon >= -180 && this.lon <= 180)) {
      throw new PacketError("location out of range");
    }
    if (this.msgId.length !== 8) throw new PacketError("msg_id must be 8 bytes");
    const hosp = this.hospitalIndex === null ? NO_HOSPITAL : this.hospitalIndex;
    if (!Number.isInteger(hosp) || hosp < 0 || hosp > 0xffff) throw new PacketError("hospital index out of range");
    if (!Number.isInteger(this.hops) || this.hops < 0) throw new PacketError("bad hop count");
    if (!Number.isFinite(this.tUnix)) throw new PacketError("bad time");
    const buf = new Uint8Array(SIZE);
    const dv = new DataView(buf.buffer);
    buf[0] = MAGIC;
    buf[1] = VERSION;
    buf.set(this.msgId, 2);
    dv.setUint32(10, this.tUnix >>> 0);
    dv.setInt32(14, pyRoundInt(this.lat * 1e6));
    dv.setInt32(18, pyRoundInt(this.lon * 1e6));
    buf[22] = sev;
    buf[23] = (this.clipOnPhone ? 1 : 0) | ((this.unanswered ? 1 : 0) << 1);
    dv.setUint16(24, hosp);
    buf[26] = Math.min(this.hops, 255);
    buf[27] = Math.max(0, Math.min(Math.trunc(this.batteryPct), 100));
    dv.setUint32(28, crc32(buf, 0, 28));
    return buf;
  }

  /** Parse 32 bytes (Uint8Array, ArrayBuffer, number array or hex string); throws PacketError. */
  static decode(data) {
    const b = asBytes(data);
    if (b.length !== SIZE) throw new PacketError(`expected ${SIZE} bytes, got ${b.length}`);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (crc32(b, 0, 28) !== dv.getUint32(28)) throw new PacketError("CRC mismatch");
    if (b[0] !== MAGIC || b[1] !== VERSION) throw new PacketError("not a RideSaathi v1 packet");
    if (b[22] >= SEVERITIES.length) throw new PacketError("bad severity");
    const hosp = dv.getUint16(24);
    return new SosPacket({
      msgId: b.slice(2, 10),
      tUnix: dv.getUint32(10),
      lat: dv.getInt32(14) / 1e6,
      lon: dv.getInt32(18) / 1e6,
      severity: SEVERITIES[b[22]],
      clipOnPhone: !!(b[23] & 1),
      unanswered: !!(b[23] & 2),
      hospitalIndex: hosp === NO_HOSPITAL ? null : hosp,
      hops: b[26],
      batteryPct: b[27],
    });
  }

  static fromHex(hex) {
    return SosPacket.decode(fromHex(hex));
  }

  hex() {
    return toHex(this.encode());
  }

  /** The same packet one hop further along. */
  relayed() {
    return new SosPacket({ ...this.fields(), hops: this.hops + 1 });
  }

  fields() {
    return {
      msgId: this.msgId, tUnix: this.tUnix, lat: this.lat, lon: this.lon, severity: this.severity,
      clipOnPhone: this.clipOnPhone, unanswered: this.unanswered, hospitalIndex: this.hospitalIndex,
      hops: this.hops, batteryPct: this.batteryPct,
    };
  }

  /** Field names as in Python (for the server / inbox JSON). */
  toJSON() {
    return {
      msg_id: this.msgIdHex, t_unix: this.tUnix, lat: this.lat, lon: this.lon, severity: this.severity,
      clip_on_phone: this.clipOnPhone, unanswered: this.unanswered, hospital_index: this.hospitalIndex,
      hops: this.hops, battery_pct: this.batteryPct,
    };
  }

  /** Plain text for an SMS to emergency contacts (fits one 160-character SMS). */
  smsText(hospitalName = null) {
    const parts = [
      `RideSaathi SOS: ${this.severity} crash, rider`,
      this.unanswered ? "did not answer" : "answered",
      `https://maps.google.com/?q=${pyFixed(this.lat, 5)},${pyFixed(this.lon, 5)}`,
      `id ${this.msgIdHex.slice(0, 8)}`,
    ];
    if (hospitalName) parts.push(`Suggest: ${hospitalName}`);
    const text = `${parts.slice(0, 2).join(" ")}. ${parts.slice(2).join(" ")}`;
    if (text.length <= SMS_MAX) return text;
    return Array.from(text).slice(0, SMS_MAX).join(""); // Python slices by code point
  }
}

/**
 * What a passing phone keeps: each SOS once, until it reaches signal. De-duplicates on message id,
 * drops packets that have already made MAX_HOPS hops, drops the oldest crash when full.
 */
export class RelayInbox {
  constructor(capacity = 64) {
    this.capacity = capacity;
    this._held = new Map();
    this._seen = new Set();
  }

  /** True if this is a new SOS the phone will now carry. */
  receive(data) {
    let pkt;
    try {
      pkt = SosPacket.decode(data);
    } catch (e) {
      if (e instanceof PacketError) return false;
      throw e;
    }
    const id = pkt.msgIdHex;
    if (this._seen.has(id) || pkt.hops >= MAX_HOPS) return false;
    this._seen.add(id);
    if (this._held.size >= this.capacity) {
      let oldest = null;
      for (const p of this._held.values()) if (oldest === null || p.tUnix < oldest.tUnix) oldest = p;
      this._held.delete(oldest.msgIdHex);
    }
    this._held.set(id, pkt.relayed());
    return true;
  }

  /** Everything held, oldest crash first; the inbox is emptied (the phone got signal). */
  flush() {
    const out = [...this._held.values()].sort((a, b) => a.tUnix - b.tUnix);
    this._held.clear();
    return out;
  }

  get size() {
    return this._held.size;
  }
}
