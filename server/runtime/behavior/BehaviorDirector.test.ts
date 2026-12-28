import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ActivityState,
  AttentionState,
  OngoingView,
  TransientBehaviorEvent,
} from "../../../shared/behavior/BehaviorTypes";
import { createInitialRuntimeState, type CharacterRuntimeState } from "../state/RuntimeState";
import type { RuntimeIdentity } from "../state/RuntimeIdentity";
import { directBehavior } from "./BehaviorDirector";

const identity: RuntimeIdentity = {
  userId: "local-user",
  companionId: "partita",
  conversationId: "default",
  sessionId: "session-1",
  deviceId: "desktop-pet",
};

function state(overrides: {
  activity?: ActivityState;
  attention?: AttentionState;
  goal?: OngoingView;
  events?: TransientBehaviorEvent[];
} = {}): CharacterRuntimeState {
  const value = createInitialRuntimeState(identity, 100);
  value.revision = 7;
  if (overrides.activity) value.activity = overrides.activity;
  if (overrides.attention) value.attention = overrides.attention;
  if (overrides.goal) value.ongoing = overrides.goal;
  if (overrides.events) value.transientEvents = overrides.events;
  return value;
}

const workGoal: OngoingView = {
  id: "work-1",
  kind: "work_task",
  label: "整理项目文档",
  status: "active",
  startedAt: 50,
  updatedAt: 90,
};

test("listening produces a user-focused attentive baseline", () => {
  const result = directBehavior(state({
    activity: { mode: "listening", since: 100, intensity: 0.8, source: "speech_started" },
    attention: { target: { kind: "user", id: "local-user" }, since: 100, strength: 0.95, reason: "speech_started" },
  }), { now: 1_000, intentId: "listening" });

  assert.equal(result.intent.attention?.value.target.kind, "user");
  assert.equal(result.intent.gaze?.value.target.kind, "user");
  assert.equal(result.intent.posture?.value.stance, "attentive");
  assert.equal(result.intent.expression?.value.emotion, "calm");
  assert.equal(result.intent.speech?.value.mode, "listening");
});

test("thinking produces internal attention without requiring a gesture", () => {
  const result = directBehavior(state({
    activity: { mode: "thinking", since: 100, intensity: 0.7, source: "assistant_request" },
    attention: { target: { kind: "internal" }, since: 100, strength: 0.9, reason: "assistant_request" },
  }), { now: 1_000, intentId: "thinking" });

  assert.equal(result.intent.attention?.value.target.kind, "internal");
  assert.equal(result.intent.gaze?.value.target.kind, "internal");
  assert.equal(result.intent.posture?.value.stance, "thinking");
  assert.equal(result.intent.speech?.value.mode, "preparing");
  assert.equal(result.intent.gesture, undefined);
});

test("working goal supplies task baseline when no interaction owns attention", () => {
  const result = directBehavior(state({
    activity: { mode: "working", since: 100, intensity: 0.75, source: "work_started" },
    goal: workGoal,
  }), { now: 1_000, intentId: "working" });

  assert.equal(result.intent.attention?.value.target.kind, "task");
  assert.equal(result.intent.attention?.value.target.id, "work-1");
  assert.equal(result.intent.posture?.value.stance, "focused");
  assert.equal(result.intent.spatial?.value.anchor, "task");
  assert.equal(result.intent.speech?.value.mode, "silent");
});

test("user speech temporarily wins attention and posture without clearing work goal", () => {
  const input = state({
    activity: { mode: "listening", since: 100, intensity: 0.9, source: "speech_started" },
    attention: { target: { kind: "user", id: "local-user" }, since: 100, strength: 1, reason: "speech_started" },
    goal: workGoal,
  });
  const result = directBehavior(input, { now: 1_000, intentId: "interrupted-work" });

  assert.equal(result.intent.attention?.value.target.kind, "user");
  assert.equal(result.intent.posture?.value.stance, "attentive");
  assert.equal(result.intent.spatial?.value.anchor, "task");
  assert.equal(result.debug.ongoing?.id, "work-1");
  assert.equal(input.ongoing?.status, "active");
});

test("touch occupies only gesture and expression channels", () => {
  const touch: TransientBehaviorEvent = {
    id: "touch-1",
    kind: "avatar.touch",
    occurredAt: 900,
    expiresAt: 1_500,
    priority: 90,
    payload: { emotion: "surprised", semanticAction: "touch_reaction", intensity: 0.8 },
    sourceEventId: "event-touch-1",
  };
  const result = directBehavior(state({
    activity: { mode: "thinking", since: 100, intensity: 0.7, source: "assistant_request" },
    attention: { target: { kind: "internal" }, since: 100, strength: 0.9, reason: "assistant_request" },
    goal: workGoal,
    events: [touch],
  }), { now: 1_000, intentId: "touch" });

  assert.equal(result.intent.gesture?.value.semanticAction, "touch_reaction");
  assert.equal(result.intent.expression?.value.emotion, "surprised");
  assert.equal(result.intent.attention?.value.target.kind, "internal");
  assert.equal(result.intent.posture?.value.stance, "thinking");
  assert.equal(result.debug.ongoing?.id, "work-1");
  assert.deepEqual(result.debug.activeAccents, [{
    id: "touch-1", kind: "avatar.touch", expiresAt: 1_500, sourceEventId: "event-touch-1",
  }]);
  assert.ok(result.intent.gesture?.reason.includes("source_event_id:event-touch-1"));
});

test("reply accent colors speaking without replacing its baseline", () => {
  const accent: TransientBehaviorEvent = {
    id: "reply-1",
    kind: "reply.accent",
    occurredAt: 900,
    expiresAt: 1_400,
    priority: 55,
    payload: { emotion: "happy", semanticAction: "nod", intensity: 0.65 },
  };
  const result = directBehavior(state({
    activity: { mode: "speaking", since: 100, intensity: 0.8, source: "audio_playback" },
    attention: { target: { kind: "user", id: "local-user" }, since: 100, strength: 0.9, reason: "audio_playback" },
    events: [accent],
  }), { now: 1_000, intentId: "reply" });

  assert.equal(result.intent.expression?.value.emotion, "happy");
  assert.equal(result.intent.gesture?.value.semanticAction, "nod");
  assert.equal(result.intent.posture?.value.stance, "engaged");
  assert.equal(result.intent.attention?.value.target.kind, "user");
  assert.equal(result.intent.speech?.value.mode, "speaking");
  assert.deepEqual(result.draft.layers.map((layer) => layer.layer), [
    "interaction", "activity", "event_accent", "base", "idle",
  ]);
  assert.equal(result.intent.expression?.value.composition?.base?.emotion, "neutral");
  assert.equal(result.intent.expression?.value.composition?.activityModifier?.emotion, "engaged");
  assert.equal(result.intent.expression?.value.composition?.accents[0]?.emotion, "happy");
  assert.equal(result.debug.arbitration.draftId, result.draft.draftId);
});

test("expired accents disappear and debug snapshot survives JSON transport", () => {
  const expired: TransientBehaviorEvent = {
    id: "reply-old",
    kind: "reply.accent",
    occurredAt: 100,
    expiresAt: 999,
    priority: 80,
    payload: { emotion: "sad", semanticAction: "sad" },
  };
  const result = directBehavior(state({ events: [expired] }), { now: 1_000, intentId: "expired" });
  const restored = JSON.parse(JSON.stringify(result.debug));

  assert.equal(result.intent.gesture, undefined);
  assert.notEqual(result.intent.expression?.value.emotion, "sad");
  assert.deepEqual(result.debug.activeAccents, []);
  assert.deepEqual(restored, result.debug);
});

test("🎯 主人的状态：眼神 / 姿态的强度跟着他有多专注走；注意力没给 / 关了就照老规矩 0.85（2026-10-02）", () => {
  const withOwner = (focus?: number) => {
    const s = state();
    s.ownerState = { label: "写代码", basis: "probed", activity: "写代码", since: 50, updatedAt: 900, freshness: "active", urgency: 0.1, ...(focus === undefined ? {} : { focus }) };
    return directBehavior(s, { now: 1_000, intentId: "owner" });
  };
  assert.equal(withOwner(0.4).intent.posture?.value.intensity, 0.4, "刷网页那档：姿态松一点");
  assert.equal(withOwner(0.95).intent.gaze?.value.intensity, 0.95);
  assert.equal(withOwner(undefined).intent.posture?.value.intensity, 0.85, "注意力没算出来 → 老规矩");
  const old = process.env.PARTITA_ATTENTION_GAZE;
  try {
    process.env.PARTITA_ATTENTION_GAZE = "0";
    assert.equal(withOwner(0.4).intent.posture?.value.intensity, 0.85, "开关关了 → 老规矩");
  } finally {
    if (old === undefined) delete process.env.PARTITA_ATTENTION_GAZE; else process.env.PARTITA_ATTENTION_GAZE = old;
  }
});
