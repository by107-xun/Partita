export type AmbientDevice = "pc_mic" | "live" | "watch" | "phone";

export const DEVICE_PRIORITY: Readonly<Record<AmbientDevice, number>> = {
  pc_mic: 4,
  live: 3,
  watch: 2,
  phone: 1,
};

export const MULTI_MIC_SLACK_MS = 18_000;
export const MULTI_MIC_SHORT_SLACK_MS = 8_000;
export const MULTI_MIC_COVER = 0.50;
export const MULTI_MIC_LEN_TIE = 2;

export const PET_TALK_SLACK_MS = 15_000;
export const PET_TALK_SHORT_SLACK_MS = 8_000;
export const PET_TALK_COVER = 0.45;

export interface AmbientUtterance {
  atMs: number;
  text: string;
  self?: boolean;
  who?: string;
  likeSelf?: boolean;
  device?: AmbientDevice;
}

export interface PetDialogueLine {
  atMs: number;
  text: string;
}

export const MIC_SOURCE_LABELS: ReadonlySet<string> = new Set([
  "手机麦克风",
  "手表麦克风",
  "电脑麦克风",
  "随身麦克风",
  "随身实时麦",
]);

const bareText = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

function bigramSet(bare: string): Set<string> {
  const g = new Set<string>();
  for (let i = 0; i + 1 < bare.length; i++) g.add(bare.slice(i, i + 2));
  return g;
}

function charOverlapCount(a: string, b: string): number {
  const counts = new Map<string, number>();
  for (const ch of a) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let hit = 0;
  for (const ch of b) {
    const n = counts.get(ch) ?? 0;
    if (n > 0) {
      hit++;
      counts.set(ch, n - 1);
    }
  }
  return hit;
}

export function sameSpokenUtterance(
  a: Pick<AmbientUtterance, "atMs" | "text">,
  b: Pick<AmbientUtterance, "atMs" | "text">,
  opts?: { slackMs?: number; shortSlackMs?: number; cover?: number; samePhysicalMic?: boolean },
): boolean {
  const s1 = bareText(a.text);
  const s2 = bareText(b.text);
  if (!s1 || !s2) return false;
  const minLen = Math.min(s1.length, s2.length);
  const maxLen = Math.max(s1.length, s2.length);
  const dt = Math.abs(b.atMs - a.atMs);
  const slackMs = opts?.slackMs ?? MULTI_MIC_SLACK_MS;
  const shortSlackMs = opts?.shortSlackMs ?? MULTI_MIC_SHORT_SLACK_MS;
  const earlierLen = a.atMs <= b.atMs ? s1.length : s2.length;
  const maxDt = minLen < 6
    ? shortSlackMs
    : Math.max(slackMs, Math.min(25_000, earlierLen * 250) + 8_000);
  if (dt > maxDt) return false;

  if (s1 === s2) return true;
  if (minLen < 6) {
    if (minLen >= 2 && (s1.includes(s2) || s2.includes(s1))) return true;
  } else if (s1.includes(s2) || s2.includes(s1)) {
    return true;
  }

  const g1 = bigramSet(s1);
  const g2 = bigramSet(s2);
  let overlap = 0;
  for (const x of g1) if (g2.has(x)) overlap++;
  const smaller = Math.min(g1.size, g2.size);
  const larger = Math.max(g1.size, g2.size);
  const cover = opts?.cover ?? MULTI_MIC_COVER;
  if (overlap >= 3 && smaller > 0 && overlap / smaller >= cover) return true;
  if (minLen >= 8 && maxLen <= minLen * 1.6 && overlap >= 3 && larger > 0 && overlap / larger >= 0.40) return true;

  if (dt <= 3_500 && minLen >= 3) {
    const chHit = charOverlapCount(s1, s2);
    const chCov = chHit / minLen;
    if (minLen >= 4 && maxLen <= minLen * 2.0 + 4 && chCov >= 0.45) return true;
    if (opts?.samePhysicalMic && dt <= 2_500) {
      if (maxLen <= minLen * 1.8 + 4 && chHit >= 2 && chCov >= 0.30) return true;
      if (dt <= 1_200 && maxLen <= minLen * 1.6 + 3 && chHit >= 2) return true;
    }
  }
  return false;
}

export function compareAmbientQuality(a: AmbientUtterance, b: AmbientUtterance): number {
  const idRank = (p: AmbientUtterance) => (p.self ? 2 : p.who ? 1 : 0);
  const idDiff = idRank(a) - idRank(b);
  if (idDiff !== 0) return idDiff;

  const lenA = bareText(a.text).length;
  const lenB = bareText(b.text).length;
  if (Math.abs(lenA - lenB) > MULTI_MIC_LEN_TIE) return lenA - lenB;

  const devA = a.device ? DEVICE_PRIORITY[a.device] : 0;
  const devB = b.device ? DEVICE_PRIORITY[b.device] : 0;
  if (devA !== devB) return devA - devB;

  if (lenA !== lenB) return lenA - lenB;
  return b.atMs - a.atMs;
}

export function dedupeMultiMic<T extends AmbientUtterance>(pieces: readonly T[]): T[] {
  if (pieces.length < 2) return [...pieces];
  const sorted = [...pieces].sort((a, b) => a.atMs - b.atMs);
  const kept: T[] = [];

  for (const p of sorted) {
    if (!p.device) {
      kept.push(p);
      continue;
    }
    const matchedIdx: number[] = [];
    for (let i = kept.length - 1; i >= 0; i--) {
      const k = kept[i];
      if (p.atMs - k.atMs > 35_000) break;
      if (!k.device || k.device === p.device) continue;
      const samePhysicalMic = (k.device === "live" && p.device === "phone") || (k.device === "phone" && p.device === "live");
      if (sameSpokenUtterance(k, p, { samePhysicalMic })) matchedIdx.push(i);
    }
    if (!matchedIdx.length) {
      kept.push(p);
      continue;
    }

    let bestIdx = matchedIdx[0];
    for (const idx of matchedIdx) {
      if (compareAmbientQuality(kept[idx], kept[bestIdx]) > 0) bestIdx = idx;
    }
    const bestExisting = kept[bestIdx];
    if (compareAmbientQuality(p, bestExisting) > 0) {
      const inheritedWho = !p.self && !p.who ? matchedIdx.map((i) => kept[i].who).find(Boolean) : undefined;
      const winner: T = inheritedWho ? { ...p, who: inheritedWho } : p;
      for (const idx of [...matchedIdx].sort((a, b) => b - a)) kept.splice(idx, 1);
      kept.push(winner);
    } else if (!bestExisting.self && !bestExisting.who && p.who) {
      kept[bestIdx] = { ...bestExisting, who: p.who };
    }
  }
  return kept.sort((a, b) => a.atMs - b.atMs);
}

export function dedupeOwnerAgainstPc<T extends AmbientUtterance>(
  ambient: readonly T[],
  pc: readonly AmbientUtterance[],
): T[] {
  const pcSelf = pc.filter((x) => x.self && x.text.trim());
  if (!pcSelf.length) return [...ambient];
  return ambient.filter((p) => {
    if (!p.self) return true;
    return !pcSelf.some((x) => sameSpokenUtterance(p, x));
  });
}

export function dropPetTalkEcho<T extends Pick<AmbientUtterance, "atMs" | "text">>(
  pieces: readonly T[],
  petLines: readonly PetDialogueLine[],
): T[] {
  if (!petLines.length || !pieces.length) return [...pieces];
  return pieces.filter((p) => !petLines.some((d) => sameSpokenUtterance(p, d, {
    slackMs: PET_TALK_SLACK_MS,
    shortSlackMs: PET_TALK_SHORT_SLACK_MS,
    cover: PET_TALK_COVER,
  })));
}

export function ambientSourceLabel(w: readonly Pick<AmbientUtterance, "device">[]): string {
  const devs = new Set(w.map((p) => p.device).filter((d): d is AmbientDevice => !!d));
  if (devs.size === 0) return "手机麦克风";
  if (devs.size > 1) return "随身麦克风";
  const only = [...devs][0];
  if (only === "watch") return "手表麦克风";
  if (only === "pc_mic") return "电脑麦克风";
  if (only === "live") return "随身实时麦";
  return "手机麦克风";
}

export interface ClipProgress {
  at: number;
  state: string;
  endAt?: number;
  last?: boolean;
  device?: string;
}

export function heardThroughSingle(clips: readonly ClipProgress[], now: number): number {
  let through = 0;
  for (const c of [...clips].sort((a, b) => a.at - b.at)) {
    if (c.state === "queued" || c.state === "transcribing") return Math.min(through, c.at);
    if (!c.endAt) { through = Math.max(through, c.at); continue; }
    through = c.last ? now : Math.max(through, c.endAt);
  }
  return Math.min(through, now);
}

export function heardThroughMulti(clips: readonly ClipProgress[], now: number, lagMs: number): number {
  if (!clips.length) return 0;
  const devs = new Set(clips.map((c) => c.device).filter((d): d is string => !!d));
  if (devs.size <= 1) return heardThroughSingle(clips, now);

  const byDev = new Map<string, ClipProgress[]>();
  for (const c of clips) {
    const key = c.device || "phone";
    const arr = byDev.get(key);
    if (arr) arr.push(c); else byDev.set(key, [c]);
  }

  const summaries: { t: number; stopped: boolean; freshlyActive: boolean }[] = [];
  for (const list of byDev.values()) {
    const sorted = [...list].sort((a, b) => a.at - b.at);
    const latest = sorted[sorted.length - 1];
    const stopped = !!latest.last && latest.state === "done";
    const t = heardThroughSingle(sorted, now);
    const oldestPending = sorted.find((c) => c.state === "queued" || c.state === "transcribing");
    const maxEnd = sorted.reduce((m, c) => Math.max(m, c.endAt ?? c.at), 0);
    const hasStalePending = !!oldestPending && now - oldestPending.at > lagMs;
    const freshlyActive = !stopped && !hasStalePending && (
      (!!oldestPending && now - oldestPending.at <= lagMs) ||
      (now - maxEnd <= lagMs)
    );
    summaries.push({ t, stopped, freshlyActive });
  }

  const active = summaries.filter((s) => s.freshlyActive);
  if (active.length) return Math.min(...active.map((s) => s.t));
  if (summaries.every((s) => s.stopped)) return now;
  return Math.max(...summaries.map((s) => s.t));
}
