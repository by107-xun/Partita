import { gameAudioSource } from "./sources";
import fs from "node:fs";
import path from "node:path";
import type { PhoneVoiceCluster } from "../../shared/protocol";
import { addPerson, ownerPersonId, saveNearfieldVoiceprint } from "../people";
import { beijingDay } from "../phone/mic";
import { invalidateStrangerCache, voicePickPeople } from "../phone/voiceBind";
import { type Candidate, clusterVoices, rankCandidates, resetVoiceNamesMemo, voiceCandidates } from "../phone/voiceNames";
import { screenrecTranscriptsDir, screenrecVoiceClipsDir } from "./recorder";
import { KIND_LABEL, sourceLabel, type SoundKind } from "./sources";
import type { TranscriptFile } from "./transcribeWorker";
import { appDayKey, appHm } from "../timezone";

export const SCREENREC_BIND_MIN = 3;
export const SCREENREC_BIND_MIN_SEC = 20;
export const SCREENREC_CLUSTER_SIM = 0.55;
export const SCREENREC_BIND_SHOW = 10;
export const SCREENREC_AUTO_TOP = 0.4;
export const SCREENREC_AUTO_MARGIN = 0.08;
const DAY_MAX_PIECES = 1200;

export interface ScreenrecVoicePiece {
  clip: string;
  at: number;
  from: number;
  to: number;
  text: string;
  vp: number[];
  sourceKind: "meeting" | "call" | "game";
  sourceName: string;
}

const unit = (v: ArrayLike<number>): number[] => {
  const a = Array.from(v);
  const s = Math.sqrt(a.reduce((t, x) => t + x * x, 0)) || 1;
  return a.map((x) => x / s);
};
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

function fmtMdHm(ms: number): string {
  return `${appDayKey(ms).slice(5).replace("-", "/")} ${appHm(ms)}`;
}

export function screenrecVoicePiecesOfDay(day: number, now = Date.now()): ScreenrecVoicePiece[] {
  const { fromMs, toMs } = beijingDay(day, now);
  const dir = screenrecTranscriptsDir();
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => {
      const m = /^(\d{13})-(\d{13})\.json$/.exec(n);
      if (!m) return false;
      const s = Number(m[1]), e = Number(m[2]);
      return e >= fromMs && s < toMs;
    }).sort();
  } catch { return []; }

  const out: ScreenrecVoicePiece[] = [];
  for (const n of names) {
    try {
      const f = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as TranscriptFile;
      const kind = f.source?.kind === "meeting" || f.source?.kind === "call" ? f.source.kind : f.source?.gaming && gameAudioSource(f.source) ? "game" : "";
      if (!kind) continue;
      const stem = n.replace(/\.json$/, "");
      const srcName = kind === "game"
        ? `游戏语音·${(f.source?.app || "游戏").replace(/(-Win64-Shipping)?\.exe$/i, "")}`
        : f.source
          ? `${KIND_LABEL[kind as SoundKind] ?? ""}·${sourceLabel({ app: f.source.app, title: f.source.title, kind: kind as SoundKind })}`
          : (kind === "meeting" ? "会议" : "通话");
      for (const p of f.pieces ?? []) {
        if (!Array.isArray(p.vp) || !p.vp.length || !p.text?.trim() || /BGM/i.test(p.event ?? "")) continue;
        if (p.atMs < fromMs || p.atMs >= toMs) continue;
        const from = typeof p.from === "number" ? p.from : 0;
        const to = typeof p.to === "number" ? p.to : from + 8;
        out.push({ clip: stem, at: p.atMs, from, to, text: p.text.trim(), vp: p.vp, sourceKind: kind, sourceName: srcName });
      }
    } catch {  }
  }
  return out.sort((a, b) => a.at - b.at);
}

export interface ScreenrecShownEntry {
  centroid: number[];
  n: number;
  sourceKind: "meeting" | "call" | "game";
  note: string;
}

export function buildScreenrecClusters(
  day: number,
  pieces: readonly ScreenrecVoicePiece[],
  cands: readonly Candidate[],
  audioOk: ReadonlySet<string>,
  ignored: ReadonlySet<string>,
): { clusters: PhoneVoiceCluster[]; more: number; entries: Map<string, ScreenrecShownEntry> } {
  const entries = new Map<string, ScreenrecShownEntry>();
  if (!pieces.length) return { clusters: [], more: 0, entries };
  const step = Math.max(1, Math.ceil(pieces.length / DAY_MAX_PIECES));
  const used = pieces.filter((_, i) => i % step === 0);
  const raw = clusterVoices(used.map((p) => p.vp), SCREENREC_CLUSTER_SIM);
  const vecCands = cands.filter((c) => !c.noise && c.vecs.length > 0);

  const big = raw.filter((c) => {
    const dur = c.members.reduce((sum, i) => sum + Math.max(0, used[i].to - used[i].from), 0);
    return c.members.length >= SCREENREC_BIND_MIN || (c.members.length >= 2 && dur >= SCREENREC_BIND_MIN_SEC);
  }).sort((a, b) => b.members.length - a.members.length);

  const clusters: PhoneVoiceCluster[] = [];
  for (const c of big) {
    const ms = c.members.map((i) => used[i]);
    const key = `sr:${day}:${ms[0].at}:${ms.length}`;
    if (ignored.has(key)) continue;
    const fromMs = Math.min(...ms.map((u) => u.at));
    const toMs = Math.max(...ms.map((u) => u.at));
    const srcCount = new Map<string, number>();
    let meetingN = 0, gameN = 0;
    for (const u of ms) {
      srcCount.set(u.sourceName, (srcCount.get(u.sourceName) ?? 0) + 1);
      if (u.sourceKind === "meeting") meetingN++;
      if (u.sourceKind === "game") gameN++;
    }
    const topSrc = [...srcCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "会议/通话";
    const sourceKind: "meeting" | "call" | "game" = gameN > ms.length / 2 ? "game" : meetingN >= ms.length / 2 ? "meeting" : "call";
    const note = `${topSrc} · ${fmtMdHm(fromMs)}`;

    const ranked = rankCandidates(c.centroid, vecCands, "vecs");
    const guess = ranked.slice(0, 3).map((g) => ({
      label: g.p.label, personId: g.p.owner ? 0 : g.p.id, owner: !!g.p.owner, score: Number(g.s.toFixed(2)),
    }));
    let named = "";
    if (ranked.length && ranked[0].s >= SCREENREC_AUTO_TOP && (ranked.length < 2 || ranked[0].s - ranked[1].s >= SCREENREC_AUTO_MARGIN)) {
      named = `${ranked[0].p.owner ? "你" : ranked[0].p.label}（近场 ${ranked[0].s.toFixed(2)}）`;
    }

    const near = c.members.map((i) => ({ u: used[i], s: dot(c.centroid, unit(used[i].vp)) }))
      .filter((x) => audioOk.has(x.u.clip) && x.u.to > x.u.from)
      .sort((a, b) => b.s - a.s);
    const samples: PhoneVoiceCluster["samples"] = [];
    for (const x of near) {
      if (samples.length >= 3) break;
      if (samples.some((s) => s.clip === x.u.clip) && near.length > 4) continue;
      const to = Math.min(x.u.to, x.u.from + 10);
      samples.push({ clip: x.u.clip, from: x.u.from, to, text: x.u.text, at: x.u.at });
    }

    entries.set(key, { centroid: Array.from(c.centroid), n: ms.length, sourceKind, note });
    clusters.push({ key, size: ms.length, fromMs, toMs, samples, guess, named, source: topSrc, audioKind: "screenrec" });
    if (clusters.length >= SCREENREC_BIND_SHOW) break;
  }
  const totalVisible = big.filter((c) => {
    const ms = c.members.map((i) => used[i]);
    return !ignored.has(`sr:${day}:${ms[0].at}:${ms.length}`);
  }).length;
  return { clusters, more: Math.max(0, totalVisible - clusters.length), entries };
}

const shown = new Map<string, ScreenrecShownEntry>();
const ignoredKeys = new Set<string>();

export function screenrecVoiceClustersOfDay(day: number, now = Date.now()): { clusters: PhoneVoiceCluster[]; more: number; people: { id: number; label: string }[] } {
  const pieces = screenrecVoicePiecesOfDay(day, now);
  const cands = voiceCandidates();
  const clipsDir = screenrecVoiceClipsDir();
  const audioOk = new Set<string>();
  try {
    for (const f of fs.readdirSync(clipsDir)) if (f.endsWith(".wav")) audioOk.add(f.replace(/\.wav$/, ""));
  } catch {  }
  const { clusters, more, entries } = buildScreenrecClusters(day, pieces, cands, audioOk, ignoredKeys);
  for (const k of [...shown.keys()]) if (k.startsWith(`sr:${day}:`)) shown.delete(k);
  for (const [k, v] of entries) shown.set(k, v);
  return { clusters, more, people: voicePickPeople(cands.filter((p) => p.id > 0).map((p) => p.id)) };
}

export function bindScreenrecVoiceCluster(key: string, who: { personId?: number; newName?: string; owner?: boolean; noise?: boolean }): string {
  const c = shown.get(key);
  if (!c) return "这一簇过期了，刷新一下再点";
  if (who.noise) {
    shown.delete(key);
    if (ignoredKeys.size >= 200) ignoredKeys.clear();
    ignoredKeys.add(key);
    return "已忽略这簇（不存声纹）";
  }
  const name = (who.newName ?? "").trim().slice(0, 30);
  const pid = who.owner ? ownerPersonId() : who.personId && who.personId > 0 ? who.personId : name ? addPerson(name) : 0;
  if (!pid) return who.owner ? "人物库里还没有你那一行（读过一次微信就有了）" : "没选是谁";
  if (!saveNearfieldVoiceprint(pid, Float32Array.from(c.centroid), c.n, c.sourceKind, c.note)) {
    return "没存成（人物库没开 / 隐私模式开着）";
  }
  shown.delete(key);
  resetVoiceNamesMemo();
  invalidateStrangerCache();
  console.log(`[会议·认人] 主人点了一簇声音是谁（${c.n} 段 · ${c.note}）→ 存成近场声纹`);
  return "已存为近场声纹（后续随身听也会直接认得）";
}
