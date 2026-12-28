import assert from "node:assert/strict";
import { test } from "node:test";
import type { BehaviorIntent, BehaviorIntentDraft } from "../../../shared/behavior/BehaviorTypes";

test("behavior intent keeps independent channels through JSON transport", () => {
  const intent: BehaviorIntent = {
    schemaVersion: 1,
    intentId: "intent-1",
    generatedAt: 1_000,
    stateRevision: 7,
    gaze: {
      value: { target: { kind: "user", id: "local-user", confidence: 0.95 }, intensity: 0.8 },
      priority: 60,
      source: "attention",
      reason: ["user_started_speaking"],
    },
    expression: {
      value: { emotion: "curious", intensity: 0.4 },
      priority: 20,
      source: "base_affect",
      reason: ["mood_baseline"],
    },
    gesture: {
      value: { semanticAction: "listen", intensity: 0.5 },
      priority: 40,
      source: "activity",
      reason: ["activity_listening"],
      expiresAt: 1_800,
    },
    speech: {
      value: { mode: "listening" },
      priority: 50,
      source: "activity",
      reason: ["turn_taking"],
    },
  };

  const restored = JSON.parse(JSON.stringify(intent)) as BehaviorIntent;
  assert.deepEqual(restored, intent);
  assert.equal(restored.gesture?.value.semanticAction, "listen");
  assert.equal(restored.expression?.value.emotion, "curious");
  assert.equal(restored.speech?.value.mode, "listening");
});

test("attention extensions stay optional and survive JSON transport", () => {
  const attention: import("../../../shared/behavior/BehaviorTypes").AttentionState = {
    target: { kind: "screen", id: "primary", confidence: 0.92 },
    secondaryTargets: [{ kind: "user", id: "local-user", confidence: 0.7 }],
    mode: "watching",
    since: 1_000,
    strength: 0.8,
    confidence: 0.9,
    reason: "fresh_screen_observation",
  };

  assert.deepEqual(JSON.parse(JSON.stringify(attention)), attention);
  const legacy: import("../../../shared/behavior/BehaviorTypes").AttentionState = {
    target: { kind: "none" },
    since: 1_000,
    strength: 0,
  };
  assert.equal(legacy.mode, undefined);
});

test("behavior intent drafts preserve layered candidates through JSON transport", () => {
  const draft: BehaviorIntentDraft = {
    schemaVersion: 1,
    draftId: "draft-1",
    generatedAt: 1_000,
    stateRevision: 3,
    layers: [{
      layer: "event_accent",
      channels: {
        expression: [{
          value: { emotion: "surprised", intensity: 0.8 },
          priority: 50,
          source: "event_accent",
          reason: ["reply_accent"],
          expiresAt: 1_500,
          layer: "event_accent",
          candidateId: "reply-1:expression",
          createdAt: 900,
        }],
      },
    }],
  };

  assert.deepEqual(JSON.parse(JSON.stringify(draft)), draft);
});
