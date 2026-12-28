import type {
  AvatarAssetKind,
  AvatarCapabilityReportPayload,
  EmotionIntensityLayer,
  RuntimeAvatarAdapterPlan,
  RuntimeAvatarBodyKind,
  RuntimeAvatarCapabilityProfile,
  RuntimeAvatarPlanChannel,
} from "../../../shared/protocol";
import type { AssetControlProfile, CapabilityManifest, MotionAssetClass } from "../../../shared/embodiment/AssetCapabilities";
import { CONSERVATIVE_LEGACY_ACTION_CLAIMS, EXPRESSION_ACTION_CLAIMS, type ActionChannelClaims } from "../../../shared/behavior/ActionChannelClaims";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import type { IdleClass } from "../../../shared/behavior/IdleBehavior";
import { SEMANTIC_ACTIONS, type SemanticAction } from "../../../shared/behavior/SemanticAction";
import type { ActionResolution } from "../behavior/resolver/ActionResolver";
import {
  ActionRegistryLifecycle,
  type ActionRegistryLifecycleSnapshot,
} from "../behavior/semantic/ActionRegistryLifecycle";
import type { ActionImplementationKind, ActionProvenance, ActionRegistration } from "../behavior/semantic/ActionRegistration";
import {
  planChannelOwnership,
  type ChannelOwnershipPlan,
} from "../behavior/ownership/ChannelOwnershipPolicy";

export interface AvatarCapabilityAsset {
  name: string;
  kind: AvatarAssetKind;
  emotion?: string;
  intensity?: EmotionIntensityLayer;
  triggers?: string[];
  pair?: string;
  semantic?: SemanticAction[];
  provenance?: ActionProvenance;
  controlProfile?: AssetControlProfile;
}

export interface AvatarCapabilityProfileInput {
  modelId: string;
  assets?: readonly AvatarCapabilityAsset[];
  motionNames?: readonly string[];
  hasPostureConfig?: boolean;
  reported?: boolean;
  capabilityManifest?: CapabilityManifest;
}

export interface RuntimeAvatarAdapterPlanWithOwnership extends RuntimeAvatarAdapterPlan {
  channelOwnership: ChannelOwnershipPlan;
  actionRegistry: ActionRegistryLifecycleSnapshot;
}

export const avatarActionRegistryLifecycle = new ActionRegistryLifecycle();

const ACTION_KEYWORDS: Readonly<Record<SemanticAction, readonly string[]>> = Object.freeze({
  idle: ["idle", "待机", "放松", "挂机"],
  greet: ["greet", "hello", "你好", "早安", "问候", "招手", "挥手"],
  think: ["think", "thinking", "思考", "想想", "疑惑"],
  listen: ["listen", "listening", "听", "倾听"],
  speak: ["speak", "speaking", "talk", "说话", "讲话"],
  agree: ["agree", "同意", "赞同", "点头"],
  disagree: ["disagree", "不同意", "反对", "摇头"],
  happy: ["happy", "开心", "高兴", "笑"],
  sad: ["sad", "难过", "伤心", "哭"],
  surprised: ["surprised", "surprise", "惊讶", "吃惊"],
  look_at_user: ["look at user", "look_at_user", "看向用户", "看主人", "注视"],
  small_wave: ["small wave", "small_wave", "挥手", "招手"],
  nod: ["nod", "点头"],
  shake_head: ["shake head", "shake_head", "摇头"],
  touch_reaction: ["touch", "tap", "petting", "摸头", "触摸", "被摸", "戳"],
});

const EMOTION_INTENSITY: Readonly<Record<EmotionIntensityLayer, number>> = Object.freeze({
  low: 0.3,
  mid: 0.6,
  high: 0.9,
});

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

export function inferAvatarBodyKind(modelId: string): RuntimeAvatarBodyKind {
  const clean = modelId.split(/[?#]/, 1)[0].toLowerCase();
  if (!clean) return "unknown";
  if (clean.endsWith("sprite.json")) return "sprite";
  if (clean.endsWith(".vrm")) return "vrm";
  if (clean.endsWith(".pmx")) return "pmx";
  if (clean.endsWith(".glb") || clean.endsWith(".gltf")) return "gltf";
  return "live2d";
}

function profileCapabilities(
  bodyKind: RuntimeAvatarBodyKind,
  hasExpressions: boolean,
  hasGestures: boolean,
  hasPostureConfig: boolean,
  resourceNames: ReadonlySet<string>,
  reported: boolean,
): RuntimeAvatarCapabilityProfile["channels"] {
  if (bodyKind === "live2d") return {
    attention: { support: "procedural", reason: "runtime attention is mapped through the Live2D gaze engine" },
    gaze: { support: "procedural", reason: "standard eye and head parameters provide gaze fallback" },
    expression: { support: hasExpressions ? "mapped" : "procedural", reason: hasExpressions ? "model expression resources are mapped" : "universal Live2D expression recipes remain available" },
    posture: { support: hasPostureConfig ? "mapped" : "procedural", reason: hasPostureConfig ? "per-model posture parameters are configured" : "universal posture parameters remain available" },
    gesture: { support: hasGestures ? "mapped" : "fallback", reason: hasGestures ? "model motion resources are mapped" : "renderer-local touch and idle fallbacks only" },
    speech: { support: "procedural", reason: "mouth envelope drives Live2D mouth parameters" },
    spatial: { support: "fallback", reason: "desktop avatar keeps its current window anchor" },
  };
  if (bodyKind === "vrm") return {
    attention: { support: "procedural", reason: "runtime target is retained for the VRM gaze contribution" },
    gaze: { support: "procedural", reason: "normalized VRM head supports bounded procedural gaze" },
    expression: {
      support: reported ? (hasExpressions ? "native" : "unsupported") : "fallback",
      reason: reported
        ? (hasExpressions ? "reported VRM expressions are available" : "the loaded VRM reported no expressions")
        : "VRM expression capability has not been reported yet",
    },
    posture: { support: "procedural", reason: "wrapper sway supplies a neutral posture baseline" },
    gesture: { support: hasGestures ? "mapped" : "fallback", reason: hasGestures ? "embedded animation clips are registered" : "only procedural touch reaction is available" },
    speech: { support: "native", reason: "VRM aa expression receives the mouth envelope" },
    spatial: { support: "fallback", reason: "desktop avatar keeps its current window anchor" },
  };
  if (bodyKind === "sprite") return {
    attention: { support: "fallback", reason: "attention falls through the sprite state priority chain" },
    gaze: { support: "unsupported", reason: "sprite bodies have no independent gaze channel" },
    expression: { support: hasExpressions ? "mapped" : "fallback", reason: hasExpressions ? "reported emotion state keys are available" : "emotion falls through to the default sprite state" },
    posture: { support: ["thinking", "working", "dragging"].some((name) => resourceNames.has(name)) ? "mapped" : "fallback", reason: "activity resolves through reported sprite states and CSS motion" },
    gesture: { support: hasGestures ? "mapped" : "fallback", reason: resourceNames.has("petting") ? "reported petting state is available" : "touch falls through to the default sprite state" },
    speech: { support: resourceNames.has("speaking") ? "mapped" : "fallback", reason: resourceNames.has("speaking") ? "reported speaking state is available" : "speaking uses CSS motion over the fallback state" },
    spatial: { support: "fallback", reason: "desktop avatar keeps its current window anchor" },
  };
  if (bodyKind === "pmx") return {
    attention: { support: "fallback", reason: "runtime target is retained; MMD has no gaze rig yet" },
    gaze: { support: "unsupported", reason: "MMD gaze is not implemented yet" },
    expression: { support: "native", reason: "standard MMD morphs (まばたき / あいうえお / にこり…) are composed renderer-side" },
    posture: { support: "fallback", reason: "MMD posture comes from motions and the model's own rigid-body physics" },
    gesture: { support: hasGestures ? "mapped" : "fallback", reason: hasGestures ? "VMD motions from the motion library are registered" : "no VMD motion is bound yet; only the idle bootstrap plays" },
    speech: { support: "native", reason: "standard vowel morphs receive the mouth envelope" },
    spatial: { support: "fallback", reason: "desktop avatar keeps its current window anchor" },
  };
  if (bodyKind === "gltf") return {
    attention: { support: "fallback", reason: "runtime target is retained without a generic 3D gaze rig" },
    gaze: { support: "unsupported", reason: "generic glTF has no standard gaze contract" },
    expression: { support: "unsupported", reason: "generic glTF has no standard expression contract" },
    posture: { support: "procedural", reason: "wrapper sway supplies a neutral posture baseline" },
    gesture: { support: hasGestures ? "mapped" : "fallback", reason: hasGestures ? "embedded animation clips are registered" : "only procedural touch reaction is available" },
    speech: { support: "unsupported", reason: "generic glTF has no standard mouth morph contract" },
    spatial: { support: "fallback", reason: "desktop avatar keeps its current window anchor" },
  };
  return Object.fromEntries(["attention", "gaze", "expression", "posture", "gesture", "speech", "spatial"].map((channel) => [
    channel,
    { support: "unsupported", reason: "no active avatar capability report" },
  ])) as RuntimeAvatarCapabilityProfile["channels"];
}

export function buildAvatarCapabilityProfile(input: AvatarCapabilityProfileInput): RuntimeAvatarCapabilityProfile {
  const bodyKind = inferAvatarBodyKind(input.modelId);
  const motionNames = new Set(input.motionNames ?? []);
  const resources = (input.assets ?? []).map((asset) => {
    const actionLike = asset.kind === "action" || asset.kind === "tap" || asset.kind === "toggle";
    const reportedResourceExists = bodyKind === "sprite" || motionNames.has(asset.name) || Boolean(asset.controlProfile);
    return {
      ...asset,
      executable: actionLike
        ? !input.reported || reportedResourceExists
        : asset.kind === "emotion" && motionNames.has(asset.name),
    };
  });
  const hasExpressions = resources.some((resource) => resource.kind === "emotion");
  const hasGestures = resources.some((resource) => resource.executable);
  const resourceNames = new Set(resources.map((resource) => normalize(resource.name)));
  return {
    schemaVersion: 1,
    modelId: input.modelId,
    bodyKind,
    generatedAt: Date.now(),
    channels: profileCapabilities(bodyKind, hasExpressions, hasGestures, Boolean(input.hasPostureConfig), resourceNames, Boolean(input.reported)),
    ...(input.capabilityManifest ? { capabilityManifest: input.capabilityManifest } : {}),
    resources,
  };
}

const REPORTED_EMOTION_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  happy: "happy", joy: "happy", fun: "happy",
  sad: "sad", sorrow: "sad",
  angry: "angry",
  surprised: "surprised", surprise: "surprised",
  relaxed: "neutral", neutral: "neutral",
  curious: "curious", shy: "shy", sleepy: "sleepy",
});

const NON_EMOTION_EXPRESSIONS = new Set(["aa", "ih", "ou", "ee", "oh", "blink", "blinkleft", "blinkright", "lookup", "lookdown", "lookleft", "lookright"]);

export function capabilityAssetsFromReport(report: AvatarCapabilityReportPayload): AvatarCapabilityAsset[] {
  if (report.bodyKind === "sprite") {
    return [...new Set(report.states ?? [])].filter(Boolean).map((name) => {
      const key = normalize(name);
      if (key === "petting") return { name, kind: "tap", triggers: ["摸头", "触摸", "被摸"] };
      if (key === "idle" || key === "default") return { name, kind: "idle" };
      const emotion = REPORTED_EMOTION_ALIASES[key];
      if (emotion) return { name, kind: "emotion", emotion };
      return { name, kind: "action", triggers: [name] };
    });
  }

  const assets: AvatarCapabilityAsset[] = [];
  for (const name of [...new Set(report.expressions ?? [])].filter(Boolean)) {
    const key = normalize(name).replace(/\s/g, "");
    if (NON_EMOTION_EXPRESSIONS.has(key)) continue;
    assets.push({ name, kind: "emotion", emotion: REPORTED_EMOTION_ALIASES[key] ?? key });
  }
  const profiles = new Map((report.animationProfiles ?? report.capabilityManifest?.native.animationProfiles ?? []).map((profile) => [profile.clipName, profile]));
  const performances = new Map((report.capabilityManifest?.motionAssets ?? []).map((asset) => [asset.clipName, asset]));
  for (const name of [...new Set(report.animations ?? [])].filter(Boolean)) {
    const controlProfile = profiles.get(name);
    const label = controlProfile?.sourceLabel;
    const readable = normalize(label ? label.replace(/\.[a-z0-9]+$/i, "").replace(/[|/_-]+/g, " ") : name);
    const motionClass: MotionAssetClass = controlProfile?.motionClass
      ?? (/(?:^|\s)(?:idle|wait|stand|loop|breath|sway)(?:\s|$)/i.test(readable)
        ? "micro_modifier"
        : /(?:^|\s)(?:walk|run|jog|locomotion|strafe)(?:\s|$)/i.test(readable)
          ? "locomotion"
          : /(?:dance|performance|cinematic|cutscene|combo|attack|jump)/i.test(readable)
            ? "authored_performance"
            : "gesture");
    const performance = performances.get(name);
    const kind: AvatarAssetKind = /(?:^|\s)(?:idle|wait|stand|loop)(?:\s|$)/i.test(readable)
      ? "idle"
      : motionClass === "gesture" || (motionClass === "authored_performance" && Boolean(performance?.semanticActions.length))
        ? "action"
        : "other";
    assets.push({
      name,
      kind,
      triggers: performance?.semanticActions.length ? [...performance.semanticActions] : [name],
      ...(controlProfile ? { controlProfile } : {}),
    });
  }
  return assets;
}

function plan(
  status: RuntimeAvatarPlanChannel["status"],
  operation: string,
  target: string,
  reason: string[],
  resourceName?: string,
): RuntimeAvatarPlanChannel {
  return { status, operation, target, reason, ...(resourceName ? { resourceName } : {}) };
}

function expressionResource(
  profile: RuntimeAvatarCapabilityProfile,
  emotion: string,
  intensity: number,
) {
  return profile.resources
    .filter((resource) => resource.kind === "emotion" && resource.emotion === emotion)
    .map((resource) => ({
      resource,
      distance: resource.intensity ? Math.abs(EMOTION_INTENSITY[resource.intensity] - intensity) : 0.2,
    }))
    .sort((a, b) => a.distance - b.distance || a.resource.name.localeCompare(b.resource.name))[0]?.resource;
}

type ProfileResource = RuntimeAvatarCapabilityProfile["resources"][number];

function userBoundSemantic(resource: ProfileResource, action: SemanticAction): boolean {
  return resource.semantic?.includes(action) === true;
}

function readableNames(resource: ProfileResource): string[] {
  const label = resource.controlProfile?.sourceLabel;
  const cleaned = label ? normalize(label.replace(/\.[a-z0-9]+$/i, "").replace(/[|/_-]+/g, " ")) : "";
  return [normalize(resource.name), ...(cleaned ? [cleaned] : [])];
}

function actionMatchScore(resource: ProfileResource, action: SemanticAction): number {
  if (userBoundSemantic(resource, action)) return 100;
  const keywords = ACTION_KEYWORDS[action].map(normalize);
  const names = readableNames(resource);
  const triggers = (resource.triggers ?? []).map(normalize);
  let score = action === "touch_reaction" && resource.kind === "tap" ? 95 : 0;
  if (action === "idle" && resource.kind === "idle") score = Math.max(score, 90);
  if ((action === "happy" || action === "sad" || action === "surprised") && resource.emotion === action) score = Math.max(score, 90);
  for (const keyword of keywords) {
    if (triggers.includes(keyword)) score = Math.max(score, 85);
    else if (triggers.some((trigger) => trigger.includes(keyword) || keyword.includes(trigger))) score = Math.max(score, 70);
    if (names.some((name) => name.includes(keyword))) score = Math.max(score, 60);
  }
  return score;
}

function implementationKind(profile: RuntimeAvatarCapabilityProfile, resource: ProfileResource): ActionImplementationKind {
  if (profile.bodyKind === "sprite") return "sprite_state";
  if (profile.bodyKind === "pmx") return resource.kind === "emotion" ? "procedural" : "mmd_motion";
  if (resource.kind === "emotion") return profile.bodyKind === "vrm" ? "vrm_expression" : "live2d_expression";
  if (profile.bodyKind === "vrm" || profile.bodyKind === "gltf") {
    if (resource.controlProfile?.motionClass === "authored_performance") {
      if (resource.controlProfile.sourceFormat === "vrma") return "vrma_clip";
      if (resource.controlProfile.sourceFormat === "fbx") return "fbx_retargeted_clip";
      if (resource.controlProfile.sourceFormat !== "embedded_animation") return "compatible_clip";
    }
    return "embedded_clip";
  }
  return "live2d_motion";
}

function claimsForImplementation(kind: ActionImplementationKind, resource: ProfileResource): ActionChannelClaims | undefined {
  if (kind === "vrma_clip" || kind === "fbx_retargeted_clip" || kind === "compatible_clip"
    || resource.controlProfile?.motionClass === "authored_performance") {
    return { ...CONSERVATIVE_LEGACY_ACTION_CLAIMS };
  }
  return resource.kind === "emotion" || kind === "live2d_expression" || kind === "vrm_expression"
    ? { ...EXPRESSION_ACTION_CLAIMS }
    : undefined;
}

function idleClassForResource(
  profile: RuntimeAvatarCapabilityProfile,
  resource: ProfileResource,
): IdleClass {
  if (resource.kind !== "idle" && !userBoundSemantic(resource, "idle")) return "not_idle";
  return profile.bodyKind === "sprite" ? "baseline" : "gesture";
}

function semanticRegistrationIsSuitable(resource: ProfileResource, semantic: SemanticAction): boolean {
  if (semantic !== "touch_reaction") return true;
  if (userBoundSemantic(resource, semantic)) return true;
  if (readableNames(resource).some((name) => /\b(?:wave|greet|hello|salute)\b/.test(name))) return false;
  if (resource.controlProfile?.motionClass !== "authored_performance") return true;
  const durationSec = resource.controlProfile.durationSec;
  return Number.isFinite(durationSec) && durationSec > 0 && durationSec <= 1.2;
}

export function actionRegistrationsFromProfile(profile: RuntimeAvatarCapabilityProfile): ActionRegistration[] {
  const registrations: ActionRegistration[] = [];
  for (const resource of profile.resources) {
    const userBound = Boolean(resource.semantic?.length) && Boolean(resource.controlProfile);
    if (!userBound && !resource.executable && resource.kind !== "emotion" && resource.kind !== "idle") continue;
    for (const semantic of SEMANTIC_ACTIONS) {
      const score = actionMatchScore(resource, semantic);
      if (!score || !semanticRegistrationIsSuitable(resource, semantic)) continue;
      const kind = implementationKind(profile, resource);
      const claims = claimsForImplementation(kind, resource);
      const idleClass = idleClassForResource(profile, resource);
      const performance = profile.capabilityManifest?.motionAssets?.find((asset) => asset.clipName === resource.name);
      registrations.push({
        avatarId: profile.modelId,
        avatarKind: profile.bodyKind,
        semantic,
        implementation: { kind, resource: resource.name },
        loop: idleClass === "baseline",
        idleClass,
        ...(resource.controlProfile ? { controlProfile: resource.controlProfile } : {}),
        ...(claims ? { claims } : {}),
        ...(performance || resource.controlProfile?.motionClass === "authored_performance" ? {
          performance: {
            interruptibility: "higher_priority_only" as const,
            releasePolicy: { mode: "fade_to_latest_baseline" as const, fadeOutMs: 220 },
            ...(performance?.fingerCoverage ? { fingerCoverage: performance.fingerCoverage } : {}),
          },
        } : {}),
        confidence: score / 100,
        provenance: resource.provenance ?? (profile.bodyKind === "live2d" ? "ai_classified" : "builtin"),
      });
    }
  }
  return registrations;
}

function synchronizeActionRegistry(
  profile: RuntimeAvatarCapabilityProfile,
  lifecycle: ActionRegistryLifecycle,
  synchronizedAt: number,
): ActionRegistryLifecycleSnapshot {
  return lifecycle.synchronizeAvatar(profile.modelId, actionRegistrationsFromProfile(profile), { synchronizedAt });
}

function resolveGesture(
  profile: RuntimeAvatarCapabilityProfile,
  action: SemanticAction,
  lifecycle: ActionRegistryLifecycle,
  variationKey?: string,
): ActionResolution {
  const performance = lifecycle.resolvePerformance(profile.modelId, profile.bodyKind, {
    semanticAction: action,
    ...(variationKey ? { variationKey } : {}),
  });
  if (performance.status === "resolved" && performance.selected) {
    const registration = lifecycle.registration(profile.modelId, performance.selected.assetRef);
    if (registration) {
      return {
        status: "resolved",
        requested: action,
        resolvedSemantic: action,
        registration,
        path: [action],
        reason: "direct",
      };
    }
  }
  return lifecycle.resolve(profile.modelId, action, undefined, variationKey ? { variationKey } : undefined);
}

function operationForResolution(resolution: ActionResolution): string {
  switch (resolution.registration?.implementation.kind) {
    case "embedded_clip": return resolution.registration.controlProfile?.motionClass === "authored_performance"
      ? "authored_performance"
      : "animation_clip";
    case "vrma_clip":
    case "fbx_retargeted_clip":
    case "compatible_clip": return "authored_performance";
    case "mmd_motion": return resolution.registration.controlProfile?.motionClass === "authored_performance"
      ? "authored_performance"
      : "animation_clip";
    case "live2d_motion": return "mapped_action";
    case "live2d_expression": return "mapped_expression";
    case "vrm_expression": return "vrm_expression";
    case "sprite_state": return "sprite_state";
    case "procedural": return "procedural_action";
    default: return "gesture";
  }
}

export function planAvatarBehavior(
  intent: BehaviorIntent,
  profile: RuntimeAvatarCapabilityProfile,
  now = Date.now(),
  lifecycle: ActionRegistryLifecycle = avatarActionRegistryLifecycle,
): RuntimeAvatarAdapterPlanWithOwnership {
  const actionRegistry = synchronizeActionRegistry(profile, lifecycle, now);
  const bodyKind = profile.bodyKind;
  const attentionTarget = intent.attention?.value.target ?? intent.gaze?.value.target;
  const attention = attentionTarget
    ? plan("resolved", "retain_attention_target", `${attentionTarget.kind}:${attentionTarget.id ?? attentionTarget.label ?? ""}`, ["runtime channel remains canonical"])
    : plan("noop", "retain_attention_target", "none", ["intent has no attention target"]);

  const gaze = !intent.gaze
    ? plan("noop", "gaze", "none", ["intent has no gaze decision"])
    : bodyKind === "live2d"
      ? plan("resolved", "live2d_gaze", intent.gaze.value.target.kind, intent.gaze.reason)
      : plan(profile.channels.gaze.support === "unsupported" ? "unsupported" : "fallback", "gaze", intent.gaze.value.target.kind, [profile.channels.gaze.reason, ...intent.gaze.reason]);

  const desiredExpression = intent.expression?.value;
  let expression = plan("noop", "expression", "none", ["intent has no expression decision"]);
  if (desiredExpression) {
    const resource = expressionResource(profile, desiredExpression.emotion, desiredExpression.intensity);
    if (resource) expression = plan("resolved", bodyKind === "sprite" ? "sprite_state" : bodyKind === "vrm" ? "vrm_expression" : "mapped_expression", desiredExpression.emotion, intent.expression?.reason ?? [], resource.name);
    else if (bodyKind === "live2d") expression = plan("fallback", "live2d_universal_expression", desiredExpression.emotion, ["no mapped expression resource", ...(intent.expression?.reason ?? [])]);
    else if (bodyKind === "vrm" && profile.channels.expression.support !== "unsupported") {
      const alias: Record<string, string> = { curious: "surprised", shy: "relaxed", neutral: "relaxed" };
      expression = plan(profile.channels.expression.support === "fallback" ? "fallback" : "resolved", "vrm_expression", alias[desiredExpression.emotion] ?? desiredExpression.emotion, [profile.channels.expression.reason, ...(intent.expression?.reason ?? [])]);
    } else if (bodyKind === "sprite") expression = plan("fallback", "sprite_state_chain", desiredExpression.emotion, ["state may fall through to default", ...(intent.expression?.reason ?? [])]);
    else expression = plan("unsupported", "expression", desiredExpression.emotion, [profile.channels.expression.reason, ...(intent.expression?.reason ?? [])]);
  }

  const desiredPosture = intent.posture?.value;
  const posture = !desiredPosture
    ? plan("noop", "posture", "none", ["intent has no posture decision"])
    : bodyKind === "live2d"
      ? plan(profile.channels.posture.support === "mapped" ? "resolved" : "fallback", "live2d_posture", desiredPosture.stance, [profile.channels.posture.reason, ...(intent.posture?.reason ?? [])])
      : bodyKind === "sprite"
        ? plan("fallback", "sprite_state_chain", desiredPosture.stance, [profile.channels.posture.reason, ...(intent.posture?.reason ?? [])])
        : plan("fallback", "procedural_posture", desiredPosture.stance, [profile.channels.posture.reason, ...(intent.posture?.reason ?? [])]);

  const desiredGesture = intent.gesture?.value;
  let gesture = plan("noop", "gesture", "none", ["intent has no gesture decision"]);
  let gestureResolution: ActionResolution | undefined;
  if (desiredGesture) {
    const resolution = resolveGesture(profile, desiredGesture.semanticAction, lifecycle, intent.gesture?.candidateId);
    gestureResolution = resolution;
    const registration = resolution.registration;
    if (registration) {
      const fallbackReason = resolution.reason === "fallback" ? [`semantic fallback: ${resolution.path.join(" -> ")}`] : [];
      gesture = plan(resolution.reason === "fallback" ? "fallback" : "resolved", operationForResolution(resolution), desiredGesture.semanticAction, [...fallbackReason, ...(intent.gesture?.reason ?? [])], registration.implementation.resource);
    }
    else if (desiredGesture.semanticAction === "touch_reaction" && (bodyKind === "vrm" || bodyKind === "gltf")) gesture = plan("fallback", "procedural_touch_reaction", desiredGesture.semanticAction, ["no mapped animation clip", ...(intent.gesture?.reason ?? [])]);
    else if (desiredGesture.semanticAction === "touch_reaction" && bodyKind === "sprite") gesture = plan("fallback", "sprite_state_chain", "petting", ["petting state may fall through to default", ...(intent.gesture?.reason ?? [])]);
    else if (desiredGesture.semanticAction === "touch_reaction" && bodyKind === "live2d") gesture = plan("fallback", "live2d_touch_fallback", desiredGesture.semanticAction, ["no mapped tap motion", ...(intent.gesture?.reason ?? [])]);
    else gesture = plan("unsupported", "gesture", desiredGesture.semanticAction, ["no matching executable resource", ...(intent.gesture?.reason ?? [])]);
  }

  const desiredSpeech = intent.speech?.value;
  const speech = !desiredSpeech
    ? plan("noop", "speech", "none", ["intent has no speech decision"])
    : profile.channels.speech.support === "unsupported"
      ? plan("unsupported", "speech", desiredSpeech.mode, [profile.channels.speech.reason, ...(intent.speech?.reason ?? [])])
      : plan(profile.channels.speech.support === "fallback" ? "fallback" : "resolved", bodyKind === "sprite" ? "sprite_state_chain" : "mouth_envelope", desiredSpeech.mode, [profile.channels.speech.reason, ...(intent.speech?.reason ?? [])]);

  const desiredSpatial = intent.spatial?.value;
  const spatial = !desiredSpatial
    ? plan("noop", "spatial", "current", ["intent has no spatial decision"])
    : desiredSpatial.anchor === "current"
      ? plan("resolved", "keep_window_anchor", "current", intent.spatial?.reason ?? [])
      : plan("fallback", "keep_window_anchor", desiredSpatial.anchor, ["desktop body movement is not enabled", ...(intent.spatial?.reason ?? [])]);

  const channelOwnership = planChannelOwnership(intent, gestureResolution, { generatedAt: now });

  return {
    schemaVersion: 1,
    mode: "dark",
    generatedAt: new Date(now).toISOString(),
    intentId: intent.intentId,
    modelId: profile.modelId,
    bodyKind,
    profile,
    channels: { attention, gaze, expression, posture, gesture, speech, spatial },
    channelOwnership,
    actionRegistry,
  };
}
