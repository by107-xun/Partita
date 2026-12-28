import type { TakeoverMode } from "../../shared/behavior/RealTakeover";
import type { BlinkRuntimeRequest } from "../../shared/embodiment/BlinkRuntime";

export interface ThreeBlinkFrame {
  modelId: string;
  intentId: string;
  stateRevision: number;
  sampledAt: number;
  closure: number;
}

export interface ThreeBlinkPort {
  has(name: "blink" | "blinkLeft" | "blinkRight"): boolean;
  set(name: "blink" | "blinkLeft" | "blinkRight", value: number): void;
}

export class ThreeBlinkRuntime {
  private request?: BlinkRuntimeRequest;
  private requestCount = 0;
  private sampleCount = 0;
  private staleRequests = 0;
  private lastFrame?: ThreeBlinkFrame;
  private disposed = false;

  constructor(readonly modelId: string) {}

  replace(request: BlinkRuntimeRequest): boolean {
    if (this.disposed || request.modelId !== this.modelId) return false;
    if (this.request && (request.stateRevision < this.request.stateRevision
      || (request.stateRevision === this.request.stateRevision && request.generatedAt < this.request.generatedAt))) {
      this.staleRequests++;
      return false;
    }
    this.request = { ...request };
    this.requestCount++;
    return true;
  }

  sample(nowMs: number): ThreeBlinkFrame | undefined {
    const request = this.request;
    if (this.disposed || !request) return undefined;
    const interval = Math.max(request.durationMs + 100, request.intervalMs);
    const phase = ((nowMs % interval) + interval) % interval;
    const closure = phase < request.durationMs
      ? Math.max(0, Math.min(1, Math.sin((phase / request.durationMs) * Math.PI)))
      : 0;
    this.sampleCount++;
    this.lastFrame = {
      modelId: this.modelId,
      intentId: request.intentId,
      stateRevision: request.stateRevision,
      sampledAt: nowMs,
      closure,
    };
    return this.lastFrame;
  }

  diagnostics() {
    return {
      modelId: this.modelId,
      mode: "shadow" as const,
      requestCount: this.requestCount,
      sampleCount: this.sampleCount,
      staleRequests: this.staleRequests,
      ...(this.lastFrame ? { lastFrame: { ...this.lastFrame } } : {}),
    };
  }

  dispose(): void {
    this.request = undefined;
    this.disposed = true;
  }
}

export class ThreeBlinkDriver {
  private readonly names: Array<"blink" | "blinkLeft" | "blinkRight">;
  private mode: TakeoverMode = "shadow";
  private writesApplied = 0;
  private releases = 0;
  private staleFrames = 0;
  private ownsBlink = false;
  private disposed = false;

  constructor(readonly modelId: string, private readonly port: ThreeBlinkPort) {
    this.names = port.has("blink")
      ? ["blink"]
      : (["blinkLeft", "blinkRight"] as const).filter((name) => port.has(name));
  }

  setMode(mode: TakeoverMode): boolean {
    if (this.disposed) return false;
    if (mode === "active" && this.names.length === 0) {
      this.mode = "legacy";
      return false;
    }
    if (mode !== "active") this.release();
    this.mode = mode;
    return true;
  }

  apply(frame: ThreeBlinkFrame | undefined): boolean {
    if (this.disposed || this.mode !== "active" || !frame) return false;
    if (frame.modelId !== this.modelId) {
      this.staleFrames++;
      return false;
    }
    for (const name of this.names) {
      this.port.set(name, frame.closure);
      this.writesApplied++;
    }
    this.ownsBlink = true;
    return true;
  }

  release(): void {
    if (!this.ownsBlink || !this.names.length) return;
    for (const name of this.names) this.port.set(name, 0);
    this.ownsBlink = false;
    this.releases++;
  }

  diagnostics() {
    return {
      modelId: this.modelId,
      mode: this.mode,
      ownedExpressions: [...this.names],
      ownsBlink: this.ownsBlink,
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
