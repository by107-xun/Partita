import type { JudgeChat } from "./judge/JudgeChat";
import { CARD_RENEW_AT, chatRhythm, draftCard, exchangesWith, extractFrequentTopics, groupExchanges, guessRelation, isRelKind, mergeTopics, mixedLines, ownerSays, ownerStyleSamples, peerQuirks, rhythmLines, scrubToneItems, SELF, talkOf, toneFollowup, type CardSectionOut, type RelKind } from "./chatCard";
import { makeSlotJudge } from "./llm";
import { circlesOf, isCircleGuess } from "./peopleCircles";
import { noteLink, parseLinks, personByExactName } from "./personLinks";
import { httpDashClient } from "./wechat/dashClient";
import { wechatConfig, wechatOn } from "./wechat/source";
import { listFacts } from "./memory";
import { peopleDb } from "./people";
import { isPersonWxid, ownerWechatIds, personDetail, type PersonDetail } from "./peopleGraph";
import { privacyOn } from "./privacy";
import { addShared, chunksOf, digChunk, listShared, mergeShared, type SharedMemory } from "./sharedMemories";
import { WX_TYPE, type PullClient, type WxMessage } from "./wechat/pullClient";

export interface PersonRelation { kind: RelKind; source: "owner" | "guess"; confirmed: boolean; quote: string; at: string }

export function relationOf(id: number): PersonRelation | null {
  const r = peopleDb()?.prepare("select kind, source, confirmed, quote, at from person_relation where person_id = ?").get(id) as
    { kind: string; source: string; confirmed: number; quote: string; at: string } | undefined;
  if (!r || !isRelKind(r.kind)) return null;
  return { kind: r.kind, source: r.source === "owner" ? "owner" : "guess", confirmed: r.confirmed === 1, quote: r.quote, at: r.at };
}

export function setRelation(id: number, kind: string | null): boolean {
  const db = peopleDb();
  if (!db || !id) return false;
  if (kind === null || kind === "") { db.prepare("delete from person_relation where person_id = ?").run(id); return true; }
  if (!isRelKind(kind)) return false;
  db.prepare(`insert into person_relation (person_id, kind, source, confirmed, quote, at) values (?, ?, 'owner', 1, '', ?)
    on conflict(person_id) do update set kind = excluded.kind, source = 'owner', confirmed = 1, quote = '', at = excluded.at`).run(id, kind, new Date().toISOString());
  db.prepare("delete from chat_cards where person_id = ? and kind != ?").run(id, kind);
  return true;
}

export function noteGuess(id: number, g: { kind: RelKind; quote: string }): void {
  peopleDb()?.prepare(`insert into person_relation (person_id, kind, source, confirmed, quote, at) values (?, ?, 'guess', 0, ?, ?)
    on conflict(person_id) do update set kind = excluded.kind, quote = excluded.quote, at = excluded.at where person_relation.source = 'guess'`)
    .run(id, g.kind, g.quote, new Date().toISOString());
}

export interface ChatCardOut {
  kind: RelKind;
  byGuess: boolean;
  madeAt: string;
  rhythm: string[];
  topics?: string[];
  sections: CardSectionOut[];
}

export function savedCard(id: number): ChatCardOut | null {
  const r = peopleDb()?.prepare("select kind, body, made_at from chat_cards where person_id = ?").get(id) as { kind: string; body: string; made_at: string } | undefined;
  if (!r || !isRelKind(r.kind)) return null;
  try {
    const b = JSON.parse(r.body) as { rhythm?: string[]; sections?: CardSectionOut[]; topics?: unknown };
    const rel = relationOf(id);
    const topics = Array.isArray(b.topics) ? b.topics.map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 12) : [];
    return {
      kind: r.kind,
      byGuess: !rel || rel.source === "guess" && !rel.confirmed,
      madeAt: r.made_at,
      rhythm: Array.isArray(b.rhythm) ? b.rhythm : [],
      ...(topics.length ? { topics } : {}),
      sections: Array.isArray(b.sections) ? b.sections : [],
    };
  } catch { return null; }
}

export function cardTopicsOf(id: number): string[] {
  return savedCard(id)?.topics ?? [];
}

export type CardStatus = "ready" | "private" | "no_chat" | "too_few" | "error";

export async function fetchPrivate(p: PersonDetail, client: PullClient | null, now: number, days = 120, limit = 400): Promise<{ msgs: WxMessage[] } | { status: CardStatus; note: string }> {
  const wxids = p.wechatIds.filter((w) => isPersonWxid(w) && !/^\d+$/.test(w));
  if (!wxids.length || !client) return { status: "no_chat", note: client ? "这人没有能读的私聊（只在群里见过）" : "微信那边没开" };
  let lastErr = "";
  for (const wxid of wxids) {
    try { const msgs = (await client.messages(wxid, Math.floor(now / 1000) - days * 86400, limit)).messages; if (msgs.length) return { msgs }; }
    catch (e) { lastErr = e instanceof Error ? e.message : String(e); }
  }
  if (lastErr && !lastErr.includes("404")) return { status: "error", note: `私聊没取到：${lastErr}` };
  return { status: "no_chat", note: "解好的微信库里没有跟他的私聊" };
}

export async function fetchGroupExchanges(p: PersonDetail, client: PullClient | null, now: number, days = 60, groupsMax = 3): Promise<{ name: string; msgs: WxMessage[] }[]> {
  const db = peopleDb();
  if (!client || !db) return [];
  const gs = db.prepare(`select r.scope id, g.name, sum(case r.kind when 'exchanged' then r.count * 10 when 'replied' then r.count * 5 else r.count end) w
    from relations r join chat_groups g on g.id = r.scope
    where r.a_id = ? and r.b_id = 0 and r.kind in ('exchanged', 'replied', 'in_group') group by r.scope order by w desc limit ?`).all(p.id, groupsMax) as { id: string; name: string }[];
  const owner = ownerWechatIds();
  const mine = new Set(p.wechatIds), nicks = new Set([p.label, ...p.nicks.map((x) => x.nick)]);
  const out: { name: string; msgs: WxMessage[] }[] = [];
  for (const g of gs) {
    try {
      const msgs = (await client.messages(g.id, Math.floor(now / 1000) - days * 86400, 1000)).messages;
      const got = exchangesWith(groupExchanges(msgs, (w) => owner.has(w)), (w, name) => (w ? mine.has(w) : nicks.has(name)));
      if (got.length) out.push({ name: g.name, msgs: got });
    } catch {  }
  }
  return out;
}

export async function backfillCardCounts(client: PullClient, now: number, write: boolean, days = 120): Promise<{ id: number; label: string; hasCard: boolean; private: number; group: number }[]> {
  const db = peopleDb();
  if (!db || privacyOn()) return [];
  const sinceOf = new Map<number, number>();
  const people = db.prepare(`select distinct i.person_id id from identities i join people p on p.id = i.person_id where i.kind = 'wechat' and p.is_owner = 0`).all() as { id: number }[];
  for (const { id } of people) {
    const c = db.prepare("select made_at from chat_cards where person_id = ?").get(id) as { made_at: string } | undefined;
    sinceOf.set(id, Math.floor((c ? Date.parse(c.made_at) : now - days * 86400_000) / 1000));
  }
  const out = new Map<number, { id: number; label: string; hasCard: boolean; private: number; group: number }>();
  for (const { id } of people) {
    const p = personDetail(id);
    if (!p) continue;
    const got = await fetchPrivate(p, client, now, days, 2000);
    const since = sinceOf.get(id)!;
    const priv = "msgs" in got ? talkOf(got.msgs).filter((m) => m.ts > since).length : 0;
    out.set(id, { id, label: p.label, hasCard: !!db.prepare("select 1 from chat_cards where person_id = ?").get(id), private: priv, group: 0 });
  }
  const owner = ownerWechatIds();
  const byWxid = new Map((db.prepare("select key, person_id from identities where kind = 'wechat'").all() as { key: string; person_id: number }[]).map((r) => [r.key, r.person_id]));
  for (const g of db.prepare("select id from chat_groups").all() as { id: string }[]) {
    let msgs: WxMessage[] = [];
    try { msgs = (await client.messages(g.id, Math.floor(now / 1000) - days * 86400, 2000)).messages; } catch { continue; }
    const nick = new Map((db.prepare("select key, display, person_id from identities where kind = 'wechat_nick' and key like ?").all(`${g.id} %`) as { display: string; person_id: number }[]).map((r) => [r.display, r.person_id]));
    const per = new Map<number, Set<WxMessage>>();
    for (const e of groupExchanges(msgs, (w) => owner.has(w))) {
      const pid = e.other ? byWxid.get(e.other) : nick.get(e.otherName);
      if (!pid || !out.has(pid)) continue;
      const s = per.get(pid) ?? new Set<WxMessage>();
      for (const m of e.msgs) if (m.ts > sinceOf.get(pid)!) s.add(m);
      per.set(pid, s);
    }
    for (const [pid, s] of per) out.get(pid)!.group += s.size;
  }
  const rows = [...out.values()];
  if (write) {
    const set = db.prepare("insert into card_new (person_id, n) values (?, ?) on conflict(person_id) do update set n = excluded.n");
    db.transaction(() => { for (const r of rows) set.run(r.id, r.private + r.group); })();
  }
  return rows;
}

export function cardsDue(): number[] {
  return (peopleDb()?.prepare("select person_id from card_new where n >= ?").all(CARD_RENEW_AT) as { person_id: number }[] | undefined ?? []).map((r) => r.person_id);
}

export async function makeChatCard(id: number, deps: { client: PullClient | null; chat: JudgeChat; now?: number }): Promise<{ status: CardStatus; card?: ChatCardOut; note?: string }> {
  if (privacyOn()) return { status: "private", note: "隐私模式开着，不读聊天" };
  const p = personDetail(id);
  if (!p) return { status: "error", note: "人物库里没有这个人" };
  const now = deps.now ?? Date.now();
  const got = await fetchPrivate(p, deps.client, now);
  const msgs = "msgs" in got ? got.msgs : [];
  const groups = await fetchGroupExchanges(p, deps.client, now);
  if (!msgs.length && !groups.length) return "msgs" in got ? { status: "too_few", note: "私聊和群里都没聊什么" } : got;
  const lines = mixedLines(msgs, groups);
  if (lines.length < 5) return { status: "too_few", note: `最近私聊加群里一来一回只有 ${lines.length} 句，看不出什么` };
  const tags = p.tags.map((t) => t.tag);
  let rel = relationOf(id);
  if (!rel || isCircleGuess(rel)) {
    const g = await guessRelation(deps.chat, p.label, tags, lines, circlesOf(id));
    if (g) { noteGuess(id, g); rel = relationOf(id); console.log(`[要点卡] 猜：「${p.label}」是${g.kind}${g.quote ? `（凭「${g.quote.slice(0, 20)}」）` : ""}`); }
  }
  const kind: RelKind = rel?.kind ?? "其他";
  const rhythm = chatRhythm(msgs, Math.floor(now / 1000));
  const rLines = rhythm ? rhythmLines(rhythm, Math.floor(now / 1000)) : [];
  const ownerLikes = listFacts().filter((f) => f.category === "喜好").map((f) => f.content.trim()).filter(Boolean).slice(0, 12);
  const allMsgs = [...msgs, ...groups.flatMap((g) => g.msgs)];
  const prev = savedCard(id);
  const prevTone = prev ? scrubToneItems(prev.sections.find((s) => s.key === "tone")?.items ?? [], allMsgs, { requireOwn: true }).map((i) => i.text) : [];
  const followup = prev && prevTone.length ? toneFollowup(prevTone, Math.floor(Date.parse(prev.madeAt) / 1000), msgs) : "";
  const drafted = await draftCard(deps.chat, { kind, label: p.label, tags, rhythm: rLines, ownerLikes, lines, msgs: allMsgs, ...(followup ? { followup } : {}) });
  if (!drafted) return { status: "error", note: "模型没出成卡（这次算了，再点一次试试）" };
  const { sections } = drafted;
  const sh = addShared(id, drafted.shared);
  if (sh.added || sh.merged) console.log(`[共同记忆] 「${p.label}」出卡时顺带：新增 ${sh.added} 条、并入 ${sh.merged} 条`);
  const codeTopics = extractFrequentTopics([...msgs, ...groups.flatMap((g) => g.msgs)], 10);
  const topics = mergeTopics(drafted.topics, codeTopics, 12);
  const resolve = (name: string) => (name === SELF ? id : personByExactName(name));
  for (const l of parseLinks(drafted.links, lines.join("\n"), resolve)) {
    if (noteLink(l.a, l.b, l.rel, l.quote, now)) console.log(`[要点卡] 猜：#${l.a} 是「${p.label}」的${l.rel}`);
  }
  const madeAt = new Date(now).toISOString();
  peopleDb()?.prepare(`insert into chat_cards (person_id, kind, body, made_at) values (?, ?, ?, ?)
    on conflict(person_id) do update set kind = excluded.kind, body = excluded.body, made_at = excluded.made_at`)
    .run(id, kind, JSON.stringify({ rhythm: rLines, sections, ...(topics.length ? { topics } : {}) }), madeAt);
  peopleDb()?.prepare("delete from card_new where person_id = ?").run(id);
  console.log(`[要点卡] 「${p.label}」按「${kind}」出了一张（${sections.reduce((n, s) => n + s.items.length, 0)} 条${topics.length ? ` · 高频词 ${topics.length} 个` : ""}；材料：私聊 ${msgs.length} 句${groups.length ? ` + ${groups.length} 个群里一来一回 ${groups.reduce((n, g) => n + g.msgs.length, 0)} 句` : ""}）`);
  return { status: "ready", card: { kind, byGuess: !rel || rel.source === "guess" && !rel.confirmed, madeAt, rhythm: rLines, ...(topics.length ? { topics } : {}), sections } };
}

const DIG_CHUNK = 150;
const DIG_MAX_CHUNKS = 14;
const digging = new Set<number>();

export type DigStatus = "ready" | "busy" | "private" | "no_chat" | "too_few" | "error";

export async function digSharedMemories(id: number, deps: { client: PullClient | null; chat: JudgeChat; now?: number; onProgress?: (done: number, total: number) => void }): Promise<{ status: DigStatus; items: SharedMemory[]; added?: number; merged?: number; note?: string }> {
  if (privacyOn()) return { status: "private", items: [], note: "隐私模式开着，不读聊天" };
  if (digging.has(id)) return { status: "busy", items: listShared(id), note: "正在挖，等这趟挖完" };
  const p = personDetail(id);
  if (!p) return { status: "error", items: [], note: "人物库里没有这个人" };
  digging.add(id);
  try {
    const now = deps.now ?? Date.now();
    const got = await fetchPrivate(p, deps.client, now, 3650, 2000);
    if (!("msgs" in got)) return { status: got.status === "no_chat" ? "no_chat" : "error", items: listShared(id), note: got.note };
    const texts = talkOf(got.msgs).filter((m) => m.type === WX_TYPE.TEXT && m.content.trim().length >= 2);
    if (texts.length < 20) return { status: "too_few", items: listShared(id), note: `私聊文字只有 ${texts.length} 句，挖不出什么` };
    const chunks = chunksOf(texts, DIG_CHUNK, DIG_MAX_CHUNKS);
    let found: SharedMemory[] = [];
    for (let i = 0; i < chunks.length; i++) {
      if (privacyOn()) break;
      found = mergeShared(found, await digChunk(deps.chat, p.label, chunks[i], now)).items;
      deps.onProgress?.(i + 1, chunks.length);
    }
    const r = addShared(id, found);
    console.log(`[共同记忆] 深挖「${p.label}」：读了 ${texts.length} 句（${chunks.length} 段），新增 ${r.added} 条、并入 ${r.merged} 条`);
    return { status: "ready", items: listShared(id), added: r.added, merged: r.merged };
  } catch (e) {
    return { status: "error", items: listShared(id), note: e instanceof Error ? e.message : String(e) };
  } finally { digging.delete(id); }
}

export function liveCardDeps(): { client: PullClient | null; chat: JudgeChat } {
  const cfg = wechatOn() ? wechatConfig() : null;
  return { client: cfg ? httpDashClient(cfg.dashboardUrl, cfg.token) : null, chat: makeSlotJudge("social_todo") };
}

export async function ownerLinesTo(id: number, client: PullClient | null, n = 6): Promise<string[]> {
  if (privacyOn() || !client) return [];
  const p = personDetail(id);
  if (!p) return [];
  const got = await Promise.race([
    fetchPrivate(p, client, Date.now(), 30, 200),
    new Promise<null>((r) => setTimeout(() => r(null), 4000)),
  ]).catch(() => null);
  return got && "msgs" in got ? ownerSays(got.msgs, n) : [];
}

export async function ownerDraftStyle(id: number, client: PullClient | null, n = 12): Promise<{ said: string[]; tone: string[]; quirks: string[] }> {
  const rawTone = savedCard(id)?.sections.find((s) => s.key === "tone")?.items ?? [];
  if (privacyOn() || !client) return { said: [], tone: [], quirks: [] };
  const p = personDetail(id);
  if (!p) return { said: [], tone: [], quirks: [] };
  const got = await Promise.race([
    fetchPrivate(p, client, Date.now(), 30, 200),
    new Promise<null>((r) => setTimeout(() => r(null), 4000)),
  ]).catch(() => null);
  const msgs = got && "msgs" in got ? got.msgs : [];
  if (!msgs.length) return { said: [], tone: [], quirks: [] };
  return {
    said: ownerStyleSamples(msgs, n),
    tone: scrubToneItems(rawTone, msgs, { requireOwn: true }).map((i) => i.text),
    quirks: peerQuirks(msgs),
  };
}
