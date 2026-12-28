import { sourceLabel, type SoundKind } from "./sources";
import { appHm } from "../timezone";

export const HEARD = {
  MIN_MS: 2 * 60 * 1000,
  GAP_MS: (() => { const v = Number(process.env.PARTITA_HEARD_GAP_MS); return Number.isFinite(v) && v > 0 ? v : 2 * 60 * 1000; })(),
  ENDED_KEEP_MS: 30 * 60 * 1000,
  CALL_RUN_MS: 4_000,
  CALL_SOUND_MS: 45_000,
  CONTIGUOUS_MS: 3_000,
} as const;

const COUNTED: ReadonlySet<SoundKind> = new Set<SoundKind>(["meeting", "call", "video"]);

export interface HeardView {
  confirmedMeeting?: boolean;
  phase: "ongoing" | "ended";
  kind: SoundKind;
  source: string;
  fromMs: number;
  toMs: number;
}

export class HeardActivity {
  private cur: { app: string; source: string; kind: SoundKind; since: number; lastAt: number; run: number; soundedMs: number; longRunAt: number; confirmedMeeting?: boolean } | null = null;
  private ended: HeardView | null = null;

  note(dom: { app: string; title: string; kind: SoundKind } | null, now: number): void {
    this.tick(now);
    if (!dom || !COUNTED.has(dom.kind)) return;
    if (this.cur && this.cur.app !== dom.app) this.close();
    if (!this.cur) this.cur = { app: dom.app, source: sourceLabel(dom), kind: dom.kind, since: now, lastAt: now, run: 0, soundedMs: 0, longRunAt: 0 };
    else {
      const gap = now - this.cur.lastAt;
      this.cur.run = gap <= HEARD.CONTIGUOUS_MS ? this.cur.run + gap : 0;
      if (this.cur.run >= HEARD.CALL_RUN_MS) { this.cur.longRunAt = now; this.cur.soundedMs += gap; }
      this.cur.lastAt = now; this.cur.source = sourceLabel(dom);
    }
  }

  private counts(c: NonNullable<HeardActivity["cur"]>): boolean {
    return c.lastAt - c.since >= HEARD.MIN_MS && (c.kind !== "call" || c.soundedMs >= HEARD.CALL_SOUND_MS);
  }

  tick(now: number): void {
    if (this.cur && now - this.cur.lastAt >= HEARD.GAP_MS) this.close();
  }

  meetingSounding(now: number): boolean {
    const c = this.cur;
    if (!c) return false;
    if (c.kind === "meeting") return now - c.lastAt < 60_000;
    return c.kind === "call" && c.longRunAt > 0 && now - c.longRunAt < 60_000;
  }

  meetingSceneSource(
    now: number,
    isMeetingCall?: (source: string, since: number) => boolean,
    isMeetingDisproved?: (source: string, since: number) => boolean,
  ): string {
    this.tick(now);
    const c = this.cur;
    if (!c) return "";
    if (c.kind === "meeting") {
      if (now - c.lastAt >= 60_000) return "";
      if (isMeetingDisproved?.(c.source, c.since)) return "";
      return c.source;
    }
    if (c.kind !== "call" || !this.counts(c) || !isMeetingCall?.(c.source, c.since)) return "";
    c.confirmedMeeting = true;
    return c.source;
  }

  soundingApp(now: number): string {
    return this.meetingSounding(now) ? this.cur!.app : "";
  }

  soundingInfo(now: number): { app: string; source: string; kind: SoundKind; since: number } | null {
    if (!this.meetingSounding(now) || !this.cur) return null;
    return { app: this.cur.app, source: this.cur.source, kind: this.cur.kind, since: this.cur.since };
  }

  reset(): void { this.cur = null; this.ended = null; }

  view(now: number): HeardView | null {
    this.tick(now);
    const c = this.cur;
    if (c && this.counts(c)) {
      return { phase: "ongoing", kind: c.kind, source: c.source, fromMs: c.since, toMs: c.lastAt };
    }
    if (this.ended && now - this.ended.toMs <= HEARD.ENDED_KEEP_MS) return this.ended;
    return null;
  }

  private close(): void {
    const c = this.cur;
    this.cur = null;
    if (c && this.counts(c) && c.kind !== "video") {
      this.ended = { phase: "ended", ...(c.confirmedMeeting ? { confirmedMeeting: true } : {}), kind: c.kind, source: c.source, fromMs: c.since, toMs: c.lastAt };
    }
  }
}

const hm = (ms: number) => {
  return appHm(ms);
};

export function heardLabel(v: HeardView): string {
  const doing: Record<SoundKind, [string, string]> = {
    meeting: ["在开会", "刚开完会"], call: ["在通话", "刚打完电话/语音"], video: ["在看视频", "刚看完视频"],
    music: ["在听歌", "刚听完歌"], browser: ["在用浏览器", ""], other: ["", ""],
  };
  const [on, off] = doing[v.kind];
  return v.phase === "ongoing" ? `${on}（${v.source}）` : `${off}（${v.source}，${hm(v.fromMs)} 开始、${hm(v.toMs)} 结束）`;
}

