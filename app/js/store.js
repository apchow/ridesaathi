// Settings, emergency contacts, near-miss log and the SOS outbox, kept in this
// phone's localStorage. Nothing here leaves the phone unless a setting says so.

const KEYS = {
  settings: "rs.settings",
  contacts: "rs.contacts",
  nearmiss: "rs.nearmiss",
  outbox: "rs.sosOutbox",
  device: "rs.device",
};

export const DEFAULTS = Object.freeze({
  cameraAlerts: true,
  carrySos: true,
  nudges: true,
  shareRides: false,
  voiceLang: "en",
  cancelS: 20,
  theme: "auto",
});

const SAMPLE_CONTACTS = [
  { id: "sample-asha", name: "Asha", relation: "Mother", phone: "", sample: true },
  { id: "sample-rohan", name: "Rohan", relation: "Brother", phone: "", sample: true },
];

function read(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: keep working in memory */
  }
}

const listeners = new Set();
function emit(what, detail) {
  for (const cb of listeners) {
    try { cb(what, detail); } catch (e) { console.error(e); }
  }
}

export const store = {
  settings: { ...DEFAULTS, ...read(KEYS.settings, {}) },
  contacts: read(KEYS.contacts, null) ?? SAMPLE_CONTACTS.map((c) => ({ ...c })),
  nearmiss: read(KEYS.nearmiss, []),
  outbox: read(KEYS.outbox, []),

  on(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },

  set(key, value) {
    if (!(key in DEFAULTS)) throw new Error(`unknown setting ${key}`);
    this.settings[key] = value;
    write(KEYS.settings, this.settings);
    emit("settings", key);
  },

  saveContact(c) {
    const clean = {
      id: c.id || `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: String(c.name || "").trim().slice(0, 40),
      relation: String(c.relation || "").trim().slice(0, 30),
      phone: String(c.phone || "").replace(/[^\d+]/g, "").slice(0, 16),
      sample: false,
    };
    if (!clean.name) return null;
    const i = this.contacts.findIndex((x) => x.id === clean.id);
    if (i >= 0) this.contacts[i] = clean;
    else this.contacts.push(clean);
    write(KEYS.contacts, this.contacts);
    emit("contacts");
    return clean;
  },

  removeContact(id) {
    this.contacts = this.contacts.filter((c) => c.id !== id);
    write(KEYS.contacts, this.contacts);
    emit("contacts");
  },

  logNearMiss(ev) {
    this.nearmiss.push(ev);
    if (this.nearmiss.length > 500) this.nearmiss.splice(0, this.nearmiss.length - 500);
    write(KEYS.nearmiss, this.nearmiss);
    emit("nearmiss");
  },

  clearNearMiss() {
    this.nearmiss = [];
    write(KEYS.nearmiss, this.nearmiss);
    emit("nearmiss");
  },

  // SOS outbox: real store-and-forward on the rider's own phone.
  outboxAdd(item) {
    this.outbox = this.outbox.filter((x) => x.packet_hex !== item.packet_hex);
    this.outbox.push(item);
    write(KEYS.outbox, this.outbox);
    emit("outbox");
  },

  outboxRemove(packetHex) {
    this.outbox = this.outbox.filter((x) => x.packet_hex !== packetHex);
    write(KEYS.outbox, this.outbox);
    emit("outbox");
  },

  deviceId() {
    let d = read(KEYS.device, null);
    if (!d) {
      const b = new Uint8Array(3);
      crypto.getRandomValues(b);
      d = "anon-" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      write(KEYS.device, d);
    }
    return d;
  },
};
