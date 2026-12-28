import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTION_EXECUTION_EVENT_TYPES,
  type ActionExecutionTerminalEventType,
} from "../../../shared/behavior/ActionLifecycle";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import { createActionLifecycleEvent } from "../events/ActionLifecycleEvent";
import { planChannelOwnership } from "./ownership/ChannelOwnershipPolicy";
import { ActionLifecycleRuntime } from "./ActionLifecycleRuntime";

const scope = { modelId: "avatar-a", sessionId: "pet-session-a" };

function intent(token = "gesture-token"): BehaviorIntent {
  return {
    schemaVersion: 1,
    intentId: "intent-1",
    generatedAt: 1_000,
    stateRevision: 1,
    gesture: {
      value: { semanticAction: "nod" },
      priority: 50,
      source: "event_accent",
      reason: ["reply"],
      candidateId: token,
      expiresAt: 2_000,
    },
  };
}

function event(type: ActionExecutionTerminalEventType, token = "gesture-token", id = "completed-1") {
  return createActionLifecycleEvent(type, {
    actionId: "action-1",
    executionId: "execution-1",
    actionToken: token,
    ...scope,
    requestedResource: "Nod",
    resolvedResource: "Nod",
    reason: "mixer_finished",
  }, { id, capturedAt: 1_500, receivedAt: 1_500 });
}

test("completed, interrupted, and failed actions share the terminal release path", () => {
  const terminalTypes: ActionExecutionTerminalEventType[] = [
    ACTION_EXECUTION_EVENT_TYPES.completed,
    ACTION_EXECUTION_EVENT_TYPES.interrupted,
    ACTION_EXECUTION_EVENT_TYPES.failed,
  ];

  for (const [index, type] of terminalTypes.entries()) {
    const lifecycle = new ActionLifecycleRuntime();
    const token = `terminal-token-${index}`;
    lifecycle.observePlan(
      planChannelOwnership(intent(token), undefined, { generatedAt: 1_000 }),
      { ...scope, observedAt: 1_000 },
    );

    const result = lifecycle.reduce(event(type, token, `terminal-${index}`));

    assert.equal(result.accepted, true);
    assert.equal(result.terminal, true);
    assert.equal(result.release?.status, "released");
    assert.deepEqual(lifecycle.snapshot().active, []);
    assert.deepEqual(lifecycle.snapshot().suppressedGestureTokens, [token]);
  }
});

test("action lifecycle observes claims and terminal events release once", () => {
  const lifecycle = new ActionLifecycleRuntime();
  const plan = planChannelOwnership(intent(), undefined, { generatedAt: 1_000 });
  assert.equal(lifecycle.observePlan(plan, { ...scope, observedAt: 1_000, expiresAt: 2_000 }), true);
  assert.equal(lifecycle.observePlan(plan, { ...scope, observedAt: 1_100, expiresAt: 2_100 }), false);

  const first = lifecycle.reduce(event(ACTION_EXECUTION_EVENT_TYPES.completed));
  const duplicate = lifecycle.reduce(event(ACTION_EXECUTION_EVENT_TYPES.completed, "gesture-token", "completed-duplicate"));

  assert.equal(first.changed, true);
  assert.equal(first.release?.status, "released");
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.release?.status, "already_released");
  assert.deepEqual(lifecycle.snapshot().active, []);
  assert.deepEqual(lifecycle.snapshot().suppressedGestureTokens, ["gesture-token"]);
});

test("an out-of-order terminal event suppresses a token before a late plan can reacquire it", () => {
  const lifecycle = new ActionLifecycleRuntime();
  lifecycle.activateScope(scope, 900);
  const terminal = lifecycle.reduce(event(ACTION_EXECUTION_EVENT_TYPES.completed, "late-token"));
  const observed = lifecycle.observePlan(
    planChannelOwnership(intent("late-token"), undefined, { generatedAt: 1_000 }),
    { ...scope, observedAt: 1_600 },
  );

  assert.equal(terminal.accepted, true);
  assert.equal(terminal.release?.status, "unknown");
  assert.equal(terminal.changed, true);
  assert.equal(observed, false);
});

test("expired dark-run leases release and suppress only their gesture token", () => {
  const lifecycle = new ActionLifecycleRuntime();
  lifecycle.observePlan(planChannelOwnership(intent(), undefined, { generatedAt: 1_000 }), {
    ...scope,
    observedAt: 1_000,
    expiresAt: 1_500,
  });

  assert.deepEqual(lifecycle.pruneExpired(1_499), []);
  assert.equal(lifecycle.pruneExpired(1_500)[0]?.status, "released");
  assert.deepEqual(lifecycle.snapshot().suppressedGestureTokens, ["gesture-token"]);
});

test("late terminal events cannot release a newer action after interruption", () => {
  const lifecycle = new ActionLifecycleRuntime();
  lifecycle.observePlan(planChannelOwnership(intent("token-a"), undefined, { generatedAt: 1_000 }), {
    ...scope,
    observedAt: 1_000,
  });
  lifecycle.reduce(createActionLifecycleEvent(ACTION_EXECUTION_EVENT_TYPES.started, {
    actionId: "action-a",
    executionId: "execution-a",
    actionToken: "token-a",
    ...scope,
    requestedResource: "Nod",
    reason: "started",
  }, { capturedAt: 1_050, receivedAt: 1_050 }));
  lifecycle.reduce(createActionLifecycleEvent(ACTION_EXECUTION_EVENT_TYPES.interrupted, {
    actionId: "action-a",
    executionId: "execution-a",
    actionToken: "token-a",
    ...scope,
    requestedResource: "Nod",
    reason: "interrupted_by_b",
  }, { capturedAt: 1_100, receivedAt: 1_100 }));
  lifecycle.observePlan(planChannelOwnership(intent("token-b"), undefined, { generatedAt: 1_110 }), {
    ...scope,
    observedAt: 1_110,
  });

  const late = lifecycle.reduce(createActionLifecycleEvent(ACTION_EXECUTION_EVENT_TYPES.completed, {
    actionId: "action-a",
    executionId: "execution-a",
    actionToken: "token-a",
    ...scope,
    requestedResource: "Nod",
    reason: "late_mixer_finished",
  }, { capturedAt: 1_120, receivedAt: 1_120 }));

  assert.equal(late.duplicate, true);
  assert.equal(late.changed, false);
  assert.deepEqual(lifecycle.snapshot().active.map((lease) => lease.actionToken), ["token-b"]);
});

test("model switch and session disconnect isolate stale terminal events", () => {
  const lifecycle = new ActionLifecycleRuntime();
  lifecycle.observePlan(planChannelOwnership(intent("shared-token"), undefined, { generatedAt: 1_000 }), {
    ...scope,
    observedAt: 1_000,
  });
  lifecycle.activateScope({ modelId: "avatar-b", sessionId: scope.sessionId }, 1_100);
  lifecycle.observePlan(planChannelOwnership(intent("shared-token"), undefined, { generatedAt: 1_100 }), {
    modelId: "avatar-b",
    sessionId: scope.sessionId,
    observedAt: 1_100,
  });

  const oldModel = lifecycle.reduce(event(ACTION_EXECUTION_EVENT_TYPES.failed, "shared-token", "old-model"));
  assert.equal(oldModel.stale, true);
  assert.equal(oldModel.changed, false);
  assert.deepEqual(lifecycle.snapshot().active.map((lease) => lease.modelId), ["avatar-b"]);

  lifecycle.deactivateSession(scope.sessionId, 1_200);
  lifecycle.observePlan(planChannelOwnership(intent("shared-token"), undefined, { generatedAt: 1_300 }), {
    modelId: "avatar-b",
    sessionId: "pet-session-b",
    observedAt: 1_300,
  });
  const oldSession = lifecycle.reduce(createActionLifecycleEvent(ACTION_EXECUTION_EVENT_TYPES.completed, {
    actionId: "old-session-action",
    executionId: "old-session-execution",
    actionToken: "shared-token",
    modelId: "avatar-b",
    sessionId: scope.sessionId,
    requestedResource: "Nod",
    reason: "late_after_disconnect",
  }, { capturedAt: 1_400, receivedAt: 1_400 }));
  assert.equal(oldSession.stale, true);
  assert.equal(oldSession.changed, false);
  assert.equal(lifecycle.snapshot().activeScope?.sessionId, "pet-session-b");
  assert.deepEqual(lifecycle.snapshot().active.map((lease) => lease.actionToken), ["shared-token"]);
});
