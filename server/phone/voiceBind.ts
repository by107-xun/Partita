import type { PhoneVoiceCluster } from "../../shared/protocol";
import { addPerson, ownerPersonId, peopleDb, peopleForPick, saveNoisePrint, savePhoneVoiceprint } from "../people";
import { phoneRecordingsIn } from "../recordings";
import { beijingDay } from "./mic";
import { backgroundOf, centerOn, clusterVoices, heardUtts, nameClusters, ownerSays, peekStrangerAlert, rankCandidates, resetVoiceNamesMemo, setStrangerAlert, STRANGER_ALERT_MIN, voiceCandidates } from "./voiceNames";
import { appDayKey, appHm } from "../timezone";

export const BIND_MIN = 20;
export { STRANGER_ALERT_MIN };
export const BIND_SHOW = 8;
const SAMPLE_MIN_SEC = 2;
const DAY_MAX = 5000;
const SAMPLE_MAX_SEC = 10;

const unit = (v: ArrayLike<number>): number[] => { const a = Array.from(v); const s = Math.sqrt(a.reduce((t, x) => t + x * x, 0)) || 1; return a.map((x) => x / s); };
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

function fmtRangeNote(fromMs: number, toMs: number): string {
  return `${appDayKey(fromMs).slice(5).replace("-", "/")} ${appHm(fromMs)}–${appHm(toMs)}`;
}

const shown = new Map<string, { centroid: number[]; n: number; note: string }>();

export function summarizeUnlabeledStrangers(
  clusters: readonly { members: readonly number[] }[],
  names: readonly (unknown | null)[],
  hasAudio: readonly boolean[],
  minSize = STRANGER_ALERT_MIN,
): { count: number; totalUtts: number; topSize: number } {
  let count = 0, totalUtts = 0, topSize = 0;
  for (let k = 0; k < clusters.length; k++) {
    const sz = clusters[k].members.length;
    if (sz < minSize || names[k] || !hasAudio[k]) continue;
    count++;
    totalUtts += sz;
    if (sz > topSize) topSize = sz;
  }
  return { count, totalUtts, topSize };
}

export const BIND_LIKELY = 0.3;
export const BIND_SPAN_MS = 6 * 3600_000;

export function orderBindClusters<T extends { size: number; fromMs: number; toMs: number; top: number }>(list: readonly T[]): T[] {
  const tier = (x: T) => (x.top >= BIND_LIKELY ? 0 : x.toMs - x.fromMs <= BIND_SPAN_MS ? 1 : 2);
  return [...list].sort((a, b) => tier(a) - tier(b) || b.size - a.size);
}

export function invalidateStrangerCache(): void {
  setStrangerAlert({ count: 0, totalUtts: 0, topSize: 0 });
}

export function unlabeledStrangersToday(_now = Date.now()): { count: number; totalUtts: number; topSize: number } {
  return peekStrangerAlert();
}

export function voiceClustersOfDay(day: number, now = Date.now()): { clusters: PhoneVoiceCluster[]; more: number; people: { id: number; label: string }[] } {
  const { fromMs, toMs } = beijingDay(day, now);
  const all = heardUtts(fromMs, toMs);
  const step = Math.max(1, Math.ceil(all.length / DAY_MAX));
  const utts = all.filter((_, i) => i % step === 0);
  const cands = voiceCandidates();
  const rest = utts.filter((u) => !ownerSays(u.vp, cands));
  const bg = backgroundOf(utts.map((u) => u.vp));
  const clusters = clusterVoices(rest.map((u) => u.vp)).map((c) => ({ ...c, centered: centerOn(c.centroid, bg) }));
  const names = nameClusters(clusters, cands, BIND_MIN);
  const audioOk = new Set(phoneRecordingsIn(fromMs, toMs).filter((r) => !r.audioGone).map((r) => r.id));
  if (day === 0) {
    const hasAudio = clusters.map((c) => c.members.some((i) => audioOk.has(rest[i].clip)));
    setStrangerAlert(summarizeUnlabeledStrangers(clusters, names, hasAudio, STRANGER_ALERT_MIN));
  }
  const big = orderBindClusters(clusters.map((c, k) => ({ c, k })).filter((x) => x.c.members.length >= BIND_MIN && names[x.k]?.how !== "phone").map((x) => {
    const ats = x.c.members.map((i) => rest[i].at);
    return { ...x, size: x.c.members.length, fromMs: Math.min(...ats), toMs: Math.max(...ats), top: rankCandidates(x.c.centroid, cands, "vecs")[0]?.s ?? 0 };
  }));
  for (const k of [...shown.keys()]) if (k.startsWith(`${day}:`)) shown.delete(k);
  while (shown.size > 64) {
    const oldest = shown.keys().next().value;
    if (!oldest) break;
    shown.delete(oldest);
  }
  const out: PhoneVoiceCluster[] = big.slice(0, BIND_SHOW).map(({ c, k }) => {
    const ms = c.members.map((i) => rest[i]);
    const fromAt = Math.min(...ms.map((u) => u.at));
    const toAt = Math.max(...ms.map((u) => u.at));
    const key = `${day}:${ms[0].at}:${ms.length}`;
    shown.set(key, { centroid: Array.from(c.centered), n: ms.length, note: fmtRangeNote(fromAt, toAt) });
    const len = (u: { from: number; to: number }) => u.to - u.from;
    const fit = (u: { from: number; to: number }) => (len(u) >= 3 && len(u) <= SAMPLE_MAX_SEC ? 1 : 0);
    const near = c.members.map((i) => ({ u: rest[i], s: dot(c.centroid, unit(rest[i].vp)) }))
      .filter((x) => len(x.u) >= SAMPLE_MIN_SEC && audioOk.has(x.u.clip)).sort((a, b) => fit(b.u) - fit(a.u) || b.s - a.s);
    const samples: PhoneVoiceCluster["samples"] = [];
    for (const x of near) {
      if (samples.length >= 3) break;
      if (samples.some((s) => s.clip === x.u.clip) && near.length > 6) continue;
      samples.push({ clip: x.u.clip, from: x.u.from, to: x.u.to, text: x.u.text, at: x.u.at });
    }
    const guess = [...rankCandidates(c.centered, cands.filter((p) => !p.noise), "phone").slice(0, 2), ...rankCandidates(c.centroid, cands, "vecs").slice(0, 3)]
      .filter((g, i, a) => a.findIndex((x) => x.p.label === g.p.label) === i).slice(0, 3)
      .map((g) => ({ label: g.p.label, personId: g.p.owner ? 0 : g.p.id, owner: !!g.p.owner, score: Number(g.s.toFixed(2)) }));
    const n = names[k];
    return {
      key, size: ms.length, fromMs: Math.min(...ms.map((u) => u.at)), toMs: Math.max(...ms.map((u) => u.at)),
      samples, guess, named: n ? `${n.owner ? "你" : n.label}${n.how === "phone" ? "（你点过名的）" : ""}` : "",
    };
  });
  return { clusters: out, more: Math.max(0, big.length - out.length), people: voicePickPeople(cands.filter((p) => p.id > 0).map((p) => p.id)) };
}

export function notAPerson(label: string): boolean {
  return /^某人\d+$/.test(label) || /^(微信团队|文件传输助手|微信支付|服务通知)$/.test(label) || /\d{8,}/.test(label);
}

export function voicePickPeople(withPrint: readonly number[]): { id: number; label: string }[] {
  const db = peopleDb();
  const base = peopleForPick(300).filter((p) => !notAPerson(p.label));
  if (!db) return base;
  const groups = new Set<string>();
  const groupsOf = db.prepare("select distinct scope from relations where kind = 'in_group' and a_id = ? and scope != ''");
  for (const id of withPrint) for (const r of groupsOf.all(id) as { scope: string }[]) groups.add(r.scope);
  const mates = new Set<number>();
  const inGroup = db.prepare("select distinct a_id from relations where kind = 'in_group' and scope = ?");
  for (const g of groups) for (const r of inGroup.all(g) as { a_id: number }[]) mates.add(r.a_id);
  const chats = new Map((db.prepare("select a_id, sum(count) n from relations where kind = 'private_chat' group by a_id").all() as { a_id: number; n: number }[]).map((r) => [r.a_id, r.n]));
  return orderForPick(base, new Set(withPrint), mates, chats);
}

export function orderForPick<T extends { id: number }>(list: readonly T[], withPrint: ReadonlySet<number>, mates: ReadonlySet<number>, chats: ReadonlyMap<number, number>): T[] {
  const tier = (id: number) => (withPrint.has(id) ? 0 : mates.has(id) ? 1 : (chats.get(id) ?? 0) > 0 ? 2 : 3);
  return [...list].sort((a, b) => tier(a.id) - tier(b.id) || (chats.get(b.id) ?? 0) - (chats.get(a.id) ?? 0));
}

export function bindVoiceCluster(key: string, who: { personId?: number; newName?: string; owner?: boolean; noise?: boolean }): string {
  const c = shown.get(key);
  if (!c) return "这一簇过期了，刷新一下再点";
  if (who.noise) {
    if (!saveNoisePrint(Float32Array.from(c.centroid), c.n)) return "没存成（人物库没开 / 隐私模式开着）";
    shown.delete(key);
    resetVoiceNamesMemo();
    invalidateStrangerCache();
    console.log(`[手机·认人] 主人点了一簇是杂音（${c.n} 句）→ 以后像这样的不认人、不再问`);
    return "记下了：这种是杂音";
  }
  const name = (who.newName ?? "").trim().slice(0, 30);
  const pid = who.owner ? ownerPersonId() : who.personId && who.personId > 0 ? who.personId : name ? addPerson(name) : 0;
  if (!pid) return who.owner ? "人物库里还没有你那一行（读过一次微信就有了）" : "没选是谁";
  if (!savePhoneVoiceprint(pid, Float32Array.from(c.centroid), c.n, c.note)) return "没存成（人物库没开 / 隐私模式开着）";
  shown.delete(key);
  resetVoiceNamesMemo();
  invalidateStrangerCache();
  console.log(`[手机·认人] 主人点了一簇声音是谁（${c.n} 句 · ${c.note}）→ 存成手机声纹`);
  return "记下了";
}
