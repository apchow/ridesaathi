"""Builds docs/RideSaathi_demo.mp4 (under 2 minutes) from this repository's own outputs.

It runs demo.py, the crash model and the router, puts their real console output on
screen line by line, shows the plots they write, and plays the helmet prompts from
outputs/voice/ at the moments the timeline says they play. Captions carry the story;
add your own voice-over if you want one.

Needs: ffmpeg, Pillow with raqm (for Hindi), fonts-noto-core, fonts-dejavu.
Run from the repo root: python docs/make_video.py
"""
from __future__ import annotations

import ast
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "RideSaathi_demo.mp4"
VOICE = ROOT / "outputs" / "voice"
W, H = 1280, 720
BG, INK, MUTED, ACCENT, TERM_BG, TERM_FG, GREEN = "#F4F1EC", "#1F2937", "#5B6573", "#D9481F", "#11161D", "#D7DEE7", "#7EE787"
F = "/usr/share/fonts/truetype"
sans = lambda s: ImageFont.truetype(f"{F}/noto/NotoSans-Regular.ttf", s)
bold = lambda s: ImageFont.truetype(f"{F}/noto/NotoSans-Bold.ttf", s)
mono = lambda s: ImageFont.truetype(f"{F}/dejavu/DejaVuSansMono.ttf", s)
deva = lambda s: ImageFont.truetype(f"{F}/noto/NotoSansDevanagari-Regular.ttf", s)


def run(cmd: list[str]) -> list[str]:
    out = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return [l.rstrip() for l in out.splitlines() if l.strip()]


def caption(d: ImageDraw.ImageDraw, text: str, sub: str | None = None):
    d.rectangle([0, H - 110, W, H], fill="#000000CC")
    d.text((40, H - 98), text, font=bold(30), fill="white")
    if sub:
        d.text((40, H - 52), sub, font=deva(24) if any("\u0900" <= c <= "\u097f" for c in sub) else sans(24), fill="#C9CED6")


def frame_text(title: str, lines: list[str], kicker: str = "") -> Image.Image:
    im = Image.new("RGB", (W, H), INK); d = ImageDraw.Draw(im)
    if kicker: d.text((70, 120), kicker.upper(), font=bold(22), fill=ACCENT)
    d.text((70, 160), title, font=bold(50), fill="white")
    y = 260
    for l in lines:
        d.text((70, y), l, font=sans(30), fill="#C9CED6"); y += 52
    return im


def frame_term(cmd: str, lines: list[str], highlight: int | None = None, cap=None) -> Image.Image:
    im = Image.new("RGB", (W, H), TERM_BG); d = ImageDraw.Draw(im, "RGBA")
    d.rectangle([0, 0, W, 34], fill="#232A33"); d.text((16, 6), "ridesaathi — terminal (captured repo output, shortened for display)", font=sans(17), fill="#9AA4B2")
    y = 52
    d.text((24, y), f"$ {cmd}", font=mono(19), fill=GREEN); y += 32
    shown = lines[-17:]
    for i, l in enumerate(shown):
        short = l if len(l) <= 108 else l[:105] + "..."
        if highlight is not None and i == (highlight if highlight >= 0 else len(shown) + highlight):
            d.rectangle([16, y - 3, W - 16, y + 26], fill="#D9481F55")
        d.text((24, y), short, font=mono(18), fill=TERM_FG); y += 30
    if cap: caption(d, *cap)
    return im


def frame_img(path: Path, cap) -> Image.Image:
    im = Image.new("RGB", (W, H), "white"); src = Image.open(path).convert("RGB")
    src.thumbnail((W - 80, H - 140)); im.paste(src, ((W - src.width) // 2, 10))
    caption(ImageDraw.Draw(im, "RGBA"), *cap)
    return im


def frame_helmet(hindi: str, english: str, cap) -> Image.Image:
    im = Image.new("RGB", (W, H), INK); d = ImageDraw.Draw(im, "RGBA")
    d.rounded_rectangle([340, 120, 940, 500], 40, fill="#2B3543")
    d.text((380, 150), "IN THE RIDER'S HELMET", font=sans(26), fill=ACCENT)
    d.text((380, 230), hindi, font=deva(34), fill="white")
    d.text((380, 330), english, font=sans(26), fill="#C9CED6")
    caption(d, *cap)
    return im


def main():
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg not found")
    demo = run([sys.executable, "demo.py"])
    model = run([sys.executable, "-m", "ridesaathi.crash.model"])
    router = run([sys.executable, "-m", "ridesaathi.routing.router"])
    a_end = next(i for i, l in enumerate(demo) if l.startswith("== B"))
    b_end = next(i for i, l in enumerate(demo) if l.startswith("== C"))
    A, B, C = demo[:a_end], demo[a_end:b_end], demo[b_end:b_end + 5]
    sos_line = next(l for l in A if "sos_built" in l)
    prefix, raw_payload = sos_line.split("{", 1)
    payload = ast.literal_eval("{" + raw_payload)
    hosp = payload.get("suggested_hospital") or payload.get("hospital") or {}
    if isinstance(hosp, dict):
        hid = hosp.get("id") or hosp.get("hospital_id") or hosp.get("name") or "?"
        eta = hosp.get("eta_min")
        hosp_summary = f"{hid}, {eta:.1f} min" if isinstance(eta, (int, float)) else str(hid)
    else:
        hosp_summary = str(hosp)
    compact = {
        "severity": payload.get("severity", "unknown"),
        "clip": Path(str(payload.get("dashcam_clip") or payload.get("clip") or "last_10s_dashcam.mp4")).name,
        "hospital": hosp_summary,
    }
    sos_short = prefix + json.dumps(compact)
    A_disp = [sos_short if l == sos_line else l for l in A]

    scenes: list[tuple[Image.Image, float, str | None]] = []  # (frame, seconds, wav to start with it)
    S = lambda im, sec, wav=None: scenes.append((im, sec, wav))

    # 0:00-0:20 problem
    S(frame_text("A rider who falls alone may not be found in time", ["46.2% of India's road deaths in 2024 were two-wheeler riders.", "70.8% of road deaths were on rural roads.", "In a Sangli study only 20.6% of victims reached hospital in the first hour."], "The problem"), 10)
    S(frame_text("At night, on a quiet road, with no signal...", ["...nobody may know you have fallen.", "", "RideSaathi: the rider's own phone + helmet headset + optional dashcam.", "Every decision on the phone. The network only for the SOS."], "RideSaathi · Theme 03"), 9)
    # 0:19-1:29 working solution
    S(frame_term("python demo.py", [A[0]], cap=("Running the end-to-end demo from the repo", "Scenario A: a rider falls in a dead zone and cannot answer")), 4)
    S(frame_term("python demo.py", A_disp[:2], highlight=-1, cap=("Riding: a vehicle ahead is closing in under 2 s", "Time to collision 1.91 s, so one short alert in the helmet")), 4)
    S(frame_helmet("आगे गाड़ी पास आ रही है।", "Vehicle closing ahead.", ("Alerts are rare on purpose, and pause in low visibility", None)), 4.5, "vehicle_ahead_hi.wav")
    S(frame_img(ROOT / "outputs" / "demo_scenario_a.png", ("The fall: the phone's motion sensors (simulated trace)", "Crash model: probability 1.0, severity high")), 6)
    S(frame_term("python demo.py", A_disp[:4], highlight=-1, cap=("Crash detected: the helmet asks first", "The rider has 20 seconds to cancel by voice or button")), 3.5)
    S(frame_helmet("क्या आप ठीक हैं? बीस सेकंड में बोलिए मैं ठीक हूँ,\nया हेलमेट का बटन दबाइए।", "Are you okay? Say I am okay, or press\nthe helmet button, within twenty seconds.", ("\"Are you okay?\" in Hindi or English", None)), 7, "check_hi.wav")
    S(frame_term("python demo.py", A_disp[:6], highlight=-1, cap=("No answer after 20 s: SOS built", "Location, time, severity, last 10 s of dashcam, suggested hospital")), 4)
    S(frame_helmet("कोई जवाब नहीं मिला। आपकी लोकेशन आपातकालीन\nसंपर्कों और नज़दीकी ट्रॉमा सेंटर को भेजी जा रही है।", "No response. Sending your location to your emergency\ncontacts and the nearest trauma centre.", ("The rider hears that help is on its way", None)), 8.5, "sos_sent_hi.wav")
    S(frame_term("python demo.py", A_disp, highlight=-1, cap=("No signal: SOS passed over Bluetooth to a passing app phone", "Delivered when that phone reached signal, 22.6 min later in this run")), 5)
    S(frame_img(ROOT / "outputs" / "relay_sweep.png", ("Dead-zone relay, simulated: share of SOS delivered in 30 min", "Quiet roads with few app users can take over an hour. We show that.")), 6)
    S(frame_term("python -m ridesaathi.routing.router", router, highlight=0, cap=("Hospital choice (sample list): trauma centre at 23.8 min", "chosen over the nearest health centre at 13 min, as the extra time is under 20 min")), 6)
    S(frame_term("python demo.py", A_disp + [""] + B, highlight=-1, cap=("Scenario B: pothole then stop", "Crash probability 0.0: no alert")), 4)
    S(frame_term("python demo.py", A_disp + [""] + B + [""] + C, highlight=-1, cap=("Scenario C: rider falls but says \"I am okay\"", "Alert cancelled in 6 s, nobody is called")), 3)
    S(frame_helmet("ठीक है। अलर्ट रद्द कर दिया गया। सुरक्षित चलाइए।", "Okay. Alert cancelled. Ride safe.", ("A false alarm costs the rider one word, not an ambulance", None)), 5, "cancelled_hi.wav")
    # 1:29-2:00 impact
    S(frame_term("python -m ridesaathi.crash.model", model, cap=("Crash model on 2,000 new simulated traces: 99.8% caught, 0.1% false alarms", "Threshold rule: 53%. On rougher roads false alarms rise to 7.5%")), 7)
    S(frame_text("Where it fails, honestly", ["Night, rain, glare: camera alerts pause and say so.", "Rough rural roads: more false alarms; the 20 s voice cancel.", "Phone thrown or broken: no SOS. Quiet road: relay can be slow.", "All figures above are simulated."], "Results"), 8)
    S(frame_text("Next: a 4-week pilot on one rural corridor", ["20–30 riders. Measure false alarms per 100 km,", "fall-to-SOS time, and dead-zone delivery with staged drops.", "Cost to start: a phone mount. No new hardware.", "github.com/apchow/ridesaathi"], "Impact"), 9)

    total = sum(s[1] for s in scenes)
    assert total <= 120, total
    tmp = Path(tempfile.mkdtemp())
    lst, t, delays = [], 0.0, []
    for i, (im, sec, wav) in enumerate(scenes):
        p = tmp / f"f{i:02d}.png"; im.save(p)
        lst += [f"file '{p}'", f"duration {sec}"]
        if wav: delays.append((VOICE / wav, t + 0.3))
        t += sec
    lst.append(f"file '{tmp / f'f{len(scenes) - 1:02d}.png'}'")
    (tmp / "list.txt").write_text("\n".join(lst))
    inputs = ["-f", "concat", "-safe", "0", "-i", str(tmp / "list.txt")]
    for wav, _ in delays: inputs += ["-i", str(wav)]
    mix = "".join(f"[{k + 1}:a]adelay={int(d * 1000)}|{int(d * 1000)},aresample=44100[a{k}];" for k, (_, d) in enumerate(delays))
    mix += "".join(f"[a{k}]" for k in range(len(delays))) + f"amix=inputs={len(delays)}:normalize=0,apad[aout]"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *inputs, "-filter_complex", mix, "-map", "0:v", "-map", "[aout]",
                    "-t", f"{total}", "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", str(OUT)], check=True)
    print(OUT, f"{total:.1f} s")


if __name__ == "__main__":
    main()
