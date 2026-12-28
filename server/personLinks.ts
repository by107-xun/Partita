import { peopleDb } from "./people";
import { linksForNames, personDetail } from "./peopleGraph";

export interface LinkView { id: number; label: string; text: string; quote: string; confirmed: boolean; a: number; b: number }

export const cleanRel = (r: string) => r.trim().replace(/^(是|为)/, "").replace(/^(他|她|你|我|它)(们)?的/, "").replace(/[的了]$/, "").slice(0, 8);

export function noteLink(a: number, b: number, rel: string, quote: string, now = Date.now()): boolean {
  const db = peopleDb();
  const r = cleanRel(rel);
  if (!db || !a || !b || a === b || r.length < 2) return false;
  if (db.prepare("select 1 from person_links where a_id = ? and b_id = ? and confirmed = 1").get(a, b)) return false;
  db.prepare(`insert into person_links (a_id, b_id, rel, quote, source, confirmed, at) values (?, ?, ?, ?, 'guess', 0, ?)
    on conflict(a_id, b_id) do update set rel = excluded.rel, quote = excluded.quote, at = excluded.at`).run(a, b, r, quote.slice(0, 80), new Date(now).toISOString());
  return true;
}

export function answerLink(a: number, b: number, ok: boolean): void {
  const db = peopleDb();
  if (!db) return;
  if (ok) db.prepare("update person_links set confirmed = 1 where a_id = ? and b_id = ?").run(a, b);
  else db.prepare("delete from person_links where a_id = ? and b_id = ?").run(a, b);
}

export function linksOf(id: number): LinkView[] {
  const db = peopleDb();
  if (!db) return [];
  const label = (x: number) => (db.prepare("select label from people where id = ?").get(x) as { label: string } | undefined)?.label ?? "?";
  const rows = db.prepare("select a_id, b_id, rel, quote, confirmed from person_links where a_id = ? or b_id = ? order by confirmed desc, at desc limit 20").all(id, id) as
    { a_id: number; b_id: number; rel: string; quote: string; confirmed: number }[];
  return rows.map((r) => {
    const other = r.a_id === id ? r.b_id : r.a_id;
    const text = r.a_id === id ? `是「${label(r.b_id)}」的${r.rel}` : `「${label(r.a_id)}」是他的${r.rel}`;
    return { id: other, label: label(other), text, quote: r.quote, confirmed: r.confirmed === 1, a: r.a_id, b: r.b_id };
  });
}

export function personByExactName(name: string): number {
  const n = name.trim();
  if (n.length < 2) return 0;
  const hits = linksForNames([n]).filter((l) => {
    const d = personDetail(l.id);
    return !!d && (d.label === n || d.calledAs.includes(n) || d.nicks.some((x) => x.nick === n));
  });
  return hits.length === 1 ? hits[0].id : 0;
}

export function parseLinks(raw: unknown, chatText: string, resolve: (name: string) => number): { a: number; b: number; rel: string; quote: string }[] {
  if (!Array.isArray(raw)) return [];
  const all = chatText.replace(/\s+/g, "");
  const out: { a: number; b: number; rel: string; quote: string }[] = [];
  for (const it of raw.slice(0, 5)) {
    const o = (it ?? {}) as Record<string, unknown>;
    const quote = String(o.quote ?? "").trim();
    const rel = cleanRel(String(o.rel ?? ""));
    if (!quote || rel.length < 2 || !all.includes(quote.replace(/\s+/g, ""))) continue;
    const a = resolve(String(o.a ?? "")), b = resolve(String(o.b ?? ""));
    if (!a || !b || a === b) continue;
    out.push({ a, b, rel, quote: quote.slice(0, 80) });
  }
  return out;
}
