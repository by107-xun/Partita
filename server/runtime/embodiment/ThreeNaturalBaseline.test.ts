import assert from "node:assert/strict";
import { test } from "node:test";
import {
  THREE_BASELINE_BONES,
  ThreeNaturalBaselineRuntime,
} from "../../../src/embodiment/ThreeNaturalBaseline";
import type { PostureRuntimeRequest } from "../../../shared/embodiment/PostureRuntime";

function posture(stance: string, stateRevision: number, movementEnergy: number): PostureRuntimeRequest {
  return {
    schemaVersion: 1,
    modelId: "a.vrm",
    intentId: `intent-${stateRevision}`,
    stateRevision,
    generatedAt: stateRevision * 1_000,
    stance,
    intensity: 0.8,
    movementEnergy,
    priority: 60,
  };
}

test("normal energy produces an awake natural stance instead of a sleepy head drop", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const frame = runtime.sample(3, { energy: 0.65 });

  assert.ok(frame);
  assert.ok(Math.abs(frame.bones.head?.x ?? 0) < 0.03);
  assert.ok((frame.bones.leftUpperArm?.z ?? 0) > 1);
  assert.ok((frame.bones.rightUpperArm?.z ?? 0) < -1);
  assert.equal(frame.rootTranslationProtected, true);
  assert.equal(frame.rootRotationProtected, true);
});

test("breathing and phase continue through speaking and gesture state", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES, startedAtSec: 10 });
  const before = runtime.sample(11, { speaking: false, gestureActive: false });
  const beforeChest = before?.bones.chest?.x;
  const during = runtime.sample(12, { speaking: true, gestureActive: true });

  assert.equal(during?.phaseSec, 2);
  assert.notEqual(during?.bones.chest?.x, beforeChest);
  assert.equal(runtime.diagnostics().continuity.speakingPreservesPhase, true);
  assert.equal(runtime.diagnostics().continuity.gesturePreservesPhase, true);
});

test("normal idle produces visible but bounded torso, head, and arm drift", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const first = runtime.sample(1, { energy: 0.65 });
  const firstChest = first?.bones.chest?.x ?? 0;
  const firstHead = first?.bones.head?.y ?? 0;
  const firstArm = first?.bones.leftUpperArm?.z ?? 0;
  const later = runtime.sample(11, { energy: 0.65 });

  assert.ok(Math.abs((later?.bones.chest?.x ?? 0) - firstChest) > 0.005);
  assert.ok(Math.abs((later?.bones.head?.y ?? 0) - firstHead) > 0.002);
  assert.ok(Math.abs((later?.bones.leftUpperArm?.z ?? 0) - firstArm) > 0.005);
  assert.ok(Math.abs(later?.bones.hips?.z ?? 0) < 0.03);
});

test("shadow sampling reuses its frame and never applies a write", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  const first = runtime.sample(1);
  const second = runtime.sample(2);

  assert.strictEqual(first, second);
  assert.equal(runtime.diagnostics().writesApplied, 0);
  assert.equal(runtime.diagnostics().mode, "shadow");
});

test("missing humanoid bones stay absent instead of being guessed", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "partial.vrm", availableBones: ["hips", "spine", "head"] });
  const frame = runtime.sample(1);

  assert.deepEqual(Object.keys(frame?.bones ?? {}).sort(), ["head", "hips", "spine"]);
  assert.ok(runtime.diagnostics().missingBones.includes("leftUpperArm"));
});

test("disposed model runtime cannot emit a stale baseline frame", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "old.vrm", availableBones: THREE_BASELINE_BONES });
  runtime.sample(1);
  runtime.dispose();

  assert.equal(runtime.sample(2), undefined);
});

test("semantic posture persists without animation assets and transitions smoothly", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  assert.equal(runtime.replace(posture("attentive", 1, 0.58)), true);
  const listening = runtime.sample(1);
  const listeningSpine = listening?.bones.spine?.x ?? 0;
  assert.equal(listening?.stance, "attentive");
  assert.ok((listening?.bones.leftUpperArm?.z ?? 0) > 1);

  assert.equal(runtime.replace(posture("thinking", 2, 0.34)), true);
  const firstThinkingFrame = runtime.sample(1.016);
  const firstThinkingSpine = firstThinkingFrame?.bones.spine?.x;
  const settledThinkingFrame = runtime.sample(2);
  assert.equal(firstThinkingFrame?.stance, "thinking");
  assert.notEqual(firstThinkingSpine, settledThinkingFrame?.bones.spine?.x);
  assert.notEqual(settledThinkingFrame?.bones.spine?.x, listeningSpine);
  assert.ok((settledThinkingFrame?.bones.chest?.x ?? 0) !== 0);
});

test("posture requests reject stale revisions and preserve the latest body state", () => {
  const runtime = new ThreeNaturalBaselineRuntime({ modelId: "a.vrm", availableBones: THREE_BASELINE_BONES });
  assert.equal(runtime.replace(posture("engaged", 3, 0.7)), true);
  assert.equal(runtime.replace(posture("thinking", 2, 0.34)), false);
  assert.equal(runtime.replace({ ...posture("thinking", 3, 0.34), generatedAt: 2_999 }), false);
  assert.equal(runtime.sample(3)?.stance, "engaged");
  assert.equal(runtime.diagnostics().staleRequests, 2);
});
