"""Draw the detector's boxes, alerts and paused state on every frame (transparent PNG sequence, 5 fps)."""
import json, sys, os
from PIL import Image, ImageDraw, ImageFont
res_path, frames_dir, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
R = json.load(open(res_path))
FPS = R["fps"]; N = R["frames"]
os.makedirs(out_dir, exist_ok=True)
F = lambda s: ImageFont.truetype("/usr/share/fonts/opentype/inter/Inter-Bold.otf", s)
FR = lambda s: ImageFont.truetype("/usr/share/fonts/opentype/inter/Inter-Medium.otf", s)
COL = {"car": (60, 200, 120), "truck": (255, 176, 32), "bus": (255, 176, 32), "motorcycle": (90, 170, 255), "bicycle": (180, 120, 255), "person": (255, 120, 180)}
dets_by_t = {round(c["video_t"], 2): (c["dets"] if isinstance(c["dets"], list) else c["dets"].get("dets", [])) for c in R["dets"]}
alerts = R["alerts"]
statuses = R["statuses"]
def status_at(t):
    cur = None
    for s in statuses:
        if s["video_t"] <= t + 1e-6: cur = s
    return cur
for k in range(N):
    t = round(k / FPS, 2)
    im = Image.new("RGBA", (480, 854), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for b in dets_by_t.get(t, []):
        c = COL.get(b["cls"], (230, 230, 230))
        x1, y1, x2, y2 = b["x1"], b["y1"], b["x2"], b["y2"]
        d.rectangle([x1, y1, x2, y2], outline=c + (255,), width=3)
        label = f'{b["cls"]} {b["score"]:.2f}' + (f'  TTC {b["ttc_s"]:.1f}s' if b.get("ttc_s") else "")
        tw = d.textlength(label, font=FR(14))
        ty = max(0, y1 - 20)
        d.rectangle([x1, ty, x1 + tw + 10, ty + 19], fill=c + (230,))
        d.text((x1 + 5, ty + 2), label, font=FR(14), fill=(20, 20, 20, 255))
    # alert banner: shown for 2 s after each alert
    active = [a for a in alerts if a["video_t"] <= t + 1e-6 and t < a["video_t"] + 2.0]
    if active:
        a = active[-1]
        d.rounded_rectangle([14, 70, 466, 150], radius=14, fill=(186, 36, 40, 235))
        d.text((30, 84), "VEHICLE CLOSING AHEAD", font=F(24), fill=(255, 255, 255, 255))
        d.text((30, 116), f'time to contact about {a["ttc_s"]:.1f} s  ·  spoken in the helmet', font=FR(16), fill=(255, 235, 235, 255))
    s = status_at(t)
    if s and s["state"] == "paused":
        why = "low light, glare or rain" if s.get("reason") == "low_confidence" else "phone too slow"
        d.rounded_rectangle([14, 14, 466, 52], radius=10, fill=(240, 176, 32, 235))
        d.text((28, 22), f"CAMERA ALERTS PAUSED · {why}", font=F(17), fill=(40, 25, 0, 255))
    m, sec = divmod(int(t), 60)
    d.rounded_rectangle([340, 820, 466, 846], radius=8, fill=(0, 0, 0, 170))
    d.text((352, 824), f"{m:02d}:{sec:02d}  ·  {t:.1f}s", font=FR(15), fill=(255, 255, 255, 255))
    im.save(os.path.join(out_dir, f"ov{k + 1:05d}.png"))
print("overlay frames", N)
