import { cloudJudge } from "../llm";
import type { JudgeChat } from "../judge/JudgeChat";
import { privacyOn } from "../privacy";
import { pendingOffers, resolveOfferItem } from "../screenrec/offers";
import { closeTodo, openTodos, reopenedByOwner } from "../todos";
import { fromNote } from "../todoSame";
import { logProof } from "../tickets/proofs";
import { emitAutoClosedBubble } from "./chatFollowup";
import type { PullClient, WxMessage, WxSession } from "../wechat/pullClient";
import { getAppTimeZone } from "../timezone";
import { parseChatSource } from "../channels/protocol";

const NEW_GROUP_WITHIN_S = 48 * 3600;
const SLACK_S = 600;
const OLD_LOOKBACK_S = 7 * 86400;
const DEEP_LIMIT = 2000;
const KEEP_CHECKING_MS = 3 * 86400_000;
const RECHECK_MS = 6 * 3600_000;

const PULL_WORD = /拉(?!黑)[^，。,.！？!?\s]{0,8}群|建[^，。,.！？!?\s]{0,8}群/;
const flat = (s: string) => s.replace(/[\s，。,.！？!?、：:「」“”"'（）()]/g, "");

export function isPullGroupTask(what: string, quote: string): boolean {
  return PULL_WORD.test(`${what} ${quote}`.replace(/拉不拉群|建不建群/g, ""));
}

export function privatePerson(from: string): { full: string; who: string } | null {
  const parsed = parseChatSource(from);
  if (!parsed || parsed.conversationType !== "dm") return null;
  const full = parsed.label;
  const who = full.split(/[-—_（(\s]/)[0].replace(/[\d.]+$/, "");
  return who.length >= 2 ? { full, who } : null;
}

export function looksDefaultName(name: string): boolean {
  return /[、,，]/.test(name) || /^群聊/.test(name);
}

export const GROUP_NAME_SYS = `判断一个微信群的群名，跟「他要拉的这个群」是不是同一回事。
群名常常很随意，要看意思不看字面：要拉的是约吃饭的群，群名叫「开饭」「干饭小队」都算有关；群名说的是另一件事（考试资料、某门课、别的活动）就无关。
只回 YES 或 NO。拿不准回 NO。`;

export function groupNameRelevant(raw: string): boolean {
  return raw.toUpperCase().includes("YES");
}

export interface PullCheck {
  from: string;
  what: string;
  quote: string;
  atMs: number;
}
export interface PulledGroup { name: string; firstAtMs: number }

const said = (m: WxMessage, p: { full: string; who: string }) => !m.self && (m.name === p.full || m.name.includes(p.who));

async function askedAt(client: PullClient, sessions: readonly WxSession[], c: PullCheck, p: { full: string }): Promise<number> {
  const fallback = Math.floor(c.atMs / 1000) - 86400;
  const s = sessions.find((x) => !x.isGroup && x.name === p.full);
  const q = flat(c.quote);
  if (!s || q.length < 2) return fallback;
  const { messages } = await client.messages(s.id, Math.floor(c.atMs / 1000) - 3 * 86400, DEEP_LIMIT);
  return messages.find((m) => flat(m.content).includes(q))?.ts ?? fallback;
}

export async function findPulledGroup(client: PullClient, chat: JudgeChat, c: PullCheck, opts: { scanLimit?: number; now?: number } = {}): Promise<PulledGroup | null> {
  const p = privatePerson(c.from);
  if (!p || !isPullGroupTask(c.what, c.quote)) return null;
  const sessions = await client.sessions();
  const asked = await askedAt(client, sessions, c, p);
  const lo = asked - SLACK_S, hi = asked + NEW_GROUP_WITHIN_S;
  for (const g of sessions.filter((s) => s.isGroup)) {
    const { messages } = await client.messages(g.id, lo, opts.scanLimit ?? 400).catch(() => ({ messages: [] as WxMessage[] }));
    const inWindow = messages.filter((m) => m.ts <= hi);
    if (!inWindow.length) continue;
    if (looksDefaultName(g.name) && !g.name.includes(p.who) && !inWindow.some((m) => said(m, p))) continue;
    const deep = (await client.messages(g.id, lo - OLD_LOOKBACK_S, DEEP_LIMIT).catch(() => ({ messages: [] as WxMessage[] }))).messages;
    if (!deep.length || deep.length >= DEEP_LIMIT || deep[0].ts <= lo) continue;
    if (!looksDefaultName(g.name)) {
      const raw = await chat({ system: GROUP_NAME_SYS, user: `要拉的群：${c.what}\n对方的话：${c.quote}\n群名：${g.name}`, maxTokens: 4, temperature: 0 }).catch(() => "");
      if (!groupNameRelevant(raw)) { console.log(`[拉群] 「${g.name}」是新群，但群名看着不是这件事，不算`); continue; }
    }
    return { name: g.name, firstAtMs: deep[0].ts * 1000 };
  }
  return null;
}

const on = (): boolean => process.env.PARTITA_GROUP_PULLED !== "0";

export async function pulledGroupBeforeAsk(client: PullClient | null, c: PullCheck): Promise<string> {
  if (!on() || privacyOn() || !client) return "";
  try { return (await findPulledGroup(client, cloudJudge, c))?.name ?? ""; } catch { return ""; }
}

const lastChecked = new Map<string, number>();
let sweeping = false;

export async function sweepPulledGroups(client: PullClient | null, now = Date.now()): Promise<number> {
  if (!on() || privacyOn() || !client || sweeping) return 0;
  sweeping = true;
  let closed = 0;
  const due = (key: string): boolean => {
    if (now - (lastChecked.get(key) ?? 0) < RECHECK_MS) return false;
    if (lastChecked.size >= 500) {
      for (const [k, t] of lastChecked) if (now - t > KEEP_CHECKING_MS) lastChecked.delete(k);
    }
    lastChecked.set(key, now);
    return true;
  };
  const why = (g: PulledGroup) => `拉了群「${g.name}」（新群，${new Date(g.firstAtMs).toLocaleString("zh-CN", { timeZone: getAppTimeZone(), hour12: false }).slice(0, -3)} 有的第一条）`;
  try {
    for (const t of openTodos(50)) {
      if (reopenedByOwner(t.id)) continue;
      const parsed = fromNote(t.originNote);
      const src = parsed.from ?? "";
      const atMs = Date.parse(t.createdAt);
      const quote = parsed.quote;
      if (!src || now - atMs > KEEP_CHECKING_MS || !isPullGroupTask(t.what, quote) || !privatePerson(src) || !due(`todo:${t.id}`)) continue;
      const g = await findPulledGroup(client, cloudJudge, { from: src, what: t.what, quote, atMs });
      if (g) {
        const reason = why(g);
        logProof(`todo:${t.id}`, { step: "结了", at: now, kind: "原话", line: reason, ref: src });
        closeTodo(t.id, "done", reason);
        emitAutoClosedBubble(t.what, reason);
        closed++;
      }
    }
    for (const o of pendingOffers()) {
      for (let i = o.items.length - 1; i >= 0; i--) {
        const it = o.items[i];
        if (now - it.atMs > KEEP_CHECKING_MS || !isPullGroupTask(it.title, it.text) || !privatePerson(o.source) || !due(`offer:${o.id}:${it.atMs}:${it.title}`)) continue;
        const g = await findPulledGroup(client, cloudJudge, { from: o.source, what: it.title, quote: it.text, atMs: it.atMs });
        if (g && resolveOfferItem(o.id, i, { drop: why(g) })) closed++;
      }
    }
  } catch (e) { console.warn("[拉群] 这轮没查成：", e instanceof Error ? e.message : e); }
  finally { sweeping = false; }
  return closed;
}
