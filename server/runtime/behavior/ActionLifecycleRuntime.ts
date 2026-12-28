import { isActionExecutionTerminalEventType } from "../../../shared/behavior/ActionLifecycle";
import type { ActionLifecycleRuntimeEvent } from "../events/ActionLifecycleEvent";
import {
  ActionClaimLeaseTracker,
  type ActionClaimReleaseResult,
  type ChannelOwnershipPlan,
} from "./ownership/ChannelOwnershipPolicy";

export interface ActionLifecycleScope {
  modelId: string;
  sessionId: string;
}
export interface ObservedActionLease extends ActionLifecycleScope {
  actionToken: string;
  intentId: string;
  observedAt: number;
  expiresAt?: number;
  executionId?: string;
}

export interface ActionLifecycleTerminalRecord {
  eventId: string;
  eventType: ActionLifecycleRuntimeEvent["type"];
  actionId: string;
  executionId: string;
  actionToken: string;
  modelId: string;
  sessionId: string;
  occurredAt: number;
  releaseStatus: ActionClaimReleaseResult["status"] | "stale_scope" | "stale_execution";
  reason: string;
}

export interface ActionLifecycleRuntimeSnapshot {
  mode: "dark";
  activeScope?: ActionLifecycleScope;
  active: ObservedActionLease[];
  suppressedGestureTokens: string[];
  recentTerminal: ActionLifecycleTerminalRecord[];
  nextExpiryAt?: number;
}

export interface ActionLifecycleReduction {
  accepted: boolean;
  terminal: boolean;
  changed: boolean;
  duplicate: boolean;
  stale: boolean;
  release?: ActionClaimReleaseResult;
  reason: string;
}

interface ScopeState extends ActionLifecycleScope {
  claims: ActionClaimLeaseTracker;
  leases: Map<string, ObservedActionLease>;
  suppressed: Set<string>;
  suppressedOrder: string[];
}

function scopeKey(scope: ActionLifecycleScope): string {
  return `${scope.sessionId}\u0000${scope.modelId}`;
}

function eventScope(event: ActionLifecycleRuntimeEvent): ActionLifecycleScope {
  return { modelId: event.payload.modelId, sessionId: event.payload.sessionId };
}

export class ActionLifecycleRuntime {
  private readonly scopes = new Map<string, ScopeState>();
  private activeScopeKey?: string;
  private readonly terminalRecords: ActionLifecycleTerminalRecord[] = [];

  activateScope(scope: ActionLifecycleScope, now = Date.now()): ActionClaimReleaseResult[] {
    const key = scopeKey(scope);
    if (this.activeScopeKey === key) return [];
    const released = this.releaseActiveScope("action_scope_changed", now);
    this.activeScopeKey = key;
    if (!this.scopes.has(key)) {
      this.scopes.set(key, {
        ...scope,
        claims: new ActionClaimLeaseTracker(),
        leases: new Map(),
        suppressed: new Set(),
        suppressedOrder: [],
      });
    }
    return released;
  }

  deactivateSession(sessionId: string, now = Date.now()): ActionClaimReleaseResult[] {
    const active = this.activeScope();
    if (!active || active.sessionId !== sessionId) return [];
    const released = this.releaseActiveScope("renderer_session_disconnected", now);
    this.activeScopeKey = undefined;
    return released;
  }

  observePlan(
    plan: ChannelOwnershipPlan,
    options: ActionLifecycleScope & { observedAt?: number; expiresAt?: number },
  ): boolean {
    this.activateScope(options, options.observedAt ?? plan.generatedAt);
    const scope = this.activeScope();
    const actionToken = plan.action?.token;
    if (!scope || !actionToken || scope.suppressed.has(actionToken)) return false;
    const observedAt = options.observedAt ?? plan.generatedAt;
    const current = scope.leases.get(actionToken);
    if (current) {
      if (options.expiresAt !== undefined) current.expiresAt = options.expiresAt;
      return false;
    }
    if (!scope.claims.acquire(plan)) return false;
    scope.leases.set(actionToken, {
      modelId: scope.modelId,
      sessionId: scope.sessionId,
      actionToken,
      intentId: plan.intentId,
      observedAt,
      ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
    });
    return true;
  }

  reduce(event: ActionLifecycleRuntimeEvent): ActionLifecycleReduction {
    const terminal = isActionExecutionTerminalEventType(event.type);
    const incomingScopeKey = scopeKey(eventScope(event));
    const scope = this.scopes.get(incomingScopeKey);
    if (!scope || this.activeScopeKey !== incomingScopeKey) {
      if (terminal) this.recordTerminal(event, "stale_scope");
      return {
        accepted: false,
        terminal,
        changed: false,
        duplicate: false,
        stale: true,
        reason: "stale_action_scope",
      };
    }

    const lease = scope.leases.get(event.payload.actionToken);
    if (lease?.executionId && lease.executionId !== event.payload.executionId) {
      if (terminal) this.recordTerminal(event, "stale_execution");
      return {
        accepted: false,
        terminal,
        changed: false,
        duplicate: false,
        stale: true,
        reason: "stale_action_execution",
      };
    }

    if (!terminal) {
      if (!lease) {
        return {
          accepted: false,
          terminal: false,
          changed: false,
          duplicate: false,
          stale: false,
          reason: "unknown_action_token",
        };
      }
      lease.executionId = event.payload.executionId;
      return {
        accepted: true,
        terminal: false,
        changed: false,
        duplicate: false,
        stale: false,
        reason: "active_action_started",
      };
    }

    const release = scope.claims.release(event.payload.actionToken, event.payload.reason, event.receivedAt);
    const alreadySuppressed = scope.suppressed.has(event.payload.actionToken);
    const changed = release.released || !alreadySuppressed;
    if (release.released) scope.leases.delete(event.payload.actionToken);
    this.suppress(scope, event.payload.actionToken);
    this.recordTerminal(event, release.status);
    return {
      accepted: true,
      terminal: true,
      changed,
      duplicate: alreadySuppressed || release.status === "already_released",
      stale: false,
      release,
      reason: release.status,
    };
  }

  pruneExpired(now: number): ActionClaimReleaseResult[] {
    const scope = this.activeScope();
    if (!scope) return [];
    const released: ActionClaimReleaseResult[] = [];
    for (const lease of [...scope.leases.values()]) {
      if (lease.expiresAt === undefined || lease.expiresAt > now) continue;
      const release = scope.claims.release(lease.actionToken, "intent_expired_dark_run", now);
      if (release.released) {
        scope.leases.delete(lease.actionToken);
        this.suppress(scope, lease.actionToken);
        released.push(release);
      }
    }
    return released;
  }

  suppressedGestureTokens(): ReadonlySet<string> {
    return this.activeScope()?.suppressed ?? new Set<string>();
  }

  snapshot(): ActionLifecycleRuntimeSnapshot {
    const scope = this.activeScope();
    const active = scope
      ? [...scope.leases.values()].map((lease) => ({ ...lease }))
        .sort((left, right) => left.observedAt - right.observedAt || left.actionToken.localeCompare(right.actionToken))
      : [];
    const expiries = active.flatMap((lease) => lease.expiresAt === undefined ? [] : [lease.expiresAt]);
    return {
      mode: "dark",
      ...(scope ? { activeScope: { modelId: scope.modelId, sessionId: scope.sessionId } } : {}),
      active,
      suppressedGestureTokens: scope ? [...scope.suppressedOrder] : [],
      recentTerminal: this.terminalRecords.map((record) => ({ ...record })),
      ...(expiries.length ? { nextExpiryAt: Math.min(...expiries) } : {}),
    };
  }

  private activeScope(): ScopeState | undefined {
    return this.activeScopeKey ? this.scopes.get(this.activeScopeKey) : undefined;
  }

  private releaseActiveScope(reason: string, now: number): ActionClaimReleaseResult[] {
    const scope = this.activeScope();
    if (!scope) return [];
    const released: ActionClaimReleaseResult[] = [];
    for (const lease of scope.leases.values()) {
      const release = scope.claims.release(lease.actionToken, reason, now);
      if (release.released) released.push(release);
    }
    scope.leases.clear();
    return released;
  }

  private suppress(scope: ScopeState, actionToken: string): void {
    if (scope.suppressed.has(actionToken)) return;
    scope.suppressed.add(actionToken);
    scope.suppressedOrder.push(actionToken);
    if (scope.suppressedOrder.length <= 512) return;
    const expired = scope.suppressedOrder.shift();
    if (expired) scope.suppressed.delete(expired);
  }

  private recordTerminal(
    event: ActionLifecycleRuntimeEvent,
    releaseStatus: ActionLifecycleTerminalRecord["releaseStatus"],
  ): void {
    this.terminalRecords.push({
      eventId: event.id,
      eventType: event.type,
      actionId: event.payload.actionId,
      executionId: event.payload.executionId,
      actionToken: event.payload.actionToken,
      modelId: event.payload.modelId,
      sessionId: event.payload.sessionId,
      occurredAt: event.capturedAt,
      releaseStatus,
      reason: event.payload.reason,
    });
    if (this.terminalRecords.length > 32) this.terminalRecords.splice(0, this.terminalRecords.length - 32);
  }
}
