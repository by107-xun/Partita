import assert from "node:assert/strict";
import { test } from "node:test";
import type { BehaviorTakeoverCommandPayload } from "../../../shared/behavior/RealTakeover";
import { selectSpriteState } from "../../../src/embodiment/SpriteStateTakeover";

function takeover(overrides: Partial<BehaviorTakeoverCommandPayload> = {}): BehaviorTakeoverCommandPayload {
  return {
    schemaVersion: 1,
    dispatchId: "dispatch-1",
    sessionId: "pet-session",
    renderer: "sprite",
    modelId: "avatar/sprite.json",
    channel: "sprite_state",
    requestedMode: "active",
    effectiveMode: "active",
    writer: "runtime",
    legacyMasked: true,
    fallback: "legacy",
    intentId: "intent-1",
    stateRevision: 1,
    generatedAt: 1_000,
    command: {
      commandId: "command-1",
      operation: "sprite.state.select",
      target: "happy",
      status: "resolved",
    },
    reason: [],
    ...overrides,
  };
}

const base = {
  modelId: "avatar/sprite.json",
  availableStates: ["default", "happy", "speaking"],
  legacyState: "speaking",
  heldState: "default",
};

test("active Sprite state has one runtime writer while shadow preserves legacy", () => {
  assert.deepEqual(selectSpriteState({ ...base, takeover: takeover() }), {
    state: "happy",
    writer: "runtime",
    result: "applied",
    reason: "runtime Sprite state is the exclusive image-state writer",
  });
  const shadow = selectSpriteState({ ...base, takeover: takeover({ effectiveMode: "shadow", writer: "legacy", legacyMasked: false }) });
  assert.equal(shadow.state, "speaking");
  assert.equal(shadow.writer, "legacy");
  assert.equal(shadow.result, "shadow");
});
test("unavailable Sprite states choose exactly one declared fallback", () => {
  const missing = takeover({ command: { ...takeover().command!, target: "missing" } });
  const legacy = selectSpriteState({ ...base, takeover: missing });
  assert.equal(legacy.state, "speaking");
  assert.equal(legacy.writer, "legacy");
  assert.equal(legacy.result, "fallback_legacy");

  const noOp = selectSpriteState({
    ...base,
    heldState: "happy",
    takeover: { ...missing, fallback: "safe_noop", writer: "none" },
  });
  assert.equal(noOp.state, "happy");
  assert.equal(noOp.writer, "none");
  assert.equal(noOp.result, "safe_noop");
});

test("stale model commands cannot mask the current model writer", () => {
  const stale = selectSpriteState({ ...base, takeover: takeover({ modelId: "old/sprite.json" }) });
  assert.equal(stale.state, "speaking");
  assert.equal(stale.writer, "legacy");
  assert.equal(stale.result, "stale");
});
