import assert from "node:assert/strict";
import { test } from "node:test";
import { createProactiveRhythmState, normalizeProactiveRhythmState } from "./proactiveRhythm";

test("proactive rhythm snapshot preserves inner-thought cooldown and idle count", () => {
  const snapshot = createProactiveRhythmState({
    lastUserAt: 1_000,
    lastProactiveAt: 2_000,
    proactiveMisses: 1,
    lastProactiveLine: "hello",
    lastInnerAt: 3_000,
    lastInnerSharedAt: 4_000,
    innerMomentsThisIdle: 2,
  });

  assert.equal(snapshot.lastInnerAt, 3_000);
  assert.equal(snapshot.innerMomentsThisIdle, 2);
});

test("restored proactive rhythm validates timestamps and clamps counters", () => {
  const restored = normalizeProactiveRhythmState({
    lastUserAt: 1_000,
    lastInnerAt: 2_000,
    lastInnerSharedAt: 80_000,
    proactiveMisses: 99,
    innerMomentsThisIdle: -4,
    lastProactiveLine: "x".repeat(100),
  }, 10_000);

  assert.equal(restored.lastUserAt, 1_000);
  assert.equal(restored.lastInnerAt, 2_000);
  assert.equal(restored.lastInnerSharedAt, undefined);
  assert.equal(restored.proactiveMisses, 20);
  assert.equal(restored.innerMomentsThisIdle, 0);
  assert.equal(restored.lastProactiveLine?.length, 80);
});
