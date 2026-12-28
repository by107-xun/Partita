import assert from "node:assert/strict";
import { test } from "node:test";
import { createInitialRuntimeState } from "./RuntimeState";
import type { RuntimeIdentity } from "./RuntimeIdentity";

test("initial runtime state is neutral, idle, and revisioned", () => {
  const identity: RuntimeIdentity = {
    userId: "local-user",
    companionId: "partita",
    conversationId: "default",
    sessionId: "session-1",
    deviceId: "desktop-pet",
  };
  const state = createInitialRuntimeState(identity, 1_234);

  assert.equal(state.revision, 0);
  assert.equal(state.updatedAt, 1_234);
  assert.equal(state.identity, identity);
  assert.equal(state.activity.mode, "idle");
  assert.equal(state.attention.target.kind, "none");
  assert.deepEqual(state.transientEvents, []);
  assert.equal(state.ongoing, undefined);
  assert.equal(state.currentBehaviorIntent, undefined);
});
