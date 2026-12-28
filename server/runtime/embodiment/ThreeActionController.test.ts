import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { ActionChannelClaims } from "../../../shared/behavior/ActionChannelClaims";
import { ACTION_EXECUTION_EVENT_TYPES } from "../../../shared/behavior/ActionLifecycle";
import {
  createThreeMixerActionPort,
  ThreeActionController,
  toThreeActionRuntimeEvent,
  type ThreeActionControllerCallbacks,
  type ThreeActionHandle,
  type ThreeActionLifecycleEvent,
  type ThreeActionPort,
  type ThreeActionRequest,
  type ThreeBaselineRestoreRequest,
} from "../../../src/embodiment/ThreeActionController";

class FakeHandle implements ThreeActionHandle {
  prepared = 0;
  played = 0;
  stopped = 0;
  fadeIns: number[] = [];
  fadeOuts: number[] = [];
  crossFades: Array<{ previous: string; duration: number }> = [];

  constructor(readonly resourceName: string) {}
  prepareOneShot(): void { this.prepared += 1; }
  play(): void { this.played += 1; }
  fadeIn(durationSec: number): void { this.fadeIns.push(durationSec); }
  crossFadeFrom(previous: ThreeActionHandle, durationSec: number): void {
    this.crossFades.push({ previous: previous.resourceName, duration: durationSec });
  }
  fadeOut(durationSec: number): void { this.fadeOuts.push(durationSec); }
  stop(): void { this.stopped += 1; }
}

class FakePort implements ThreeActionPort {
  readonly handles = new Map<string, FakeHandle>();
  readonly listeners = new Set<(handle: ThreeActionHandle) => void>();
  disposeCount = 0;

  constructor(resources: string[]) {
    for (const resource of resources) this.handles.set(resource, new FakeHandle(resource));
  }

  resources(): string[] { return [...this.handles.keys()]; }
  action(resourceName: string): ThreeActionHandle | undefined { return this.handles.get(resourceName); }
  onFinished(listener: (handle: ThreeActionHandle) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  finish(resourceName: string): void {
    const handle = this.handles.get(resourceName);
    if (handle) for (const listener of this.listeners) listener(handle);
  }
  dispose(): void { this.disposeCount += 1; }
}

function exclusive(channel: keyof ActionChannelClaims): ActionChannelClaims {
  return {
    gaze: "none",
    expression: "none",
    posture: "none",
    gesture: "none",
    spatial: "none",
    [channel]: "exclusive",
  };
}

function request(actionId: string, resourceName: string, overrides: Partial<ThreeActionRequest> = {}): ThreeActionRequest {
  return {
    actionId,
    actionToken: `token:${actionId}`,
    resourceName,
    claims: exclusive("gesture"),
    priority: 50,
    interrupt: "lower",
    issuedAt: 1_000,
    ...overrides,
  };
}

function harness(resources = ["Wave", "Nod"]) {
  const port = new FakePort(resources);
  const lifecycle: ThreeActionLifecycleEvent[] = [];
  const acquired: string[] = [];
  const released: Array<{ token: string; reason: string }> = [];
  const restores: ThreeBaselineRestoreRequest[] = [];
  const callbacks: ThreeActionControllerCallbacks = {
    onLifecycle: (event) => lifecycle.push(event),
    onAcquireClaim: (token) => { acquired.push(token); },
    onReleaseClaim: (token, reason) => released.push({ token, reason }),
    onRestoreRequested: (restore) => restores.push(restore),
  };
  return {
    port,
    lifecycle,
    acquired,
    released,
    restores,
    controller: new ThreeActionController(port, callbacks),
  };
}

test("controller registers clips, resolves fallback, and treats a missing clip as a safe no-op", () => {
  const current = harness();
  assert.deepEqual(current.controller.snapshot().registeredResources, ["Wave", "Nod"]);

  const fallback = current.controller.play(request("fallback", "Missing", { fallbackResources: ["Nod"] }), 1_100);
  const missing = current.controller.play(request("missing", "Absent"), 1_100);

  assert.equal(fallback.status, "started");
  assert.equal(fallback.resolvedResource, "Nod");
  assert.equal(missing.status, "noop");
  assert.equal(missing.reason, "no_registered_clip");
  assert.equal(current.lifecycle.some((event) => event.actionId === "fallback" && event.type === "fallback"), true);
  assert.equal(current.acquired.includes("token:missing"), false);
});

test("mixer completion releases once and requests the latest baseline instead of fixed idle", () => {
  const current = harness(["Wave"]);
  current.controller.setCurrentBaseline({ intentId: "speaking", stateRevision: 4, resourceName: "SpeakingBase" });
  assert.equal(current.controller.play(request("wave", "Wave"), 1_100).status, "started");
  current.controller.setCurrentBaseline({ intentId: "listening", stateRevision: 5, resourceName: "ListeningBase" });

  current.port.finish("Wave");
  current.port.finish("Wave");

  assert.equal(current.released.length, 1);
  assert.equal(current.restores.length, 1);
  assert.equal(current.restores[0].strategy, "recompute_latest_behavior_intent");
  assert.equal(current.restores[0].currentBaseline?.intentId, "listening");
  assert.equal(current.lifecycle.filter((event) => event.actionId === "wave" && event.type === "completed").length, 1);
  assert.deepEqual(current.controller.snapshot().activeActions, []);
  assert.equal(current.port.handles.get("Wave")?.stopped, 0);
  assert.deepEqual(current.port.handles.get("Wave")?.fadeOuts, [0.18]);
  const reusedToken = current.controller.play(request("wave-again", "Wave", { actionToken: "token:wave" }), 1_300);
  assert.equal(reusedToken.status, "blocked");
  assert.equal(reusedToken.reason, "action_token_already_released");
  assert.equal(current.released.length, 1);
});

test("same-channel actions obey priority and crossfade when interruption is allowed", () => {
  const current = harness(["Low", "Blocked", "High"]);
  assert.equal(current.controller.play(request("low", "Low", { priority: 20 }), 1_100).status, "started");
  assert.equal(current.controller.play(request("blocked", "Blocked", { priority: 10 }), 1_200).status, "blocked");
  assert.equal(current.controller.snapshot().activeActions[0]?.actionId, "low");

  const high = current.controller.play(request("high", "High", { priority: 30, fadeInSec: 0.25 }), 1_300);
  assert.equal(high.status, "started");
  assert.deepEqual(current.port.handles.get("High")?.crossFades, [{ previous: "Low", duration: 0.25 }]);
  assert.equal(current.released.filter((item) => item.token === "token:low").length, 1);
  assert.equal(current.restores.length, 0);
  assert.deepEqual(current.controller.snapshot().activeActions.map((item) => item.actionId), ["high"]);
  current.port.finish("Low");
  assert.deepEqual(current.controller.snapshot().activeActions.map((item) => item.actionId), ["high"]);
  assert.equal(current.released.filter((item) => item.token === "token:high").length, 0);
});

test("runtime kill switch interruption releases every gesture once and restores the latest baseline", () => {
  const current = harness(["Wave"]);
  current.controller.setCurrentBaseline({ intentId: "speaking", stateRevision: 4 });
  current.controller.play(request("wave", "Wave"), 1_100);
  current.controller.setCurrentBaseline({ intentId: "listening", stateRevision: 5 });

  assert.equal(current.controller.interruptAll("runtime_takeover_disabled", 1_200), 1);
  assert.equal(current.controller.interruptAll("runtime_takeover_disabled", 1_300), 0);
  current.port.finish("Wave");

  assert.equal(current.released.length, 1);
  assert.equal(current.released[0].reason, "runtime_takeover_disabled");
  assert.equal(current.restores.length, 1);
  assert.equal(current.restores[0].currentBaseline?.intentId, "listening");
  assert.deepEqual(current.controller.snapshot().activeActions, []);
});

test("actions with disjoint exclusive channels can remain active together", () => {
  const current = harness(["Look", "Step"]);
  current.controller.play(request("look", "Look", { claims: exclusive("gaze") }), 1_100);
  current.controller.play(request("step", "Step", { claims: exclusive("spatial") }), 1_200);

  assert.deepEqual(current.controller.snapshot().activeActions.map((item) => item.actionId), ["look", "step"]);
});

test("model unload interrupts active actions, releases once, and removes listeners", () => {
  const current = harness(["Wave"]);
  current.controller.setCurrentBaseline({ intentId: "idle", stateRevision: 1 });
  current.controller.play(request("wave", "Wave"), 1_100);

  current.controller.unload(1_200);
  current.controller.unload(1_300);
  current.port.finish("Wave");

  assert.equal(current.port.disposeCount, 1);
  assert.equal(current.released.length, 1);
  assert.equal(current.released[0].reason, "model_unload");
  assert.equal(current.restores.length, 0);
  assert.equal(current.lifecycle.filter((event) => event.type === "interrupted").length, 1);
  assert.deepEqual(current.controller.snapshot(), { loaded: false, registeredResources: [], activeActions: [] });
  assert.equal(current.controller.play(request("after-unload", "Wave"), 1_400).reason, "controller_unloaded");
});

test("real Three mixer port configures one-shots and forwards finished exactly once", () => {
  const root = new THREE.Object3D();
  const mixer = new THREE.AnimationMixer(root);
  const clip = new THREE.AnimationClip("Wave", 0.1, []);
  const lifecycle: ThreeActionLifecycleEvent[] = [];
  const released: string[] = [];
  const controller = new ThreeActionController(createThreeMixerActionPort(mixer, [clip]), {
    onLifecycle: (event) => lifecycle.push(event),
    onReleaseClaim: (token) => released.push(token),
  });

  assert.equal(controller.play(request("real-wave", "Wave"), 1_100).status, "started");
  const action = mixer.existingAction(clip);
  assert.equal(action?.loop, THREE.LoopOnce);
  assert.equal(action?.clampWhenFinished, true);
  mixer.update(0.2);
  mixer.update(0.2);

  assert.equal(lifecycle.filter((event) => event.type === "completed").length, 1);
  assert.deepEqual(released, ["token:real-wave"]);
  assert.deepEqual(controller.snapshot().activeActions, []);
  controller.unload(1_500);
});

test("real Three mixer restores the pre-action pose after completion and kill-switch interruption", () => {
  const root = new THREE.Object3D();
  root.name = "Root";
  const arm = new THREE.Object3D();
  arm.name = "Arm";
  root.add(arm);
  const mixer = new THREE.AnimationMixer(root);
  const raised = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2));
  const clip = new THREE.AnimationClip("Wave", 0.1, [
    new THREE.QuaternionKeyframeTrack("Arm.quaternion", [0, 0.1], [
      0, 0, 0, 1,
      raised.x, raised.y, raised.z, raised.w,
    ]),
  ]);
  const controller = new ThreeActionController(createThreeMixerActionPort(mixer, [clip]));

  assert.equal(controller.play(request("complete-wave", "Wave"), 1_100).status, "started");
  mixer.update(0.05);
  assert.equal(arm.quaternion.angleTo(new THREE.Quaternion()) > 0.1, true);
  mixer.update(0.06);
  assert.equal(arm.quaternion.angleTo(new THREE.Quaternion()) > 0.1, true);
  mixer.update(0.2);
  assert.equal(arm.quaternion.angleTo(new THREE.Quaternion()) < 1e-6, true);

  assert.equal(controller.play(request("killed-wave", "Wave"), 1_300).status, "started");
  mixer.update(0.05);
  assert.equal(arm.quaternion.angleTo(new THREE.Quaternion()) > 0.1, true);
  assert.equal(controller.interruptAll("runtime_takeover_disabled", 1_350), 1);
  assert.equal(arm.quaternion.angleTo(new THREE.Quaternion()) < 1e-6, true);
  assert.deepEqual(controller.snapshot().activeActions, []);
  controller.unload(1_500);
});

test("real Three mixer ignores the interrupted clip's late finish after a priority crossfade", () => {
  const root = new THREE.Object3D();
  root.name = "Root";
  const mixer = new THREE.AnimationMixer(root);
  const lowClip = new THREE.AnimationClip("Low", 0.1, [
    new THREE.NumberKeyframeTrack(".rotation[x]", [0, 0.1], [0, 0.1]),
  ]);
  const highClip = new THREE.AnimationClip("High", 0.35, [
    new THREE.NumberKeyframeTrack(".rotation[y]", [0, 0.35], [0, 0.2]),
  ]);
  const released: string[] = [];
  const lifecycle: ThreeActionLifecycleEvent[] = [];
  const controller = new ThreeActionController(createThreeMixerActionPort(mixer, [lowClip, highClip]), {
    onLifecycle: (event) => lifecycle.push(event),
    onReleaseClaim: (token) => released.push(token),
  });

  controller.play(request("low-real", "Low", { priority: 20 }), 1_100);
  controller.play(request("high-real", "High", { priority: 40, fadeInSec: 0.2 }), 1_150);
  mixer.update(0.15);

  assert.deepEqual(controller.snapshot().activeActions.map((item) => item.actionId), ["high-real"]);
  assert.deepEqual(released, ["token:low-real"]);
  assert.equal(lifecycle.filter((event) => event.actionId === "low-real" && event.type === "completed").length, 0);

  mixer.update(0.3);
  assert.deepEqual(released, ["token:low-real", "token:high-real"]);
  assert.deepEqual(controller.snapshot().activeActions, []);
  controller.unload(1_600);
});

test("controller lifecycle maps terminal execution into the shared RuntimeEvent contract", () => {
  const runtimeEvent = toThreeActionRuntimeEvent({
    type: "completed",
    actionId: "wave-action",
    actionToken: "wave-token",
    occurredAt: 1_500,
    requestedResource: "Wave",
    resolvedResource: "Wave01",
    reason: "mixer_finished",
  }, { modelId: "vrm-model", sessionId: "pet-session" });

  assert.deepEqual(runtimeEvent, {
    type: ACTION_EXECUTION_EVENT_TYPES.completed,
    capturedAt: 1_500,
    payload: {
      actionId: "wave-action",
      executionId: "wave-action",
      actionToken: "wave-token",
      modelId: "vrm-model",
      sessionId: "pet-session",
      requestedResource: "Wave",
      resolvedResource: "Wave01",
      reason: "mixer_finished",
    },
  });
  assert.equal(toThreeActionRuntimeEvent({
    type: "resolved",
    actionId: "wave-action",
    actionToken: "wave-token",
    occurredAt: 1_400,
    requestedResource: "Wave",
    reason: "clip_resolved",
  }, { modelId: "vrm-model", sessionId: "pet-session" }), undefined);
});
