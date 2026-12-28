import {
  CONSERVATIVE_LEGACY_ACTION_CLAIMS,
  resolveActionChannelClaims,
  type ActionChannelClaim,
  type ResolvedActionChannelClaims,
} from "../../../../shared/behavior/ActionChannelClaims";
import type { BehaviorIntent } from "../../../../shared/behavior/BehaviorTypes";
import type { IdleClass } from "../../../../shared/behavior/IdleBehavior";
import type { SemanticAction } from "../../../../shared/behavior/SemanticAction";
import type { ActionResolution } from "../resolver/ActionResolver";
import {
  buildMotionParameterProfile,
  type MotionParameterProfile,
} from "../../embodiment/MotionParameterProfile";

export const OWNERSHIP_CHANNELS = [
  "gaze",
  "expression",
  "posture",
  "gesture",
  "spatial",
  "blink",
] as const;

export type OwnershipChannel = (typeof OWNERSHIP_CHANNELS)[number];
export type ChannelOwner = "behavior" | "action" | "shared" | "adapter_procedural" | "none";
export type ChannelOwnershipMode = "protected" | "additive" | "exclusive" | "procedural" | "unclaimed";

export interface ChannelOwnershipDecision {
  owner: ChannelOwner;
  mode: ChannelOwnershipMode;
  baselinePriority?: number;
  actionPriority?: number;
  actionToken?: string;
  reason: string[];
}

export interface ChannelOwnershipAction {
  token: string;
  requested: SemanticAction;
  resolved?: SemanticAction;
  resourceName?: string;
  idleClass?: IdleClass;
  claims: ResolvedActionChannelClaims;
  claimSource: "declared" | "legacy_default" | "fallback_default";
}

export interface ChannelOwnershipPlan {
  schemaVersion: 1;
  mode: "dark";
  generatedAt: number;
  intentId: string;
  action?: ChannelOwnershipAction;
  motionProfile?: MotionParameterProfile;
  channels: Record<OwnershipChannel, ChannelOwnershipDecision>;
}

function baselinePriority(intent: BehaviorIntent, channel: Exclude<OwnershipChannel, "blink">): number | undefined {
  return intent[channel]?.priority;
}

function protectedBaseline(
  priority: number | undefined,
  reason: string[],
): ChannelOwnershipDecision {
  return {
    owner: priority === undefined ? "none" : "behavior",
    mode: priority === undefined ? "unclaimed" : "protected",
    ...(priority !== undefined ? { baselinePriority: priority } : {}),
    reason,
  };
}

function claimedChannel(
  claim: ActionChannelClaim,
  priority: number | undefined,
  actionPriority: number,
  actionToken: string,
): ChannelOwnershipDecision {
  if (claim === "none") {
    return protectedBaseline(priority, ["action does not claim this channel", "current behavior owner is protected"]);
  }
  if (claim === "additive") {
    return {
      owner: priority === undefined ? "action" : "shared",
      mode: "additive",
      ...(priority !== undefined ? { baselinePriority: priority } : {}),
      actionPriority,
      actionToken,
      reason: ["action is additive and cannot erase the current behavior value"],
    };
  }
  if (priority !== undefined && actionPriority < priority) {
    return {
      owner: "behavior",
      mode: "protected",
      baselinePriority: priority,
      actionPriority,
      actionToken,
      reason: ["exclusive claim denied because the action priority is lower than the channel winner"],
    };
  }
  return {
    owner: "action",
    mode: "exclusive",
    ...(priority !== undefined ? { baselinePriority: priority } : {}),
    actionPriority,
    actionToken,
    reason: ["exclusive claim accepted at equal or higher priority"],
  };
}

export function planChannelOwnership(
  intent: BehaviorIntent,
  resolution?: ActionResolution,
  options: { generatedAt?: number; actionToken?: string } = {},
): ChannelOwnershipPlan {
  const generatedAt = options.generatedAt ?? Date.now();
  const gesture = intent.gesture;
  if (!gesture) {
    return {
      schemaVersion: 1,
      mode: "dark",
      generatedAt,
      intentId: intent.intentId,
      channels: {
        gaze: protectedBaseline(baselinePriority(intent, "gaze"), ["no active action claim"]),
        expression: protectedBaseline(baselinePriority(intent, "expression"), ["no active action claim"]),
        posture: protectedBaseline(baselinePriority(intent, "posture"), ["no active action claim"]),
        gesture: protectedBaseline(undefined, ["no active gesture"]),
        spatial: protectedBaseline(baselinePriority(intent, "spatial"), ["no active action claim"]),
        blink: {
          owner: "adapter_procedural",
          mode: "procedural",
          reason: ["blink is adapter-owned and cannot be claimed by v1 actions"],
        },
      },
    };
  }

  const registration = resolution?.registration;
  const claims = resolveActionChannelClaims(registration?.claims ?? (
    gesture.value.semanticAction === "touch_reaction"
      ? { ...CONSERVATIVE_LEGACY_ACTION_CLAIMS, gaze: "additive" }
      : undefined
  ));
  const actionToken = options.actionToken
    ?? gesture.candidateId
    ?? `${intent.intentId}:gesture`;
  const action: ChannelOwnershipAction = {
    token: actionToken,
    requested: gesture.value.semanticAction,
    ...(resolution?.resolvedSemantic ? { resolved: resolution.resolvedSemantic } : {}),
    ...(registration?.implementation.resource ? { resourceName: registration.implementation.resource } : {}),
    ...(registration?.idleClass ? { idleClass: registration.idleClass } : {}),
    claims,
    claimSource: registration?.claims
      ? "declared"
      : registration
        ? "legacy_default"
        : "fallback_default",
  };
  const actionPriority = gesture.priority;
  return {
    schemaVersion: 1,
    mode: "dark",
    generatedAt,
    intentId: intent.intentId,
    action,
    motionProfile: buildMotionParameterProfile(registration),
    channels: {
      gaze: claimedChannel(claims.gaze, baselinePriority(intent, "gaze"), actionPriority, actionToken),
      expression: claimedChannel(claims.expression, baselinePriority(intent, "expression"), actionPriority, actionToken),
      posture: claimedChannel(claims.posture, baselinePriority(intent, "posture"), actionPriority, actionToken),
      gesture: claimedChannel(claims.gesture, baselinePriority(intent, "gesture"), actionPriority, actionToken),
      spatial: claimedChannel(claims.spatial, baselinePriority(intent, "spatial"), actionPriority, actionToken),
      blink: {
        owner: "adapter_procedural",
        mode: "procedural",
        actionToken,
        reason: ["blink is adapter-owned and cannot be claimed by v1 actions"],
      },
    },
  };
}

export interface ActionClaimReleaseResult {
  released: boolean;
  status: "released" | "already_released" | "unknown";
  actionToken: string;
  reason: string;
  restore: "recompute_latest_behavior_intent";
  releasedAt: number;
}

export class ActionClaimLeaseTracker {
  private readonly active = new Map<string, ChannelOwnershipPlan>();
  private readonly released = new Set<string>();

  acquire(plan: ChannelOwnershipPlan): boolean {
    const token = plan.action?.token;
    if (!token || this.active.has(token) || this.released.has(token)) return false;
    this.active.set(token, plan);
    return true;
  }

  release(actionToken: string, reason: string, releasedAt = Date.now()): ActionClaimReleaseResult {
    if (this.active.delete(actionToken)) {
      this.released.add(actionToken);
      return {
        released: true,
        status: "released",
        actionToken,
        reason,
        restore: "recompute_latest_behavior_intent",
        releasedAt,
      };
    }
    return {
      released: false,
      status: this.released.has(actionToken) ? "already_released" : "unknown",
      actionToken,
      reason,
      restore: "recompute_latest_behavior_intent",
      releasedAt,
    };
  }

  activePlans(): ChannelOwnershipPlan[] {
    return [...this.active.values()];
  }
}
