import fs from "node:fs";
import path from "node:path";
import { privacyOn } from "../privacy";
import { decryptsLastHour, detectBackupDbDirsFromConfig, extractAndPoll, wechatConfig, wechatOn, wechatReading } from "./source";

export interface WatchTimings {
  dingQuietSec: number;
  dingMaxSec: number;
  walMinMin: number;
  walMaxMin: number;
  hourlyMax: number;
}
export interface WatchDeps {
  timings(): WatchTimings;
  enabled(): boolean;
  read(reason: string): Promise<number>;
  busy(): boolean;
  decryptsLastHour(now: number): number;
  walMtime(): number | null;
  log(line: string): void;
  now?: () => number;
}

export const CALL_MIN_MS = 3000;

export class WechatWatch {
  roundFirst: number | null = null;
  roundLast: number | null = null;
  lastWalMtime: number | null = null;
  walBackoffMin: number;
  walNextAt = 0;
  lastReadAt = 0;
  lastReason = "";
  dingsToday = 0;
  private dayKey = "";
  private capLoggedAt = 0;
  constructor(private deps: WatchDeps) { this.walBackoffMin = deps.timings().walMinMin; }

  onSound(durMs: number, now: number): void {
    if (!this.deps.enabled()) return;
    if (durMs > CALL_MIN_MS) { this.deps.log(`[微信·察觉] 响了 ${(durMs / 1000).toFixed(1)} 秒，多半是来电（不读消息）`); return; }
    const day = new Date(now).toDateString();
    if (day !== this.dayKey) { this.dayKey = day; this.dingsToday = 0; }
    this.dingsToday++;
    if (this.roundFirst === null) this.roundFirst = now;
    this.roundLast = now;
  }

  tick(now: number, awaitingReply = false): void {
    if (!this.deps.enabled() || this.deps.busy()) return;
    const t = this.deps.timings();
    if (this.roundFirst !== null && this.roundLast !== null) {
      const quiet = now - this.roundLast >= t.dingQuietSec * 1000;
      const max = now - this.roundFirst >= t.dingMaxSec * 1000;
      if ((quiet || max) && this.underCap(now, t)) {
        const why = quiet ? `叮后静了 ${t.dingQuietSec} 秒` : `第一声叮后满 ${t.dingMaxSec} 秒`;
        this.roundFirst = null; this.roundLast = null;
        this.walNextAt = now + t.walMinMin * 60_000;
        void this.run(`🔔 ${why}`, now, false);
      }
      return;
    }
    const m = this.deps.walMtime();
    if (m === null) return;
    if (this.lastWalMtime === null) { this.lastWalMtime = m; return; }
    const replyDue = awaitingReply && now - this.lastReadAt >= Math.max(10, t.dingQuietSec) * 1000;
    if (m > this.lastWalMtime && (replyDue || now >= this.walNextAt) && this.underCap(now, t)) {
      this.lastWalMtime = m;
      void this.run(`🗂 没听到叮、消息库在变（兜底，间隔 ${this.walBackoffMin} 分钟）`, now, true);
    }
  }

  private underCap(now: number, t: WatchTimings): boolean {
    if (this.deps.decryptsLastHour(now) < t.hourlyMax) return true;
    if (now - this.capLoggedAt > 10 * 60_000) { this.capLoggedAt = now; this.deps.log(`[微信·察觉] 这一小时已经解了 ${t.hourlyMax} 次，到上限了，先等等`); }
    return false;
  }

  morePending(): boolean { return this.roundFirst !== null || this.reading; }
  private reading = false;

  private async run(reason: string, now: number, viaWal: boolean): Promise<void> {
    this.lastReadAt = now;
    this.lastReason = reason;
    let relevant = 0;
    this.reading = true;
    try { relevant = await this.deps.read(reason); } catch (e) { this.deps.log(`[微信·察觉] 读的时候出错：${e instanceof Error ? e.message : e}`); }
    finally { this.reading = false; }
    const t = this.deps.timings();
    if (viaWal) {
      this.walBackoffMin = relevant > 0 ? t.walMinMin : Math.min(t.walMaxMin, Math.max(t.walMinMin, this.walBackoffMin * 2));
      this.walNextAt = (this.deps.now ?? Date.now)() + this.walBackoffMin * 60_000;
    }
    this.deps.log(`[微信·察觉] ${reason} → 读完，进了 ${relevant} 条${viaWal ? `；兜底下次至少隔 ${this.walBackoffMin} 分钟` : ""}`);
  }
}

let dbDir: string | null = null;
let dbDirAt = 0;
let probing = false;
function dbStorageDir(now: number): string | null {
  const picked = wechatConfig().backupDbDirs[0];
  if (picked) return picked;
  if ((!dbDir || now - dbDirAt > 3600_000) && !probing) {
    probing = true;
    void detectBackupDbDirsFromConfig().then((ds) => { dbDir = ds[0]?.path ?? null; dbDirAt = Date.now(); }).catch(() => {  }).finally(() => { probing = false; });
  }
  return dbDir;
}
export function walMtimeOf(dir: string): number | null {
  let best = 0;
  try {
    for (const f of fs.readdirSync(path.join(dir, "message"))) {
      if (!/^message_\d+\.db-wal$/i.test(f)) continue;
      const t = fs.statSync(path.join(dir, "message", f)).mtimeMs;
      if (t > best) best = t;
    }
  } catch { return null; }
  return best || null;
}

let instance: WechatWatch | null = null;
export function wechatWatch(): WechatWatch {
  if (instance) return instance;
  instance = new WechatWatch({
    timings: () => { const c = wechatConfig(); return { dingQuietSec: c.dingQuietSec, dingMaxSec: c.dingMaxSec, walMinMin: c.walMinMin, walMaxMin: c.walMaxMin, hourlyMax: c.hourlyMax }; },
    enabled: () => wechatOn() && !privacyOn(),
    read: async () => (await extractAndPoll()).total,
    busy: wechatReading,
    decryptsLastHour,
    walMtime: () => { const d = dbStorageDir(Date.now()); return d ? walMtimeOf(d) : null; },
    log: (l) => console.log(l),
  });
  return instance;
}
