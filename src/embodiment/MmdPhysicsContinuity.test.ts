import assert from "node:assert/strict";
import { test } from "node:test";
import { setAnimationKeepingPhysics } from "./MmdPhysicsContinuity";

function fakeModel(withPhysics = true) {
  const bodies = [{ id: "hair" }];
  const runtime: {
    previousEvaluateSeconds: number | undefined;
    physicsBackend: { backend: { pendingReset: boolean } };
    externalPhysicsData: { rigidBodies: unknown[]; joints: unknown[] } | undefined;
  } = {
    previousEvaluateSeconds: 12,
    physicsBackend: { backend: { pendingReset: false } },
    externalPhysicsData: withPhysics ? { rigidBodies: bodies, joints: [] } : undefined,
  };
  const model = {
    runtime,
    animation: "旧",
    setAnimation(next: unknown) {
      model.animation = next as string;
      runtime.previousEvaluateSeconds = undefined;
      runtime.physicsBackend.backend.pendingReset = true;
      if (withPhysics) runtime.externalPhysicsData = { rigidBodies: [...bodies], joints: [] };
    },
  };
  return { model, runtime, bodies };
}

test("swapping keeps the rigid body array identity, so Bullet does not rebuild the world", () => {
  const { model, runtime } = fakeModel();
  const before = (runtime.externalPhysicsData as { rigidBodies: unknown }).rigidBodies;
  const result = setAnimationKeepingPhysics(model, "新", 0.001);
  assert.equal(result.kept, true);
  assert.equal(model.animation, "新", "动画本身还是要换的");
  assert.equal((runtime.externalPhysicsData as { rigidBodies: unknown }).rigidBodies, before,
    "必须是同一个数组对象，内容相同不算");
});

test("it also patches the other two reset paths in the same call", () => {
  const { model, runtime } = fakeModel();
  const result = setAnimationKeepingPhysics(model, "新", 0.5);
  assert.equal(result.patched, true);
  assert.equal(runtime.previousEvaluateSeconds, 0.5, "时间倒流那条");
  assert.equal(runtime.physicsBackend.backend.pendingReset, false, "整世界重置那条");
});

test("the very first load has nothing to keep, and must not fake one", () => {
  const { model } = fakeModel(false);
  const result = setAnimationKeepingPhysics(model, "新", 0.001);
  assert.equal(result.kept, false);
  assert.equal(model.animation, "新");
});

test("a model whose internals moved still gets its animation swapped", () => {
  const model = { animation: "旧", setAnimation(next: unknown) { model.animation = next as string; } };
  const result = setAnimationKeepingPhysics(model, "新", 0.001);
  assert.deepEqual(result, { kept: false, patched: false });
  assert.equal(model.animation, "新");
});
