import type Database from "better-sqlite3";
import type { PersonDetailView } from "../../shared/protocol";
import { momentsRevision, type MomentPost } from "./momentsModel";
import { imageRevision } from "./momentsImage";
import { imagesOfPost, reconcileMomentImages } from "./momentsImages";
import { mergeMomentLabels } from "./momentPeople";

export type MomentSourceView = NonNullable<NonNullable<PersonDetailView["moments"]>["sources"]>;

export function ensureMomentSources(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS moments_posts (
    account TEXT NOT NULL, post_id TEXT NOT NULL,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, excerpt TEXT NOT NULL, place TEXT NOT NULL,
    media_json TEXT NOT NULL, likes INTEGER NOT NULL, comments_json TEXT NOT NULL,
    revision TEXT NOT NULL, synced_at TEXT NOT NULL,
    PRIMARY KEY(account, post_id)
  ); CREATE INDEX IF NOT EXISTS idx_moments_person_at ON moments_posts(person_id, at DESC);`);
}

export function saveMomentSources(db: Database.Database, account: string, posts: readonly MomentPost[], identity: ReadonlyMap<string, number>, now: number): void {
  ensureMomentSources(db);
  const ignored = new Set<string>();
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ignored_identities'").get()) {
    for (const r of db.prepare("SELECT key FROM ignored_identities WHERE kind='wechat'").all() as { key: string }[]) ignored.add(r.key);
  }
  const put = db.prepare(`INSERT INTO moments_posts(account, post_id, person_id, at, excerpt, place, media_json, likes, comments_json, revision, synced_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account, post_id) DO UPDATE SET person_id=excluded.person_id, at=excluded.at,
      excerpt=excluded.excerpt, place=excluded.place, media_json=excluded.media_json, likes=excluded.likes,
      comments_json=excluded.comments_json, revision=excluded.revision, synced_at=excluded.synced_at`);
  db.transaction(() => {
    for (const p of posts) {
      const pid = identity.get(p.user);
      if (!pid || ignored.has(p.user)) continue;
      const media = (p.mediaItems ?? []).map((m) => ({ id: m.id, slot: m.slot, type: m.type, state: "not_analyzed", revision: imageRevision(m) }));
      const comments = p.comments.filter((c) => !ignored.has(c.user) && !ignored.has(c.replyTo ?? ""))
        .map((c) => ({ id: c.id || "", user: c.user, at: c.at, text: c.text.slice(0, 160), replyTo: c.replyTo || "", replyCommentId: c.replyCommentId || "" })).slice(-400);
      put.run(account, p.tid, pid, p.at, p.text.slice(0, 600), p.place.slice(0, 160), JSON.stringify(media),
        new Set(p.likes.map((l) => l.user)).size, JSON.stringify(comments), momentsRevision([p]), new Date(now).toISOString());
      reconcileMomentImages(db, account, p.tid, media);
    }
  })();
}

export function dropMomentComments(db: Database.Database, wxids: readonly string[]): void {
  if (!wxids.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_posts'").get()) return;
  const keys = new Set(wxids);
  const update = db.prepare("UPDATE moments_posts SET comments_json=? WHERE account=? AND post_id=?");
  for (const r of db.prepare("SELECT account, post_id, comments_json FROM moments_posts").all() as { account: string; post_id: string; comments_json: string }[]) {
    try {
      const values = JSON.parse(r.comments_json) as { user: string; replyTo: string }[];
      const keep = values.filter((c) => !keys.has(c.user) && !keys.has(c.replyTo));
      if (keep.length !== values.length) update.run(JSON.stringify(keep), r.account, r.post_id);
    } catch {  }
  }
}

export function sourceView(db: Database.Database, id: number): MomentSourceView | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_posts'").get()) return null;
  const rows = db.prepare("SELECT account, post_id, at, excerpt, place, media_json, likes, comments_json, synced_at FROM moments_posts WHERE person_id=? ORDER BY at DESC LIMIT 10").all(id) as
    { account: string; post_id: string; at: number; excerpt: string; place: string; media_json: string; likes: number; comments_json: string; synced_at: string }[];
  if (!rows.length) return null;
  const totals = db.prepare("SELECT count(*) AS n, max(synced_at) AS synced FROM moments_posts WHERE person_id=?").get(id) as { n: number; synced: string };
  const images = db.prepare("SELECT count(*) AS n FROM moments_posts p, json_each(CASE WHEN json_valid(p.media_json) THEN p.media_json ELSE '[]' END) j WHERE p.person_id=? AND json_extract(j.value,'$.type')='2'").get(id) as { n: number };
  const who = db.prepare("SELECT p.label FROM identities i JOIN people p ON p.id=i.person_id WHERE i.kind='wechat' AND i.key=?");
  const label = (key: string) => (who.get(key) as { label: string } | undefined)?.label || "未收录人物";
  const timeline = rows.flatMap((r) => {
    try {
      const cached = new Map(imagesOfPost(db, r.account, r.post_id).map(m => [m.slot, m]));
      const media = (JSON.parse(r.media_json) as {id:string;slot:number;type:string;revision?:string}[]).map(m => {
        const image = cached.get(m.slot), valid = image?.revision === m.revision ? image : undefined;
        return { id:m.id,slot:m.slot,type:m.type,state:valid?.state ?? "not_analyzed" as const,
          ...(valid ? { imageKey:valid.thumbnail ? valid.image_key : undefined,summary:valid.summary,text:valid.ocr,via:valid.via,error:valid.error } : {}) };
      });
      const comments = JSON.parse(r.comments_json) as { user: string; text: string; at: number; replyTo: string }[];
      return [{ sourceKey: `${r.account}:${r.post_id}`, postId: r.post_id, at: new Date(r.at).toISOString(), excerpt: r.excerpt, place: r.place, media,
        likes: r.likes, comments: comments.slice(-8).map((c) => ({ by: label(c.user), text: c.text,
          at: c.at ? new Date(c.at).toISOString() : null, replyTo: c.replyTo ? label(c.replyTo) : null })),
        moreComments: Math.max(0, comments.length - 8) }];
    } catch { return []; }
  });
  const analyzed = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_images'").get()
    ? (db.prepare("SELECT count(*) n FROM moments_images m JOIN moments_posts p USING(account,post_id) WHERE p.person_id=? AND m.state='analyzed'").get(id) as {n:number}).n : 0;
  return { coverage: { sourcePosts: totals.n, imageSlots: images.n,
    analyzedImages: analyzed, cachedImages:db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_images'").get()
      ? (db.prepare("SELECT count(*) n FROM moments_images m JOIN moments_posts p USING(account,post_id) WHERE p.person_id=? AND m.thumbnail IS NOT NULL").get(id) as {n:number}).n : 0,
    lastSyncedAt: totals.synced }, timeline };
}

export function mergeMomentSources(db: Database.Database, keep: number, drop: number): void {
  mergeMomentLabels(db, keep, drop);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_posts'").get()) {
    db.prepare("UPDATE moments_posts SET person_id=? WHERE person_id=?").run(keep, drop);
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_cards'").get()) {
    db.prepare("DELETE FROM moments_cards WHERE person_id IN (?, ?)").run(keep, drop);
  }
}
