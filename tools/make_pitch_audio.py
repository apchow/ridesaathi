"""Synthesize sound effects and an ambient bed, place them on the video timeline with the narration.

  python3 tools/make_pitch_audio.py docs/video OUT.wav

Reads docs/video/durations.json (narration lengths) and docs/video/narration/*.mp3. The effects are
generated here from noise and sine waves, so nothing is downloaded and nothing is copyrighted.
Scene timing must match docs/video/main.js: a scene lasts narration + 1.4 s; narration starts 0.5 s in.
"""
import json, subprocess, sys
from pathlib import Path
import numpy as np
from scipy import signal
from scipy.io import wavfile

SR = 44100
rng = np.random.default_rng(7)
root = Path(sys.argv[1]); out = sys.argv[2]
dur = json.loads((root / "durations.json").read_text())
ids = list(dur.keys())
scene_len = [dur[k] + 1.4 for k in ids]
starts = np.concatenate([[0], np.cumsum(scene_len)[:-1]])
total = float(sum(scene_len)) + 0.5
N = int(total * SR)
mix = np.zeros(N, dtype=np.float64)

def put(x, t, gain=1.0):
    i = int(t * SR)
    if i >= N: return
    j = min(N, i + len(x))
    mix[i:j] += gain * x[: j - i]

def env(n, a=0.01, r=0.2):
    e = np.ones(n); na = max(1, int(a * SR)); nr = max(1, int(r * SR))
    e[:na] = np.linspace(0, 1, na); e[-nr:] *= np.linspace(1, 0, nr)
    return e

def tone(f, d, decay=6.0):
    t = np.arange(int(d * SR)) / SR
    return np.sin(2 * np.pi * f * t) * np.exp(-decay * t)

def bell(f, d=0.9):
    return 0.6 * tone(f, d, 5) + 0.25 * tone(2 * f, d, 7) + 0.12 * tone(3.01 * f, d, 9)

def whoosh(d=0.9):
    n = int(d * SR); x = rng.standard_normal(n)
    lo = signal.lfilter(*signal.butter(2, 900 / (SR / 2)), x)
    hi = signal.lfilter(*signal.butter(2, [1500 / (SR / 2), 7000 / (SR / 2)], "band"), x)
    w = np.linspace(0, 1, n)
    y = lo * (1 - w) + hi * w
    return y * np.sin(np.pi * np.linspace(0, 1, n)) ** 2 * 0.9

def thud(d=0.6):
    t = np.arange(int(d * SR)) / SR
    f = 130 * np.exp(-6 * t) + 38
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-7 * t)
    click = signal.lfilter(*signal.butter(2, 600 / (SR / 2)), rng.standard_normal(len(t))) * np.exp(-40 * t) * 0.6
    return body + click

def crunch(d=0.5):
    t = np.arange(int(d * SR)) / SR
    n = rng.standard_normal(len(t))
    n = signal.lfilter(*signal.butter(2, [200 / (SR / 2), 4000 / (SR / 2)], "band"), n)
    return n * np.exp(-9 * t) * (1 + 0.6 * np.sin(2 * np.pi * 37 * t))

def tick():
    t = np.arange(int(0.06 * SR)) / SR
    return (np.sin(2 * np.pi * 1700 * t) * np.exp(-90 * t)) * 0.8

def beep(f=1250, d=0.12):
    t = np.arange(int(d * SR)) / SR
    return np.sign(np.sin(2 * np.pi * f * t)) * 0.25 * env(len(t), 0.004, 0.03) + np.sin(2 * np.pi * f * t) * 0.35 * env(len(t), 0.004, 0.03)

def alarm():
    gap = np.zeros(int(0.07 * SR))
    return np.concatenate([beep(1250), gap, beep(1250), gap, beep(1500, 0.2)])

def blip(d=0.14):
    t = np.arange(int(d * SR)) / SR
    return np.sin(2 * np.pi * np.cumsum(600 + 700 * t / d) / SR) * env(len(t), 0.005, 0.05) * 0.6

def rise(d=3.0):
    t = np.arange(int(d * SR)) / SR
    return np.sin(2 * np.pi * np.cumsum(180 + 700 * (t / d) ** 2) / SR) * (t / d) * 0.35 * env(len(t), 0.1, 0.3)

def engine(d):
    t = np.arange(int(d * SR)) / SR
    f = 62 + 6 * np.sin(2 * np.pi * 3.0 * t) + 14 * t / max(d, 1)
    ph = 2 * np.pi * np.cumsum(f) / SR
    x = signal.sawtooth(ph) * 0.5 + signal.sawtooth(2 * ph) * 0.25 + np.sin(ph / 2) * 0.3
    x = signal.lfilter(*signal.butter(2, 700 / (SR / 2)), x)
    return x * env(len(t), 0.3, 0.6)

def chord(freqs, d=1.6):
    n = int(d * SR)
    return sum(bell(f, d)[:n] for f in freqs) / len(freqs)

# ---- ambient bed: a slow minor chord, very quiet ----
t = np.arange(N) / SR
pad = sum(np.sin(2 * np.pi * f * t + i) * (0.5 + 0.5 * np.sin(2 * np.pi * (0.05 + 0.01 * i) * t + i)) for i, f in enumerate([55, 82.4, 110, 130.8, 164.8]))
pad = signal.lfilter(*signal.butter(2, 500 / (SR / 2)), pad)
mix += 0.035 * pad / np.max(np.abs(pad))

# ---- effects per scene (times are seconds into the scene) ----
S = {k: float(starts[i]) for i, k in enumerate(ids)}
D = {k: scene_len[i] for i, k in enumerate(ids)}
for k in ids:
    put(whoosh(), S[k] - 0.05 if S[k] > 0 else 0, 0.30)
put(engine(3.6), S["01_title"], 0.30); put(rise(2.6), S["01_title"] + 0.3, 0.30)
for dt in (0.5, 1.2, 1.9): put(thud(), S["02_problem"] + dt, 0.45)
for i in range(3): put(bell(880 + 110 * i, 0.9), S["03_three_stages"] + i * D["03_three_stages"] / 3.4 + 0.3, 0.30)
put(blip(), S["04_on_the_phone"] + 0.8, 0.5)
put(blip(), S["05_real_footage"] + 0.3, 0.5)
for lt in (4.6, 16.8): put(alarm(), S["05_real_footage"] + lt, 0.55)
for i in range(9): put(tick(), S["06_crash_model"] + 0.3 + i * 0.15, 0.30)
put(engine(1.2), S["07_are_you_okay"], 0.30)
put(thud(0.8), S["07_are_you_okay"] + 1.15, 0.9); put(crunch(), S["07_are_you_okay"] + 1.15, 0.55)
for sec in range(2, int(D["07_are_you_okay"]) - 1): put(tick(), S["07_are_you_okay"] + sec, 0.16 if sec < 11 else 0.30)
put(rise(0.55 * D["08_near_miss"]), S["08_near_miss"] + 0.1, 0.30)
put(chord([523.3, 659.3, 784.0]), S["08_near_miss"] + 0.55 * D["08_near_miss"], 0.45)
put(blip(), S["09_sos_path"] + 1.0, 0.5)
put(chord([440, 554.4, 659.3]), S["09_sos_path"] + D["09_sos_path"] - 1.2, 0.45)
put(chord([392, 493.9, 587.3, 784], 2.4), S["10_close"] + 0.3, 0.45)

# ---- narration ----
for k in ids:
    pcm = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(root / "narration" / f"{k}.mp3"), "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"],
                         capture_output=True, check=True).stdout
    nar = np.frombuffer(pcm, dtype=np.float32).astype(np.float64)
    put(nar, S[k] + 0.5, 1.0)

mix = np.tanh(mix * 0.9)
wavfile.write(out, SR, (mix / max(1e-9, np.max(np.abs(mix))) * 0.95 * 32767).astype(np.int16))
print(f"wrote {out}: {total:.1f} s, scene starts {[round(float(x), 1) for x in starts]}")
