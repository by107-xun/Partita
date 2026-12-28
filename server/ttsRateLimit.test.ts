import assert from "node:assert/strict";
import test from "node:test";
import {
  _resetEdgeRateLimitForTest,
  clearEdgeRateLimit,
  edgeRateLimitStatus,
  isEdgeRateLimitError,
  noteEdgeRateLimit,
} from "./tts";

test("isEdgeRateLimitError detects HTTP 429 and rate-limit errors accurately", () => {
  assert.equal(isEdgeRateLimitError(new Error("Edge TTS WebSocket error: Unexpected server response: 429")), true);
  assert.equal(isEdgeRateLimitError("HTTP 429 Too Many Requests"), true);
  assert.equal(isEdgeRateLimitError(new Error("ECONNRESET")), false);
  assert.equal(isEdgeRateLimitError(new Error("timeout")), false);
});

test("noteEdgeRateLimit backs off exponentially up to 15 min and clears cleanly", () => {
  _resetEdgeRateLimitForTest();
  const t0 = 1_700_000_000_000;
  assert.equal(edgeRateLimitStatus(t0).cooling, false);

  const w1 = noteEdgeRateLimit(t0);
  assert.equal(w1, 5 * 60_000);
  assert.equal(edgeRateLimitStatus(t0 + 1000).cooling, true);
  assert.equal(edgeRateLimitStatus(t0 + 1000).streak, 1);

  const w2 = noteEdgeRateLimit(t0 + 2000);
  assert.equal(w2, 10 * 60_000);
  assert.equal(edgeRateLimitStatus(t0 + 3000).streak, 2);

  const w3 = noteEdgeRateLimit(t0 + 4000);
  assert.equal(w3, 15 * 60_000);
  const w4 = noteEdgeRateLimit(t0 + 5000);
  assert.equal(w4, 15 * 60_000, "caps at 15 minutes");

  assert.equal(edgeRateLimitStatus(t0 + 5000 + 15 * 60_000 + 1).cooling, false, "expires after cooldown");

  clearEdgeRateLimit();
  assert.equal(edgeRateLimitStatus(t0).cooling, false);
  assert.equal(edgeRateLimitStatus(t0).streak, 0);
});
