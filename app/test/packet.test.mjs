import test from "node:test";
import assert from "node:assert/strict";
import { BLE_EXTENDED_ADV_MAX, PacketError, RelayInbox, SIZE, SMS_MAX, SosPacket, crc32, fromHex, toHex } from "../js/engine/packet.js";
import { pyFixed, pyRound, pyRoundInt } from "../js/engine/pyfmt.js";
import { fixtures } from "./helpers.mjs";

const fx = fixtures().packet;

const fromFields = (f) => new SosPacket({
  msgId: fromHex(f.msg_id), tUnix: f.t_unix, lat: f.lat, lon: f.lon, severity: f.severity,
  clipOnPhone: f.clip_on_phone, unanswered: f.unanswered, hospitalIndex: f.hospital_index, hops: f.hops,
  batteryPct: f.battery_pct,
});

test("crc32 is zlib.crc32", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("encode is byte-identical to packet.py; decode gives the same fields", (t) => {
  for (const c of fx.cases) {
    const p = fromFields(c.fields);
    const raw = p.encode();
    assert.equal(raw.length, SIZE);
    assert.ok(SIZE <= BLE_EXTENDED_ADV_MAX);
    assert.equal(toHex(raw), c.hex);
    assert.equal(p.hex(), c.hex);
    const q = SosPacket.decode(raw);
    assert.deepEqual(q.toJSON(), c.decoded);
    assert.equal(q.relayed().hex(), c.relayed_hex);
    assert.equal(SosPacket.fromHex(c.hex).hex(), c.hex);
  }
  t.diagnostic(`${fx.cases.length} packets byte-identical`);
});

test("SMS text identical to packet.py (including truncation to 160 characters)", () => {
  for (const c of fx.cases) {
    const q = SosPacket.decode(fromHex(c.hex));
    for (const s of c.sms) {
      const text = q.smsText(s.hospital_name);
      assert.equal(text, s.text);
      assert.ok(Array.from(text).length <= SMS_MAX);
    }
  }
});

test("corrupted, short and foreign packets are rejected", () => {
  for (const b of fx.bad_packets) {
    assert.throws(() => SosPacket.decode(fromHex(b.hex)), PacketError, b.why);
  }
  assert.throws(() => SosPacket.decode(new Uint8Array(5)), /expected 32 bytes, got 5/);
});

test("bad fields are refused when encoding", () => {
  for (const e of fx.encode_errors) assert.throws(() => fromFields(e.fields).encode(), PacketError, e.why);
});

test("relay inbox: de-duplication, hop limit, capacity, flush order identical to RelayInbox", () => {
  const inbox = new RelayInbox(fx.inbox.capacity);
  for (const op of fx.inbox.ops) {
    if (op.op === "receive") {
      assert.equal(inbox.receive(fromHex(op.hex)), op.result);
    } else {
      assert.deepEqual(inbox.flush().map((p) => p.hex()), op.hex);
    }
    assert.equal(inbox.size, op.size);
  }
});

test("create() gives a random id, round-trips and fits BLE advertising", () => {
  const a = SosPacket.create({ tUnix: 1_800_000_000.9, lat: 12.93, lon: 79.2, severity: "high", hospitalIndex: 4 });
  const b = SosPacket.create({ tUnix: 1_800_000_000, lat: 12.93, lon: 79.2, severity: "high" });
  assert.equal(a.msgId.length, 8);
  assert.notEqual(a.msgIdHex, b.msgIdHex);
  assert.equal(a.tUnix, 1_800_000_000);
  const q = SosPacket.decode(a.encode());
  assert.equal(q.msgIdHex, a.msgIdHex);
  assert.equal(q.hospitalIndex, 4);
  assert.equal(b.encode().length, 32);
  assert.ok(new RelayInbox().receive(a.encode()));
});

test("Python rounding helpers: ties to even on the exact binary value", () => {
  assert.equal(pyRoundInt(2.5), 2);
  assert.equal(pyRoundInt(3.5), 4);
  assert.equal(pyRoundInt(-2.5), -2);
  assert.equal(pyRoundInt(-3.5), -4);
  assert.equal(pyRound(0.125, 2), 0.12);
  assert.equal(pyRound(0.375, 2), 0.38);
  assert.equal(pyRound(2.675, 2), 2.67);
  assert.equal(pyRound(1.25, 1), 1.2);
  assert.equal(pyFixed(12.015625, 5), "12.01562");
  assert.equal(pyFixed(-0, 2), "-0.00");
  assert.equal(pyFixed(-0.0001, 2), "-0.00");
  assert.ok(Object.is(pyRound(-0.0001, 2), -0));
});
