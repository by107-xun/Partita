import fs from "node:fs";
import { CHAT_MODEL, dchat } from "../llm";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { overlap } from "../observed/revise";
import { hitsForPrompt, searchEnabled, webSearch } from "../search";
import { getAppTimeZone } from "../timezone";

export const PREFETCH_DAILY_CAP = 20;
export const PREPARED_KEEP_MS = 3 * 86_400_000;
const KEEP_ITEMS = 200;

export type PreparedKind = "实时答题" | "别人问你" | "盯着的事" | "学校公告" | "留意到的" | "规律提醒" | "顺手查的";
export interface PreparedAnswer { id: string; kind: PreparedKind; q: string; answer: string; from: string; at: number }

interface PreparedFile { items: PreparedAnswer[]; spent: Record<string, number> }

export function worthKeeping(kind: PreparedKind, answer: string): boolean { return kind !== "顺手查的" || !answer.startsWith("没查到"); }

export function prefetchAllowed(): boolean { return !privacyOn() && searchEnabled(); }

export function prefetchOn(): boolean {
  return process.env.PARTITA_PREFETCH === "1" && !privacyOn() && searchEnabled();
}

const RHETORICAL = /^(对不对|是不是|对吧|是吧|好不好|行不行|可以吗|懂了吗|听懂了吗|明白吗|明白了吗|清楚了吗|会了吗|有没有问题|还有问题吗|有问题吗|有没有人|谁来|谁知道|大家知道吗|知道吗|看到了吗|听到了吗|记下来了吗|跟上了吗)[？?。！!]*$/;

export function rhetorical(q: string): boolean {
  const t = q.replace(/\s+/g, "").replace(/^(那|好|嗯|那么|所以|同学们|大家)[，,]?/, "");
  return t.length < 6 || RHETORICAL.test(t) || (/(对不对|对吧|是吧|懂了吗|明白吗)[？?]?$/.test(t) && t.length < 12);
}

const dayOf = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: getAppTimeZone() });

export function underCap(spent: Readonly<Record<string, number>>, now: number): boolean {
  return (spent[dayOf(now)] ?? 0) < PREFETCH_DAILY_CAP;
}

export const SAME_Q_MS = 30 * 60_000;
export function sameQuestion(a: string, b: string): boolean {
  return a === b || overlap(a, b) >= 0.6;
}

const file = () => dataPath("prepared.json");
let cache: PreparedFile | null = null;
let persist = true;

function load(): PreparedFile {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as PreparedFile;
    cache = { items: Array.isArray(j.items) ? j.items : [], spent: j.spent && typeof j.spent === "object" ? j.spent : {} };
  } catch { cache = { items: [], spent: {} }; }
  return cache;
}
function save(): void {
  if (!persist || !cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache, null, 1), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[备好的答案] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

type OnPrepared = (a: PreparedAnswer) => void;
let onPrepared: OnPrepared | null = null;
export function setOnPrepared(fn: OnPrepared | null): void { onPrepared = fn; }

export function preparedAnswers(now = Date.now()): PreparedAnswer[] {
  return load().items.filter((a) => now - a.at < PREPARED_KEEP_MS).sort((a, b) => b.at - a.at);
}

export function dismissPrepared(id: string): boolean {
  const f = load();
  const n = f.items.length;
  f.items = f.items.filter((a) => a.id !== id);
  if (f.items.length === n) return false;
  save();
  return true;
}

export function addPrepared(a: Omit<PreparedAnswer, "id">): PreparedAnswer {
  const f = load();
  const item: PreparedAnswer = { ...a, id: `prep:${a.at}:${f.items.length}` };
  f.items = [...f.items.filter((x) => a.at - x.at < PREPARED_KEEP_MS), item].slice(-KEEP_ITEMS);
  save();
  try { onPrepared?.(item); } catch {  }
  return item;
}

export function takePrefetchQuota(now = Date.now(), force = false): boolean {
  if (!(force ? prefetchAllowed() : prefetchOn())) return false;
  const f = load();
  if (!underCap(f.spent, now)) { console.log(`[备好的答案] 今天已经查满 ${PREFETCH_DAILY_CAP} 次，不查了`); return false; }
  const d = dayOf(now);
  f.spent = { [d]: (f.spent[d] ?? 0) + 1 };
  save();
  return true;
}

export async function answerNow(q: string, from: string, kind: PreparedKind, now = Date.now(), force = false): Promise<PreparedAnswer | null> {
  if (!(force ? prefetchAllowed() : prefetchOn())) return null;
  const dup = [...inflight, ...load().items.filter((a) => now - a.at < SAME_Q_MS).map((a) => a.q)].find((x) => sameQuestion(x, q));
  if (dup || !takePrefetchQuota(now, force)) return null;
  inflight.add(q);
  try { return await lookUp(q, from, kind, now); } finally { inflight.delete(q); }
}
const inflight = new Set<string>();

async function lookUp(q: string, from: string, kind: PreparedKind, now: number): Promise<PreparedAnswer | null> {
  try {
    const hits = await webSearch(q, 5, q);
    let answer = "没查到确定的答案。";
    if (hits.length) {
      const r = await dchat({
        model: CHAT_MODEL, temperature: 0.2, max_tokens: 160,
        messages: [{ role: "user", content: `${from}里刚有人问：「${q}」
下面是网上搜到的。用一两句话直接给出答案，要在手机上一眼看完（60 字以内）。
搜到的内容对不上这个问题、或者说法互相矛盾 → 只回「没查到确定的答案」。不许凭自己印象补，不许编。
${hitsForPrompt(hits)}` }],
      });
      const t = String(r.choices?.[0]?.message?.content ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
      if (t) answer = t;
    }
    console.log(`[备好的答案] ${from}里有人问「${q}」→ 查好了（命中 ${hits.length} 条）：${answer}`);
    if (!worthKeeping(kind, answer)) return null;
    return addPrepared({ kind, q, answer, from, at: now });
  } catch (e) {
    console.warn("[备好的答案] 查的时候出错了（这条就算了）：", e instanceof Error ? e.message : e);
    return null;
  }
}

export function resetPreparedForTest(f: PreparedFile = { items: [], spent: {} }): void { cache = { items: [...f.items], spent: { ...f.spent } }; persist = false; }
