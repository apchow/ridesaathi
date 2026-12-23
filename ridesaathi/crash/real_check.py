"""Check the crash model on REAL phone motion recordings (riding and driving), not simulated ones.

The model (v3) is trained on simulated traces plus the real no-crash windows of the Indonesian motorcycle set.
This script asks the question a judge will ask:
"does it false-alarm on real roads?" It downloads openly published phone recordings, converts them to
our CSV format (see load_csv.py), runs the same whole-ride pipeline the phone uses (classify_csv.events),
and counts how often the 2.5 g trigger fires and how often the model would start the "Are you okay?" check.

None of these recordings contains a crash, so every hit the model flags is a FALSE ALARM. Because v3 trained
on the Indonesian windows, each Indonesian session is scored by a model trained without it (leave one session
out); the Polish motorbike and the car drives are not in training at all. --write-negatives rewrites the
training file data/real/no_crash_windows_indonesia.csv from the downloaded recordings.

Run:
  python -m ridesaathi.crash.real_check                  # download (first run only), convert, run, report
  python -m ridesaathi.crash.real_check --offline        # use files already downloaded
  python -m ridesaathi.crash.real_check --licensed-only  # skip the sources that have no licence file
  python -m ridesaathi.crash.real_check --write-negatives  # rebuild the real no-crash training windows

Writes outputs/real_data_check.json and prints a table. Downloads go to data/real/raw/ (git-ignored);
converted CSVs in our format go to data/real/raw/converted/ and can be fed to classify_csv directly.
Sources, licences and unit conversions: data/real/README.md and docs/real_data_check.md.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import joblib
import numpy as np

from . import model as crash_model
from .classify_csv import POST_S, PRE_S, events
from .features import FEATURE_NAMES, TRIGGER_G, extract
from .latency_study import FAST_DELAY, extract_at
from .load_csv import FS, load

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "real" / "raw"
CONVERTED = RAW / "converted"
OUT_JSON = crash_model.OUT / "real_data_check.json"
NEG_REL = "data/real/no_crash_windows_indonesia.csv"
MAIN = "v3"  # the shipped model (model.py); "v2" is the same recipe without real data, for comparison
HELD_OUT_DATASET = "budidarma_moto"  # in v3's training set, so scored leave-one-session-out

G = 9.80665              # m/s^2 per g
RAD2DEG = 180.0 / math.pi
MS_TO_KMH = 3.6
GAP_S = 1.0              # a recording is split where samples are further apart than this
MIN_KM_FOR_RATE = 5.0    # no "per 100 km" figure for groups with less known distance than this
SWEEP = (0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6, 0.7)  # thresholds reported (NOT used to set anything)

# ----------------------------------------------------------------------------------------------------
# Sources. Every file is fetched from raw.githubusercontent.com at a pinned commit, so results are
# reproducible. "tier" says what the licence allows:
#   open             explicit open licence (CC BY 4.0, MIT): use and redistribution allowed with credit
#   open-nc          explicit licence, non-commercial only (CC BY-NC 4.0): research/education use is fine
#   no-licence-file  public research data whose authors ask users to cite them, but with no licence file.
#                    We only download it at run time for this check and never redistribute it.
# ----------------------------------------------------------------------------------------------------
_BUDI_FILES = [
    "training/12M0-2 a zen2 part1.csv", "training/12M0-2 a zen2 part4_partial.csv",
    "training/12M0-2 b samsung a30 part1.csv", "training/12M0-2 b samsung a30 part3_partial.csv",
    "training/12M0-2 d zen max part1.csv", "training/12M0-2 d zen max part4_partial.csv",
    "training/12M0-2 e motorola part1.csv", "training/12M0-2 e motorola part3_partial.csv",
    "training/12M5-1 a zen2.csv", "training/12M5-1 b samsung a30.csv", "training/12M5-1 d zen max.csv",
    "training/12M5-1 e motorola.csv", "training/13M0-1 a zen2 part1.csv", "training/13M0-1 a zen2 part2.csv",
    "training/13M0-1 b samsung part1.csv", "training/13M0-1 b samsung part2.csv",
    "training/13M0-1 d zen max part1.csv", "training/13M0-1 d zen max part2.csv", "training/13M0-1 e motorola.csv",
    "training/M5-3 a pelan gak ngerem zen2.csv", "training/M5-3 b pelan gak ngerem samsung.csv",
    "training/M5-3 d pelan gak ngerem motorolla.csv", "training/M5-4 a ngebut gak ngerem zen2.csv",
    "training/M5-4 b ngebut gak ngerem samsung.csv", "training/M5-4 d ngebut gak ngerem motorolla.csv",
    "training/human movement_asus_Zen2.csv", "training/human movement_motorola.csv",
    "training/human movement_samsung.csv",
    "validation/12M0-1 a zen2.csv", "validation/12M0-1 b samsung a30.csv", "validation/12M0-1 d zen max.csv",
    "validation/12M0-1 e motorola.csv", "validation/12M0-2 a zen2 part2.csv", "validation/12M0-2 a zen2 part3.csv",
    "validation/12M0-2 b samsung a30 part2.csv", "validation/12M0-2 b samsung a30 part4.csv",
    "validation/12M0-2 d zen max part2.csv", "validation/12M0-2 d zen max part3.csv",
    "validation/12M0-2 e motorola part2.csv",
]
_COMMA_DIR = "Example_1/b0c9d2329ad1606b|2018-08-02--08-34-47/40/processed_log/"

SOURCES = [
    dict(
        id="budidarma_moto",
        title="Smartphone motion sensors on a motorcycle, road surface monitoring (Malang, Indonesia)",
        vehicle="motorcycle",
        repo="s-budidarma/dataset-smarphone-sensor-segmentation-for-road-surface-monitoring",
        commit="137ba278752ceec6948d90de3e710343aa21e028", prefix="Dataset/", files=_BUDI_FILES,
        licence="No licence file. The README asks: 'Please cite this paper if you use this dataset'.",
        tier="no-licence-file",
        citation="Setiawan, B.D., Kovacs, M., Serdult, U., Kryssanov, V. (2022). Semantic Segmentation on "
                 "Smartphone Motion Sensor Data for Road Surface Monitoring. Procedia Computer Science 204, "
                 "346-353. https://doi.org/10.1016/j.procs.2022.08.042",
        units="acc m/s^2 with gravity, gyro rad/s, GPS speed m/s, ~50 Hz (no header; 28 columns)",
        conversion="acc / 9.80665 -> g; gyro x 57.296 -> deg/s; speed x 3.6 -> km/h; time from the "
                   "'timestep' column (ms). Four phones recorded the same rides at once.",
    ),
    dict(
        id="witulska",
        title="Vibration measurements with observer-declared variance change points (motorbike and car, Poland)",
        vehicle="motorcycle+car",
        repo="witulska/vibration-changepoint-dataset", commit="26ffb0ab0f146ce2b7f303e29f094830853574f6",
        prefix="", files=[f"data/processed/measurement_0{i}.csv" for i in range(5, 10)] + ["documentation/events.csv"],
        licence="CC BY 4.0", tier="open",
        citation="Witulska, J., Wylomanska, A. (2026). Vibration measurements with observer-declared variance "
                 "change points (v1.0.0) [Data set], https://github.com/witulska/vibration-changepoint-dataset; "
                 "article: Mathematica Applicanda 50(1), 65-106 (2022), https://doi.org/10.14708/ma.v50i1.7155",
        units="Physics Toolbox Sensor Suite: G-force in g (gravity included, range +-4 g), gyro rad/s, <=100 Hz",
        conversion="G-force used as is (g); gyro x 57.296 -> deg/s; duplicate time stamps (two sensors "
                   "interleaved) collapsed to the last row. No GPS: speed from the dataset's documented "
                   "approximate speeds (motorbike only), see SPEED NOTE in the JSON.",
    ),
    dict(
        id="warstad11",
        title="Real-World Pothole Drives (iPhone at the windshield, Austin, Texas)",
        vehicle="car",
        repo="warstad11/pothole", commit="4e6c793c9c724affb879e5fca63373a4579ba76f", prefix="dataset/",
        files=[f"drives/drive_0{i}/sensor.csv" for i in range(1, 7)] + ["labels.csv"],
        licence="CC BY-NC 4.0 (sensor data and labels; see dataset/TERMS.md). Code in the repo is MIT.",
        tier="open-nc",
        citation="Stading, W. (2026). Pothole Detection Lab: Real-World Pothole Drives dataset. "
                 "https://github.com/warstad11/pothole (Zenodo DOI 10.5281/zenodo.22071639)",
        units="acc m/s^2 with gravity REMOVED (user acceleration), gyro rad/s; time column at 50 Hz "
              "(info.json says 100 Hz, but the time stamps and clip labels agree with 50 Hz)",
        conversion="acc / 9.80665 -> g, then 1 g added back along the vertical axis estimated from the "
                   "gyroscope (the axis the car turns about), with the sign that gives the larger peak "
                   "(worst case for false alarms). GPS and speed were removed by the publisher: speed 0.",
    ),
    dict(
        id="comma2k19",
        title="comma2k19 example segment (comma EON phone hardware on a car windshield, California highway)",
        vehicle="car",
        repo="commaai/comma2k19", commit="4c7f1a6e1957745beadc1def0e7225f559b09a2a", prefix=_COMMA_DIR,
        files=["IMU/accelerometer/t", "IMU/accelerometer/value", "IMU/gyro/t", "IMU/gyro/value",
               "CAN/speed/t", "CAN/speed/value"],
        licence="MIT", tier="open",
        citation="Schafer, H., Santana, E., Haden, A., Biasini, R. (2018). A Commute in Data: The comma2k19 "
                 "Dataset. arXiv:1812.05752. https://github.com/commaai/comma2k19",
        units="numpy arrays: acc m/s^2 with gravity, gyro rad/s (~104 Hz); CAN speed m/s",
        conversion="acc / 9.80665 -> g; gyro x 57.296 -> deg/s; CAN speed x 3.6 -> km/h",
    ),
    dict(
        id="jair_jr",
        title="Driver Behavior Dataset (Motorola phone on a car windshield, aggressive manoeuvres, Brazil)",
        vehicle="car",
        repo="jair-jr/driverBehaviorDataset", commit="b65118d794432a559932a4f58b9b6dd612f0bb22", prefix="data/",
        files=[f"{trip}/{f}" for trip in (16, 17, 20, 21)
               for f in ("acelerometro_terra.csv", "giroscopio_terra.csv", "groundTruth.csv")],
        licence="No licence file. Published as the data of an open-access PLOS ONE article (CC BY 4.0 article).",
        tier="no-licence-file",
        citation="Ferreira Junior, J. et al. (2017). Driver behavior profiling: An investigation with different "
                 "smartphone sensors and machine learning. PLOS ONE 12(4): e0174959. "
                 "https://doi.org/10.1371/journal.pone.0174959",
        units="acc m/s^2 with gravity, gyro rad/s, 50-200 Hz, already rotated to an earth frame (z up)",
        conversion="acc / 9.80665 -> g; gyro x 57.296 -> deg/s, interpolated onto the accelerometer times. "
                   "Earth frame: the tilt-change feature cannot see a phone turning. No speed.",
    ),
]

# Sources looked at and not used, so nobody has to repeat the search (details in docs/real_data_check.md).
EXCLUDED = [
    dict(name="SimRa bicycle rides (Berlin)", url="https://github.com/simra-project/dataset",
         reason="CC BY-NC 4.0 and reachable, but the accelerometer is stored at 4-10 Hz and smoothed: "
                "impacts of 20-100 ms are invisible, so the 2.5 g trigger cannot be tested."),
    dict(name="IO-VNBD (car, UK/Nigeria/France)", url="https://github.com/onyekpeu/IO-VNBD",
         reason="Phone data at 10 Hz (too slow for impacts); files in Git LFS; no licence file."),
    dict(name="Harnessing Smartphone Sensors for Enhanced Road Safety (Sci. Data 2025)",
         url="https://github.com/naznine/Harnessing-Smartphone-Sensors-for-Enhanced-Road-Safety-A-Comprehensive-Dataset-and-Review",
         reason="The GitHub repository holds notebooks only; the data is on a host we cannot reach."),
    dict(name="Two-Wheeler Fall Detection Dataset (PTW, fall / near fall / normal)",
         url="https://github.com/Maharifa/PTW-accelerometer-dataset",
         reason="Repository has a README but no data file; 'academic and research purposes only'."),
    dict(name="MOTOR two-wheeler rider dataset (IIIT Hyderabad)", url="https://github.com/varuniiith/MOTOR-Dataset",
         reason="Project page only; no motion data in the repository."),
    dict(name="cloudpose smartphone driving dataset (iPhone X, Austin)",
         url="https://github.com/cloudpose/smartphone_driving_dataset",
         reason="No licence and no statement inviting reuse; 6 minutes of car driving."),
    dict(name="roadsurface_dataset_pk (Pakistan road anomalies)", url="https://github.com/NaumanAslam/roadsurface_dataset_pk",
         reason="No licence and no statement inviting reuse."),
    dict(name="BicycleCrasher (Univ. of Luebeck student project, bicycle tip-overs)",
         url="https://github.com/JD1694/BachelorProject-BicycleCrasher",
         reason="Real bicycle tip-over logs from an MPU6050 (not a phone), but no licence."),
    dict(name="s-budidarma car recordings (Malang and Bangkok)",
         url="https://github.com/s-budidarma/dataset-smarphone-sensor-for-road-surface-monitoring",
         reason="Same authors and terms as the motorcycle set; left out to keep the check on two-wheelers "
                "plus three small car sets."),
    dict(name="Hosts not reachable from the build machine",
         url="zenodo.org, data.mendeley.com, ieee-dataport.org, kaggle.com, figshare.com, huggingface.co",
         reason="Includes the best next datasets: JIIT two-wheeler traces (IEEE DataPort, CC BY 4.0), "
                "a 50 cc scooter ridden with a phone in Marrakech (Mendeley Data 10.17632/ydxdfm547d.1), "
                "real staged motorcycle falls (Boubezoul et al. 2019, Data in Brief 23:103828), real staged "
                "e-scooter falls (Sanchez-Iborra et al. 2025, Zenodo 10.5281/zenodo.14851613), Bike&Safe "
                "(Mendeley), UMAFall / FallAllD human falls with a phone (figshare / IEEE DataPort)."),
]

BUDI_CLASSES = {0: "flat road", 1: "pothole", 2: "speed bump", 3: "rough surface", 4: "human movement",
                5: "engine vibration"}
BUDI_PHONES = [("samsung", "Samsung Galaxy A30"), ("zen max", "Asus Zenfone Max"), ("zen2", "Asus 'Zen2'"),
               ("motorol", "Motorola")]
# Where each phone was carried follows the slot letter in the file name, not the phone: the README puts the
# Samsung A30 (slot b) on the handlebar in landscape and the Zen Max (slot d) in the rider's shirt pocket in
# portrait. In rides M5-3 / M5-4 the Motorola sits in slot d, and its gravity direction matches the pocket.
BUDI_SLOTS = {"a": "not stated (portrait, tilted back about 20 deg, by its gravity direction)",
              "b": "handlebar holder, landscape (dataset README)",
              "d": "rider's shirt pocket, portrait (dataset README)",
              "e": "not stated (lying flat, by its gravity direction)"}
BUDI_ZEN2_NOTE = "this phone's accelerometer clips at +-2 g per axis (|acc| never above 3.46 g)"
# Witulska motorbike rides: speeds the dataset documents for the first and second half of each ride.
WITULSKA_SPEED = {5: (50, 80), 6: (60, 60), 7: (50, 50)}
WITULSKA_SLOW_KMH = 15  # ASSUMED for leaving/returning to the car park and the U-turn (not documented)


# ----------------------------------------------------------------------------------------------------
# Download
# ----------------------------------------------------------------------------------------------------
def raw_url(src: dict, rel: str) -> str:
    return f"https://raw.githubusercontent.com/{src['repo']}/{src['commit']}/" + urllib.parse.quote(src["prefix"] + rel)


def local_path(src: dict, rel: str) -> Path:
    return RAW / src["id"] / rel.replace("|", "_")


def _fetch(src: dict, rel: str, offline: bool) -> tuple[Path, int]:
    dest = local_path(src, rel)
    if dest.exists() and dest.stat().st_size > 0:
        return dest, 0
    if offline:
        raise FileNotFoundError(f"{dest} (run without --offline to download it)")
    dest.parent.mkdir(parents=True, exist_ok=True)
    url, tmp, err = raw_url(src, rel), dest.with_name(dest.name + ".part"), None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
            tmp.replace(dest)
            return dest, dest.stat().st_size
        except Exception as e:  # network hiccup: retry with back-off
            err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"download failed: {url}: {err}")


def download(src: dict, offline: bool = False) -> int:
    with ThreadPoolExecutor(8) as ex:
        got = list(ex.map(lambda rel: _fetch(src, rel, offline), src["files"]))
    return sum(n for _, n in got)


# ----------------------------------------------------------------------------------------------------
# Converters: each returns recordings with t (s), acc (g, gravity included), gyro (deg/s),
# speed (km/h, or None if unknown) and a label lookup for hits.
# ----------------------------------------------------------------------------------------------------
def _rec(src, name, vehicle, placement, t, acc_g, gyro_dps, speed_kmh, speed_source, **extra):
    r = dict(dataset=src["id"], name=name, vehicle=vehicle, placement=placement, t=np.asarray(t, float),
             acc=np.asarray(acc_g, float), gyro=np.asarray(gyro_dps, float),
             speed=None if speed_kmh is None else np.asarray(speed_kmh, float), speed_source=speed_source,
             has_gyro=True, distance_km=None, distance_source="unknown", label_at=None, notes=[])
    r.update(extra)
    return r


def _track_km(t, speed_kmh) -> float:
    return float(np.trapezoid(speed_kmh, t) / 3600.0)


def _haversine_km(lat, lon) -> float:
    lat, lon = np.radians(lat), np.radians(lon)
    a = np.sin(np.diff(lat) / 2) ** 2 + np.cos(lat[:-1]) * np.cos(lat[1:]) * np.sin(np.diff(lon) / 2) ** 2
    return float(np.sum(2 * 6371.0 * np.arcsin(np.sqrt(a))))


def convert_budidarma(src: dict) -> list[dict]:
    recs = []
    for rel in src["files"]:
        rows = list(csv.reader(open(local_path(src, rel), newline="")))
        rows = [r for r in rows if len(r) >= 21 and r[0].strip()]
        num = np.array([[float(r[i]) for i in (0, 1, 2, 3, 4, 5, 15, 16, 17, 18)] for r in rows])
        cls = np.array([int(float(r[20])) for r in rows])
        t = num[:, 9] / 1000.0  # 'timestep' column: milliseconds
        keep = np.concatenate([[True], np.diff(t) > 0])  # drop repeated / backwards time stamps
        num, cls, t = num[keep], cls[keep], t[keep]
        lower = rel.lower()
        stem_words = Path(rel).stem.split(" ")
        phone = next((p for key, p in BUDI_PHONES if key in lower), "unknown")
        walking = "human movement" in lower
        slot = stem_words[1] if len(stem_words) > 1 and stem_words[1] in BUDI_SLOTS else None
        placement = "carried while walking" if walking else BUDI_SLOTS.get(slot, "not stated")
        speed = num[:, 8] * MS_TO_KMH
        fix = np.concatenate([[True], np.any(np.diff(num[:, 6:8], axis=0) != 0, axis=1)])  # new GPS fixes
        lat, lon = num[fix, 6], num[fix, 7]
        ok = (np.abs(lat) > 0.1) & (np.abs(lon) > 0.1)
        rec = _rec(src, Path(rel).stem, "walking (not riding)" if walking else "motorcycle",
                   placement, t, num[:, 0:3] / G, num[:, 3:6] * RAD2DEG, speed, "GPS (phone)",
                   phone=phone, slot=slot, session=stem_words[0])
        if "zen2" in lower:
            rec["notes"].append(BUDI_ZEN2_NOTE)
        rec["distance_km"] = _track_km(t, speed)
        rec["distance_source"] = "GPS speed integrated"
        rec["gps_track_km"] = _haversine_km(lat[ok], lon[ok]) if ok.sum() > 1 else None
        rec["label_at"] = _label_lookup(t, np.array([BUDI_CLASSES.get(c, str(c)) for c in cls]))
        recs.append(rec)
    return recs


def _label_lookup(t, labels):
    """Label at time ts: the ground-truth class at the peak, plus every class within +-1 s."""
    def at(ts):
        i = int(np.clip(np.searchsorted(t, ts), 0, len(t) - 1))
        near = sorted(set(labels[(t >= ts - 1) & (t <= ts + 1)]))
        return {"label": str(labels[i]), "labels_within_1s": [str(x) for x in near]}
    return at


def convert_witulska(src: dict) -> list[dict]:
    ev = list(csv.DictReader(open(local_path(src, "documentation/events.csv"), newline="")))
    recs = []
    for i in range(5, 10):
        rows = list(csv.DictReader(open(local_path(src, f"data/processed/measurement_0{i}.csv"), newline="")))
        t = np.array([float(r["time_s"]) for r in rows])
        last = np.concatenate([np.diff(t) > 0, [True]])  # same time stamp twice: keep the later row
        rows = [r for r, k in zip(rows, last) if k]
        t = t[last]
        acc = np.array([[float(r[f"gforce_{a}"]) for a in "xyz"] for r in rows])
        has_gyro = "ang_vel_x" in rows[0]
        gyro = (np.array([[float(r[f"ang_vel_{a}"]) for a in "xyz"] for r in rows]) * RAD2DEG
                if has_gyro else np.zeros_like(acc))
        evs = [e for e in ev if int(e["measurement_id"]) == i]
        names = np.array(["(before first labelled event)"] * len(t), dtype=object)
        for e in evs:
            names[(t >= float(e["start_s"])) & (t < float(e["stop_s"]))] = e["name"]
        moto = i in WITULSKA_SPEED
        speed, src_note = None, "none (not recorded)"
        if moto:
            speed = np.full(len(t), float(WITULSKA_SLOW_KMH))
            u_turn = [float(e["start_s"]) for e in evs if e["name"] == "U-turn maneuver"][0]
            for e in evs:
                if e["name"].startswith("driving along"):
                    m = (t >= float(e["start_s"])) & (t < float(e["stop_s"]))
                    speed[m] = WITULSKA_SPEED[i][0] if float(e["start_s"]) < u_turn else WITULSKA_SPEED[i][1]
            src_note = (f"APPROXIMATE: documented cruise speeds {WITULSKA_SPEED[i][0]} / {WITULSKA_SPEED[i][1]} km/h "
                        f"on the stone/asphalt segments; {WITULSKA_SLOW_KMH} km/h ASSUMED in the car park and U-turn")
        rec = _rec(src, f"measurement_0{i}", "motorcycle" if moto else "car", "not stated", t, acc, gyro, speed,
                   src_note, has_gyro=has_gyro)
        if moto:
            rec["distance_km"], rec["distance_source"] = _track_km(t, speed), "approximate (documented speeds)"
        rec["label_at"] = (lambda nm, tt: (lambda ts: {"label": str(nm[int(np.clip(np.searchsorted(tt, ts), 0,
                                                                                   len(tt) - 1))])}))(names, t)
        if not has_gyro:
            rec["notes"].append("no gyroscope in this recording: gyro set to 0 (not like a real phone); "
                                "kept out of the headline totals")
        recs.append(rec)
    return recs


def _vertical_axis(gyro_dps: np.ndarray, fs: float) -> tuple[np.ndarray, float]:
    """Unit vector of the axis the vehicle turns about (= vertical for a car), from the 1 s smoothed gyro."""
    k = max(1, int(round(fs)))
    sm = np.cumsum(np.vstack([np.zeros((1, 3)), gyro_dps]), axis=0)
    sm = (sm[k:] - sm[:-k]) / k
    w, v = np.linalg.eigh(np.cov(sm.T))
    return v[:, -1], float(w[-1] / w.sum())


def convert_warstad11(src: dict) -> list[dict]:
    labels = list(csv.DictReader(open(local_path(src, "labels.csv"), newline="")))
    recs = []
    for i in range(1, 7):
        d = np.genfromtxt(local_path(src, f"drives/drive_0{i}/sensor.csv"), delimiter=",", names=True)
        t = d["seconds_elapsed"]
        user = np.stack([d[f"accel_{a}"] for a in "xyz"], 1) / G
        gyro = np.stack([d[f"gyro_{a}"] for a in "xyz"], 1) * RAD2DEG
        fs = 1.0 / np.median(np.diff(t))
        up, share = _vertical_axis(gyro, fs)
        cand = [user + up, user - up]
        peaks = [float(np.linalg.norm(c, axis=1).max()) for c in cand]
        acc = cand[int(np.argmax(peaks))]
        lab = [(float(x["t_center_s"]), x["label"]) for x in labels if x["drive_id"] == f"drive_0{i}"]

        def label_at(ts, lab=lab):
            near = [(abs(tc - ts), l) for tc, l in lab if abs(tc - ts) <= 2.0]
            return {"label": min(near)[1] if near else "no labelled clip within 2 s"}

        rec = _rec(src, f"drive_0{i}", "car", "windshield mount", t, acc, gyro, None, "none (removed by publisher)",
                   label_at=label_at, gravity_axis_variance_share=round(share, 3),
                   max_user_acc_g=round(float(np.linalg.norm(user, axis=1).max()), 3),
                   peak_with_gravity_g=[round(p, 3) for p in peaks])
        rec["notes"].append("gravity added back along the gyro turn axis, worst-case sign; |acc| <= 1 g + "
                            f"max user acceleration ({rec['max_user_acc_g']} g)")
        recs.append(rec)
    return recs


def convert_comma2k19(src: dict) -> list[dict]:
    ld = lambda rel: np.load(local_path(src, rel), allow_pickle=False)
    at, av = ld("IMU/accelerometer/t"), ld("IMU/accelerometer/value")
    gt, gv = ld("IMU/gyro/t"), ld("IMU/gyro/value")
    st, sv = ld("CAN/speed/t"), ld("CAN/speed/value").reshape(-1)
    gyro = np.stack([np.interp(at, gt, gv[:, k]) for k in range(3)], 1) * RAD2DEG
    speed = np.interp(at, st, sv) * MS_TO_KMH
    rec = _rec(src, "Example_1 segment 40", "car", "windshield mount (EON)", at - at[0], av / G, gyro, speed,
               "CAN bus (car)")
    rec["distance_km"], rec["distance_source"] = _track_km(at - at[0], speed), "CAN speed integrated"
    return [rec]


def convert_jair_jr(src: dict) -> list[dict]:
    recs = []
    for trip in (16, 17, 20, 21):
        def read(fname):
            rows = list(csv.DictReader(open(local_path(src, f"{trip}/{fname}"), newline="")))
            t = np.array([int(r["uptimeNanos"]) for r in rows], dtype=np.int64)
            v = np.array([[float(r[a]) for a in "xyz"] for r in rows])
            o = np.argsort(t, kind="stable")
            t, v = t[o], v[o]
            keep = np.concatenate([[True], np.diff(t) > 0])
            return t[keep], v[keep]
        ta, va = read("acelerometro_terra.csv")
        tg, vg = read("giroscopio_terra.csv")
        t = (ta - ta[0]) / 1e9
        gyro = np.stack([np.interp(ta, tg, vg[:, k]) for k in range(3)], 1) * RAD2DEG
        gt = [r for r in csv.reader(open(local_path(src, f"{trip}/groundTruth.csv"), newline=""))][1:]
        evs = [(float(r[1]), float(r[2]), r[0].strip()) for r in gt if len(r) >= 3]
        # groundTruth times count from the start of the trip; the trip starts at firstCollectionUptimeNanos,
        # which is within a few ms of the first accelerometer sample.

        def label_at(ts, evs=evs):
            hit = [e for s, f, e in evs if s - 1 <= ts <= f + 1]
            return {"label": hit[0] if hit else "no labelled manoeuvre"}

        rec = _rec(src, f"trip_{trip}", "car", "windshield mount", t, va / G, gyro, None, "none (not recorded)",
                   label_at=label_at)
        rec["notes"].append("earth-frame data: the tilt-change feature is ~0 by construction")
        recs.append(rec)
    return recs


CONVERTERS = {"budidarma_moto": convert_budidarma, "witulska": convert_witulska, "warstad11": convert_warstad11,
              "comma2k19": convert_comma2k19, "jair_jr": convert_jair_jr}


# ----------------------------------------------------------------------------------------------------
# Our pipeline: write our CSV format, load it with load_csv.load, run classify_csv.events
# ----------------------------------------------------------------------------------------------------
def segments(rec: dict) -> list[tuple[int, int]]:
    """Index ranges without gaps longer than GAP_S (load_csv would otherwise interpolate across a gap)."""
    cut = np.flatnonzero(np.diff(rec["t"]) > GAP_S) + 1
    bounds = np.concatenate([[0], cut, [len(rec["t"])]])
    return [(int(a), int(b)) for a, b in zip(bounds[:-1], bounds[1:]) if rec["t"][b - 1] - rec["t"][a] >= 1.0]


def write_csv(rec: dict, lo: int, hi: int, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    cols = [rec["t"][lo:hi, None] - rec["t"][lo], rec["acc"][lo:hi], rec["gyro"][lo:hi]]
    header = "t,ax,ay,az,gx,gy,gz"
    if rec["speed"] is not None:
        cols.append(rec["speed"][lo:hi, None])
        header += ",speed"
    with open(path, "w") as f:
        f.write(f"# REAL recording converted by ridesaathi.crash.real_check from {rec['dataset']} / {rec['name']}\n")
        f.write(f"# acc in g (gravity included), gyro in deg/s, speed in km/h ({rec['speed_source']})\n")
        np.savetxt(f, np.hstack(cols), delimiter=",", fmt="%.5f", header=header, comments="")
    return path


def window(trace: dict, t_s: float) -> dict:
    """The 8 s window classify_csv.events gives the model for a hit at t_s."""
    p = int(round(t_s * FS))
    n = len(trace["acc"])
    lo, hi = max(0, p - int(PRE_S * FS)), min(n, p + int(POST_S * FS))
    w = {k: trace[k][lo:hi] for k in ("acc", "gyro", "speed")}
    w.update(fs=FS, label="unknown")
    return w


def run_recording(rec: dict, models: dict, threshold: dict) -> tuple[dict, list[dict]]:
    hits, dur, n_rows = [], 0.0, 0
    for k, (lo, hi) in enumerate(segments(rec)):
        csv_path = CONVERTED / rec["dataset"] / f"{rec['name'].replace(' ', '_')}_seg{k}.csv"
        write_csv(rec, lo, hi, csv_path)
        trace = load(csv_path)  # the same loader a user's own recording goes through
        dur += len(trace["acc"]) / FS
        n_rows += hi - lo
        ev_main = events(trace, models[MAIN])  # the phone's whole-ride pipeline
        probs = {name: [e["crash_prob"] for e in events(trace, m)] if name != MAIN else None
                 for name, m in models.items()}
        for j, e in enumerate(ev_main):
            x = extract(window(trace, e["t_s"]))
            f = dict(zip(FEATURE_NAMES, [round(float(v), 3) for v in x]))
            t_abs = float(rec["t"][lo] + e["t_s"])
            src_t = rec["t"][(rec["t"] >= t_abs - PRE_S) & (rec["t"] <= t_abs + POST_S)]
            gap = float(np.diff(src_t).max()) if len(src_t) > 1 else None  # interpolated stretch in the window
            hit = dict(dataset=rec["dataset"], recording=rec["name"], segment=k, t_s=round(t_abs, 2),
                       peak_g=e["peak_g"], crash_prob=e["crash_prob"],
                       false_alarm=bool(e["crash_prob"] >= threshold[MAIN]),
                       rule_baseline_alarm=bool(crash_model.rule_baseline(x)), features=f, _x=[float(v) for v in x],
                       _xf=[float(v) for v in extract_at(window(trace, e["t_s"]), FAST_DELAY)],
                       max_sample_gap_in_window_s=None if gap is None else round(gap, 3))
            for name in models:
                if name != MAIN:
                    hit[f"crash_prob_{name}"] = probs[name][j]
                    hit[f"false_alarm_{name}"] = bool(probs[name][j] >= threshold[name])
            if rec["label_at"] is not None:
                hit.update(rec["label_at"](t_abs))
            hits.append(hit)
    hours = dur / 3600.0
    g_dir = rec["acc"].mean(axis=0)
    summary = dict(dataset=rec["dataset"], recording=rec["name"], vehicle=rec["vehicle"], placement=rec["placement"],
                   phone=rec.get("phone"), slot=rec.get("slot"), session=rec.get("session"),
                   mean_gravity_direction=[round(float(v), 2) for v in g_dir / (np.linalg.norm(g_dir) + 1e-12)],
                   median_sample_rate_hz=round(float(1 / np.median(np.diff(rec["t"]))), 1),
                   has_gyro=rec["has_gyro"],
                   speed_source=rec["speed_source"], hours=round(hours, 4),
                   distance_km=None if rec["distance_km"] is None else round(rec["distance_km"], 2),
                   distance_source=rec["distance_source"], n_segments=len(segments(rec)),
                   max_acc_g=round(float(np.linalg.norm(rec["acc"], axis=1).max()), 2), n_hits=len(hits),
                   n_false_alarms=sum(h["false_alarm"] for h in hits),
                   n_rule_alarms=sum(h["rule_baseline_alarm"] for h in hits), notes=rec["notes"])
    for name in models:
        if name != MAIN:
            summary[f"n_false_alarms_{name}"] = sum(h[f"false_alarm_{name}"] for h in hits)
    for key in ("gps_track_km", "gravity_axis_variance_share", "max_user_acc_g", "peak_with_gravity_g"):
        if key in rec:
            summary[key] = None if rec[key] is None else (round(rec[key], 2) if isinstance(rec[key], float) else rec[key])
    return summary, hits


# ----------------------------------------------------------------------------------------------------
# Statistics
# ----------------------------------------------------------------------------------------------------
def poisson_ci(k: int, exposure: float, conf: float = 0.95) -> list[float] | None:
    """Exact (Garwood) interval for a rate: k events in `exposure` units."""
    if not exposure:
        return None
    from scipy.stats import chi2
    a = 1 - conf
    lo = 0.0 if k == 0 else chi2.ppf(a / 2, 2 * k) / 2
    hi = chi2.ppf(1 - a / 2, 2 * k + 2) / 2
    return [round(lo / exposure, 3), round(hi / exposure, 3)]


def wilson(k: int, n: int) -> list[float] | None:
    return None if n == 0 else [round(v, 3) for v in crash_model.wilson_interval(k, n)]


def group_stats(name: str, recs: list[dict], hits: list[dict], model_names) -> dict:
    hours = sum(r["hours"] for r in recs)
    km_known = [r for r in recs if r["distance_km"] is not None]
    km = sum(r["distance_km"] for r in km_known)
    km_hours = sum(r["hours"] for r in km_known)
    keys = {(r["dataset"], r["recording"]) for r in recs}
    hs = [h for h in hits if (h["dataset"], h["recording"]) in keys]
    hs_km = [h for h in hs if (h["dataset"], h["recording"]) in {(r["dataset"], r["recording"]) for r in km_known}]
    fa = sum(h["false_alarm"] for h in hs)
    fa_km = sum(h["false_alarm"] for h in hs_km)
    per_km = km >= MIN_KM_FOR_RATE
    handling = [h for h in hs if h.get("label") == "human movement"]
    out = dict(group=name, recordings=len(recs), hours=round(hours, 3),
               km=round(km, 1) if km_known else None,
               km_note=None if len(km_known) == len(recs) else f"distance known for {km_hours:.2f} of {hours:.2f} h",
               hits_above_2p5g=len(hs), hits_per_hour=round(len(hs) / hours, 2) if hours else None,
               false_alarms=fa, false_alarms_per_hour=round(fa / hours, 3) if hours else None,
               false_alarms_per_hour_ci95=poisson_ci(fa, hours),
               false_alarms_per_100km=round(100 * fa_km / km, 2) if per_km else None,
               false_alarms_per_100km_ci95=poisson_ci(fa_km, km / 100) if per_km else None,
               share_of_hits_flagged=round(fa / len(hs), 4) if hs else None,
               share_of_hits_flagged_ci95=wilson(fa, len(hs)),
               max_crash_prob=max((h["crash_prob"] for h in hs), default=None),
               false_alarms_while_phone_handled=sum(h["false_alarm"] for h in handling) if handling else 0,
               rule_baseline_alarms=sum(h["rule_baseline_alarm"] for h in hs))
    vc, es = sum(h.get("voice_check", False) for h in hs), sum(h.get("early_start", False) for h in hs)
    out.update(early_starts=es, voice_checks_started=vc,
               voice_checks_per_hour=round(vc / hours, 3) if hours else None,
               voice_checks_per_hour_ci95=poisson_ci(vc, hours))
    for m in model_names:
        if m != MAIN:
            k = sum(h[f"false_alarm_{m}"] for h in hs)
            out[f"false_alarms_{m}"] = k
            out[f"false_alarms_per_hour_{m}"] = round(k / hours, 3) if hours else None
            v = sum(h.get(f"voice_check_{m}", False) for h in hs)
            out[f"voice_checks_started_{m}"] = v
            out[f"voice_checks_per_hour_{m}"] = round(v / hours, 3) if hours else None
    return out


# ----------------------------------------------------------------------------------------------------
# Model
# ----------------------------------------------------------------------------------------------------
def current_model(retrain: bool = False):
    """outputs/crash_model.joblib if it was trained with the recipe now in model.py, else train one now."""
    f = crash_model.OUT / "crash_model.joblib"
    forest = getattr(crash_model, "FOREST", None)
    if f.exists() and not retrain:
        clf = joblib.load(f)
        same = getattr(clf, "n_features_in_", None) == len(FEATURE_NAMES) and (
            forest is None or all(clf.get_params().get(k) == v for k, v in forest.items()))
        if same:
            return clf, {"source": "outputs/crash_model.joblib", "file_modified": time.strftime(
                "%Y-%m-%d %H:%M", time.localtime(f.stat().st_mtime)), "matches_recipe_in_model_py": True}
    t0 = time.time()
    clf = crash_model.train()
    return clf, {"source": "trained now with model.train() (saved joblib missing or from an older recipe)",
                 "train_seconds": round(time.time() - t0, 1), "matches_recipe_in_model_py": True}


# ----------------------------------------------------------------------------------------------------
# Optional what-if: add real negatives to training (NOT used by the shipped model)
# ----------------------------------------------------------------------------------------------------
def write_negatives(hits: list[dict], recs: list[dict], path: Path = ROOT / NEG_REL) -> Path:
    """Features of every hit above 2.5 g in the Indonesian motorcycle set (no crash in any of them).

    Only the model features of each 8 s window are written (as the full model and the fast lane see them),
    never the raw recordings. model.py and export_app.train_fast add these rows to training as 'no crash';
    real_check scores them leave-one-session-out."""
    sess = {(r["dataset"], r["recording"]): r["session"] for r in recs}
    rows = [h for h in hits if h["dataset"] == HELD_OUT_DATASET]
    if not rows:
        raise SystemExit("no budidarma_moto hits: run without --only, or include budidarma_moto")
    cols = ["session", "recording", "t_s", "road_label"] + FEATURE_NAMES + [f"fast_{k}" for k in FEATURE_NAMES]
    lines = ["# Features of real motorcycle hits above 2.5 g, none of them a crash (label 0 for training).",
             "# Source: Setiawan et al. 2022 recordings, github.com/budidarma/motorcycle-road-anomaly "
             "(pinned commit in real_check.py SOURCES; no licence file there, cite the paper).",
             "# Written by: python -m ridesaathi.crash.real_check --write-negatives. Raw recordings not included.",
             f"# fast_* columns: the same features as the fast lane sees them, {FAST_DELAY} s after the peak.",
             ",".join(cols)]
    for h in sorted(rows, key=lambda h: (h["recording"], h["t_s"])):
        lab = str(h.get("label", "")).replace(",", ";")
        vals = [sess[(h["dataset"], h["recording"])], h["recording"].replace(",", ";"), f"{h['t_s']:.2f}", lab]
        lines.append(",".join(vals + [repr(v) for v in h["_x"] + h["_xf"]]))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n")
    print(f"  wrote {len(rows)} no-crash windows to {path.relative_to(ROOT)}")
    return path


def score_held_out(hits: list[dict], recs: list[dict], threshold: float, compare, fast_threshold: float,
                   sim_traces) -> dict:
    """v3 trains on the Indonesian hits, so scoring them with the shipped model would be marking its own homework.
    Each Indonesian session (all four phones together) is scored instead by a model trained with the v3 recipe
    minus that session's windows. Writes crash_prob / false_alarm on those hits in place (the shipped model's own
    score is kept as crash_prob_in_training) and returns the per-session table."""
    from .simulate import make_dataset

    sess = {(r["dataset"], r["recording"]): r["session"] for r in recs if r["dataset"] == HELD_OUT_DATASET}
    moto = [h for h in hits if h["dataset"] == HELD_OUT_DATASET]
    if not moto:
        return {}
    from .. import export_app
    Xs, ys, _ = crash_model.to_xy(sim_traces)
    val = make_dataset(**crash_model.VALIDATION)
    Xv, yv, _ = crash_model.to_xy(val)
    trig_v = np.array([np.linalg.norm(t["acc"], axis=1).max() > TRIGGER_G for t in val])
    rows = []
    for s in sorted({sess[(h["dataset"], h["recording"])] for h in moto}):
        Xr, _ = crash_model.load_real_negatives(exclude_sessions={s})
        clf = crash_model.fit_forest(np.vstack([Xs, Xr]), np.concatenate([ys, np.zeros(len(Xr), dtype=ys.dtype)]))
        fclf = export_app.train_fast(exclude_sessions={s}, traces=sim_traces)
        mine = [h for h in moto if sess[(h["dataset"], h["recording"])] == s]
        p = clf.predict_proba(np.array([h["_x"] for h in mine]))[:, 1]
        pf = fclf.predict_proba(np.array([h["_xf"] for h in mine], dtype=np.float32))[:, 1]
        for h, v, vf in zip(mine, p, pf):
            h["crash_prob_in_training"], h["crash_prob"] = h["crash_prob"], round(float(v), 4)
            h["false_alarm"] = bool(v >= threshold)
            h["fast_prob_in_training"], h["fast_prob"] = h["fast_prob"], round(float(vf), 4)
            h["early_start"] = bool(vf >= fast_threshold)
            h["scored_by"] = f"v3 recipe without session {s}"
        pv = clf.predict_proba(Xv)[:, 1]
        row = dict(held_out_session=s, hits=len(mine), real_windows_in_training=int(len(Xr)),
                   false_alarms_v3_held_out=int((p >= threshold).sum()),
                   early_starts_v3_held_out=int((pf >= fast_threshold).sum()),
                   voice_checks_v3_held_out=int(((p >= threshold) | (pf >= fast_threshold)).sum()),
                   simulated_validation_crash_recall=round(float((((pv >= threshold) & trig_v)[yv == 1]).mean()), 4))
        for name in compare:
            row[f"false_alarms_{name}"] = sum(h[f"false_alarm_{name}"] for h in mine)
            row[f"voice_checks_{name}"] = sum(h[f"false_alarm_{name}"] or h.get(f"early_start_{name}", False)
                                              for h in mine)
        rows.append(row)
    for r in recs:
        if r["dataset"] == HELD_OUT_DATASET:
            r["n_false_alarms"] = sum(h["false_alarm"] for h in moto if h["recording"] == r["recording"])
    return dict(
        what="Indonesian rides scored by a model that never saw that session (leave one session out; a session's "
             "four phones are held out together). Poland and the car drives are not in v3's training at all.",
        threshold=threshold, fast_threshold=fast_threshold, by_session=rows,
        total_hits=sum(r["hits"] for r in rows),
        **{f"total_{k}": sum(r[k] for r in rows) for k in rows[0] if k.startswith(("false_alarms_", "early_starts_",
                                                                                   "voice_checks_"))},
        caveat="One rider, one city, one bike. Recall is measured on SIMULATED crashes only: no real two-wheeler "
               "crash recording was available.")


# ----------------------------------------------------------------------------------------------------
# Main
# ----------------------------------------------------------------------------------------------------
GROUPS = [  # (name, filter on a recording summary) - headline groups
    ("Two-wheeler, phone on the handlebar (Indonesia)",
     lambda r: r["dataset"] == "budidarma_moto" and r["vehicle"] == "motorcycle" and "handlebar" in r["placement"]),
    ("Two-wheeler, phone in the rider's shirt pocket (Indonesia)",
     lambda r: r["dataset"] == "budidarma_moto" and r["vehicle"] == "motorcycle" and "pocket" in r["placement"]),
    ("Two-wheeler, phone placement not stated (Indonesia)",
     lambda r: r["dataset"] == "budidarma_moto" and r["vehicle"] == "motorcycle"
     and r["placement"].startswith("not stated")),
    ("Two-wheeler, motorbike on asphalt and cobblestone (Poland)",
     lambda r: r["dataset"] == "witulska" and r["vehicle"] == "motorcycle" and r["has_gyro"]),
    ("Car, phone on the windshield (USA, Brazil, Poland)",
     lambda r: r["vehicle"] == "car" and r["has_gyro"]),
    ("ALL REAL RIDING AND DRIVING (above, with gyroscope)",
     lambda r: r["vehicle"] in ("motorcycle", "car") and r["has_gyro"]),
    ("ALL TWO-WHEELER RIDING (with gyroscope)",
     lambda r: r["vehicle"] == "motorcycle" and r["has_gyro"]),
    ("Not riding: walking with the phone (Indonesia)",
     lambda r: r["vehicle"] == "walking (not riding)"),
    ("Recordings without a gyroscope (gyro set to 0; not counted above)",
     lambda r: not r["has_gyro"]),
]


def main(argv=None) -> dict:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--offline", action="store_true", help="do not download; use files in data/real/raw/")
    ap.add_argument("--licensed-only", action="store_true", help="skip sources that have no licence file")
    ap.add_argument("--only", default="", help="comma-separated source ids to run (default: all)")
    ap.add_argument("--retrain", action="store_true", help="train the model now even if the saved one matches")
    ap.add_argument("--no-compare", "--no-v1", action="store_true",
                    help="skip the comparison with the previous model (v2: simulated training only)")
    ap.add_argument("--write-negatives", action="store_true",
                    help=f"write the Indonesian no-crash hit windows' features to {NEG_REL} (model.py trains on them)")
    ap.add_argument("--out", default=str(OUT_JSON))
    a = ap.parse_args(argv)
    t_start = time.time()
    RAW.mkdir(parents=True, exist_ok=True)

    srcs = [s for s in SOURCES if (not a.only or s["id"] in a.only.split(","))
            and not (a.licensed_only and s["tier"] == "no-licence-file")]
    clf, model_info = current_model(a.retrain)
    models, threshold = {MAIN: clf}, {MAIN: crash_model.THRESHOLD}
    if not a.no_compare:
        models["v2"], threshold["v2"] = crash_model.train_v2(), crash_model.THRESHOLD
    from .. import export_app
    sim_traces = crash_model.make_training_set()
    fast = {MAIN: export_app.load_fast_model()}
    if not a.no_compare:
        fast["v2"] = export_app.train_fast(real_negatives=False, traces=sim_traces)
    fast_thr = {k: export_app.pick_fast_threshold(m) for k, m in fast.items()}

    rec_summaries, all_hits, src_info = [], [], []
    for s in srcs:
        t0 = time.time()
        nbytes = download(s, a.offline)
        recs = CONVERTERS[s["id"]](s)
        for r in recs:
            summ, hits = run_recording(r, models, threshold)
            rec_summaries.append(summ)
            all_hits += hits
        info = {k: s[k] for k in ("id", "title", "vehicle", "licence", "tier", "citation", "units", "conversion")}
        info.update(url=f"https://github.com/{s['repo']}", commit=s["commit"], files=len(s["files"]),
                    bytes_downloaded_this_run=nbytes, seconds=round(time.time() - t0, 1))
        src_info.append(info)
        print(f"  {s['id']:<15} {len(recs):>3} recordings, "
              f"{sum(x['hours'] for x in rec_summaries if x['dataset'] == s['id']):6.2f} h, "
              f"{sum(1 for h in all_hits if h['dataset'] == s['id']):5d} hits above {TRIGGER_G} g  "
              f"({time.time() - t0:.0f} s)")

    if a.write_negatives:
        write_negatives(all_hits, rec_summaries)
        fast[MAIN] = export_app.load_fast_model(retrain=True)
        fast_thr[MAIN] = export_app.pick_fast_threshold(fast[MAIN])
    for h in all_hits:  # fast lane: an early "Are you okay?" 2 s after the hit, withdrawn if the full model disagrees
        for k, m in fast.items():
            pf = float(m.predict_proba(np.asarray(h["_xf"], dtype=np.float32)[None])[0, 1])
            sfx = "" if k == MAIN else f"_{k}"
            h[f"fast_prob{sfx}"] = round(pf, 4)
            h[f"early_start{sfx}"] = bool(pf >= fast_thr[k])
    held_out = score_held_out(all_hits, rec_summaries, threshold[MAIN], [m for m in models if m != MAIN],
                              fast_thr[MAIN], sim_traces)
    for h in all_hits:
        for sfx in [""] + [f"_{k}" for k in models if k != MAIN]:
            h[f"voice_check{sfx}"] = bool(h[f"false_alarm{sfx}"] or h.get(f"early_start{sfx}", False))

    groups = [group_stats(name, [r for r in rec_summaries if f(r)], all_hits, models)
              for name, f in GROUPS]
    groups = [g for g in groups if g["recordings"]]

    by_label = {}
    for h in all_hits:
        if h["dataset"] == "budidarma_moto":
            key = h.get("label", "?")
            d = by_label.setdefault(key, dict(label=key, hits=0, false_alarms=0, rule_baseline_alarms=0))
            d["hits"] += 1
            d["false_alarms"] += int(h["false_alarm"])
            d["rule_baseline_alarms"] += int(h["rule_baseline_alarm"])

    # Threshold sweep, for information only (the threshold is set on simulated validation data in model.py).
    two = {(r["dataset"], r["recording"]): r["hours"] for r in rec_summaries
           if r["vehicle"] == "motorcycle" and r["has_gyro"]}
    two_hits = [h for h in all_hits if (h["dataset"], h["recording"]) in two]
    two_h = sum(two.values())
    from .simulate import make_dataset
    val = make_dataset(**crash_model.VALIDATION)
    Xv, yv, _ = crash_model.to_xy(val)
    trig = np.array([np.linalg.norm(t["acc"], axis=1).max() > TRIGGER_G for t in val])
    pv = clf.predict_proba(Xv)[:, 1]
    sweep = []
    for th in sorted(set(SWEEP) | {threshold[MAIN]}):
        k = sum(h["crash_prob"] >= th for h in two_hits)
        sweep.append(dict(threshold=th, real_two_wheeler_false_alarms=int(k),
                          real_two_wheeler_false_alarms_per_hour=round(k / two_h, 2) if two_h else None,
                          simulated_validation_crash_recall=round(float(((pv >= th) & trig)[yv == 1].mean()), 4),
                          simulated_validation_false_alarm_rate=round(float(((pv >= th) & trig)[yv == 0].mean()), 4)))

    flagged = [h for h in all_hits if h["false_alarm"]]
    report = dict(
        what="The crash model run over REAL phone recordings of normal riding and driving. No recording contains "
             "a crash, so every hit the model flags is a false alarm.",
        warning="Real data, but small and not from India: one rider/bike in Malang (Indonesia), one motorbike in "
                "Poland, and car drives. No real two-wheeler crash was available, so crash recall on real data is "
                "NOT measured here.",
        trigger_g=TRIGGER_G, threshold=threshold, fast_lane_threshold=fast_thr, model=model_info,
        counting="false_alarms: the full model (4.5 s after the hit) would go on to the SOS countdown. early_starts: "
                 "the fast lane (2.0 s) would start the voice check early; the full model withdraws it if it "
                 "disagrees, but the rider still hears it. voice_checks_started: either of the two.",
        models_compared={MAIN: "current model (model.py v3: simulated + real Indonesian no-crash windows); "
                               "Indonesian hits scored leave-one-session-out",
                         **({"v2": "previous model: same recipe, simulated training only"} if "v2" in models else {})},
        held_out_indonesia=held_out,
        pipeline="our CSV format -> load_csv.load (100 Hz) -> classify_csv.events (8 s window per hit above "
                 "2.5 g, hits within 5 s merged) -> model probability; rule baseline from model.rule_baseline",
        licensed_only=a.licensed_only,
        sources=src_info, excluded_sources=EXCLUDED, summary=groups,
        threshold_sweep_info_only=dict(
            note="For information only, NOT used to choose the threshold. Real: two-wheeler riding hits with a "
                 "gyroscope. Simulated: the model.py validation set.", rows=sweep),
        motorcycle_hits_by_road_label=sorted(by_label.values(), key=lambda d: -d["hits"]),
        recordings=rec_summaries,
        false_alarms=flagged,
        all_hits_compact=[[h["dataset"], h["recording"], h["t_s"], h["peak_g"], h["crash_prob"],
                           h.get("label")] for h in all_hits],
        all_hits_compact_columns=["dataset", "recording", "t_s", "peak_g", "crash_prob_v3", "label"],
        speed_note="Speed matters to the model (speed before/after the hit). Indonesian motorcycle rides and "
                   "comma2k19 have real GPS/CAN speed. Witulska motorbike speeds are approximate (documented "
                   "cruise speeds, 15 km/h assumed in the car park and U-turn). Car sets without speed use 0, "
                   "which the app also sees when GPS is lost.",
        seconds=None,
    )
    for h in all_hits:
        h.pop("_x", None)
        h.pop("_xf", None)
    report["seconds"] = round(time.time() - t_start, 1)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=1, default=lambda o: o.item() if hasattr(o, "item") else str(o)))
    _print(report)
    print(f"wrote {out}")
    return report


def _print(rep: dict) -> None:
    th = rep["threshold"]
    print(f"\nRideSaathi crash model on REAL recordings (no crashes in them: every flag is a false alarm)")
    print(f"model: {rep['model']['source']}; alarm threshold {th[MAIN]}; trigger {rep['trigger_g']} g")
    hdr = (f"{'group':<62}{'hours':>7}{'km':>8}{'hits':>6}{'hits/h':>8}{'false':>7}{'per h':>7}{'per 100km':>10}"
           f"{'checks':>7}{'chk/h':>7}")
    print(hdr + ("   v2 false  v2 chk" if "v2" in th else "") + "   rule")
    for g in rep["summary"]:
        km = "-" if g["km"] is None else f"{g['km']:.1f}"
        p100 = "-" if g["false_alarms_per_100km"] is None else f"{g['false_alarms_per_100km']:.2f}"
        ph = "-" if g["false_alarms_per_hour"] is None else f"{g['false_alarms_per_hour']:.2f}"
        hph = "-" if g["hits_per_hour"] is None else f"{g['hits_per_hour']:.1f}"
        line = (f"{g['group'][:61]:<62}{g['hours']:>7.2f}{km:>8}{g['hits_above_2p5g']:>6}{hph:>8}"
                f"{g['false_alarms']:>7}{ph:>7}{p100:>10}{g['voice_checks_started']:>7}{g['voice_checks_per_hour']:>7.2f}")
        if "v2" in th:
            line += f"{g.get('false_alarms_v2', 0):>11}{g.get('voice_checks_started_v2', 0):>8}"
        print(line + f"{g['rule_baseline_alarms']:>7}")
    if rep["motorcycle_hits_by_road_label"]:
        print("\nIndonesian motorcycle hits above 2.5 g, by the dataset's road label at the peak:")
        for d in rep["motorcycle_hits_by_road_label"]:
            print(f"  {d['label']:<18} hits {d['hits']:>5}   flagged by the model {d['false_alarms']:>4}   "
                  f"by the rule {d['rule_baseline_alarms']:>4}")
    print("\nThreshold sweep (information only): real two-wheeler false alarms/h vs simulated crash recall")
    for r in rep["threshold_sweep_info_only"]["rows"]:
        print(f"  threshold {r['threshold']:.2f}: real {r['real_two_wheeler_false_alarms_per_hour']:>5}/h "
              f"({r['real_two_wheeler_false_alarms']:>3})   simulated recall {r['simulated_validation_crash_recall']:.3f}")
    ho = rep.get("held_out_indonesia")
    if ho:
        cmp = "".join(f", {n} (simulated training only) {ho[f'total_false_alarms_{n}']}" for n in th if n != MAIN)
        print(f"\nIndonesia scored leave-one-session-out: {ho['total_hits']} hits, v3 false alarms "
              f"{ho['total_false_alarms_v3_held_out']}{cmp}; voice checks started v3 {ho['total_voice_checks_v3_held_out']}"
              + "".join(f", {n} {ho[f'total_voice_checks_{n}']}" for n in th if n != MAIN)
              + f"; simulated crash recall of the fold models "
              f"{min(r['simulated_validation_crash_recall'] for r in ho['by_session']):.3f} (worst fold)")

if __name__ == "__main__":
    main()
