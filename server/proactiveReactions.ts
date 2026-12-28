import fs from "node:fs";
import { dataPath } from "./paths";

export type ReactionOutcome = "pending" | "replied" | "annoyed" | "ignored";

export interface ProactiveReaction {
  at: number;
  said: string;
  activity: string;
  focus: number;
  topic?: string;
  outcome: ReactionOutcome;
  reply?: string;
  resolvedAt?: number;
}

export const REPLY_WINDOW_MS = 10 * 60_000;
const MAX_KEEP = 500;
const ANNOYED = /别吵|别烦|安静点|安静一下|闭嘴|别打扰|不要打扰|别打岔|待会再说|等会再说|回头再说|现在没空|忙着呢|在忙|别说了|烦死了|吵死了/;

export function classifyReply(text: string): "replied" | "annoyed" {
  return ANNOYED.test(text) ? "annoyed" : "replied";
}

const file = () => dataPath("proactive-reactions.json");
let cache: ProactiveReaction[] | null = null;
let persist = true;

function load(): ProactiveReaction[] {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), "utf8")) as ProactiveReaction[]; } catch { cache = []; }
  if (!Array.isArray(cache)) cache = [];
  return cache;
}
function save(): void {
  if (!persist) return;
  const f = file();
  try {
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(load().slice(-MAX_KEEP), null, 1), "utf8");
    fs.renameSync(`${f}.tmp`, f);
  } catch (e) { console.warn("[反应] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

function settle(now: number): boolean {
  let changed = false;
  for (const r of load()) {
    if (r.outcome === "pending" && now - r.at > REPLY_WINDOW_MS) { r.outcome = "ignored"; r.resolvedAt = r.at + REPLY_WINDOW_MS; changed = true; }
  }
  return changed;
}

let nextTopic = "";
export function tagNextProactive(topic: string): void { nextTopic = topic; }

export function lastAnnoyedAt(): number {
  let at = 0;
  for (const r of load()) if (r.outcome === "annoyed" && (r.resolvedAt ?? r.at) > at) at = r.resolvedAt ?? r.at;
  return at;
}

export function noteProactiveSaid(said: string, ctx: { activity: string; focus: number }, now = Date.now()): void {
  settle(now);
  for (const r of load()) if (r.outcome === "pending") { r.outcome = "ignored"; r.resolvedAt = now; }
  const topic = nextTopic; nextTopic = "";
  load().push({ at: now, said: said.trim().slice(0, 80), activity: ctx.activity, focus: Math.round(ctx.focus * 100) / 100, ...(topic ? { topic } : {}), outcome: "pending" });
  save();
}

export function noteOwnerSpoke(text: string, now = Date.now()): void {
  const changed = settle(now);
  const pending = [...load()].reverse().find((r) => r.outcome === "pending");
  if (!pending) { if (changed) save(); return; }
  pending.outcome = classifyReply(text);
  pending.reply = text.trim().slice(0, 80);
  pending.resolvedAt = now;
  save();
}

export function listReactions(limit = 100, now = Date.now()): ProactiveReaction[] {
  if (settle(now)) save();
  return load().slice(-limit).reverse();
}

export function resetReactionsForTest(rows: ProactiveReaction[] = []): void { cache = rows; persist = false; nextTopic = ""; }
