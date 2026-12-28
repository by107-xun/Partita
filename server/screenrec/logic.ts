import { appHm, appMd, appParts } from "../timezone";
export const KEEP_MS = 6 * 60 * 60 * 1000;
export const TRANSCRIPT_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

export interface RecordInputs {
  enabled: boolean;
  petConnected: boolean;
  privacyReported: boolean;
  privacyOn: boolean;
}

export function recordDecision(s: RecordInputs): { on: boolean; why: string } {
  if (!s.enabled) return { on: false, why: "录屏开关关着" };
  if (!s.petConnected) return { on: false, why: "桌宠没开" };
  if (!s.privacyReported) return { on: false, why: "还不知道隐私模式开没开" };
  if (s.privacyOn) return { on: false, why: "隐私模式开着" };
  return { on: true, why: "在录" };
}

export const DEFAULT_SENSITIVE = [
  "keepass", "1password", "bitwarden", "lastpass", "dashlane", "enpass",
  "InPrivate", "Incognito", "无痕", "隐身", "隐私浏览",
];

export function isSensitiveWindow(app: string, title: string, list: readonly string[]): boolean {
  const hay = `${app}\n${title}`.toLowerCase();
  return list.some((w) => {
    const k = w.trim().toLowerCase();
    return k.length > 0 && hay.includes(k);
  });
}

export function rmsOf(chunk: Int16Array): number {
  if (!chunk.length) return 0;
  let s = 0;
  for (let i = 0; i < chunk.length; i++) { const v = chunk[i] / 32768; s += v * v; }
  return Math.sqrt(s / chunk.length);
}

function envMs(name: string, def: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : def;
}

export const SEG = {
  SOUND_RMS: 0.003,
  GAP_MS: 2000,
  QUIET_MS: 2000,
  MAX_MS: envMs("PARTITA_SCREENREC_SEG_MAX_MS", 60 * 1000),
  MIN_SOUND_MS: 1000,
  SELF_TAIL_MS: 800,
} as const;

export interface ClosedSegment {
  startMs: number;
  endMs: number;
  samples: Int16Array;
  soundMs: number;
}

export class AudioSegmenter {
  private parts: Int16Array[] = [];
  private startMs = 0;
  private lastMs = 0;
  private soundMs = 0;
  private quietRunMs = 0;
  private trailingQuiet = 0;
  private selfUntil = 0;

  constructor(private readonly rate = 16000) {}

  push(chunk: Int16Array, nowMs: number, selfSpeaking: boolean): ClosedSegment[] {
    const out: ClosedSegment[] = [];
    if (selfSpeaking) this.selfUntil = nowMs + SEG.SELF_TAIL_MS;
    if (nowMs < this.selfUntil) { out.push(...this.close()); return out; }
    if (this.parts.length && nowMs - this.lastMs >= SEG.GAP_MS) out.push(...this.close());

    const ms = (chunk.length / this.rate) * 1000;
    const loud = rmsOf(chunk) >= SEG.SOUND_RMS;
    if (!this.parts.length) {
      if (!loud) return out;
      this.startMs = nowMs - ms;
      this.soundMs = 0; this.quietRunMs = 0; this.trailingQuiet = 0;
    }
    this.parts.push(chunk);
    this.lastMs = nowMs;
    if (loud) { this.soundMs += ms; this.quietRunMs = 0; this.trailingQuiet = 0; }
    else { this.quietRunMs += ms; this.trailingQuiet += chunk.length; }

    if (this.quietRunMs >= SEG.QUIET_MS || nowMs - this.startMs >= SEG.MAX_MS) out.push(...this.close());
    return out;
  }

  tick(nowMs: number): ClosedSegment[] {
    return this.parts.length && nowMs - this.lastMs >= SEG.GAP_MS ? this.close() : [];
  }

  drop(): void { this.parts = []; }

  get open(): boolean { return this.parts.length > 0; }

  private close(): ClosedSegment[] {
    if (!this.parts.length) return [];
    const total = this.parts.reduce((n, p) => n + p.length, 0) - this.trailingQuiet;
    const samples = new Int16Array(Math.max(0, total));
    let off = 0;
    for (const p of this.parts) {
      const take = Math.min(p.length, total - off);
      if (take <= 0) break;
      samples.set(take === p.length ? p : p.subarray(0, take), off);
      off += take;
    }
    const seg: ClosedSegment = {
      startMs: Math.round(this.startMs),
      endMs: Math.round(this.startMs + (samples.length / this.rate) * 1000),
      samples,
      soundMs: Math.round(this.soundMs),
    };
    this.parts = [];
    return seg.soundMs >= SEG.MIN_SOUND_MS ? [seg] : [];
  }
}

export const FRAME = {
  MIN_DELTA: 0.12,
  MIN_GAP_MS: 30_000,
  MAX_EDGE: 960,
} as const;

export function shouldSaveFrame(delta: number, nowMs: number, lastSavedMs: number): boolean {
  return delta >= FRAME.MIN_DELTA && nowMs - lastSavedMs >= FRAME.MIN_GAP_MS;
}

export const audioName = (s: { startMs: number; endMs: number }) => `${s.startMs}-${s.endMs}.wav`;
export const transcriptName = (wav: string) => wav.replace(/\.wav$/, ".json");
export const frameName = (ms: number) => `${ms}.jpg`;

export function fileEndMs(name: string): number | null {
  let m = /^(\d{13})-(\d{13})\.(wav|json)$/.exec(name);
  if (m) return Number(m[2]);
  m = /^(\d{13})\.jpg$/.exec(name);
  return m ? Number(m[1]) : null;
}

export function expiredFiles(names: readonly string[], nowMs: number, keepMs = KEEP_MS): string[] {
  return names.filter((n) => {
    const end = fileEndMs(n);
    return end !== null && nowMs - end > keepMs;
  });
}

export function wavBytes(samples: Int16Array, rate = 16000): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export const PIECE = {
  MIN_SEC: 8,
  MAX_SEC: 20,
  WIN_SEC: 0.1,
} as const;

export function splitPoints(pcm: Int16Array, rate = 16000): number[] {
  const cuts: number[] = [];
  const win = Math.round(rate * PIECE.WIN_SEC), lo = PIECE.MIN_SEC * rate, hi = PIECE.MAX_SEC * rate;
  let start = 0;
  while (pcm.length - start > hi) {
    let best = start + hi, bestE = Infinity;
    for (let p = start + lo; p + win <= start + hi; p += win) {
      const e = rmsOf(pcm.subarray(p, p + win));
      if (e < bestE) { bestE = e; best = p + Math.floor(win / 2); }
    }
    cuts.push(best);
    start = best;
  }
  return cuts;
}

export interface Piece {
  atMs: number; text: string; event: string;
  source?: { app: string; title: string; kind: string;  callPurpose?: import("./callPurpose").CallPurpose; gaming?: boolean; withMeeting?: boolean };
  self?: boolean;
  who?: string;
  likeSelf?: boolean;
  device?: "pc_mic" | "live" | "watch" | "phone";
}

const PC_WORK_STRONG = /开会|会议|上课|考试|提交|截止|ddl|deadline|答辩|面试|邮件|汇报|周报|组会|材料|文档|方案|项目/gi;
const PC_WORK_SOFT = /明天|后天|下周|周[一二三四五六日天]|几点|老师|导师|领导|老板|同事|公司|作业|报告|论文|实习|上班|加班|学校/g;
export function pcWorkTalk(text: string): boolean {
  const strong = (text.match(PC_WORK_STRONG) ?? []).length;
  if (!strong) return false;
  return strong + new Set(text.match(PC_WORK_SOFT) ?? []).size >= 2;
}
export const PC_WORK_NEAR_MS = 10 * 60_000;

export function isMeetingPiece(p: Pick<Piece, "source" | "self">): boolean {
  return !!p.self || p.source?.kind === "meeting" || (p.source?.kind === "call" && p.source.callPurpose === "meeting");
}

export function windowScene<S extends string>(state: { scene: S | null; since: number } | null, toMs: number, lookbackMs: number): S | null {
  return state?.scene && toMs >= state.since - lookbackMs ? state.scene : null;
}

export function pointOwnerFix(point: string, w: readonly Pick<Piece, "self" | "likeSelf">[], scene: string | null): string {
  const head = /^主人[说问](?=[:：])/;
  if (!head.test(point) || w.some((p) => p.self)) return point;
  const label = w.some((p) => p.likeSelf) ? "像是主人说" : scene === "上课" ? "课上" : scene === "开会" ? "会上" : "旁边有人说";
  return point.replace(head, label);
}

export const EXTRACT = {
  WINDOW_MS: envMs("PARTITA_SCREENREC_WINDOW_MS", 4 * 60 * 1000),
  MAX_CHARS: 2500,
  SETTLE_MS: envMs("PARTITA_SCREENREC_SETTLE_MS", 60 * 1000),
  MIN_CHARS: 40,
  MIN_BIGRAM_COVER: 0.45,
} as const;

export function closedWindows(pieces: readonly Piece[], doneUntilMs: number, nowMs: number): { windows: Piece[][]; doneUntilMs: number } {
  const todo = pieces
    .filter((p) => p.atMs > doneUntilMs && p.text.trim() && !/BGM/i.test(p.event))
    .sort((a, b) => a.atMs - b.atMs);
  const groups: Piece[][] = [];
  let cur: Piece[] = [];
  for (const p of todo) {
    const len = cur.reduce((n, x) => n + x.text.length, 0);
    const curApp = cur.find((x) => !x.self)?.source?.app;
    const srcChanged = cur.length > 0 && !p.self && curApp !== undefined && (p.source?.app ?? "") !== curApp;
    if (cur.length && (srcChanged || p.atMs - cur[0].atMs >= EXTRACT.WINDOW_MS || len + p.text.length > EXTRACT.MAX_CHARS)) { groups.push(cur); cur = []; }
    cur.push(p);
  }
  if (cur.length && nowMs - cur[cur.length - 1].atMs >= EXTRACT.SETTLE_MS) { groups.push(cur); cur = []; }
  let done = doneUntilMs;
  const windows: Piece[][] = [];
  for (const g of groups) {
    done = g[g.length - 1].atMs;
    if (g.reduce((n, x) => n + x.text.length, 0) >= EXTRACT.MIN_CHARS) windows.push(g);
  }
  return { windows, doneUntilMs: done };
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

export function spokenNumber(run: string): string | null {
  if (!run || /[廿卅]/.test(run)) return null;
  if ([...run].every((c) => c in CN_DIGIT)) return String(Number([...run].map((c) => CN_DIGIT[c]).join("")));
  let total = 0, section = 0, cur = 0, lastUnit = 0;
  for (const c of run) {
    if (c in CN_DIGIT) {
      if (c === "零") lastUnit = 0;
      cur = CN_DIGIT[c];
    } else if (c in CN_UNIT) {
      section += (cur || 1) * CN_UNIT[c];
      cur = 0; lastUnit = CN_UNIT[c];
    } else {
      const big = c === "万" ? 10_000 : 100_000_000;
      total = (total + section + cur) * big;
      section = 0; cur = 0; lastUnit = big / 10;
    }
  }
  if (cur && lastUnit >= 100) cur *= lastUnit / 10;
  return String(total + section + cur);
}

export function englishMissing(point: string, source: string): string[] {
  const low = source.toLowerCase().replace(/\s+/g, "");
  return [...new Set((point.match(/[A-Za-z]{2,}/g) ?? []).filter((w) => !low.includes(w.toLowerCase())))];
}

export function numbersIn(text: string, cnToNum: (s: string) => number): Set<string> {
  const out = new Set<string>(text.match(/\d+/g) ?? []);
  for (const run of text.match(/[零〇一二两三四五六七八九十百千万亿廿卅]+/g) ?? []) {
    const n = cnToNum(run.replace(/两/g, "二"));
    if (Number.isFinite(n)) out.add(String(n));
    const spoken = spokenNumber(run);
    if (spoken !== null) out.add(spoken);
  }
  return out;
}

export function cjkBigrams(s: string): string[] {
  const out: string[] = [];
  for (const run of s.match(/[\u4e00-\u9fa5]+/g) ?? []) for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  return out;
}

export function groundPoint(
  point: string, source: string, cnToNum: (s: string) => number,
  minCover: number = EXTRACT.MIN_BIGRAM_COVER,
): { ok: boolean; why: string; english?: boolean } {
  const lost = englishMissing(point, source);
  if (lost.length) return { ok: false, why: `原文里没有「${lost[0]}」`, english: true };
  const nums = numbersIn(source, cnToNum);
  for (const n of point.match(/\d+/g) ?? []) {
    if (!nums.has(String(Number(n)))) return { ok: false, why: `原文里没有数字 ${n}` };
  }
  const b = cjkBigrams(point);
  if (b.length) {
    const cover = b.filter((g) => source.includes(g)).length / b.length;
    if (cover < minCover) return { ok: false, why: `跟原文对不上（${cover.toFixed(2)}）` };
  }
  return { ok: true, why: "" };
}

export function whenNote(ms: number): string {
  const h = appParts(ms).hour;
  const part = h < 6 ? "凌晨" : h < 12 ? "上午" : h < 14 ? "中午" : h < 18 ? "下午" : "晚上";
  return `${appMd(ms)}${part}（${appHm(ms)} 起）`;
}

export function segmentReady(s: { pendingAudio: number; spokenAt: readonly number[]; doneUntilMs: number }): boolean {
  if (s.pendingAudio > 0) return false;
  return s.spokenAt.every((t) => t <= s.doneUntilMs);
}
