import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeRuntimeEvent } from "./EventNormalizer";

test("normalizer separates capture and server receive time while preserving replay ids", () => {
  const payload = { text: "hello" };
  const result = normalizeRuntimeEvent({
    id: "event-1",
    type: "voice.transcript",
    source: { kind: "voice", deviceId: "mic-1" },
    capturedAt: 900,
    receivedAt: 123,
    sequence: 4,
    confidence: 0.8,
    payload,
  }, { receivedAt: 1_000 });

  assert.equal(result.event.id, "event-1");
  assert.equal(result.event.capturedAt, 900);
  assert.equal(result.event.receivedAt, 1_000);
  assert.equal(result.event.sequence, 4);
  assert.equal(result.event.confidence, 0.8);
  assert.equal(result.event.payload, payload);
  assert.deepEqual(result.corrections, []);
});

test("normalizer supplies safe defaults without changing payload", () => {
  const payload = ["kept"];
  const result = normalizeRuntimeEvent({ type: " ui.click ", payload }, {
    receivedAt: 2_000,
    defaultSourceKind: "ui",
    defaultDeviceId: "desktop-admin",
  });

  assert.match(result.event.id, /^[0-9a-f-]{36}$/);
  assert.equal(result.event.type, "ui.click");
  assert.deepEqual(result.event.source, { kind: "ui", deviceId: "desktop-admin" });
  assert.equal(result.event.capturedAt, 2_000);
  assert.equal(result.event.payload, payload);
  assert.deepEqual(result.corrections.map((item) => item.code), [
    "type_trimmed",
    "id_generated",
    "source_defaulted",
    "captured_at_defaulted",
  ]);
});

test("normalizer clamps future timestamps and confidence and omits invalid sequence", () => {
  const result = normalizeRuntimeEvent({
    type: "screen.changed",
    source: { kind: "not-real" },
    capturedAt: 10_001,
    sequence: -2,
    confidence: 1.4,
    payload: null,
  }, { receivedAt: 1_000, maxFutureSkewMs: 5_000 });

  assert.equal(result.event.source.kind, "system");
  assert.equal(result.event.capturedAt, 1_000);
  assert.equal(result.event.sequence, undefined);
  assert.equal(result.event.confidence, 1);
  assert.deepEqual(result.corrections.map((item) => item.code), [
    "id_generated",
    "source_defaulted",
    "captured_at_future_clamped",
    "sequence_omitted",
    "confidence_clamped",
  ]);
});

test("normalizer rejects empty event types and invalid options", () => {
  assert.throws(() => normalizeRuntimeEvent({ type: "", payload: null }, { receivedAt: 1 }), /non-empty/);
  assert.throws(
    () => normalizeRuntimeEvent({ type: "valid", payload: null }, { receivedAt: 1, maxFutureSkewMs: -1 }),
    /non-negative/,
  );
});
