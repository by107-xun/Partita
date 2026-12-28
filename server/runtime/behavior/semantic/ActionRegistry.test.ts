import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionRegistry } from "./ActionRegistry";
import type { ActionProvenance, ActionRegistration } from "./ActionRegistration";

function registration(avatarId: string, provenance: ActionProvenance, resource: string, confidence = 0.8): ActionRegistration {
  return {
    avatarId,
    avatarKind: "live2d",
    semantic: "greet",
    implementation: { kind: "live2d_motion", resource },
    loop: false,
    confidence,
    provenance,
  };
}

test("registry isolates avatars and ranks provenance before confidence", () => {
  const registry = new ActionRegistry();
  registry.registerMany([
    registration("a", "procedural", "procedural", 1),
    registration("a", "ai_classified", "ai", 1),
    registration("a", "builtin", "builtin", 0.2),
    registration("a", "user_mapped", "user", 0.1),
    registration("b", "builtin", "other-avatar", 1),
  ]);

  assert.deepEqual(registry.resolveCandidates("a", "greet").map((item) => item.implementation.resource), ["user", "builtin", "ai", "procedural"]);
  assert.deepEqual(registry.resolveCandidates("b", "greet").map((item) => item.implementation.resource), ["other-avatar"]);
});

test("registry replaces exact duplicates and clears one avatar scope", () => {
  const registry = new ActionRegistry();
  registry.register(registration("a", "builtin", "wave", 0.4));
  const updated: ActionRegistration = {
    ...registration("a", "builtin", "wave", 0.9),
    claims: { gaze: "none", posture: "additive", gesture: "exclusive" },
  };
  registry.register(updated);
  updated.claims!.gesture = "none";
  registry.register(registration("b", "builtin", "wave", 0.7));

  assert.equal(registry.list("a").length, 1);
  assert.equal(registry.list("a")[0].confidence, 0.9);
  assert.equal(registry.list("a")[0].claims?.gesture, "exclusive");
  assert.equal(registry.clearAvatar("a"), true);
  assert.equal(registry.list("a").length, 0);
  assert.equal(registry.list("b").length, 1);
});

test("explicit baseline and micro resources cannot resolve as transient idle gestures", () => {
  const registry = new ActionRegistry();
  registry.registerMany([
    { ...registration("a", "builtin", "Default"), semantic: "idle", idleClass: "baseline", loop: true },
    { ...registration("a", "builtin", "Breath"), semantic: "idle", idleClass: "micro", loop: true },
  ]);
  assert.deepEqual(registry.resolveCandidates("a", "idle"), []);

  registry.register({
    ...registration("a", "builtin", "Stretch"),
    semantic: "idle",
    idleClass: "gesture",
    loop: false,
  });
  assert.equal(registry.resolveCandidates("a", "idle")[0]?.implementation.resource, "Stretch");
});

test("performance metadata is copied into the canonical registry", () => {
  const registry = new ActionRegistry();
  const item: ActionRegistration = {
    ...registration("a", "builtin", "Dance"),
    implementation: { kind: "vrma_clip", resource: "Dance.vrma" },
    performance: {
      releasePolicy: { mode: "fade_to_latest_baseline", fadeOutMs: 300 },
      fingerCoverage: {
        clipHasFingerTracks: true,
        left: { sourceAvailableBones: 1, targetAvailableBones: 1, authoredTracks: 1, mappedTracks: 1, mappedBones: 1, ratio: 1, state: "mapped" },
        right: { sourceAvailableBones: 0, targetAvailableBones: 0, authoredTracks: 0, mappedTracks: 0, mappedBones: 0, ratio: 0, state: "absent" },
      },
    },
  };
  registry.register(item);
  item.performance!.releasePolicy!.fadeOutMs = 999;
  item.performance!.fingerCoverage!.left.state = "unmapped";

  const stored = registry.list("a")[0];
  assert.equal(stored.performance?.releasePolicy?.fadeOutMs, 300);
  assert.equal(stored.performance?.fingerCoverage?.left.state, "mapped");
});
