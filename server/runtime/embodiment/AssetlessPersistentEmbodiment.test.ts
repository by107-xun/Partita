import assert from "node:assert/strict";
import { test } from "node:test";
import { expressionCompositionRequest } from "../../../shared/embodiment/ExpressionComposition";
import { gazeRuntimeRequest } from "../../../shared/embodiment/GazeRuntime";
import { postureRuntimeRequest } from "../../../shared/embodiment/PostureRuntime";
import { isNoAuthoredAssetMode } from "../../../src/embodiment/AssetlessBodyMode";
import { THREE_BASELINE_BONES, ThreeNaturalBaselineRuntime } from "../../../src/embodiment/ThreeNaturalBaseline";
import { directBehavior } from "../behavior/BehaviorDirector";
import { createInitialRuntimeState } from "../state/RuntimeState";

const identity = {
  userId: "local-user",
  companionId: "partita",
  conversationId: "assetless",
  sessionId: "assetless-session",
  deviceId: "desktop-pet",
};

test("NO_AUTHORED_ASSET_MODE is explicit and opt-in", () => {
  assert.equal(isNoAuthoredAssetMode("?noAuthoredAssets=1"), true);
  assert.equal(isNoAuthoredAssetMode("?noAuthoredAssets=true"), true);
  assert.equal(isNoAuthoredAssetMode("?noAuthoredAssets=0"), false);
  assert.equal(isNoAuthoredAssetMode(""), false);
});

test("idle, listening, thinking, and speaking derive persistent body presentation without an action asset", () => {
  const modes = [
    { mode: "idle" as const, target: "none" as const, stance: "relaxed" },
    { mode: "listening" as const, target: "user" as const, stance: "attentive" },
    { mode: "thinking" as const, target: "internal" as const, stance: "thinking" },
    { mode: "speaking" as const, target: "user" as const, stance: "engaged" },
  ];

  for (const [index, scenario] of modes.entries()) {
    const state = createInitialRuntimeState(identity, 100);
    state.revision = index + 1;
    state.activity = { mode: scenario.mode, since: 100, intensity: scenario.mode === "idle" ? 0 : 0.8, source: "assetless_acceptance" };
    state.attention = {
      target: { kind: scenario.target },
      since: 100,
      strength: scenario.target === "none" ? 0 : 0.85,
      mode: scenario.mode === "idle" ? "idle" : scenario.mode === "speaking" ? "social" : scenario.mode,
    };
    state.affect = { mood: scenario.mode === "speaking" ? 0.25 : 0, energy: 0.6 };
    const result = directBehavior(state, { now: 1_000 + index, intentId: `assetless:${scenario.mode}` });
    const posture = postureRuntimeRequest(result.intent, "a.vrm");
    const expression = expressionCompositionRequest(result.intent, "a.vrm");
    const gaze = gazeRuntimeRequest(result.intent, "a.vrm");
    const baseline = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });

    assert.ok(posture);
    assert.equal(posture.stance, scenario.stance);
    assert.equal(baseline.replace(posture), true);
    const first = baseline.sample(1);
    const firstChest = first?.bones.chest?.x;
    const next = baseline.sample(1.4);
    assert.ok((first?.bones.leftUpperArm?.z ?? 0) > 1);
    assert.notEqual(firstChest, next?.bones.chest?.x);
    assert.ok(expression?.contributions.length);
    if (scenario.target === "none") assert.equal(gaze?.target.kind, "none");
    else assert.equal(gaze?.target.kind, scenario.target);
    assert.equal(result.intent.gesture, undefined);
    assert.equal(result.intent.speech?.value.mode, scenario.mode === "speaking" ? "speaking" : scenario.mode === "listening" ? "listening" : scenario.mode === "thinking" ? "preparing" : "silent");
  }
});
