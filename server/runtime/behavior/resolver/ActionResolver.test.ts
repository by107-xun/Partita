import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAction } from "./ActionResolver";
import { ActionRegistry } from "../semantic/ActionRegistry";

function registryWithGreet(): ActionRegistry {
  const registry = new ActionRegistry();
  registry.register({
    avatarId: "avatar",
    avatarKind: "vrm",
    semantic: "greet",
    implementation: { kind: "embedded_clip", resource: "Wave" },
    loop: false,
    claims: { gaze: "none", posture: "additive", gesture: "exclusive" },
    confidence: 1,
    provenance: "builtin",
  });
  return registry;
}

test("resolver returns direct actions and explainable fallback paths", () => {
  const registry = registryWithGreet();
  const direct = resolveAction(registry, "avatar", "greet");
  const fallback = resolveAction(registry, "avatar", "small_wave");

  assert.equal(direct.reason, "direct");
  assert.equal(direct.registration?.implementation.resource, "Wave");
  assert.equal(direct.registration?.claims?.gaze, "none");
  assert.equal(fallback.reason, "fallback");
  assert.deepEqual(fallback.path, ["small_wave", "greet"]);
  assert.equal(fallback.resolvedSemantic, "greet");
});

test("resolver returns a safe no-op for missing and cyclic fallbacks", () => {
  const registry = new ActionRegistry();
  const missing = resolveAction(registry, "avatar", "touch_reaction", {});
  const cycle = resolveAction(registry, "avatar", "greet", { greet: "small_wave", small_wave: "greet" });

  assert.equal(missing.status, "noop");
  assert.equal(missing.reason, "missing");
  assert.equal(cycle.status, "noop");
  assert.equal(cycle.reason, "cycle");
  assert.deepEqual(cycle.path, ["greet", "small_wave", "greet"]);
});
