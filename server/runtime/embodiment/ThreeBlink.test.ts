import assert from "node:assert/strict";
import { test } from "node:test";
import type { BlinkRuntimeRequest } from "../../../shared/embodiment/BlinkRuntime";
import { ThreeBlinkDriver, ThreeBlinkRuntime } from "../../../src/embodiment/ThreeBlink";

function request(overrides: Partial<BlinkRuntimeRequest> = {}): BlinkRuntimeRequest {
  return {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    intentId: "blink-intent",
    stateRevision: 1,
    generatedAt: 0,
    intervalMs: 4_600,
    durationMs: 160,
    ...overrides,
  };
}

test("blink runtime produces an independent close-open temporal envelope", () => {
  const runtime = new ThreeBlinkRuntime("avatar.vrm");
  runtime.replace(request());
  assert.equal(runtime.sample(0)?.closure, 0);
  assert.ok((runtime.sample(40)?.closure ?? 0) > 0);
  assert.equal(runtime.sample(80)?.closure, 1);
  assert.ok((runtime.sample(120)?.closure ?? 0) > 0);
  assert.equal(runtime.sample(200)?.closure, 0);
});

test("shadow blink never writes and active blink has final eye-closure authority", () => {
  const values = new Map<string, number>([["blink", 0.4], ["happy", 0.7]]);
  const writes: string[] = [];
  const driver = new ThreeBlinkDriver("avatar.vrm", {
    has: (name) => values.has(name),
    set: (name, value) => { values.set(name, value); writes.push(name); },
  });
  driver.setMode("shadow");
  assert.equal(writes.length, 0);
  driver.setMode("active");
  driver.apply({ modelId: "avatar.vrm", intentId: "blink", stateRevision: 1, sampledAt: 80, closure: 1 });
  assert.equal(values.get("blink"), 1);
  assert.equal(values.get("happy"), 0.7);
  driver.setMode("legacy");
  assert.equal(values.get("blink"), 0);
  assert.equal(driver.diagnostics().releases, 1);
});

test("blink driver falls back to per-eye native targets without touching direction", () => {
  const values = new Map<string, number>([["blinkLeft", 0], ["blinkRight", 0], ["lookLeft", 0.6]]);
  const driver = new ThreeBlinkDriver("avatar.vrm", {
    has: (name) => values.has(name),
    set: (name, value) => values.set(name, value),
  });
  driver.setMode("active");
  driver.apply({ modelId: "avatar.vrm", intentId: "blink", stateRevision: 1, sampledAt: 80, closure: 0.9 });
  assert.equal(values.get("blinkLeft"), 0.9);
  assert.equal(values.get("blinkRight"), 0.9);
  assert.equal(values.get("lookLeft"), 0.6);
});

test("unsupported targets and stale model frames fail closed", () => {
  let writes = 0;
  const unsupported = new ThreeBlinkDriver("avatar.vrm", { has: () => false, set: () => { writes++; } });
  assert.equal(unsupported.setMode("active"), false);
  const driver = new ThreeBlinkDriver("avatar.vrm", { has: (name) => name === "blink", set: () => { writes++; } });
  driver.setMode("active");
  assert.equal(driver.apply({ modelId: "old.vrm", intentId: "old", stateRevision: 1, sampledAt: 1, closure: 1 }), false);
  assert.equal(writes, 0);
  assert.equal(driver.diagnostics().staleFrames, 1);
});

test("older blink policy cannot replace the latest model-scoped request", () => {
  const runtime = new ThreeBlinkRuntime("avatar.vrm");
  runtime.replace(request({ stateRevision: 3, generatedAt: 2_000 }));
  assert.equal(runtime.replace(request({ stateRevision: 2, generatedAt: 2_100 })), false);
  assert.equal(runtime.diagnostics().staleRequests, 1);
});
