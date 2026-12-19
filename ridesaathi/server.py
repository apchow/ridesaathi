"""RideSaathi pilot server: serves the web app (app/) and a small JSON API.

    python -m ridesaathi.server [--host 127.0.0.1] [--port 8000] [--cert C --key K] [--inbox PATH]

Pages:  /            rider app (phone)
        /city.html   city engineer dashboard: near-miss hotspots
        /inbox.html  SOS TEST inbox (stands in for a 108 dispatcher's screen)

API (docs/dev_contracts.md):
  GET  /api/health      {"ok": true, ...}
  GET  /api/hotspots    near-miss hotspots (the app/data/hotspots.json shape), live
  POST /api/rides       {"device", "samples": [{"t", "lat", "lon", "speed_mps"}]} -> hard brakes, updated map
  POST /api/sos         {"packet_hex", "bundle", "via"} -> TEST inbox (de-duplicated on message id)
  GET  /api/sos         {"items": [...]} newest first (?limit=N)
  GET  /api/stream      server-sent events "sos", "sos_copy" and "hotspots"

The SOS inbox is a TEST inbox for the pilot. Nothing is forwarded to 108 or 112.
Every hotspot comes from simulated fleet data unless real rides are uploaded.

Python standard library only (plus this repo's own modules; numpy for hard-brake detection).
"""
from __future__ import annotations

import argparse
import collections
import copy
import gzip
import json
import math
import os
import queue
import re
import socket
import socketserver
import ssl
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from ridesaathi.relay.packet import SIZE as PACKET_SIZE
from ridesaathi.relay.packet import PacketError, SosPacket

ROOT = Path(__file__).resolve().parents[1]
APP_DIR = ROOT / "app"
DEFAULT_INBOX = ROOT / "outputs" / "sos_inbox.jsonl"

MAX_RIDE_BODY = 2 * 1024 * 1024  # bytes; about 30,000 samples
MAX_SOS_BODY = 64 * 1024
MAX_BUNDLE = 32 * 1024
MAX_SAMPLES = 36_000  # 10 hours at 1 Hz
MAX_SPEED_MPS = 120.0
PING_S = 15.0
SCORE_COALESCE_S = 0.01  # wait this long after an upload so a burst of uploads costs one re-score
GZIP_MIN = 1024
DEVICE_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")

MIME = {
    ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
    ".geojson": "application/geo+json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml; charset=utf-8",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
    ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
    ".wasm": "application/wasm", ".onnx": "application/octet-stream", ".tflite": "application/octet-stream",
    ".bin": "application/octet-stream",
    ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav",
    ".ogg": "audio/ogg", ".m4a": "audio/mp4",
    ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8",
    ".md": "text/markdown; charset=utf-8", ".xml": "application/xml; charset=utf-8",
    ".pdf": "application/pdf",
}
COMPRESSIBLE = {".html", ".htm", ".js", ".mjs", ".css", ".json", ".map", ".geojson", ".webmanifest",
                ".svg", ".txt", ".csv", ".md", ".xml"}
LONG_CACHE = {".woff2", ".woff", ".ttf", ".otf"}  # fonts never change in place


def _now_iso(t: float | None = None) -> str:
    return datetime.fromtimestamp(time.time() if t is None else t, timezone.utc).isoformat(timespec="seconds")


def _clean(obj):
    """JSON-safe copy: numpy scalars/arrays to Python, NaN/inf to None (browsers reject NaN)."""
    if isinstance(obj, dict):
        return {str(k): _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, (str, int, bool)) or obj is None:
        return obj
    if hasattr(obj, "tolist"):  # numpy scalar or array
        return _clean(obj.tolist())
    return str(obj)


def _dumps(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


# ------------------------------------------------------------------------------------------------
# Server-sent events
# ------------------------------------------------------------------------------------------------
class EventHub:
    """Fan-out of server-sent events to every connected page. Keeps the last events so a page that
    reconnects (with Last-Event-ID) gets what it missed, e.g. an SOS that arrived during a Wi-Fi blip."""

    def __init__(self, keep: int = 200):
        self._lock = threading.Lock()
        self._clients: set[queue.Queue] = set()
        self._recent: collections.deque = collections.deque(maxlen=keep)
        self._next_id = 1
        self.closed = False

    def publish(self, event: str, data) -> int:
        payload = data if isinstance(data, str) else _dumps(data).decode("utf-8")
        with self._lock:
            eid = self._next_id
            self._next_id += 1
            frame = f"id: {eid}\nevent: {event}\ndata: {payload}\n\n".encode("utf-8")
            self._recent.append((eid, frame))
            for q in self._clients:
                q.put_nowait(frame)
        return eid

    def subscribe(self, last_id: int | None = None) -> queue.Queue:
        q: queue.Queue = queue.Queue()
        with self._lock:
            if last_id is not None:
                for eid, frame in self._recent:
                    if eid > last_id:
                        q.put_nowait(frame)
            self._clients.add(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            self._clients.discard(q)

    @property
    def clients(self) -> int:
        with self._lock:
            return len(self._clients)

    def close(self) -> None:
        with self._lock:
            self.closed = True
            for q in self._clients:
                q.put_nowait(None)


# ------------------------------------------------------------------------------------------------
# SOS test inbox
# ------------------------------------------------------------------------------------------------
def _regional_hospitals() -> list:
    """The regional hospital list whose index travels in the SOS packet (SAMPLE data)."""
    try:
        from ridesaathi.routing.router import load
        return load()
    except Exception:  # missing or broken sample file: the inbox still works, without names
        return []


def _bundle_hospital(bundle: dict) -> dict | None:
    """The phone's hospital suggestion inside the bundle, whatever key the app used."""
    for key in ("hospital", "suggested_hospital", "route", "destination"):
        h = bundle.get(key)
        if isinstance(h, dict) and h.get("name"):
            return h
    if isinstance(bundle.get("hospital_name"), str):
        return {"name": bundle["hospital_name"]}
    return None


class SosInbox:
    """Append-only JSON-lines file, one line per distinct SOS (de-duplicated on message id).

    Copies of the same SOS (the victim re-advertises every second; several passing phones may relay
    it) are counted in memory and pushed to pages as "sos_copy" events, not written again."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._items: list[dict] = []
        self._by_id: dict[str, dict] = {}
        self._copies: dict[str, dict] = {}
        self._hospitals = _regional_hospitals()
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            return
        for line in self.path.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                item = json.loads(line)
                mid = item["packet"]["msg_id"]
            except (ValueError, KeyError, TypeError):
                continue
            if mid not in self._by_id:
                self._items.append(item)
                self._by_id[mid] = item

    def __len__(self) -> int:
        return len(self._items)

    def _resolve_hospital(self, pkt: SosPacket, bundle: dict) -> dict | None:
        """Hospital suggestion: from the bundle if it travelled with the SOS, else from the hospital
        index in the 32-byte packet (a Bluetooth relay carries only the packet)."""
        h = _bundle_hospital(bundle)
        if h is not None:
            return {**h, "source": "bundle"}
        idx = pkt.hospital_index
        if idx is None or not (0 <= idx < len(self._hospitals)):
            return None
        hs = self._hospitals[idx]
        out = {"hospital_id": hs.id, "name": hs.name, "trauma_level": hs.trauma_level, "ct_24x7": hs.ct_24x7,
               "neurosurgery": hs.neurosurgery, "source": "packet index (SAMPLE regional list)"}
        try:
            from ridesaathi.routing.router import eta_min
            out["eta_min"] = round(eta_min(pkt.lat, pkt.lon, hs), 1)
        except Exception:
            pass
        return out

    def receive(self, raw: bytes, bundle: dict, via: str | None) -> tuple[dict, bool]:
        """Decode and store. Raises PacketError on a bad packet. Returns (item, duplicate)."""
        pkt = SosPacket.decode(raw)
        mid = pkt.msg_id.hex()
        now = round(time.time(), 3)
        via = via if via in ("direct", "relay") else ("relay" if pkt.hops > 0 else "direct")
        with self._lock:
            if mid in self._by_id:
                c = self._copies.setdefault(mid, {"copies": 1, "vias": collections.Counter()})
                c["copies"] += 1
                c["vias"][via] += 1
                c["last_copy_at"] = now
                return self._public(self._by_id[mid]), True
            hospital = self._resolve_hospital(pkt, bundle)
            item = {
                "received_at": now,
                "received_iso": _now_iso(now),
                "via": via,
                "packet_hex": raw.hex(),
                "packet": {
                    "msg_id": mid, "t_unix": pkt.t_unix, "lat": round(pkt.lat, 6), "lon": round(pkt.lon, 6),
                    "severity": pkt.severity, "flags": raw[23], "clip_on_phone": pkt.clip_on_phone,
                    "unanswered": pkt.unanswered, "hospital_index": pkt.hospital_index, "hops": pkt.hops,
                    "battery_pct": pkt.battery_pct,
                },
                "sms_text": pkt.sms_text(hospital["name"] if hospital else None),
                "hospital": hospital,
                "bundle": bundle,
                "test_inbox": True,
            }
            line = _dumps(item) + b"\n"
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.path, "ab") as f:  # one write per SOS, flushed to disk before we answer
                f.write(line)
                f.flush()
                os.fsync(f.fileno())
            self._items.append(item)
            self._by_id[mid] = item
            return self._public(item), False

    def _public(self, item: dict) -> dict:
        c = self._copies.get(item["packet"]["msg_id"])
        out = dict(item)
        out["copies"] = c["copies"] if c else 1
        if c:
            out["copy_vias"] = dict(c["vias"])
            out["last_copy_at"] = c["last_copy_at"]
        return out

    def list(self, limit: int = 100) -> list[dict]:
        with self._lock:  # arrival order, newest first
            return [self._public(it) for it in reversed(self._items[-limit:])]


# ------------------------------------------------------------------------------------------------
# Near-miss engine (ridesaathi.nearmiss.hotspots), kept warm in memory
# ------------------------------------------------------------------------------------------------
def _empty_doc() -> dict:
    return {"generated": None, "source": "no hotspot data yet", "simulated": True,
            "summary": {"trips": 0, "km": 0, "points": 0, "hard_brakes": 0, "windows_scored": 0, "hotspots": 0},
            "baseline": {"midblock_per_1000_passes": 0, "junction_per_1000_passes": 0},
            "hotspots": [], "heat": []}


def _snapshot(m):
    """A copy of a NearMissMap whose count grids no longer change under it (they are numpy arrays that
    add_trips updates in place), so it can be scored while new rides are added to the original."""
    c = copy.copy(m)
    for k, v in vars(m).items():
        if hasattr(v, "dtype") and hasattr(v, "copy"):
            setattr(c, k, v.copy())
        elif isinstance(v, (dict, list, set)):
            setattr(c, k, copy.deepcopy(v))
    return c


def _warm_up() -> None:
    try:  # import numpy and the detector now, not on the first ride upload
        import ridesaathi.nearmiss.detect  # noqa: F401
    except Exception:
        pass


class NearMissService:
    """Holds the NearMissMap, adds uploaded rides to it incrementally and keeps the scored document
    (JSON and gzip bytes) ready, so GET /api/hotspots is a memory copy.

    Engine states: "loading" (building or loading the base map in the background), "live",
    "static" (no engine: serving app/data/hotspots.json read-only), "unavailable" (no engine and
    no static file), "error" (the engine failed; static file served if present), "off"."""

    def __init__(self, static_path: Path, hub: EventHub, factory=None, enabled: bool = True):
        self.static_path = Path(static_path)
        self.hub = hub
        self.factory = factory
        self.enabled = enabled
        self.state = "loading" if enabled else "off"
        self.error: str | None = None
        self.load_s: float | None = None
        self._settled = threading.Event()  # set once the engine is live (document published) or has given up
        self._dirty = threading.Event()  # rides were added since the last score
        self._cv = threading.Condition()
        self._added = 0  # rides added to the map
        self._scored = 0  # rides included in the latest score
        self._closed = False
        self._lock = threading.Lock()  # NearMissMap is not thread-safe
        self._map = None
        self._pending: list[tuple] = []
        self._trips_seen: set[str] = set()
        self._static_mtime = None
        self._doc: dict = _empty_doc()
        self._json = b""
        self._gz = b""
        self.version = 0
        self.rides = 0
        self.ride_hard_brakes = 0
        self.updated = time.time()
        self._load_static()

    # -- documents ----------------------------------------------------------------------------
    def _load_static(self) -> None:
        try:
            st = self.static_path.stat()
        except OSError:
            if self._map is None and self._static_mtime is not None:
                self._static_mtime = None
                self._set_doc(_empty_doc())
            elif not self._json:
                self._set_doc(_empty_doc())
            return
        if st.st_mtime_ns == self._static_mtime:
            return
        try:
            doc = json.loads(self.static_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return  # half-written file: keep what we have, try again next time
        self._static_mtime = st.st_mtime_ns
        self._set_doc(doc)

    def _set_doc(self, doc: dict) -> None:
        doc = _clean(doc)
        doc["server"] = {"engine": self.state, "rides_uploaded": self.rides,
                         "hard_brakes_uploaded": self.ride_hard_brakes, "version": self.version + 1,
                         "updated": _now_iso()}
        self._doc = doc
        self._json = _dumps(doc)
        self._gz = gzip.compress(self._json, 6)
        self.version += 1
        self.updated = time.time()

    def doc_bytes(self, gz: bool) -> bytes:
        if self._map is None:
            with self._lock:
                if self._map is None:
                    self._load_static()  # pick up a regenerated app/data/hotspots.json
        return self._gz if gz else self._json

    @property
    def hotspot_count(self) -> int:
        return len(self._doc.get("hotspots") or [])

    # -- engine -------------------------------------------------------------------------------
    def start(self) -> None:
        threading.Thread(target=_warm_up, name="warm-up", daemon=True).start()
        if not self.enabled:
            self._settled.set()
            return
        factory = self.factory
        if factory is None:
            try:
                from ridesaathi.nearmiss.hotspots import default_map as factory
            except Exception as e:  # module not written yet, or broken: serve the static file
                self.error = f"near-miss engine not available ({type(e).__name__}: {e})"
                with self._lock:
                    self.state = "static" if self._static_mtime is not None else "unavailable"
                    self._set_doc(dict(self._doc))
                self._settled.set()
                return
        threading.Thread(target=self._build, args=(factory,), name="nearmiss-build", daemon=True).start()

    def _build(self, factory) -> None:
        t0 = time.perf_counter()
        try:
            m = factory()
            with self._lock:
                for args in self._pending:
                    try:
                        m.add_trips(*args)
                        self._added += 1
                    except Exception:  # one bad upload must not keep the engine down
                        traceback.print_exc()
                self._pending.clear()
                self._map = m
                self.state = "live"
                self._set_doc(m.score())
                self._scored = self._added
                self.load_s = time.perf_counter() - t0
                self.hub.publish("hotspots", self._json.decode("utf-8"))
            threading.Thread(target=self._scorer, name="nearmiss-score", daemon=True).start()
        except Exception as e:
            self.error = f"near-miss engine failed: {type(e).__name__}: {e}"
            traceback.print_exc()
            with self._lock:
                self.state = "error"
                self._set_doc(dict(self._doc))
        finally:
            self._settled.set()

    def _scorer(self) -> None:
        """Re-score after uploads, off the request path: a ride upload answers as soon as its hard brakes
        are counted, and pages get the new map over /api/stream a few tens of milliseconds later."""
        while not self._closed:
            if not self._dirty.wait(timeout=1.0) or self._closed:
                continue
            time.sleep(SCORE_COALESCE_S)
            self._dirty.clear()
            try:
                with self._lock:  # a ~1 ms copy; uploads are not held up while the copy is scored
                    upto = self._added
                    snap = _snapshot(self._map)
                doc = snap.score()
                with self._lock:
                    self._set_doc(doc)
                    self.hub.publish("hotspots", self._json.decode("utf-8"))
            except Exception as e:
                self.error = f"re-scoring failed: {type(e).__name__}: {e}"
                traceback.print_exc()
                upto = self._added
            with self._cv:
                self._scored = upto
                self._cv.notify_all()

    def wait_scored(self, seq: int, timeout: float = 5.0) -> bool:
        """Wait until the map has been re-scored with ride number seq."""
        with self._cv:
            return self._cv.wait_for(lambda: self._scored >= seq, timeout)

    def close(self) -> None:
        self._closed = True
        self._dirty.set()

    def wait_ready(self, timeout: float) -> bool:
        """Block until the engine is live (True) or has failed / is not available (False)."""
        return self._settled.wait(timeout) and self.state == "live"

    def add_ride(self, device: str, t, lat, lon, v) -> dict:
        from ridesaathi.nearmiss.detect import hard_brakes

        t0 = t[0]
        trip = f"{device}:{t0:.3f}".rstrip("0").rstrip(".")
        trips = [trip] * len(t)
        with self._lock:
            if trip in self._trips_seen:  # the phone retried an upload we already counted
                events = hard_brakes(trips, t, lat, lon, v)
                return {"trip": trip, "events": events, "applied": False, "duplicate": True, "queued": False}
            if self._map is not None:
                events = self._map.add_trips(trips, t, lat, lon, v)  # counted only if this succeeds
                self._trips_seen.add(trip)
                self.rides += 1
                self.ride_hard_brakes += len(events)
                self._added += 1
                seq = self._added
                self._dirty.set()  # the scorer thread re-scores and pushes the new map to pages
                return {"trip": trip, "events": events, "applied": True, "duplicate": False, "queued": False,
                        "seq": seq}
            events = hard_brakes(trips, t, lat, lon, v)
            self._trips_seen.add(trip)
            self.rides += 1
            self.ride_hard_brakes += len(events)
            queued = self.state == "loading"
            if queued:  # the map is still loading: add this ride as soon as it is ready
                self._pending.append((trips, t, lat, lon, v))
            self._set_doc(dict(self._doc))
            return {"trip": trip, "events": events, "applied": False, "duplicate": False, "queued": queued}


# ------------------------------------------------------------------------------------------------
# Request validation
# ------------------------------------------------------------------------------------------------
class BadRequest(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _num(x, name: str, lo: float, hi: float) -> float:
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        raise BadRequest(f"{name} must be a number")
    x = float(x)
    if not (math.isfinite(x) and lo <= x <= hi):
        raise BadRequest(f"{name} must be between {lo:g} and {hi:g}")
    return x


def parse_ride(body) -> tuple[str, list, list, list, list]:
    """Validate a ride upload. Returns device and time-sorted t, lat, lon, speed (duplicate t dropped)."""
    if not isinstance(body, dict):
        raise BadRequest('body must be a JSON object: {"device": "...", "samples": [...]}')
    device = body.get("device")
    if not isinstance(device, str) or not DEVICE_RE.match(device):
        raise BadRequest("device must be 1-64 characters: letters, digits, '.', '_', ':' or '-'")
    samples = body.get("samples")
    if not isinstance(samples, list) or not samples:
        raise BadRequest("samples must be a non-empty list of {t, lat, lon, speed_mps}")
    if len(samples) > MAX_SAMPLES:
        raise BadRequest(f"at most {MAX_SAMPLES} samples per upload (split long rides)", 413)
    rows = []
    for i, s in enumerate(samples):
        if not isinstance(s, dict):
            raise BadRequest(f"samples[{i}] must be an object")
        rows.append((_num(s.get("t"), f"samples[{i}].t", 0, 1e11),
                     _num(s.get("lat"), f"samples[{i}].lat", -90, 90),
                     _num(s.get("lon"), f"samples[{i}].lon", -180, 180),
                     _num(s.get("speed_mps"), f"samples[{i}].speed_mps", 0, MAX_SPEED_MPS)))
    rows.sort(key=lambda r: r[0])
    t, lat, lon, v = [], [], [], []
    for r in rows:
        if t and r[0] == t[-1]:
            continue
        t.append(r[0]); lat.append(r[1]); lon.append(r[2]); v.append(r[3])
    if len(t) < 2:
        raise BadRequest("a ride needs at least 2 samples with different t")
    return device, t, lat, lon, v


def parse_sos(body) -> tuple[bytes, dict, str | None]:
    if not isinstance(body, dict):
        raise BadRequest('body must be a JSON object: {"packet_hex": "...", "bundle": {...}, "via": "direct"}')
    hx = body.get("packet_hex")
    if not isinstance(hx, str):
        raise BadRequest("packet_hex is required")
    hx = re.sub(r"[\s:]", "", hx)
    if hx.lower().startswith("0x"):
        hx = hx[2:]
    if len(hx) != PACKET_SIZE * 2 or not re.fullmatch(r"[0-9a-fA-F]+", hx):
        raise BadRequest(f"packet_hex must be {PACKET_SIZE * 2} hex characters ({PACKET_SIZE} bytes)")
    bundle = body.get("bundle") or {}
    if not isinstance(bundle, dict):
        raise BadRequest("bundle must be a JSON object")
    if len(_dumps(bundle)) > MAX_BUNDLE:
        raise BadRequest(f"bundle larger than {MAX_BUNDLE // 1024} KB", 413)
    via = body.get("via")
    return bytes.fromhex(hx), bundle, via if isinstance(via, str) else None


# ------------------------------------------------------------------------------------------------
# Static files
# ------------------------------------------------------------------------------------------------
class StaticFiles:
    """app/ only. No directory listings, no dotfiles, no '..'. Symlinks inside app/ are followed."""

    def __init__(self, root: Path):
        self.root = Path(os.path.abspath(root))
        self._gz: dict[Path, tuple[int, int, bytes]] = {}

    def resolve(self, url_path: str) -> tuple[Path | None, str | None]:
        """-> (file, None), (None, redirect_location) or (None, None) for not found."""
        path = urllib.parse.unquote(url_path)
        if "\x00" in path or "\\" in path:
            return None, None
        parts = [p for p in path.split("/") if p not in ("", ".")]
        if any(p == ".." or p.startswith(".") or ":" in p for p in parts):
            return None, None
        fs = self.root.joinpath(*parts)
        if os.path.commonpath([str(self.root), os.path.abspath(fs)]) != str(self.root):
            return None, None
        if fs.is_dir():
            if not (fs / "index.html").is_file():
                return None, None
            if not url_path.endswith("/"):
                return None, urllib.parse.quote(url_path) + "/"
            fs = fs / "index.html"
        return (fs, None) if fs.is_file() else (None, None)

    def gzipped(self, fs: Path, st: os.stat_result) -> bytes:
        hit = self._gz.get(fs)
        if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
            return hit[2]
        gz = gzip.compress(fs.read_bytes(), 6)
        self._gz[fs] = (st.st_mtime_ns, st.st_size, gz)
        return gz


# ------------------------------------------------------------------------------------------------
# HTTP
# ------------------------------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "RideSaathi/1.0"
    sys_version = ""
    timeout = 60  # idle keep-alive connections and stalled clients are dropped after this

    server: "RideSaathiServer"

    # -- plumbing -------------------------------------------------------------------------------
    def setup(self):
        super().setup()
        try:  # headers and body go out at once: no Nagle/delayed-ACK stall on keep-alive
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass

    def parse_request(self):
        self._t0 = time.perf_counter()
        self._logged = False
        return super().parse_request()

    def log_request(self, code="-", size="-"):
        pass  # one line per request is written by _log, with timing

    def log_error(self, format, *args):
        if "timed out" not in format:  # idle keep-alive connections closing is normal
            self.log_message(format, *args)

    def log_message(self, format, *args):
        if not self.server.quiet:
            sys.stderr.write(f"{time.strftime('%H:%M:%S')}  {self.client_address[0]}  {format % args}\n")

    def _log(self, code: int, nbytes: int, note: str = "") -> None:
        if self.server.quiet or self._logged:
            return
        self._logged = True
        ms = (time.perf_counter() - getattr(self, "_t0", time.perf_counter())) * 1000
        size = f"{nbytes / 1024:.1f} kB" if nbytes >= 1024 else f"{nbytes} B"
        sys.stdout.write(f"{time.strftime('%H:%M:%S')}  {self.command:<4} {self.path[:80]:<34} {code}  "
                         f"{ms:6.1f} ms  {size:>8}  {self.client_address[0]}{'  ' + note if note else ''}\n")
        sys.stdout.flush()

    def _accepts_gzip(self) -> bool:
        return "gzip" in (self.headers.get("Accept-Encoding") or "").lower()

    def _send(self, code: int, body: bytes, ctype: str, headers: dict | None = None, *,
              compressible: bool = False, note: str = "") -> None:
        hdrs = dict(headers or {})
        if compressible:
            hdrs.setdefault("Vary", "Accept-Encoding")
            if len(body) >= GZIP_MIN and self._accepts_gzip() and "Content-Encoding" not in hdrs:
                body = gzip.compress(body, 6)
                hdrs["Content-Encoding"] = "gzip"
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in hdrs.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)
        self._log(code, len(body), note)

    def _json(self, code: int, obj, headers: dict | None = None, note: str = "") -> None:
        hdrs = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", **(headers or {})}
        self._send(code, _dumps(obj), "application/json; charset=utf-8", hdrs, compressible=True, note=note)

    def _error(self, code: int, message: str, headers: dict | None = None) -> None:
        self._json(code, {"ok": False, "error": message}, headers, note=message[:60])

    def _read_json(self, limit: int):
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            self.close_connection = True
            raise BadRequest("send a Content-Length (chunked uploads are not supported)", 411)
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self.close_connection = True
            raise BadRequest("Content-Length required", 411)
        if n < 0:
            self.close_connection = True
            raise BadRequest("bad Content-Length")
        if n > limit:
            self.close_connection = True  # the body is not read; do not reuse this connection
            raise BadRequest(f"body larger than {limit // 1024} KB", 413)
        raw = self.rfile.read(n) if n else b""
        if len(raw) != n:
            self.close_connection = True
            raise BadRequest("body shorter than Content-Length")
        try:
            return json.loads(raw.decode("utf-8") or "null")
        except (UnicodeDecodeError, ValueError):
            raise BadRequest("body is not valid JSON")

    # -- methods ------------------------------------------------------------------------------
    def do_GET(self):
        self._dispatch()

    def do_HEAD(self):
        self._dispatch()

    def do_POST(self):
        self._dispatch()

    def do_PUT(self):
        self._dispatch()

    def do_DELETE(self):
        self._dispatch()

    def do_PATCH(self):
        self._dispatch()

    def do_OPTIONS(self):
        path = urllib.parse.urlsplit(self.path).path
        if path.startswith("/api/"):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Last-Event-ID")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()
            self._log(204, 0)
        else:
            self._send(204, b"", "text/plain", {"Allow": "GET, HEAD, OPTIONS"})

    ROUTES = {
        "/api/health": {"GET": "_api_health"},
        "/api/hotspots": {"GET": "_api_hotspots"},
        "/api/rides": {"POST": "_api_rides"},
        "/api/sos": {"GET": "_api_sos_list", "POST": "_api_sos"},
        "/api/stream": {"GET": "_api_stream"},
    }

    def _dispatch(self):
        try:
            split = urllib.parse.urlsplit(self.path)
            path = split.path
            if path == "/api" or path.startswith("/api/"):
                route = self.ROUTES.get(path.rstrip("/") or path)
                if route is None:
                    return self._error(404, f"no such API endpoint: {path}")
                method = "GET" if self.command == "HEAD" else self.command
                if method not in route:
                    return self._error(405, f"{self.command} not allowed on {path}",
                                       {"Allow": ", ".join(sorted(route)) + ", OPTIONS"})
                self.query = urllib.parse.parse_qs(split.query)
                return getattr(self, route[method])()
            if self.command not in ("GET", "HEAD"):
                return self._send(405, b"method not allowed\n", "text/plain; charset=utf-8",
                                  {"Allow": "GET, HEAD, OPTIONS"})
            return self._static(path)
        except BadRequest as e:
            return self._error(e.status, str(e))
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True
        except Exception:
            traceback.print_exc()
            self.close_connection = True
            try:
                self._error(500, "internal error (see server log)")
            except OSError:
                pass

    # -- API ----------------------------------------------------------------------------------
    def _api_health(self):
        nm = self.server.nearmiss
        self._json(200, {"ok": True, "service": "ridesaathi", "time": round(time.time(), 3),
                         "engine": nm.state, "engine_error": nm.error,
                         "engine_load_s": None if nm.load_s is None else round(nm.load_s, 2),
                         "hotspots": nm.hotspot_count, "rides_uploaded": nm.rides,
                         "sos_received": len(self.server.inbox), "stream_clients": self.server.hub.clients,
                         "test_inbox": True, "simulated": True})

    def _api_hotspots(self):
        gz = self._accepts_gzip()
        body = self.server.nearmiss.doc_bytes(gz)
        hdrs = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Vary": "Accept-Encoding"}
        if gz:
            hdrs["Content-Encoding"] = "gzip"
        self._send(200, body, "application/json; charset=utf-8", hdrs)

    def _api_rides(self):
        device, t, lat, lon, v = parse_ride(self._read_json(MAX_RIDE_BODY))
        nm = self.server.nearmiss
        res = nm.add_ride(device, t, lat, lon, v)
        if res.get("seq") and self.query.get("sync", ["0"])[0] not in ("0", "false", ""):
            nm.wait_scored(res["seq"])  # ?sync=1: answer with the re-scored map's hotspot count
        events = res["events"]
        out = {"ok": True, "trip": res["trip"], "samples": len(t), "hard_brakes": len(events),
               "hotspots": nm.hotspot_count, "engine": nm.state, "applied": res["applied"],
               "queued": res["queued"], "duplicate": res["duplicate"], "events": _clean(events[:50])}
        if not res["applied"] and not res["queued"] and not res["duplicate"]:
            out["note"] = "near-miss engine not running: ride checked for hard braking, not added to the map"
        self._json(200, out, note=f"{device} {len(t)} samples, {len(events)} hard brakes")

    def _api_sos(self):
        raw, bundle, via = parse_sos(self._read_json(MAX_SOS_BODY))
        try:
            item, dup = self.server.inbox.receive(raw, bundle, via)
        except PacketError as e:
            raise BadRequest(f"bad SOS packet: {e}")
        mid = item["packet"]["msg_id"]
        self.server.hub.publish("sos_copy" if dup else "sos", item)
        self._json(200, {"ok": True, "msg_id": mid, "duplicate": dup, "copies": item["copies"],
                         "test_inbox": True},
                   note=f"SOS {mid[:8]} {item['packet']['severity']}{' duplicate' if dup else ''}")

    def _api_sos_list(self):
        try:
            limit = int(self.query.get("limit", ["100"])[0])
        except ValueError:
            raise BadRequest("limit must be an integer")
        limit = max(1, min(limit, 1000))
        self._json(200, {"items": self.server.inbox.list(limit), "total": len(self.server.inbox),
                         "test_inbox": True})

    def _api_stream(self):
        hub = self.server.hub
        try:
            last = int(self.headers.get("Last-Event-ID", ""))
        except ValueError:
            last = None
        self.close_connection = True
        if self.command == "HEAD":
            return self._send(200, b"", "text/event-stream; charset=utf-8", {"Cache-Control": "no-cache"})
        q = hub.subscribe(last)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self._log(200, 0, "stream open")
            self.wfile.write(f"retry: 2000\n: connected {_now_iso()}\n\n".encode())
            while not hub.closed:
                try:
                    frame = q.get(timeout=self.server.ping_s)
                except queue.Empty:
                    frame = b": ping\n\n"
                if frame is None:
                    break
                self.wfile.write(frame)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            pass
        finally:
            hub.unsubscribe(q)

    # -- static -------------------------------------------------------------------------------
    def _static(self, path: str):
        fs, redirect = self.server.static.resolve(path)
        if redirect:
            return self._send(301, b"", "text/plain", {"Location": redirect})
        if fs is None:
            return self._send(404, b"not found\n", "text/plain; charset=utf-8", {"Cache-Control": "no-store"})
        st = fs.stat()
        ext = fs.suffix.lower()
        ctype = MIME.get(ext) or ("text/plain; charset=utf-8" if fs.name in ("LICENSE", "NOTICE", "README")
                                  else "application/octet-stream")
        etag = f'W/"{st.st_size:x}-{st.st_mtime_ns:x}"'
        hdrs = {"ETag": etag, "Accept-Ranges": "bytes",
                "Cache-Control": "public, max-age=604800" if ext in LONG_CACHE else "no-cache"}
        if ext in COMPRESSIBLE:
            hdrs["Vary"] = "Accept-Encoding"
        inm = self.headers.get("If-None-Match")
        if inm and etag in [x.strip() for x in inm.split(",")]:
            self.send_response(304)
            for k, v in hdrs.items():
                self.send_header(k, v)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return self._log(304, 0)
        rng = self.headers.get("Range")
        if rng and ext not in COMPRESSIBLE:
            return self._range(fs, st, ctype, hdrs, rng)
        if ext in COMPRESSIBLE and st.st_size >= GZIP_MIN and self._accepts_gzip():
            body = self.server.static.gzipped(fs, st)
            hdrs["Content-Encoding"] = "gzip"
            return self._send(200, body, ctype, hdrs)
        if st.st_size <= 4 * 1024 * 1024:
            return self._send(200, fs.read_bytes(), ctype, hdrs)
        self._stream_file(fs, 0, st.st_size, 200, ctype, hdrs)

    def _range(self, fs: Path, st, ctype: str, hdrs: dict, rng: str):
        m = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*", rng)
        size = st.st_size
        if not m or (m.group(1) == "" and m.group(2) == ""):
            return self._send(200, fs.read_bytes(), ctype, hdrs) if size <= 4 * 1024 * 1024 else \
                self._stream_file(fs, 0, size, 200, ctype, hdrs)
        if m.group(1) == "":
            start, end = max(0, size - int(m.group(2))), size - 1
        else:
            start = int(m.group(1))
            end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
        if start >= size or start > end:
            return self._send(416, b"", "text/plain", {"Content-Range": f"bytes */{size}"})
        hdrs["Content-Range"] = f"bytes {start}-{end}/{size}"
        self._stream_file(fs, start, end - start + 1, 206, ctype, hdrs)

    def _stream_file(self, fs: Path, start: int, length: int, code: int, ctype: str, hdrs: dict):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in hdrs.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            with open(fs, "rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    chunk = f.read(min(256 * 1024, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        self._log(code, length)


class RideSaathiServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False  # do not wait for open event streams on shutdown
    allow_reuse_address = True

    def __init__(self, addr, *, app_dir: Path = APP_DIR, inbox: Path = DEFAULT_INBOX,
                 ssl_context: ssl.SSLContext | None = None, engine: bool = True, map_factory=None,
                 quiet: bool = False, ping_s: float = PING_S):
        self.quiet = quiet
        self.ping_s = ping_s
        self.ssl_context = ssl_context
        self.app_dir = Path(app_dir)
        self.static = StaticFiles(self.app_dir)
        self.hub = EventHub()
        self.inbox = SosInbox(inbox)
        self.nearmiss = NearMissService(self.app_dir / "data" / "hotspots.json", self.hub,
                                        factory=map_factory, enabled=engine)
        family = socket.AF_INET6 if ":" in addr[0] else socket.AF_INET
        self.address_family = family
        super().__init__(addr, Handler)
        self._thread: threading.Thread | None = None

    def server_bind(self):
        if self.address_family == socket.AF_INET6:
            try:  # "::" serves IPv4 too
                self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
            except (OSError, AttributeError):
                pass
        socketserver.TCPServer.server_bind(self)  # skips HTTPServer's reverse DNS lookup (can take seconds)
        self.server_name, self.server_port = self.server_address[:2]

    def finish_request(self, request, client_address):
        if self.ssl_context is None:
            return self.RequestHandlerClass(request, client_address, self)
        try:  # TLS handshake here, in the connection's own thread, never in the accept loop
            request.settimeout(10)
            request = self.ssl_context.wrap_socket(request, server_side=True)
        except (ssl.SSLError, OSError) as e:
            if not self.quiet:
                sys.stderr.write(f"{time.strftime('%H:%M:%S')}  TLS handshake failed from "
                                 f"{client_address[0]}: {getattr(e, 'reason', None) or e}\n")
            try:
                request.close()
            except OSError:
                pass
            return
        try:
            self.RequestHandlerClass(request, client_address, self)
        finally:
            try:
                request.close()
            except OSError:
                pass

    @property
    def port(self) -> int:
        return self.server_address[1]

    def url(self, host: str | None = None) -> str:
        scheme = "https" if self.ssl_context else "http"
        h = host or self.server_address[0]
        if ":" in h:
            h = f"[{h}]"
        return f"{scheme}://{h}:{self.port}"

    def start(self) -> "RideSaathiServer":
        """Start the near-miss engine and serve in a background thread (for tests and --bench)."""
        self.nearmiss.start()
        self._thread = threading.Thread(target=self.serve_forever, kwargs={"poll_interval": 0.1},
                                        name="ridesaathi-server", daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self.hub.close()
        self.nearmiss.close()
        self.shutdown()
        self.server_close()


def make_server(host: str = "127.0.0.1", port: int = 0, **kw) -> RideSaathiServer:
    """RideSaathiServer bound to host:port (0 = any free port). Call .start() to run it."""
    return RideSaathiServer((host, port), **kw)


# ------------------------------------------------------------------------------------------------
# Command line
# ------------------------------------------------------------------------------------------------
def _lan_ip() -> str | None:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # UDP connect sends nothing; it only picks the outgoing interface
        ip = s.getsockname()[0]
        return None if ip.startswith("127.") else ip
    except OSError:
        return None
    finally:
        s.close()


EPILOG = """\
phones and HTTPS:
  Browsers allow motion sensors and GPS only on https:// pages (or http://localhost).
  On a laptop, http://127.0.0.1:8000 is enough. To use the rider app on a phone on the
  same Wi-Fi, serve HTTPS on all interfaces with a self-signed certificate:

    openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout key.pem -out cert.pem \\
      -subj "/CN=ridesaathi.local" -addext "subjectAltName=IP:192.168.1.23"
    python -m ridesaathi.server --host 0.0.0.0 --cert cert.pem --key key.pem

  (use your laptop's LAN address in subjectAltName), then open https://192.168.1.23:8000
  on the phone and accept the certificate warning once. Keep the key out of git.

other modes:
  python -m ridesaathi.server --bench            measure API latency (p50/p95) and exit
  python -m ridesaathi.server --send-test-sos    post one sample SOS to a running server

The SOS inbox is a TEST inbox: nothing is sent to 108 or 112.
"""


def _sample_packet(seed: int | None = None, hops: int = 0) -> tuple[bytes, dict]:
    """A plausible SOS from the synthetic city, with the bundle a phone would attach (simulated)."""
    import random

    from ridesaathi.routing.router import choose, load
    rnd = random.Random(seed)
    lat = 12.9500 + rnd.uniform(-0.002, 0.018)
    lon = 79.1900 + rnd.uniform(0.0, 0.07)
    severity = rnd.choice(["high", "high", "moderate"])
    hs = load()
    pick = choose(lat, lon, severity, hs)
    idx = next((i for i, h in enumerate(hs) if h.id == pick["hospital_id"]), None)
    pkt = SosPacket.new(time.time() - rnd.uniform(5, 40) - hops * 600, lat, lon, severity,
                        hospital_index=idx, hops=hops, battery_pct=rnd.randint(18, 92))
    bundle = {"simulated": True, "source": "ridesaathi.server --send-test-sos",
              "crash": {"probability": round(rnd.uniform(0.9, 1.0), 3), "severity": severity,
                        "peak_g": round(rnd.uniform(5.5, 9.0), 1)},
              "hospital": pick, "clip": {"seconds": 10, "on_phone": True}}
    return pkt.encode(), bundle


def _send_test_sos(url: str) -> int:
    import urllib.request
    raw, bundle = _sample_packet()
    body = _dumps({"packet_hex": raw.hex(), "bundle": bundle, "via": "direct"})
    req = urllib.request.Request(url.rstrip("/") + "/api/sos", data=body, method="POST",
                                 headers={"Content-Type": "application/json"})
    ctx = ssl._create_unverified_context() if url.startswith("https") else None  # self-signed pilot cert
    try:
        with urllib.request.urlopen(req, timeout=5, context=ctx) as r:
            print(r.read().decode())
        return 0
    except OSError as e:
        print(f"could not reach {url}: {e}\nStart the server first: python -m ridesaathi.server", file=sys.stderr)
        return 1


def _pct(xs: list[float], p: float) -> float:
    xs = sorted(xs)
    k = (len(xs) - 1) * p
    lo, hi = math.floor(k), math.ceil(k)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)


def _bench(n: int) -> int:
    """API latency on this machine: one keep-alive client, sequential requests."""
    import http.client

    tmp = tempfile.TemporaryDirectory(prefix="ridesaathi-bench-")
    srv = make_server(inbox=Path(tmp.name) / "inbox.jsonl", quiet=True).start()
    print(f"server on {srv.url()}, waiting for the near-miss engine ...", flush=True)
    ready = srv.nearmiss.wait_ready(300)
    print(f"engine: {srv.nearmiss.state}"
          + (f" (ready in {srv.nearmiss.load_s:.1f} s)" if srv.nearmiss.load_s else "")
          + (f", {srv.nearmiss.error}" if srv.nearmiss.error else ""), flush=True)
    conn = http.client.HTTPConnection("127.0.0.1", srv.port)

    def timed(method, path, body=None, headers=None):
        t0 = time.perf_counter()
        conn.request(method, path, body=body, headers=headers or {})
        r = conn.getresponse()
        data = r.read()
        dt = (time.perf_counter() - t0) * 1000
        if r.status != 200:
            raise RuntimeError(f"{method} {path}: {r.status} {data[:200]!r}")
        return dt, data

    results = {}
    for _ in range(20):  # warm up
        timed("GET", "/api/health")
    results["GET /api/health"] = [timed("GET", "/api/health")[0] for _ in range(n)]
    results["GET /api/hotspots (gzip)"] = [timed("GET", "/api/hotspots", headers={"Accept-Encoding": "gzip"})[0]
                                           for _ in range(n)]
    results["GET /api/hotspots"] = [timed("GET", "/api/hotspots")[0] for _ in range(n)]
    sos = []
    for i in range(n):
        raw, bundle = _sample_packet(seed=i)
        sos.append(_dumps({"packet_hex": raw.hex(), "bundle": bundle, "via": "direct"}))
    hdr = {"Content-Type": "application/json"}
    results["POST /api/sos (new, fsync)"] = [timed("POST", "/api/sos", b, hdr)[0] for b in sos]
    results["POST /api/sos (duplicate)"] = [timed("POST", "/api/sos", b, hdr)[0] for b in sos]

    # SOS -> page: time from POST to the event arriving on an open /api/stream
    stream = socket.create_connection(("127.0.0.1", srv.port))
    stream.sendall(b"GET /api/stream HTTP/1.1\r\nHost: bench\r\n\r\n")
    stream.settimeout(5)
    buf = b""
    while b"connected" not in buf:
        buf += stream.recv(4096)
    sse = []
    for i in range(min(n, 100)):
        raw, bundle = _sample_packet(seed=10_000 + i)
        body = _dumps({"packet_hex": raw.hex(), "bundle": bundle, "via": "relay"})
        t0 = time.perf_counter()
        conn.request("POST", "/api/sos", body=body, headers=hdr)
        r = conn.getresponse()
        r.read()
        buf = b""
        while b"event: sos\n" not in buf or not buf.endswith(b"\n\n"):
            buf += stream.recv(65536)
        sse.append((time.perf_counter() - t0) * 1000)
    stream.close()
    results["SOS POST -> stream event"] = sse

    if ready:
        rides = []
        for i in range(min(n, 50)):
            t = list(range(120))
            v = [9.0] * 60 + [9.0 - 3.5 * k for k in range(1, 3)] + [2.0] * 58
            ride = {"device": f"bench-{i}", "samples": [
                {"t": 1_800_000_000 + 1000 * i + s, "lat": 12.952 + 0.00008 * s, "lon": 79.1925,
                 "speed_mps": max(0.0, v[s])} for s in t]}
            rides.append(_dumps(ride))
        results["POST /api/rides (120 samples)"] = [timed("POST", "/api/rides", b, hdr)[0] for b in rides[:25]]
        results["POST /api/rides?sync=1 (re-scored)"] = [timed("POST", "/api/rides?sync=1", b, hdr)[0]
                                                         for b in rides[25:]]
    conn.close()
    srv.stop()
    tmp.cleanup()

    print(f"\n{'endpoint':<32} {'n':>5} {'p50 ms':>8} {'p95 ms':>8} {'max ms':>8}")
    for name, xs in results.items():
        print(f"{name:<32} {len(xs):>5} {_pct(xs, .5):>8.2f} {_pct(xs, .95):>8.2f} {max(xs):>8.2f}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="python -m ridesaathi.server",
        description="RideSaathi pilot server: the rider app, the city near-miss dashboard and the SOS "
                    "TEST inbox, plus the JSON API they use.",
        epilog=EPILOG, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1",
                    help="address to listen on (default 127.0.0.1; 0.0.0.0 for phones on the same Wi-Fi)")
    ap.add_argument("--port", type=int, default=8000, help="port (default 8000)")
    ap.add_argument("--cert", help="TLS certificate (PEM) for HTTPS; phones need HTTPS for sensors and GPS")
    ap.add_argument("--key", help="TLS private key (PEM) matching --cert")
    ap.add_argument("--inbox", type=Path, default=DEFAULT_INBOX,
                    help="SOS test inbox file, JSON lines (default outputs/sos_inbox.jsonl)")
    ap.add_argument("--app-dir", type=Path, default=APP_DIR, help=argparse.SUPPRESS)
    ap.add_argument("--no-engine", action="store_true",
                    help="do not load the near-miss engine; serve app/data/hotspots.json read-only")
    ap.add_argument("--quiet", action="store_true", help="no per-request log lines")
    ap.add_argument("--bench", nargs="?", type=int, const=300, metavar="N",
                    help="measure API latency with N requests per endpoint (default 300) and exit")
    ap.add_argument("--send-test-sos", nargs="?", const="http://127.0.0.1:8000", metavar="URL",
                    help="post one simulated SOS to a running server (default http://127.0.0.1:8000) and exit")
    a = ap.parse_args(argv)

    if a.bench:
        return _bench(a.bench)
    if a.send_test_sos:
        return _send_test_sos(a.send_test_sos)
    if bool(a.cert) != bool(a.key):
        ap.error("--cert and --key go together")
    ctx = None
    if a.cert:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        try:
            ctx.load_cert_chain(a.cert, a.key)
        except (OSError, ssl.SSLError) as e:
            ap.error(f"could not load the certificate/key: {e}")
    try:
        srv = make_server(a.host, a.port, app_dir=a.app_dir, inbox=a.inbox, ssl_context=ctx,
                          engine=not a.no_engine, quiet=a.quiet)
    except OSError as e:
        print(f"cannot listen on {a.host}:{a.port}: {e}", file=sys.stderr)
        return 1

    any_host = a.host in ("0.0.0.0", "::", "")
    local = srv.url("127.0.0.1" if any_host or a.host in ("127.0.0.1", "localhost") else a.host)
    print("RideSaathi pilot server  (simulated data; SOS go to a TEST inbox, never to 108 or 112)")
    print(f"  Rider app        {local}/")
    print(f"  City dashboard   {local}/city.html")
    print(f"  SOS test inbox   {local}/inbox.html")
    print(f"  API              {local}/api/health")
    lan = _lan_ip()
    if any_host:
        print(f"  On a phone       {srv.url(lan or '<this-laptop-ip>')}/   (same Wi-Fi)")
        if not ctx:
            print("                   Phones allow motion sensors and GPS only over HTTPS:"
                  " add --cert/--key (see --help).")
    else:
        print(f"  Phone on Wi-Fi?  restart with --host 0.0.0.0 --cert cert.pem --key key.pem"
              f"{f' and open https://{lan}:{a.port}/' if lan else ''} (phones need HTTPS for sensors/GPS;"
              " --help shows how to make a certificate)")
    print(f"  SOS inbox file   {a.inbox}")
    srv.nearmiss.start()
    if srv.nearmiss.state == "loading":
        print("  Near-miss map    loading in the background (the first build can take about a minute)")
    else:
        print(f"  Near-miss map    {srv.nearmiss.state}"
              + (f": {srv.nearmiss.error}" if srv.nearmiss.error else ""))
    print("Press Ctrl+C to stop.", flush=True)

    def report_ready():
        if srv.nearmiss.wait_ready(900):
            print(f"{time.strftime('%H:%M:%S')}  near-miss map live: {srv.nearmiss.hotspot_count} hotspots "
                  f"(ready in {srv.nearmiss.load_s:.1f} s)", flush=True)
        elif srv.nearmiss.error:
            print(f"{time.strftime('%H:%M:%S')}  {srv.nearmiss.error}; serving app/data/hotspots.json",
                  flush=True)

    if srv.nearmiss.state == "loading":
        threading.Thread(target=report_ready, daemon=True).start()
    try:
        srv.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nstopping")
    finally:
        srv.hub.close()
        srv.nearmiss.close()
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
