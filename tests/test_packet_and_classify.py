import pytest

from ridesaathi.relay.packet import (BLE_EXTENDED_ADV_MAX, MAX_HOPS, SIZE, SMS_MAX, PacketError,
                                     RelayInbox, SosPacket)


def _pkt(**kw):
    return SosPacket.new(1_800_000_000, 12.934567, 79.201234, "high", hospital_index=4, **kw)


def test_packet_round_trip_and_size():
    p = _pkt(battery_pct=37)
    raw = p.encode()
    assert len(raw) == SIZE <= BLE_EXTENDED_ADV_MAX
    q = SosPacket.decode(raw)
    assert q.msg_id == p.msg_id and q.severity == "high" and q.hospital_index == 4
    assert abs(q.lat - 12.934567) < 1e-6 and abs(q.lon - 79.201234) < 1e-6
    assert q.battery_pct == 37 and q.unanswered and q.clip_on_phone


def test_corrupted_packet_rejected():
    raw = bytearray(_pkt().encode())
    raw[15] ^= 0xFF
    with pytest.raises(PacketError):
        SosPacket.decode(bytes(raw))
    with pytest.raises(PacketError):
        SosPacket.decode(b"short")


def test_bad_fields_rejected():
    with pytest.raises(PacketError):
        SosPacket.new(0, 91, 0, "high").encode()
    with pytest.raises(PacketError):
        SosPacket.new(0, 0, 0, "fatal").encode()


def test_inbox_dedupes_counts_hops_and_flushes():
    inbox = RelayInbox()
    raw = _pkt().encode()
    assert inbox.receive(raw) is True
    assert inbox.receive(raw) is False  # victim re-advertises; carry it once
    assert inbox.receive(b"\x00" * SIZE) is False
    tired = SosPacket.new(1, 0, 0, "low", hops=MAX_HOPS).encode()
    assert inbox.receive(tired) is False
    out = inbox.flush()
    assert len(out) == 1 and out[0].hops == 1 and len(inbox) == 0


def test_inbox_capacity_drops_oldest():
    inbox = RelayInbox(capacity=2)
    for t in (30, 10, 20):
        inbox.receive(SosPacket.new(t, 0, 0, "low").encode())
    assert [p.t_unix for p in inbox.flush()] == [20, 30]


def test_sms_fits_one_message():
    text = _pkt().sms_text("A Very Long Hospital Name That Goes On And On For Testing")
    assert len(text) <= SMS_MAX and text.startswith("RideSaathi SOS")


def test_classify_sample_ride_flags_only_the_fall(tmp_path):
    from ridesaathi.crash.classify_csv import events, make_sample
    from ridesaathi.crash.load_csv import load
    from ridesaathi.crash.model import train
    path = make_sample(tmp_path / "ride.csv")
    res = events(load(path), train(seed=1, n_per_class=120))
    assert len(res) == 3
    assert [e["starts_check"] for e in res] == [False, False, True]
    assert 16 < res[2]["t_s"] < 24  # the fall is in the third 8 s segment
