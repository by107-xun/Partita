import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import { scanAnimationClip } from "../../../src/embodiment/AnimationAssetScanner";
import {
  buildHumanoidRetarget,
  humanoidSignature,
  snapshotSourceHumanoid,
  snapshotTargetHumanoid,
} from "../../../src/embodiment/HumanoidRetargeter";

const assets = path.resolve(process.cwd(), "..", "..", "3D_model");
const wavePath = path.join(assets, "Wave.fbx");
const vrmPaths = fs.existsSync(assets)
  ? fs.readdirSync(assets).filter((name) => name.toLowerCase().endsWith(".vrm")).slice(0, 2).map((name) => path.join(assets, name))
  : [];

function arrayBuffer(file: string): ArrayBuffer {
  const bytes = fs.readFileSync(file);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function loadVrm(file: string): Promise<VRM> {
  Object.assign(globalThis, {
    self: globalThis,
    ProgressEvent: globalThis.ProgressEvent ?? class ProgressEvent {
      constructor(readonly type: string, init: Record<string, unknown> = {}) { Object.assign(this, init); }
    },
    createImageBitmap: globalThis.createImageBitmap ?? (async () => ({ width: 1, height: 1, close() {} })),
  });
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(arrayBuffer(file), "");
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error(`${file} did not load as VRM`);
  if (vrm.meta.metaVersion === "0") VRMUtils.rotateVRM0(vrm);
  return vrm;
}

test("external Wave FBX retargets through humanoid semantics onto two different VRM models", {
  skip: !fs.existsSync(wavePath) || vrmPaths.length < 2,
}, async () => {
  const source = new FBXLoader().parse(arrayBuffer(wavePath), "");
  const sourceClip = source.animations.find((clip) => /wave/i.test(clip.name));
  assert.ok(sourceClip);
  const sourceSkeleton = snapshotSourceHumanoid(source);
  assert.equal(sourceSkeleton.namespace, "blender_metarig");
  assert.equal(sourceSkeleton.bones.some((bone) => bone.semantic === "rightUpperArm"), true);

  for (const [index, file] of vrmPaths.entries()) {
    const vrm = await loadVrm(file);
    const targetSkeleton = snapshotTargetHumanoid(vrm.humanoid);
    const result = await buildHumanoidRetarget({
      sourceAssetId: "source:test:wave",
      sourceSha256: "a430e75e43e3337a96411986103c2f1f9db534f5f781e6079a1a16094f213090",
      sourceClip,
      sourceSkeleton,
      targetModelId: `test-vrm-${index}`,
      targetSkeleton,
      trackPolicy: { allowedRegions: ["arms_hands"], hipsRootPolicy: "block_translation_and_root_rotation" },
    });
    assert.equal(result.plan.executable, true);
    assert.notEqual(result.plan.confidence, "low");
    assert.ok(result.plan.coverage.mappedBones >= 6);
    assert.ok(result.plan.coverage.ratio >= 0.9);
    assert.ok(result.plan.blockedTracks.some((track) => /hips\.position$/i.test(track)));
    assert.ok(result.plan.blockedTracks.some((track) => /head\.quaternion$/i.test(track)));
    assert.ok(result.clip);
    assert.equal(result.clip.tracks.every((track) => /\.quaternion$/.test(track.name)), true);
    assert.equal(result.clip.tracks.some((track) => /hips|root|metarig/i.test(track.name)), false);
    const derivedProfile = scanAnimationClip(result.clip, "fbx");
    assert.equal(derivedProfile.motionClass, "gesture");
    assert.equal(derivedProfile.writes.armsHands, true);
    assert.equal(derivedProfile.writes.rootTranslation, false);
    assert.equal(derivedProfile.writes.hips, false);
    assert.equal(derivedProfile.writes.legs, false);
  }
});

test("low-coverage retarget plans remain observable but cannot produce a runtime clip", async () => {
  const sourceRoot = new THREE.Bone();
  sourceRoot.name = "mixamorig:Hips";
  const sourceArm = new THREE.Bone();
  sourceArm.name = "mixamorig:RightArm";
  sourceRoot.add(sourceArm);
  sourceRoot.updateMatrixWorld(true);
  const clip = new THREE.AnimationClip("Wave", 1, [
    new THREE.QuaternionKeyframeTrack("mixamorig:RightArm.quaternion", [0, 1], [0, 0, 0, 1, 0, 0.2, 0, 0.98]),
  ]);
  const targetHips = new THREE.Bone();
  targetHips.name = "TargetHips";
  const targetSkeleton = {
    schemaVersion: 1 as const,
    namespace: "vrm_humanoid" as const,
    coordinateSystem: { handedness: "right" as const, upAxis: "y" as const, unitScaleToMeters: 1 },
    bones: [{
      semantic: "hips" as const,
      nodeName: targetHips.name,
      localPosition: [0, 0, 0] as [number, number, number],
      localRotation: [0, 0, 0, 1] as [number, number, number, number],
      worldPosition: [0, 0, 0] as [number, number, number],
      worldRotation: [0, 0, 0, 1] as [number, number, number, number],
    }],
  };
  const result = await buildHumanoidRetarget({
    sourceAssetId: "source:test",
    sourceSha256: "a".repeat(64),
    sourceClip: clip,
    sourceSkeleton: snapshotSourceHumanoid(sourceRoot),
    targetModelId: "missing-arm-target",
    targetSkeleton,
    trackPolicy: { allowedRegions: ["arms_hands"], hipsRootPolicy: "block_translation_and_root_rotation" },
  });
  assert.equal(result.plan.executable, false);
  assert.equal(result.plan.confidence, "low");
  assert.equal(result.clip, undefined);
  assert.deepEqual(result.plan.unmappedTracks, ["mixamorig:RightArm.quaternion"]);
  assert.match(result.plan.warnings.join(" "), /too low/i);
  assert.match(await humanoidSignature(targetSkeleton), /^humanoid:sha256:[a-f0-9]{64}$/);
});

test("retarget plans expose authored finger coverage without enabling a fallback", async () => {
  const sourceHips = new THREE.Bone();
  sourceHips.name = "mixamorig:Hips";
  const sourceArm = new THREE.Bone();
  sourceArm.name = "mixamorig:LeftArm";
  const sourceForeArm = new THREE.Bone();
  sourceForeArm.name = "mixamorig:LeftForeArm";
  const sourceHand = new THREE.Bone();
  sourceHand.name = "mixamorig:LeftHand";
  const sourceIndex = new THREE.Bone();
  sourceIndex.name = "mixamorig:LeftHandIndex1";
  sourceHips.add(sourceArm);
  sourceArm.add(sourceForeArm);
  sourceForeArm.add(sourceHand);
  sourceHand.add(sourceIndex);
  sourceHips.updateMatrixWorld(true);

  const sourceSkeleton = snapshotSourceHumanoid(sourceHips);
  const targetSkeleton = {
    ...sourceSkeleton,
    namespace: "vrm_humanoid" as const,
    bones: sourceSkeleton.bones.map((bone) => ({ ...bone, nodeName: `Target_${bone.semantic}` })),
  };
  const values = [0, 0, 0, 1, 0, 0.1, 0, 0.995];
  const clip = new THREE.AnimationClip("Point", 1, [
    new THREE.QuaternionKeyframeTrack("mixamorig:LeftArm.quaternion", [0, 1], values),
    new THREE.QuaternionKeyframeTrack("mixamorig:LeftForeArm.quaternion", [0, 1], values),
    new THREE.QuaternionKeyframeTrack("mixamorig:LeftHand.quaternion", [0, 1], values),
    new THREE.QuaternionKeyframeTrack("mixamorig:LeftHandIndex1.quaternion", [0, 1], values),
  ]);
  const input = {
    sourceAssetId: "source:finger-test",
    sourceSha256: "b".repeat(64),
    sourceClip: clip,
    sourceSkeleton,
    targetModelId: "finger-target",
    trackPolicy: { allowedRegions: ["arms_hands" as const], hipsRootPolicy: "block_translation_and_root_rotation" as const },
  };

  const mapped = await buildHumanoidRetarget({ ...input, targetSkeleton });
  assert.equal(mapped.plan.fingerCoverage?.clipHasFingerTracks, true);
  assert.deepEqual(mapped.plan.fingerCoverage?.left, {
    sourceAvailableBones: 1,
    targetAvailableBones: 1,
    authoredTracks: 1,
    mappedTracks: 1,
    mappedBones: 1,
    ratio: 1,
    state: "mapped",
  });
  assert.equal(mapped.plan.fingerCoverage?.right.state, "absent");

  const targetWithoutFinger = {
    ...targetSkeleton,
    bones: targetSkeleton.bones.filter((bone) => bone.semantic !== "leftIndexProximal"),
  };
  const missing = await buildHumanoidRetarget({ ...input, targetSkeleton: targetWithoutFinger });
  assert.equal(missing.plan.fingerCoverage?.left.state, "unmapped");
  assert.equal(missing.plan.fingerCoverage?.left.authoredTracks, 1);
  assert.equal(missing.plan.fingerCoverage?.left.targetAvailableBones, 0);
  assert.match(missing.plan.warnings.join(" "), /left authored finger tracks/i);
});
