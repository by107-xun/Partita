import type Database from "better-sqlite3";
import { gmailMessageUrl, type GoogleInboxItem, type TodoMailUpdateView } from "../../shared/protocol";
import { memoryDb } from "../memory";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";

export interface MailSource { messageId: string; threadId?: string; at: number }
const idOk = (s: unknown): s is string => typeof s === "string" && s.length >= 1 && s.length <= 200 && /^[\x21-\x7e]+$/.test(s);
const gmailHexId = (s: string) => /^[a-z\d]{1,128}$/i.test(s);
const clean = (s: string, max: number) => filterSecrets(s).replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, max);

export class MailProgressStore {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS gmail_message_threads (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS todo_mail_sources (
        todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE, message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL DEFAULT '', source_at INTEGER NOT NULL, PRIMARY KEY(todo_id,message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_todo_mail_thread ON todo_mail_sources(thread_id);
      CREATE TABLE IF NOT EXISTS todo_mail_updates (
        todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE, message_id TEXT NOT NULL,
        at INTEGER NOT NULL, subject TEXT NOT NULL, sender TEXT NOT NULL, preview TEXT NOT NULL,
        reviewed_at INTEGER, PRIMARY KEY(todo_id,message_id)
      );
    `);
  }

  link(todoId: number, source: MailSource): boolean {
    if (!Number.isSafeInteger(todoId) || todoId <= 0 || !idOk(source.messageId) || !Number.isFinite(source.at)) return false;
    if (!this.db.prepare("SELECT 1 FROM todos WHERE id=? AND state='open'").get(todoId)) return false;
    const saved = this.db.prepare("SELECT thread_id FROM gmail_message_threads WHERE message_id=?").get(source.messageId) as { thread_id: string } | undefined;
    this.db.prepare("INSERT OR IGNORE INTO todo_mail_sources(todo_id,message_id,thread_id,source_at) VALUES(?,?,?,?)")
      .run(todoId, source.messageId, idOk(source.threadId) ? source.threadId : saved?.thread_id ?? "", source.at);
    return true;
  }

  observe(items: readonly GoogleInboxItem[], now = Date.now()): number {
    if (privacyOn()) return 0;
    let added = 0;
    this.db.transaction(() => {
      const valid = items.filter((m) => idOk(m.id) && idOk(m.threadId) && Number.isFinite(m.at) && m.at <= now && m.at >= now - 14 * 86_400_000);
      const putMeta = this.db.prepare("INSERT INTO gmail_message_threads(message_id,thread_id,at) VALUES(?,?,?) ON CONFLICT(message_id) DO UPDATE SET thread_id=excluded.thread_id, at=excluded.at");
      for (const m of valid) putMeta.run(m.id, m.threadId!, m.at);
      this.db.exec(`UPDATE todo_mail_sources SET thread_id=(SELECT thread_id FROM gmail_message_threads m WHERE m.message_id=todo_mail_sources.message_id)
        WHERE thread_id='' AND EXISTS(SELECT 1 FROM gmail_message_threads m WHERE m.message_id=todo_mail_sources.message_id)`);
      const links = this.db.prepare(`SELECT DISTINCT s.todo_id FROM todo_mail_sources s JOIN todos t ON t.id=s.todo_id
        WHERE t.state='open' AND s.thread_id=? AND s.message_id<>? AND s.source_at<?`);
      const insert = this.db.prepare("INSERT OR IGNORE INTO todo_mail_updates(todo_id,message_id,at,subject,sender,preview) VALUES(?,?,?,?,?,?)");
      for (const m of valid) {
        const todos = links.all(m.threadId!, m.id, m.at) as { todo_id: number }[];
        for (const t of todos) added += insert.run(t.todo_id, m.id, m.at, clean(m.subject, 200), clean(m.from, 160), clean(m.preview, 200)).changes;
      }
      this.db.prepare("DELETE FROM gmail_message_threads WHERE at < ?").run(now - 30 * 86_400_000);
    })();
    return added;
  }

  updates(todoId: number): TodoMailUpdateView[] {
    if (privacyOn()) return [];
    const rows = this.db.prepare(`SELECT message_id,at,subject,sender,preview,reviewed_at FROM todo_mail_updates
      WHERE todo_id=? ORDER BY (reviewed_at IS NOT NULL), at DESC, message_id DESC LIMIT 5`).all(todoId) as
      { message_id: string; at: number; subject: string; sender: string; preview: string; reviewed_at: number | null }[];
    return rows.map((r) => ({ messageId: r.message_id, at: r.at, subject: r.subject, from: r.sender, preview: r.preview,
      reviewed: r.reviewed_at !== null, url: gmailHexId(r.message_id) ? gmailMessageUrl(r.message_id) : "" }));
  }

  review(todoId: number, messageId: string, at = Date.now()): boolean {
    if (!Number.isSafeInteger(todoId) || !idOk(messageId)) return false;
    return this.db.prepare("UPDATE todo_mail_updates SET reviewed_at=? WHERE todo_id=? AND message_id=? AND reviewed_at IS NULL")
      .run(at, todoId, messageId).changes > 0;
  }

  transfer(fromTodoId: number, toTodoId: number): boolean {
    if (fromTodoId === toTodoId || !this.db.prepare("SELECT 1 FROM todos WHERE id=? AND state='open'").get(toTodoId)) return false;
    this.db.transaction(() => {
      this.db.prepare(`INSERT OR IGNORE INTO todo_mail_sources(todo_id,message_id,thread_id,source_at)
        SELECT ?,message_id,thread_id,source_at FROM todo_mail_sources WHERE todo_id=?`).run(toTodoId, fromTodoId);
      this.db.prepare(`INSERT INTO todo_mail_updates(todo_id,message_id,at,subject,sender,preview,reviewed_at)
        SELECT ?,message_id,at,subject,sender,preview,reviewed_at FROM todo_mail_updates WHERE todo_id=?
        ON CONFLICT(todo_id,message_id) DO UPDATE SET reviewed_at=coalesce(todo_mail_updates.reviewed_at,excluded.reviewed_at)`)
        .run(toTodoId, fromTodoId);
    })();
    return true;
  }

  briefTitles(at: number): string[] {
    if (privacyOn()) return [];
    return (this.db.prepare(`SELECT t.what FROM todos t WHERE t.state='open' AND EXISTS(
      SELECT 1 FROM todo_mail_updates u WHERE u.todo_id=t.id AND u.reviewed_at IS NULL AND u.at<=? AND u.at>=?)
      ORDER BY t.id DESC LIMIT 20`).all(at, at - 3 * 86_400_000) as { what: string }[]).map((r) => r.what);
  }
}

let previous: Database.Database | null = null;
let store: MailProgressStore | null = null;
export function mailProgress(): MailProgressStore | null {
  const db = memoryDb();
  if (!db) return null;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todos'").get()) return null;
  if (previous !== db || !store) { store = new MailProgressStore(db); previous = db; }
  return store;
}
