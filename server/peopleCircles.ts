import Database from "better-sqlite3";
import fs from "node:fs";
import { peopleDb } from "./people";
import { privacyOn } from "./privacy";

export const CIRCLE_MAX_SIZE = 200;
export const CIRCLES_PER_PERSON = 12;

export interface Circle { name: string; size: number }

export function sharedGroups(contactDb: string, ownerIds: ReadonlySet<string>, wanted: ReadonlySet<string>): Map<string, Circle[]> {
  const db = new Database(contactDb, { readonly: true, fileMustExist: true });
  try {
    const contacts = db.prepare("select id, username, remark, nick_name from contact").all() as { id: number; username: string; remark: string | null; nick_name: string | null }[];
    const byId = new Map(contacts.map((c) => [c.id, c.username]));
    const nameOf = new Map(contacts.map((c) => [c.username, (c.remark || c.nick_name || "").trim()]));
    const rooms = db.prepare("select id, username from chat_room").all() as { id: number; username: string }[];
    const roomName = new Map(rooms.map((r) => [r.id, nameOf.get(r.username) ?? ""]));
    const size = new Map<number, number>(), mine = new Set<number>(), theirs = new Map<string, Set<number>>();
    for (const m of db.prepare("select room_id, member_id from chatroom_member").all() as { room_id: number; member_id: number }[]) {
      size.set(m.room_id, (size.get(m.room_id) ?? 0) + 1);
      const who = byId.get(m.member_id);
      if (!who) continue;
      if (ownerIds.has(who)) mine.add(m.room_id);
      if (!wanted.has(who)) continue;
      if (!theirs.has(who)) theirs.set(who, new Set());
      theirs.get(who)!.add(m.room_id);
    }
    const out = new Map<string, Circle[]>();
    for (const [who, set] of theirs) {
      const best = new Map<string, number>();
      for (const r of set) {
        const name = roomName.get(r) ?? "", n = size.get(r) ?? 0;
        if (!mine.has(r) || !name || name.endsWith("@chatroom") || n < 2 || n > CIRCLE_MAX_SIZE) continue;
        if (!best.has(name) || n < best.get(name)!) best.set(name, n);
      }
      const list = [...best].map(([name, n]) => ({ name, size: n })).sort((a, b) => a.size - b.size || a.name.localeCompare(b.name)).slice(0, CIRCLES_PER_PERSON);
      if (list.length) out.set(who, list);
    }
    return out;
  } finally { db.close(); }
}

export function refreshCircles(contactDb: string): number | null {
  const db = peopleDb();
  if (!db || privacyOn() || process.env.PARTITA_PEOPLE_CIRCLES === "0" || !fs.existsSync(contactDb)) return null;
  const ids = db.prepare("select i.person_id id, i.key wx, p.is_owner own from identities i join people p on p.id = i.person_id where i.kind = 'wechat'").all() as { id: number; wx: string; own: number }[];
  const owners = new Set(ids.filter((r) => r.own === 1).map((r) => r.wx));
  if (!owners.size) return null;
  const others = ids.filter((r) => r.own !== 1 && !/^\d+$/.test(r.wx));
  const got = sharedGroups(contactDb, owners, new Set(others.map((r) => r.wx)));
  const merged = new Map<number, Map<string, number>>();
  for (const r of others) for (const c of got.get(r.wx) ?? []) {
    if (!merged.has(r.id)) merged.set(r.id, new Map());
    merged.get(r.id)!.set(c.name, c.size);
  }
  const ins = db.prepare("insert into person_circles (person_id, name, size) values (?, ?, ?)");
  db.transaction(() => {
    db.prepare("delete from person_circles").run();
    for (const [id, m] of merged) {
      for (const [name, n] of [...m].sort((a, b) => a[1] - b[1]).slice(0, CIRCLES_PER_PERSON)) ins.run(id, name, n);
    }
  })();
  return merged.size;
}

export function circlesOf(id: number): Circle[] {
  try {
    return (peopleDb()?.prepare("select name, size from person_circles where person_id = ? order by size, name").all(id) as Circle[] | undefined) ?? [];
  } catch { return []; }
}

export const CIRCLE_QUOTE_PREFIX = "共同群：";
export function isCircleGuess(rel: { source: string; quote: string } | null | undefined): boolean {
  return !!rel && rel.source === "guess" && rel.quote.startsWith(CIRCLE_QUOTE_PREFIX);
}

export function circleWords(list: readonly Circle[], n = 6): string {
  return list.slice(0, n).map((c) => `「${c.name}」（${c.size} 人）`).join("、");
}
