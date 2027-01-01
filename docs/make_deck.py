"""Builds docs/RideSaathi_deck.pptx (and exports docs/RideSaathi_deck.pdf when LibreOffice is installed).
Run: python docs/make_deck.py
Needs python-pptx (pip install python-pptx) and optional LibreOffice (soffice) for PDF export. Figures come from outputs/."""
import shutil
import subprocess
from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Inches, Pt

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "RideSaathi_deck.pptx"
INK = RGBColor(0x1F, 0x29, 0x37)
MUTED = RGBColor(0x5B, 0x65, 0x73)
ACCENT = RGBColor(0xD9, 0x48, 0x1F)
LIGHT = RGBColor(0xF4, 0xF1, 0xEC)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)

prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
BLANK = prs.slide_layouts[6]


def text(slide, x, y, w, h, lines, size=20, color=INK, bold_first=False, bullet=False):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    for i, line in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.text = ("•  " if bullet else "") + line
        p.font.size = Pt(size)
        p.font.color.rgb = color
        p.font.bold = bold_first and i == 0
        p.space_after = Pt(8)
    return tb


def slide(title, kicker=None):
    s = prs.slides.add_slide(BLANK)
    bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, Inches(0.18), prs.slide_height)
    bar.fill.solid(); bar.fill.fore_color.rgb = ACCENT; bar.line.fill.background()
    if kicker:
        text(s, 0.6, 0.35, 12, 0.4, [kicker.upper()], size=13, color=ACCENT)
    text(s, 0.6, 0.65, 12.2, 1.0, [title], size=32, color=INK).text_frame.paragraphs[0].font.bold = True
    n = len(prs.slides)
    text(s, 11.8, 6.95, 1.3, 0.4, [f"{n} / 10"], size=11, color=MUTED)
    text(s, 0.6, 6.95, 9, 0.4, ["RideSaathi · Theme 03: Emergency Care that Saves Crash Victims"], size=11, color=MUTED)
    return s


def box(s, x, y, w, h, label, fill=LIGHT, color=INK, size=16):
    b = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    b.fill.solid(); b.fill.fore_color.rgb = fill; b.line.color.rgb = fill
    tf = b.text_frame; tf.word_wrap = True
    tf.paragraphs[0].text = label
    for p in tf.paragraphs:
        p.font.size = Pt(size); p.font.color.rgb = color
    return b


def arrow(s, x, y, w):
    a = s.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(x), Inches(y), Inches(w), Inches(0.4))
    a.fill.solid(); a.fill.fore_color.rgb = MUTED; a.line.fill.background()


# 1 Title
s = prs.slides.add_slide(BLANK)
bg = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, prs.slide_width, prs.slide_height)
bg.fill.solid(); bg.fill.fore_color.rgb = INK; bg.line.fill.background()
text(s, 0.9, 1.6, 11.5, 1.2, ["RideSaathi"], size=60, color=WHITE).text_frame.paragraphs[0].font.bold = True
text(s, 0.9, 2.9, 11.5, 1.5, ["If a rider falls alone, out of signal, someone still finds out in time."], size=28, color=WHITE)
text(s, 0.9, 4.3, 11.5, 1.2, ["A phone-based crash check, helmet voice check and dead-zone SOS relay for two-wheeler riders",
                              "Theme 03: Emergency Care that Saves Crash Victims · Road Safety Hackathon 2027, IIT Madras CoERS"], size=18, color=RGBColor(0xC9, 0xCE, 0xD6))
text(s, 0.9, 6.2, 11.5, 0.6, ["Team: [fill names]   ·   github.com/apchow/ridesaathi"], size=16, color=ACCENT)

# 2 Novelty first
s = slide("What is new", "Novelty")
rows = [
    ("Dead-zone SOS relay", "No signal? The phone hands the SOS over Bluetooth to any passing rider with the app, who delivers it on reaching signal. Phone crash detection and eCall need a network."),
    ("No new hardware", "Phone on its mount + the helmet headset many riders already own. Optional dashcam. Nothing to buy to start."),
    ("Trauma-aware hospital choice", "Suggests a hospital that can treat trauma if it is within 20 extra minutes, not just the nearest clinic."),
    ("Voice check in Hindi and English", "\"Are you okay?\" in the helmet, 20 s to cancel. A false alarm costs one word, not an ambulance."),
]
for i, (h, b) in enumerate(rows):
    y = 1.8 + i * 1.2
    box(s, 0.6, y, 3.6, 1.0, h, fill=ACCENT, color=WHITE, size=18)
    text(s, 4.4, y + 0.05, 8.4, 1.0, [b], size=17)

# 3 Problem and evidence
s = slide("A rider who falls alone may not be found in time", "Problem and evidence")
stats = [("46.2%", "of India's road deaths in 2024 were two-wheeler riders"),
         ("70.8%", "of road deaths were on rural roads"),
         ("20.6%", "of crash victims reached hospital within the first hour (Sangli study)"),
         ("36.3", "deaths per 100 crashes in 2024, up from 21.6 in 2005")]
for i, (big, small) in enumerate(stats):
    x = 0.6 + i * 3.1
    text(s, x, 1.9, 2.9, 1.0, [big], size=48, color=ACCENT).text_frame.paragraphs[0].font.bold = True
    text(s, x, 3.0, 2.9, 1.5, [small], size=16)
text(s, 0.6, 4.6, 12, 1.8, ["Delays in Sangli: transport 33%, money 30.5%, not knowing where to go 14.6%.",
                            "Who we help: delivery riders, students and rural commuters who ride alone, at night, on quiet roads with no signal.",
                            "Sources: MoRTH 2024 figures quoted by the organisers; PMC11896012 (Sangli, Maharashtra)."], size=16, color=MUTED)

# 4 Solution
s = slide("Every decision on the phone. The network only for the SOS", "Solution")
box(s, 0.6, 1.9, 2.6, 1.1, "Phone motion sensors + GPS")
box(s, 0.6, 3.2, 2.6, 1.1, "Dashcam or phone camera (optional)")
box(s, 0.6, 4.5, 2.6, 1.1, "Bluetooth helmet headset")
arrow(s, 3.35, 3.55, 0.8)
box(s, 4.3, 1.9, 3.6, 3.7, "Phone hub\n\n• crash model\n• time-to-collision alerts\n• 20 s voice check\n• hospital choice\n• SOS bundle", fill=INK, color=WHITE, size=17)
arrow(s, 8.05, 3.55, 0.8)
box(s, 9.0, 1.9, 3.7, 1.1, "Signal: SOS to contacts and dispatcher")
box(s, 9.0, 3.2, 3.7, 1.1, "No signal: Bluetooth relay via passing app phones")
box(s, 9.0, 4.5, 3.7, 1.1, "Suggested trauma-capable hospital")
text(s, 0.6, 5.9, 12, 0.8, ["SOS alert (~2 kB JSON / 32 B relay packet): location, time, severity, suggested hospital. Any 10 s dashcam clip stays on-device and uploads separately when direct signal returns."], size=15, color=MUTED)

# 5 Current stage: crash detection
s = slide("Working proof of concept: it knows a fall from a pothole", "Current stage")
s.shapes.add_picture(str(ROOT / "outputs" / "demo_scenario_a.png"), Inches(0.6), Inches(1.7), height=Inches(4.6))
text(s, 9.3, 1.8, 3.7, 4.8, ["Random forest on 9 motion features, trained on simulated traces.",
                             "Held-out: catches 99.8%, false alarms 0.1%.",
                             "Threshold rule: catches 53%; it misses crashes where the bike stays upright.",
                             "Rougher roads than training: false alarms 7.5%.",
                             "All data simulated. Real-road data is the next step."], size=15, bullet=True)

# 6 Current stage: relay + routing
s = slide("No signal? Passing riders carry the SOS", "Current stage")
s.shapes.add_picture(str(ROOT / "outputs" / "relay_sweep.png"), Inches(0.6), Inches(1.7), height=Inches(4.6))
text(s, 8.4, 1.8, 4.6, 4.8, ["Simulated: with 2% of vehicles using the app, 52% of SOS messages leave a dead zone within 30 min on a quiet road, 97% at 300 vehicles/h.",
                             "Honest limit: quiet roads with few users can take over an hour.",
                             "Hospital choice (sample list): high-severity crash goes to a level-2 trauma centre at 24 min, not the health centre at 13 min.",
                             "End to end in demo.py: alert, fall, voice check, SOS, relay, hospital."], size=15, bullet=True)

# 7 Impact and where it fails
s = slide("Road safety impact, and where it fails", "Impact")
text(s, 0.6, 1.7, 6.0, 4.8, ["Target: faster alert after a solo crash, and more serious victims reaching trauma care in the first hour.",
                             "Pilot measures: fall-to-SOS time in and out of signal; dead-zone SOS delivered in 30 min; false alarms per 100 km; hazard alerts per hour."], size=17, bullet=True)
fails = [("Night, rain, glare", "Camera alerts pause and say so"),
         ("Rough rural roads", "More false alarms; the 20 s voice cancel"),
         ("Phone thrown or broken", "No SOS; helmet pod is a pilot item"),
         ("Quiet road, no signal", "Relay may take over an hour")]
for i, (a, b) in enumerate(fails):
    y = 1.8 + i * 1.15
    box(s, 7.0, y, 2.6, 0.95, a, size=15)
    text(s, 9.75, y + 0.1, 3.3, 0.95, [b], size=15)

# 8 Feasibility, cost, scalability
s = slide("Cheap to start, simple to spread", "Feasibility, adoption and scale")
text(s, 0.6, 1.7, 6.1, 4.8, ["Cost to rider: free app + phone mount (a few hundred ₹, approx.).",
                             "Optional: helmet headset (from ~₹1,500), Wi-Fi dashcam, helmet pod (<₹1,000 in parts, approx.).",
                             "No server for detection; Bluetooth relay carries only the ~2 kB SOS alert (dashcam clip uploads separately on direct signal)."], size=17, bullet=True)
text(s, 6.9, 1.7, 6.0, 4.8, ["Who deploys: delivery fleets and riding groups first; then 108 operators, insurers and two-wheeler makers.",
                             "Scale: every new user is also a relay for others, so dead-zone coverage improves as adoption grows.",
                             "Needs: a checked hospital capability list per district; an alert format agreed with 108."], size=17, bullet=True)

# 9 Team
s = slide("Team", "Team")
for i in range(4):
    box(s, 0.6 + i * 3.1, 2.0, 2.9, 2.6, "[Name]\n[Role]\n[Institution]", size=18)
text(s, 0.6, 5.0, 12, 1.0, ["Teams of 1 to 4. Delete the boxes you do not need."], size=14, color=MUTED)

# 10 Roadmap and ask
s = slide("Roadmap and ask", "Roadmap")
steps = [("Week 1", "Map no-signal stretches on one rural corridor; confirm trauma capability with its hospitals"),
         ("Weeks 2–3", "20–30 riders use the app; log false alarms per 100 km, cancels, hazard alerts per hour"),
         ("Week 3", "Staged SOS drops in dead zones; time until a passing phone delivers"),
         ("Week 4", "Report every figure, including failures; retrain on real-road data")]
for i, (a, b) in enumerate(steps):
    y = 1.7 + i * 1.0
    box(s, 0.6, y, 1.8, 0.8, a, fill=ACCENT, color=WHITE, size=16)
    text(s, 2.6, y + 0.1, 10.3, 0.8, [b], size=16)
text(s, 0.6, 5.9, 12.2, 0.9, ["Ask: a delivery fleet or riding group for the pilot, hospital data for one district, and access to real crash data. No real 108 calls in the pilot."], size=17, color=INK).text_frame.paragraphs[0].font.bold = True

prs.save(OUT)
print(OUT)
PDF_OUT = OUT.with_suffix(".pdf")
soffice = shutil.which("soffice") or shutil.which("libreoffice")
if soffice:
    subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", str(OUT.parent), str(OUT)], check=True)
    print(PDF_OUT)
else:
    print(f"NOTE: LibreOffice (soffice) not found; export {OUT} -> {PDF_OUT} so the linked PDF matches.")
