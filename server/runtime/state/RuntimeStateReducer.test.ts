import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntimeStateEvent, RUNTIME_STATE_EVENT_TYPES } from "../events/RuntimeStateEvent";
import type { RuntimeEvent } from "../events/RuntimeEvent";
import { createInitialRuntimeState } from "./RuntimeState";
import type { RuntimeIdentity } from "./RuntimeIdentity";
import { reduceRuntimeState } from "./RuntimeStateReducer";

const identity: RuntimeIdentity = {
  userId: "local-user",
  companionId: "partita",
  conversationId: "default",
  sessionId: "session-1",
  deviceId: "desktop-pet",
};

function event<TType extends keyof import("../events/RuntimeStateEvent").RuntimeStateEventPayloadMap>(
  type: TType,
  payload: import("../events/RuntimeStateEvent").RuntimeStateEventPayloadMap[TType],
  capturedAt: number,
) {
  return createRuntimeStateEvent(type, payload, {
    id: `event-${capturedAt}`,
    source: { kind: "system", deviceId: identity.deviceId },
    capturedAt,
    receivedAt: capturedAt + 5,
  });
}

test("request lifecycle is reduced into canonical activity and attention", () => {
  const initial = createInitialRuntimeState(identity, 100);
  const started = reduceRuntimeState(initial, event(
    RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted,
    { proactive: false, userId: identity.userId },
    200,
  ));

  assert.equal(started.changed, true);
  assert.equal(started.state.activity.mode, "thinking");
  assert.equal(started.state.activity.source, "chat_request");
  assert.deepEqual(started.state.attention.target, { kind: "user", id: identity.userId, confidence: 1 });
  assert.equal(started.state.attention.reason, "user_turn");
  assert.equal(started.state.attention.mode, "thinking");
  assert.equal(started.state.attention.confidence, 1);
  assert.equal(started.state.revision, 1);
  assert.equal(started.state.lastTransition?.eventType, "conversation.request.started");
  assert.equal(initial.activity.mode, "idle");

  const finished = reduceRuntimeState(started.state, event(
    RUNTIME_STATE_EVENT_TYPES.conversationRequestFinished,
    { userId: identity.userId, audioPlaying: false, talking: false, listening: false, replying: false },
    300,
  ));
  assert.equal(finished.state.activity.mode, "idle");
  assert.equal(finished.state.attention.target.kind, "none");
  assert.equal(finished.state.revision, 2);
});

test("proactive requests keep attention internal", () => {
  const result = reduceRuntimeState(createInitialRuntimeState(identity, 100), event(
    RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted,
    { proactive: true, userId: identity.userId },
    200,
  ));

  assert.equal(result.state.activity.mode, "thinking");
  assert.equal(result.state.attention.target.kind, "internal");
  assert.equal(result.state.attention.reason, "proactive_turn");
});

test("speech and playback facts preserve the existing runtime precedence", () => {
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.userSpeechStarted,
    { userId: identity.userId },
    200,
  )).state;
  assert.equal(state.activity.mode, "listening");
  assert.equal(state.attention.target.kind, "user");

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.userSpeechEnded,
    {},
    300,
  )).state;
  assert.equal(state.activity.mode, "thinking");
  assert.equal(state.attention.target.kind, "internal");

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.audioPlaybackChanged,
    { userId: identity.userId, audioPlaying: true, talking: false, listening: false, replying: true },
    400,
  )).state;
  assert.equal(state.activity.mode, "speaking");
  assert.equal(state.attention.reason, "speaking_to_user");

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.audioPlaybackChanged,
    { userId: identity.userId, audioPlaying: false, talking: false, listening: false, replying: true },
    500,
  )).state;
  assert.equal(state.activity.mode, "thinking");
  assert.equal(state.attention.target.kind, "internal");
});

test("transient activity transitions preserve the current goal", () => {
  let state = createInitialRuntimeState(identity, 100);
  const goal = {
    id: "runtime-focus",
    kind: "work_task" as const,
    label: "write tests",
    status: "active" as const,
    startedAt: 150,
    updatedAt: 150,
  };
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: goal },
    200,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.conversationInterrupted,
    { userId: identity.userId },
    300,
  )).state;

  assert.deepEqual(state.ongoing, goal);
  assert.equal(state.activity.mode, "listening");

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: null },
    400,
  )).state;
  assert.equal(state.ongoing, undefined);
});

test("equal goal synchronization and unknown events are reducer no-ops", () => {
  const initial = createInitialRuntimeState(identity, 100);
  const goal = {
    id: "focus-1",
    kind: "work_task" as const,
    label: "review mapping",
    status: "active" as const,
    startedAt: 150,
    updatedAt: 150,
  };
  const first = reduceRuntimeState(initial, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: goal },
    200,
  ));
  const duplicate = reduceRuntimeState(first.state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: { ...goal } },
    300,
  ));
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.state, first.state);

  const unknown: RuntimeEvent = {
    id: "unknown",
    type: "screen.changed",
    source: { kind: "desktop" },
    capturedAt: 400,
    receivedAt: 400,
    payload: {},
  };
  const ignored = reduceRuntimeState(first.state, unknown);
  assert.equal(ignored.changed, false);
  assert.equal(ignored.state, first.state);
});

test("older channel facts cannot replace newer activity or attention", () => {
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.audioPlaybackChanged,
    { userId: identity.userId, audioPlaying: true, talking: false, listening: false, replying: false },
    500,
  )).state;
  const stale = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.userSpeechEnded,
    {},
    400,
  ));

  assert.equal(stale.changed, false);
  assert.equal(stale.state, state);
  assert.equal(stale.state.activity.mode, "speaking");
});

test("speech recognition failure returns to an event-attributed idle baseline", () => {
  const initial = reduceRuntimeState(createInitialRuntimeState(identity, 100), event(
    RUNTIME_STATE_EVENT_TYPES.userSpeechEnded,
    {},
    200,
  )).state;
  const failed = reduceRuntimeState(initial, event(
    RUNTIME_STATE_EVENT_TYPES.speechRecognitionFailed,
    { reason: "not_recognized" },
    300,
  ));

  assert.equal(failed.state.activity.mode, "idle");
  assert.equal(failed.state.activity.source, "speech_recognition_not_recognized");
  assert.equal(failed.state.attention.target.kind, "none");
  assert.equal(failed.state.attention.reason, "speech_recognition_not_recognized");
});

test("work activity enters a task baseline and returns to idle when work finishes", () => {
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: { id: "work:7", label: "run tests" } },
    200,
  )).state;

  assert.equal(state.activity.mode, "working");
  assert.equal(state.activity.source, "work_task");
  assert.deepEqual(state.attention.target, {
    kind: "task",
    id: "work:7",
    label: "run tests",
    confidence: 1,
  });
  assert.equal(state.attention.mode, "task_focus");

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: null },
    300,
  )).state;
  assert.equal(state.activity.mode, "idle");
  assert.equal(state.activity.source, "work_tasks_finished");
  assert.equal(state.attention.target.kind, "none");
});

test("work completion does not overwrite a newer user interaction", () => {
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: { id: "work:8", label: "build project" } },
    200,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.userSpeechStarted,
    { userId: identity.userId },
    300,
  )).state;
  const completed = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: null },
    400,
  ));

  assert.equal(completed.changed, false);
  assert.equal(completed.state.activity.mode, "listening");
  assert.equal(completed.state.attention.target.kind, "user");
});

test("work completion can resume an older conversation goal through a newer provider sync", () => {
  const conversationGoal = {
    id: "conversation:1",
    kind: "conversation" as const,
    label: "reply to user",
    status: "active" as const,
    startedAt: 120,
    updatedAt: 120,
    target: identity.userId,
  };
  const workGoal = {
    id: "work:9",
    kind: "work_task" as const,
    label: "run checks",
    status: "active" as const,
    startedAt: 200,
    updatedAt: 200,
  };
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: conversationGoal },
    150,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: workGoal },
    200,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: { id: workGoal.id, label: workGoal.label } },
    200,
  )).state;

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: conversationGoal },
    400,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: null },
    400,
  )).state;

  assert.equal(state.ongoing?.id, conversationGoal.id);
  assert.equal(state.activity.mode, "thinking");
  assert.equal(state.activity.source, "conversation_goal");
  assert.equal(state.attention.target.kind, "user");
  assert.equal(state.attention.reason, "conversation_goal_resumed");
});

test("interaction completion returns to a still-running work baseline", () => {
  const workGoal = {
    id: "work:10",
    kind: "work_task" as const,
    label: "long running task",
    status: "active" as const,
    startedAt: 150,
    updatedAt: 150,
  };
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: workGoal },
    150,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: { id: workGoal.id, label: workGoal.label } },
    160,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted,
    { proactive: false, userId: identity.userId },
    200,
  )).state;
  assert.equal(state.activity.mode, "thinking");

  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.conversationRequestFinished,
    { userId: identity.userId, audioPlaying: false, talking: false, listening: false, replying: false },
    300,
  )).state;
  assert.equal(state.activity.mode, "working");
  assert.equal(state.attention.target.id, workGoal.id);
  assert.equal(state.attention.mode, "task_focus");
});

test("work start records its goal without overwriting an active interaction", () => {
  const workGoal = {
    id: "work:11",
    kind: "work_task" as const,
    label: "background task",
    status: "active" as const,
    startedAt: 200,
    updatedAt: 200,
  };
  let state = createInitialRuntimeState(identity, 100);
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted,
    { proactive: false, userId: identity.userId },
    150,
  )).state;
  state = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: workGoal },
    200,
  )).state;
  const workStarted = reduceRuntimeState(state, event(
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: { id: workGoal.id, label: workGoal.label } },
    200,
  ));

  assert.equal(workStarted.changed, false);
  assert.equal(workStarted.state.ongoing?.id, workGoal.id);
  assert.equal(workStarted.state.activity.mode, "thinking");
  assert.equal(workStarted.state.attention.target.kind, "user");
});
