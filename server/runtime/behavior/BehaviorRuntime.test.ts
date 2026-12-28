import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_EXECUTION_EVENT_TYPES } from "../../../shared/behavior/ActionLifecycle";
import { createInitialRuntimeState } from "../state/RuntimeState";
import { ConversationRuntime } from "../state/ConversationRuntime";
import { planChannelOwnership } from "./ownership/ChannelOwnershipPolicy";
import {
  behaviorDarkRunStatus,
  observeBehaviorActionPlan,
  recordBehaviorActionLifecycleEvent,
  recordBehaviorTransientEvent,
  refreshBehaviorDarkRun,
} from "./BehaviorRuntime";

function runtime(now = 1_000): ConversationRuntime {
  const identity = {
    userId: "local-user",
    companionId: "partita",
    conversationId: "conversation-a",
    sessionId: "session-a",
    deviceId: "desktop-pet",
  };
  return new ConversationRuntime("local-user:partita:conversation-a", identity.conversationId, {
    history: [{ role: "system", content: "persona" }],
    state: createInitialRuntimeState(identity, now),
  });
}

test("dark run stores an intent without dispatching avatar commands", () => {
  const current = runtime();
  current.state.revision = 1;
  current.state.activity = { mode: "thinking", since: 1_100, source: "chat_request" };

  const snapshot = refreshBehaviorDarkRun(current, "chat_request_started", 1_200);

  assert.equal(current.behaviorDebug, snapshot);
  assert.equal(current.state.currentBehaviorIntent, snapshot.currentBehaviorIntent);
  assert.equal(snapshot.mode, "dark");
  assert.equal(snapshot.trigger, "chat_request_started");
  assert.equal(snapshot.currentBehaviorIntent?.speech?.value.mode, "preparing");
});

test("runtime status exposes the latest structured channel decisions", () => {
  const current = runtime();
  refreshBehaviorDarkRun(current, "runtime_attached", 1_000);
  current.state.revision += 1;
  current.state.activity = { mode: "speaking", since: 2_000, source: "audio_playback" };
  refreshBehaviorDarkRun(current, "audio_playback_started", 2_000);

  const status = behaviorDarkRunStatus(current);

  assert.equal(status?.generatedAt, new Date(2_000).toISOString());
  assert.equal(status?.activity.mode, "speaking");
  assert.equal(status?.intent?.speech?.value.mode, "speaking");
  assert.equal(status?.channels.speech?.source, "activity");
  assert.ok(status?.channels.speech?.reason.length);
});

test("runtime status advances idle gesture windows without dispatching renderer commands", () => {
  const current = runtime();
  const initial = refreshBehaviorDarkRun(current, "runtime_attached", 1_000);
  const dueAt = initial.idle.gesture.nextEligibleAt;
  assert.equal(initial.idle.gesture.phase, "waiting");
  assert.ok(dueAt);

  const active = behaviorDarkRunStatus(current, dueAt);
  assert.equal(active?.trigger, "idle_policy_tick");
  assert.equal(active?.idle.gesture.phase, "active");
  assert.equal(active?.intent?.gesture?.value.semanticAction, "idle");

  const cooling = behaviorDarkRunStatus(current, active?.idle.gesture.activeUntil);
  assert.equal(cooling?.idle.gesture.phase, "cooldown");
  assert.equal(cooling?.intent?.gesture, undefined);
});

test("touch events replace duplicates and expire back to the activity baseline", () => {
  const current = runtime();
  const first = recordBehaviorTransientEvent(current, {
    id: "touch-1",
    type: "avatar.touch",
    source: { kind: "avatar", deviceId: "desktop-pet" },
    capturedAt: 1_100,
    payload: { emotion: "happy", semanticAction: "touch_reaction", intensity: 0.8 },
  }, { receivedAt: 1_100 });
  const duplicate = recordBehaviorTransientEvent(current, {
    id: "touch-1",
    type: "avatar.touch",
    source: { kind: "avatar", deviceId: "desktop-pet" },
    capturedAt: 1_100,
    payload: { emotion: "sad", semanticAction: "touch_reaction", intensity: 0.1 },
  }, { receivedAt: 1_150 });
  const second = recordBehaviorTransientEvent(current, {
    id: "touch-2",
    type: "avatar.touch",
    source: { kind: "avatar", deviceId: "desktop-pet" },
    capturedAt: 1_200,
    payload: { emotion: "happy", semanticAction: "touch_reaction", intensity: 0.9 },
  }, { receivedAt: 1_200 });

  assert.equal(first.accepted, true);
  assert.equal(duplicate.event?.expiresAt, first.event?.expiresAt);
  assert.equal(second.accepted, true);
  assert.equal(current.state.transientEvents.length, 1);
  assert.equal(second.snapshot?.currentBehaviorIntent?.gesture?.value.semanticAction, "touch_reaction");
  assert.equal(second.snapshot?.currentBehaviorIntent?.expression?.value.emotion, "happy");

  const expired = behaviorDarkRunStatus(current, 3_401);
  assert.equal(current.state.transientEvents.length, 0);
  assert.deepEqual(expired?.activeAccents, []);
  assert.equal(expired?.trigger, "transient_events_expired");
  assert.notEqual(expired?.intent?.expression?.value.emotion, "happy");
});

test("reply and interruption events affect only their temporary channels", () => {
  const current = runtime();
  current.state.activity = { mode: "speaking", since: 1_000, source: "audio_playback" };
  recordBehaviorTransientEvent(current, {
    id: "reply-1",
    type: "reply.accent",
    source: { kind: "system" },
    capturedAt: 1_100,
    payload: { emotion: "angry", intensity: 0.7 },
  }, { receivedAt: 1_100 });
  assert.equal(current.state.currentBehaviorIntent?.expression?.value.emotion, "angry");
  assert.equal(current.state.currentBehaviorIntent?.speech?.value.mode, "speaking");

  const interrupted = recordBehaviorTransientEvent(current, {
    id: "interrupt-1",
    type: "conversation.interrupt",
    source: { kind: "voice" },
    capturedAt: 1_200,
    payload: { intensity: 0.8 },
  }, { receivedAt: 1_200 });
  assert.equal(interrupted.snapshot?.currentBehaviorIntent?.gesture?.value.semanticAction, "look_at_user");
  assert.equal(interrupted.snapshot?.currentBehaviorIntent?.posture?.value.stance, "attentive");
  assert.equal(interrupted.snapshot?.currentBehaviorIntent?.speech?.value.mode, "speaking");
});

test("expired accents recover the latest activity baseline", () => {
  const current = runtime();
  current.state.activity = { mode: "thinking", since: 1_000, source: "chat_request" };
  recordBehaviorTransientEvent(current, {
    id: "touch-latest-state",
    type: "avatar.touch",
    source: { kind: "avatar" },
    capturedAt: 1_100,
    payload: { emotion: "surprised", semanticAction: "touch_reaction" },
  }, { receivedAt: 1_100 });

  current.state.revision += 1;
  current.state.activity = { mode: "speaking", since: 2_000, source: "audio_playback" };
  const whileActive = refreshBehaviorDarkRun(current, "audio_playback_started", 2_000);
  assert.equal(whileActive.currentBehaviorIntent?.expression?.value.emotion, "surprised");
  assert.equal(whileActive.currentBehaviorIntent?.speech?.value.mode, "speaking");

  const recovered = behaviorDarkRunStatus(current, 3_301);
  assert.equal(recovered?.intent?.expression?.value.emotion, "engaged");
  assert.equal(recovered?.intent?.posture?.value.stance, "engaged");
  assert.equal(recovered?.intent?.speech?.value.mode, "speaking");
  assert.equal(recovered?.trigger, "transient_events_expired");
});

test("action completion recomputes the latest listening baseline without clearing expression accents", () => {
  const current = runtime();
  current.state.activity = { mode: "speaking", since: 1_000, intensity: 0.8, source: "audio_playback" };
  current.state.attention = {
    target: { kind: "user", id: "local-user" },
    since: 1_000,
    strength: 0.9,
    mode: "social",
  };
  const accented = recordBehaviorTransientEvent(current, {
    id: "reply-lifecycle",
    type: "reply.accent",
    source: { kind: "system" },
    capturedAt: 1_100,
    payload: { emotion: "happy", semanticAction: "nod", intensity: 0.7 },
  }, { receivedAt: 1_100 }).snapshot!;
  const actionToken = accented.currentBehaviorIntent?.gesture?.candidateId!;
  const plan = planChannelOwnership(accented.currentBehaviorIntent!, undefined, { generatedAt: 1_100 });
  assert.equal(observeBehaviorActionPlan(current, plan, {
    modelId: "test-model",
    sessionId: "test-session",
    observedAt: 1_100,
    expiresAt: accented.currentBehaviorIntent?.gesture?.expiresAt,
  }), true);

  current.state.revision += 1;
  current.state.activity = { mode: "listening", since: 2_000, intensity: 0.9, source: "microphone" };
  current.state.attention = {
    target: { kind: "user", id: "local-user" },
    since: 2_000,
    strength: 1,
    mode: "listening",
  };
  const latest = refreshBehaviorDarkRun(current, "user_started_speaking", 2_000);
  assert.equal(latest.currentBehaviorIntent?.gesture?.value.semanticAction, "nod");
  assert.equal(latest.currentBehaviorIntent?.speech?.value.mode, "listening");
  const revisionBeforeCompletion = current.state.revision;

  const completed = recordBehaviorActionLifecycleEvent(current, {
    id: "action-completed-nod",
    type: ACTION_EXECUTION_EVENT_TYPES.completed,
    source: { kind: "avatar", deviceId: "desktop-pet" },
    capturedAt: 2_100,
    payload: {
      actionId: "nod-action",
      executionId: "nod-execution",
      actionToken,
      modelId: "test-model",
      sessionId: "test-session",
      requestedResource: "Nod",
      resolvedResource: "Nod",
      reason: "mixer_finished",
    },
  }, { receivedAt: 2_100 });

  assert.equal(completed.accepted, true);
  assert.equal(completed.reduction.release?.status, "released");
  assert.equal(completed.snapshot?.currentBehaviorIntent?.gesture, undefined);
  assert.equal(completed.snapshot?.currentBehaviorIntent?.speech?.value.mode, "listening");
  assert.equal(completed.snapshot?.currentBehaviorIntent?.attention?.value.target.kind, "user");
  assert.equal(completed.snapshot?.currentBehaviorIntent?.expression?.value.emotion, "happy");
  assert.equal(completed.snapshot?.activeAccents.length, 1);
  assert.equal(current.state.revision, revisionBeforeCompletion);
  assert.equal(current.actionLifecycle.snapshot().recentTerminal[0]?.actionToken, actionToken);

  const duplicate = recordBehaviorActionLifecycleEvent(current, {
    id: "action-completed-nod-duplicate",
    type: ACTION_EXECUTION_EVENT_TYPES.completed,
    source: { kind: "avatar" },
    capturedAt: 2_200,
    payload: {
      actionId: "nod-action",
      executionId: "nod-execution",
      actionToken,
      modelId: "test-model",
      sessionId: "test-session",
      requestedResource: "Nod",
      reason: "duplicate_finished",
    },
  }, { receivedAt: 2_200 });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.snapshot, undefined);
});

test("idle action completion enters cooldown instead of restarting or returning to a fixed clip", () => {
  const current = runtime();
  const initial = refreshBehaviorDarkRun(current, "runtime_attached", 1_000);
  const activeAt = initial.idle.gesture.nextEligibleAt!;
  const active = behaviorDarkRunStatus(current, activeAt)!;
  const intent = active.intent!;
  const actionToken = intent.gesture?.candidateId!;
  observeBehaviorActionPlan(current, planChannelOwnership(intent, undefined, { generatedAt: activeAt }), {
    modelId: "test-model",
    sessionId: "test-session",
    observedAt: activeAt,
    expiresAt: intent.gesture?.expiresAt,
  });

  const completed = recordBehaviorActionLifecycleEvent(current, {
    type: ACTION_EXECUTION_EVENT_TYPES.completed,
    source: { kind: "avatar" },
    capturedAt: activeAt + 100,
    payload: {
      actionId: "idle-action",
      executionId: "idle-execution",
      actionToken,
      modelId: "test-model",
      sessionId: "test-session",
      requestedResource: "IdleGesture",
      reason: "mixer_finished",
    },
  }, { receivedAt: activeAt + 100 });

  assert.equal(completed.snapshot?.idle.gesture.phase, "cooldown");
  assert.equal(completed.snapshot?.currentBehaviorIntent?.gesture, undefined);
  const nextEligibleAt = completed.snapshot?.idle.gesture.nextEligibleAt ?? 0;
  const cooldownStart = activeAt + 100;
  const cooldown = completed.snapshot?.idle.gesture.cooldownMs ?? 0;
  assert.ok(nextEligibleAt > cooldownStart, "完成后应进入冷却");
  assert.ok(nextEligibleAt >= cooldownStart + cooldown * 0.6 && nextEligibleAt <= cooldownStart + cooldown * 1.4,
    `冷却应落在抖动范围内，实际 ${nextEligibleAt - cooldownStart}ms vs 基准 ${cooldown}ms`);
});
