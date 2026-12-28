import assert from "node:assert/strict";
import { test } from "node:test";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import { actionRegistrationsFromProfile, buildAvatarCapabilityProfile, planAvatarBehavior } from "./AvatarCapabilityAdapter";
import { adaptAvatarBehavior } from "./AvatarBehaviorFacade";
import { ActionRegistryLifecycle } from "../behavior/semantic/ActionRegistryLifecycle";

function intent(): BehaviorIntent {
  return {
    schemaVersion: 1,
    intentId: "behavior:mmd:1",
    generatedAt: 1_000,
    stateRevision: 1,
    gaze: { value: { target: { kind: "user", id: "owner" }, intensity: 0.8 }, priority: 80, source: "attention", reason: ["user"] },
    expression: { value: { emotion: "happy", intensity: 0.8 }, priority: 50, source: "event_accent", reason: ["reply"] },
    gesture: { value: { semanticAction: "nod", intensity: 0.7 }, priority: 50, source: "event_accent", reason: ["agree"] },
    speech: { value: { mode: "speaking" }, priority: 60, source: "activity", reason: ["speaking"] },
    spatial: { value: { anchor: "current" }, priority: 10, source: "idle", reason: ["baseline"] },
  };
}

function mmdProfile() {
  return buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.pmx",
    reported: true,
    motionNames: ["vmd:aabbccddeeff:0"],
    assets: [{ name: "vmd:aabbccddeeff:0", kind: "action", triggers: ["点头"] }],
  });
}

test("MMD 门面只把 gesture 交给行为链，表情/眼神留在渲染器本地", () => {
  const profile = mmdProfile();
  assert.equal(profile.bodyKind, "pmx");
  const registry = new ActionRegistryLifecycle();
  registry.synchronizeAvatar(profile.modelId, actionRegistrationsFromProfile(profile), { synchronizedAt: 1_000 });

  const plan = planAvatarBehavior(intent(), profile, 1_100, registry);
  const facade = adaptAvatarBehavior(intent(), plan, 1_100);
  assert.equal(facade.adapter, "mmd");

  const all = [...facade.commands, ...facade.skipped];
  const byChannel = (channel: string) => all.find((command) => command.channel === channel);

  const gesture = byChannel("gesture");
  assert.equal(gesture?.operation, "mmd.motion.play");
  assert.notEqual(gesture?.mode, "noop");

  assert.equal(byChannel("expression")?.status, "unsupported");
  assert.equal(byChannel("gaze")?.status, "unsupported");

  const writers = all.filter((command) => command.mode === "replace" || command.mode === "additive");
  assert.deepEqual([...new Set(writers.map((command) => command.channel))], ["gesture"]);
});

test("MMD 没有绑定动作时不会假装能播", () => {
  const empty = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.pmx",
    reported: true,
    motionNames: [],
    assets: [],
  });
  const registry = new ActionRegistryLifecycle();
  registry.synchronizeAvatar(empty.modelId, actionRegistrationsFromProfile(empty), { synchronizedAt: 1_000 });
  const plan = planAvatarBehavior(intent(), empty, 1_100, registry);
  const facade = adaptAvatarBehavior(intent(), plan, 1_100);
  const gesture = [...facade.commands, ...facade.skipped].find((command) => command.channel === "gesture");
  assert.notEqual(gesture?.status, "resolved");
});
