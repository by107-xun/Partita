import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateFreshness, tagFreshValue, type FreshnessPolicy } from "./Freshness";

const policy: FreshnessPolicy = {
  staleAfterMs: 10,
  expireAfterMs: 20,
  historicalAfterMs: 30,
};

test("freshness transitions exactly at policy boundaries", () => {
  const atAge = (ageMs: number) => evaluateFreshness({ observedAt: 100 - ageMs, now: 100, policy }).state;
  assert.equal(atAge(9), "fresh");
  assert.equal(atAge(10), "stale");
  assert.equal(atAge(20), "expired");
  assert.equal(atAge(30), "historical");
});

test("future observation is fresh but records clock skew", () => {
  const result = evaluateFreshness({ observedAt: 101, now: 100, policy });
  assert.equal(result.state, "fresh");
  assert.equal(result.ageMs, 0);
  assert.equal(result.reason, "clock_skew");
});

test("stale values stop representing now while retaining last known value", () => {
  const result = tagFreshValue({ value: "office", observedAt: 80, now: 100, policy });
  assert.equal(result.state, "expired");
  assert.equal(result.currentValue, undefined);
  assert.equal(result.lastKnownValue, "office");
});

test("freshness rejects invalid timestamps and unordered policy", () => {
  assert.throws(() => evaluateFreshness({ observedAt: Number.NaN, now: 1, policy }), /finite/);
  assert.throws(() => evaluateFreshness({
    observedAt: 1,
    now: 1,
    policy: { staleAfterMs: 20, expireAfterMs: 10, historicalAfterMs: 30 },
  }), /ordered/);
});
