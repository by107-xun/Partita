import type { AutonomyView } from "../shared/protocol";

type _VerdictsMatch = AutonomyVerdict["do"] extends AutonomyView["verdict"] ? true : never;
const _verdictsMatch: _VerdictsMatch = true;
void _verdictsMatch;

export interface AutonomyInput {
  capId: string;
  risk: "read" | "act";
  destructive: boolean;
  trusted: boolean;
  stats: { ok: number; fail: number; bad: number };
  privacyBlocked?: boolean;
  readbackBlocked?: string;
  quotaOver?: boolean;
  now: number;
}

export type AutonomyVerdict =
  | { do: "run"; why: string }
  | { do: "ask"; why: string }
  | { do: "offer"; why: string };

export const GRANT_MS = 10 * 60_000;
export const GRANT_MAX_USES = 5;
export const STREAK_FOR_OFFER = 5;

interface Grant { at: number; used: number }

export class SessionGrants {
  private grants = new Map<string, Grant>();

  grant(capId: string, now: number): void {
    if (capId) this.grants.set(capId, { at: now, used: 0 });
  }

  has(capId: string, now: number): boolean {
    const g = this.grants.get(capId);
    if (!g) return false;
    if (now - g.at >= GRANT_MS || g.used >= GRANT_MAX_USES) { this.grants.delete(capId); return false; }
    return true;
  }

  use(capId: string, now: number): void {
    const g = this.grants.get(capId);
    if (!g) return;
    g.used++;
    if (g.used >= GRANT_MAX_USES || now - g.at >= GRANT_MS) this.grants.delete(capId);
  }

  left(capId: string, now: number): number {
    return this.has(capId, now) ? GRANT_MAX_USES - (this.grants.get(capId)?.used ?? 0) : 0;
  }

  revoke(capId: string): void { this.grants.delete(capId); }

  clear(): void { this.grants.clear(); }
}

export function decideAutonomy(input: AutonomyInput, grants: SessionGrants): AutonomyVerdict {
  if (input.risk === "read") return { do: "run", why: "只是查看" };

  if (input.destructive) return { do: "ask", why: "这会毁东西，多问一句" };
  if (input.privacyBlocked) return { do: "ask", why: "隐私模式已开启，涉及外发的操作必须先问一句" };
  if (input.readbackBlocked) return { do: "ask", why: input.readbackBlocked };

  if (input.quotaOver) return { do: "ask", why: "今天动手的次数到上限了，先问一句" };

  if (input.trusted) return { do: "run", why: "主人勾过别再问" };

  if (grants.has(input.capId, input.now)) return { do: "run", why: "主人刚答应过" };

  if (input.stats.bad > 0) return { do: "ask", why: "主人说过这个办得不对" };
  if (input.stats.fail > 0) return { do: "ask", why: "以前砸过" };

  if (input.stats.ok >= STREAK_FOR_OFFER) {
    return { do: "offer", why: `连着办成 ${input.stats.ok} 回了，可以问问以后还用不用问` };
  }
  return { do: "ask", why: "还没攒够，先问一句" };
}

export function wantsNoMoreAsking(text: string): boolean {
  const t = (text || "").replace(/\s/g, "");
  if (!t) return false;
  return /(不用|不必|别|不要|无需|甭)(再|每次|次次|回回|老|总|都)*(问|确认)/.test(t);
}
