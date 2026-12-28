import { CARD_RENEW_AT, groupExchanges, talkOf } from "./chatCard";
import { WX_TYPE, type WxMessage, type WxSession } from "./wechat/pullClient";
import { expandWechatNickAliases, getPersonProfileCard, listPersonVoiceprints, multiAmbiguousNameSet, ownerWechatAliases, peopleDb, type PersonProfileCardRecord, type PersonVoiceprintsView } from "./people";
export { expandWechatNickAliases, ownerWechatAliases };
import { countLiveVoiceClipsByPerson, deleteLiveVoiceClipsFor, listLiveVoiceClips, recentPersonUtterances } from "./liveVoiceClips";
import { circlesOf } from "./peopleCircles";
import { dropFaces, hasAvatar, hasFace, mergePersonMedia } from "./personFace";
import { privacyOn } from "./privacy";
import { extractCoreChineseName, isSafeHomophoneNameMatch, nickSurname, pinyinKey, sameSounding } from "./nameCandidates";
import { momentsLine, momentsOf } from "./wechat/moments";
import { mergeMomentSources, dropMomentComments } from "./wechat/momentsSources";
const momentsLineFor = (id: number): string => { try { return momentsLine(momentsOf(id)); } catch { return ""; } };
import type { LiveVoiceClipView, PeopleGraphEdge, PeopleGraphNode, PersonCallingView, PersonStatus, PersonUtteranceSample, PersonVisibility } from "../shared/protocol";

const nowIso = () => new Date().toISOString();
const secIso = (sec: number | string | null | undefined): string | null => {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date((n > 1e12 ? n : n * 1000)).toISOString();
};

export interface AddressBookContact {
  wxid: string;
  remark?: string;
  nick_name?: string;
  display_name?: string;
  labels?: string[];
  msg_count?: number;
  last_msg_time?: number | string | null;
  is_group?: boolean;
}

export function isPersonWxid(wxid: string): boolean {
  const w = (wxid || "").trim();
  if (!w || w.endsWith("@chatroom") || w.startsWith("gh_")) return false;
  return !/^(filehelper|fmessage|medianote|floatbottle|newsapp|weixin|qmessage|qqmail|tmessage|weibo|notifymessage|exmail_tool|mphelper|qqfriend|brandsessionholder|brandservicesessionholder|opencustomerservicemsg|notification_messages)$/i.test(w);
}

export function personForWechat(
  wxid: string,
  label: string,
  source: string,
  fromRemark = false,
  seenAt: string = nowIso(),
  opts: { visibility?: PersonVisibility } = {},
): number {
  const db = peopleDb();
  if (!db || privacyOn() || !isPersonWxid(wxid) || isIgnoredWxid(wxid)) return 0;
  const name = (label || "").trim().slice(0, 30) || wxid;
  const hit = db.prepare("select person_id from identities where kind = 'wechat' and key = ?").get(wxid) as { person_id: number } | undefined;
  if (hit) {
    db.prepare("update identities set last_seen = max(last_seen, ?), display = ? where kind = 'wechat' and key = ?").run(seenAt, name, wxid);
    const p = db.prepare("select label_source from people where id = ?").get(hit.person_id) as { label_source: string } | undefined;
    if (p && p.label_source !== "owner" && label.trim()) {
      if (fromRemark) db.prepare("update people set label = ?, label_source = 'wechat_remark' where id = ?").run(name, hit.person_id);
      else if (p.label_source === "auto") db.prepare("update people set label = ? where id = ?").run(name, hit.person_id);
    }
    return hit.person_id;
  }
  const vis: PersonVisibility = opts.visibility ?? (source === "voice_book" ? "background" : "main");
  const r = db.prepare(
    "insert into people (label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count, label_source, status, visibility) values (?, 0, 0, ?, ?, 0, ?, 'active', ?)",
  ).run(name, seenAt, seenAt, fromRemark ? "wechat_remark" : "auto", vis);
  const id = Number(r.lastInsertRowid);
  db.prepare("insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'wechat', ?, ?, ?, ?, ?)")
    .run(id, wxid, name, source, seenAt, seenAt);
  return id;
}

function ownerRow(): number {
  const db = peopleDb()!;
  const r = db.prepare("select id from people where is_owner = 1 limit 1").get() as { id: number } | undefined;
  if (r) return r.id;
  const t = nowIso();
  return Number(db.prepare("insert into people (label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count, label_source) values ('主人', 1, 1, ?, ?, 0, 'owner')").run(t, t).lastInsertRowid);
}

export function noteOwnerWechatAlias(name: string): void {
  const db = peopleDb();
  if (!db || privacyOn()) return;
  const s = String(name || "").trim().slice(0, 40);
  if (s.length < 2 || /^(?:我|主人|wxid_|微信用户)/i.test(s)) return;
  try {
    const owner = ownerRow();
    const exists = db.prepare("select 1 from person_aliases where person_id = ? and alias = ?").get(owner, s);
    if (!exists) {
      db.prepare("insert into person_aliases (person_id, alias, added_at) values (?, ?, ?)").run(owner, s, nowIso());
    }
  } catch {  }
}

export function ownerWechatIds(): Set<string> {
  const db = peopleDb();
  if (!db) return new Set();
  return new Set((db.prepare("select i.key from identities i join people p on p.id = i.person_id where p.is_owner = 1 and i.kind = 'wechat'").all() as { key: string }[]).map((r) => r.key));
}

export function noteOwnerWxid(wxid: string): void {
  const db = peopleDb();
  if (!db || privacyOn() || !isPersonWxid(wxid)) return;
  const hit = db.prepare("select person_id from identities where kind = 'wechat' and key = ?").get(wxid) as { person_id: number } | undefined;
  const owner = ownerRow();
  if (hit?.person_id === owner) return;
  const t = nowIso();
  if (hit) {
    db.transaction(() => {
      db.prepare("update identities set person_id = ? where kind = 'wechat' and key = ?").run(owner, wxid);
      foldIntoOwner(hit.person_id);
    })();
  } else db.prepare("insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'wechat', ?, '主人', 'chat', ?, ?)").run(owner, wxid, t, t);
}

function foldIntoOwner(id: number): void {
  const db = peopleDb()!;
  if (db.prepare("select 1 from identities where person_id = ? and kind = 'wechat'").get(id)) return;
  db.prepare(`insert into relations (a_id, b_id, kind, scope, count, last_at)
    select a_id, 0, kind, scope, count, last_at from relations where b_id = ? and a_id != 0
    on conflict(a_id, b_id, kind, scope) do update set count = count + excluded.count, last_at = max(coalesce(last_at, ''), excluded.last_at)`).run(id);
  db.prepare("delete from relations where a_id = ? or b_id = ?").run(id, id);
  db.prepare("delete from identities where person_id = ?").run(id);
  db.prepare("delete from person_tags where person_id = ?").run(id);
  db.prepare("delete from person_aliases where person_id = ?").run(id);
  db.prepare("delete from people where id = ? and is_owner = 0").run(id);
  console.log(`[人物库] #${id} 其实是主人自己（他的微信号），并回主人`);
}

function dropSystemSenders(): void {
  const db = peopleDb()!;
  const rows = db.prepare(`select p.id from people p where p.is_owner = 0 and p.label_source = 'auto' and p.label = '系统消息'
    and not exists (select 1 from identities i where i.person_id = p.id and i.kind = 'wechat' and i.key glob '*[^0-9]*')`).all() as { id: number }[];
  for (const { id } of rows) {
    db.prepare("delete from relations where a_id = ? or b_id = ?").run(id, id);
    db.prepare("delete from identities where person_id = ?").run(id);
    db.prepare("delete from person_tags where person_id = ?").run(id);
    db.prepare("delete from people where id = ? and is_owner = 0").run(id);
    console.log(`[人物库] #${id}「系统消息」是微信的系统通知，不是人，收掉`);
  }
}

export function ownerWxidFromDbDir(dbDir: string): string {
  const parts = dbDir.replace(/[\\/]+$/, "").split(/[\\/]/);
  const folder = (parts[parts.length - 1] === "db_storage" ? parts[parts.length - 2] : parts[parts.length - 1]) ?? "";
  const wxid = folder.replace(/_[0-9a-z]{4}$/i, "");
  return wxid !== folder && isPersonWxid(wxid) ? wxid : "";
}

function bumpRelation(a: number, b: number, kind: string, scope: string, at: string, by = 1): void {
  const db = peopleDb();
  if (!db || !a) return;
  db.prepare(`insert into relations (a_id, b_id, kind, scope, count, last_at) values (?, ?, ?, ?, ?, ?)
    on conflict(a_id, b_id, kind, scope) do update set count = count + excluded.count, last_at = max(coalesce(last_at, ''), excluded.last_at)`)
    .run(a, b, kind, scope, by, at);
}

function seenPerson(id: number, at: string): void {
  peopleDb()?.prepare("update people set last_heard_at = max(last_heard_at, ?) where id = ?").run(at, id);
}

export function importAddressBook(list: readonly AddressBookContact[]): { people: number; tags: number } {
  const db = peopleDb();
  if (!db || privacyOn()) return { people: 0, tags: 0 };
  let people = 0, tags = 0;
  const run = db.transaction(() => {
    for (const c of list) {
      if (c.is_group || !isPersonWxid(c.wxid) || !(Number(c.msg_count) > 0)) continue;
      const remark = (c.remark || "").trim();
      const last = secIso(c.last_msg_time) ?? nowIso();
      const id = personForWechat(c.wxid, remark || (c.nick_name || "").trim() || (c.display_name || "").trim(), "address_book", !!remark, last);
      if (!id) continue;
      people++;
      db.prepare(`insert into relations (a_id, b_id, kind, scope, count, last_at) values (?, 0, 'private_chat', '', ?, ?)
        on conflict(a_id, b_id, kind, scope) do update set count = excluded.count, last_at = excluded.last_at`).run(id, Number(c.msg_count), last);
      seenPerson(id, last);
      const want = new Set((c.labels ?? []).map((t) => String(t).trim()).filter(Boolean).map((t) => t.slice(0, 20)));
      for (const t of want) {
        const r = db.prepare("insert or ignore into person_tags (person_id, tag, source, confirmed, added_at) values (?, ?, 'wechat_label', 1, ?)").run(id, t, nowIso());
        tags += r.changes;
      }
      const had = db.prepare("select tag from person_tags where person_id = ? and source = 'wechat_label'").all(id) as { tag: string }[];
      for (const h of had) if (!want.has(h.tag)) db.prepare("delete from person_tags where person_id = ? and tag = ? and source = 'wechat_label'").run(id, h.tag);
    }
  });
  try { run(); } catch (e) { console.error("[人物库] 导入通讯录失败：", e); }
  return { people, tags };
}

export function mentionedNames(text: string): string[] {
  const out: string[] = [];
  for (const m of (text || "").matchAll(/@([^\s@ ]{1,20})[\s ]/g)) if (m[1] !== "所有人") out.push(m[1]);
  return out;
}

function personByNick(groupId: string, nick: string): number {
  const db = peopleDb();
  if (!db || !nick) return 0;
  const rows = db.prepare("select distinct person_id from identities where kind = 'wechat_nick' and key like ? and display = ?")
    .all(`${groupId} %`, nick) as { person_id: number }[];
  return rows.length === 1 ? rows[0].person_id : 0;
}

export function recordWechatMessages(session: WxSession, msgs: readonly WxMessage[]): number {
  const db = peopleDb();
  if (!db || privacyOn() || !msgs.length) return 0;
  let n = 0;
  const run = db.transaction(() => {
    for (const m of msgs) {
      if (m.self && isPersonWxid(m.sender)) noteOwnerWxid(m.sender);
      if (m.self && m.name) noteOwnerWechatAlias(m.name);
    }
    const ownerWxids = new Set((db.prepare("select i.key from identities i join people p on p.id = i.person_id where p.is_owner = 1 and i.kind = 'wechat'").all() as { key: string }[]).map((r) => r.key));
    if (session.isGroup) {
      db.prepare("insert into chat_groups (id, name, last_seen) values (?, ?, ?) on conflict(id) do update set name = excluded.name, last_seen = excluded.last_seen")
        .run(session.id, session.name, nowIso());
    }
    dropSystemSenders();
    const privateWxid = !session.isGroup && isPersonWxid(session.id) ? session.id : "";
    for (const m of msgs) {
      if (m.type === WX_TYPE.SYSTEM || m.type === WX_TYPE.RECALL) continue;
      const at = secIso(m.ts) ?? nowIso();
      if (m.self && privateWxid && !ownerWxids.has(privateWxid)) {
        const peerId = personForWechat(privateWxid, session.name || privateWxid, "chat", false, at, { visibility: "main" });
        if (peerId) {
          bumpRelation(peerId, 0, "owner_sent", "", at);
          seenPerson(peerId, at);
          db.prepare("update people set visibility = 'main' where id = ?").run(peerId);
        }
        continue;
      }
      const sender = privateWxid || m.sender;
      if (m.self || ownerWxids.has(sender) || !isPersonWxid(sender)) continue;
      const id = personForWechat(sender, m.name, "chat", false, at);
      if (!id) continue;
      n++;
      seenPerson(id, at);
      if (!session.isGroup) continue;
      if (m.name) {
        db.prepare(`insert into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'wechat_nick', ?, ?, 'chat', ?, ?)
          on conflict(kind, key) do update set display = excluded.display, last_seen = max(last_seen, excluded.last_seen)`)
          .run(id, `${session.id} ${sender}`, m.name.slice(0, 30), at, at);
      }
      bumpRelation(id, 0, "in_group", session.id, at);
      if (m.replyTo) {
        if (m.replyTo.wxid && ownerWxids.has(m.replyTo.wxid) && m.replyTo.name) {
          noteOwnerWechatAlias(m.replyTo.name);
        }
        const to = m.replyTo.wxid
          ? (ownerWxids.has(m.replyTo.wxid) ? 0 : personForWechat(m.replyTo.wxid, m.replyTo.name, "chat", false, at))
          : personByNick(session.id, m.replyTo.name);
        if (to !== id && (to > 0 || (m.replyTo.wxid && ownerWxids.has(m.replyTo.wxid)))) bumpRelation(id, to, "replied", session.id, at);
      }
      for (const nick of mentionedNames(m.content)) {
        const to = personByNick(session.id, nick);
        if (to && to !== id) bumpRelation(id, to, "mentioned", session.id, at);
      }
    }
    countSinceCard(session, msgs, privateWxid, ownerWxids);
  });
  try { run(); } catch (e) { console.error("[人物库] 记微信里的人失败：", e); }
  for (const id of cardDue.splice(0)) { try { onCardDue?.(id); } catch {  } }
  return n;
}

const lastGroupMsg = new Map<string, { m: WxMessage; counted: boolean }>();
const cardDue: number[] = [];
let onCardDue: ((id: number) => void) | null = null;
export function setOnCardDue(fn: ((id: number) => void) | null): void { onCardDue = fn; }
function countSinceCard(session: WxSession, msgs: readonly WxMessage[], privateWxid: string, ownerWxids: ReadonlySet<string>): void {
  const db = peopleDb();
  if (!db) return;
  const bumps = new Map<number, number>();
  if (privateWxid) {
    const row = db.prepare("select person_id from identities where kind = 'wechat' and key = ?").get(privateWxid) as { person_id: number } | undefined;
    const k = talkOf(msgs).length;
    if (row && k) bumps.set(row.person_id, k);
  } else if (session.isGroup) {
    const prev = lastGroupMsg.get(session.id);
    const at = nowIso();
    const per = new Map<number, Set<WxMessage>>();
    for (const e of groupExchanges(prev ? [prev.m, ...msgs] : msgs, (w) => ownerWxids.has(w))) {
      const pid = e.other ? (isPersonWxid(e.other) && !ownerWxids.has(e.other) ? personForWechat(e.other, e.otherName, "chat", false, at) : 0) : personByNick(session.id, e.otherName);
      if (!pid) continue;
      const s = per.get(pid) ?? new Set<WxMessage>();
      for (const m of e.msgs) if (!(prev?.counted && m === prev.m)) s.add(m);
      per.set(pid, s);
    }
    for (const [pid, s] of per) {
      if (!s.size) continue;
      bumps.set(pid, s.size);
      bumpRelation(pid, 0, "exchanged", session.id, at, s.size);
      db.prepare("update people set visibility = 'main' where id = ?").run(pid);
    }
    const last = talkOf(msgs).at(-1);
    if (last) {
      if (lastGroupMsg.has(session.id)) lastGroupMsg.delete(session.id);
      else if (lastGroupMsg.size >= 300) {
        const oldest = lastGroupMsg.keys().next().value;
        if (oldest !== undefined) lastGroupMsg.delete(oldest);
      }
      lastGroupMsg.set(session.id, { m: last, counted: [...per.values()].some((s) => s.has(last)) });
    }
  }
  const add = db.prepare("insert into card_new (person_id, n) values (?, ?) on conflict(person_id) do update set n = n + excluded.n returning n");
  for (const [pid, k] of bumps) if ((add.get(pid, k) as { n: number }).n >= CARD_RENEW_AT) cardDue.push(pid);
}

export interface PersonTag { tag: string; source: string; confirmed: boolean }
export interface PersonCard {
  id: number;
  label: string;
  labelSource: string;
  tags: PersonTag[];
  from: string[];
  lastAt: string;
  privateCount: number;
  groupCount: number;
  sameName: boolean;
  where: string;
  relKind: string;
  relGuess: boolean;
  hasCard: boolean;
  voice: string;
  voiceSources?: { live: number; phone: number; wechat: number; nearfield?: number };
  unclaimedLiveVoice?: boolean;
  status?: PersonStatus;
  visibility?: PersonVisibility;
  clipCount?: number;
  encounterCount?: number;
  hasFace: boolean;
  hasAvatar?: boolean;
}

const UNCLAIMED_STRANGER_RE = /^某人\d+$/;

export function listPeopleCards(opts: { includeBackground?: boolean } = {}): PersonCard[] {
  const db = peopleDb();
  if (!db) return [];
  try {
    const rows = db.prepare("select id, label, label_source, last_heard_at, encounter_count, coalesce(status, 'active') as status, coalesce(visibility, 'main') as visibility from people where is_owner = 0 order by last_heard_at desc").all() as
      { id: number; label: string; label_source: string; last_heard_at: string; encounter_count: number; status: string; visibility: string }[];
    const visibleRows = opts.includeBackground ? rows : rows.filter((r) => r.visibility !== "background");
    const labelCount = new Map<string, number>();
    for (const r of visibleRows) labelCount.set(r.label, (labelCount.get(r.label) ?? 0) + 1);

    const tagsBy = new Map<number, { tag: string; source: string; confirmed: boolean }[]>();
    for (const t of db.prepare("select person_id, tag, source, confirmed from person_tags order by source, tag").all() as { person_id: number; tag: string; source: string; confirmed: number }[]) {
      const list = tagsBy.get(t.person_id) ?? [];
      list.push({ tag: t.tag, source: t.source, confirmed: !!t.confirmed });
      tagsBy.set(t.person_id, list);
    }
    const privBy = new Map<number, number>();
    for (const r of db.prepare("select a_id, count from relations where b_id = 0 and kind = 'private_chat'").all() as { a_id: number; count: number }[]) privBy.set(r.a_id, r.count);
    const grpCountBy = new Map<number, number>();
    const topGrpBy = new Map<number, string>();
    for (const r of db.prepare("select r.a_id, g.name, r.count from relations r left join chat_groups g on g.id = r.scope where r.kind = 'in_group' order by r.count desc").all() as { a_id: number; name: string | null; count: number }[]) {
      grpCountBy.set(r.a_id, (grpCountBy.get(r.a_id) ?? 0) + 1);
      if (r.name && !topGrpBy.has(r.a_id)) topGrpBy.set(r.a_id, r.name);
    }
    const countMap = (sql: string): Map<number, number> => {
      const m = new Map<number, number>();
      try { for (const r of db.prepare(sql).all() as { pid: number; n: number }[]) m.set(r.pid, r.n); } catch {  }
      return m;
    };
    const vpBy = countMap("select person_id pid, count(*) n from voiceprints group by person_id");
    const aliasBy = countMap("select person_id pid, count(*) n from person_aliases group by person_id");
    const wxBy = countMap("select person_id pid, n from wechat_voiceprints");
    const phoneBy = countMap("select person_id pid, count(*) n from phone_voiceprints group by person_id");
    const nfBy = countMap("select person_id pid, count(*) n from nearfield_voiceprints group by person_id");
    const clipBy = countLiveVoiceClipsByPerson();
    const relBy = new Map<number, { kind: string; source: string; confirmed: number }>();
    try { for (const r of db.prepare("select person_id, kind, source, confirmed from person_relation").all() as { person_id: number; kind: string; source: string; confirmed: number }[]) relBy.set(r.person_id, r); } catch {  }
    const cardSet = new Set<number>();
    try { for (const r of db.prepare("select person_id from chat_cards").all() as { person_id: number }[]) cardSet.add(r.person_id); } catch {  }

    return visibleRows.map((p) => {
      const tags = tagsBy.get(p.id) ?? [];
      const priv = privBy.get(p.id) ?? 0;
      const groups = grpCountBy.get(p.id) ?? 0;
      const vp = vpBy.get(p.id) ?? 0;
      const aliases = aliasBy.get(p.id) ?? 0;
      const status: PersonStatus = p.status === "uncertain" ? "uncertain" : "active";
      const visibility: PersonVisibility = p.visibility === "background" ? "background" : "main";
      const from = [priv ? "微信好友" : "", groups ? "微信群" : "", vp ? "声音" : "", aliases ? "会议里的名字" : ""].filter(Boolean);
      if (!from.length) from.push(visibility === "background" ? "微信语音库" : "你记下的");
      const g1 = topGrpBy.get(p.id);
      const where = [tags.find((t) => t.confirmed)?.tag, priv ? "微信好友" : "", g1 ? `${g1}群` : ""].filter(Boolean).slice(0, 2).join("·");
      const rel = relBy.get(p.id);
      const hasCard = cardSet.has(p.id);
      const wx = wxBy.get(p.id) ?? 0;
      const phone = phoneBy.get(p.id) ?? 0;
      const nearfield = nfBy.get(p.id) ?? 0;
      const clipCount = clipBy.get(p.id) ?? 0;
      const voice = [wx ? `微信语音 ${wx} 段` : "", nearfield ? `会议/通话 ${nearfield} 条` : "", phone ? `手机点名 ${phone} 条` : "", vp ? "电脑麦克风" : ""].filter(Boolean).join(" · ");
      const unclaimedLiveVoice = vp > 0 && p.label_source === "auto" && UNCLAIMED_STRANGER_RE.test(p.label) && status !== "uncertain";
      return { id: p.id, label: p.label, labelSource: p.label_source, tags, from, lastAt: p.last_heard_at, privateCount: priv, groupCount: groups, sameName: (labelCount.get(p.label) ?? 0) > 1, where,
        relKind: rel?.kind ?? "", relGuess: !!rel && rel.source === "guess" && !rel.confirmed, hasCard, voice, voiceSources: { live: vp, phone, wechat: wx, ...(nearfield ? { nearfield } : {}) }, unclaimedLiveVoice, status, visibility, ...(clipCount ? { clipCount } : {}), encounterCount: p.encounter_count ?? 0, hasFace: hasFace(p.id), hasAvatar: hasAvatar(p.id) };
    });
  } catch (e) { console.error("[人物库] 列人失败：", e); return []; }
}

export interface PersonDetail extends PersonCard {
  voiceprints?: PersonVoiceprintsView;
  liveClips?: LiveVoiceClipView[];
  recentUtterances?: PersonUtteranceSample[];
  profileCard?: PersonProfileCardRecord | null;
  wechatIds: string[];
  nicks: { group: string; nick: string }[];
  groups: { id: string; name: string; count: number; lastAt: string }[];
  circles: { name: string; size: number }[];
  close: { id: number; label: string; count: number }[];
  toOwner: number;
  calledAs: string[];
  callings?: PersonCallingView[];
}

export function peopleGraphView(): { nodes: PeopleGraphNode[]; edges: PeopleGraphEdge[] } {
  const db = peopleDb();
  if (!db) return { nodes: [], edges: [] };
  const nodes: PeopleGraphNode[] = [{ id: "me", kind: "owner", label: "你", weight: 0 }];
  const edges: PeopleGraphEdge[] = [];
  const cards = listPeopleCards();
  const has = new Set(cards.map((c) => c.id));
  for (const c of cards) {
    nodes.push({ id: `p${c.id}`, kind: "person", label: c.label, personId: c.id, weight: c.privateCount });
    if (c.privateCount || c.relKind) edges.push({ a: "me", b: `p${c.id}`, kind: "private", weight: c.privateCount, ...(c.relKind ? { label: c.relKind, guess: c.relGuess } : {}) });
  }
  try {
    const members = db.prepare("select r.a_id id, r.scope gid, r.count n, g.name from relations r join chat_groups g on g.id = r.scope where r.kind = 'in_group'").all() as { id: number; gid: string; n: number; name: string }[];
    const groups = new Map<string, { name: string; n: number }>();
    for (const m of members) {
      if (!has.has(m.id)) continue;
      const g = groups.get(m.gid) ?? { name: m.name, n: 0 };
      g.n++; groups.set(m.gid, g);
      edges.push({ a: `p${m.id}`, b: `g${m.gid}`, kind: "member", weight: m.n });
    }
    for (const [gid, g] of groups) nodes.push({ id: `g${gid}`, kind: "group", label: g.name, weight: g.n });
    const talk = new Map<string, number>();
    for (const r of db.prepare("select a_id, b_id, sum(count) n from relations where kind in ('replied','mentioned') and b_id > 0 and a_id != b_id group by a_id, b_id").all() as { a_id: number; b_id: number; n: number }[]) {
      if (!has.has(r.a_id) || !has.has(r.b_id)) continue;
      const k = r.a_id < r.b_id ? `${r.a_id}-${r.b_id}` : `${r.b_id}-${r.a_id}`;
      talk.set(k, (talk.get(k) ?? 0) + r.n);
    }
    for (const [k, n] of talk) { const [a, b] = k.split("-"); edges.push({ a: `p${a}`, b: `p${b}`, kind: "talk", weight: n }); }
    for (const l of db.prepare("select a_id, b_id, rel, confirmed from person_links").all() as { a_id: number; b_id: number; rel: string; confirmed: number }[]) {
      if (has.has(l.a_id) && has.has(l.b_id)) edges.push({ a: `p${l.a_id}`, b: `p${l.b_id}`, kind: "link", label: l.rel, guess: !l.confirmed, weight: 1 });
    }
  } catch (e) { console.error("[人物库] 拼关系图失败：", e); }
  return { nodes, edges };
}

export function personDetail(id: number): PersonDetail | null {
  const db = peopleDb();
  if (!db) return null;
  const card = listPeopleCards({ includeBackground: true }).find((c) => c.id === id);
  if (!card) return null;
  const wechatIds = (db.prepare("select key from identities where person_id = ? and kind = 'wechat'").all(id) as { key: string }[]).map((r) => r.key);
  const groupName = (gid: string) => (db.prepare("select name from chat_groups where id = ?").get(gid) as { name: string } | undefined)?.name ?? gid;
  const nicks = (db.prepare("select key, display from identities where person_id = ? and kind = 'wechat_nick'").all(id) as { key: string; display: string }[])
    .map((r) => ({ group: groupName(r.key.split(" ")[0]), nick: r.display }));
  const groups = (db.prepare("select scope, count, last_at from relations where a_id = ? and kind = 'in_group' order by count desc").all(id) as { scope: string; count: number; last_at: string }[])
    .map((r) => ({ id: r.scope, name: groupName(r.scope), count: r.count, lastAt: r.last_at }));
  const pairs = db.prepare(`
    select other, sum(c) as count from (
      select b_id as other, count as c from relations where a_id = ? and kind in ('replied','mentioned') and b_id > 0
      union all
      select a_id as other, count as c from relations where b_id = ? and kind in ('replied','mentioned')
    ) group by other order by count desc limit 8`).all(id, id) as { other: number; count: number }[];
  const close = pairs.map((r) => ({ id: r.other, label: (db.prepare("select label from people where id = ?").get(r.other) as { label: string } | undefined)?.label ?? "?", count: r.count }));
  const toOwner = (db.prepare("select coalesce(sum(count),0) n from relations where a_id = ? and b_id = 0 and kind in ('replied','mentioned')").get(id) as { n: number }).n;

  const callingMap = new Map<string, string>();
  for (const r of db.prepare("select display from identities where person_id = ? and kind = 'name' and source = 'owner' order by first_seen").all(id) as { display: string }[]) {
    callingMap.set(r.display, "");
  }
  try {
    for (const r of db.prepare("select calling, scene_hint from person_callings where person_id = ? order by added_at").all(id) as { calling: string; scene_hint: string }[]) {
      callingMap.set(r.calling, r.scene_hint || "");
    }
  } catch {  }

  const callings: PersonCallingView[] = [];
  for (const [calling, sceneHint] of callingMap) {
    const others = new Set<string>();
    try {
      for (const o of db.prepare("select p.label from person_callings c join people p on p.id = c.person_id where c.calling = ? and c.person_id != ? and p.is_owner = 0").all(calling, id) as { label: string }[]) {
        others.add(o.label);
      }
      for (const o of db.prepare("select p.label from identities i join people p on p.id = i.person_id where i.kind = 'name' and i.key = ? and i.person_id != ? and p.is_owner = 0").all(calling, id) as { label: string }[]) {
        others.add(o.label);
      }
    } catch {  }
    callings.push({ calling, sceneHint, sharedWith: [...others] });
  }
  const calledAs = callings.map((c) => c.calling);
  return {
    ...card,
    wechatIds,
    nicks,
    groups,
    close,
    toOwner,
    calledAs,
    callings,
    circles: circlesOf(id),
    voiceprints: listPersonVoiceprints(id),
    profileCard: getPersonProfileCard(id),
    liveClips: listLiveVoiceClips(id),
    recentUtterances: recentPersonUtterances(id, 5),
  };
}

export function setCalledAs(
  id: number,
  name: string,
  add: boolean,
  opts: { sceneHint?: string; allowShared?: boolean } = {},
): { ok: boolean; takenBy?: string; sharedWith?: string[] } {
  const db = peopleDb();
  const n = name.trim().slice(0, 20);
  if (!db || !id || n.length < 2) return { ok: false };
  if (!add) {
    const c1 = db.prepare("delete from identities where person_id = ? and kind = 'name' and key = ? and source = 'owner'").run(id, n).changes;
    let c2 = 0;
    try { c2 = db.prepare("delete from person_callings where person_id = ? and calling = ?").run(id, n).changes; } catch {  }
    return { ok: c1 + c2 > 0 };
  }
  const sceneHint = (opts.sceneHint ?? "").trim().slice(0, 40);
  const sharedMode = opts.allowShared === true || !!sceneHint || multiAmbiguousNameSet().has(n);
  const otherLegacy = db.prepare("select p.id, p.label from identities i join people p on p.id = i.person_id where i.kind = 'name' and i.key = ? and p.id != ?").all(n, id) as { id: number; label: string }[];
  let otherCallings: { id: number; label: string }[] = [];
  try {
    otherCallings = db.prepare("select p.id, p.label from person_callings c join people p on p.id = c.person_id where c.calling = ? and c.person_id != ?").all(n, id) as { id: number; label: string }[];
  } catch {  }
  const others = [...new Map([...otherLegacy, ...otherCallings].map((o) => [o.id, o.label])).values()];

  if (!sharedMode && others.length) return { ok: false, takenBy: others[0] };
  const t = nowIso();
  db.prepare(`insert into person_callings (person_id, calling, scene_hint, added_at) values (?, ?, ?, ?)
    on conflict(person_id, calling) do update set scene_hint = excluded.scene_hint`).run(id, n, sceneHint, t);
  if (!others.length) {
    db.prepare("insert or ignore into identities (person_id, kind, key, display, source, first_seen, last_seen) values (?, 'name', ?, ?, 'owner', ?, ?)").run(id, n, n, t, t);
  }
  db.prepare("update people set visibility = 'main' where id = ?").run(id);
  return { ok: true, ...(others.length ? { sharedWith: others } : {}) };
}

export function createOfflinePerson(label: string, calling = "", sceneHint = ""): number {
  const db = peopleDb();
  const cleanLabel = label.trim().slice(0, 24);
  if (!db || !cleanLabel) return 0;
  const cleanHint = sceneHint.trim().slice(0, 40);
  const cleanCalling = calling.trim().slice(0, 20);
  const t = nowIso();
  try {
    const r = db.prepare(
      "insert into people (label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count, label_source, status, visibility) values (?, 1, 0, ?, ?, 0, 'owner', 'active', 'main')",
    ).run(cleanLabel, t, t);
    const id = Number(r.lastInsertRowid);
    if (cleanCalling && cleanCalling.length >= 2) {
      db.prepare("insert or ignore into person_callings (person_id, calling, scene_hint, added_at) values (?, ?, ?, ?)").run(id, cleanCalling, cleanHint, t);
    }
    if (cleanHint) {
      db.prepare("insert or ignore into person_tags (person_id, tag, source, confirmed, added_at) values (?, ?, 'owner', 1, ?)").run(id, cleanHint.slice(0, 20), t);
    }
    console.log(`[人物库] 新建线下人物「${cleanLabel}」(#${id})${cleanCalling ? ` · 称呼「${cleanCalling}」` : ""}${cleanHint ? ` · 场景「${cleanHint}」` : ""}`);
    return id;
  } catch (e) {
    console.error("[人物库] 新建线下人物失败：", e);
    return 0;
  }
}

export function addOwnerTag(id: number, tag: string): boolean {
  const db = peopleDb();
  const t = tag.trim().slice(0, 20);
  if (!db || !id || !t) return false;
  db.prepare(`insert into person_tags (person_id, tag, source, confirmed, added_at) values (?, ?, 'owner', 1, ?)
    on conflict(person_id, tag) do update set confirmed = 1`).run(id, t, nowIso());
  return true;
}

export function removeTag(id: number, tag: string): boolean {
  const db = peopleDb();
  if (!db || !id) return false;
  return db.prepare("delete from person_tags where person_id = ? and tag = ? and source != 'wechat_label'").run(id, tag).changes > 0;
}

export function mergePersons(keep: number, drop: number): boolean {
  const db = peopleDb();
  if (!db || !keep || !drop || keep === drop) return false;
  try {
    db.transaction(() => {
      for (const t of ["identities", "voiceprints", "person_aliases"]) db.prepare(`update ${t} set person_id = ? where person_id = ?`).run(keep, drop);
      for (const t of ["phone_voiceprints", "nearfield_voiceprints", "live_voice_clips"]) {
        try { db.prepare(`update ${t} set person_id = ? where person_id = ?`).run(keep, drop); } catch {  }
      }
      try {
        db.prepare("insert or ignore into person_callings (person_id, calling, scene_hint, added_at) select ?, calling, scene_hint, added_at from person_callings where person_id = ?").run(keep, drop);
        db.prepare("delete from person_callings where person_id = ?").run(drop);
      } catch {  }
      try {
        db.prepare("insert or ignore into wechat_voiceprints (person_id, vec, n, made_at) select ?, vec, n, made_at from wechat_voiceprints where person_id = ?").run(keep, drop);
      } catch {  }
      mergeMomentSources(db, keep, drop);
      db.prepare("update utterances set person_id = ? where person_id = ?").run(keep, drop);
      db.prepare("insert or ignore into person_tags (person_id, tag, source, confirmed, added_at) select ?, tag, source, confirmed, added_at from person_tags where person_id = ?").run(keep, drop);
      db.prepare("insert or ignore into person_relation (person_id, kind, source, confirmed, quote, at) select ?, kind, source, confirmed, quote, at from person_relation where person_id = ?").run(keep, drop);
      db.prepare("delete from chat_cards where person_id in (?, ?)").run(keep, drop);
      try { db.prepare("update person_shared_memories set person_id = ? where person_id = ?").run(keep, drop); } catch {  }
      try { db.prepare("insert or ignore into person_profile_cards (person_id, card_json, modules_json, source, imported_at) select ?, card_json, modules_json, source, imported_at from person_profile_cards where person_id = ?").run(keep, drop); } catch {  }
      const newSince = (db.prepare("select coalesce(sum(n), 0) n from card_new where person_id in (?, ?)").get(keep, drop) as { n: number }).n;
      db.prepare("delete from card_new where person_id in (?, ?)").run(keep, drop);
      if (newSince) db.prepare("insert into card_new (person_id, n) values (?, ?)").run(keep, newSince);
      db.prepare("insert or ignore into person_links (a_id, b_id, rel, quote, source, confirmed, at) select ?, b_id, rel, quote, source, confirmed, at from person_links where a_id = ? and b_id != ?").run(keep, drop, keep);
      db.prepare("insert or ignore into person_links (a_id, b_id, rel, quote, source, confirmed, at) select a_id, ?, rel, quote, source, confirmed, at from person_links where b_id = ? and a_id != ?").run(keep, drop, keep);
      const rels = db.prepare("select a_id, b_id, kind, scope, count, last_at from relations where a_id = ? or b_id = ?").all(drop, drop) as
        { a_id: number; b_id: number; kind: string; scope: string; count: number; last_at: string | null }[];
      db.prepare("delete from relations where a_id = ? or b_id = ?").run(drop, drop);
      for (const r of rels) {
        const a = r.a_id === drop ? keep : r.a_id, b = r.b_id === drop ? keep : r.b_id;
        if (a === b) continue;
        db.prepare(`insert into relations (a_id, b_id, kind, scope, count, last_at) values (?, ?, ?, ?, ?, ?)
          on conflict(a_id, b_id, kind, scope) do update set count = count + excluded.count, last_at = max(coalesce(last_at, ''), coalesce(excluded.last_at, ''))`)
          .run(a, b, r.kind, r.scope, r.count, r.last_at);
      }
      const d = db.prepare("select first_heard_at, last_heard_at, encounter_count from people where id = ?").get(drop) as { first_heard_at: string; last_heard_at: string; encounter_count: number } | undefined;
      if (d) db.prepare("update people set first_heard_at = min(first_heard_at, ?), last_heard_at = max(last_heard_at, ?), encounter_count = encounter_count + ?, status = 'active', visibility = 'main' where id = ?")
        .run(d.first_heard_at, d.last_heard_at, d.encounter_count, keep);
      db.prepare("delete from people where id = ?").run(drop);
    })();
    mergePersonMedia(keep, drop);
    console.log(`[人物库] #${drop} 并进了 #${keep}`);
    return true;
  } catch (e) { console.error("[人物库] 合并失败：", e); return false; }
}

export function mergeToolIdTwins(): number {
  const db = peopleDb();
  if (!db) return 0;
  const norm = (s: string) => s.replace(/\s+/g, "");
  const rows = db.prepare("select id, label, label_source from people where is_owner = 0").all() as { id: number; label: string; label_source: string }[];
  const wx = (id: number) => (db.prepare("select key from identities where person_id = ? and kind = 'wechat'").all(id) as { key: string }[]).map((r) => r.key);
  const inGroup = (id: number) => !!db.prepare("select 1 from relations where a_id = ? and kind = 'in_group' limit 1").get(id);
  const byName = new Map<string, typeof rows>();
  for (const r of rows) byName.set(norm(r.label), [...(byName.get(norm(r.label)) ?? []), r]);
  let n = 0;
  for (const [name, same] of byName) {
    if (same.length < 2 || !name) continue;
    const real = same.filter((p) => wx(p.id).some((w) => !/^\d+$/.test(w)));
    if (real.length !== 1) continue;
    for (const p of same) {
      if (p.id === real[0].id || p.label_source === "owner") continue;
      const keys = wx(p.id);
      if (!keys.length || keys.some((w) => !/^\d+$/.test(w)) || inGroup(p.id)) continue;
      if (mergePersons(real[0].id, p.id)) { n++; console.log(`[人物库] 「${p.label}」#${p.id} 只挂着工具编号（${keys.join("、")}），并进有微信号的 #${real[0].id}`); }
    }
  }
  return n;
}

export function deletePerson(id: number, forget: boolean): boolean {
  const db = peopleDb();
  if (!db || !id) return false;
  try {
    db.transaction(() => {
      const wxids = (db.prepare("SELECT key FROM identities WHERE person_id=? AND kind='wechat'").all(id) as { key: string }[]).map((r) => r.key);
      dropMomentComments(db, wxids);
      if (forget) {
        db.exec("CREATE TABLE IF NOT EXISTS ignored_identities (kind TEXT NOT NULL, key TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (kind, key))");
        db.prepare("insert or ignore into ignored_identities (kind, key, added_at) select kind, key, ? from identities where person_id = ? and kind = 'wechat'").run(nowIso(), id);
      }
      db.prepare("delete from relations where a_id = ? or b_id = ?").run(id, id);
      deleteLiveVoiceClipsFor(id);
      db.prepare("delete from people where id = ? and is_owner = 0").run(id);
    })();
    dropFaces([id]);
    console.log(`[人物库] 删掉了 #${id}${forget ? "（以后也不再记他）" : ""}`);
    return true;
  } catch (e) { console.error("[人物库] 删除失败：", e); return false; }
}

export function isIgnoredWxid(wxid: string): boolean {
  const db = peopleDb();
  if (!db) return false;
  try { return !!db.prepare("select 1 from ignored_identities where kind = 'wechat' and key = ?").get(wxid); }
  catch { return false; }
}

function namesById(): Map<number, string[]> {
  const db = peopleDb();
  const out = new Map<number, string[]>();
  if (!db) return out;
  const add = (id: number, n: string) => {
    const s = (n || "").trim();
    if (s.length < 2 || /^wxid_/i.test(s)) return;
    const arr = out.get(id) ?? [];
    if (!arr.includes(s)) arr.push(s);
    out.set(id, arr);
  };
  for (const r of db.prepare("select id, label from people where is_owner = 0").all() as { id: number; label: string }[]) {
    add(r.id, r.label);
    const core = extractCoreChineseName(r.label);
    if (core && core !== r.label) add(r.id, core);
  }
  for (const r of db.prepare("select i.person_id, i.display from identities i join people p on p.id = i.person_id where p.is_owner = 0").all() as { person_id: number; display: string }[]) add(r.person_id, r.display);
  for (const r of db.prepare("select person_id, alias from person_aliases").all() as { person_id: number; alias: string }[]) add(r.person_id, r.alias);
  try { for (const r of db.prepare("select person_id, calling from person_callings").all() as { person_id: number; calling: string }[]) add(r.person_id, r.calling); } catch {  }
  return out;
}

export interface MentionScope { groupId?: string; wxid?: string; sceneText?: string }

export interface Mention {
  id: number;
  label: string;
  as: string;
  others: number[];
  ambiguousMulti?: boolean;
  homophone?: boolean;
}

export function personAllNames(id: number): string[] {
  if (!id || !peopleDb()) return [];
  return (namesById().get(id) ?? []).filter((n) => !/^某人\d+$/.test(n)).slice(0, 8);
}

function inScope(id: number, scope: MentionScope): boolean {
  const db = peopleDb();
  if (!db) return false;
  if (scope.wxid && db.prepare("select 1 from identities where person_id = ? and kind = 'wechat' and key = ?").get(id, scope.wxid)) return true;
  if (scope.groupId && (db.prepare("select 1 from relations where a_id = ? and kind = 'in_group' and scope = ?").get(id, scope.groupId)
    || db.prepare("select 1 from identities where person_id = ? and kind = 'wechat_nick' and key like ?").get(id, `${scope.groupId} %`))) return true;
  return false;
}

function sceneMatchScore(id: number, calling: string, ctxText: string): number {
  const db = peopleDb();
  if (!db || !ctxText.trim()) return 0;
  const hay = ctxText.toLowerCase();
  const hints: string[] = [];
  try {
    for (const r of db.prepare("select scene_hint from person_callings where person_id = ? and calling = ?").all(id, calling) as { scene_hint: string }[]) {
      if (r.scene_hint) hints.push(r.scene_hint);
    }
    for (const r of db.prepare("select tag from person_tags where person_id = ? and confirmed = 1").all(id) as { tag: string }[]) hints.push(r.tag);
    for (const r of db.prepare("select g.name from relations r join chat_groups g on g.id = r.scope where r.a_id = ? and r.kind = 'in_group'").all(id) as { name: string }[]) hints.push(r.name);
    for (const r of db.prepare("select name from person_circles where person_id = ?").all(id) as { name: string }[]) hints.push(r.name);
    const cr = db.prepare("select body from chat_cards where person_id = ?").get(id) as { body: string } | undefined;
    if (cr?.body) {
      const b = JSON.parse(cr.body) as { topics?: unknown };
      if (Array.isArray(b.topics)) for (const t of b.topics) if (typeof t === "string") hints.push(t);
    }
  } catch {  }

  let score = 0;
  for (const raw of hints) {
    for (const tok of raw.split(/[\s、，,/·（）()【】\[\]-]+/).map((s) => s.trim()).filter((s) => s.length >= 2)) {
      if (hay.includes(tok.toLowerCase())) score += tok.length >= 3 ? 3 : 2;
    }
  }
  return score;
}

export function peopleMentioned(text: string, max = 4, scope: MentionScope = {}): Mention[] {
  const t = text || "";
  if (!t.trim() || !peopleDb()) return [];
  const byName = new Map<string, number[]>();
  for (const [id, ns] of namesById()) for (const n of ns) {
    if (/^某人\d+$/.test(n)) continue;
    const arr = byName.get(n) ?? [];
    if (!arr.includes(id)) arr.push(id);
    byName.set(n, arr);
  }
  const multiSet = multiAmbiguousNameSet();
  for (const mn of multiSet) if (!byName.has(mn)) byName.set(mn, []);

  const labels = new Map<number, string>();
  for (const r of peopleDb()!.prepare("select id, label from people where is_owner = 0").all() as { id: number; label: string }[]) labels.set(r.id, r.label);
  const hits = [...byName.keys()].map((n) => ({ n, at: t.indexOf(n) })).filter((h) => h.at >= 0).sort((a, b) => b.n.length - a.n.length);
  const taken: [number, number][] = [];
  const out: Mention[] = [];
  const ctxText = `${t}\n${scope.sceneText ?? ""}`;

  for (const h of hits) {
    if (taken.some(([s, e]) => h.at < e && h.at + h.n.length > s)) continue;
    taken.push([h.at, h.at + h.n.length]);
    let ids = byName.get(h.n)!;
    const isMulti = multiSet.has(h.n);

    if (ids.length === 0) {
      if (isMulti) {
        out.push({ id: 0, label: h.n, as: h.n, others: [], ambiguousMulti: true });
        if (out.length >= max) break;
      }
      continue;
    }

    let sceneResolved = false;
    if (ids.length > 1 && (scope.groupId || scope.wxid)) {
      const near = ids.filter((id) => inScope(id, scope));
      if (near.length) { ids = near; if (near.length === 1) sceneResolved = true; }
    }
    if (ids.length > 1) {
      const scored = ids.map((id) => ({ id, s: sceneMatchScore(id, h.n, ctxText) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
      if (scored.length === 1 || (scored.length > 1 && scored[0].s > scored[1].s)) {
        ids = [scored[0].id];
        sceneResolved = true;
      }
    } else if (isMulti && ids.length === 1) {
      sceneResolved = inScope(ids[0], scope) || sceneMatchScore(ids[0], h.n, ctxText) > 0;
    }

    const ambiguousMulti = isMulti && !sceneResolved;
    if (!ambiguousMulti && out.some((o) => o.id === ids[0] && !o.others.length && !o.ambiguousMulti && ids.length === 1)) continue;
    out.push({ id: ids[0], label: labels.get(ids[0]) ?? h.n, as: h.n, others: ids.slice(1), ...(ambiguousMulti ? { ambiguousMulti: true } : {}) });
    if (out.length >= max) break;
  }

  if (out.length < max) {
    const byPinyin = new Map<string, Array<{ name: string; ids: number[] }>>();
    for (const [name, ids] of byName) {
      if (!ids.length || !/^[\u4e00-\u9fff]{2,3}$/.test(name)) continue;
      const pk = pinyinKey(name);
      const bucket = byPinyin.get(pk) ?? [];
      bucket.push({ name, ids });
      byPinyin.set(pk, bucket);
    }
    if (byPinyin.size) {
      for (const L of [3, 2] as const) {
        if (out.length >= max) break;
        for (let i = 0; i + L <= t.length; i++) {
          if (out.length >= max) break;
          if (taken.some(([s, e]) => i < e && i + L > s)) continue;
          const span = t.slice(i, i + L);
          if (!/^[\u4e00-\u9fff]+$/.test(span)) continue;
          const bucket = byPinyin.get(pinyinKey(span));
          if (!bucket) continue;
          const matchedEntries = bucket.filter((entry) => isSafeHomophoneNameMatch(span, entry.name));
          if (!matchedEntries.length) continue;

          let ids = [...new Set(matchedEntries.flatMap((e) => e.ids))];
          if (!ids.length) continue;

          if (ids.length > 1 && (scope.groupId || scope.wxid)) {
            const near = ids.filter((id) => inScope(id, scope));
            if (near.length) ids = near;
          }
          if (ids.length > 1) {
            const hitName = matchedEntries[0].name;
            const scored = ids.map((id) => ({ id, s: sceneMatchScore(id, hitName, ctxText) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
            if (scored.length === 1 || (scored.length > 1 && scored[0].s > scored[1].s)) {
              ids = [scored[0].id];
            }
          }

          if (ids.length === 1 && out.some((o) => o.id === ids[0] && !o.others.length && !o.ambiguousMulti)) continue;
          taken.push([i, i + L]);
          out.push({
            id: ids[0],
            label: labels.get(ids[0]) ?? matchedEntries[0].name,
            as: span,
            others: ids.slice(1),
            homophone: true,
          });
        }
      }
    }
  }
  return out;
}

export function whereOf(id: number): string {
  const d = personDetail(id);
  if (!d) return "";
  const tag = d.tags.find((t) => t.confirmed)?.tag;
  const bits = [tag, d.privateCount ? "微信好友" : "", d.groups[0] ? `${d.groups[0].name}群` : ""].filter(Boolean);
  return bits.slice(0, 2).join("·");
}

export function mentionBriefs(text: string, max = 4, scope: MentionScope = {}): string[] {
  return peopleMentioned(text, max, scope).map((m) => {
    if (m.ambiguousMulti) {
      const known = [m.id, ...m.others].filter((id) => id > 0);
      const hint = known.length ? `（库里已记：${known.map((id) => `${personDetail(id)?.label ?? "?"}（${whereOf(id) || "未标场景"}）`).join(" / ")}，但也可能是没加微信的另一位）` : "（可能涉及多位不同的人，且不一定有微信）";
      return `「${m.as}」是多人共用称呼${hint} —— 请结合当前课程/群聊场景区分，当前语境未确认是哪一位，别强行归成固定某人`;
    }
    if (!m.others.length) return personBrief(m.id, m.as);
    const all = [m.id, ...m.others];
    return `「${m.as}」对得上 ${all.length} 个人：${all.map((id) => `${personDetail(id)?.label ?? "?"}（${whereOf(id) || "没别的信息"}）`).join(" / ")} —— 从上下文分不清是哪个就别认定，需要时问他一句`;
  }).filter(Boolean);
}

const agoWords = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? "今天" : d === 1 ? "昨天" : d < 30 ? `${d} 天前` : `${Math.floor(d / 30)} 个月前`;
};

export function personBrief(id: number, as = ""): string {
  const d = personDetail(id);
  if (!d) return "";
  const bits: string[] = [];
  const tags = d.tags.filter((t) => t.confirmed).map((t) => t.tag);
  if (tags.length) bits.push(tags.join("、"));
  if (d.privateCount) bits.push(`跟主人私聊 ${d.privateCount} 条，最近${agoWords(d.lastAt)}`);
  if (d.groups.length) bits.push(`在${d.groups.slice(0, 2).map((g) => `「${g.name}」`).join("")}群里`);
  if (d.circles.length) bits.push(`跟主人同在${d.circles.slice(0, 3).map((c) => `「${c.name}」`).join("")}群`);
  if (d.toOwner) bits.push(`在群里回过 / @过主人 ${d.toOwner} 次`);
  if (d.from.includes("声音")) bits.push("听过他说话");
  const sns = momentsLineFor(id);
  if (sns) bits.push(sns);
  try {
    const cr = peopleDb()?.prepare("select body from chat_cards where person_id = ?").get(id) as { body: string } | undefined;
    if (cr?.body) {
      const b = JSON.parse(cr.body) as { topics?: unknown };
      const ts = Array.isArray(b.topics) ? b.topics.map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 4) : [];
      if (ts.length) bits.push(`常聊：${ts.join("、")}`);
    }
  } catch {  }
  const name = as && as !== d.label ? `${as}（就是${d.label}）` : d.label;
  return bits.length ? `${name}：${bits.join("；")}` : name;
}

export function wechatIdsOf(id: number): string[] {
  return personDetail(id)?.wechatIds ?? [];
}

export interface PersonLink { id: number; label: string; where: string }

function ensureNotSame(): void {
  peopleDb()?.exec("CREATE TABLE IF NOT EXISTS not_same (a TEXT NOT NULL, b TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (a, b))");
}
const pairKey = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

export function rejectSame(a: string, b: string): void {
  const db = peopleDb();
  if (!db || !a || !b) return;
  ensureNotSame();
  const [x, y] = pairKey(a, b);
  db.prepare("insert or ignore into not_same (a, b, added_at) values (?, ?, ?)").run(x, y, nowIso());
}
function rejected(a: string, b: string): boolean {
  const db = peopleDb();
  if (!db) return false;
  ensureNotSame();
  const [x, y] = pairKey(a, b);
  return !!db.prepare("select 1 from not_same where a = ? and b = ?").get(x, y);
}

function wechatPeopleIds(): Set<number> {
  const db = peopleDb();
  if (!db) return new Set();
  return new Set((db.prepare("select distinct i.person_id from identities i join people p on p.id = i.person_id where i.kind = 'wechat' and p.is_owner = 0").all() as { person_id: number }[]).map((r) => r.person_id));
}

const soundsSame = (a: string, b: string) => a === b || sameSounding(a, b);

function linkOf(id: number): PersonLink {
  const c = listPeopleCards().find((x) => x.id === id);
  return { id, label: c?.label ?? "?", where: c?.where ?? "" };
}

export function linksForNames(names: readonly string[]): PersonLink[] {
  const wx = wechatPeopleIds();
  const out: PersonLink[] = [];
  const surnames = new Set(names.map(nickSurname).filter(Boolean));
  const bySurname: { id: number; n: number }[] = [];
  const db = peopleDb();
  const talk = db ? new Map((db.prepare("select a_id, sum(count) n from relations where b_id = 0 or kind = 'in_group' group by a_id").all() as { a_id: number; n: number }[]).map((r) => [r.a_id, r.n])) : new Map<number, number>();
  for (const [id, ns] of namesById()) {
    if (!wx.has(id) || out.some((o) => o.id === id)) continue;
    if (names.every((n) => rejected(`name:${n}`, `p:${id}`))) continue;
    if (surnames.size && ns.some((m) => surnames.has(m[0]))) { bySurname.push({ id, n: talk.get(id) ?? 0 }); continue; }
    if (!names.some((n) => ns.some((m) => soundsSame(m, n)))) continue;
    out.push(linkOf(id));
    if (out.length >= 3) break;
  }
  for (const b of bySurname.sort((x, y) => y.n - x.n)) {
    if (out.length >= 3) break;
    out.push(linkOf(b.id));
  }
  return out;
}

export function samePersonPairs(): { a: PersonLink; b: PersonLink }[] {
  const db = peopleDb();
  if (!db) return [];
  const wx = wechatPeopleIds();
  const names = namesById();
  const out: { a: PersonLink; b: PersonLink }[] = [];
  for (const [aid, ans] of names) {
    if (wx.has(aid) || ans.every((n) => /^某人\d+$/.test(n))) continue;
    for (const [bid, bns] of names) {
      if (!wx.has(bid) || rejected(`p:${aid}`, `p:${bid}`)) continue;
      if (ans.some((a) => !/^某人\d+$/.test(a) && bns.some((b) => soundsSame(a, b)))) out.push({ a: linkOf(aid), b: linkOf(bid) });
    }
  }
  return out.slice(0, 20);
}

export function attachNames(names: readonly string[], id: number): boolean {
  const db = peopleDb();
  if (!db || !id) return false;
  const t = nowIso();
  for (const n of names.map((x) => x.trim()).filter(Boolean)) {
    db.prepare("insert into person_aliases (person_id, alias, added_at) values (?, ?, ?) on conflict(alias) do update set person_id = excluded.person_id").run(id, n.slice(0, 20), t);
  }
  console.log(`[人物库] ${names.length} 种写法认到了 #${id} 名下`);
  return true;
}
