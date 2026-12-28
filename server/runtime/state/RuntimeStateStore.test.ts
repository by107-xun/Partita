import assert from "node:assert/strict";
import { test } from "node:test";
import { createInitialRuntimeState } from "./RuntimeState";
import { RuntimeStateStore } from "./RuntimeStateStore";
import type { RuntimeIdentity } from "./RuntimeIdentity";

function identity(sessionId: string, conversationId = "default", deviceId = "desktop-pet"): RuntimeIdentity {
  return { userId: "local-user", companionId: "partita", conversationId, sessionId, deviceId };
}

function seed(value: RuntimeIdentity) {
  return {
    history: [{ role: "system" as const, content: "persona" }],
    state: createInitialRuntimeState(value, 1_000),
  };
}

test("pet and admin attach to the same default conversation runtime", () => {
  const store = new RuntimeStateStore();
  const pet = identity("pet-session");
  const admin = identity("admin-session", "default", "desktop-admin");

  const petRuntime = store.attach(pet, seed);
  const adminRuntime = store.attach(admin, seed);

  assert.equal(adminRuntime, petRuntime);
  assert.equal(store.attachedSessionCount(pet), 2);
  assert.notEqual(pet.sessionId, admin.sessionId);
});

test("different conversation ids remain isolated", () => {
  const store = new RuntimeStateStore();
  const first = store.attach(identity("session-a", "conversation-a"), seed);
  const second = store.attach(identity("session-b", "conversation-b"), seed);

  first.history.push({ role: "user", content: "only in A" });
  assert.notEqual(first, second);
  assert.equal(second.history.length, 1);
  assert.equal(store.getByKey(first.key), first);
  assert.equal(store.getByKey(second.key), second);
});

test("initializer runs once and runtime survives all connections detaching", () => {
  const store = new RuntimeStateStore();
  const pet = identity("pet-session");
  const admin = identity("admin-session", "default", "desktop-admin");
  let loads = 0;
  const initialize = (value: RuntimeIdentity) => {
    loads += 1;
    return seed(value);
  };

  const first = store.attach(pet, initialize);
  store.attach(admin, initialize);
  store.detach(pet);
  store.detach(admin);
  const reconnected = store.attach(identity("new-session"), initialize);

  assert.equal(loads, 1);
  assert.equal(reconnected, first);
});

test("same-conversation tasks are serialized without losing turns", async () => {
  const runtime = new RuntimeStateStore().attach(identity("session-a"), seed);
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const order: string[] = [];

  const first = runtime.enqueue(async (current) => {
    order.push("first:start");
    current.history.push({ role: "user", content: "first" });
    await firstCanFinish;
    current.history.push({ role: "assistant", content: "reply first" });
    order.push("first:end");
  });
  const second = runtime.enqueue(async (current) => {
    order.push("second:start");
    current.history.push({ role: "user", content: "second" });
    current.history.push({ role: "assistant", content: "reply second" });
  });

  await Promise.resolve();
  assert.deepEqual(order, ["first:start"]);
  releaseFirst();
  await Promise.all([first, second]);

  assert.deepEqual(order, ["first:start", "first:end", "second:start"]);
  assert.deepEqual(runtime.history.slice(1).map((turn) => turn.content), [
    "first", "reply first", "second", "reply second",
  ]);
});
