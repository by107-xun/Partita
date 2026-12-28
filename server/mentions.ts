import { findNameCandidates, findNicknames } from "./nameCandidates";
import { peopleDb } from "./people";
import { privacyOn } from "./privacy";

export type MentionSource = "随身听" | "微信" | (string & {});

function ensure(): boolean {
  const db = peopleDb();
  if (!db) return false;
  db.exec("CREATE TABLE IF NOT EXISTS mentioned_names (name TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, strong INTEGER NOT NULL DEFAULT 0, nick INTEGER NOT NULL DEFAULT 0, sources TEXT NOT NULL DEFAULT '{}', first_at TEXT NOT NULL, last_at TEXT NOT NULL)");
  return true;
}

export function noteMentions(text: string, source: MentionSource, atMs = Date.now()): number {
  if (!text.trim() || privacyOn() || !ensure()) return 0;
  const db = peopleDb()!;
  const full = findNameCandidates(text).filter((c) => c.strong && (source !== "随身听" || c.name.length === 3));
  const found = [...full.map((c) => ({ ...c, nick: false })), ...findNicknames(text)];
  if (!found.length) return 0;
  const at = new Date(atMs).toISOString();
  const get = db.prepare("select sources from mentioned_names where name = ?");
  const up = db.prepare(`insert into mentioned_names (name, count, strong, nick, sources, first_at, last_at) values (@name, @count, @strong, @nick, @sources, @at, @at)
    on conflict(name) do update set count = count + @count, strong = max(strong, @strong), sources = @sources, last_at = max(last_at, @at)`);
  db.transaction(() => {
    for (const c of found) {
      const row = get.get(c.name) as { sources: string } | undefined;
      let src: Record<string, number> = {};
      try { src = row ? JSON.parse(row.sources) as Record<string, number> : {}; } catch { src = {}; }
      src[source] = (src[source] ?? 0) + c.count;
      up.run({ name: c.name, count: c.count, strong: c.strong ? 1 : 0, nick: c.nick ? 1 : 0, sources: JSON.stringify(src), at });
    }
  })();
  return found.length;
}

export interface Mention { name: string; count: number; strong: boolean; nick: boolean; sources: Record<string, number>; lastAt: string }

export function frequentMentions(days = 30, now = Date.now()): Mention[] {
  if (!ensure()) return [];
  const since = new Date(now - days * 86_400_000).toISOString();
  const rows = peopleDb()!.prepare("select name, count, strong, nick, sources, last_at from mentioned_names where last_at >= ? and ((strong = 1 and count >= 2) or count >= 3) order by count desc limit 60")
    .all(since) as { name: string; count: number; strong: number; nick: number; sources: string; last_at: string }[];
  return rows.map((r) => {
    let sources: Record<string, number> = {};
    try { sources = JSON.parse(r.sources) as Record<string, number>; } catch {  }
    return { name: r.name, count: r.count, strong: r.strong === 1, nick: r.nick === 1, sources, lastAt: r.last_at };
  });
}
