import * as THREE from "three";
import type { AssetControlProfile } from "../../shared/embodiment/AssetCapabilities";
import { scanAnimationClip } from "./AnimationAssetScanner";
import { ARM_REST, IDLE_LIFE, THREE_BASELINE_BONES, type ThreeBaselineBone } from "./ThreeNaturalBaseline";

export const THREE_PROCEDURAL_IDLE_CLIP = "__partita_procedural_idle";

const DURATION = 12;
const STEP = 0.25;

export interface ThreeProceduralIdle {
  clip: THREE.AnimationClip;
  profile: AssetControlProfile;
}

function offsetAt(bone: ThreeBaselineBone, t: number): [number, number, number] {
  const fade = Math.min(1, (DURATION - t) / 1.5, t / 0.001 || 1);
  const breath = Math.sin(t * 1.18) * IDLE_LIFE.breath * fade;
  const sway = (Math.sin(t * 0.37) + Math.sin(t * 0.19 + 1.1) * 0.45) * IDLE_LIFE.sway * fade;
  const counter = Math.sin(t * 0.29 + 0.6) * IDLE_LIFE.counter * fade;
  const lag = Math.sin(t * 0.23 - 0.8) * IDLE_LIFE.lag * fade;
  const armDrift = Math.sin(t * 0.31 + 0.45) * IDLE_LIFE.armDrift * fade;
  const breathShoulder = Math.sin(t * 1.18 - 0.32) * IDLE_LIFE.breathShoulder * fade;

  switch (bone) {
    case "hips": return [0, counter * 0.35, sway * 0.65];
    case "spine": return [0.012 + breath * 0.45, -counter * 0.4, sway];
    case "chest": return [-0.006 + breath, counter * 0.7, sway * 0.55];
    case "upperChest": return [breath * 0.72, 0, 0];
    case "neck": return [0, lag, -sway * 0.28];
    case "head": return [-0.012 + 0, lag * 1.3 + 0.008, -sway * 0.42 + 0.006];
    case "leftShoulder": return [breathShoulder, 0, 0.035];
    case "rightShoulder": return [breathShoulder, 0, -0.035];
    case "leftUpperArm": return [0, 0, 1.12 + armDrift];
    case "rightUpperArm": return [0, 0, -1.12 - armDrift * 0.85];
    case "leftLowerArm": return [0, ARM_REST.elbowYaw, ARM_REST.elbowRoll];
    case "rightLowerArm": return [0, -ARM_REST.elbowYaw, -ARM_REST.elbowRoll];
    case "leftHand": return [0, ARM_REST.wristYaw, ARM_REST.wristRoll];
    case "rightHand": return [0, -ARM_REST.wristYaw, -ARM_REST.wristRoll];
    default: return [0, 0, 0];
  }
}

export function createThreeProceduralIdleClip(
  nodes: Partial<Record<ThreeBaselineBone, THREE.Object3D>>,
): ThreeProceduralIdle | undefined {
  const times: number[] = [];
  for (let t = 0; t <= DURATION + 1e-6; t += STEP) times.push(+t.toFixed(3));

  const euler = new THREE.Euler();
  const delta = new THREE.Quaternion();
  const out = new THREE.Quaternion();
  const tracks: THREE.KeyframeTrack[] = [];

  for (const bone of THREE_BASELINE_BONES) {
    const node = nodes[bone];
    if (!node?.name) continue;
    const rest = node.quaternion.clone();
    const values: number[] = [];
    for (const t of times) {
      const [x, y, z] = offsetAt(bone, t);
      euler.set(x, y, z);
      delta.setFromEuler(euler);
      out.copy(rest).multiply(delta);
      values.push(out.x, out.y, out.z, out.w);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${node.name}.quaternion`, times, values));
  }
  if (!tracks.length) return undefined;

  const clip = new THREE.AnimationClip(THREE_PROCEDURAL_IDLE_CLIP, DURATION, tracks);
  const profile: AssetControlProfile = {
    ...scanAnimationClip(clip, "embedded_animation"),
    motionClass: "authored_performance",
    normalization: {
      skeletonNamespace: "vrm_humanoid",
      sourceUpAxis: "y",
      sourceUnitScaleToMeters: 1,
      rootMotionPolicy: "preserve",
      trackBindingsNormalized: true,
    },
  };
  return { clip, profile };
}
