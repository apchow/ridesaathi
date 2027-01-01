"""Helmet voice prompts, made offline with espeak-ng (GPL-3.0 tool; the WAVs it
outputs are ours). On the phone these would be pre-recorded files played over the
helmet pod, so they work with no network.

Run: python -m ridesaathi.voice.prompts   (writes outputs/voice/*.wav)
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

PROMPTS = {
    "check_en": ("en", "Are you okay? Say I am okay, or press the helmet button, within twenty seconds."),
    "check_hi": ("hi", "क्या आप ठीक हैं? बीस सेकंड में बोलिए मैं ठीक हूँ, या हेलमेट का बटन दबाइए।"),
    "sos_sent_en": ("en", "No response. Sending your location to your emergency contacts and the nearest trauma centre."),
    "sos_sent_hi": ("hi", "कोई जवाब नहीं मिला। आपकी लोकेशन आपातकालीन संपर्कों और नज़दीकी ट्रॉमा सेंटर को भेजी जा रही है।"),
    "cancelled_en": ("en", "Okay. Alert cancelled. Ride safe."),
    "cancelled_hi": ("hi", "ठीक है। अलर्ट रद्द कर दिया गया। सुरक्षित चलाइए।"),
    "vehicle_ahead_en": ("en", "Vehicle closing ahead."),
    "vehicle_ahead_hi": ("hi", "आगे गाड़ी पास आ रही है।"),
    "camera_paused_en": ("en", "Camera alerts paused. Low visibility."),
    "camera_paused_hi": ("hi", "कैमरा अलर्ट रोके गए हैं। दिखाई कम दे रहा है।"),
}


def build(out_dir: str | Path = "outputs/voice") -> list[Path]:
    exe = shutil.which("espeak-ng")
    if not exe:
        raise SystemExit("espeak-ng not found. Install it (apt install espeak-ng) or skip voice files.")
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    made = []
    for name, (lang, text) in PROMPTS.items():
        f = out / f"{name}.wav"
        subprocess.run([exe, "-v", lang, "-s", "150", "-w", str(f), text], check=True)
        made.append(f)
    return made


if __name__ == "__main__":
    for f in build():
        print(f, f.stat().st_size, "bytes")
