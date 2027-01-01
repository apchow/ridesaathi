"""Pilot server (ridesaathi/server.py): API, SOS test inbox, live hotspots, static files, server-sent events."""
import gzip
import http.client
import json
import socket
import time

import pytest

from ridesaathi.relay.packet import SosPacket
from ridesaathi.server import APP_DIR, make_server

HOTSPOTS_DOC = {"generated": "2026-01-01T00:00:00Z", "source": "test", "simulated": True,
                "summary": {"trips": 3, "km": 1.0, "points": 9, "hard_brakes": 1, "windows_scored": 1, "hotspots": 1},
                "baseline": {"midblock_per_1000_passes": 1.0, "junction_per_1000_passes": 1.0},
                "hotspots": [{"id": "N1", "lat": 12.95, "lon": 79.19, "radius_m": 40, "street": "Test street",
                              "type": "midblock", "rate_ratio": 6.3, "prob_above_2x": 0.999, "events": 41,
                              "passes": 612, "per_1000_passes": 67.0, "nudge_kmh": 20, "suggested_fix": "Zebra"}],
                "heat": []}


@pytest.fixture
def app_dir(tmp_path):
    d = tmp_path / "app"
    for sub in ("js", "css", "data", "fonts", "empty"):
        (d / sub).mkdir(parents=True)
    (d / "index.html").write_text("<!doctype html><title>rider</title>")
    (d / "js" / "a.js").write_text("export const a = 1;\n" * 200)  # > 1 KB: gzipped when asked
    (d / "js" / "b.mjs").write_text("export const b = 2;")
    (d / "css" / "c.css").write_text("body { color: red }")
    (d / "data" / "hotspots.json").write_text(json.dumps(HOTSPOTS_DOC))
    (d / "manifest.webmanifest").write_text('{"name": "RideSaathi"}')
    (d / "fonts" / "f.woff2").write_bytes(b"wOF2" + bytes(64))
    (d / "icon.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')
    (d / "clip.mp4").write_bytes(bytes(range(256)) * 4)
    (d / ".secret").write_text("TOP SECRET")
    (tmp_path / "secret.txt").write_text("TOP SECRET")
    return d


@pytest.fixture
def server(tmp_path, app_dir):
    srv = make_server(port=0, app_dir=app_dir, inbox=tmp_path / "inbox.jsonl", quiet=True, engine=False,
                      ping_s=0.3).start()
    yield srv
    srv.stop()


def req(srv, method, path, body=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", srv.port, timeout=5)
    data = json.dumps(body).encode() if isinstance(body, (dict, list)) else body
    hdrs = dict(headers or {})
    if data is not None:
        hdrs.setdefault("Content-Type", "application/json")
    c.request(method, path, body=data, headers=hdrs)
    r = c.getresponse()
    raw = r.read()
    c.close()
    return r, raw


def sos_body(pkt: SosPacket, via="direct", bundle=None):
    return {"packet_hex": pkt.encode().hex(), "via": via, "bundle": bundle or {}}


class Stream:
    """A raw /api/stream connection (what a page's EventSource sees)."""

    def __init__(self, srv, last_id=None):
        self.s = socket.create_connection(("127.0.0.1", srv.port), timeout=3)
        extra = f"Last-Event-ID: {last_id}\r\n" if last_id is not None else ""
        self.s.sendall(f"GET /api/stream HTTP/1.1\r\nHost: test\r\n{extra}\r\n".encode())
        self.buf = b""
        head = self.read_until(b": connected")
        assert head.startswith(b"HTTP/1.1 200") and b"text/event-stream" in head

    def read_until(self, needle: bytes, timeout=2.0) -> bytes:
        """Wait for needle; return everything up to the end of that event and keep the rest."""
        end = time.time() + timeout
        while needle not in self.buf or b"\n\n" not in self.buf[self.buf.index(needle):]:
            assert time.time() < end, f"{needle!r} not received; got {self.buf[-300:]!r}"
            self.s.settimeout(max(0.05, end - time.time()))
            self.buf += self.s.recv(65536)
        cut = self.buf.index(b"\n\n", self.buf.index(needle)) + 2
        out, self.buf = self.buf[:cut], self.buf[cut:]
        return out

    def close(self):
        self.s.close()


def event_data(chunk: bytes, event: str) -> dict:
    return json.loads(chunk.split(f"event: {event}\ndata: ".encode(), 1)[1].split(b"\n", 1)[0])


def test_health(server):
    r, raw = req(server, "GET", "/api/health")
    body = json.loads(raw)
    assert r.status == 200 and body["ok"] is True and body["test_inbox"] is True
    assert r.getheader("Access-Control-Allow-Origin") == "*"
    assert r.getheader("Cache-Control") == "no-store"


def test_sos_listed_newest_first_and_written_to_inbox(server, tmp_path):
    first = SosPacket.new(1_800_000_000, 12.934567, 79.201234, "high", hospital_index=2, battery_pct=37)
    second = SosPacket.new(1_800_000_100, 12.95, 79.19, "moderate", hops=2, unanswered=False)
    bundle = {"hospital": {"hospital_id": "H3", "name": "Sample District Hospital C", "eta_min": 24.1,
                           "why": "trauma centre within the extra-time limit"}, "probability": 0.99}
    r, raw = req(server, "POST", "/api/sos", sos_body(first, "direct", bundle))
    assert r.status == 200 and json.loads(raw) == {"ok": True, "msg_id": first.msg_id.hex(), "duplicate": False,
                                                  "copies": 1, "test_inbox": True}
    r, raw = req(server, "POST", "/api/sos", sos_body(second, "relay"))
    assert r.status == 200

    items = json.loads(req(server, "GET", "/api/sos")[1])["items"]
    assert [it["packet"]["msg_id"] for it in items] == [second.msg_id.hex(), first.msg_id.hex()]
    new, old = items
    assert new["via"] == "relay" and new["packet"]["hops"] == 2 and new["packet"]["unanswered"] is False
    assert old["packet"]["severity"] == "high" and old["packet"]["battery_pct"] == 37
    assert abs(old["packet"]["lat"] - 12.934567) < 1e-6 and old["packet"]["flags"] == 3
    assert old["bundle"]["probability"] == 0.99 and old["hospital"]["name"] == "Sample District Hospital C"
    assert "Sample District Hospital C" in old["sms_text"] and old["received_at"] > 1.7e9
    assert len(json.loads(req(server, "GET", "/api/sos?limit=1")[1])["items"]) == 1

    lines = (tmp_path / "inbox.jsonl").read_text().splitlines()
    assert [json.loads(x)["packet"]["msg_id"] for x in lines] == [first.msg_id.hex(), second.msg_id.hex()]


def test_duplicate_sos_flagged_not_stored_twice(server, tmp_path):
    pkt = SosPacket.new(1_800_000_000, 12.95, 79.19, "high")
    assert json.loads(req(server, "POST", "/api/sos", sos_body(pkt))[1])["duplicate"] is False
    relayed = sos_body(pkt.relayed(), "relay")  # same message id, carried by a passing phone
    r, raw = req(server, "POST", "/api/sos", relayed)
    assert r.status == 200 and json.loads(raw)["duplicate"] is True and json.loads(raw)["copies"] == 2
    assert len((tmp_path / "inbox.jsonl").read_text().splitlines()) == 1
    items = json.loads(req(server, "GET", "/api/sos")[1])["items"]
    assert len(items) == 1 and items[0]["copies"] == 2 and items[0]["copy_vias"] == {"relay": 1}


def test_corrupted_or_malformed_sos_rejected(server, tmp_path):
    raw = bytearray(SosPacket.new(1_800_000_000, 12.95, 79.19, "high").encode())
    raw[15] ^= 0xFF
    r, body = req(server, "POST", "/api/sos", {"packet_hex": raw.hex()})
    assert r.status == 400 and "CRC" in json.loads(body)["error"]
    for bad in ({"packet_hex": "52" * 10}, {"packet_hex": "zz" * 32}, {"bundle": {}}, [1, 2],
                {"packet_hex": raw.hex(), "bundle": "not an object"}):
        assert req(server, "POST", "/api/sos", bad)[0].status == 400, bad
    assert req(server, "POST", "/api/sos", b"{not json")[0].status == 400
    assert not (tmp_path / "inbox.jsonl").exists()


def test_inbox_survives_restart_and_still_dedupes(tmp_path, app_dir):
    pkt = SosPacket.new(1_800_000_000, 12.95, 79.19, "low")
    srv = make_server(port=0, app_dir=app_dir, inbox=tmp_path / "inbox.jsonl", quiet=True, engine=False).start()
    req(srv, "POST", "/api/sos", sos_body(pkt))
    srv.stop()
    srv = make_server(port=0, app_dir=app_dir, inbox=tmp_path / "inbox.jsonl", quiet=True, engine=False).start()
    try:
        assert json.loads(req(srv, "GET", "/api/sos")[1])["total"] == 1
        assert json.loads(req(srv, "POST", "/api/sos", sos_body(pkt))[1])["duplicate"] is True
    finally:
        srv.stop()


def test_relayed_packet_without_bundle_names_hospital_from_index(server):
    pkt = SosPacket.new(1_800_000_000, 12.93, 79.20, "high", hospital_index=4, hops=1)
    req(server, "POST", "/api/sos", sos_body(pkt, "relay"))
    item = json.loads(req(server, "GET", "/api/sos")[1])["items"][0]
    assert item["hospital"]["name"] == "Sample Private Hospital E" and "packet index" in item["hospital"]["source"]
    assert item["hospital"]["eta_min"] > 0 and "Sample Private Hospital E" in item["sms_text"]


def test_sse_delivers_sos_pings_and_replays_missed(server):
    st = Stream(server)
    try:
        pkt = SosPacket.new(1_800_000_000, 12.95, 79.19, "high")
        t0 = time.perf_counter()
        req(server, "POST", "/api/sos", sos_body(pkt))
        data = event_data(st.read_until(b"event: sos\n"), "sos")
        assert time.perf_counter() - t0 < 1.0
        assert data["packet"]["msg_id"] == pkt.msg_id.hex() and data["test_inbox"] is True
        req(server, "POST", "/api/sos", sos_body(pkt.relayed(), "relay"))
        assert event_data(st.read_until(b"event: sos_copy\n"), "sos_copy")["copies"] == 2
        st.read_until(b": ping", timeout=1.5)  # keep-alive comment (ping_s=0.3 in this fixture)
    finally:
        st.close()
    st = Stream(server, last_id=0)  # a page that reconnects gets what it missed
    try:
        assert event_data(st.read_until(b"event: sos\n"), "sos")["packet"]["msg_id"] == pkt.msg_id.hex()
    finally:
        st.close()


def test_static_files_mime_gzip_etag_range(server):
    cases = {"/": "text/html", "/index.html": "text/html", "/js/a.js": "text/javascript",
             "/js/b.mjs": "text/javascript", "/css/c.css": "text/css", "/data/hotspots.json": "application/json",
             "/manifest.webmanifest": "application/manifest+json", "/fonts/f.woff2": "font/woff2",
             "/icon.svg": "image/svg+xml", "/clip.mp4": "video/mp4"}
    for path, ctype in cases.items():
        r, raw = req(server, "GET", path)
        assert r.status == 200 and r.getheader("Content-Type").startswith(ctype), path
        assert r.getheader("X-Content-Type-Options") == "nosniff"
    r, raw = req(server, "GET", "/js/a.js", headers={"Accept-Encoding": "gzip"})
    assert r.getheader("Content-Encoding") == "gzip" and gzip.decompress(raw).startswith(b"export const a")
    etag = r.getheader("ETag")
    assert req(server, "GET", "/js/a.js", headers={"If-None-Match": etag})[0].status == 304
    r, raw = req(server, "HEAD", "/css/c.css")
    assert r.status == 200 and raw == b"" and r.getheader("Content-Length") == str(len("body { color: red }"))
    r, raw = req(server, "GET", "/clip.mp4", headers={"Range": "bytes=10-19"})
    assert r.status == 206 and raw == bytes(range(10, 20)) and r.getheader("Content-Range") == "bytes 10-19/1024"
    assert req(server, "GET", "/js/")[0].status == 404  # no directory listings
    assert req(server, "GET", "/empty")[0].status == 404
    assert req(server, "GET", "/nope.html")[0].status == 404


@pytest.mark.parametrize("path", [
    "/../secret.txt", "/js/../../secret.txt", "/%2e%2e/secret.txt", "/js/%2e%2e/%2e%2e/secret.txt",
    "/..%2fsecret.txt", "/js/..%2f..%2fsecret.txt", "/%2e%2e%2fsecret.txt", "/..\\secret.txt",
    "/js/..%5c..%5csecret.txt", "//etc/passwd", "/.secret", "/%00", "/../../../../etc/passwd",
])
def test_path_traversal_blocked(server, path):
    r, raw = req(server, "GET", path)
    assert r.status in (400, 404) and b"TOP SECRET" not in raw and b"root:" not in raw


def test_api_errors_cors_and_methods(server):
    r, raw = req(server, "GET", "/api/nope")
    assert r.status == 404 and json.loads(raw)["ok"] is False
    r, _ = req(server, "DELETE", "/api/sos")
    assert r.status == 405 and "POST" in r.getheader("Allow")
    assert req(server, "POST", "/index.html", {"a": 1})[0].status == 405
    r, _ = req(server, "OPTIONS", "/api/sos", headers={"Origin": "https://example.org",
                                                      "Access-Control-Request-Method": "POST"})
    assert r.status == 204 and r.getheader("Access-Control-Allow-Origin") == "*"
    assert "POST" in r.getheader("Access-Control-Allow-Methods")


def test_hotspots_served_from_static_file_without_engine(server):
    r, raw = req(server, "GET", "/api/hotspots", headers={"Accept-Encoding": "gzip"})
    doc = json.loads(gzip.decompress(raw))
    assert r.status == 200 and doc["hotspots"][0]["id"] == "N1" and doc["server"]["engine"] == "off"


def test_ride_validation(server):
    good = [{"t": i, "lat": 12.95, "lon": 79.19, "speed_mps": 5.0} for i in range(3)]
    for bad in ({}, {"device": "x"}, {"device": "", "samples": good}, {"device": "a b", "samples": good},
                {"device": "ok", "samples": []}, {"device": "ok", "samples": [{"t": 0}]},
                {"device": "ok", "samples": good[:1]},
                {"device": "ok", "samples": good + [{"t": 9, "lat": 99, "lon": 0, "speed_mps": 1}]},
                {"device": "ok", "samples": good + [{"t": 9, "lat": 1, "lon": 0, "speed_mps": True}]}):
        r, raw = req(server, "POST", "/api/rides", bad)
        assert r.status == 400 and json.loads(raw)["error"], bad
    c = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
    c.putrequest("POST", "/api/rides")
    c.putheader("Content-Length", str(50 * 1024 * 1024))
    c.endheaders()
    r = c.getresponse()
    assert r.status == 413
    c.close()
    r, raw = req(server, "POST", "/api/rides", {"device": "anon-1", "samples": good})
    body = json.loads(raw)
    assert r.status == 200 and body["applied"] is False and body["hard_brakes"] == 0 and "note" in body


def _hard_brake_ride(device="anon-test", t0=1_800_000_000.0):
    """60 s along 4th Main at 36 km/h, one hard brake (4 m/s^2) to a stop, then on again."""
    from ridesaathi.nearmiss.city import to_latlon
    v = [10.0] * 30 + [6.0, 2.0, 0.0, 0.0, 0.0] + [3.0, 6.0, 9.0] + [10.0] * 22
    x, xs = 100.0, []
    for s in v:
        xs.append(x)
        x += s
    lat, lon = to_latlon(xs, [600.0] * len(xs))
    return {"device": device, "samples": [{"t": t0 + i, "lat": float(la), "lon": float(lo), "speed_mps": s}
                                          for i, (la, lo, s) in enumerate(zip(lat, lon, v))]}


def test_ride_upload_updates_live_map_and_streams(tmp_path, app_dir):
    hotspots = pytest.importorskip("ridesaathi.nearmiss.hotspots",
                                   reason="ridesaathi/nearmiss/hotspots.py (near-miss engine) not present")
    from ridesaathi.nearmiss.city import City

    srv = make_server(port=0, app_dir=app_dir, inbox=tmp_path / "inbox.jsonl", quiet=True,
                      map_factory=lambda: hotspots.NearMissMap.for_city(City())).start()
    try:
        assert srv.nearmiss.wait_ready(10), srv.nearmiss.error
        st = Stream(srv)
        r, raw = req(srv, "POST", "/api/rides", _hard_brake_ride())
        body = json.loads(raw)
        assert r.status == 200 and body["ok"] and body["applied"] and body["hard_brakes"] == 1, body
        ev = body["events"][0]
        assert ev["v_before_mps"] == 10.0 and abs(ev["lat"] - 12.95539) < 1e-4
        pushed = event_data(st.read_until(b"event: hotspots\n"), "hotspots")
        st.close()
        doc = json.loads(req(srv, "GET", "/api/hotspots")[1])
        for d in (pushed, doc):
            assert d["summary"]["trips"] == 1 and d["summary"]["hard_brakes"] == 1
            assert d["server"]["engine"] == "live" and d["server"]["rides_uploaded"] == 1
        again = json.loads(req(srv, "POST", "/api/rides", _hard_brake_ride())[1])  # a retried upload
        assert again["duplicate"] is True and again["applied"] is False
        assert json.loads(req(srv, "GET", "/api/hotspots")[1])["summary"]["trips"] == 1
        other = json.loads(req(srv, "POST", "/api/rides?sync=1", _hard_brake_ride("anon-2"))[1])
        assert other["applied"] and other["hard_brakes"] == 1  # ?sync=1 answers after the re-score:
        assert json.loads(req(srv, "GET", "/api/hotspots")[1])["summary"]["trips"] == 2
    finally:
        srv.stop()


def test_rides_received_while_engine_loads_are_applied_when_ready(tmp_path, app_dir):
    hotspots = pytest.importorskip("ridesaathi.nearmiss.hotspots",
                                   reason="ridesaathi/nearmiss/hotspots.py (near-miss engine) not present")
    from ridesaathi.nearmiss.city import City

    def slow_factory():
        time.sleep(0.5)
        return hotspots.NearMissMap.for_city(City())

    srv = make_server(port=0, app_dir=app_dir, inbox=tmp_path / "inbox.jsonl", quiet=True,
                      map_factory=slow_factory).start()
    try:
        body = json.loads(req(srv, "POST", "/api/rides", _hard_brake_ride())[1])
        assert body["queued"] is True and body["hard_brakes"] == 1 and body["engine"] == "loading"
        assert srv.nearmiss.wait_ready(10)
        assert json.loads(req(srv, "GET", "/api/hotspots")[1])["summary"]["trips"] == 1
    finally:
        srv.stop()


def test_real_app_dir_serves_pages_and_hotspots(tmp_path):
    if not (APP_DIR / "css" / "tokens.css").exists():
        pytest.skip("app/ not built yet")
    srv = make_server(port=0, quiet=True, engine=False, inbox=tmp_path / "inbox.jsonl").start()
    try:
        r, _ = req(srv, "GET", "/css/tokens.css")
        assert r.status == 200 and r.getheader("Content-Type").startswith("text/css")
        for page in ("city.html", "inbox.html"):
            if (APP_DIR / page).exists():
                r, raw = req(srv, "GET", "/" + page)
                assert r.status == 200 and r.getheader("Content-Type").startswith("text/html") and b"<html" in raw
        if (APP_DIR / "data" / "hotspots.json").exists():
            doc = json.loads(req(srv, "GET", "/api/hotspots")[1])
            assert isinstance(doc["hotspots"], list) and doc["simulated"] is True
    finally:
        srv.stop()
