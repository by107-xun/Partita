import type { EdgeRole, OnlineEdgePeer } from "../../shared/cloudProtocol";

const PC_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;
export const DEFAULT_LEGACY_PC_ID = "pc-default";

export function normalizePcId(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  return PC_ID_RE.test(s) ? s : DEFAULT_LEGACY_PC_ID;
}

export function normalizePriority(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(1, Math.min(1000, Math.round(n))) : 100;
}

export interface EdgePeerEntry<TSocket> {
  pcId: string;
  pcName: string;
  priority: number;
  capabilities: string[];
  connectedAt: number;
  lastSeenAt: number;
  socket: TSocket;
}

export function electPrimaryEdge<TSocket>(
  peers: readonly EdgePeerEntry<TSocket>[],
  currentPrimaryId: string | null,
): string | null {
  if (!peers.length) return null;
  const sorted = [...peers].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const aCur = a.pcId === currentPrimaryId ? 1 : 0;
    const bCur = b.pcId === currentPrimaryId ? 1 : 0;
    if (bCur !== aCur) return bCur - aCur;
    if (a.connectedAt !== b.connectedAt) return a.connectedAt - b.connectedAt;
    return a.pcId.localeCompare(b.pcId);
  });
  return sorted[0].pcId;
}

export class EdgeCluster<TSocket> {
  private readonly peers = new Map<string, EdgePeerEntry<TSocket>>();
  private primaryId: string | null = null;

  get size(): number { return this.peers.size; }
  get primaryPcId(): string | null { return this.primaryId; }

  primary(): EdgePeerEntry<TSocket> | null {
    return this.primaryId ? (this.peers.get(this.primaryId) ?? null) : null;
  }

  get(pcId: string): EdgePeerEntry<TSocket> | undefined {
    return this.peers.get(pcId);
  }

  all(): EdgePeerEntry<TSocket>[] {
    return [...this.peers.values()];
  }

  roleOf(pcId: string): EdgeRole {
    return this.primaryId === pcId ? "primary" : "standby";
  }

  peersView(): OnlineEdgePeer[] {
    return this.all()
      .map((p) => ({
        pcId: p.pcId,
        pcName: p.pcName,
        role: this.roleOf(p.pcId),
        capabilities: [...p.capabilities],
        priority: p.priority,
        connectedAt: p.connectedAt,
        lastSeenAt: p.lastSeenAt,
      }))
      .sort((a, b) => (a.role === "primary" ? -1 : b.role === "primary" ? 1 : b.priority - a.priority));
  }

  attach(
    entry: Omit<EdgePeerEntry<TSocket>, "connectedAt" | "lastSeenAt">,
    now = Date.now(),
  ): { replaced: TSocket | null; prevPrimaryId: string | null; primaryId: string | null; primaryChanged: boolean } {
    const existing = this.peers.get(entry.pcId);
    const replaced = existing && existing.socket !== entry.socket ? existing.socket : null;
    this.peers.set(entry.pcId, {
      ...entry,
      connectedAt: existing?.connectedAt ?? now,
      lastSeenAt: now,
    });
    const prevPrimaryId = this.primaryId;
    this.primaryId = electPrimaryEdge(this.all(), this.primaryId);
    return {
      replaced,
      prevPrimaryId,
      primaryId: this.primaryId,
      primaryChanged: prevPrimaryId !== this.primaryId,
    };
  }

  updateMeta(
    pcId: string,
    patch: { pcName?: string; priority?: number; capabilities?: string[] },
    now = Date.now(),
  ): { primaryChanged: boolean; primaryId: string | null } {
    const cur = this.peers.get(pcId);
    if (!cur) return { primaryChanged: false, primaryId: this.primaryId };
    if (patch.pcName?.trim()) cur.pcName = patch.pcName.trim().slice(0, 48);
    if (patch.priority !== undefined) cur.priority = normalizePriority(patch.priority);
    if (Array.isArray(patch.capabilities)) cur.capabilities = [...patch.capabilities];
    cur.lastSeenAt = now;
    const prevPrimaryId = this.primaryId;
    this.primaryId = electPrimaryEdge(this.all(), this.primaryId);
    return { primaryChanged: prevPrimaryId !== this.primaryId, primaryId: this.primaryId };
  }

  detach(pcId: string, socket: TSocket): {
    removed: boolean;
    prevPrimaryId: string | null;
    primaryId: string | null;
    primaryChanged: boolean;
  } {
    const cur = this.peers.get(pcId);
    if (!cur || cur.socket !== socket) {
      return { removed: false, prevPrimaryId: this.primaryId, primaryId: this.primaryId, primaryChanged: false };
    }
    this.peers.delete(pcId);
    const prevPrimaryId = this.primaryId;
    this.primaryId = electPrimaryEdge(this.all(), this.primaryId === pcId ? null : this.primaryId);
    return {
      removed: true,
      prevPrimaryId,
      primaryId: this.primaryId,
      primaryChanged: prevPrimaryId !== this.primaryId,
    };
  }

  clear(): TSocket[] {
    const sockets = this.all().map((p) => p.socket);
    this.peers.clear();
    this.primaryId = null;
    return sockets;
  }
}
