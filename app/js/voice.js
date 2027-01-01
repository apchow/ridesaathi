// Helmet voice: spoken prompts (English or Hindi) through the phone's speech
// synthesis, "I am okay" / "मैं ठीक हूँ" through speech recognition, and the
// headset's play/pause button through the Media Session API. Every part is
// optional: if the browser lacks it, the screen buttons still work.

const NUM_EN = { 10: "ten", 20: "twenty", 30: "thirty" };
const NUM_HI = { 10: "दस", 20: "बीस", 30: "तीस" };

// English texts and the Hindi check / SOS / vehicle prompts are from ridesaathi/voice/prompts.py.
const PROMPTS = {
  check: {
    en: (v) => `Are you okay? Say I am okay, or press the helmet button, within ${NUM_EN[v.s] || v.s} seconds.`,
    hi: (v) => `क्या आप ठीक हैं? ${NUM_HI[v.s] || v.s} सेकंड में बोलिए मैं ठीक हूँ, या हेलमेट का बटन दबाइए।`,
  },
  sos_sent: {
    en: () => "No response. Sending your location to your emergency contacts and the nearest trauma centre.",
    hi: () => "कोई जवाब नहीं मिला। आपकी लोकेशन आपातकालीन संपर्कों और नज़दीकी ट्रॉमा सेंटर को भेजी जा रही है।",
  },
  cancelled: { en: () => "Okay. Alert cancelled. Ride safe.", hi: () => "ठीक है। अलर्ट रद्द। सुरक्षित चलिए।" },
  vehicle_ahead: { en: () => "Vehicle closing ahead.", hi: () => "आगे गाड़ी पास आ रही है।" },
  camera_paused: { en: () => "Camera alerts paused. Low visibility.", hi: () => "कैमरा अलर्ट रुके हैं। साफ़ नहीं दिख रहा।" },
  nudge: {
    en: (v) => `Slow to ${v.kmh}. Crossing ahead.`,
    hi: (v) => `रफ़्तार ${v.kmh} कीजिए। आगे लोग सड़क पार करते हैं।`,
  },
  delivered: { en: () => "Your S O S has been delivered.", hi: () => "आपका एसओएस पहुँच गया है।" },
  signal_back: { en: () => "Signal is back. Call one zero eight now.", hi: () => "सिग्नल आ गया है। अभी एक सौ आठ पर कॉल कीजिए।" },
  ride_start: { en: () => "Ride started. Crash detection is on.", hi: () => "सवारी शुरू। क्रैश जाँच चालू है।" },
};

const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
let voices = [];
function loadVoices() {
  try { voices = synth ? synth.getVoices() : []; } catch { voices = []; }
}
if (synth) {
  loadVoices();
  try { synth.addEventListener("voiceschanged", loadVoices); } catch { /* old Safari */ }
}

function findVoice(lang) {
  const want = lang === "hi" ? ["hi-in", "hi"] : ["en-in", "en-gb", "en-us", "en"];
  for (const w of want) {
    const v = voices.find((x) => (x.lang || "").replace("_", "-").toLowerCase().startsWith(w));
    if (v) return v;
  }
  return null;
}

/** What the status list shows for "Helmet voice". */
export function voiceStatus(lang) {
  if (!synth) return { ok: false, text: "No speech on this phone" };
  if (lang === "hi") {
    if (findVoice("hi")) return { ok: true, text: "Hindi · ready" };
    return { ok: true, warn: true, text: voices.length ? "No Hindi voice · English" : "Hindi · ready" };
  }
  return { ok: true, text: "English · ready" };
}

export const spoken = []; // what was said, for tests and the timeline

/**
 * Speak a prompt. Falls back to English if the phone has no Hindi voice.
 * Resolves when speech ends (or at once if speech is unavailable).
 */
export function speak(key, { lang = "en", vars = {}, interrupt = true } = {}) {
  const p = PROMPTS[key];
  if (!p) return Promise.resolve(false);
  let useLang = lang === "hi" ? "hi" : "en";
  if (useLang === "hi" && voices.length && !findVoice("hi")) useLang = "en";
  const text = p[useLang](vars);
  spoken.push({ key, lang: useLang, text, at: Date.now() });
  if (!synth) return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    try {
      const u = new SpeechSynthesisUtterance(text);
      const v = findVoice(useLang);
      if (v) u.voice = v;
      u.lang = v ? v.lang : useLang === "hi" ? "hi-IN" : "en-IN";
      u.rate = 1;
      u.onend = () => finish(true);
      u.onerror = () => finish(false);
      if (interrupt) synth.cancel();
      synth.speak(u);
      // Some engines never fire onend (or have no voices at all): do not wait forever.
      setTimeout(() => finish(false), 1500 + text.length * 90);
    } catch {
      finish(false);
    }
  });
}

export function stopSpeaking() {
  try { synth && synth.cancel(); } catch { /* ignore */ }
}

const OKAY_RE = /\bi\s*(?:am|'m|m)\s+(?:ok|okay|o\.k\.?|fine|alright|all right)\b|मैं\s*ठीक|ठीक\s*हूँ|ठीक\s*हूं|\bmain\s+th?ee?k\b|\bmai\s+th?i?k\b/i;
export function isOkayPhrase(text) {
  return OKAY_RE.test(String(text || ""));
}

/**
 * Listen for "I am okay" / "मैं ठीक हूँ" until stopped. onOkay(transcript) is called once.
 * Returns {stop(), supported}.
 */
export function listenForOkay({ lang = "en", onOkay, onState } = {}) {
  const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!SR) {
    onState && onState("unsupported");
    return { stop() {}, supported: false };
  }
  let stopped = false;
  let rec;
  const start = () => {
    if (stopped) return;
    try {
      rec = new SR();
      rec.lang = lang === "hi" ? "hi-IN" : "en-IN";
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 3;
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          for (let j = 0; j < e.results[i].length; j++) {
            const tr = e.results[i][j].transcript;
            if (isOkayPhrase(tr)) {
              stop();
              onOkay && onOkay(tr);
              return;
            }
          }
        }
      };
      rec.onerror = (e) => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
          stopped = true;
          onState && onState("denied");
        }
      };
      rec.onend = () => { if (!stopped) setTimeout(start, 250); };
      rec.start();
      onState && onState("listening");
    } catch {
      onState && onState("error");
    }
  };
  function stop() {
    stopped = true;
    try { rec && rec.abort(); } catch { /* ignore */ }
  }
  start();
  return { stop, supported: true };
}

// ---- headset button via Media Session -------------------------------------------------------
// A page only receives the headset's play/pause button while it is playing media,
// so during the check we loop one second of silence.

let silentUrl = null;
function silentWavUrl() {
  if (silentUrl) return silentUrl;
  const rate = 8000, n = rate; // 1 s, 8-bit mono
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, "data"); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  silentUrl = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  return silentUrl;
}

let silentAudio = null;
/** Call from a tap (ride start, demo start) so later playback is allowed on iOS. */
export function unlockAudio() {
  try {
    if (!silentAudio) {
      silentAudio = new Audio(silentWavUrl());
      silentAudio.loop = true;
    }
    const p = silentAudio.play();
    if (p && p.then) p.then(() => silentAudio.pause()).catch(() => {});
    if (synth) { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; synth.speak(u); }
  } catch { /* ignore */ }
}

const MEDIA_ACTIONS = ["play", "pause", "stop", "nexttrack", "previoustrack"];
export function armHeadsetButton(onPress) {
  const ms = typeof navigator !== "undefined" ? navigator.mediaSession : null;
  if (!ms) return { stop() {}, supported: false };
  try {
    if (!silentAudio) { silentAudio = new Audio(silentWavUrl()); silentAudio.loop = true; }
    silentAudio.play().catch(() => {});
    if (typeof MediaMetadata !== "undefined") {
      ms.metadata = new MediaMetadata({ title: "RideSaathi: are you okay?", artist: "Press the button if you are okay" });
    }
    for (const a of MEDIA_ACTIONS) {
      try { ms.setActionHandler(a, () => onPress(a)); } catch { /* action not supported */ }
    }
  } catch { /* ignore */ }
  return {
    supported: true,
    stop() {
      try { silentAudio && silentAudio.pause(); } catch { /* ignore */ }
      for (const a of MEDIA_ACTIONS) {
        try { ms.setActionHandler(a, null); } catch { /* ignore */ }
      }
      try { ms.metadata = null; } catch { /* ignore */ }
    },
  };
}

export function vibrate(pattern) {
  try { navigator.vibrate && navigator.vibrate(pattern); } catch { /* ignore */ }
}
