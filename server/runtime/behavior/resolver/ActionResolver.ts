import type { SemanticAction } from "../../../../shared/behavior/SemanticAction";
import type { ActionRegistry } from "../semantic/ActionRegistry";
import type { ActionRegistration } from "../semantic/ActionRegistration";

export type ActionFallbacks = Partial<Record<SemanticAction, SemanticAction>>;

export const DEFAULT_ACTION_FALLBACKS: Readonly<ActionFallbacks> = Object.freeze({
  small_wave: "greet",
  greet: "happy",
  agree: "nod",
  disagree: "shake_head",
  look_at_user: "listen",
  speak: "listen",
  surprised: "happy",
  sad: "idle",
  happy: "idle",
  nod: "idle",
  shake_head: "idle",
  think: "idle",
  listen: "idle",
});

export interface ActionResolution {
  status: "resolved" | "noop";
  requested: SemanticAction;
  resolvedSemantic?: SemanticAction;
  registration?: ActionRegistration;
  path: SemanticAction[];
  reason: "direct" | "fallback" | "missing" | "cycle";
}

export function stableHash(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export interface ResolveActionOptions {
  variationKey?: string;
}

export function resolveAction(
  registry: ActionRegistry,
  avatarId: string,
  requested: SemanticAction,
  fallbacks: Readonly<ActionFallbacks> = DEFAULT_ACTION_FALLBACKS,
  options: ResolveActionOptions = {},
): ActionResolution {
  const path: SemanticAction[] = [];
  const visited = new Set<SemanticAction>();
  let current: SemanticAction | undefined = requested;

  while (current) {
    if (visited.has(current)) return { status: "noop", requested, path: [...path, current], reason: "cycle" };
    visited.add(current);
    path.push(current);
    const candidates = registry.resolveCandidates(avatarId, current);
    let registration = candidates[0];
    if (registration && options.variationKey && candidates.length > 1) {
      const sameRank = candidates.filter((item) =>
        item.provenance === registration!.provenance
        && Math.abs(item.confidence - registration!.confidence) < 0.001);
      if (sameRank.length > 1) registration = sameRank[stableHash(options.variationKey) % sameRank.length];
    }
    if (registration) {
      return {
        status: "resolved",
        requested,
        resolvedSemantic: current,
        registration,
        path,
        reason: current === requested ? "direct" : "fallback",
      };
    }
    current = fallbacks[current];
  }

  return { status: "noop", requested, path, reason: "missing" };
}
