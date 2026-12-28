import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import {
  createThreeProceduralTouchReaction,
  THREE_PROCEDURAL_TOUCH_REACTION_CLIP,
} from "../../../src/embodiment/ThreeProceduralTouchReaction";

test("procedural touch reaction is a bounded normalized gesture without root or arm writes", () => {
  const reaction = createThreeProceduralTouchReaction({
    chest: Object.assign(new THREE.Object3D(), { name: "Normalized_chest" }),
    neck: Object.assign(new THREE.Object3D(), { name: "Normalized_neck" }),
    head: Object.assign(new THREE.Object3D(), { name: "Normalized_head" }),
  });

  assert.ok(reaction);
  assert.equal(reaction.clip.name, THREE_PROCEDURAL_TOUCH_REACTION_CLIP);
  assert.equal(reaction.clip.duration, 1.05);
  assert.equal(reaction.profile.motionClass, "gesture");
  assert.equal(reaction.profile.normalization.skeletonNamespace, "vrm_humanoid");
  assert.equal(reaction.profile.normalization.trackBindingsNormalized, true);
  assert.equal(reaction.profile.writes.rootTranslation, false);
  assert.equal(reaction.profile.writes.rootRotation, false);
  assert.equal(reaction.profile.writes.armsHands, false);
  assert.equal(reaction.profile.writes.headNeck, true);
  assert.equal(reaction.profile.writes.torso, true);
  assert.equal(reaction.profile.loop.likelyLooping, true);
});
