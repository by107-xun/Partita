import test from "node:test";
import assert from "node:assert/strict";
import { MouthEnvelopeTracker } from "./mouthEnvelope";

test("MouthEnvelopeTracker gates quiet background noise floor to zero", () => {
  const tracker = new MouthEnvelopeTracker();
  for (let i = 0; i < 10; i++) {
    tracker.pushRms(0.008);
    const s = tracker.step(16.67);
    assert.equal(s.open, 0);
    assert.equal(s.formOffset, 0);
    assert.equal(s.cadence, 0);
  }
});

test("MouthEnvelopeTracker attacks fast, preserves headroom on moderate speech, and decays smoothly", () => {
  const tracker = new MouthEnvelopeTracker();
  tracker.pushRms(0.12);
  const afterAttack = tracker.step(32);
  assert.ok(afterAttack.open > 0.35 && afterAttack.open < 0.85, `unexpected moderate open=${afterAttack.open}`);

  for (let i = 0; i < 6; i++) {
    tracker.pushRms(0.35);
    tracker.step(16.67);
  }
  const loud = tracker.step(16.67);
  assert.ok(loud.open > 0.78 && loud.open <= 1);
  assert.ok(loud.cadence > 0.2);

  const bridged = tracker.step(33);
  assert.ok(bridged.open > 0.7);

  let midDecay = bridged;
  for (let i = 0; i < 14; i++) midDecay = tracker.step(16.67);
  assert.ok(midDecay.open < loud.open && midDecay.open > 0.15, `expected smooth decay, got ${midDecay.open}`);

  let settled = midDecay;
  for (let i = 0; i < 90; i++) settled = tracker.step(16.67);
  assert.equal(settled.open, 0);
  assert.equal(settled.cadence, 0);
});

test("MouthEnvelopeTracker.reset zeroes immediately for barge-in stopPlayback", () => {
  const tracker = new MouthEnvelopeTracker();
  tracker.pushRms(0.25);
  tracker.step(33);
  tracker.reset();
  const s = tracker.step(16.67);
  assert.equal(s.open, 0);
  assert.equal(s.formOffset, 0);
  assert.equal(s.cadence, 0);
});
