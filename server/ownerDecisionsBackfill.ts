import fs from "node:fs";
import path from "node:path";
import { DECISIONS_FILE, type OwnerDecision, offerOrigin, readDecisions } from "./ownerDecisions";
import { dataDir, dataPath } from "./paths";
import { WHY_LABEL } from "./screenrec/ownerQuotes";

interface EventOfferLike { id: string; ask: string; task: string; from: string; why: string; at: number }
interface OfferItemLike { atMs: number; text: string; why: string; title: string }
interface OfferLike { id: number; toMs: number; source: string; items: OfferItemLike[]; state: string; decidedAt?: string; todoIds?: number[] }
interface TodoLike { id: number; what: string; originNote: string }

function localIso(day: string, hms: string): string {
  return new Date(`${day}T${hms}`).toISOString();
}

export function decisionsFromLog(day: string, text: string, offers: readonly EventOfferLike[] = []): OwnerDecision[] {
  const out: OwnerDecision[] = [];
  let lastConsoleYes: { at: number; task: string } | null = null;
  const find = (s: string) => offers.find((o) => o.ask === s || o.task === s);
  for (const line of text.split("\n")) {
    const m = /^\[(\d\d:\d\d:\d\d)\] \[提议\] (主人在控制台点了「(去办|不用)」|主人点头了 → 交给 dsh)：(.+?)\s*$/.exec(line);
    if (!m) continue;
    const at = localIso(day, m[1]);
    const what = m[4];
    const o = find(what);
    const extra = o ? { origin: offerOrigin(o.id), from: o.from, why: o.why, offeredAt: new Date(o.at).toISOString(), id: o.id } : {};
    if (m[3] === "去办") {
      lastConsoleYes = { at: Date.parse(at), task: what };
      out.push({ at, kind: "work_offer", via: "console", choice: "yes", ...(o ? { ask: o.ask } : {}), task: what, ...extra, backfill: "log" });
    } else if (m[3] === "不用") {
      out.push({ at, kind: "work_offer", via: "console", choice: "no", ask: what, ...(o ? { task: o.task } : {}), ...extra, backfill: "log" });
    } else {
      if (lastConsoleYes && lastConsoleYes.task === what && Date.parse(at) - lastConsoleYes.at <= 60_000) { lastConsoleYes = null; continue; }
      out.push({ at, kind: "work_offer", via: "voice", choice: "yes", ...(o ? { ask: o.ask } : {}), task: what, ...extra, backfill: "log" });
    }
  }
  return out;
}

export function decisionsFromOffers(offers: readonly OfferLike[], todos: readonly TodoLike[] = []): OwnerDecision[] {
  const out: OwnerDecision[] = [];
  for (const o of offers) {
    if (o.state !== "done" || !o.decidedAt) continue;
    const ids = o.todoIds ?? [];
    const mine = todos.filter((t) => ids.includes(t.id));
    o.items.forEach((it) => {
      let choice: OwnerDecision["choice"];
      let todoId: number | undefined;
      if (!ids.length) choice = "no";
      else if (ids.length === o.items.length) { choice = "yes"; todoId = ids[o.items.indexOf(it)]; }
      else {
        const t = mine.find((x) => x.originNote.includes(it.text.slice(0, 40)));
        choice = t ? "yes" : "no";
        todoId = t?.id;
      }
      out.push({
        at: o.decidedAt!, kind: "todo_offer", via: "unknown", choice, from: o.source, offeredAt: new Date(o.toMs).toISOString(), id: String(o.id),
        title: it.title, quote: it.text.slice(0, 200), reason: (WHY_LABEL as Record<string, string>)[it.why] ?? it.why, ...(todoId ? { todoId } : {}), backfill: "offers-file",
      });
    });
  }
  return out;
}

export function mergeBackfill(existing: readonly OwnerDecision[], backfill: readonly OwnerDecision[]): OwnerDecision[] {
  const live = existing.filter((d) => !d.backfill);
  const cutoff = live.length ? Math.min(...live.map((d) => Date.parse(d.at))) : Infinity;
  return [...live, ...backfill.filter((d) => Date.parse(d.at) < cutoff)].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

async function main(): Promise<void> {
  const dir = dataDir();
  const offers = readJson<{ items: EventOfferLike[] }>(path.join(dir, "event-offers.json"), { items: [] }).items;
  const fromLogs: OwnerDecision[] = [];
  const logDir = path.join(dir, "logs");
  for (const f of fs.existsSync(logDir) ? fs.readdirSync(logDir).sort() : []) {
    const m = /^brain-(\d{4}-\d\d-\d\d)\.log$/.exec(f);
    if (m) fromLogs.push(...decisionsFromLog(m[1], fs.readFileSync(path.join(logDir, f), "utf8"), offers));
  }
  let todos: TodoLike[] = [];
  try {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(path.join(dir, "memory.db"), { readonly: true, fileMustExist: true });
    todos = (db.prepare("select id, what, origin_note as originNote from todos").all() as TodoLike[]);
    db.close();
  } catch {  }
  const fromOffers = decisionsFromOffers(readJson<OfferLike[]>(path.join(dir, "screenrec-offers.json"), []), todos);
  const merged = mergeBackfill(readDecisions(), [...fromLogs, ...fromOffers]);
  const file = dataPath(DECISIONS_FILE);
  fs.writeFileSync(`${file}.tmp`, merged.map((d) => JSON.stringify(d)).join("\n") + (merged.length ? "\n" : ""), "utf8");
  fs.renameSync(`${file}.tmp`, file);
  const n = (k: string, c: string) => merged.filter((d) => d.kind === k && d.choice === c).length;
  console.log(`[点头账] 补完：${file}`);
  console.log(`  提议帮忙：去办 ${n("work_offer", "yes")}、不用 ${n("work_offer", "no")}`);
  console.log(`  记进待办：记了 ${n("todo_offer", "yes")}、没记 ${n("todo_offer", "no")}、没问到 ${n("todo_offer", "not_asked")}`);
  console.log(`  其中补的老账 ${merged.filter((d) => d.backfill).length} 行、实时记的 ${merged.filter((d) => !d.backfill).length} 行`);
}

if (process.argv[1] && /ownerDecisionsBackfill\.ts$/.test(process.argv[1])) void main();
