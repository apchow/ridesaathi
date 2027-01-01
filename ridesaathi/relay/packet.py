"""The SOS bundle on the wire: a compact binary packet for Bluetooth relay, plus
a plain-text form for SMS.

Why a fixed binary layout: a Bluetooth LE extended advertisement carries at most
255 bytes of data (legacy advertising: 31). The packet below is 32 bytes, so a
victim's phone can broadcast it without a connection, and any passing app phone
can pick it up in the few seconds it is in range. The dashcam clip is NOT sent
over Bluetooth; the packet only says a clip exists on the victim's phone.

Layout (big-endian, 32 bytes):
  0   1  magic 0x52 ('R')
  1   1  version (1)
  2   8  message id (random; relayers de-duplicate on it)
  10  4  crash time, unix seconds (uint32)
  14  4  latitude  x 1e6 (int32)
  18  4  longitude x 1e6 (int32)
  22  1  severity (0 low, 1 moderate, 2 high)
  23  1  flags: bit0 clip on phone, bit1 rider did not answer the check
  24  2  suggested hospital id (uint16, index in the regional list; 0xFFFF none)
  26  1  hop count (relayers increment; dropped above MAX_HOPS)
  27  1  battery percent of the victim's phone
  28  4  CRC32 of bytes 0-27

The CRC catches corrupted reads; it is not a security feature. Anyone can forge a
packet. In a real deployment, packets would be signed with a per-install key
registered with the gateway, and the gateway (not the relayer) decides what
reaches a dispatcher. Not done here.
"""
from __future__ import annotations

import os
import struct
import zlib
from dataclasses import dataclass, replace

MAGIC = 0x52
VERSION = 1
MAX_HOPS = 4
NO_HOSPITAL = 0xFFFF
_BODY = struct.Struct(">BB8sIiiBBHBB")
SIZE = _BODY.size + 4  # 32
SEVERITIES = ("low", "moderate", "high")
BLE_EXTENDED_ADV_MAX = 255
SMS_MAX = 160


class PacketError(ValueError):
    pass


@dataclass(frozen=True)
class SosPacket:
    msg_id: bytes
    t_unix: int
    lat: float
    lon: float
    severity: str
    clip_on_phone: bool = True
    unanswered: bool = True
    hospital_index: int | None = None
    hops: int = 0
    battery_pct: int = 100

    @classmethod
    def new(cls, t_unix, lat, lon, severity, **kw) -> "SosPacket":
        return cls(os.urandom(8), int(t_unix), lat, lon, severity, **kw)

    def encode(self) -> bytes:
        if self.severity not in SEVERITIES:
            raise PacketError(f"unknown severity {self.severity!r}")
        if not (-90 <= self.lat <= 90 and -180 <= self.lon <= 180):
            raise PacketError("location out of range")
        if len(self.msg_id) != 8:
            raise PacketError("msg_id must be 8 bytes")
        flags = int(self.clip_on_phone) | (int(self.unanswered) << 1)
        hosp = NO_HOSPITAL if self.hospital_index is None else self.hospital_index
        body = _BODY.pack(MAGIC, VERSION, self.msg_id, self.t_unix & 0xFFFFFFFF,
                          round(self.lat * 1e6), round(self.lon * 1e6),
                          SEVERITIES.index(self.severity), flags, hosp,
                          min(self.hops, 255), max(0, min(self.battery_pct, 100)))
        return body + struct.pack(">I", zlib.crc32(body))

    @classmethod
    def decode(cls, data: bytes) -> "SosPacket":
        if len(data) != SIZE:
            raise PacketError(f"expected {SIZE} bytes, got {len(data)}")
        body, (crc,) = data[:-4], struct.unpack(">I", data[-4:])
        if zlib.crc32(body) != crc:
            raise PacketError("CRC mismatch")
        magic, ver, mid, t, lat, lon, sev, flags, hosp, hops, batt = _BODY.unpack(body)
        if magic != MAGIC or ver != VERSION:
            raise PacketError("not a RideSaathi v1 packet")
        if sev >= len(SEVERITIES):
            raise PacketError("bad severity")
        return cls(mid, t, lat / 1e6, lon / 1e6, SEVERITIES[sev], bool(flags & 1), bool(flags & 2),
                   None if hosp == NO_HOSPITAL else hosp, hops, batt)

    def relayed(self) -> "SosPacket":
        return replace(self, hops=self.hops + 1)

    def sms_text(self, hospital_name: str | None = None) -> str:
        """Plain text for an SMS to emergency contacts (fits one 160-character SMS)."""
        parts = [f"RideSaathi SOS: {self.severity} crash, rider",
                 "did not answer" if self.unanswered else "answered",
                 f"https://maps.google.com/?q={self.lat:.5f},{self.lon:.5f}",
                 f"id {self.msg_id.hex()[:8]}"]
        if hospital_name:
            parts.append(f"Suggest: {hospital_name}")
        text = " ".join(parts[:2]) + ". " + " ".join(parts[2:])
        return text[:SMS_MAX]


class RelayInbox:
    """What a passing phone keeps: each SOS once, until it reaches signal.

    De-duplicates on message id (the victim re-advertises every second, and many
    phones may relay the same SOS), drops packets past MAX_HOPS, and hands over
    everything held once the phone has signal.
    """

    def __init__(self, capacity: int = 64):
        self.capacity = capacity
        self._held: dict[bytes, SosPacket] = {}
        self._seen: set[bytes] = set()

    def receive(self, data: bytes) -> bool:
        """Returns True if this is a new SOS the phone will now carry."""
        try:
            pkt = SosPacket.decode(data)
        except PacketError:
            return False
        if pkt.msg_id in self._seen or pkt.hops >= MAX_HOPS:
            return False
        self._seen.add(pkt.msg_id)
        if len(self._held) >= self.capacity:  # drop the oldest crash first
            oldest = min(self._held.values(), key=lambda p: p.t_unix)
            del self._held[oldest.msg_id]
        self._held[pkt.msg_id] = pkt.relayed()
        return True

    def flush(self) -> list[SosPacket]:
        """Called when the phone gets signal: everything held goes to the gateway."""
        out = sorted(self._held.values(), key=lambda p: p.t_unix)
        self._held.clear()
        return out

    def __len__(self):
        return len(self._held)


if __name__ == "__main__":
    p = SosPacket.new(1_800_000_000, 12.93, 79.2, "high", hospital_index=4, battery_pct=37)
    raw = p.encode()
    print(f"{len(raw)} bytes (BLE extended advertising limit {BLE_EXTENDED_ADV_MAX}):", raw.hex())
    print("SMS:", p.sms_text("Sample Private Hospital E"))
