import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_RUNTIME_CONFIG, loadRuntimeConfig } from "./RuntimeConfig";

test("runtime configuration exposes the documented local defaults", () => {
  assert.deepEqual(loadRuntimeConfig({}), DEFAULT_RUNTIME_CONFIG);
});

test("runtime configuration parses, clamps, and orders environment overrides", () => {
  const config = loadRuntimeConfig({
    PARTITA_CONVERSATION_CLOSE_MINUTES: "0",
    PARTITA_LOCATION_STALE_MINUTES: "45",
    PARTITA_IDENTITY_HINT_INITIAL_COUNT: "4.6",
    PARTITA_AUDIO_EPHEMERAL_RETENTION_HOURS: "120",
    PARTITA_FAMILIARITY_LIGHT_DECAY_DAYS: "90",
    PARTITA_FAMILIARITY_STRONG_DECAY_DAYS: "30",
    PARTITA_REMINDER_OFFSETS_MINUTES: "-60, -1440, -60, 10, bad",
  });

  assert.equal(config.conversationCloseAfterMs, 60_000);
  assert.equal(config.locationStaleAfterMs, 45 * 60_000);
  assert.equal(config.identityHintInitialCount, 5);
  assert.equal(config.audioEphemeralRetentionMs, 120 * 60 * 60_000);
  assert.equal(config.familiarityLightDecayAfterMs, 90 * 24 * 60 * 60_000);
  assert.equal(config.familiarityStrongDecayAfterMs, config.familiarityLightDecayAfterMs);
  assert.deepEqual(config.reminderOffsetsMinutes, [-1_440, -60]);
});
