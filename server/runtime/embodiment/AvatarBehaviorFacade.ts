import type { RuntimeAvatarCapabilityProfile } from "../../../shared/protocol";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import type { IdleContinuityPlan } from "../../../shared/behavior/IdleBehavior";
import type { ActionRegistryLifecycle } from "../behavior/semantic/ActionRegistryLifecycle";
import {
  avatarActionRegistryLifecycle,
  planAvatarBehavior,
  type RuntimeAvatarAdapterPlanWithOwnership,
} from "./AvatarCapabilityAdapter";
import { Live2DBehaviorAdapter } from "./facades/Live2DBehaviorAdapter";
import {
  finalizeFacadePlan,
  type PetLifeSpriteContext,
  type RendererBehaviorFacadePlan,
  type RendererBehaviorFacadeInput,
  type WorkSpriteContext,
} from "./facades/RendererBehaviorFacade";
import { MmdBehaviorAdapter } from "./facades/MmdBehaviorAdapter";
import { SpriteBehaviorAdapter } from "./facades/SpriteBehaviorAdapter";
import { VrmBehaviorAdapter } from "./facades/VrmBehaviorAdapter";

export interface RuntimeAvatarPlanWithFacade extends RuntimeAvatarAdapterPlanWithOwnership {
  rendererFacade?: RendererBehaviorFacadePlan;
}

function unsupportedFacade(input: RendererBehaviorFacadeInput): RendererBehaviorFacadePlan {
  return finalizeFacadePlan(input, "unsupported", [], [
    `no renderer facade is registered for body kind: ${input.plan.bodyKind}`,
    "existing renderer path remains untouched",
  ]);
}

export function adaptAvatarBehavior(
  intent: BehaviorIntent,
  plan: RuntimeAvatarAdapterPlanWithOwnership,
  generatedAt: number,
  idle?: IdleContinuityPlan,
  petLife?: PetLifeSpriteContext,
  work?: WorkSpriteContext,
): RendererBehaviorFacadePlan {
  const input = {
    intent,
    plan,
    generatedAt,
    ...(idle ? { idle } : {}),
    ...(petLife ? { petLife } : {}),
    ...(work ? { work } : {}),
  };
  if (plan.bodyKind === "live2d") return Live2DBehaviorAdapter.adapt(input);
  if (plan.bodyKind === "sprite") return SpriteBehaviorAdapter.adapt(input);
  if (plan.bodyKind === "vrm" || plan.bodyKind === "gltf") return VrmBehaviorAdapter.adapt(input);
  if (plan.bodyKind === "pmx") return MmdBehaviorAdapter.adapt(input);
  return unsupportedFacade(input);
}

export function planAvatarBehaviorWithFacade(
  intent: BehaviorIntent,
  profile: RuntimeAvatarCapabilityProfile,
  now = Date.now(),
  options: {
    facadeEnabled?: boolean;
    lifecycle?: ActionRegistryLifecycle;
    idle?: IdleContinuityPlan;
    petLife?: PetLifeSpriteContext;
    work?: WorkSpriteContext;
  } = {},
): RuntimeAvatarPlanWithFacade {
  const plan = planAvatarBehavior(
    intent,
    profile,
    now,
    options.lifecycle ?? avatarActionRegistryLifecycle,
  );
  if (options.facadeEnabled === false) return plan;
  return {
    ...plan,
    rendererFacade: adaptAvatarBehavior(intent, plan, now, options.idle, options.petLife, options.work),
  };
}
