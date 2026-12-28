import * as THREE from "three";
import type { TakeoverMode } from "../../shared/behavior/RealTakeover";
import type { GazeRuntimeRequest } from "../../shared/embodiment/GazeRuntime";
import { resolveGazeAngles } from "./ThreeHeadGaze";

export interface ThreeEyeGazeFrame {
  modelId: string;
  intentId: string;
  stateRevision: number;
  sampledAt: number;
  yawDeg: number;
  pitchDeg: number;
  blocked: boolean;
}

export interface ThreeNativeLookAtPort {
  available(): boolean;
  autoUpdate(): boolean;
  setAutoUpdate(value: boolean): void;
  setAngles(yawDeg: number, pitchDeg: number): void;
  reset(): void;
}

const MAX_EYE_YAW = 13;
const MAX_EYE_PITCH = 8;
const ENTER_CONFIDENCE = 0.24;
const EXIT_CONFIDENCE = 0.12;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function damp(current: number, target: number, deltaSec: number): number {
  const alpha = 1 - Math.exp(-Math.max(0, deltaSec) * 11);
  return current + (target - current) * alpha;
}

function eyeShare(yawDeg: number, pitchDeg: number): number {
  const magnitude = Math.hypot(yawDeg, pitchDeg);
  if (magnitude <= 8) return 0.78;
  if (magnitude <= 18) return 0.52;
  return 0.3;
}

export class ThreeEyeGazeRuntime {
  private request?: GazeRuntimeRequest;
  private yawDeg = 0;
  private pitchDeg = 0;
  private lastSampleAt = 0;
  private active = false;
  private heldUntil = 0;
  private requestCount = 0;
  private staleRequests = 0;
  private blockedSamples = 0;
  private lastFrame?: ThreeEyeGazeFrame;
  private disposed = false;

  constructor(readonly modelId: string) {}

  replace(request: GazeRuntimeRequest): boolean {
    if (this.disposed || request.modelId !== this.modelId) return false;
    if (this.request && (request.stateRevision < this.request.stateRevision
      || (request.stateRevision === this.request.stateRevision && request.generatedAt < this.request.generatedAt))) {
      this.staleRequests++;
      return false;
    }
    this.request = { ...request, target: { ...request.target }, ...(request.spatialTarget ? { spatialTarget: { ...request.spatialTarget } } : {}) };
    this.requestCount++;
    return true;
  }

  sample(nowMs: number, exclusiveOwner = false): ThreeEyeGazeFrame | undefined {
    const request = this.request;
    if (this.disposed || !request) return undefined;
    const confidence = clamp(request.target.confidence ?? 1, 0, 1);
    if (exclusiveOwner) this.blockedSamples++;
    if (!exclusiveOwner && !this.active && confidence >= ENTER_CONFIDENCE) {
      this.active = true;
      this.heldUntil = nowMs + Math.max(250, request.holdHintMs);
    } else if (this.active && confidence < EXIT_CONFIDENCE && nowMs >= this.heldUntil) {
      this.active = false;
    }
    const angles = !exclusiveOwner && this.active ? resolveGazeAngles(request) : { yaw: 0, pitch: 0 };
    const rawYaw = THREE.MathUtils.radToDeg(angles.yaw) * request.intensity;
    const rawPitch = THREE.MathUtils.radToDeg(angles.pitch) * request.intensity;
    const share = eyeShare(rawYaw, rawPitch);
    const targetYaw = clamp(rawYaw * share, -MAX_EYE_YAW, MAX_EYE_YAW);
    const targetPitch = clamp(rawPitch * share, -MAX_EYE_PITCH, MAX_EYE_PITCH);
    const deltaSec = this.lastSampleAt ? Math.min(0.1, Math.max(0, (nowMs - this.lastSampleAt) / 1000)) : 1 / 60;
    this.lastSampleAt = nowMs;
    this.yawDeg = damp(this.yawDeg, targetYaw, deltaSec);
    this.pitchDeg = damp(this.pitchDeg, targetPitch, deltaSec);
    if (Math.abs(this.yawDeg) < 0.005) this.yawDeg = 0;
    if (Math.abs(this.pitchDeg) < 0.005) this.pitchDeg = 0;
    this.lastFrame = {
      modelId: this.modelId,
      intentId: request.intentId,
      stateRevision: request.stateRevision,
      sampledAt: nowMs,
      yawDeg: this.yawDeg,
      pitchDeg: this.pitchDeg,
      blocked: exclusiveOwner,
    };
    return this.lastFrame;
  }

  diagnostics() {
    return {
      modelId: this.modelId,
      mode: "shadow" as const,
      requestCount: this.requestCount,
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

export class ThreeEyeGazeDriver {
  private mode: TakeoverMode = "shadow";
  private previousAutoUpdate = true;
  private ownsLookAt = false;
  private writesApplied = 0;
  private releases = 0;
  private staleFrames = 0;
  private disposed = false;

  constructor(readonly modelId: string, private readonly port?: ThreeNativeLookAtPort) {}

  setMode(mode: TakeoverMode): boolean {
    if (this.disposed) return false;
    if (mode === "active" && !this.port?.available()) {
      this.release();
      this.mode = "legacy";
      return false;
    }
    if (mode !== "active") this.release();
    this.mode = mode;
    return true;
  }

  apply(frame: ThreeEyeGazeFrame | undefined): boolean {
    if (this.disposed || this.mode !== "active" || !this.port || !frame) return false;
    if (frame.modelId !== this.modelId) {
      this.staleFrames++;
      return false;
    }
    if (!this.ownsLookAt) {
      this.previousAutoUpdate = this.port.autoUpdate();
      this.port.setAutoUpdate(false);
      this.ownsLookAt = true;
    }
    this.port.setAngles(frame.yawDeg, frame.pitchDeg);
    this.writesApplied++;
    return true;
  }

  release(): void {
    if (!this.ownsLookAt || !this.port) return;
    this.port.reset();
    this.port.setAutoUpdate(this.previousAutoUpdate);
    this.ownsLookAt = false;
    this.releases++;
  }

  diagnostics() {
    return {
      modelId: this.modelId,
      mode: this.mode,
      nativeLookAt: Boolean(this.port?.available()),
      ownsLookAt: this.ownsLookAt,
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
}
