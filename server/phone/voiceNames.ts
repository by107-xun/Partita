import { cosine, loadOwner, loadOwnerWatch, loadOwnerWechat } from "../speaker";
import { adaptiveFarfieldClusterThresholds, loadOwnerFarfield } from "./shoutMicArchive";
import { nearfieldVoiceprints, noisePrints, peopleDb, phoneVoiceprints, wechatVoiceprints } from "../people";
import { phoneRecordingsIn, transcriptVoiceprints } from "../recordings";
import { yieldEventLoop } from "../eventLoopWatchdog";
import type { Piece } from "../screenrec/logic";

export const NAMES_WINDOW_MS = 6 * 3600_000;
export const CLUSTER_SIM = 0.5;
export const MIN_CLUSTER = 30;
export const ALL_TOP = 0.2;
export const MARGIN = 0.08;
export const GROUP_TOP = 0.15;
export const PHONE_TOP = 0.45;
export const PHONE_MARGIN = 0.1;
export const PHONE_VEC_MIN_CONFLICT = 0.10;
export const PHONE_VEC_BEAT_MARGIN = 0.03;
export const PHONE_OWN_VEC_FLOOR = 0.08;
export const PHONE_VEC_MAX_RANK = 3;
export const PHONE_NOISE_FLOOR = 0.55;
export const PHONE_NOISE_GAP = 0.20;
const MAX_CLUSTERS = 150;
const REFINE_ROUNDS = 3;
export const MIN_VOICE_CLIPS = 15;
export const MID_VOICE_CLIPS = 8;
export const MID_ALL_TOP = 0.26;
export const MID_GROUP_TOP = 0.20;
export const OWNER_SAYS = 0.35;
const MAX_UTTS = 6000;

export interface Candidate { id: number; label: string; vecs: ArrayLike<number>[]; phone?: ArrayLike<number>[]; groups: readonly string[]; owner?: boolean; noise?: boolean; lowClips?: boolean }
export interface ClusterName { label: string; owner: boolean; score: number; how: "phone" | "all" | "group"; personId?: number; noise?: boolean; single?: boolean }
export interface ClusterIn { members: readonly number[]; centroid: ArrayLike<number>; centered?: ArrayLike<number> }

const unit = (v: ArrayLike<number>): Float64Array => {
  const out = Float64Array.from(v as ArrayLike<number>);
  let s = 0;
  for (const x of out) s += x * x;
  s = Math.sqrt(s) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= s;
  return out;
};
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export async function clusterVoicesAsync(
  vecs: readonly ArrayLike<number>[],
  sim = CLUSTER_SIM,
): Promise<{ members: number[]; centroid: Float64Array }[]> {
  const sums: Float64Array[] = [], cents: Float64Array[] = [], members: number[][] = [];
  const units = vecs.map(unit);
  let sliceStart = Date.now();
  for (let i = 0; i < units.length; i++) {
    const v = units[i];
    let best = -1, bestS = -2;
    for (let k = 0; k < cents.length; k++) { const s = dot(cents[k], v); if (s > bestS) { bestS = s; best = k; } }
    if (best >= 0 && bestS >= sim) {
      const sum = sums[best];
      for (let d = 0; d < v.length; d++) sum[d] += v[d];
      cents[best] = unit(sum);
      members[best].push(i);
    } else if (cents.length < MAX_CLUSTERS) { sums.push(Float64Array.from(v)); cents.push(v); members.push([i]); }
    if ((i & 31) === 31 && Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  let cs = cents;
  let ms = members;
  for (let round = 0; round < REFINE_ROUNDS; round++) {
    const next: number[][] = cs.map(() => []);
    for (let i = 0; i < units.length; i++) {
      const v = units[i];
      let best = -1, bestS = -2;
      for (let k = 0; k < cs.length; k++) { const s = dot(cs[k], v); if (s > bestS) { bestS = s; best = k; } }
      if (best >= 0 && bestS >= sim) next[best].push(i);
      if ((i & 31) === 31 && Date.now() - sliceStart >= 12) {
        await yieldEventLoop();
        sliceStart = Date.now();
      }
    }
    const keep = next.map((m, k) => ({ m, k })).filter((x) => x.m.length);
    cs = keep.map(({ m }) => { const acc = new Float64Array(cs[0].length); for (const i of m) for (let d = 0; d < acc.length; d++) acc[d] += units[i][d]; return unit(acc); });
    ms = keep.map(({ m }) => m);
    if (Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  return ms.map((m, k) => ({ members: m, centroid: cs[k] }));
}

export function clusterVoices(vecs: readonly ArrayLike<number>[], sim = CLUSTER_SIM): { members: number[]; centroid: Float64Array }[] {
  const sums: Float64Array[] = [], cents: Float64Array[] = [], members: number[][] = [];
  const units = vecs.map(unit);
  units.forEach((v, i) => {
    let best = -1, bestS = -2;
    for (let k = 0; k < cents.length; k++) { const s = dot(cents[k], v); if (s > bestS) { bestS = s; best = k; } }
    if (best >= 0 && bestS >= sim) {
      const sum = sums[best];
      for (let d = 0; d < v.length; d++) sum[d] += v[d];
      cents[best] = unit(sum);
      members[best].push(i);
    } else if (cents.length < MAX_CLUSTERS) { sums.push(Float64Array.from(v)); cents.push(v); members.push([i]); }
  });
  let cs = cents;
  let ms = members;
  for (let round = 0; round < REFINE_ROUNDS; round++) {
    const next: number[][] = cs.map(() => []);
    units.forEach((v, i) => {
      let best = -1, bestS = -2;
      for (let k = 0; k < cs.length; k++) { const s = dot(cs[k], v); if (s > bestS) { bestS = s; best = k; } }
      if (best >= 0 && bestS >= sim) next[best].push(i);
    });
    const keep = next.map((m, k) => ({ m, k })).filter((x) => x.m.length);
    cs = keep.map(({ m }) => { const acc = new Float64Array(cs[0].length); for (const i of m) for (let d = 0; d < acc.length; d++) acc[d] += units[i][d]; return unit(acc); });
    ms = keep.map(({ m }) => m);
  }
  return ms.map((m, k) => ({ members: m, centroid: cs[k] }));
}

export function backgroundOf(vecs: readonly ArrayLike<number>[]): Float64Array {
  if (!vecs.length) return new Float64Array(0);
  const acc = new Float64Array(vecs[0].length);
  for (const v of vecs) { const u = unit(v); for (let d = 0; d < acc.length; d++) acc[d] += u[d]; }
  for (let d = 0; d < acc.length; d++) acc[d] /= vecs.length;
  return acc;
}
export function centerOn(v: ArrayLike<number>, bg: ArrayLike<number>): Float64Array {
  const u = unit(v);
  if (bg.length !== u.length) return u;
  for (let d = 0; d < u.length; d++) u[d] -= bg[d];
  return unit(u);
}

const best = (c: ArrayLike<number>, vs: readonly ArrayLike<number>[]): number => Math.max(...vs.map((v) => dot(c, unit(v))));

export function rankCandidates(c: ArrayLike<number>, cands: readonly Candidate[], kind: "vecs" | "phone"): { p: Candidate; s: number }[] {
  return cands.filter((p) => (p[kind]?.length ?? 0) > 0).map((p) => ({ p, s: best(c, p[kind]!) })).sort((a, b) => b.s - a.s);
}

function pick(c: ArrayLike<number>, cands: readonly Candidate[], top: number, midTop = top, margin = MARGIN): { p: Candidate; s: number } | null {
  const ranked = rankCandidates(c, cands, "vecs");
  if (ranked.length < 2) return null;
  const need = ranked[0].p.lowClips ? midTop : top;
  return ranked[0].s >= need && ranked[0].s - ranked[1].s >= margin ? ranked[0] : null;
}

function pickPhone(c: ClusterIn, cands: readonly Candidate[]): { p: Candidate; s: number } | null {
  if (!c.centered) return null;
  const ranked = rankCandidates(c.centered, cands, "phone");
  if (!ranked.length || ranked[0].s < PHONE_TOP) return null;
  if (ranked.length >= 2 && ranked[0].s - ranked[1].s < PHONE_MARGIN) return null;
  const hit = ranked[0];
  if (hit.p.noise) return hit;
  const noiseHit = ranked.find((r) => r.p.noise);
  if (noiseHit && noiseHit.s >= PHONE_NOISE_FLOOR && hit.s - noiseHit.s < PHONE_NOISE_GAP) return null;
  const vRanked = rankCandidates(c.centroid, cands, "vecs");
  if (hit.p.vecs.length > 0) {
    const hitVec = best(c.centroid, hit.p.vecs);
    if (!hit.p.owner && hitVec < PHONE_OWN_VEC_FLOOR) return null;
    if (vRanked.length && vRanked[0].p !== hit.p && vRanked[0].s >= PHONE_VEC_MIN_CONFLICT) {
      if (vRanked[0].s - hitVec >= PHONE_VEC_BEAT_MARGIN) return null;
      const rankIdx = vRanked.findIndex((r) => r.p === hit.p);
      if (!hit.p.owner && rankIdx >= PHONE_VEC_MAX_RANK && vRanked[0].s >= 0.15) return null;
    }
  } else if (!hit.p.owner && vRanked.length && vRanked[0].s >= ALL_TOP && (vRanked.length < 2 || vRanked[0].s - vRanked[1].s >= MARGIN)) {
    return null;
  }
  return hit;
}

export function nameClusters(clusters: readonly ClusterIn[], cands: readonly Candidate[], minSize = MIN_CLUSTER): (ClusterName | null)[] {
  const out: (ClusterName | null)[] = clusters.map(() => null);
  const big = clusters.map((c, k) => ({ c, k })).filter((x) => x.c.members.length >= minSize);
  const named = (p: Candidate, s: number, how: ClusterName["how"]): ClusterName => ({ label: p.label, owner: !!p.owner, score: s, how, ...(p.id > 0 ? { personId: p.id } : {}), ...(p.noise ? { noise: true } : {}) });
  for (const { c, k } of big) {
    const hit = pickPhone(c, cands);
    if (hit) out[k] = named(hit.p, hit.s, "phone");
  }
  for (const { c, k } of big) {
    if (out[k]) continue;
    const thr = adaptiveFarfieldClusterThresholds({
      clusterSize: c.members.length,
      baseAllTop: ALL_TOP,
      baseGroupTop: GROUP_TOP,
      baseMargin: MARGIN,
    });
    const hit = pick(c.centroid, cands, thr.allTop, MID_ALL_TOP, thr.margin);
    if (hit) out[k] = named(hit.p, hit.s, "all");
  }
  onePerPerson(out, clusters.map((c) => c.members.length));
  const groups = new Set(out.flatMap((n) => (n && !n.owner && !n.noise ? cands.find((p) => p.label === n.label)?.groups ?? [] : [])));
  if (!groups.size) return out;
  const sub = cands.filter((p) => !p.noise && (p.owner || p.groups.some((g) => groups.has(g))));
  for (const { c, k } of big) {
    if (out[k]) continue;
    const thr = adaptiveFarfieldClusterThresholds({
      clusterSize: c.members.length,
      baseAllTop: ALL_TOP,
      baseGroupTop: GROUP_TOP,
      baseMargin: MARGIN,
    });
    const hit = pick(c.centroid, sub, thr.groupTop, MID_GROUP_TOP, thr.margin);
    if (hit && !out.some((n) => n?.label === hit.p.label && n.how !== "phone")) out[k] = named(hit.p, hit.s, "group");
  }
  onePerPerson(out, clusters.map((c) => c.members.length));
  return out;
}

function onePerPerson(out: (ClusterName | null)[], sizes: readonly number[]): void {
  const bestOf = new Map<string, number>();
  out.forEach((n, k) => {
    if (!n || n.owner || n.how === "phone") return;
    const b = bestOf.get(n.label);
    if (b === undefined || sizes[b] < sizes[k]) bestOf.set(n.label, k);
  });
  out.forEach((n, k) => { if (n && !n.owner && n.how !== "phone" && bestOf.get(n.label) !== k) out[k] = null; });
}

export function voiceNamesOn(): boolean { return process.env.PARTITA_VOICE_NAMES !== "0"; }

export function voiceCandidates(): Candidate[] {
  const own = [loadOwner(), loadOwnerWechat(), loadOwnerWatch(), loadOwnerFarfield()].filter((v): v is Float32Array => !!v);
  const db = peopleDb();
  const groupsOf = db?.prepare("select distinct scope from relations where kind = 'in_group' and a_id = ? and scope != ''");
  const groups = (id: number) => (groupsOf ? (groupsOf.all(id) as { scope: string }[]).map((r) => r.scope) : []);
  const byId = new Map<number, Candidate>();
  for (const w of wechatVoiceprints()) {
    if (w.n < MID_VOICE_CLIPS) continue;
    byId.set(w.personId, { id: w.personId, label: w.label, vecs: [w.vec], groups: groups(w.personId), ...(w.n < MIN_VOICE_CLIPS ? { lowClips: true } : {}) });
  }
  for (const nf of nearfieldVoiceprints()) {
    if (nf.source === "game") continue;
    if (nf.isOwner) { own.push(nf.vec); continue; }
    const c = byId.get(nf.personId) ?? { id: nf.personId, label: nf.label, vecs: [], groups: groups(nf.personId) };
    c.vecs = [...c.vecs, nf.vec];
    c.lowClips = false;
    byId.set(nf.personId, c);
  }
  const ownerPhone: Float32Array[] = [];
  const noise = noisePrints();
  for (const v of phoneVoiceprints().filter((x) => x.centered)) {
    if (v.isOwner) { ownerPhone.push(v.vec); continue; }
    const c = byId.get(v.personId) ?? { id: v.personId, label: v.label, vecs: [], groups: groups(v.personId) };
    c.phone = [...(c.phone ?? []), v.vec];
    byId.set(v.personId, c);
  }
  const others = [...byId.values(), ...(noise.length ? [{ id: -1, label: "杂音", vecs: [], phone: noise, groups: [], noise: true }] : [])];
  return own.length || ownerPhone.length ? [{ id: 0, label: "主人", vecs: own, phone: ownerPhone, groups: [], owner: true }, ...others] : others;
}

export interface HeardUtt { at: number; vp: number[]; clip: string; from: number; to: number; text: string }
const cache = new Map<string, HeardUtt[]>();

export function heardUtts(fromMs: number, toMs: number): HeardUtt[] {
  const clips = phoneRecordingsIn(fromMs, toMs).filter((r) => r.state === "done");
  if (cache.size > clips.length + 100 || cache.size > 1500) {
    const liveIds = new Set(clips.map((r) => r.id));
    for (const id of cache.keys()) if (!liveIds.has(id)) cache.delete(id);
  }
  const out: HeardUtt[] = [];
  for (const r of clips) {
    if (!cache.has(r.id)) cache.set(r.id, transcriptVoiceprints(r.id).map((u) => ({ at: u.at, vp: u.vp, clip: r.id, from: u.from, to: u.to, text: u.text })));
    out.push(...cache.get(r.id)!);
  }
  return out.sort((a, b) => a.at - b.at);
}

export function ownerSays(vp: ArrayLike<number>, cands: readonly Candidate[]): boolean {
  const owner = cands.find((p) => p.owner);
  return !!owner && owner.vecs.length > 0 && Math.max(...owner.vecs.map((v) => cosine(vp, v))) >= OWNER_SAYS;
}

export const STRANGER_ALERT_MIN = 50;
export interface StrangerAlertSummary { count: number; totalUtts: number; topSize: number }
let latestStrangerAlert: StrangerAlertSummary = { count: 0, totalUtts: 0, topSize: 0 };
export function peekStrangerAlert(): StrangerAlertSummary { return latestStrangerAlert; }
export function setStrangerAlert(v: StrangerAlertSummary): void { latestStrangerAlert = v; }

export function voiceNamesAround(now = Date.now()): Map<number, ClusterName> {
  const res = new Map<number, ClusterName>();
  if (!voiceNamesOn()) return res;
  const cands = voiceCandidates();
  if (cands.length < 2 && !cands.some((p) => p.phone?.length)) return res;
  const fromMs = now - NAMES_WINDOW_MS;
  const toMs = now + 60_000;
  const all = heardUtts(fromMs, toMs).slice(-MAX_UTTS);
  const recent: typeof all = [];
  for (const u of all) {
    if (ownerSays(u.vp, cands)) res.set(u.at, { label: "主人", owner: true, score: 1, how: "all", single: true });
    else recent.push(u);
  }
  const bg = backgroundOf(all.map((u) => u.vp));
  const clusters = clusterVoices(recent.map((u) => u.vp)).map((c) => ({ ...c, centered: centerOn(c.centroid, bg) }));
  const named = nameClusters(clusters, cands);
  named.forEach((n, k) => { if (n && !n.noise) for (const i of clusters[k].members) res.set(recent[i].at, n); });
  const audioOk = new Set(phoneRecordingsIn(fromMs, toMs).filter((r) => !r.audioGone).map((r) => r.id));
  let sCount = 0, sTotal = 0, sTop = 0;
  for (let k = 0; k < clusters.length; k++) {
    const sz = clusters[k].members.length;
    if (sz < STRANGER_ALERT_MIN || named[k]) continue;
    if (!clusters[k].members.some((i) => audioOk.has(recent[i].clip))) continue;
    sCount++; sTotal += sz;
    if (sz > sTop) sTop = sz;
  }
  latestStrangerAlert = { count: sCount, totalUtts: sTotal, topSize: sTop };
  return res;
}

export function labelPieces(w: readonly Piece[], names: ReadonlyMap<number, ClusterName>): Piece[] {
  return w.map((p) => {
    const n = names.get(p.atMs);
    if (!n || p.self) return p;
    if (n.owner) return n.single ? { ...p, self: true } : { ...p, likeSelf: true };
    return { ...p, who: n.label };
  });
}

export function namesSummary(names: ReadonlyMap<number, ClusterName>): string {
  const by = new Map<string, number>();
  for (const n of names.values()) { const l = n.owner && !n.single ? "整簇像主人（不算他说的）" : n.label; by.set(l, (by.get(l) ?? 0) + 1); }
  return [...by].sort((a, b) => b[1] - a[1]).map(([l, c]) => `${l} ${c} 句`).join("、");
}

const MEMO_MS = 3 * 60_000;
let memo: { at: number; names: Map<number, ClusterName> } | null = null;
export function resetVoiceNamesMemo(): void { memo = null; }

export async function heardUttsAsync(fromMs: number, toMs: number): Promise<HeardUtt[]> {
  const clips = phoneRecordingsIn(fromMs, toMs).filter((r) => r.state === "done");
  if (cache.size > clips.length + 100 || cache.size > 1500) {
    const liveIds = new Set(clips.map((r) => r.id));
    for (const id of cache.keys()) if (!liveIds.has(id)) cache.delete(id);
  }
  const out: HeardUtt[] = [];
  let sliceStart = Date.now();
  for (let i = 0; i < clips.length; i++) {
    const r = clips[i];
    if (!cache.has(r.id)) cache.set(r.id, transcriptVoiceprints(r.id).map((u) => ({ at: u.at, vp: u.vp, clip: r.id, from: u.from, to: u.to, text: u.text })));
    out.push(...cache.get(r.id)!);
    if ((i & 7) === 7 && Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

export async function voiceNamesAroundAsync(now = Date.now()): Promise<Map<number, ClusterName>> {
  const res = new Map<number, ClusterName>();
  if (!voiceNamesOn()) return res;
  const cands = voiceCandidates();
  if (cands.length < 2 && !cands.some((p) => p.phone?.length)) return res;
  const fromMs = now - NAMES_WINDOW_MS;
  const toMs = now + 60_000;
  const all = (await heardUttsAsync(fromMs, toMs)).slice(-MAX_UTTS);
  const recent: typeof all = [];
  let sliceStart = Date.now();
  for (let i = 0; i < all.length; i++) {
    const u = all[i];
    if (ownerSays(u.vp, cands)) res.set(u.at, { label: "主人", owner: true, score: 1, how: "all", single: true });
    else recent.push(u);
    if ((i & 127) === 127 && Date.now() - sliceStart >= 12) {
      await yieldEventLoop();
      sliceStart = Date.now();
    }
  }
  const bg = backgroundOf(all.map((u) => u.vp));
  await yieldEventLoop();
  const rawClusters = await clusterVoicesAsync(recent.map((u) => u.vp));
  const clusters = rawClusters.map((c) => ({ ...c, centered: centerOn(c.centroid, bg) }));
  const named = nameClusters(clusters, cands);
  named.forEach((n, k) => { if (n && !n.noise) for (const i of clusters[k].members) res.set(recent[i].at, n); });
  const audioOk = new Set(phoneRecordingsIn(fromMs, toMs).filter((r) => !r.audioGone).map((r) => r.id));
  let sCount = 0, sTotal = 0, sTop = 0;
  for (let k = 0; k < clusters.length; k++) {
    const sz = clusters[k].members.length;
    if (sz < STRANGER_ALERT_MIN || named[k]) continue;
    if (!clusters[k].members.some((i) => audioOk.has(recent[i].clip))) continue;
    sCount++; sTotal += sz;
    if (sz > sTop) sTop = sz;
  }
  latestStrangerAlert = { count: sCount, totalUtts: sTotal, topSize: sTop };
  return res;
}

export async function voiceNamesSafeAsync(now = Date.now()): Promise<Map<number, ClusterName>> {
  if (memo && now >= memo.at && now - memo.at < MEMO_MS) return memo.names;
  try {
    const names = await voiceNamesAroundAsync(now);
    memo = { at: now, names };
    return names;
  } catch (e) {
    console.warn("[手机·认人] 这次没认成（不影响整理）：", e instanceof Error ? e.message : e);
    return new Map();
  }
}

export function voiceNamesSafe(now = Date.now()): Map<number, ClusterName> {
  if (memo && now >= memo.at && now - memo.at < MEMO_MS) return memo.names;
  try { memo = { at: now, names: voiceNamesAround(now) }; return memo.names; } catch (e) {
    console.warn("[手机·认人] 这次没认成（不影响整理）：", e instanceof Error ? e.message : e);
    return new Map();
  }
}

