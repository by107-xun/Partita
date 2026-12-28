import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { TRANSCRIPT_KEEP_MS } from "../screenrec/logic";
import type { CourseFrom } from "./course";
import type { SessionKind, SessionSummary } from "./logic";
import { appCompactDayKey, appHm } from "../timezone";

export type SessionStatus = "等转写" | "总结中" | "好了" | "没听到多少" | "非正式场次" | "本机模型没开" | "出错";

export interface SessionRecord {
  id: string;
  kind: SessionKind;
  fromMs: number;
  toMs: number;
  chars: number;
  status: SessionStatus;
  summary?: SessionSummary;
  reviewRetryAt?: number;
  blocked?: boolean;
  blockWhy?: string;
  course?: string;
  courseFrom?: CourseFrom;
  projectDirs?: { dir: string; files: string[] }[];
  error?: string;
  createdAt: number;
}

let fileOverride: string | null = null;
export function _setSessionDir(dir: string | null): void { fileOverride = dir; cache = null; }
const indexFile = () => (fileOverride ? path.join(fileOverride, "sessions.json") : dataPath("sessions.json"));
const textDir = () => (fileOverride ? path.join(fileOverride, "session-texts") : dataPath("session-texts"));
export const textFileOf = (id: string) => path.join(textDir(), `${id}.txt`);
export const sessionTextsDir = () => textDir();

let cache: SessionRecord[] | null = null;
function load(): SessionRecord[] {
  if (cache) return cache;
  try { const j = JSON.parse(fs.readFileSync(indexFile(), "utf8")) as { items?: SessionRecord[] }; cache = Array.isArray(j.items) ? j.items : []; }
  catch { cache = []; }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${indexFile()}.tmp`, JSON.stringify({ items: cache }), "utf8"); fs.renameSync(`${indexFile()}.tmp`, indexFile()); }
  catch (e) { console.warn("[场次] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
  for (const fn of changeListeners) { try { fn(); } catch {  } }
}

const changeListeners: (() => void)[] = [];
export function onSessionsChanged(fn: () => void): void { changeListeners.push(fn); }

export function deleteSession(id: string): boolean {
  const items = load();
  const i = items.findIndex((s) => s.id === id);
  if (i < 0) return false;
  items.splice(i, 1);
  try { fs.rmSync(textFileOf(id), { force: true }); } catch {  }
  save();
  return true;
}

export function pruneSessions(now = Date.now()): void {
  const items = load();
  const keep = items.filter((s) => now - s.toMs < TRANSCRIPT_KEEP_MS);
  for (const s of items) if (!keep.includes(s)) { try { fs.rmSync(textFileOf(s.id), { force: true }); } catch {  } }
  if (keep.length !== items.length) { cache = keep; save(); }
}

export function newSessionId(kind: SessionKind, fromMs: number): string {
  const d = `${appCompactDayKey(fromMs)}${appHm(fromMs).replace(":", "")}`;
  return `${d}-${kind === "上课" ? "class" : "meeting"}`;
}

export function upsertSession(r: SessionRecord): void {
  const items = load();
  const i = items.findIndex((x) => x.id === r.id);
  if (i >= 0) items[i] = r; else items.push(r);
  save();
}

export function writeSessionText(id: string, text: string): void {
  fs.mkdirSync(textDir(), { recursive: true });
  fs.writeFileSync(textFileOf(id), text, "utf8");
}

export function readSessionText(id: string): string {
  try { return fs.readFileSync(textFileOf(id), "utf8"); } catch { return ""; }
}

export function listSessions(): SessionRecord[] { return [...load()].sort((a, b) => b.fromMs - a.fromMs); }
export function sessionById(id: string): SessionRecord | undefined { return load().find((s) => s.id === id); }
