import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import crypto from "node:crypto";
import type { FbxMotionIntakePayload, RetargetedMotionCachePayload } from "../../shared/embodiment/AssetCapabilities";
import { MOTION_RETARGET_VERSION, retargetCacheKeyMaterial } from "../../shared/embodiment/MotionRetarget";
import { FbxMotionAssetStore } from "./FbxMotionAssetStore";
import { VrmaMotionAssetStore } from "./VrmaMotionAssetStore";

function payload(): FbxMotionIntakePayload {
  return {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    originalFileName: "Mixamo Wave.fbx",
    scanner: "test-scanner",
    scannerVersion: "1",
    profiles: [{
      schemaVersion: 1,
      profileId: "acp:wave",
      sourceFormat: "fbx",
      clipName: "Wave",
      motionClass: "gesture",
      durationSec: 1.2,
      tracks: [{ binding: "mixamorigRightArm.quaternion", targetName: "mixamorigRightArm", property: "quaternion", valueType: "quaternion", keyframeCount: 2, endpointDelta: 0.4, regions: ["arms_hands"] }],
      touchedBones: ["mixamorigRightArm"],
      touchedRegions: ["arms_hands"],
      writes: { rootTranslation: false, rootRotation: false, hips: false, torso: false, headNeck: false, armsHands: true, legs: false, facialMorphExpression: false },
      loop: { likelyLooping: false, confidence: "low", reason: "fixture" },
      normalization: { skeletonNamespace: "mixamo", sourceUpAxis: "unknown", rootMotionPolicy: "preserve", trackBindingsNormalized: true },
      scan: { scanner: "test-scanner", scannerVersion: "1", scannedAt: "2026-08-12T00:00:00.000Z" },
    }],
    sourceSkeleton: {
      schemaVersion: 1,
      namespace: "mixamo",
      coordinateSystem: { handedness: "right", upAxis: "y", unitScaleToMeters: 1 },
      bones: [{
        semantic: "rightUpperArm",
        nodeName: "mixamorigRightArm",
        localPosition: [0, 1, 0],
        localRotation: [0, 0, 0, 1],
        worldPosition: [0, 1, 0],
        worldRotation: [0, 0, 0, 1],
      }],
    },
  };
}

test("FBX intake preserves source bytes and writes a separate rebuildable derived cache", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fbx-"));
  try {
    const bytes = Buffer.from("Kaydara FBX Binary fixture");
    const result = new FbxMotionAssetStore(root).import(bytes, payload(), "2026-08-12T01:00:00.000Z");
    const sourcePath = path.join(root, ...result.source.storage.relativePath.split("/"));
    const derivedPath = path.join(root, ...result.derived.storage.relativePath.split("/"));

    assert.deepEqual(fs.readFileSync(sourcePath), bytes);
    assert.equal(result.source.role, "motion");
    assert.equal(result.source.format, "fbx");
    assert.equal(result.profiles[0]?.sourceAssetId, result.source.assetId);
    assert.equal(result.derived.rebuildable, true);
    assert.notEqual(path.dirname(sourcePath), path.dirname(derivedPath));

    fs.rmSync(path.dirname(derivedPath), { recursive: true, force: true });
    assert.deepEqual(fs.readFileSync(sourcePath), bytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("catalog exposes immutable source metadata and retarget clips use a target-specific rebuildable cache", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fbx-"));
  try {
    const store = new FbxMotionAssetStore(root);
    const imported = store.import(Buffer.from("wave-source"), payload(), "2026-08-12T01:00:00.000Z");
    const catalog = store.list("avatar.vrm");
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].source.assetId, imported.source.assetId);
    assert.equal(catalog[0].sourceSkeleton?.bones[0]?.semantic, "rightUpperArm");

    const targetSignature = "humanoid:sha256:" + "b".repeat(64);
    const policySignature = "arms_hands|block_translation_and_root_rotation";
    const material = retargetCacheKeyMaterial({
      sourceSha256: imported.source.sha256,
      sourceClipName: "Wave",
      targetHumanoidSignature: targetSignature,
      retargetVersion: MOTION_RETARGET_VERSION,
      trackPolicySignature: policySignature,
    });
    const cacheKey = `retarget:sha256:${crypto.createHash("sha256").update(material).digest("hex")}`;
    const controlProfile = { ...imported.profiles[0], sourceAssetId: imported.source.assetId };
    const retargeted: RetargetedMotionCachePayload = {
      schemaVersion: 1,
      sourceAssetId: imported.source.assetId,
      sourceSha256: imported.source.sha256,
      targetModelId: "avatar.vrm",
      targetHumanoidSignature: targetSignature,
      retargetVersion: MOTION_RETARGET_VERSION,
      plan: {
        schemaVersion: 1,
        retargetVersion: MOTION_RETARGET_VERSION,
        cacheKey,
        source: { assetId: imported.source.assetId, sha256: imported.source.sha256, clipName: "Wave", skeletonNamespace: "mixamo" },
        target: { modelId: "avatar.vrm", humanoidSignature: targetSignature, skeletonNamespace: "vrm_humanoid" },
        normalization: {
          restPose: "source_delta_to_target_rest",
          boneOrientation: "world_rest_basis",
          coordinateSystem: "loader_normalized_right_handed_y_up",
          modelScale: "semantic_rotation_only",
          hipsRootPolicy: "block_translation_and_root_rotation",
          trackPolicySignature: policySignature,
        },
        mappedBones: [{ semantic: "rightUpperArm", sourceNodeName: "mixamorigRightArm", targetNodeName: "NormalizedArm" }],
        tracks: [{ sourceTrack: "mixamorigRightArm.quaternion", sourceNodeName: "mixamorigRightArm", property: "quaternion", semanticBone: "rightUpperArm", targetNodeName: "NormalizedArm", status: "mapped", reason: "fixture" }],
        unmappedTracks: [],
        blockedTracks: [],
        coverage: { semanticBones: 1, mappedBones: 1, eligibleTracks: 1, mappedTracks: 1, ratio: 1 },
        confidence: "high",
        executable: true,
        warnings: [],
      },
      clip: { name: "FBX/Wave", durationSec: 1, tracks: [{ name: "NormalizedArm.quaternion", kind: "quaternion", times: [0, 1], values: [0, 0, 0, 1, 0, 0.2, 0, 0.98] }] },
      controlProfile,
    };
    const cached = store.storeRetargeted(retargeted, "2026-08-12T02:00:00.000Z");
    assert.equal(cached.derived.cacheId, cacheKey);
    assert.equal(cached.derived.dependencies?.targetHumanoidSignature, targetSignature);
    const sourcePath = path.join(root, ...imported.source.storage.relativePath.split("/"));
    fs.rmSync(path.join(root, "derived"), { recursive: true, force: true });
    assert.equal(fs.existsSync(sourcePath), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("identical FBX bytes have stable source identity while scanner versions create separate caches", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fbx-"));
  try {
    const store = new FbxMotionAssetStore(root);
    const bytes = Buffer.from("same-source");
    const first = store.import(bytes, payload());
    const changed = payload();
    changed.scannerVersion = "2";
    changed.profiles[0].scan.scannerVersion = "2";
    const second = store.import(bytes, changed);

    assert.equal(first.source.assetId, second.source.assetId);
    assert.notEqual(first.derived.cacheId, second.derived.cacheId);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("one immutable FBX source can bind to multiple target models without metadata overwrite", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fbx-"));
  try {
    const store = new FbxMotionAssetStore(root);
    const bytes = Buffer.from("shared-wave-source");
    const firstPayload = payload();
    firstPayload.modelId = "first.vrm";
    const first = store.import(bytes, firstPayload, "2026-08-12T01:00:00.000Z");
    const firstMetadata = fs.readFileSync(path.join(root, "sources", first.source.sha256, "source-asset.json"), "utf8");

    const secondPayload = payload();
    secondPayload.modelId = "second.vrm";
    const second = store.import(bytes, secondPayload, "2026-08-12T02:00:00.000Z");
    const secondMetadata = fs.readFileSync(path.join(root, "sources", second.source.sha256, "source-asset.json"), "utf8");

    assert.equal(first.source.assetId, second.source.assetId);
    assert.equal(firstMetadata, secondMetadata);
    assert.equal("modelId" in second.source, false);
    assert.deepEqual(store.list("first.vrm")[0]?.binding.modelIds, ["first.vrm", "second.vrm"]);
    assert.deepEqual(store.list("second.vrm")[0]?.binding.modelIds, ["first.vrm", "second.vrm"]);
    assert.equal(store.list("unbound.vrm").length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("FBX authored performance semantics are explicit bindings and merge without filename inference", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fbx-"));
  try {
    const store = new FbxMotionAssetStore(root);
    const bytes = Buffer.from("authored-performance-source");
    const firstPayload = payload();
    firstPayload.originalFileName = "opaque-asset.fbx";
    firstPayload.semanticActions = ["happy"];
    firstPayload.profiles[0].motionClass = "authored_performance";
    store.import(bytes, firstPayload, "2026-08-14T01:00:00.000Z");

    const secondPayload = payload();
    secondPayload.originalFileName = "opaque-asset.fbx";
    secondPayload.semanticActions = ["touch_reaction"];
    secondPayload.profiles[0].motionClass = "authored_performance";
    store.import(bytes, secondPayload, "2026-08-14T02:00:00.000Z");

    assert.deepEqual(store.list("avatar.vrm")[0]?.binding.semanticActions, ["happy", "touch_reaction"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("FBX catalog does not duplicate VRMA manifests stored in the shared motion library", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-motion-catalog-"));
  try {
    new VrmaMotionAssetStore(root).import(Buffer.from("vrma-source"), {
      schemaVersion: 1,
      originalFileName: "performance.vrma",
      semanticActions: ["happy"],
    });
    assert.equal(new FbxMotionAssetStore(root).list("avatar.vrm").length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
