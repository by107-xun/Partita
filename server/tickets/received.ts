import fs from "node:fs";
import { dataPath } from "../paths";
import { chatLabelOf } from "../goals/ownDone";
import { appHm } from "../timezone";

export const RECEIVED_FILE = "ticket-received.jsonl";

export const RECEIVED_SAID = /收到|已收|收啦|拿到了|拿到啦/;
const SELF_LABEL = "我（主人自己）";

export function isReceivedLine(quote: string): boolean {
  const q = quote.trim();
  return !q.startsWith(SELF_LABEL) && RECEIVED_SAID.test(q);
}

type Row =
  | { todoId: number; kind: "seen"; at: number; quote: string; from: string }
  | { todoId: number; kind: "asked"; at: number }
  | { todoId: number; kind: "answer"; at: number; answer: "yes" | "no" };

let fileOverride: string | null = null;
export function _setReceivedFile(f: string | null): void { fileOverride = f; cache = null; }
const file = () => fileOverride ?? dataPath(RECEIVED_FILE);

let cache: Row[] | null = null;
function load(): Row[] {
  if (cache) return cache;
  cache = [];
  let text = "";
  try { text = fs.readFileSync(file(), "utf8"); } catch { return cache; }
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as Row; if (Number.isInteger(r?.todoId) && r.kind) cache.push(r); } catch {  }
  }
  return cache;
}
function add(r: Row): boolean {
  try { fs.appendFileSync(file(), JSON.stringify(r) + "\n", "utf8"); }
  catch (e) { console.warn("[一张单] 「对方收到了」没记上（不影响别的）：", e instanceof Error ? e.message : e); return false; }
  load().push(r);
  return true;
}
const rowsOf = (todoId: number) => load().filter((r) => r.todoId === todoId);

export interface Received { quote: string; from: string; at: number }

export function receivedFor(todoId: number): Received | undefined {
  const last = rowsOf(todoId).at(-1);
  return last?.kind === "seen" ? { quote: last.quote, from: last.from, at: last.at } : undefined;
}

export function noteReceived(todoId: number, quote: string, from: string, at = Date.now()): boolean {
  if (receivedFor(todoId)) return false;
  return add({ todoId, kind: "seen", at, quote: quote.replace(/\s+/g, " ").slice(0, 80), from });
}
export function markReceivedAsked(todoId: number, at = Date.now()): void { if (receivedFor(todoId)) add({ todoId, kind: "asked", at }); }
export function noteReceivedAnswer(todoId: number, answer: "yes" | "no", at = Date.now()): void {
  const rows = rowsOf(todoId);
  if (rows.some((r) => r.kind === "seen") && rows.at(-1)?.kind !== "answer") add({ todoId, kind: "answer", at, answer });
}

export function receivedScore(): { seen: number; right: number; early: number; open: number } {
  const byTodo = new Map<number, Row[]>();
  for (const r of load()) byTodo.set(r.todoId, [...(byTodo.get(r.todoId) ?? []), r]);
  let seen = 0, right = 0, early = 0, open = 0;
  for (const rows of byTodo.values()) {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].kind !== "seen") continue;
      seen++;
      const ans = rows.slice(i + 1).find((r) => r.kind === "answer" || r.kind === "seen");
      if (ans?.kind === "answer") { if (ans.answer === "yes") right++; else early++; } else open++;
    }
  }
  return { seen, right, early, open };
}

export function receivedBrief(what: string, r: Received): string {
  const hm = appHm(r.at);
  const chat = chatLabelOf(r.from) || r.from;
  return `【待办·像是办完了】${hm} 前后对方在「${chat}」回了「${r.quote.slice(0, 40)}」，他的待办「${what}」像是对方已经收到了。`
    + `用一句话问他这件是不是办完了，提一下你看到对方回了收到；他说是，你就会把它从待办里划掉。`
    + `别说你已经划掉了，也别说一定办完了。`;
}
