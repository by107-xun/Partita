import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

export interface SegLabel { event?: string; unrelated?: boolean; chitchat?: boolean; at: number }
export interface EventNote { userTodo?: string; appTask?: string }
export interface LabelFile { segs: Record<string, SegLabel>; events: Record<string, EventNote> }

let fileOverride: string | null = null;
export function _setLabelDir(dir: string | null): void { fileOverride = dir; cache = null; }
const file = () => (fileOverride ? path.join(fileOverride, "event-labels.json") : dataPath("event-labels.json"));

let cache: LabelFile | null = null;
function load(): LabelFile {
  if (cache) return cache;
  try { const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<LabelFile>; cache = { segs: j.segs ?? {}, events: j.events ?? {} }; }
  catch { cache = { segs: {}, events: {} }; }
  return cache;
}
function save(): void {
  if (!cache) return;
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[标事件] 没存成：", e instanceof Error ? e.message : e); }
}

export function labels(): LabelFile { const f = load(); return { segs: { ...f.segs }, events: { ...f.events } }; }

const CHITCHAT_NAMES = new Set(["闲聊", "聊天", "瞎聊"]);

export function setSegLabel(id: string, l: { event?: string; unrelated?: boolean; chitchat?: boolean }, now = Date.now()): void {
  const f = load();
  let event = (l.event ?? "").trim().slice(0, 30);
  let chitchat = !!l.chitchat;
  if (CHITCHAT_NAMES.has(event)) { event = ""; chitchat = true; }
  const unrelated = !!l.unrelated && !chitchat;
  if (!event && !unrelated && !chitchat) delete f.segs[id];
  else if (event) f.segs[id] = { event, at: now };
  else f.segs[id] = { ...(unrelated ? { unrelated: true } : { chitchat: true }), at: now };
  if (event && !f.events[event]) f.events[event] = {};
  pruneEvents(f);
  save();
}

export function setEventNote(name: string, note: EventNote & { rename?: string }): void {
  const f = load();
  const cur = f.events[name] ?? {};
  const to = (note.rename ?? "").trim().slice(0, 30);
  const next: EventNote = {
    ...(note.userTodo !== undefined ? { userTodo: note.userTodo.trim().slice(0, 200) } : cur.userTodo ? { userTodo: cur.userTodo } : {}),
    ...(note.appTask !== undefined ? { appTask: note.appTask.trim().slice(0, 200) } : cur.appTask ? { appTask: cur.appTask } : {}),
  };
  if (to && to !== name) {
    delete f.events[name];
    f.events[to] = { ...(f.events[to] ?? {}), ...next };
    for (const s of Object.values(f.segs)) if (s.event === name) s.event = to;
  } else f.events[name] = next;
  save();
}

function pruneEvents(f: LabelFile): void {
  const used = new Set(Object.values(f.segs).map((s) => s.event).filter(Boolean));
  for (const [k, v] of Object.entries(f.events)) if (!used.has(k) && !v.userTodo && !v.appTask) delete f.events[k];
}
