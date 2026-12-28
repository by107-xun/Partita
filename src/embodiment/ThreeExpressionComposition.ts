import {
  composeBodyScalar,
  evaluateBodyContribution,
  type BodyScalarContribution,
} from "../../shared/embodiment/BodyComposition";
import type {
  ExpressionCompositionRequest,
  ExpressionContributionRequest,
  ExpressionResolutionTier,
} from "../../shared/embodiment/ExpressionComposition";
import type { TakeoverMode } from "../../shared/behavior/RealTakeover";

export interface ResolvedExpressionCapability {
  semantic: string;
  nativeName?: string;
  tier: ExpressionResolutionTier;
  weightScale: number;
  reason: string;
}

export interface ThreeExpressionFrame {
  modelId: string;
  intentId: string;
  stateRevision: number;
  sampledAt: number;
  values: ReadonlyArray<{
    nativeName: string;
    value: number;
    contributionIds: string[];
  }>;
}

export interface ThreeExpressionDiagnostics {
  modelId: string;
  mode: "shadow";
  nativeExpressions: string[];
  protectedExpressions: string[];
  requestCount: number;
  sampleCount: number;
  staleRequests: number;
  writesApplied: 0;
  activeContributions: Array<{
    contributionId: string;
    semantic: string;
    nativeName?: string;
    tier: ExpressionResolutionTier;
    releasing: boolean;
  }>;
  unresolvedSemantics: string[];
  lastFrame?: ThreeExpressionFrame;
}

export interface ThreeExpressionValuePort {
  has(nativeName: string): boolean;
  set(nativeName: string, value: number): void;
}

export interface ThreeExpressionDriverDiagnostics {
  modelId: string;
  mode: TakeoverMode;
  ownedExpressions: string[];
  writesApplied: number;
  framesApplied: number;
  releases: number;
  staleFrames: number;
}

interface StoredContribution {
  request: ExpressionContributionRequest;
  resolution: ResolvedExpressionCapability;
  scalar?: BodyScalarContribution;
}

const MAPPED_NATIVE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  joy: ["happy"],
  happiness: ["happy"],
  surprise: ["surprised"],
  sorrow: ["sad"],
  calm: ["relaxed", "neutral"],
});

const SAFE_APPROXIMATIONS: Readonly<Record<string, { names: readonly string[]; scale: number }>> = Object.freeze({
  warm: { names: ["happy"], scale: 0.42 },
  engaged: { names: ["happy"], scale: 0.3 },
  speaking: { names: ["happy"], scale: 0.18 },
  curious: { names: ["surprised"], scale: 0.38 },
  shy: { names: ["relaxed"], scale: 0.42 },
  tired: { names: ["relaxed"], scale: 0.58 },
  focused: { names: ["neutral", "relaxed"], scale: 0.16 },
  thinking: { names: ["neutral", "relaxed"], scale: 0.14 },
  listening: { names: ["neutral", "relaxed"], scale: 0.1 },
  neutral: { names: ["neutral", "relaxed"], scale: 0.22 },
});

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export class ThreeExpressionCapabilityResolver {
  private readonly nativeBySemantic = new Map<string, string>();
  private readonly protected = new Set<string>();

  constructor(nativeNames: readonly string[], protectedNames: readonly string[]) {
    for (const nativeName of nativeNames) {
      this.nativeBySemantic.set(nativeName.trim().toLowerCase(), nativeName);
    }
    for (const protectedName of protectedNames) this.protected.add(protectedName.toLowerCase());
  }

  resolve(semanticValue: string): ResolvedExpressionCapability {
    const semantic = semanticValue.trim().toLowerCase();
    const exact = this.nativeBySemantic.get(semantic);
    if (exact && !this.protected.has(exact.toLowerCase())) {
      return { semantic, nativeName: exact, tier: "native_semantic", weightScale: 1, reason: "exact model-native semantic expression" };
    }
    for (const candidate of MAPPED_NATIVE[semantic] ?? []) {
      const nativeName = this.nativeBySemantic.get(candidate.toLowerCase());
      if (nativeName && !this.protected.has(nativeName.toLowerCase())) {
        return { semantic, nativeName, tier: "mapped_native", weightScale: 1, reason: `compatible native mapping ${semantic} -> ${candidate}` };
      }
    }
    const approximation = SAFE_APPROXIMATIONS[semantic];
    for (const candidate of approximation?.names ?? []) {
      const nativeName = this.nativeBySemantic.get(candidate.toLowerCase());
      if (nativeName && !this.protected.has(nativeName.toLowerCase())) {
        return {
          semantic,
          nativeName,
          tier: "safe_approximation",
          weightScale: approximation!.scale,
          reason: `low-weight safe approximation ${semantic} -> ${candidate}`,
        };
      }
    }
    return { semantic, tier: "safe_noop", weightScale: 0, reason: "model exposes no safe native expression mapping" };
  }
}

function scalarContribution(
  modelId: string,
  request: ExpressionContributionRequest,
  resolution: ResolvedExpressionCapability,
): BodyScalarContribution | undefined {
  if (!resolution.nativeName) return undefined;
  return {
    contributionId: request.contributionId,
    modelId,
    channel: "expression",
    layer: request.layer,
    writerId: "three_expression_composer",
    value: clampUnit(request.intensity * resolution.weightScale),
    priority: request.priority,
    policy: "additive",
    enteredAt: request.enteredAt,
    temporal: { ...request.temporal },
    releasePolicy: { mode: "fade_to_latest_baseline", fadeOutMs: request.temporal.fadeOutMs },
    afterglowPolicy: { mode: "none" },
    ...(request.expiresAt !== undefined ? { releaseRequestedAt: request.expiresAt } : {}),
    clamp: { min: 0, max: 1 },
  };
}

export class ThreeExpressionCompositionRuntime {
  private readonly contributions = new Map<string, StoredContribution>();
  private readonly resolver: ThreeExpressionCapabilityResolver;
  private readonly nativeExpressions: string[];
  private readonly protectedExpressions: string[];
  private requestCount = 0;
  private sampleCount = 0;
  private lastFrame?: ThreeExpressionFrame;
  private lastIntentId = "";
  private lastStateRevision = 0;
  private lastGeneratedAt = 0;
  private staleRequests = 0;
  private disposed = false;

  constructor(
    readonly modelId: string,
    nativeNames: readonly string[],
    protectedNames: readonly string[],
  ) {
    this.nativeExpressions = [...new Set(nativeNames)];
    this.protectedExpressions = [...new Set(protectedNames)];
    this.resolver = new ThreeExpressionCapabilityResolver(this.nativeExpressions, this.protectedExpressions);
  }

  replace(request: ExpressionCompositionRequest, now = request.generatedAt): boolean {
    if (this.disposed || request.modelId !== this.modelId) return false;
    if (
      request.stateRevision < this.lastStateRevision
      || (request.stateRevision === this.lastStateRevision && request.generatedAt < this.lastGeneratedAt)
    ) {
      this.staleRequests++;
      return false;
    }
    this.requestCount++;
    this.lastIntentId = request.intentId;
    this.lastStateRevision = request.stateRevision;
    this.lastGeneratedAt = request.generatedAt;
    const incoming = new Set(request.contributions.map((item) => item.contributionId));
    for (const stored of this.contributions.values()) {
      if (!incoming.has(stored.request.contributionId) && stored.scalar?.releaseRequestedAt === undefined) {
        stored.scalar!.releaseRequestedAt = now;
      }
    }
    for (const item of request.contributions) {
      const resolution = this.resolver.resolve(item.semantic);
      const existing = this.contributions.get(item.contributionId);
      const scalar = scalarContribution(this.modelId, item, resolution);
      if (existing?.scalar && scalar) {
        scalar.enteredAt = existing.scalar.enteredAt;
        scalar.releaseRequestedAt = item.expiresAt;
      }
      this.contributions.set(item.contributionId, { request: { ...item }, resolution, ...(scalar ? { scalar } : {}) });
    }
    return true;
  }

  sample(now: number): ThreeExpressionFrame | undefined {
    if (this.disposed || !this.lastIntentId) return undefined;
    this.sampleCount++;
    const grouped = new Map<string, BodyScalarContribution[]>();
    for (const [id, stored] of this.contributions) {
      const scalar = stored.scalar;
      if (!scalar) continue;
      const evaluated = evaluateBodyContribution(scalar, now);
      if (!evaluated.active) {
        this.contributions.delete(id);
        continue;
      }
      const nativeName = stored.resolution.nativeName!;
      const group = grouped.get(nativeName) ?? [];
      group.push(scalar);
      grouped.set(nativeName, group);
    }
    const values = [...grouped.entries()].map(([nativeName, contributions]) => {
      const result = composeBodyScalar(0, contributions, now);
      return {
        nativeName,
        value: clampUnit(result.value),
        contributionIds: [...result.appliedContributionIds],
      };
    });
    this.lastFrame = {
      modelId: this.modelId,
      intentId: this.lastIntentId,
      stateRevision: this.lastStateRevision,
      sampledAt: now,
      values,
    };
    return this.lastFrame;
  }

  diagnostics(): ThreeExpressionDiagnostics {
    const activeContributions = [...this.contributions.values()].map((stored) => ({
      contributionId: stored.request.contributionId,
      semantic: stored.request.semantic,
      ...(stored.resolution.nativeName ? { nativeName: stored.resolution.nativeName } : {}),
      tier: stored.resolution.tier,
      releasing: stored.scalar?.releaseRequestedAt !== undefined,
    }));
    return {
      modelId: this.modelId,
      mode: "shadow",
      nativeExpressions: [...this.nativeExpressions],
      protectedExpressions: [...this.protectedExpressions],
      requestCount: this.requestCount,
      sampleCount: this.sampleCount,
      staleRequests: this.staleRequests,
      writesApplied: 0,
      activeContributions,
      unresolvedSemantics: [...new Set(activeContributions
        .filter((item) => item.tier === "safe_noop")
        .map((item) => item.semantic))],
      ...(this.lastFrame ? { lastFrame: this.lastFrame } : {}),
    };
  }

  dispose(): void {
    this.contributions.clear();
    this.lastFrame = undefined;
    this.disposed = true;
  }
}

export class ThreeExpressionDriver {
  private readonly owned = new Set<string>();
  private readonly legacyOwned: string[];
  private mode: TakeoverMode = "shadow";
  private writesApplied = 0;
  private framesApplied = 0;
  private releases = 0;
  private staleFrames = 0;
  private disposed = false;

  constructor(
    readonly modelId: string,
    private readonly port: ThreeExpressionValuePort,
    legacyOwnedNames: readonly string[],
  ) {
    this.legacyOwned = [...new Set(legacyOwnedNames.filter((name) => port.has(name)))];
  }

  setMode(mode: TakeoverMode): boolean {
    if (this.disposed) return false;
    if (mode !== "active") this.release();
    if (mode === "active" && this.legacyOwned.length === 0) {
      this.mode = "legacy";
      return false;
    }
    if (mode === "active" && this.mode !== "active") {
      for (const nativeName of this.legacyOwned) this.write(nativeName, 0);
    }
    this.mode = mode;
    return true;
  }

  apply(frame: ThreeExpressionFrame | undefined): boolean {
    if (this.disposed || this.mode !== "active" || !frame) return false;
    if (frame.modelId !== this.modelId) {
      this.staleFrames++;
      return false;
    }
    const next = new Set(frame.values.map((value) => value.nativeName).filter((name) => this.port.has(name)));
    for (const nativeName of this.owned) {
      if (!next.has(nativeName)) this.write(nativeName, 0);
    }
    this.owned.clear();
    for (const value of frame.values) {
      if (!next.has(value.nativeName)) continue;
      this.write(value.nativeName, clampUnit(value.value));
      this.owned.add(value.nativeName);
    }
    this.framesApplied++;
    return true;
  }

  release(): void {
    if (!this.owned.size) return;
    for (const nativeName of this.owned) this.write(nativeName, 0);
    this.owned.clear();
    this.releases++;
  }

  diagnostics(): ThreeExpressionDriverDiagnostics {
    return {
      modelId: this.modelId,
      mode: this.mode,
      ownedExpressions: [...this.owned],
      writesApplied: this.writesApplied,
      framesApplied: this.framesApplied,
      releases: this.releases,
      staleFrames: this.staleFrames,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.release();
    this.disposed = true;
  }

  private write(nativeName: string, value: number): void {
    this.port.set(nativeName, value);
    this.writesApplied++;
  }
}
