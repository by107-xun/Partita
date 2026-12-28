import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addBehaviorDraftCandidate,
  arbitrateBehavior,
  arbitrateBehaviorDraft,
  createBehaviorCandidateSet,
  createBehaviorIntentDraft,
} from "./BehaviorArbiter";

test("arbiter picks each channel independently and ignores expired candidates", () => {
  const candidates = createBehaviorCandidateSet();
  candidates.expression.push({
    value: { emotion: "neutral", intensity: 0.2 },
    priority: 30,
    source: "base_affect",
    reason: ["baseline"],
  });
  candidates.expression.push({
    value: { emotion: "happy", intensity: 0.8 },
    priority: 90,
    source: "reflex",
    reason: ["expired_touch"],
    expiresAt: 999,
  });
  candidates.posture.push({
    value: { stance: "focused" },
    priority: 70,
    source: "ongoing",
    reason: ["work_goal"],
  });

  const result = arbitrateBehavior(candidates, {
    generatedAt: 1_000,
    stateRevision: 4,
    intentId: "intent-4",
  });

  assert.equal(result.intent.expression?.value.emotion, "neutral");
  assert.equal(result.intent.posture?.value.stance, "focused");
  assert.equal(result.trace.channels.expression.rejected[0]?.expired, true);
  assert.equal(result.intent.attention, undefined);
});

test("source rank breaks equal-priority ties deterministically", () => {
  const candidates = createBehaviorCandidateSet();
  candidates.gaze.push({
    value: { target: { kind: "screen" } },
    priority: 80,
    source: "activity",
    reason: ["activity"],
  });
  candidates.gaze.push({
    value: { target: { kind: "user" } },
    priority: 80,
    source: "attention",
    reason: ["explicit_attention"],
  });

  const result = arbitrateBehavior(candidates, {
    generatedAt: 1_000,
    stateRevision: 1,
    intentId: "intent-1",
  });

  assert.equal(result.intent.gaze?.value.target.kind, "user");
  assert.equal(result.trace.channels.gaze.winner?.source, "attention");
});

test("draft layers preserve base, activity modifier, and event accents", () => {
  const draft = createBehaviorIntentDraft({
    draftId: "draft-7",
    generatedAt: 1_000,
    stateRevision: 7,
  });
  addBehaviorDraftCandidate(draft, "base", "expression", {
    value: { emotion: "neutral", intensity: 0.3 },
    priority: 30,
    source: "base_affect",
    reason: ["mood_baseline"],
  });
  addBehaviorDraftCandidate(draft, "activity", "expression", {
    value: { emotion: "focused", intensity: 0.5 },
    priority: 40,
    source: "activity",
    reason: ["activity_working"],
  });
  addBehaviorDraftCandidate(draft, "event_accent", "expression", {
    value: { emotion: "happy", intensity: 0.8 },
    priority: 50,
    source: "event_accent",
    reason: ["task_succeeded"],
    expiresAt: 1_500,
  });
  addBehaviorDraftCandidate(draft, "activity", "posture", {
    value: { stance: "focused", intensity: 0.7 },
    priority: 60,
    source: "activity",
    reason: ["activity_working"],
  });

  const result = arbitrateBehaviorDraft(draft, { intentId: "intent-7" });

  assert.equal(result.intent.expression?.value.emotion, "happy");
  assert.equal(result.intent.expression?.value.composition?.base?.emotion, "neutral");
  assert.equal(result.intent.expression?.value.composition?.activityModifier?.emotion, "focused");
  assert.deepEqual(result.intent.expression?.value.composition?.accents.map((accent) => accent.emotion), ["happy"]);
  assert.equal(result.intent.posture?.value.stance, "focused");
  assert.equal(result.intent.expression?.layer, "event_accent");
  assert.equal(result.trace.draftId, "draft-7");
});

test("newer candidates win exact channel ties without affecting other channels", () => {
  const candidates = createBehaviorCandidateSet();
  candidates.gesture.push({
    value: { semanticAction: "nod" },
    priority: 50,
    source: "event_accent",
    reason: ["older"],
    candidateId: "older",
    createdAt: 900,
  });
  candidates.gesture.push({
    value: { semanticAction: "small_wave" },
    priority: 50,
    source: "event_accent",
    reason: ["newer"],
    candidateId: "newer",
    createdAt: 950,
  });
  candidates.posture.push({
    value: { stance: "thinking" },
    priority: 40,
    source: "activity",
    reason: ["activity_thinking"],
  });

  const result = arbitrateBehavior(candidates, {
    generatedAt: 1_000,
    stateRevision: 2,
    intentId: "intent-tie",
  });

  assert.equal(result.intent.gesture?.value.semanticAction, "small_wave");
  assert.equal(result.trace.channels.gesture.winner?.candidateId, "newer");
  assert.equal(result.intent.posture?.value.stance, "thinking");
});
