import assert from "node:assert/strict";
import { test } from "node:test";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import { actionRegistrationsFromProfile, buildAvatarCapabilityProfile, capabilityAssetsFromReport, inferAvatarBodyKind, planAvatarBehavior } from "./AvatarCapabilityAdapter";
import { ActionRegistryLifecycle } from "../behavior/semantic/ActionRegistryLifecycle";
import { ActionRegistry } from "../behavior/semantic/ActionRegistry";
import type { CapabilityManifest } from "../../../shared/embodiment/AssetCapabilities";
import { FORMAT_ADAPTER_DIRECTIONS } from "../../../shared/embodiment/AssetCapabilities";

function intent(): BehaviorIntent {
  return {
    schemaVersion: 1,
    intentId: "behavior:1",
    generatedAt: 1_000,
    stateRevision: 1,
    gaze: { value: { target: { kind: "user", id: "owner" }, intensity: 0.8 }, priority: 80, source: "attention", reason: ["user"] },
    expression: { value: { emotion: "happy", intensity: 0.8 }, priority: 50, source: "event_accent", reason: ["reply"] },
    posture: { value: { stance: "engaged", intensity: 0.7 }, priority: 60, source: "activity", reason: ["speaking"] },
    gesture: { value: { semanticAction: "small_wave", intensity: 0.7 }, priority: 50, source: "event_accent", reason: ["greet"] },
    speech: { value: { mode: "speaking" }, priority: 60, source: "activity", reason: ["speaking"] },
    spatial: { value: { anchor: "current" }, priority: 10, source: "idle", reason: ["baseline"] },
  };
}

test("avatar kind inference is centralized and conservative", () => {
  assert.equal(inferAvatarBodyKind("http://local/model.model3.json"), "live2d");
  assert.equal(inferAvatarBodyKind("avatar.vrm?rev=1"), "vrm");
  assert.equal(inferAvatarBodyKind("avatar.glb"), "gltf");
  assert.equal(inferAvatarBodyKind("avatar.pmx"), "pmx");
  assert.equal(inferAvatarBodyKind("character.sprite.json"), "sprite");
  assert.equal(inferAvatarBodyKind(""), "unknown");
});

test("Live2D plan prefers user-mapped expression and semantic action resources", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "model.model3.json",
    motionNames: ["wave_motion"],
    assets: [
      { name: "happy_high", kind: "emotion", emotion: "happy", intensity: "high" },
      { name: "wave_motion", kind: "action", triggers: ["挥手", "你好"] },
    ],
  });
  const result = planAvatarBehavior(intent(), profile, 1_100);

  assert.equal(result.channels.expression.status, "resolved");
  assert.equal(result.channels.expression.resourceName, "happy_high");
  assert.equal(result.channels.gesture.status, "resolved");
  assert.equal(result.channels.gesture.resourceName, "wave_motion");
  assert.equal(result.channels.gaze.operation, "live2d_gaze");
  assert.equal(result.channelOwnership.channels.gaze.owner, "behavior");
  assert.equal(result.channelOwnership.channels.expression.owner, "behavior");
  assert.equal(result.channelOwnership.channels.posture.owner, "shared");
  assert.equal(result.channelOwnership.channels.gesture.owner, "action");
  assert.equal(result.channelOwnership.channels.blink.owner, "adapter_procedural");
});

test("VRM and Sprite plans disclose semantic fallbacks instead of claiming missing motions", () => {
  const vrmAssets = capabilityAssetsFromReport({ modelId: "avatar.vrm", bodyKind: "vrm", expressions: ["happy", "aa", "blink"], animations: [] });
  const spriteAssets = capabilityAssetsFromReport({ modelId: "avatar.sprite.json", bodyKind: "sprite", states: ["default", "happy", "speaking"] });
  const vrm = planAvatarBehavior(intent(), buildAvatarCapabilityProfile({ modelId: "avatar.vrm", assets: vrmAssets, reported: true }), 1_100);
  const sprite = planAvatarBehavior(intent(), buildAvatarCapabilityProfile({ modelId: "avatar.sprite.json", assets: spriteAssets, reported: true }), 1_100);

  assert.equal(vrm.channels.expression.operation, "vrm_expression");
  assert.equal(vrm.channels.expression.resourceName, "happy");
  assert.equal(vrm.channels.gaze.status, "fallback");
  assert.equal(vrm.channels.gaze.operation, "gaze");
  assert.equal(vrm.channels.gesture.status, "fallback");
  assert.equal(vrm.channels.gesture.operation, "vrm_expression");
  assert.equal(vrm.channels.gesture.resourceName, "happy");
  assert.match(vrm.channels.gesture.reason[0], /small_wave -> greet -> happy/);
  assert.equal(vrm.channelOwnership.action?.claims.expression, "exclusive");
  assert.equal(vrm.channelOwnership.channels.expression.owner, "action");
  assert.equal(vrm.channelOwnership.channels.gesture.owner, "behavior");
  assert.equal(vrm.channelOwnership.motionProfile?.confidence, "declared");
  assert.equal(sprite.channels.expression.status, "resolved");
  assert.equal(sprite.channels.expression.operation, "sprite_state");
  assert.equal(sprite.channels.speech.status, "resolved");
  assert.equal(sprite.channels.gesture.status, "fallback");
  assert.equal(sprite.channels.gesture.resourceName, "happy");
  assert.equal(sprite.channels.gaze.status, "unsupported");
});

test("gesture resolution preserves user mappings over higher-confidence AI classifications", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "model.model3.json",
    motionNames: ["ai_wave", "my_gesture"],
    assets: [
      { name: "ai_wave", kind: "action", triggers: ["small_wave"], provenance: "ai_classified" },
      { name: "my_gesture", kind: "action", triggers: ["wave"], provenance: "user_mapped" },
    ],
  });
  const result = planAvatarBehavior(intent(), profile, 1_100);

  assert.equal(result.channels.gesture.status, "resolved");
  assert.equal(result.channels.gesture.resourceName, "my_gesture");
});

test("adapter planning reuses a model registry until its effective profile changes", () => {
  const lifecycle = new ActionRegistryLifecycle();
  const initial = buildAvatarCapabilityProfile({
    modelId: "model.model3.json",
    motionNames: ["wave"],
    assets: [{ name: "wave", kind: "action", triggers: ["small_wave"] }],
  });
  const changed = buildAvatarCapabilityProfile({
    modelId: "model.model3.json",
    motionNames: ["my_wave"],
    assets: [{ name: "my_wave", kind: "action", triggers: ["small_wave"], provenance: "user_mapped" }],
  });

  const first = planAvatarBehavior(intent(), initial, 1_100, lifecycle);
  const reused = planAvatarBehavior(intent(), initial, 1_200, lifecycle);
  const refreshed = planAvatarBehavior(intent(), changed, 1_300, lifecycle);

  assert.equal(first.actionRegistry.generation, 1);
  assert.equal(reused.actionRegistry.generation, 1);
  assert.equal(refreshed.actionRegistry.generation, 2);
  assert.equal(refreshed.channels.gesture.resourceName, "my_wave");
});

test("capability reports preserve real animation and sprite state names", () => {
  const vrm = capabilityAssetsFromReport({
    modelId: "avatar.vrm",
    bodyKind: "vrm",
    expressions: ["happy", "aa", "customSmile"],
    animations: ["Wave", "Idle"],
  });
  const sprite = capabilityAssetsFromReport({
    modelId: "avatar.sprite.json",
    bodyKind: "sprite",
    states: ["default", "petting", "thinking", "sad"],
  });

  assert.deepEqual(vrm.map((asset) => asset.name), ["happy", "customSmile", "Wave", "Idle"]);
  assert.equal(vrm.find((asset) => asset.name === "Wave")?.kind, "action");
  assert.equal(vrm.find((asset) => asset.name === "Idle")?.kind, "idle");
  assert.equal(sprite.find((asset) => asset.name === "petting")?.kind, "tap");
  assert.equal(sprite.find((asset) => asset.name === "sad")?.emotion, "sad");
});

test("capability manifests retain native extensions and future format adapter directions", () => {
  const manifest: CapabilityManifest = {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    sourceFormat: "vrm",
    semantic: { channels: { expression: { support: "native", implementations: ["customSmile"] } } },
    native: {
      capabilities: [
        { id: "expression:customSmile", kind: "expression", name: "customSmile", namespace: "vrm.expression", renderer: "vrm" },
        { id: "extension:vendor", kind: "extension", name: "VENDOR_character_fx", namespace: "gltf.extension", renderer: "vrm" },
      ],
      animationProfiles: [],
      preservedUnknownExtensions: ["VENDOR_character_fx"],
    },
    adapters: [{ id: "vrm-native-three", kind: "native", status: "active", modelFormats: ["vrm"], motionFormats: ["embedded_animation"] }],
    generatedAt: "2026-08-12T00:00:00.000Z",
  };
  const profile = buildAvatarCapabilityProfile({ modelId: "avatar.vrm", capabilityManifest: manifest });

  assert.equal(profile.capabilityManifest?.native.capabilities[0]?.name, "customSmile");
  assert.deepEqual(profile.capabilityManifest?.native.preservedUnknownExtensions, ["VENDOR_character_fx"]);
  assert.equal(FORMAT_ADAPTER_DIRECTIONS.some((adapter) => adapter.modelFormats.includes("pmx") && adapter.status === "planned"), true);
  assert.equal(FORMAT_ADAPTER_DIRECTIONS.some((adapter) => adapter.motionFormats.includes("fbx") && adapter.status === "active"), true);
  assert.equal(FORMAT_ADAPTER_DIRECTIONS.some((adapter) => adapter.motionFormats.includes("vmd")), true);
  assert.equal(FORMAT_ADAPTER_DIRECTIONS.some((adapter) => adapter.motionFormats.includes("bvh")), true);
});

test("animation control profiles prevent locomotion and authored performances from becoming generic gestures", () => {
  const base = {
    schemaVersion: 1 as const,
    durationSec: 2,
    tracks: [{ binding: "Hips.position", targetName: "Hips", property: "position", valueType: "vector" as const, keyframeCount: 2, endpointDelta: 2, regions: ["hips" as const] }],
    touchedBones: ["Hips"],
    touchedRegions: ["hips" as const],
    writes: { rootTranslation: true, rootRotation: false, hips: true, torso: false, headNeck: false, armsHands: false, legs: true, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "low" as const, reason: "fixture" },
    normalization: { skeletonNamespace: "generic" as const, sourceUpAxis: "unknown" as const, rootMotionPolicy: "preserve" as const, trackBindingsNormalized: true as const },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-12T00:00:00.000Z" },
  };
  const assets = capabilityAssetsFromReport({
    modelId: "avatar.glb",
    bodyKind: "gltf",
    animations: ["Walk", "Hero Performance", "Wave"],
    animationProfiles: [
      { ...base, profileId: "walk", sourceFormat: "embedded_animation", clipName: "Walk", motionClass: "locomotion" },
      { ...base, profileId: "show", sourceFormat: "embedded_animation", clipName: "Hero Performance", motionClass: "authored_performance" },
      { ...base, profileId: "wave", sourceFormat: "embedded_animation", clipName: "Wave", motionClass: "gesture", writes: { ...base.writes, rootTranslation: false, hips: false, legs: false, armsHands: true } },
    ],
  });

  assert.equal(assets.find((asset) => asset.name === "Walk")?.kind, "other");
  assert.equal(assets.find((asset) => asset.name === "Hero Performance")?.kind, "other");
  assert.equal(assets.find((asset) => asset.name === "Wave")?.kind, "action");
});

test("explicit semantic performance capability resolves through the VRMA backend", () => {
  const base = {
    schemaVersion: 1 as const,
    profileId: "vrma-happy",
    sourceAssetId: "source:vrma",
    sourceFormat: "vrma" as const,
    clipName: "vrma:asset:0",
    motionClass: "authored_performance" as const,
    durationSec: 2,
    tracks: [{ binding: "LeftArm.quaternion", targetName: "LeftArm", property: "quaternion", valueType: "quaternion" as const, keyframeCount: 2, endpointDelta: 0.2, regions: ["arms_hands" as const] }],
    touchedBones: ["LeftArm"],
    touchedRegions: ["arms_hands" as const],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: false, headNeck: false, armsHands: true, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "low" as const, reason: "fixture" },
    normalization: { skeletonNamespace: "vrm_humanoid" as const, sourceUpAxis: "y" as const, rootMotionPolicy: "preserve" as const, trackBindingsNormalized: true as const },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-14T00:00:00.000Z" },
  };
  const manifest: CapabilityManifest = {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    sourceFormat: "vrm",
    semantic: { channels: { gesture: { support: "mapped", implementations: [base.clipName] } } },
    native: { capabilities: [], animationProfiles: [], preservedUnknownExtensions: [] },
    motionAssets: [{ sourceAssetId: "source:vrma", format: "vrma", clipName: base.clipName, motionClass: "authored_performance", semanticActions: ["happy"], fidelity: "compatible_authored" }],
    adapters: [],
    generatedAt: "2026-08-14T00:00:00.000Z",
  };
  const report = { modelId: "avatar.vrm", bodyKind: "vrm" as const, animations: [base.clipName], animationProfiles: [base], capabilityManifest: manifest };
  const assets = capabilityAssetsFromReport(report);
  const profile = buildAvatarCapabilityProfile({ modelId: report.modelId, assets, reported: true, capabilityManifest: manifest });
  const happy = intent();
  happy.gesture = { value: { semanticAction: "happy", intensity: 0.8 }, priority: 70, source: "event_accent", reason: ["celebrate"] };
  const planned = planAvatarBehavior(happy, profile, 1_100, new ActionRegistryLifecycle());

  assert.equal(assets[0]?.kind, "action");
  assert.deepEqual(assets[0]?.triggers, ["happy"]);
  assert.equal(planned.channels.gesture.operation, "authored_performance");
  assert.equal(planned.channels.gesture.resourceName, base.clipName);
  assert.equal(planned.channelOwnership.action?.claims.gesture, "exclusive");
  assert.equal(planned.channelOwnership.action?.claims.spatial, "none");
});

test("native embedded performance wins the shared resolver and shared performance operation", () => {
  const makeProfile = (clipName: string, sourceFormat: "embedded_animation" | "vrma") => ({
    schemaVersion: 1 as const,
    profileId: `profile:${clipName}`,
    sourceAssetId: `source:${clipName}`,
    sourceFormat,
    clipName,
    motionClass: "authored_performance" as const,
    durationSec: 2,
    tracks: [{ binding: `${clipName}.quaternion`, targetName: clipName, property: "quaternion", valueType: "quaternion" as const, keyframeCount: 2, endpointDelta: 0.2, regions: ["arms_hands" as const] }],
    touchedBones: [clipName],
    touchedRegions: ["arms_hands" as const],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: false, headNeck: false, armsHands: true, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "low" as const, reason: "fixture" },
    normalization: { skeletonNamespace: "vrm_humanoid" as const, sourceUpAxis: "y" as const, rootMotionPolicy: "preserve" as const, trackBindingsNormalized: true as const },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-14T00:00:00.000Z" },
  });
  const native = makeProfile("NativeHappy", "embedded_animation");
  const vrma = makeProfile("VrmaHappy", "vrma");
  const manifest: CapabilityManifest = {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    sourceFormat: "vrm",
    semantic: { channels: { gesture: { support: "native", implementations: [native.clipName, vrma.clipName] } } },
    native: { capabilities: [], animationProfiles: [native], preservedUnknownExtensions: [] },
    motionAssets: [
      { sourceAssetId: native.sourceAssetId, format: "embedded_animation", clipName: native.clipName, motionClass: "authored_performance", semanticActions: ["happy"], fidelity: "native_authored" },
      { sourceAssetId: vrma.sourceAssetId, format: "vrma", clipName: vrma.clipName, motionClass: "authored_performance", semanticActions: ["happy"], fidelity: "compatible_authored" },
    ],
    adapters: [],
    generatedAt: "2026-08-14T00:00:00.000Z",
  };
  const assets = capabilityAssetsFromReport({
    modelId: manifest.modelId,
    bodyKind: "vrm",
    animations: [native.clipName, vrma.clipName],
    animationProfiles: [native, vrma],
    capabilityManifest: manifest,
  });
  const profile = buildAvatarCapabilityProfile({ modelId: manifest.modelId, assets, reported: true, capabilityManifest: manifest });
  const happy = intent();
  happy.gesture = { value: { semanticAction: "happy" }, priority: 70, source: "event_accent", reason: ["fixture"] };
  const planned = planAvatarBehavior(happy, profile, 1_100, new ActionRegistryLifecycle());

  assert.equal(planned.channels.gesture.operation, "authored_performance");
  assert.equal(planned.channels.gesture.resourceName, native.clipName);
});

test("idle resources are classified without making motion assets cognitive state owners", () => {
  const live2d = buildAvatarCapabilityProfile({
    modelId: "avatar.model3.json",
    motionNames: ["Idle"],
    assets: [{ name: "Idle", kind: "idle" }],
  });
  const spriteAssets = capabilityAssetsFromReport({
    modelId: "avatar.sprite.json",
    bodyKind: "sprite",
    states: ["default"],
  });
  const sprite = buildAvatarCapabilityProfile({ modelId: "avatar.sprite.json", assets: spriteAssets, reported: true });
  const liveIdle = actionRegistrationsFromProfile(live2d).find((item) => item.semantic === "idle");
  const spriteIdle = actionRegistrationsFromProfile(sprite).find((item) => item.semantic === "idle");

  assert.equal(liveIdle?.idleClass, "gesture");
  assert.equal(liveIdle?.loop, false);
  assert.equal(spriteIdle?.idleClass, "baseline");
  assert.equal(spriteIdle?.loop, true);
});

test("★用户显式绑成待机的整段演出不该被 idleClass 筛掉", () => {
  const controlProfile = {
    profileId: "p-idle", clipName: "vrma:idle01:0", sourceFormat: "vrma" as const,
    motionClass: "authored_performance" as const, durationSec: 10, tracks: [], bodyRegions: [],
  } as unknown as import("../../../shared/embodiment/AssetCapabilities").AssetControlProfile;
  const profile = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: [],
    assets: [{ name: "vrma:idle01:0", kind: "other", semantic: ["idle"], provenance: "user_mapped", controlProfile }],
  });
  const registrations = actionRegistrationsFromProfile(profile);
  const idle = registrations.find((item) => item.semantic === "idle");
  assert.ok(idle, "显式绑定的待机应当产生注册");
  assert.equal(idle?.idleClass, "gesture");

  const registry = new ActionRegistry();
  for (const registration of registrations) registry.register(registration);
  assert.equal(registry.resolveCandidates(profile.modelId, "idle").length, 1, "过滤后仍要留下这条候选");
});

test("touch plans use each body type's existing fallback", () => {
  const touch = intent();
  touch.gesture = { value: { semanticAction: "touch_reaction", intensity: 0.8 }, priority: 90, source: "reflex", reason: ["touch"] };

  const live2d = planAvatarBehavior(touch, buildAvatarCapabilityProfile({ modelId: "model.model3.json" }), 1_100);
  const vrm = planAvatarBehavior(touch, buildAvatarCapabilityProfile({ modelId: "avatar.vrm" }), 1_100);
  const sprite = planAvatarBehavior(touch, buildAvatarCapabilityProfile({ modelId: "avatar.sprite.json" }), 1_100);

  assert.equal(live2d.channels.gesture.operation, "live2d_touch_fallback");
  assert.equal(vrm.channels.gesture.operation, "procedural_touch_reaction");
  assert.equal(sprite.channels.gesture.target, "petting");
});

test("a wave clip mislabeled as tap cannot replace the 3D touch reaction", () => {
  const waveProfile = {
    schemaVersion: 1 as const,
    profileId: "acp:wave",
    sourceAssetId: "source:wave",
    sourceFormat: "fbx" as const,
    clipName: "FBX/metarig|Wave",
    motionClass: "gesture" as const,
    durationSec: 2.04,
    tracks: [{ binding: "RightUpperArm.quaternion", targetName: "RightUpperArm", property: "quaternion", valueType: "quaternion" as const, keyframeCount: 20, endpointDelta: 0, regions: ["arms_hands" as const] }],
    touchedBones: ["RightUpperArm"],
    touchedRegions: ["arms_hands" as const],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: false, headNeck: false, armsHands: true, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: true, confidence: "high" as const, reason: "fixture" },
    normalization: { skeletonNamespace: "vrm_humanoid" as const, sourceUpAxis: "y" as const, rootMotionPolicy: "preserve" as const, trackBindingsNormalized: true as const },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-14T00:00:00.000Z" },
  };
  const profile = buildAvatarCapabilityProfile({
    modelId: "avatar.vrm",
    assets: [{ name: waveProfile.clipName, kind: "tap", controlProfile: waveProfile }],
    reported: true,
  });
  const touch = intent();
  touch.gesture = { value: { semanticAction: "touch_reaction", intensity: 0.8 }, priority: 90, source: "reflex", reason: ["touch"] };

  const registrations = actionRegistrationsFromProfile(profile);
  const planned = planAvatarBehavior(touch, profile, 1_100, new ActionRegistryLifecycle());

  assert.equal(registrations.some((item) => item.semantic === "touch_reaction"), false);
  assert.equal(planned.channels.gesture.operation, "procedural_touch_reaction");
});

test("AI labels cannot make an unreported 3D motion executable", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "avatar.vrm",
    assets: [
      { name: "Wave", kind: "action" },
      { name: "Sample_m04", kind: "tap", triggers: ["touch"] },
    ],
    motionNames: ["Wave"],
    reported: true,
  });

  assert.equal(profile.resources.find((item) => item.name === "Wave")?.executable, true);
  assert.equal(profile.resources.find((item) => item.name === "Sample_m04")?.executable, false);
  assert.equal(actionRegistrationsFromProfile(profile).some((item) => item.implementation.resource === "Sample_m04"), false);
});

test("long authored performances cannot register as short touch reflexes", () => {
  const longTouch = {
    schemaVersion: 1 as const,
    profileId: "vrma-long-touch",
    sourceAssetId: "source:long-touch",
    sourceFormat: "vrma" as const,
    clipName: "LongForwardBow",
    motionClass: "authored_performance" as const,
    durationSec: 4.6,
    tracks: [{ binding: "Spine.quaternion", targetName: "Spine", property: "quaternion", valueType: "quaternion" as const, keyframeCount: 2, endpointDelta: 0.8, regions: ["torso" as const] }],
    touchedBones: ["Spine"],
    touchedRegions: ["torso" as const],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: true, headNeck: true, armsHands: true, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "high" as const, reason: "fixture" },
    normalization: { skeletonNamespace: "vrm_humanoid" as const, sourceUpAxis: "y" as const, rootMotionPolicy: "preserve" as const, trackBindingsNormalized: true as const },
    scan: { scanner: "fixture", scannerVersion: "1", scannedAt: "2026-08-14T00:00:00.000Z" },
  };
  const manifest: CapabilityManifest = {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    sourceFormat: "vrm",
    semantic: { channels: { gesture: { support: "mapped", implementations: [longTouch.clipName] } } },
    native: { capabilities: [], animationProfiles: [], preservedUnknownExtensions: [] },
    motionAssets: [{ sourceAssetId: longTouch.sourceAssetId, format: "vrma", clipName: longTouch.clipName, motionClass: "authored_performance", semanticActions: ["touch_reaction"], fidelity: "compatible_authored" }],
    adapters: [],
    generatedAt: "2026-08-14T00:00:00.000Z",
  };
  const assets = capabilityAssetsFromReport({ modelId: manifest.modelId, bodyKind: "vrm", animations: [longTouch.clipName], animationProfiles: [longTouch], capabilityManifest: manifest });
  const profile = buildAvatarCapabilityProfile({ modelId: manifest.modelId, assets, reported: true, capabilityManifest: manifest });
  const touch = intent();
  touch.gesture = { value: { semanticAction: "touch_reaction", intensity: 0.8 }, priority: 90, source: "reflex", reason: ["touch"] };
  const registrations = actionRegistrationsFromProfile(profile);
  const planned = planAvatarBehavior(touch, profile, 1_100, new ActionRegistryLifecycle());

  assert.equal(registrations.some((item) => item.semantic === "touch_reaction" && item.implementation.resource === longTouch.clipName), false);
  assert.equal(planned.channels.gesture.operation, "procedural_touch_reaction");
  assert.equal(planned.channels.gesture.resourceName, undefined);
});

test("explicit user semantic binding beats keyword guessing and the wave heuristic", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: ["Wave", "Bow", "nod_short"],
    assets: [
      { name: "Wave", kind: "action" },
      { name: "Bow", kind: "action", semantic: ["touch_reaction"], provenance: "user_mapped" },
      { name: "nod_short", kind: "action" },
    ],
  });
  const registry = new ActionRegistryLifecycle();
  registry.synchronizeAvatar(profile.modelId, actionRegistrationsFromProfile(profile), { synchronizedAt: 1_000 });

  const touch = registry.resolve(profile.modelId, "touch_reaction");
  assert.equal(touch.registration?.implementation.resource, "Bow");
  assert.equal(touch.registration?.provenance, "user_mapped");
  assert.equal(touch.registration?.confidence, 1);

  const boundToWave = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: ["Wave"],
    assets: [{ name: "Wave", kind: "action", semantic: ["touch_reaction"], provenance: "user_mapped" }],
  });
  const waveRegistry = new ActionRegistryLifecycle();
  waveRegistry.synchronizeAvatar(boundToWave.modelId, actionRegistrationsFromProfile(boundToWave), { synchronizedAt: 1_000 });
  assert.equal(waveRegistry.resolve(boundToWave.modelId, "touch_reaction").registration?.implementation.resource, "Wave");

  assert.equal(registry.resolve(profile.modelId, "nod").registration?.implementation.resource, "nod_short");
});

test("explicit binding outranks a stale tap classification on another clip", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: ["Wave", "Bow"],
    assets: [
      { name: "Wave", kind: "tap", provenance: "user_mapped" },
      { name: "Bow", kind: "action", semantic: ["touch_reaction"], provenance: "user_mapped" },
    ],
  });
  const registry = new ActionRegistryLifecycle();
  registry.synchronizeAvatar(profile.modelId, actionRegistrationsFromProfile(profile), { synchronizedAt: 1_000 });
  assert.equal(registry.resolve(profile.modelId, "touch_reaction").registration?.implementation.resource, "Bow");

  const flipped = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: ["Wave", "Bow"],
    assets: [
      { name: "Bow", kind: "tap", provenance: "user_mapped" },
      { name: "Wave", kind: "action", semantic: ["touch_reaction"], provenance: "user_mapped" },
    ],
  });
  const flippedRegistry = new ActionRegistryLifecycle();
  flippedRegistry.synchronizeAvatar(flipped.modelId, actionRegistrationsFromProfile(flipped), { synchronizedAt: 1_000 });
  assert.equal(flippedRegistry.resolve(flipped.modelId, "touch_reaction").registration?.implementation.resource, "Wave");
});

test("semantic binding never grants执行资格给渲染器没上报过的资源", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: [],
    assets: [{ name: "GhostClip", kind: "action", semantic: ["touch_reaction"], provenance: "user_mapped" }],
  });
  assert.equal(profile.resources.find((resource) => resource.name === "GhostClip")?.executable, false);
});

test("用户显式绑定能让未分类的整段演出生效，但不给自动推断开口子", () => {
  const controlProfile = {
    profileId: "p1", clipName: "vrma:abc123:0", sourceFormat: "vrma" as const,
    motionClass: "authored_performance" as const, durationSec: 3.9, tracks: [], bodyRegions: [],
  } as unknown as import("../../../shared/embodiment/AssetCapabilities").AssetControlProfile;

  const bound = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: [],
    assets: [{ name: "vrma:abc123:0", kind: "other", semantic: ["think"], provenance: "user_mapped", controlProfile }],
  });
  const boundRegistry = new ActionRegistryLifecycle();
  boundRegistry.synchronizeAvatar(bound.modelId, actionRegistrationsFromProfile(bound), { synchronizedAt: 1_000 });
  assert.equal(boundRegistry.resolve(bound.modelId, "think").registration?.implementation.resource, "vrma:abc123:0");

  const unbound = buildAvatarCapabilityProfile({
    modelId: "http://local/avatar.vrm",
    reported: true,
    motionNames: [],
    assets: [{ name: "vrma:abc123:0", kind: "other", controlProfile }],
  });
  const unboundRegistry = new ActionRegistryLifecycle();
  unboundRegistry.synchronizeAvatar(unbound.modelId, actionRegistrationsFromProfile(unbound), { synchronizedAt: 1_000 });
  for (const semantic of ["think", "touch_reaction", "greet"] as const) {
    assert.equal(unboundRegistry.resolve(unbound.modelId, semantic).registration?.implementation.resource, undefined);
  }
});

test("retargeted FBX motions are matched by their real file name, not the content hash", () => {
  const profileOf = (sourceLabel: string, durationSec: number) => ({
    schemaVersion: 1 as const,
    profileId: `profile:${sourceLabel}`,
    sourceFormat: "fbx" as const,
    clipName: "fbx:b33d7efb61bc:0",
    sourceLabel,
    motionClass: "authored_performance" as const,
    durationSec,
    tracks: [],
    touchedBones: [],
    touchedRegions: [],
    writes: { rootTranslation: false, rootRotation: false, hips: false, torso: true, headNeck: true, armsHands: true, legs: false, facialMorphExpression: false },
    loop: { likelyLooping: false, confidence: "high" as const, reason: "one-shot" },
    normalization: { skeletonNamespace: "vrm_humanoid" as const, sourceUpAxis: "y" as const, rootMotionPolicy: "preserve" as const, trackBindingsNormalized: true as const },
    scan: { scanner: "test", scannerVersion: "1", scannedAt: "2026-08-18T00:00:00.000Z" },
  });

  const registrationsFor = (sourceLabel: string, durationSec: number) => actionRegistrationsFromProfile(buildAvatarCapabilityProfile({
    modelId: "avatar.vrm",
    reported: true,
    motionNames: ["fbx:b33d7efb61bc:0"],
    assets: [{ name: "fbx:b33d7efb61bc:0", kind: "action", controlProfile: profileOf(sourceLabel, durationSec) }],
  }));

  const greet = registrationsFor("greeting.fbx", 5.1);
  assert.ok(greet.some((item) => item.semantic === "greet"), "greeting.fbx 应该匹配到 greet");

  assert.equal(greet.some((item) => item.semantic === "touch_reaction"), false, "招手不该当摸头反应");

  assert.equal(
    registrationsFor("long_bow.fbx", 5.1).some((item) => item.semantic === "touch_reaction"),
    false,
    "5.1 秒的整段演出不该当摸头反应",
  );
});

test("a retargeted idle FBX is classified as idle from its file name", () => {
  const assets = capabilityAssetsFromReport({
    modelId: "avatar.vrm",
    bodyKind: "vrm",
    animations: ["fbx:ad79222691f7:0", "fbx:b33d7efb61bc:0"],
    animationProfiles: [
      {
        schemaVersion: 1, profileId: "p:idle", sourceFormat: "fbx",
        clipName: "fbx:ad79222691f7:0", sourceLabel: "standing idle.fbx",
        motionClass: "micro_modifier", durationSec: 16.63, tracks: [], touchedBones: [], touchedRegions: [],
        writes: { rootTranslation: false, rootRotation: false, hips: false, torso: true, headNeck: true, armsHands: true, legs: false, facialMorphExpression: false },
        loop: { likelyLooping: true, confidence: "high", reason: "loops" },
        normalization: { skeletonNamespace: "vrm_humanoid", sourceUpAxis: "y", rootMotionPolicy: "preserve", trackBindingsNormalized: true },
        scan: { scanner: "test", scannerVersion: "1", scannedAt: "2026-08-18T00:00:00.000Z" },
      },
      {
        schemaVersion: 1, profileId: "p:greet", sourceFormat: "fbx",
        clipName: "fbx:b33d7efb61bc:0", sourceLabel: "greeting.fbx",
        motionClass: "authored_performance", durationSec: 5.1, tracks: [], touchedBones: [], touchedRegions: [],
        writes: { rootTranslation: false, rootRotation: false, hips: false, torso: true, headNeck: true, armsHands: true, legs: false, facialMorphExpression: false },
        loop: { likelyLooping: false, confidence: "high", reason: "one-shot" },
        normalization: { skeletonNamespace: "vrm_humanoid", sourceUpAxis: "y", rootMotionPolicy: "preserve", trackBindingsNormalized: true },
        scan: { scanner: "test", scannerVersion: "1", scannedAt: "2026-08-18T00:00:00.000Z" },
      },
    ],
  });

  assert.equal(assets.find((item) => item.name === "fbx:ad79222691f7:0")?.kind, "idle");
  assert.notEqual(assets.find((item) => item.name === "fbx:b33d7efb61bc:0")?.kind, "idle");
});
