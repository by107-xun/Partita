import assert from "node:assert/strict";
import { test } from "node:test";
import type { BehaviorTakeoverCommandPayload } from "../../shared/behavior/RealTakeover";
import { decideLive2dTakeover, Live2dExpressionOverrideRamp } from "./Live2dContinuityComposer";

function makePayload(overrides: Partial<BehaviorTakeoverCommandPayload> = {}): BehaviorTakeoverCommandPayload {
  return {
    schemaVersion: 1,
    dispatchId: "d-1",
    sessionId: "s-1",
    renderer: "live2d",
    modelId: "/models/sample/sample.model3.json",
    channel: "gesture",
    intentId: "i-1",
    stateRevision: 2,
    generatedAt: 1000,
    requestedMode: "active",
    effectiveMode: "active",
    writer: "runtime",
    legacyMasked: true,
    fallback: "legacy",
    reason: [],
    command: {
      commandId: "c-1",
      status: "resolved",
      operation: "live2d.motion.play",
      target: "small_wave",
      resourceName: "TapBody_01",
      priority: 60,
    },
    ...overrides,
  };
}

test("decideLive2dTakeover observes in shadow mode without mutating model", () => {
  const dec = decideLive2dTakeover(
    makePayload({ effectiveMode: "shadow", writer: "legacy", legacyMasked: false }),
    { modelId: "/models/sample/sample.model3.json", hasAction: () => true, hasExpression: () => true },
  );
  assert.equal(dec.result, "shadow");
  assert.equal(dec.action.kind, "none");
});

test("decideLive2dTakeover defers lower-priority gesture when active motion is locked for continuity", () => {
  const deferred = decideLive2dTakeover(makePayload(), {
    modelId: "/models/sample/sample.model3.json",
    hasAction: () => true,
    hasExpression: () => true,
    activeGestureLocked: true,
  });
  assert.equal(deferred.result, "safe_noop");
  assert.equal(deferred.action.kind, "none");

  const highPrio = decideLive2dTakeover(
    makePayload({
      command: { ...makePayload().command!, priority: 90 },
    }),
    {
      modelId: "/models/sample/sample.model3.json",
      hasAction: () => true,
      hasExpression: () => true,
      activeGestureLocked: true,
    },
  );
  assert.equal(highPrio.result, "applied");
  assert.equal(highPrio.action.kind, "play_action");
});

test("decideLive2dTakeover handles expression recipe override and rejects stale model", () => {
  const stale = decideLive2dTakeover(makePayload(), {
    modelId: "/models/other/Other.model3.json",
    hasAction: () => true,
    hasExpression: () => true,
  });
  assert.equal(stale.result, "stale");

  const expr = decideLive2dTakeover(
    makePayload({
      channel: "expression",
      command: {
        commandId: "c-exp",
        status: "resolved",
        operation: "live2d.expression.apply_recipe",
        target: "happy",
      },
    }),
    {
      modelId: "/models/sample/sample.model3.json",
      hasAction: () => false,
      hasExpression: () => false,
      nowMs: 10_000,
    },
  );
  assert.equal(expr.result, "applied");
  assert.equal(expr.action.kind, "expression_override");
  if (expr.action.kind === "expression_override") {
    assert.equal(expr.action.emotion, "happy");
  }
});

test("Live2dExpressionOverrideRamp ramps in smoothly and decays cleanly back to 0 after TTL", () => {
  const ramp = new Live2dExpressionOverrideRamp();
  ramp.trigger("happy", 1000, 1200);
  let peak = 0;
  for (let i = 1; i <= 30; i++) {
    const s = ramp.step(1 / 60, 1000 + i * 16);
    peak = Math.max(peak, s.weight);
  }
  assert.ok(peak > 0.85, `expected ramp peak > 0.85, got ${peak}`);

  let last = { emotion: "happy", weight: 1 };
  for (let i = 1; i <= 180; i++) {
    last = ramp.step(1 / 60, 2300 + i * 16);
  }
  assert.equal(last.weight, 0);
  assert.equal(last.emotion, "");
});
