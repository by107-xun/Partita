import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRuntimeIdentity } from "./RuntimeIdentity";

test("legacy clients receive local defaults and role-specific devices", () => {
  const pet = resolveRuntimeIdentity({}, "pet", { createSessionId: () => "session-pet" });
  const admin = resolveRuntimeIdentity({}, "admin", { createSessionId: () => "session-admin" });

  assert.deepEqual(pet.identity, {
    userId: "local-user",
    companionId: "partita",
    conversationId: "default",
    sessionId: "session-pet",
    deviceId: "desktop-pet",
  });
  assert.equal(admin.identity.deviceId, "desktop-admin");
});

test("each connection gets a new server session id", () => {
  let counter = 0;
  const createSessionId = () => `session-${++counter}`;
  const first = resolveRuntimeIdentity({ sessionId: "client-value" }, "pet", { createSessionId });
  const second = resolveRuntimeIdentity({ sessionId: "client-value" }, "pet", { createSessionId });

  assert.equal(first.identity.sessionId, "session-1");
  assert.equal(second.identity.sessionId, "session-2");
  assert.equal(first.corrections[0]?.field, "sessionId");
});

test("valid overrides are accepted and replay can retain its session", () => {
  const result = resolveRuntimeIdentity({
    userId: " user:42 ",
    companionId: "companion.2",
    conversationId: "conversation_a",
    sessionId: "replay-session",
    deviceId: "glasses-1",
    encounterId: "encounter-8",
  }, "unknown", { acceptSessionId: true, createSessionId: () => "unused" });

  assert.deepEqual(result.identity, {
    userId: "user:42",
    companionId: "companion.2",
    conversationId: "conversation_a",
    sessionId: "replay-session",
    deviceId: "glasses-1",
    encounterId: "encounter-8",
  });
  assert.deepEqual(result.corrections, []);
});

test("invalid ids fall back and blank encounter ids are omitted", () => {
  const result = resolveRuntimeIdentity({ userId: "has spaces", deviceId: "", encounterId: "" }, "pet", {
    createSessionId: () => "generated-session",
  });

  assert.equal(result.identity.userId, "local-user");
  assert.equal(result.identity.deviceId, "desktop-pet");
  assert.equal("encounterId" in result.identity, false);
  assert.deepEqual(result.corrections.map((item) => item.field), ["userId", "deviceId"]);
});
