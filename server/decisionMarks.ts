import { createHash } from "node:crypto";
import fs from "node:fs";
import type { OwnerDecision } from "./ownerDecisions";
import { dataPath } from "./paths";
import { appAtDayKey } from "./timezone";

export type DecisionMarkLabel = "yes" | "no" | "unsure" | "quick";
export interface DecisionItemView {
  key: string;
  kind: "work_offer" | "todo_offer";
  atMs: number;
  from: string;
  text: string;
  detail: string;
  why: string;
  origin: string;
  answers: string[];
}
export interface DecisionMarkView { label: DecisionMarkLabel | null; note: string; at: number }

export const MARKS_FILE = "owner-decision-marks.jsonl";
const NOTE_MAX = 500;
const KEY_RE = /^[ot]:[0-9a-f]{16}$/;
const LABELS: readonly DecisionMarkLabel[] = ["yes", "no", "unsure", "quick"];

const norm = (s: string | undefined) => (s ?? "").replace(/\s+/g, "");
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);
export const offerKey = (text: string) => `o:${hash(norm(text))}`;
export const todoKey = (title: string | undefined, quote: string | undefined) => `t:${hash(`${norm(title)}|${norm(quote)}`)}`;

const ms = (iso: string | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : 0; };

const ORIGIN: Record<string, string> = { event: "听到看到的事", goal: "你在推进的事", promise: "它答应过的", route: "你说的话", event_todo: "事件线" };
const offerAnswer = (d: OwnerDecision) => (d.dryRun ? "只记不办" : d.choice === "yes" ? "去办" : d.choice === "no" ? "不用" : "没问到");
const todoAnswer = (d: OwnerDecision) => (d.choice === "yes" ? "记了" : d.choice === "no" ? "没记" : "没问到");

export interface LoggedOffer { atMs: number; from: string; ask: string; task: string }

const LOG_OFFER = /\[提议·事情里来的\] 从「(.*?)」想到一件：(.+?)（(?:点头后做：(.*?)｜要紧|要交文件)/;
const LOG_CLOCK = /(\d{2}:\d{2}:\d{2})/;

export function offersFromLog(text: string, day: string): LoggedOffer[] {
  const out: LoggedOffer[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes("想到一件：")) continue;
    const m = LOG_OFFER.exec(line);
    if (!m) continue;
    const clock = LOG_CLOCK.exec(line.slice(0, m.index))?.[1] ?? "00:00:00";
    out.push({ atMs: appAtDayKey(day, clock) || 0, from: m[1], ask: m[2], task: m[3] ?? "" });
  }
  return out;
}

export function buildDecisionItems(rows: readonly OwnerDecision[], logged: readonly LoggedOffer[]): DecisionItemView[] {
  const items = new Map<string, DecisionItemView>();
  for (const d of rows) {
    if (d.kind === "work_offer") {
      const text = d.ask || d.task || "";
      if (!norm(text)) continue;
      const key = offerKey(text);
      const e = items.get(key) ?? { key, kind: "work_offer" as const, atMs: ms(d.offeredAt) || ms(d.at), from: "", text, detail: "", why: "", origin: "", answers: [] };
      e.answers.push(offerAnswer(d));
      e.from ||= d.from ?? "";
      e.detail ||= d.ask ? d.task ?? "" : "";
      e.why ||= d.why ?? "";
      e.origin ||= ORIGIN[d.origin ?? ""] ?? "";
      items.set(key, e);
    } else if (d.kind === "todo_offer") {
      if (!norm(d.title) && !norm(d.quote)) continue;
      const key = todoKey(d.title, d.quote);
      const e = items.get(key) ?? { key, kind: "todo_offer" as const, atMs: ms(d.offeredAt) || ms(d.at), from: d.from ?? "", text: d.title ?? "", detail: d.quote ?? "", why: d.reason ?? "", origin: "", answers: [] };
      e.answers.push(todoAnswer(d));
      items.set(key, e);
    }
  }
  for (const l of logged) {
    if (!norm(l.ask)) continue;
    const key = offerKey(l.ask);
    if (items.has(key)) continue;
    items.set(key, { key, kind: "work_offer", atMs: l.atMs, from: l.from, text: l.ask, detail: l.task, why: "", origin: ORIGIN.event, answers: [] });
  }
  return [...items.values()].sort((a, b) => a.atMs - b.atMs);
}

const MAX_LOG_CACHE = 60;
const logCache = new Map<string, { size: number; offers: LoggedOffer[] }>();

export async function loggedOffers(dir = dataPath("logs")): Promise<LoggedOffer[]> {
  let names: string[];
  try { names = await fs.promises.readdir(dir); } catch { return []; }
  const liveFiles = new Set<string>();
  const out: LoggedOffer[] = [];
  for (const name of names.sort()) {
    const day = /^brain-(\d{4}-\d{2}-\d{2})/.exec(name)?.[1];
    if (!day) continue;
    const file = `${dir}/${name}`;
    liveFiles.add(file);
    try {
      const { size } = await fs.promises.stat(file);
      let hit = logCache.get(file);
      if (!hit || hit.size !== size) {
        hit = { size, offers: offersFromLog(await fs.promises.readFile(file, "utf8"), day) };
        if (logCache.has(file)) logCache.delete(file);
        else if (logCache.size >= MAX_LOG_CACHE) {
          const oldest = logCache.keys().next().value;
          if (oldest !== undefined) logCache.delete(oldest);
        }
        logCache.set(file, hit);
      }
      out.push(...hit.offers);
    } catch {  }
  }
  for (const f of logCache.keys()) if (f.startsWith(`${dir}/`) && !liveFiles.has(f)) logCache.delete(f);
  return out;
}

let fileOverride: string | null = null;
export function _setMarksFile(file: string | null): void { fileOverride = file; }
const marksFile = () => fileOverride ?? dataPath(MARKS_FILE);

interface MarkLine { key: string; label: DecisionMarkLabel | null; note: string; at: number }

export function marksFromLines(text: string): Record<string, DecisionMarkView> {
  const best = new Map<string, MarkLine>();
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const l = JSON.parse(raw) as MarkLine;
      if (!KEY_RE.test(l.key) || typeof l.at !== "number") continue;
      const cur = best.get(l.key);
      if (!cur || l.at >= cur.at) best.set(l.key, l);
    } catch {  }
  }
  const out: Record<string, DecisionMarkView> = {};
  for (const [k, l] of best) if (l.label || l.note) out[k] = { label: l.label, note: l.note ?? "", at: l.at };
  return out;
}

export function decisionMarks(): Record<string, DecisionMarkView> {
  try { return marksFromLines(fs.readFileSync(marksFile(), "utf8")); } catch { return {}; }
}

export type SaveMark = { ok: true; mark: DecisionMarkView | null } | { ok: false; why: string };

export function saveDecisionMark(input: { key: unknown; label: unknown; note: unknown; at: unknown }): SaveMark {
  const key = String(input.key ?? "");
  if (!KEY_RE.test(key)) return { ok: false, why: "这一条的编号不对" };
  const asked = LABELS.includes(input.label as DecisionMarkLabel) ? (input.label as DecisionMarkLabel) : null;
  const label = asked === "quick" && !key.startsWith("o:") ? null : asked;
  const note = String(input.note ?? "").trim().slice(0, NOTE_MAX);
  const at = Number(input.at);
  if (!Number.isFinite(at) || at <= 0) return { ok: false, why: "时间不对" };
  const marks = decisionMarks();
  const cur = marks[key];
  if (cur && cur.at > at) return { ok: true, mark: cur };
  try {
    fs.appendFileSync(marksFile(), `${JSON.stringify({ key, label, note, at } satisfies MarkLine)}\n`, "utf8");
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true, mark: label || note ? { label, note, at } : null };
}
