import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionRegistryLifecycle } from "./ActionRegistryLifecycle";
import type { ActionRegistration } from "./ActionRegistration";

function registration(
  avatarId: string,
  resource: string,
  provenance: ActionRegistration["provenance"] = "builtin",
): ActionRegistration {
  return {
    avatarId,
    avatarKind: "live2d",
    semantic: "greet",
    implementation: { kind: "live2d_motion", resource },
    loop: false,
    confidence: 0.8,
    provenance,
  };
}

test("lifecycle reuses unchanged registrations and refreshes changed profiles", () => {
  const lifecycle = new ActionRegistryLifecycle();
  const first = lifecycle.synchronizeAvatar("a", [registration("a", "Wave")], { synchronizedAt: 1_000 });
  const unchanged = lifecycle.synchronizeAvatar("a", [registration("a", "Wave")], { synchronizedAt: 2_000 });
  const changed = lifecycle.synchronizeAvatar("a", [registration("a", "Greeting")], { synchronizedAt: 3_000 });

  assert.equal(first.generation, 1);
  assert.equal(unchanged.generation, 1);
  assert.equal(unchanged.synchronizedAt, 1_000);
  assert.equal(changed.generation, 2);
  assert.equal(changed.synchronizedAt, 3_000);
  assert.equal(lifecycle.resolve("a", "greet").registration?.implementation.resource, "Greeting");
});

test("model scopes stay isolated and ignore registrations from other avatars", () => {
  const lifecycle = new ActionRegistryLifecycle();
  lifecycle.synchronizeAvatar("a", [registration("a", "WaveA"), registration("b", "WrongScope")]);
  lifecycle.synchronizeAvatar("b", [registration("b", "WaveB")]);

  assert.equal(lifecycle.snapshot("a")?.registrationCount, 1);
  assert.equal(lifecycle.resolve("a", "greet").registration?.implementation.resource, "WaveA");
  assert.equal(lifecycle.resolve("b", "greet").registration?.implementation.resource, "WaveB");
  assert.deepEqual(lifecycle.listSnapshots().map((snapshot) => snapshot.avatarId), ["a", "b"]);
});

test("session switches and disconnects prune only unused model registries", () => {
  const lifecycle = new ActionRegistryLifecycle();
  lifecycle.synchronizeAvatar("a", [registration("a", "WaveA")]);
  lifecycle.synchronizeAvatar("b", [registration("b", "WaveB")]);
  lifecycle.attachSession("session-1", "a");
  lifecycle.attachSession("session-2", "a");

  lifecycle.attachSession("session-1", "b");
  assert.deepEqual(lifecycle.snapshot("a")?.sessionIds, ["session-2"]);
  assert.deepEqual(lifecycle.snapshot("b")?.sessionIds, ["session-1"]);

  lifecycle.detachSession("session-2");
  assert.equal(lifecycle.snapshot("a"), undefined);
  assert.equal(lifecycle.resolve("a", "greet").status, "noop");
  assert.equal(lifecycle.resolve("b", "greet").status, "resolved");

  lifecycle.detachSession("session-1");
  assert.equal(lifecycle.snapshot("b"), undefined);
});

test("explicit invalidation forces a rebuild without losing generation history", () => {
  const lifecycle = new ActionRegistryLifecycle();
  lifecycle.synchronizeAvatar("a", [registration("a", "Wave")], { synchronizedAt: 1_000 });
  assert.equal(lifecycle.invalidateAvatar("a"), true);
  assert.equal(lifecycle.resolve("a", "greet").status, "noop");

  const rebuilt = lifecycle.synchronizeAvatar("a", [registration("a", "Wave")], { synchronizedAt: 2_000 });
  assert.equal(rebuilt.generation, 2);
  assert.equal(lifecycle.removeAvatar("a"), true);
  const importedAgain = lifecycle.synchronizeAvatar("a", [registration("a", "Wave")], { synchronizedAt: 3_000 });
  assert.equal(importedAgain.generation, 1);
});

test("待机轮换：同一次动作解析稳定，换一次才换片段，且不越过用户绑定", () => {
  const lifecycle = new ActionRegistryLifecycle();
  const base = { avatarId: "m", avatarKind: "pmx" as const, semantic: "idle" as const, loop: false,
    confidence: 0.6, provenance: "builtin" as const };
  lifecycle.synchronizeAvatar("m", [
    { ...base, implementation: { kind: "mmd_motion" as const, resource: "idleA" } },
    { ...base, implementation: { kind: "mmd_motion" as const, resource: "idleB" } },
    { ...base, implementation: { kind: "mmd_motion" as const, resource: "idleC" } },
  ], { synchronizedAt: 1_000 });

  const first = lifecycle.resolve("m", "idle", undefined, { variationKey: "idle-gesture:1000" });
  const again = lifecycle.resolve("m", "idle", undefined, { variationKey: "idle-gesture:1000" });
  assert.equal(first.registration?.implementation.resource, again.registration?.implementation.resource);

  const picked = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const r = lifecycle.resolve("m", "idle", undefined, { variationKey: `idle-gesture:${i * 977}` });
    picked.add(r.registration?.implementation.resource ?? "");
  }
  assert.equal(picked.size, 3, `应该三条都被轮到，实际 ${[...picked].join(",")}`);

  lifecycle.synchronizeAvatar("m", [
    { ...base, implementation: { kind: "mmd_motion" as const, resource: "idleA" } },
    { ...base, implementation: { kind: "mmd_motion" as const, resource: "idleB" } },
    { ...base, implementation: { kind: "mmd_motion" as const, resource: "userPick" },
      confidence: 1, provenance: "user_mapped" as const },
  ], { synchronizedAt: 2_000 });
  for (let i = 0; i < 20; i++) {
    const r = lifecycle.resolve("m", "idle", undefined, { variationKey: `idle-gesture:${i * 131}` });
    assert.equal(r.registration?.implementation.resource, "userPick");
  }
});
