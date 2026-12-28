import { actionRegistrationKey, type ActionProvenance, type ActionRegistration } from "./ActionRegistration";
import { IDLE_CLASSES, type IdleClass } from "../../../../shared/behavior/IdleBehavior";
import type { SemanticAction } from "../../../../shared/behavior/SemanticAction";

const PROVENANCE_PRIORITY: Readonly<Record<ActionProvenance, number>> = Object.freeze({
  user_mapped: 4,
  builtin: 3,
  ai_classified: 2,
  procedural: 1,
});

function normalizeRegistration(registration: ActionRegistration): ActionRegistration {
  const idleClass = (IDLE_CLASSES as readonly string[]).includes(registration.idleClass ?? "")
    ? registration.idleClass as IdleClass
    : undefined;
  return {
    ...registration,
    confidence: Math.max(0, Math.min(1, Number.isFinite(registration.confidence) ? registration.confidence : 0)),
    implementation: {
      ...registration.implementation,
      ...(registration.implementation.resource?.trim()
        ? { resource: registration.implementation.resource.trim() }
        : { resource: undefined }),
    },
    ...(idleClass ? { idleClass } : { idleClass: undefined }),
    ...(registration.claims ? { claims: { ...registration.claims } } : {}),
    ...(registration.performance ? {
      performance: {
        ...registration.performance,
        ...(registration.performance.releasePolicy ? { releasePolicy: { ...registration.performance.releasePolicy } } : {}),
        ...(registration.performance.fingerCoverage ? {
          fingerCoverage: {
            ...registration.performance.fingerCoverage,
            left: { ...registration.performance.fingerCoverage.left },
            right: { ...registration.performance.fingerCoverage.right },
          },
        } : {}),
      },
    } : {}),
  };
}

function compareRegistrations(a: ActionRegistration, b: ActionRegistration): number {
  return PROVENANCE_PRIORITY[b.provenance] - PROVENANCE_PRIORITY[a.provenance]
    || b.confidence - a.confidence
    || a.implementation.kind.localeCompare(b.implementation.kind)
    || (a.implementation.resource ?? "").localeCompare(b.implementation.resource ?? "");
}

export class ActionRegistry {
  private readonly registrations = new Map<string, Map<string, ActionRegistration>>();

  register(registration: ActionRegistration): ActionRegistration {
    const normalized = normalizeRegistration(registration);
    const avatar = this.registrations.get(normalized.avatarId) ?? new Map<string, ActionRegistration>();
    avatar.set(actionRegistrationKey(normalized), normalized);
    this.registrations.set(normalized.avatarId, avatar);
    return normalized;
  }

  registerMany(registrations: readonly ActionRegistration[]): void {
    for (const registration of registrations) this.register(registration);
  }

  list(avatarId: string): ActionRegistration[] {
    return [...(this.registrations.get(avatarId)?.values() ?? [])].sort((a, b) =>
      a.semantic.localeCompare(b.semantic) || compareRegistrations(a, b));
  }

  resolveCandidates(avatarId: string, semantic: SemanticAction): ActionRegistration[] {
    const candidates = this.list(avatarId)
      .filter((registration) => registration.semantic === semantic)
      .sort(compareRegistrations);
    if (semantic !== "idle") return candidates;
    return candidates.filter((registration) => (
      registration.idleClass === undefined
      || registration.idleClass === "gesture"
    ));
  }

  clearAvatar(avatarId: string): boolean {
    return this.registrations.delete(avatarId);
  }

  clear(): void {
    this.registrations.clear();
  }
}
