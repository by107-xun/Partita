import assert from "node:assert/strict";
import { test } from "node:test";
import { createInitialRuntimeState, type CharacterRuntimeState } from "../state/RuntimeState";
import { directBehavior } from "./BehaviorDirector";
import { IdleBehaviorController, idleEyePolicy } from "./IdleBehaviorPolicy";

function state(now = 1_000): CharacterRuntimeState {
  return createInitialRuntimeState({
    userId: "local-user",
    companionId: "partita",
    conversationId: "idle-test",
    sessionId: "session-idle",
    deviceId: "desktop-pet",
  }, now);
}

test("normal energy stays on a natural eye-open plateau while low energy changes continuously", () => {
  const high = idleEyePolicy(0.8);
  const normal = idleEyePolicy(0.55);
  const boundary = idleEyePolicy(0.38);
  const justLow = idleEyePolicy(0.37);
  const low = idleEyePolicy(0.25);
  const exhausted = idleEyePolicy(0.05);

  assert.equal(high.baseOpenness, 1);
  assert.equal(normal.baseOpenness, 1);
  assert.equal(boundary.baseOpenness, 1);
  assert.ok(justLow.baseOpenness < boundary.baseOpenness);
  assert.ok(exhausted.baseOpenness < low.baseOpenness);
  assert.ok(low.baseOpenness < normal.baseOpenness);
  assert.ok(exhausted.blinkDurationScale > low.blinkDurationScale);
  assert.equal(normal.blinkIntervalScale, 1);
  assert.equal(normal.gazeResponseScale, 1);
  assert.equal(normal.composition, "base_openness_x_blink_envelope");
});

test("micro idle is additive and cannot replace gaze or base expression", () => {
  const plan = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000 }).evaluate(state(), 1_000);

  assert.equal(plan.micro.active, true);
  assert.equal(plan.micro.preservesAttentionTarget, true);
  assert.equal(plan.micro.preservesBaseExpression, true);
  assert.equal(plan.micro.claims.gaze, "additive");
  assert.equal(plan.micro.claims.expression, "none");
  assert.equal(plan.micro.claims.posture, "additive");
});

test("idle gestures are low-frequency, cooled down, and interrupted by activity", () => {
  const current = state();
  const controller = new IdleBehaviorController({ random: () => 0.5,
    initialDelayMs: 1_000,
    gestureDurationMs: 500,
    cooldownMs: 10_000,
  });

  const waiting = controller.evaluate(current, 1_000);
  const active = controller.evaluate(current, 2_000);
  assert.equal(waiting.gesture.phase, "waiting");
  assert.equal(waiting.gesture.nextEligibleAt, 2_000);
  assert.equal(active.gesture.phase, "active");
  assert.equal(active.gesture.semanticAction, "idle");
  assert.equal(active.gesture.activeUntil, 2_500);

  const cooldown = controller.evaluate(current, 2_500);
  assert.equal(cooldown.gesture.phase, "cooldown");
  assert.equal(cooldown.gesture.nextEligibleAt, 12_500);
  assert.equal(cooldown.gesture.semanticAction, undefined);

  const interruptible = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000, gestureDurationMs: 2_000 });
  interruptible.evaluate(current, 1_000);
  assert.equal(interruptible.evaluate(current, 2_000).gesture.phase, "active");
  current.activity = { mode: "speaking", since: 2_100, source: "audio_playback" };
  const interrupted = interruptible.evaluate(current, 2_100);
  assert.equal(interrupted.gesture.phase, "blocked");
  assert.equal(interrupted.gesture.semanticAction, undefined);
  assert.match(interrupted.gesture.reason.join(" "), /interrupted/);
});

test("an active idle gesture enters arbitration without replacing the idle baseline", () => {
  const current = state();
  const controller = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000 });
  controller.evaluate(current, 1_000);
  const idle = controller.evaluate(current, 2_000);
  const result = directBehavior(current, { now: 2_000, intentId: "idle-active", idle });

  assert.equal(result.intent.gesture?.value.semanticAction, "idle");
  assert.equal(result.intent.gesture?.priority, 20);
  assert.equal(result.intent.gesture?.source, "idle");
  assert.equal(result.intent.expression?.value.emotion, "calm");
  assert.equal(result.intent.spatial?.value.anchor, "current");
  assert.equal(result.debug.idle.gesture.phase, "active");
});

test("idle policy kill switch leaves the legacy renderer path untouched", () => {
  const plan = new IdleBehaviorController({ random: () => 0.5, enabled: false }).evaluate(state(), 1_000);

  assert.equal(plan.enabled, false);
  assert.equal(plan.baseline.active, false);
  assert.equal(plan.micro.active, false);
  assert.equal(plan.gesture.phase, "disabled");
  assert.equal(plan.nextTransitionAt, undefined);
});

test("🎯 主人专注（注意力给的专注深度 ≥ 0.6）→ 待机小动作停；放松了 / 注意力没给 → 照常（2026-10-02 接管）", () => {
  const owner = (focus?: number) => ({
    ...state(),
    ownerState: { label: "写代码", basis: "probed" as const, activity: "写代码", since: 0, updatedAt: 1_000, freshness: "active" as const, urgency: 0.1, ...(focus === undefined ? {} : { focus }) },
  });
  const busy = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000 }).evaluate(owner(0.8), 1_000);
  assert.equal(busy.gesture.phase, "blocked");
  assert.ok(busy.gesture.reason.some((r) => r.includes("owner_focused")));
  const light = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000 }).evaluate(owner(0.4), 1_000);
  assert.notEqual(light.gesture.phase, "blocked", "刷网页 / 看视频那种深度，小动作照常");
  const off = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000 }).evaluate(owner(undefined), 1_000);
  assert.notEqual(off.gesture.phase, "blocked", "注意力关着（没挂 focus）就跟原来一样");
});

test("🎯 只关待机小动作的开关（PARTITA_ATTENTION_IDLE=0）：挂着专注深度也不拦", () => {
  const old = process.env.PARTITA_ATTENTION_IDLE;
  try {
    process.env.PARTITA_ATTENTION_IDLE = "0";
    const s = { ...state(), ownerState: { label: "写代码", basis: "probed" as const, activity: "写代码", since: 0, updatedAt: 1_000, freshness: "active" as const, urgency: 0.1, focus: 0.9 } };
    const plan = new IdleBehaviorController({ random: () => 0.5, initialDelayMs: 1_000 }).evaluate(s, 1_000);
    assert.notEqual(plan.gesture.phase, "blocked");
  } finally {
    if (old === undefined) delete process.env.PARTITA_ATTENTION_IDLE; else process.env.PARTITA_ATTENTION_IDLE = old;
  }
});
