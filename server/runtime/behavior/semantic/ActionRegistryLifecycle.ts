import { createHash } from "node:crypto";
import type { SemanticAction } from "../../../../shared/behavior/SemanticAction";
import type { AuthoredPerformanceRequest, ResolvedPerformance } from "../../../../shared/embodiment/AuthoredPerformance";
import type { RuntimeAvatarBodyKind } from "../../../../shared/protocol";
import { resolveAction, type ActionFallbacks, type ActionResolution, type ResolveActionOptions } from "../resolver/ActionResolver";
import { resolveAuthoredPerformance } from "../resolver/AuthoredPerformanceResolver";
import { ActionRegistry } from "./ActionRegistry";
import type { ActionRegistration } from "./ActionRegistration";

export interface ActionRegistryLifecycleSnapshot {
  avatarId: string;
  revision: string;
  generation: number;
  registrationCount: number;
  synchronizedAt: number;
  sessionIds: string[];
}

function registrationFingerprint(registration: ActionRegistration): string {
  const claims = registration.claims
    ? Object.entries(registration.claims).sort(([left], [right]) => left.localeCompare(right))
    : [];
  return JSON.stringify([
    registration.avatarId,
    registration.avatarKind,
    registration.semantic,
    registration.implementation.kind,
    registration.implementation.resource ?? "",
    registration.loop,
    registration.idleClass ?? "",
    registration.fallback ?? "",
    registration.confidence,
    registration.provenance,
    claims,
  ]);
}

export function actionRegistrationRevision(registrations: readonly ActionRegistration[]): string {
  return createHash("sha256")
    .update(registrations.map(registrationFingerprint).sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
}

export class ActionRegistryLifecycle {
  private readonly registry = new ActionRegistry();
  private readonly snapshots = new Map<string, Omit<ActionRegistryLifecycleSnapshot, "sessionIds">>();
  private readonly generations = new Map<string, number>();
  private readonly sessionsByAvatar = new Map<string, Set<string>>();
  private readonly avatarBySession = new Map<string, string>();

  synchronizeAvatar(
    avatarId: string,
    registrations: readonly ActionRegistration[],
    options: { revision?: string; synchronizedAt?: number } = {},
  ): ActionRegistryLifecycleSnapshot {
    const scopedRegistrations = registrations.filter((registration) => registration.avatarId === avatarId);
    const revision = options.revision ?? actionRegistrationRevision(scopedRegistrations);
    const current = this.snapshots.get(avatarId);
    if (!current || current.revision !== revision) {
      this.registry.clearAvatar(avatarId);
      this.registry.registerMany(scopedRegistrations);
      const generation = (this.generations.get(avatarId) ?? 0) + 1;
      this.generations.set(avatarId, generation);
      this.snapshots.set(avatarId, {
        avatarId,
        revision,
        generation,
        registrationCount: this.registry.list(avatarId).length,
        synchronizedAt: options.synchronizedAt ?? Date.now(),
      });
    }
    return this.snapshot(avatarId)!;
  }

  resolve(
    avatarId: string,
    requested: SemanticAction,
    fallbacks?: Readonly<ActionFallbacks>,
    options?: ResolveActionOptions,
  ): ActionResolution {
    return resolveAction(this.registry, avatarId, requested, fallbacks, options);
  }

  resolvePerformance(
    avatarId: string,
    bodyKind: RuntimeAvatarBodyKind,
    request: AuthoredPerformanceRequest,
  ): ResolvedPerformance {
    return resolveAuthoredPerformance(this.registry, avatarId, bodyKind, request);
  }

  registration(avatarId: string, resourceName: string): ActionRegistration | undefined {
    return this.registry.list(avatarId).find((item) => item.implementation.resource === resourceName);
  }

  attachSession(sessionId: string, avatarId: string): void {
    const previousAvatarId = this.avatarBySession.get(sessionId);
    if (previousAvatarId === avatarId) return;
    if (previousAvatarId) this.detachFromAvatar(sessionId, previousAvatarId, true);
    this.avatarBySession.set(sessionId, avatarId);
    const sessions = this.sessionsByAvatar.get(avatarId) ?? new Set<string>();
    sessions.add(sessionId);
    this.sessionsByAvatar.set(avatarId, sessions);
  }

  detachSession(sessionId: string): boolean {
    const avatarId = this.avatarBySession.get(sessionId);
    if (!avatarId) return false;
    this.detachFromAvatar(sessionId, avatarId, true);
    return true;
  }

  invalidateAvatar(avatarId: string): boolean {
    const hadSnapshot = this.snapshots.delete(avatarId);
    const hadRegistrations = this.registry.clearAvatar(avatarId);
    return hadSnapshot || hadRegistrations;
  }

  removeAvatar(avatarId: string): boolean {
    const sessions = this.sessionsByAvatar.get(avatarId);
    if (sessions) {
      for (const sessionId of sessions) this.avatarBySession.delete(sessionId);
      this.sessionsByAvatar.delete(avatarId);
    }
    const removed = this.invalidateAvatar(avatarId) || Boolean(sessions?.size);
    this.generations.delete(avatarId);
    return removed;
  }

  snapshot(avatarId: string): ActionRegistryLifecycleSnapshot | undefined {
    const current = this.snapshots.get(avatarId);
    if (!current) return undefined;
    return {
      ...current,
      sessionIds: [...(this.sessionsByAvatar.get(avatarId) ?? [])].sort(),
    };
  }

  listSnapshots(): ActionRegistryLifecycleSnapshot[] {
    return [...this.snapshots.keys()]
      .sort()
      .map((avatarId) => this.snapshot(avatarId)!)
      .filter(Boolean);
  }

  clear(): void {
    this.registry.clear();
    this.snapshots.clear();
    this.generations.clear();
    this.sessionsByAvatar.clear();
    this.avatarBySession.clear();
  }

  private detachFromAvatar(sessionId: string, avatarId: string, pruneUnused: boolean): void {
    this.avatarBySession.delete(sessionId);
    const sessions = this.sessionsByAvatar.get(avatarId);
    sessions?.delete(sessionId);
    if (sessions?.size) return;
    this.sessionsByAvatar.delete(avatarId);
    if (pruneUnused) this.invalidateAvatar(avatarId);
  }
}
