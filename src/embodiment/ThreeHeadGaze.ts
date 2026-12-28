import * as THREE from "three";
import type { TakeoverMode } from "../../shared/behavior/RealTakeover";
import type { GazeRuntimeRequest } from "../../shared/embodiment/GazeRuntime";

export interface ThreeHeadGazeFrame {
  modelId: string;
  intentId: string;
  stateRevision: number;
  sampledAt: number;
  yaw: number;
  pitch: number;
  weight: number;
  blocked: boolean;
}

export interface ThreeHeadGazeSampleContext {
  exclusiveHeadOwner?: boolean;
}

export interface ThreeHeadGazeDiagnostics {
  modelId: string;
  mode: "shadow";
  requestCount: number;
  sampleCount: number;
  staleRequests: number;
  blockedSamples: number;
  active: boolean;
  lastFrame?: ThreeHeadGazeFrame;
}

const MAX_YAW = THREE.MathUtils.degToRad(22);
const MAX_PITCH = THREE.MathUtils.degToRad(14);
const ENTER_CONFIDENCE = 0.24;
const EXIT_CONFIDENCE = 0.12;
const DEAD_ZONE = THREE.MathUtils.degToRad(1.2);
const DEFAULT_HOLD_MS = 320;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function resolveGazeAngles(request: GazeRuntimeRequest): { yaw: number; pitch: number } {
  const spatial = request.spatialTarget;
  if (spatial?.space === "angular") return { yaw: spatial.x, pitch: spatial.y };
  if (spatial?.space === "screen_normalized") {
    return { yaw: clamp(spatial.x, -1, 1) * MAX_YAW, pitch: clamp(spatial.y, -1, 1) * MAX_PITCH };
  }
  if (spatial?.space === "world_direction") {
    const yaw = Math.atan2(spatial.x, Math.max(0.001, spatial.z ?? 1));
    const pitch = Math.atan2(-spatial.y, Math.max(0.001, Math.hypot(spatial.x, spatial.z ?? 1)));
    return { yaw, pitch };
  }
  switch (request.target.kind) {
    case "user":
    case "person": return { yaw: THREE.MathUtils.degToRad(-7), pitch: THREE.MathUtils.degToRad(-1) };
    case "screen":
    case "task": return { yaw: THREE.MathUtils.degToRad(6), pitch: THREE.MathUtils.degToRad(5) };
    case "object":
    case "location": return { yaw: THREE.MathUtils.degToRad(9), pitch: THREE.MathUtils.degToRad(1) };
    case "internal": return { yaw: THREE.MathUtils.degToRad(-3), pitch: THREE.MathUtils.degToRad(6) };
    default: return { yaw: 0, pitch: 0 };
  }
}

function damp(current: number, target: number, deltaSec: number): number {
  const alpha = 1 - Math.exp(-Math.max(0, deltaSec) * 8.5);
  return current + (target - current) * alpha;
}

export class ThreeHeadGazeRuntime {
  private request?: GazeRuntimeRequest;
  private requestCount = 0;
  private sampleCount = 0;
  private staleRequests = 0;
  private blockedSamples = 0;
  private active = false;
  private heldUntil = 0;
  private yaw = 0;
  private pitch = 0;
  private lastSampleAt = 0;
  private lastFrame?: ThreeHeadGazeFrame;
  private disposed = false;

  constructor(readonly modelId: string) {}

  replace(request: GazeRuntimeRequest): boolean {
    if (this.disposed || request.modelId !== this.modelId) return false;
    if (this.request && (
      request.stateRevision < this.request.stateRevision
      || (request.stateRevision === this.request.stateRevision && request.generatedAt < this.request.generatedAt)
    )) {
      this.staleRequests++;
      return false;
    }
    this.request = { ...request, target: { ...request.target }, ...(request.spatialTarget ? { spatialTarget: { ...request.spatialTarget } } : {}) };
    this.requestCount++;
    return true;
  }

  sample(nowMs: number, context: ThreeHeadGazeSampleContext = {}): ThreeHeadGazeFrame | undefined {
    const request = this.request;
    if (this.disposed || !request) return undefined;
    const confidence = clamp(request.target.confidence ?? 1, 0, 1);
    const blocked = Boolean(context.exclusiveHeadOwner);
    if (blocked) this.blockedSamples++;
    if (!blocked && !this.active && confidence >= ENTER_CONFIDENCE) {
      this.active = true;
      this.heldUntil = nowMs + Math.max(DEFAULT_HOLD_MS, request.holdHintMs);
    } else if (this.active && confidence < EXIT_CONFIDENCE && nowMs >= this.heldUntil) {
      this.active = false;
    }
    const desired = !blocked && this.active ? resolveGazeAngles(request) : { yaw: 0, pitch: 0 };
    const gain = clamp(request.intensity, 0, 1);
    let targetYaw = clamp(desired.yaw * gain, -MAX_YAW, MAX_YAW);
    let targetPitch = clamp(desired.pitch * gain, -MAX_PITCH, MAX_PITCH);
    if (Math.abs(targetYaw - this.yaw) < DEAD_ZONE) targetYaw = this.yaw;
    if (Math.abs(targetPitch - this.pitch) < DEAD_ZONE) targetPitch = this.pitch;
    const deltaSec = this.lastSampleAt ? Math.min(0.1, Math.max(0, (nowMs - this.lastSampleAt) / 1000)) : 1 / 60;
    this.lastSampleAt = nowMs;
    this.yaw = damp(this.yaw, targetYaw, deltaSec);
    this.pitch = damp(this.pitch, targetPitch, deltaSec);
    if (Math.abs(this.yaw) < 0.0001) this.yaw = 0;
    if (Math.abs(this.pitch) < 0.0001) this.pitch = 0;
    this.sampleCount++;
    this.lastFrame = {
      modelId: this.modelId,
      intentId: request.intentId,
      stateRevision: request.stateRevision,
      sampledAt: nowMs,
      yaw: this.yaw,
      pitch: this.pitch,
      weight: gain,
      blocked,
    };
    return this.lastFrame;
  }

  diagnostics(): ThreeHeadGazeDiagnostics {
    return {
      modelId: this.modelId,
      mode: "shadow",
      requestCount: this.requestCount,
      sampleCount: this.sampleCount,
      staleRequests: this.staleRequests,
      blockedSamples: this.blockedSamples,
      active: this.active,
      ...(this.lastFrame ? { lastFrame: { ...this.lastFrame } } : {}),
    };
  }

  dispose(): void {
    this.request = undefined;
    this.disposed = true;
  }
}

export class ThreeHeadGazeDriver {
  private readonly delta = new THREE.Quaternion();
  private readonly inverse = new THREE.Quaternion();
  private readonly world = new THREE.Quaternion();
  private readonly parentWorld = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
  private mode: TakeoverMode = "shadow";
  private writesApplied = 0;
  private releases = 0;
  private staleFrames = 0;
  private disposed = false;

  constructor(readonly modelId: string, private readonly head?: THREE.Object3D) {}

  setMode(mode: TakeoverMode): boolean {
    if (this.disposed) return false;
    if (mode === "active" && !this.head) {
      this.mode = "legacy";
      return false;
    }
    if (mode !== "active") this.release();
    this.mode = mode;
    return true;
  }

  beginFrame(): void {
    this.removeDelta();
  }

  apply(frame: ThreeHeadGazeFrame | undefined): boolean {
    if (this.disposed || this.mode !== "active" || !this.head || !frame) return false;
    if (frame.modelId !== this.modelId) {
      this.staleFrames++;
      return false;
    }
    this.euler.set(frame.pitch, frame.yaw, 0);
    this.world.setFromEuler(this.euler);
    if (this.head.parent) this.head.parent.getWorldQuaternion(this.parentWorld);
    else this.parentWorld.identity();
    this.delta.copy(this.parentWorld).invert().multiply(this.world).multiply(this.parentWorld);
    this.head.quaternion.premultiply(this.delta).normalize();
    this.writesApplied++;
    return true;
  }

  release(): void {
    const hadDelta = !this.deltaIsIdentity();
    this.removeDelta();
    if (hadDelta) this.releases++;
  }

  diagnostics() {
    return {
      modelId: this.modelId,
      mode: this.mode,
      supported: Boolean(this.head),
      writesApplied: this.writesApplied,
      releases: this.releases,
      staleFrames: this.staleFrames,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.release();
    this.disposed = true;
  }

  private removeDelta(): void {
    if (!this.head || this.deltaIsIdentity()) return;
    this.inverse.copy(this.delta).invert();
    this.head.quaternion.premultiply(this.inverse).normalize();
    this.delta.identity();
  }

  private deltaIsIdentity(): boolean {
    return this.delta.x === 0 && this.delta.y === 0 && this.delta.z === 0 && this.delta.w === 1;
  }
}
