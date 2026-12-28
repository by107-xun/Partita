import assert from "node:assert/strict";
import { test } from "node:test";
import type { BehaviorIntent } from "../../../../shared/behavior/BehaviorTypes";
import { resolveAction } from "../resolver/ActionResolver";
import { ActionRegistry } from "../semantic/ActionRegistry";
import type { ActionRegistration } from "../semantic/ActionRegistration";
import {
  ActionClaimLeaseTracker,
  planChannelOwnership,
} from "./ChannelOwnershipPolicy";

function behaviorIntent(gesturePriority = 50): BehaviorIntent {
  return {
    schemaVersion: 1,
    intentId: "intent-ownership",
    generatedAt: 1_000,
    stateRevision: 4,
    gaze: {
      value: { target: { kind: "user", id: "owner" }, intensity: 0.9 },
      priority: 80,
      source: "attention",
      reason: ["attention_user"],
    },
    expression: {
      value: { emotion: "calm", intensity: 0.4 },
      priority: 40,
      source: "activity",
      reason: ["activity_listening"],
    },
    posture: {
      value: { stance: "attentive", intensity: 0.7 },
      priority: 60,
      source: "activity",
      reason: ["activity_listening"],
    },
    gesture: {
      value: { semanticAction: "small_wave", intensity: 0.7 },
      priority: gesturePriority,
      source: gesturePriority >= 90 ? "reflex" : "event_accent",
      reason: ["greeting"],
      candidateId: "gesture-token",
    },
    spatial: {
      value: { anchor: "current" },
      priority: 10,
      source: "idle",
      reason: ["desktop_anchor"],
    },
  };
}

function registration(claims?: ActionRegistration["claims"]): ActionRegistration {
  return {
    avatarId: "avatar",
    avatarKind: "live2d",
    semantic: "small_wave",
    implementation: { kind: "live2d_motion", resource: "Wave" },
    loop: false,
    ...(claims ? { claims } : {}),
    confidence: 1,
    provenance: "builtin",
  };
}

function resolution(claims?: ActionRegistration["claims"]) {
  const registry = new ActionRegistry();
  registry.register(registration(claims));
  return resolveAction(registry, "avatar", "small_wave");
}

test("legacy motions keep gaze and expression protected while sharing posture", () => {
  const plan = planChannelOwnership(behaviorIntent(), resolution(), { generatedAt: 1_100 });

  assert.equal(plan.action?.claimSource, "legacy_default");
  assert.equal(plan.action?.token, "gesture-token");
  assert.equal(plan.channels.gaze.owner, "behavior");
  assert.equal(plan.channels.gaze.mode, "protected");
  assert.equal(plan.channels.expression.owner, "behavior");
  assert.equal(plan.channels.posture.owner, "shared");
  assert.equal(plan.channels.posture.mode, "additive");
  assert.equal(plan.channels.gesture.owner, "action");
  assert.equal(plan.channels.spatial.owner, "behavior");
  assert.equal(plan.channels.blink.owner, "adapter_procedural");
  assert.equal(plan.motionProfile?.confidence, "unknown");
  assert.ok(plan.motionProfile?.protectedChannels.includes("blink"));
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
});

test("exclusive claims cannot steal a higher-priority channel", () => {
  const claims = { gaze: "exclusive" } as const;
  const denied = planChannelOwnership(behaviorIntent(50), resolution(claims), { generatedAt: 1_100 });
  const accepted = planChannelOwnership(behaviorIntent(90), resolution(claims), { generatedAt: 1_100 });

  assert.equal(denied.channels.gaze.owner, "behavior");
  assert.match(denied.channels.gaze.reason[0], /lower/);
  assert.equal(accepted.channels.gaze.owner, "action");
  assert.equal(accepted.channels.gaze.mode, "exclusive");
  assert.equal(accepted.action?.claimSource, "declared");
});

test("no gesture leaves behavior baselines and procedural blink in control", () => {
  const intent = behaviorIntent();
  delete intent.gesture;
  const plan = planChannelOwnership(intent, undefined, { generatedAt: 1_100 });

  assert.equal(plan.action, undefined);
  assert.equal(plan.channels.gaze.owner, "behavior");
  assert.equal(plan.channels.gesture.owner, "none");
  assert.equal(plan.channels.blink.mode, "procedural");
});

test("procedural touch fallback may add a bounded head reaction without taking gaze ownership", () => {
  const intent = behaviorIntent(90);
  intent.gesture!.value.semanticAction = "touch_reaction";
  const plan = planChannelOwnership(intent, undefined, { generatedAt: 1_100 });

  assert.equal(plan.action?.claimSource, "fallback_default");
  assert.equal(plan.action?.claims.gaze, "additive");
  assert.equal(plan.channels.gaze.owner, "shared");
  assert.equal(plan.channels.gaze.mode, "additive");
  assert.equal(plan.action?.claims.posture, "additive");
  assert.equal(plan.action?.claims.spatial, "none");
});

test("action claim leases release once and request the latest baseline", () => {
  const tracker = new ActionClaimLeaseTracker();
  const plan = planChannelOwnership(behaviorIntent(), resolution(), { generatedAt: 1_100 });

  assert.equal(tracker.acquire(plan), true);
  assert.equal(tracker.acquire(plan), false);
  assert.equal(tracker.activePlans().length, 1);
  const first = tracker.release("gesture-token", "completed", 1_500);
  const second = tracker.release("gesture-token", "completed_duplicate", 1_600);

  assert.equal(first.released, true);
  assert.equal(first.restore, "recompute_latest_behavior_intent");
  assert.equal(second.released, false);
  assert.equal(second.status, "already_released");
  assert.equal(tracker.activePlans().length, 0);
});

test("scanned asset writes remain separate from declared action permissions", () => {
  const registry = new ActionRegistry();
  const scanned = registration({ gesture: "exclusive" });
  scanned.controlProfile = {
    schemaVersion: 1,
    profileId: "acp:wave",
    sourceFormat: "fbx",
    clipName: "Wave",
    motionClass: "gesture",
    durationSec: 1,
    tracks: [
      { binding: "Head.quaternion", targetName: "Head", property: "quaternion", valueType: "quaternion", keyframeCount: 2, endpointDelta: 0.1, regions: ["head_neck"] },
      { binding: "RightArm.quaternion", targetName: "RightArm", property: "quaternion", valueType: "quaternion", keyframeCount: 2, endpointDelta: 0.3, regions: ["arms_hands"] },
    ],
    touchedBones: ["Head", "RightArm"],
    touchedRegions: ["head_neck", "arms_hands"],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: false, headNeck: true, armsHands: true, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "low", reason: "fixture" },
    normalization: { skeletonNamespace: "generic", sourceUpAxis: "unknown", rootMotionPolicy: "preserve", trackBindingsNormalized: true },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-12T00:00:00.000Z" },
  };
  registry.register(scanned);
  const plan = planChannelOwnership(behaviorIntent(), resolveAction(registry, "avatar", "small_wave"), { generatedAt: 1_100 });

  assert.equal(plan.action?.claims.gesture, "exclusive");
  assert.equal(plan.action?.claims.gaze, "none");
  assert.deepEqual(plan.motionProfile?.affectedChannels.sort(), ["gaze", "gesture", "posture"]);
  assert.equal(plan.motionProfile?.trackBindings.length, 2);
});
