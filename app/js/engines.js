// One place where the rider app meets the engine modules (app/js/engine/*,
// mirrors of the Python code). Keeps the rest of the UI independent of small
// API details.

import { loadForest, forestFromJSON } from "./engine/forest.js";
import { CrashWatch } from "./engine/crashwatch.js";
import { TTCAlerter } from "./engine/ttc.js";
import { chooseHospital } from "./engine/router.js";
import { SosPacket } from "./engine/packet.js";
import { HardBrakeDetector } from "./engine/brake.js";
import { NudgeEngine } from "./engine/nudge.js";
import { haversineM, bearingDeg } from "./engine/geo.js";

export const eng = {
  loadForest,
  /** The fast-lane model (early decisions about 2 s after an impact), or null when the file is absent. */
  async loadFastForest(url = "data/crash_model_fast.json") {
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (!res.ok) return null;
      return forestFromJSON(await res.json());
    } catch {
      return null;
    }
  },
  newCrashWatch(forest, onDecision, fastForest = null) {
    const cw = new CrashWatch(forest, fastForest ? { fastForest } : {});
    cw.onDecision(onDecision);
    return cw;
  },
  newTTC({ frameW = 1280, frameH = 720 } = {}) {
    return new TTCAlerter({ frameW, frameH });
  },
  chooseHospital,
  createPacket(o) {
    return SosPacket.create(o);
  },
  packetHex(p) {
    return p.hex();
  },
  smsText(p, hospitalName) {
    return p.smsText(hospitalName || undefined);
  },
  newBrake() {
    return new HardBrakeDetector();
  },
  newNudge(hotspots) {
    return new NudgeEngine(hotspots);
  },
  haversineM,
  bearingDeg,
};
