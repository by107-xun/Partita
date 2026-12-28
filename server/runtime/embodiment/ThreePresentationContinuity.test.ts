import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { BlinkRuntimeRequest } from "../../../shared/embodiment/BlinkRuntime";
import type { ExpressionCompositionRequest } from "../../../shared/embodiment/ExpressionComposition";
import type { GazeRuntimeRequest } from "../../../shared/embodiment/GazeRuntime";
import { ThreeBlinkDriver, ThreeBlinkRuntime } from "../../../src/embodiment/ThreeBlink";
import { ThreeEyeGazeDriver, ThreeEyeGazeRuntime } from "../../../src/embodiment/ThreeEyeGaze";
import { ThreeExpressionCompositionRuntime, ThreeExpressionDriver } from "../../../src/embodiment/ThreeExpressionComposition";
import { ThreeHeadGazeDriver, ThreeHeadGazeRuntime } from "../../../src/embodiment/ThreeHeadGaze";

const modelId = "avatar.vrm";

function expressionRequest(): ExpressionCompositionRequest {
  return {
    schemaVersion: 1,
    modelId,
    intentId: "presentation-1",
    stateRevision: 1,
    generatedAt: 1_000,
    protectedTargets: ["aa", "blink"],
    releaseStrategy: "fade_to_latest_baseline",
    contributions: [{
      contributionId: "warm-baseline",
      semantic: "warm",
      intensity: 0.6,
      layer: "persistent_baseline",
      source: "base_affect",
      priority: 30,
      enteredAt: 1_000,
      temporal: { fadeInMs: 0, fadeOutMs: 180, minimumHoldMs: 0, cooldownMs: 0, decayMs: 0, enterThreshold: 0, exitThreshold: 0.001 },
    }, {
      contributionId: "surprise-accent",
      semantic: "surprised",
      intensity: 0.7,
      layer: "event_gesture",
      source: "event_accent",
      priority: 70,
      enteredAt: 1_000,
      expiresAt: 1_500,
      temporal: { fadeInMs: 0, fadeOutMs: 180, minimumHoldMs: 0, cooldownMs: 0, decayMs: 0, enterThreshold: 0, exitThreshold: 0.001 },
    }],
  };
}

function gazeRequest(): GazeRuntimeRequest {
  return {
    schemaVersion: 1,
    modelId,
    intentId: "presentation-1",
    stateRevision: 1,
    generatedAt: 1_000,
    target: { kind: "screen", confidence: 1 },
    intensity: 0.9,
    priority: 60,
    holdHintMs: 300,
    spatialTarget: { space: "angular", x: 0.22, y: 0.06 },
  };
}

function blinkRequest(): BlinkRuntimeRequest {
  return { schemaVersion: 1, modelId, intentId: "presentation-1", stateRevision: 1, generatedAt: 1_000, intervalMs: 4_600, durationMs: 160 };
}

test("expression, HeadLook, native EyeLook, blink, and mouth remain independently composable", () => {
  const values = new Map<string, number>([["happy", 0], ["surprised", 0], ["aa", 0.62], ["blink", 0]]);
  const expression = new ThreeExpressionCompositionRuntime(modelId, [...values.keys()], ["aa", "blink"]);
  const expressionDriver = new ThreeExpressionDriver(modelId, { has: (name) => values.has(name), set: (name, value) => values.set(name, value) }, ["happy", "surprised"]);
  const headNode = new THREE.Object3D();
  const head = new ThreeHeadGazeRuntime(modelId);
  const headDriver = new ThreeHeadGazeDriver(modelId, headNode);
  let autoLookAt = true;
  let eyeYaw = 0;
  let eyePitch = 0;
  const eye = new ThreeEyeGazeRuntime(modelId);
  const eyeDriver = new ThreeEyeGazeDriver(modelId, {
    available: () => true,
    autoUpdate: () => autoLookAt,
    setAutoUpdate: (value) => { autoLookAt = value; },
    setAngles: (yaw, pitch) => { eyeYaw = yaw; eyePitch = pitch; },
    reset: () => { eyeYaw = 0; eyePitch = 0; },
  });
  const blink = new ThreeBlinkRuntime(modelId);
  const blinkDriver = new ThreeBlinkDriver(modelId, { has: (name) => values.has(name), set: (name, value) => values.set(name, value) });

  expression.replace(expressionRequest());
  head.replace(gazeRequest());
  eye.replace(gazeRequest());
  blink.replace(blinkRequest());
  expressionDriver.setMode("active");
  headDriver.setMode("active");
  eyeDriver.setMode("active");
  blinkDriver.setMode("active");

  for (let now = 1_000; now <= 1_400; now += 20) {
    headDriver.beginFrame();
    expressionDriver.apply(expression.sample(now));
    headDriver.apply(head.sample(now, { exclusiveHeadOwner: false }));
    eyeDriver.apply(eye.sample(now, false));
    blinkDriver.apply(blink.sample(now));
  }
  const freeHeadY = Math.abs(headNode.quaternion.y);
  const freeEyeYaw = Math.abs(eyeYaw);
  assert.ok((values.get("happy") ?? 0) > 0);
  assert.ok((values.get("surprised") ?? 0) > 0);
  assert.equal(values.get("aa"), 0.62);
  assert.ok(freeHeadY > 0);
  assert.ok(freeEyeYaw > 0);

  for (let now = 1_420; now <= 1_900; now += 20) {
    headDriver.beginFrame();
    expressionDriver.apply(expression.sample(now));
    headDriver.apply(head.sample(now, { exclusiveHeadOwner: true }));
    eyeDriver.apply(eye.sample(now, true));
    blinkDriver.apply(blink.sample(now));
  }
  assert.ok(Math.abs(headNode.quaternion.y) < freeHeadY);
  assert.ok(Math.abs(eyeYaw) < freeEyeYaw);
  assert.ok((values.get("happy") ?? 0) > 0);
  assert.equal(values.get("aa"), 0.62);

  for (let now = 1_920; now <= 2_400; now += 20) {
    headDriver.beginFrame();
    headDriver.apply(head.sample(now, { exclusiveHeadOwner: false }));
    eyeDriver.apply(eye.sample(now, false));
  }
  assert.ok(Math.abs(headNode.quaternion.y) > 0);
  assert.ok(Math.abs(eyeYaw) > 0);

  expressionDriver.setMode("legacy");
  headDriver.setMode("legacy");
  eyeDriver.setMode("legacy");
  blinkDriver.setMode("legacy");
  assert.ok(Math.abs(headNode.quaternion.y) < 1e-8);
  assert.equal(eyeYaw, 0);
  assert.equal(eyePitch, 0);
  assert.equal(autoLookAt, true);
  assert.equal(values.get("happy"), 0);
  assert.equal(values.get("surprised"), 0);
  assert.equal(values.get("blink"), 0);
  assert.equal(values.get("aa"), 0.62);
});

test("model switch isolation rejects every stale presentation frame", () => {
  const headNode = new THREE.Object3D();
  const headDriver = new ThreeHeadGazeDriver("new.vrm", headNode);
  headDriver.setMode("active");
  assert.equal(headDriver.apply({ modelId: "old.vrm", intentId: "old", stateRevision: 1, sampledAt: 1, yaw: 0.2, pitch: 0, weight: 1, blocked: false }), false);
  let blinkWrites = 0;
  const blinkDriver = new ThreeBlinkDriver("new.vrm", { has: (name) => name === "blink", set: () => { blinkWrites++; } });
  blinkDriver.setMode("active");
  assert.equal(blinkDriver.apply({ modelId: "old.vrm", intentId: "old", stateRevision: 1, sampledAt: 1, closure: 1 }), false);
  assert.equal(blinkWrites, 0);
  assert.equal(headNode.quaternion.y, 0);
});
