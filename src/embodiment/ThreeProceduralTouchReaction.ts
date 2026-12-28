import * as THREE from "three";
import type { AssetControlProfile } from "../../shared/embodiment/AssetCapabilities";
import { scanAnimationClip } from "./AnimationAssetScanner";

export const THREE_PROCEDURAL_TOUCH_REACTION_CLIP = "__partita_touch_reaction";

const TOUCH_BONES = ["chest", "upperChest", "neck", "head"] as const;
export type ThreeTouchReactionBone = (typeof TOUCH_BONES)[number];

export interface ThreeProceduralTouchReaction {
  clip: THREE.AnimationClip;
  profile: AssetControlProfile;
}

const TIMES = [0, 0.12, 0.3, 0.54, 0.8, 1.05];

function quaternionValues(samples: ReadonlyArray<readonly [number, number, number]>): number[] {
  const values: number[] = [];
  const euler = new THREE.Euler(0, 0, 0, "XYZ");
  const quaternion = new THREE.Quaternion();
  for (const [x, y, z] of samples) {
    quaternion.setFromEuler(euler.set(x, y, z));
    values.push(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
  }
  return values;
}

const TOUCH_POSE: Readonly<Record<ThreeTouchReactionBone, ReadonlyArray<readonly [number, number, number]>>> = {
  chest: [
    [0, 0, 0], [0.018, 0, 0.012], [0.04, -0.01, 0.025],
    [0.025, 0.008, 0.018], [0.008, 0, 0.006], [0, 0, 0],
  ],
  upperChest: [
    [0, 0, 0], [0.02, 0, 0.018], [0.045, -0.012, 0.035],
    [0.03, 0.01, 0.025], [0.01, 0, 0.008], [0, 0, 0],
  ],
  neck: [
    [0, 0, 0], [0.035, -0.012, 0.045], [0.075, -0.025, 0.09],
    [0.045, 0.012, 0.065], [0.015, 0, 0.022], [0, 0, 0],
  ],
  head: [
    [0, 0, 0], [0.065, -0.018, 0.085], [0.14, -0.04, 0.17],
    [0.085, 0.018, 0.12], [0.025, 0, 0.04], [0, 0, 0],
  ],
};

export function createThreeProceduralTouchReaction(
  nodes: Partial<Record<ThreeTouchReactionBone, THREE.Object3D>>,
): ThreeProceduralTouchReaction | undefined {
  const tracks = TOUCH_BONES.flatMap((bone) => {
    const node = nodes[bone];
    if (!node?.name) return [];
    return [new THREE.QuaternionKeyframeTrack(
      `${node.name}.quaternion`,
      TIMES,
      quaternionValues(TOUCH_POSE[bone]),
    )];
  });
  if (!tracks.length) return undefined;

  const clip = new THREE.AnimationClip(THREE_PROCEDURAL_TOUCH_REACTION_CLIP, TIMES[TIMES.length - 1], tracks);
  const scanned = scanAnimationClip(clip, "embedded_animation");
  const profile: AssetControlProfile = {
    ...scanned,
    motionClass: "gesture",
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
