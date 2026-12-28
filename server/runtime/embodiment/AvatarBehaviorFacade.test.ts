import assert from "node:assert/strict";
import { test } from "node:test";
import type { RuntimeAvatarCapabilityProfile } from "../../../shared/protocol";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import { ActionRegistryLifecycle } from "../behavior/semantic/ActionRegistryLifecycle";
import { IdleBehaviorController } from "../behavior/IdleBehaviorPolicy";
import { createInitialRuntimeState } from "../state/RuntimeState";
import { planAvatarBehaviorWithFacade } from "./AvatarBehaviorFacade";
import { buildAvatarCapabilityProfile, capabilityAssetsFromReport } from "./AvatarCapabilityAdapter";
import {
  WORK_RHYTHM_BREAK_MS,
  WORK_RHYTHM_CYCLE_MS,
  WORK_RHYTHM_THINK_MS,
  WORK_RHYTHM_WARMUP_MS,
  WORK_RHYTHM_WORK_MS,
  nextWorkingRhythmBoundaryMs,
} from "./facades/SpriteBehaviorAdapter";

function intent(): BehaviorIntent {
  return {
    schemaVersion: 1,
    intentId: "facade-intent",
    generatedAt: 1_000,
    stateRevision: 9,
    attention: {
      value: { target: { kind: "user", id: "owner" }, since: 900, strength: 0.9 },
      priority: 80,
      source: "attention",
      reason: ["user_attention"],
    },
    gaze: {
      value: { target: { kind: "user", id: "owner" }, intensity: 0.9 },
      priority: 80,
      source: "attention",
      reason: ["user_attention"],
    },
    expression: {
      value: { emotion: "happy", intensity: 0.7 },
      priority: 50,
      source: "event_accent",
      reason: ["happy_reply"],
    },
    posture: {
      value: { stance: "engaged", intensity: 0.7 },
      priority: 60,
      source: "activity",
      reason: ["activity_speaking"],
    },
    gesture: {
      value: { semanticAction: "small_wave", intensity: 0.7 },
      priority: 50,
      source: "event_accent",
      reason: ["greeting"],
      candidateId: "wave-token",
    },
    speech: {
      value: { mode: "speaking" },
      priority: 60,
      source: "activity",
      reason: ["activity_speaking"],
    },
    spatial: {
      value: { anchor: "current" },
      priority: 10,
      source: "idle",
      reason: ["desktop_anchor"],
    },
  };
}

function command(plan: ReturnType<typeof planAvatarBehaviorWithFacade>, operation: string) {
  return plan.rendererFacade?.commands.find((item) => item.operation === operation)
    ?? plan.rendererFacade?.skipped.find((item) => item.operation === operation);
}

function idlePlan(now = 1_100) {
  const state = createInitialRuntimeState({
    userId: "owner",
    companionId: "partita",
    conversationId: "facade-idle",
    sessionId: "facade-session",
    deviceId: "desktop-pet",
  }, now);
  state.affect.energy = 0.55;
  return new IdleBehaviorController({ initialDelayMs: 1_000 }).evaluate(state, now);
}

test("Live2D facade maps the shared intent to existing runtime primitives", () => {
  const profile = buildAvatarCapabilityProfile({
    modelId: "avatar.model3.json",
    motionNames: ["small_wave"],
    assets: [
      { name: "happy", kind: "emotion", emotion: "happy" },
      { name: "small_wave", kind: "action", triggers: ["small_wave"] },
    ],
  });
  const plan = planAvatarBehaviorWithFacade(intent(), profile, 1_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(),
  });

  assert.equal(plan.rendererFacade?.adapter, "live2d");
  assert.equal(command(plan, "live2d.gaze_engine.set_attention")?.target, "user");
  assert.equal(command(plan, "live2d.expression.play")?.resourceName, "happy");
  assert.equal(command(plan, "live2d.motion.play")?.resourceName, "small_wave");
  assert.equal(command(plan, "live2d.mouth.set_mode")?.target, "speaking");
  assert.equal(command(plan, "live2d.idle.baseline.apply")?.status, "resolved");
  assert.equal(command(plan, "live2d.idle.micro.apply")?.mode, "additive");
  assert.equal(command(plan, "live2d.eye.set_energy_baseline")?.target, "openness:1.000");
  assert.equal(command(plan, "live2d.blink.apply_envelope")?.mode, "procedural");
  assert.equal(command(plan, "live2d.blink.apply_envelope")?.target, "duration_scale:1.000");
  assert.equal(plan.rendererFacade?.restoreTarget.stateRevision, 9);
});

test("VRM facade emits structured head gaze and resolved expression, clip, and viseme commands", () => {
  const assets = capabilityAssetsFromReport({
    modelId: "avatar.vrm",
    bodyKind: "vrm",
    expressions: ["happy", "aa", "blink"],
    animations: ["small_wave"],
  });
  const profile = buildAvatarCapabilityProfile({ modelId: "avatar.vrm", assets, motionNames: ["small_wave"], reported: true });
  const plan = planAvatarBehaviorWithFacade(intent(), profile, 1_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(),
  });

  assert.equal(plan.rendererFacade?.adapter, "vrm");
  assert.equal(command(plan, "vrm.head_gaze.compose")?.status, "resolved");
  assert.equal(command(plan, "vrm.head_gaze.compose")?.gazeRequest?.target.kind, "user");
  assert.equal(command(plan, "vrm.eye_gaze.compose")?.status, "resolved");
  assert.equal(command(plan, "vrm.eye_gaze.compose")?.channel, "eye");
  assert.equal(command(plan, "vrm.blink.apply_envelope")?.blinkRequest?.durationMs, 160);
  assert.equal(command(plan, "vrm.expression.compose")?.resourceName, "happy");
  assert.equal(command(plan, "vrm.expression.compose")?.expressionComposition?.contributions[0]?.semantic, "happy");
  assert.equal(command(plan, "three.baseline.compose_posture")?.postureRequest?.stance, "engaged");
  assert.equal(command(plan, "three.action_controller.play_once")?.resourceName, "small_wave");
  assert.equal(command(plan, "vrm.viseme.set_mode")?.target, "speaking");
});

test("generic glTF facade keeps clips executable and renderer no-ops skipped", () => {
  const assets = capabilityAssetsFromReport({
    modelId: "avatar.gltf",
    bodyKind: "gltf",
    expressions: ["happy"],
    animations: ["small_wave"],
  });
  const profile = buildAvatarCapabilityProfile({ modelId: "avatar.gltf", assets, motionNames: ["small_wave"], reported: true });
  const plan = planAvatarBehaviorWithFacade(intent(), profile, 1_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(),
  });

  assert.equal(plan.rendererFacade?.adapter, "vrm");
  assert.equal(plan.rendererFacade?.bodyKind, "gltf");
  assert.equal(command(plan, "three.action_controller.play_once")?.resourceName, "small_wave");
  assert.equal(command(plan, "gltf.expression.noop")?.status, "noop");
  assert.equal(command(plan, "gltf.eye.noop")?.status, "unsupported");
  assert.equal(command(plan, "gltf.blink.noop")?.status, "unsupported");
});

test("Sprite facade collapses channels through the existing state priority chain", () => {
  const assets = capabilityAssetsFromReport({
    modelId: "avatar.sprite.json",
    bodyKind: "sprite",
    states: ["default", "happy", "speaking"],
  });
  const profile = buildAvatarCapabilityProfile({ modelId: "avatar.sprite.json", assets, reported: true });
  const plan = planAvatarBehaviorWithFacade(intent(), profile, 1_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(),
  });

  const state = command(plan, "sprite.state.select");
  assert.equal(plan.rendererFacade?.adapter, "sprite");
  assert.equal(state?.target, "speaking");
  assert.equal(state?.status, "resolved");
  assert.equal(command(plan, "sprite.blink.noop")?.status, "unsupported");
  assert.equal(command(plan, "sprite.css.baseline.apply")?.status, "resolved");
  assert.equal(command(plan, "sprite.css.micro_idle.apply")?.mode, "additive");
  assert.equal(command(plan, "sprite.eye.noop")?.status, "unsupported");
  assert.match(plan.rendererFacade?.reason[0] ?? "", /priority chain/);
});

test("unknown bodies and the facade kill switch remain safe", () => {
  const profile: RuntimeAvatarCapabilityProfile = {
    schemaVersion: 1,
    modelId: "unknown-body",
    bodyKind: "unknown",
    generatedAt: 1_000,
    channels: Object.fromEntries([
      "attention", "gaze", "expression", "posture", "gesture", "speech", "spatial",
    ].map((channel) => [channel, { support: "unsupported", reason: "unknown" }])) as RuntimeAvatarCapabilityProfile["channels"],
    resources: [],
  };
  const lifecycle = new ActionRegistryLifecycle();
  const unsupported = planAvatarBehaviorWithFacade(intent(), profile, 1_100, { lifecycle });
  const disabled = planAvatarBehaviorWithFacade(intent(), profile, 1_200, { lifecycle, facadeEnabled: false });

  assert.equal(unsupported.rendererFacade?.adapter, "unsupported");
  assert.deepEqual(unsupported.rendererFacade?.commands, []);
  assert.equal(disabled.rendererFacade, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(unsupported)), unsupported);
});

test("Sprite facade does not hijack working state for owner_state PC usage, and reflects pet virtual life & moods", () => {
  const assets = capabilityAssetsFromReport({
    modelId: "chibi.sprite.json",
    bodyKind: "sprite",
    states: ["default", "working", "thinking", "happy", "sleepy", "idle", "drink", "shy", "speaking"],
  });
  const profile = buildAvatarCapabilityProfile({ modelId: "chibi.sprite.json", assets, reported: true });
  const idleOwnerFocusIntent: BehaviorIntent = {
    schemaVersion: 1,
    intentId: "owner-watching-video",
    generatedAt: 2_000,
    stateRevision: 10,
    attention: {
      value: { target: { kind: "task", id: "runtime-focus", label: "在看视频" }, since: 1_900, strength: 0.4, mode: "task_focus" },
      priority: 70,
      source: "owner_state",
      reason: ["owner_state:heard"],
    },
    posture: {
      value: { stance: "focused", intensity: 0.4 },
      priority: 70,
      source: "owner_state",
      reason: ["owner_state:heard"],
    },
    expression: {
      value: { emotion: "neutral", intensity: 0.3 },
      priority: 30,
      source: "base_affect",
      reason: ["runtime_affect_baseline"],
    },
    speech: {
      value: { mode: "silent" },
      priority: 60,
      source: "activity",
      reason: ["activity:idle"],
    },
    spatial: {
      value: { anchor: "current" },
      priority: 10,
      source: "idle",
      reason: ["desktop_anchor"],
    },
  };

  const calmPlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
  });
  assert.equal(command(calmPlan, "sprite.state.select")?.target, "default");

  const happyPlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "哼着无声小节拍晃脑袋", emotion: "happy", moodTag: "happy", energy: 0.75 },
  });
  assert.equal(command(happyPlan, "sprite.state.select")?.target, "happy");

  const drinkPlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "泡了杯热奶茶慢悠悠喝着", emotion: "happy", moodTag: "calm", energy: 0.75 },
  });
  assert.equal(command(drinkPlan, "sprite.state.select")?.target, "drink");

  const thinkPlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "理一理最近攒下的零碎念头", emotion: "curious", moodTag: "focused", energy: 0.75 },
  });
  assert.equal(command(thinkPlan, "sprite.state.select")?.target, "thinking");

  const sleepyPlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "蜷在屏幕角落打个小盹", emotion: "sad", moodTag: "sleepy", needDriven: "rest", energy: 0.25 },
  });
  assert.equal(command(sleepyPlan, "sprite.state.select")?.target, "sleepy");

  const daydreamLunchTimePlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "对着桌面角落发呆", detail: "午饭点儿了，晒得暖融融的，安安静静待着。", emotion: "neutral", moodTag: "neutral", energy: 0.75 },
  });
  assert.equal(command(daydreamLunchTimePlan, "sprite.state.select")?.target, "default", "只提到饭点发呆不误判成吃喝");

  const ownJournalPlan = planAvatarBehaviorWithFacade(idleOwnerFocusIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "在书桌角写手账复盘今天", emotion: "neutral", moodTag: "calm", energy: 0.75 },
  });
  assert.equal(command(ownJournalPlan, "sprite.state.select")?.target, "working");

  const realWorkIntent: BehaviorIntent = {
    ...idleOwnerFocusIntent,
    posture: {
      value: { stance: "focused", intensity: 0.85 },
      priority: 70,
      source: "ongoing",
      reason: ["ongoing:work_task"],
    },
  };
  const realWorkPlan = planAvatarBehaviorWithFacade(realWorkIntent, profile, 2_100, {
    lifecycle: new ActionRegistryLifecycle(),
    idle: idlePlan(2_100),
    petLife: { activity: "泡了杯热奶茶慢悠悠喝着", emotion: "happy", energy: 0.75 },
  });
  assert.equal(command(realWorkPlan, "sprite.state.select")?.target, "working");
});

test("Sprite working rhythm alternates focus, thinking, rotating micro-breaks, and transient work outcome", () => {
  const assets = capabilityAssetsFromReport({
    modelId: "chibi.sprite.json",
    bodyKind: "sprite",
    states: ["default", "working", "thinking", "drink", "phone", "sleepy", "idle", "happy", "sad", "done", "failed"],
  });
  const profile = buildAvatarCapabilityProfile({ modelId: "chibi.sprite.json", assets, reported: true });
  const baseStartedAt = 10_000;
  const workIntent: BehaviorIntent = {
    schemaVersion: 1,
    intentId: "ongoing-work-rhythm",
    generatedAt: baseStartedAt,
    stateRevision: 12,
    posture: {
      value: { stance: "focused", intensity: 0.85 },
      priority: 70,
      source: "ongoing",
      reason: ["ongoing:work_task"],
    },
    expression: {
      value: { emotion: "neutral", intensity: 0.3 },
      priority: 30,
      source: "base_affect",
      reason: ["runtime_affect_baseline"],
    },
    speech: {
      value: { mode: "silent" },
      priority: 60,
      source: "activity",
      reason: ["activity:idle"],
    },
    spatial: {
      value: { anchor: "task", targetId: "work:1" },
      priority: 70,
      source: "ongoing",
      reason: ["ongoing:work_task"],
    },
  };
  const selectAt = (nowMs: number, opts?: { energy?: number; outcome?: { state: "done" | "failed"; until: number }; customProfile?: RuntimeAvatarCapabilityProfile }) =>
    command(
      planAvatarBehaviorWithFacade(workIntent, opts?.customProfile ?? profile, nowMs, {
        lifecycle: new ActionRegistryLifecycle(),
        idle: idlePlan(nowMs),
        ...(opts?.energy !== undefined ? { petLife: { energy: opts.energy } } : {}),
        work: { startedAt: baseStartedAt, ...(opts?.outcome ? { outcome: opts.outcome } : {}) },
      }),
      "sprite.state.select",
    )?.target;

  assert.equal(selectAt(baseStartedAt + 5_000), "working");
  assert.equal(nextWorkingRhythmBoundaryMs(baseStartedAt, baseStartedAt + 5_000), baseStartedAt + WORK_RHYTHM_WARMUP_MS);

  const c0 = baseStartedAt + WORK_RHYTHM_WARMUP_MS;
  assert.equal(selectAt(c0 + 1_000), "working");
  assert.equal(nextWorkingRhythmBoundaryMs(baseStartedAt, c0 + 1_000), c0 + WORK_RHYTHM_WORK_MS);

  const thinkAt0 = c0 + WORK_RHYTHM_WORK_MS;
  assert.equal(selectAt(thinkAt0 + 1_000), "thinking");
  assert.equal(nextWorkingRhythmBoundaryMs(baseStartedAt, thinkAt0 + 1_000), thinkAt0 + WORK_RHYTHM_THINK_MS);

  const breakAt0 = thinkAt0 + WORK_RHYTHM_THINK_MS;
  assert.equal(selectAt(breakAt0 + 1_000), "drink", "第一轮微摸鱼挑第一个可用休闲槽 drink");
  assert.equal(nextWorkingRhythmBoundaryMs(baseStartedAt, breakAt0 + 1_000), breakAt0 + WORK_RHYTHM_BREAK_MS);

  const resumeAt0 = breakAt0 + WORK_RHYTHM_BREAK_MS;
  assert.equal(selectAt(resumeAt0 + 1_000), "working");
  assert.equal(nextWorkingRhythmBoundaryMs(baseStartedAt, resumeAt0 + 1_000), c0 + WORK_RHYTHM_CYCLE_MS);

  const breakAt1 = breakAt0 + WORK_RHYTHM_CYCLE_MS;
  assert.equal(selectAt(breakAt1 + 1_000), "phone", "第二轮微摸鱼均匀轮转，不重复卡在同一个槽");

  assert.equal(selectAt(breakAt0 + 1_000, { energy: 0.25 }), "sleepy");

  assert.equal(selectAt(baseStartedAt + 5_000, { outcome: { state: "done", until: baseStartedAt + 7_000 } }), "done");
  assert.equal(selectAt(baseStartedAt + 7_500, { outcome: { state: "done", until: baseStartedAt + 7_000 } }), "working");
  const minimalProfile = buildAvatarCapabilityProfile({
    modelId: "min.sprite.json",
    assets: capabilityAssetsFromReport({
      modelId: "min.sprite.json",
      bodyKind: "sprite",
      states: ["default", "working", "happy", "sad"],
    }),
    reported: true,
  });
  assert.equal(
    selectAt(baseStartedAt + 5_000, {
      outcome: { state: "done", until: baseStartedAt + 7_000 },
      customProfile: minimalProfile,
    }),
    "happy",
    "没有专门 done 槽时自然回退到 happy",
  );
  assert.equal(
    selectAt(baseStartedAt + 5_000, {
      outcome: { state: "failed", until: baseStartedAt + 7_000 },
      customProfile: minimalProfile,
    }),
    "sad",
    "没有专门 failed 槽时自然回退到 sad",
  );
});
