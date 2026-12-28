import { WX_TYPE, type WxMessage } from "./pullClient";

export const REPLY_SETTLE_MS = (() => {
  const v = Number(process.env.PARTITA_REPLY_SETTLE_SEC);
  return Number.isFinite(v) && v >= 0 ? v * 1000 : 30_000;
})();
export const REPLY_SETTLE_MAX_MS = 3 * 60_000;

export interface ReplySettleDeps {
  morePending: () => boolean;
  run: (wxid: string, msgs: WxMessage[], current: () => boolean) => void;
  onAdvance?: (wxid: string, msgs: WxMessage[]) => void;
  settleMs?: number;
  maxMs?: number;
}

interface Held { msgs: WxMessage[]; firstAt: number; lastAt: number }

export class ReplySettle {
  private held = new Map<string, Held>();
  private recent = new Map<string, Held>();
  constructor(private deps: ReplySettleDeps) {}

  add(wxid: string, msgs: readonly WxMessage[], now: number): void {
    const prev = this.recent.get(wxid);
    const prior = prev && now - prev.lastAt <= 30 * 60_000 ? prev.msgs : [];
    const seen = new Set(prior.map(keyOf));
    const fresh = msgs.filter(m => {
      if (m.type === WX_TYPE.SYSTEM || m.type === WX_TYPE.RECALL || seen.has(keyOf(m))) return false;
      seen.add(keyOf(m));
      return m.ts >= (prior.at(-1)?.ts ?? 0);
    });
    if (!fresh.length) return;
    const ordered = [...prior, ...fresh].sort((a, b) => a.ts - b.ts);
    const owner = ordered.map(m => m.self).lastIndexOf(true);
    const turn = ordered.slice(Math.max(0, owner)).slice(-32);
    const h = { msgs: turn, firstAt: this.held.get(wxid)?.firstAt ?? now, lastAt: now };
    this.recent.set(wxid, h);
    this.deps.onAdvance?.(wxid, fresh);
    this.held.delete(wxid);
    if (turn.at(-1)?.self) return;
    if ((this.deps.settleMs ?? REPLY_SETTLE_MS) <= 0) {
      this.deps.run(wxid, turn, () => this.recent.get(wxid) === h);
    } else this.held.set(wxid, h);
  }

  tick(now: number): void {
    for (const [wxid, h] of this.recent) if (now - h.lastAt > 30 * 60_000) this.recent.delete(wxid);
    const settle = this.deps.settleMs ?? REPLY_SETTLE_MS, max = this.deps.maxMs ?? REPLY_SETTLE_MAX_MS;
    for (const [wxid, h] of [...this.held]) {
      const quiet = now - h.lastAt >= settle && !this.deps.morePending();
      if (!quiet && now - h.firstAt < max) continue;
      this.held.delete(wxid);
      this.deps.run(wxid, h.msgs, () => this.recent.get(wxid) === h);
    }
  }

  get size(): number { return this.held.size; }
}

const keyOf = (m: WxMessage) => (m.id ? `id:${m.id}` : `ts:${m.ts}:${m.self ? 1 : 0}:${(m.content || "").slice(0, 32)}`);
