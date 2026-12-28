import assert from "node:assert/strict";
import { test } from "node:test";
import type { RendererBehaviorCommand } from "../facades/RendererBehaviorFacade";
import {
  KNOWN_GOOD_LIVE2D_MODELS,
  KNOWN_GOOD_NATURAL_POSTURE_MODELS,
  RealTakeoverGate,
  createDefaultTakeoverPolicy,
} from "./RealTakeoverGate";

function command(status: RendererBehaviorCommand["status"] = "resolved"): RendererBehaviorCommand {
  return {
    commandId: "intent-1:sprite_state",
    channel: "expression",
    status,
    mode: status === "noop" || status === "unsupported" ? "noop" : "replace",
    operation: "sprite.state.select",
    target: "happy",
    reason: [],
  };
}

test("active 3D gesture dispatch preserves lifecycle identity, claims, and resource metadata", () => {
  const gate = new RealTakeoverGate();
  gate.update({ modelMode: { modelId: "test.vrm", renderer: "vrm", channel: "gesture", mode: "active" } });
  const dispatch = gate.prepare({
    dispatchId: "dispatch:wave",
    sessionId: "pet-session",
    renderer: "vrm",
    modelId: "test.vrm",
    channel: "gesture",
    intentId: "intent:wave",
    stateRevision: 4,
    generatedAt: 1_000,
    command: {
      ...command(),
      operation: "three.action_controller.play_once",
      resourceName: "FBX/Wave",
      priority: 70,
      actionToken: "token:wave",
      claims: { gesture: "exclusive", gaze: "none", expression: "none", posture: "none", spatial: "none" },
      expiresAt: 3_000,
    },
  });

  assert.equal(dispatch.writer, "runtime");
  assert.equal(dispatch.legacyMasked, true);
  assert.equal(dispatch.command?.resourceName, "FBX/Wave");
  assert.equal(dispatch.command?.actionToken, "token:wave");
  assert.equal(dispatch.command?.priority, 70);
  assert.equal(dispatch.command?.claims?.gesture, "exclusive");
  assert.equal(dispatch.command?.claims?.gaze, "none");
  assert.equal(dispatch.command?.expiresAt, 3_000);
});

test("expression shadow dispatch preserves the structured composition request", () => {
  const gate = new RealTakeoverGate();
  const composition = {
    schemaVersion: 1 as const,
    modelId: "test.vrm",
    intentId: "intent:expression",
    stateRevision: 5,
    generatedAt: 1_000,
    contributions: [],
    protectedTargets: ["aa", "blink"],
    releaseStrategy: "fade_to_latest_baseline" as const,
  };
  const dispatch = gate.prepare({
    dispatchId: "dispatch:expression",
    sessionId: "pet-session",
    renderer: "vrm",
    modelId: "test.vrm",
    channel: "expression",
    intentId: "intent:expression",
    stateRevision: 5,
    generatedAt: 1_000,
    command: { ...command(), operation: "vrm.expression.compose", expressionComposition: composition },
  });
  assert.equal(dispatch.effectiveMode, "shadow");
  assert.equal(dispatch.writer, "legacy");
  assert.equal(dispatch.command?.expressionComposition, composition);
});

test("posture dispatch preserves the derived persistent-body request", () => {
  const gate = new RealTakeoverGate();
  const postureRequest = {
    schemaVersion: 1 as const,
    modelId: "test.vrm",
    intentId: "intent:posture",
    stateRevision: 6,
    generatedAt: 1_000,
    stance: "attentive",
    intensity: 0.8,
    movementEnergy: 0.58,
    priority: 80,
  };
  const dispatch = gate.prepare({
    dispatchId: "dispatch:posture",
    sessionId: "pet-session",
    renderer: "vrm",
    modelId: "test.vrm",
    channel: "posture",
    intentId: "intent:posture",
    stateRevision: 6,
    generatedAt: 1_000,
    command: { ...command(), channel: "posture", operation: "three.baseline.compose_posture", postureRequest },
  });
  assert.equal(dispatch.effectiveMode, "shadow");
  assert.equal(dispatch.command?.postureRequest, postureRequest);
});

test("expression takeover can be active for one VRM model without changing another", () => {
  const gate = new RealTakeoverGate();
  gate.update({ modelMode: { modelId: "active.vrm", renderer: "vrm", channel: "expression", mode: "active" } });
  const active = gate.prepare({
    dispatchId: "expression:active",
    sessionId: "pet",
    renderer: "vrm",
    modelId: "active.vrm",
    channel: "expression",
    intentId: "intent",
    stateRevision: 1,
    generatedAt: 1_000,
    command: { ...command(), operation: "vrm.expression.compose" },
  });
  const shadow = gate.prepare({
    dispatchId: "expression:shadow",
    sessionId: "pet",
    renderer: "vrm",
    modelId: "other.vrm",
    channel: "expression",
    intentId: "intent",
    stateRevision: 1,
    generatedAt: 1_000,
    command: { ...command(), operation: "vrm.expression.compose" },
  });
  assert.equal(active.writer, "runtime");
  assert.equal(active.legacyMasked, true);
  assert.equal(shadow.effectiveMode, "shadow");
  assert.equal(shadow.writer, "legacy");
});

test("eye direction has a model-scoped writer independent from head gaze and blink", () => {
  const gate = new RealTakeoverGate();
  gate.update({ modelMode: { modelId: "a.vrm", renderer: "vrm", channel: "eye", mode: "active" } });
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "a.vrm", channel: "eye" }), "active");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "a.vrm", channel: "gaze" }), "shadow");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "a.vrm", channel: "blink" }), "shadow");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "b.vrm", channel: "eye" }), "shadow");
});

test("blink takeover can activate without changing expression or eye direction writers", () => {
  const gate = new RealTakeoverGate();
  gate.update({ modelMode: { modelId: "a.vrm", renderer: "vrm", channel: "blink", mode: "active" } });
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "a.vrm", channel: "blink" }), "active");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "a.vrm", channel: "expression" }), "shadow");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "a.vrm", channel: "eye" }), "shadow");
});

function input(overrides: Record<string, unknown> = {}) {
  return {
    dispatchId: "dispatch-1",
    sessionId: "pet-session",
    renderer: "sprite" as const,
    modelId: "avatar/sprite.json",
    channel: "sprite_state" as const,
    intentId: "intent-1",
    stateRevision: 3,
    generatedAt: 1_000,
    command: command(),
    ...overrides,
  };
}

test("default gate activates Sprite state plus posture and gesture for known-good VRM models", () => {
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());
  const sprite = gate.prepare(input());
  assert.equal(sprite.requestedMode, "active");
  assert.equal(sprite.effectiveMode, "active");
  assert.equal(sprite.writer, "runtime");
  assert.equal(sprite.legacyMasked, true);
  assert.equal(gate.requestedMode({ renderer: "live2d", modelId: "sample", channel: "gesture" }), "shadow");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "vrm-1", channel: "gesture" }), "shadow");
  for (const modelId of KNOWN_GOOD_NATURAL_POSTURE_MODELS) {
    assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "posture" }), "active");
    assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "gesture" }), "active");
  }
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "unknown.vrm", channel: "posture" }), "shadow");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId: "unknown.vrm", channel: "gesture" }), "shadow");
  for (const l2dModel of KNOWN_GOOD_LIVE2D_MODELS) {
    assert.equal(gate.requestedMode({ renderer: "live2d", modelId: l2dModel, channel: "expression" }), "active");
    assert.equal(gate.requestedMode({ renderer: "live2d", modelId: l2dModel, channel: "gesture" }), "active");
  }
});

test("global and 3D kill switches disable known-good posture rollout", () => {
  const modelId = KNOWN_GOOD_NATURAL_POSTURE_MODELS[0];
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "posture" }), "active");
  gate.update({ globalEnabled: false });
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "posture" }), "legacy");
  gate.update({ globalEnabled: true, rendererEnabled: { vrm: false } });
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "posture" }), "legacy");
  gate.update({ rendererEnabled: { vrm: true }, channelEnabled: { posture: false } });
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "posture" }), "legacy");
});

test("gesture channel kill switch leaves persistent posture active", () => {
  const modelId = KNOWN_GOOD_NATURAL_POSTURE_MODELS[0];
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());
  gate.update({ channelEnabled: { gesture: false } });
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "gesture" }), "legacy");
  assert.equal(gate.requestedMode({ renderer: "vrm", modelId, channel: "posture" }), "active");
});

test("global, renderer, and channel kill switches return to legacy at runtime", () => {
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());
  gate.update({ globalEnabled: false });
  assert.equal(gate.prepare(input()).effectiveMode, "legacy");
  gate.update({ globalEnabled: true, rendererEnabled: { sprite: false } });
  assert.equal(gate.prepare(input()).effectiveMode, "legacy");
  gate.update({ rendererEnabled: { sprite: true }, channelEnabled: { sprite_state: false } });
  assert.equal(gate.prepare(input()).effectiveMode, "legacy");
  gate.update({ channelEnabled: { sprite_state: true } });
  assert.equal(gate.prepare(input()).effectiveMode, "active");
});

test("model mode overrides renderer mode without affecting another model", () => {
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());
  gate.update({ modelMode: {
    modelId: "avatar/sprite.json",
    renderer: "sprite",
    channel: "sprite_state",
    mode: "legacy",
  } });
  assert.equal(gate.prepare(input()).effectiveMode, "legacy");
  assert.equal(gate.prepare(input({ modelId: "other/sprite.json" })).effectiveMode, "active");
});

test("unsupported, no-op, and adapter failure never produce half takeover", () => {
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());
  for (const unavailable of [
    input({ command: command("unsupported") }),
    input({ command: command("noop") }),
    input({ command: undefined }),
    input({ adapterFailure: "adapter threw" }),
  ]) {
    const dispatch = gate.prepare(unavailable);
    assert.equal(dispatch.effectiveMode, "legacy");
    assert.equal(dispatch.writer, "legacy");
    assert.equal(dispatch.legacyMasked, false);
    assert.equal(dispatch.command, undefined);
  }

  const safeNoop = gate.prepare(input({ command: undefined, fallback: "safe_noop" }));
  assert.equal(safeNoop.effectiveMode, "active");
  assert.equal(safeNoop.writer, "none");
  assert.equal(safeNoop.legacyMasked, true);

  const rejectedOwnership = gate.prepare(input({
    parameterOwnership: { safeToExecute: false, maskedChannels: [], violations: ["gaze"], reason: ["parameter ownership rejected"] },
  }));
  assert.equal(rejectedOwnership.effectiveMode, "legacy");
  assert.equal(rejectedOwnership.command, undefined);
});

test("downgrade cause separates an idle tick from a real handoff to the legacy writer", () => {
  const gate = new RealTakeoverGate(createDefaultTakeoverPolicy());

  assert.equal(gate.prepare(input({ command: undefined })).downgradeCause, "no_command");
  assert.equal(gate.prepare(input({ command: command("noop") })).downgradeCause, "no_command");
  assert.equal(gate.prepare(input({ command: command("unsupported") })).downgradeCause, "unsupported");

  assert.equal(gate.prepare(input({ adapterFailure: "adapter threw" })).downgradeCause, "adapter_failure");
  assert.equal(
    gate.prepare(input({
      parameterOwnership: { safeToExecute: false, maskedChannels: [], violations: ["gaze"], reason: ["rejected"] },
    })).downgradeCause,
    "parameter_ownership",
  );

  assert.equal(gate.prepare(input()).downgradeCause, undefined);
  gate.update({ modelMode: { modelId: "avatar/sprite.json", renderer: "sprite", channel: "sprite_state", mode: "legacy" } });
  assert.equal(gate.prepare(input({ command: undefined })).downgradeCause, undefined);
});
