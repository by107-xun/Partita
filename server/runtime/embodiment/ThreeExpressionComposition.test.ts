import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExpressionCompositionRequest } from "../../../shared/embodiment/ExpressionComposition";
import { expressionCompositionRequest } from "../../../shared/embodiment/ExpressionComposition";
import type { BehaviorIntent } from "../../../shared/behavior/BehaviorTypes";
import {
  ThreeExpressionCapabilityResolver,
  ThreeExpressionCompositionRuntime,
  ThreeExpressionDriver,
} from "../../../src/embodiment/ThreeExpressionComposition";

function request(contributions: ExpressionCompositionRequest["contributions"]): ExpressionCompositionRequest {
  return {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    intentId: "intent-1",
    stateRevision: 1,
    generatedAt: 1_000,
    contributions,
    protectedTargets: ["aa", "blink"],
    releaseStrategy: "fade_to_latest_baseline",
  };
}

function item(id: string, semantic: string, intensity: number, layer: "persistent_baseline" | "event_gesture") {
  return {
    contributionId: id,
    semantic,
    intensity,
    layer,
    source: layer === "persistent_baseline" ? "base_affect" as const : "event_accent" as const,
    priority: layer === "persistent_baseline" ? 30 : 70,
    enteredAt: 1_000,
    temporal: {
      fadeInMs: 100,
      fadeOutMs: 200,
      minimumHoldMs: 0,
      cooldownMs: 0,
      decayMs: 0,
      enterThreshold: 0,
      exitThreshold: 0.001,
    },
  };
}

test("expression request preserves base, activity, and accent identities", () => {
  const intent: BehaviorIntent = {
    schemaVersion: 1,
    intentId: "intent-layered",
    generatedAt: 1_000,
    stateRevision: 4,
    expression: {
      value: {
        emotion: "surprised",
        intensity: 0.8,
        composition: {
          base: { emotion: "warm", intensity: 0.4, source: "base_affect", reason: [], candidateId: "base-1", createdAt: 800 },
          activityModifier: { emotion: "speaking", intensity: 0.5, source: "activity", reason: [], candidateId: "activity-1", createdAt: 900 },
          accents: [{ emotion: "surprised", intensity: 0.8, source: "event_accent", reason: [], candidateId: "accent-1", createdAt: 950, expiresAt: 1_500 }],
        },
      },
      priority: 70,
      source: "event_accent",
      reason: [],
    },
  };
  const result = expressionCompositionRequest(intent, "avatar.vrm");
  assert.deepEqual(result?.contributions.map((entry) => entry.contributionId), ["base-1", "activity-1", "accent-1"]);
  assert.deepEqual(result?.contributions.map((entry) => entry.layer), ["persistent_baseline", "activity_modifier", "event_gesture"]);
  assert.ok(result?.protectedTargets.includes("aa"));
  assert.ok(result?.protectedTargets.includes("blink"));
});

test("native semantic wins before mapping and unknown semantics fail closed", () => {
  const resolver = new ThreeExpressionCapabilityResolver(["SpecialSmile", "happy", "relaxed", "aa", "blink"], ["aa", "blink"]);
  assert.equal(resolver.resolve("SpecialSmile").tier, "native_semantic");
  assert.equal(resolver.resolve("joy").tier, "mapped_native");
  assert.equal(resolver.resolve("warm").tier, "safe_approximation");
  assert.equal(resolver.resolve("made_up_face").tier, "safe_noop");
  assert.equal(resolver.resolve("aa").tier, "safe_noop");
  assert.equal(resolver.resolve("blink").tier, "safe_noop");
});

test("accent release fades only the accent back to the latest baseline", () => {
  const runtime = new ThreeExpressionCompositionRuntime("avatar.vrm", ["happy", "surprised"], ["aa", "blink"]);
  runtime.replace(request([
    item("base", "happy", 0.4, "persistent_baseline"),
    { ...item("accent", "surprised", 0.8, "event_gesture"), expiresAt: 1_200 },
  ]));
  const held = runtime.sample(1_150)!;
  assert.ok((held.values.find((entry) => entry.nativeName === "happy")?.value ?? 0) > 0.35);
  assert.ok((held.values.find((entry) => entry.nativeName === "surprised")?.value ?? 0) > 0.7);

  const releasing = runtime.sample(1_300)!;
  assert.ok((releasing.values.find((entry) => entry.nativeName === "surprised")?.value ?? 0) > 0);
  const released = runtime.sample(1_450)!;
  assert.equal(released.values.some((entry) => entry.nativeName === "surprised"), false);
  assert.ok((released.values.find((entry) => entry.nativeName === "happy")?.value ?? 0) > 0.35);
});

test("replacing an accent keeps the latest baseline live during release", () => {
  const runtime = new ThreeExpressionCompositionRuntime("avatar.vrm", ["happy", "sad"], ["aa", "blink"]);
  runtime.replace(request([
    item("base-happy", "happy", 0.35, "persistent_baseline"),
    item("accent-sad", "sad", 0.7, "event_gesture"),
  ]));
  runtime.sample(1_200);
  runtime.replace({ ...request([item("base-happy", "happy", 0.6, "persistent_baseline")]), intentId: "intent-2", stateRevision: 2, generatedAt: 1_250 }, 1_250);
  const frame = runtime.sample(1_350)!;
  assert.ok((frame.values.find((entry) => entry.nativeName === "happy")?.value ?? 0) >= 0.5);
  assert.ok((frame.values.find((entry) => entry.nativeName === "sad")?.value ?? 0) > 0);
  const settled = runtime.sample(1_500)!;
  assert.equal(settled.values.some((entry) => entry.nativeName === "sad"), false);
  assert.ok((settled.values.find((entry) => entry.nativeName === "happy")?.value ?? 0) >= 0.5);
});

test("active expression driver owns only resolved expression keys and preserves mouth and blink", () => {
  const values = new Map<string, number>([["happy", 0.5], ["aa", 0.7], ["blink", 0.8], ["Special", 0.4]]);
  const writes: string[] = [];
  const driver = new ThreeExpressionDriver("avatar.vrm", {
    has: (name) => values.has(name),
    set: (name, value) => { values.set(name, value); writes.push(name); },
  }, ["happy", "sad", "surprised", "angry", "relaxed"]);
  assert.equal(driver.setMode("active"), true);
  assert.equal(driver.apply({
    modelId: "avatar.vrm",
    intentId: "intent-active",
    stateRevision: 2,
    sampledAt: 1_000,
    values: [{ nativeName: "happy", value: 0.65, contributionIds: ["base"] }],
  }), true);
  assert.equal(values.get("happy"), 0.65);
  assert.equal(values.get("aa"), 0.7);
  assert.equal(values.get("blink"), 0.8);
  assert.equal(values.get("Special"), 0.4);
  assert.equal(writes.includes("aa"), false);
  assert.equal(writes.includes("blink"), false);
});

test("expression kill switch releases runtime values and stale model frames cannot write", () => {
  const values = new Map<string, number>([["happy", 0]]);
  const driver = new ThreeExpressionDriver("current.vrm", {
    has: (name) => values.has(name),
    set: (name, value) => values.set(name, value),
  }, ["happy"]);
  driver.setMode("active");
  assert.equal(driver.apply({
    modelId: "old.vrm",
    intentId: "stale",
    stateRevision: 1,
    sampledAt: 1_000,
    values: [{ nativeName: "happy", value: 1, contributionIds: ["accent"] }],
  }), false);
  assert.equal(values.get("happy"), 0);
  assert.equal(driver.apply({
    modelId: "current.vrm",
    intentId: "current",
    stateRevision: 2,
    sampledAt: 1_100,
    values: [{ nativeName: "happy", value: 0.8, contributionIds: ["base"] }],
  }), true);
  driver.setMode("legacy");
  assert.equal(values.get("happy"), 0);
  assert.equal(driver.diagnostics().releases, 1);
  assert.equal(driver.diagnostics().staleFrames, 1);
});

test("older expression requests cannot replace a newer model-scoped composition", () => {
  const runtime = new ThreeExpressionCompositionRuntime("avatar.vrm", ["happy", "sad"], ["aa", "blink"]);
  runtime.replace({ ...request([item("new", "happy", 0.8, "persistent_baseline")]), stateRevision: 4, generatedAt: 2_000 });
  assert.equal(runtime.replace({ ...request([item("old", "sad", 1, "event_gesture")]), stateRevision: 3, generatedAt: 2_100 }), false);
  const frame = runtime.sample(2_200)!;
  assert.equal(frame.values.some((entry) => entry.nativeName === "sad"), false);
  assert.equal(runtime.diagnostics().staleRequests, 1);
});
