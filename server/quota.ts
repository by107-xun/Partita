import { countRunsSince } from "./worklog";
import { appStartOfDay } from "./timezone";

export const DAY_ACT_CAP = (() => {
  const raw = Number(process.env.PARTITA_DAY_ACT_CAP);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 40;
})();

export function dayStart(now: number): number {
  return appStartOfDay(now);
}

export interface QuotaView {
  used: number;
  cap: number;
  left: number;
  over: boolean;
}

export function quotaView(used: number, cap = DAY_ACT_CAP): QuotaView {
  const u = Math.max(0, Math.round(used));
  const c = Math.max(1, Math.round(cap));
  return { used: u, cap: c, left: Math.max(0, c - u), over: u >= c };
}

export function actRunsToday(actTools: readonly string[], now = Date.now()): number {
  return countRunsSince(dayStart(now), actTools);
}

export function quotaWhy(q: QuotaView): string {
  return `今天已经替你动手 ${q.used} 回（上限 ${q.cap}），超了就一律先问一句`;
}
