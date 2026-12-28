import assert from "node:assert/strict";
import { test } from "node:test";
import type { GazeRuntimeRequest } from "../../../shared/embodiment/GazeRuntime";
import { ThreeEyeGazeDriver, ThreeEyeGazeRuntime, type ThreeNativeLookAtPort } from "../../../src/embodiment/ThreeEyeGaze";

function request(overrides: Partial<GazeRuntimeRequest> = {}): GazeRuntimeRequest {
  return {
    schemaVersion: 1,
    modelId: "avatar.vrm",
    intentId: "eye-intent",
    stateRevision: 1,
    generatedAt: 1_000,
    target: { kind: "screen", confidence: 1 },
    intensity: 1,
    priority: 60,
    holdHintMs: 300,
    spatialTarget: { space: "angular", x: Math.PI, y: -Math.PI },
    ...overrides,
  };
}

test("eye gaze coordinates with head range and clamps native LookAt angles", () => {
  const runtime = new ThreeEyeGazeRuntime("avatar.vrm");
  runtime.replace(request());
  let frame = runtime.sample(1_000)!;
  for (let now = 1_016; now < 2_000; now += 16) frame = runtime.sample(now)!;
  assert.ok(frame.yawDeg > 0 && frame.yawDeg <= 13);
  assert.ok(frame.pitchDeg < 0 && frame.pitchDeg >= -8);
});

test("exclusive gaze ownership releases EyeLook while an unclaimed performance composes", () => {
  const runtime = new ThreeEyeGazeRuntime("avatar.vrm");
  runtime.replace(request({ spatialTarget: { space: "angular", x: 0.25, y: 0.1 } }));
  for (let now = 1_000; now <= 1_500; now += 25) runtime.sample(now, false);
  const free = runtime.sample(1_525, false)!;
  const blocked = runtime.sample(1_650, true)!;
  assert.ok(Math.abs(free.yawDeg) > 0);
  assert.ok(Math.abs(blocked.yawDeg) < Math.abs(free.yawDeg));
  assert.equal(blocked.blocked, true);
});

test("native eye driver owns only LookAt direction and restores it on kill switch", () => {
  let auto = true;
  let yaw = 0;
  let pitch = 0;
  let blink = 0.72;
  const port: ThreeNativeLookAtPort = {
    available: () => true,
    autoUpdate: () => auto,
    setAutoUpdate: (value) => { auto = value; },
    setAngles: (nextYaw, nextPitch) => { yaw = nextYaw; pitch = nextPitch; },
    reset: () => { yaw = 0; pitch = 0; },
  };
  const driver = new ThreeEyeGazeDriver("avatar.vrm", port);
  assert.equal(driver.setMode("active"), true);
  assert.equal(driver.apply({ modelId: "avatar.vrm", intentId: "eye", stateRevision: 1, sampledAt: 1, yawDeg: 6, pitchDeg: 2, blocked: false }), true);
  assert.equal(auto, false);
  assert.equal(yaw, 6);
  assert.equal(pitch, 2);
  assert.equal(blink, 0.72);
  driver.setMode("legacy");
  assert.equal(auto, true);
  assert.equal(yaw, 0);
  assert.equal(pitch, 0);
  assert.equal(blink, 0.72);
  blink = 0.4;
  assert.equal(blink, 0.4);
});

test("missing native LookAt and stale model frames fail closed", () => {
  const unsupported = new ThreeEyeGazeDriver("avatar.vrm");
  assert.equal(unsupported.setMode("active"), false);
  let writes = 0;
  const driver = new ThreeEyeGazeDriver("avatar.vrm", {
    available: () => true,
    autoUpdate: () => false,
    setAutoUpdate: () => {},
    setAngles: () => { writes++; },
    reset: () => {},
  });
  driver.setMode("active");
  assert.equal(driver.apply({ modelId: "old.vrm", intentId: "old", stateRevision: 1, sampledAt: 1, yawDeg: 5, pitchDeg: 0, blocked: false }), false);
  assert.equal(writes, 0);
  assert.equal(driver.diagnostics().staleFrames, 1);
});
