import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { appDayKey } from "../timezone";
import { addTodo } from "../todos";

export interface BorderlineTodoItem {
  id: string;
  dayKey: string;
  what: string;
  quote: string;
  source: string;
  dueHint: string;
  dropReason: string;
  status: "pending" | "added" | "dismissed";
  at: number;
}

interface SafetyNetFile {
  version: 1;
  dayKey: string;
  items: BorderlineTodoItem[];
}

const MAX_DAILY_ITEMS = 12;
const MAX_SHOWN_ITEMS = 5;

let fileOverride: string | null = null;
export function _setSafetyNetFileForTest(p: string | null): void {
  fileOverride = p;
}

function storePath(): string {
  return fileOverride ?? dataPath("nightly-todo-safetynet.json");
}

function normFlat(s: string): string {
  return String(s || "").toLowerCase().replace(/[\s，。！？、：；"'“”（）()【】\[\]]+/g, "");
}

function loadStore(now = Date.now()): SafetyNetFile {
  const today = appDayKey(now);
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<SafetyNetFile>;
    if (raw.dayKey === today && Array.isArray(raw.items)) {
      return { version: 1, dayKey: today, items: raw.items.slice(0, MAX_DAILY_ITEMS) };
    }
  } catch {  }
  return { version: 1, dayKey: today, items: [] };
}

function saveStore(st: SafetyNetFile): void {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

export function recordBorderlineTodoCandidate(
  input: {
    what: string;
    quote: string;
    source: string;
    dueHint?: string;
    dropReason: string;
  },
  now = Date.now(),
): BorderlineTodoItem | null {
  const what = String(input.what || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const quote = String(input.quote || "").replace(/\s+/g, " ").trim().slice(0, 140);
  if (what.length < 3) return null;

  const st = loadStore(now);
  const nw = normFlat(what);
  if (st.items.some((x) => normFlat(x.what) === nw)) return null;

  const id = `sn_${crypto.createHash("sha1").update(`${st.dayKey}:${nw}`).digest("hex").slice(0, 10)}`;
  const item: BorderlineTodoItem = {
    id,
    dayKey: st.dayKey,
    what,
    quote,
    source: String(input.source || "对话").trim().slice(0, 36),
    dueHint: String(input.dueHint || "").trim().slice(0, 32),
    dropReason: String(input.dropReason || "边界过滤").trim().slice(0, 48),
    status: "pending",
    at: now,
  };
  st.items = [item, ...st.items].slice(0, MAX_DAILY_ITEMS);
  saveStore(st);
  return item;
}

export function getNightlySafetyNetView(now = Date.now()): {
  dayKey: string;
  pendingCount: number;
  items: BorderlineTodoItem[];
} {
  const st = loadStore(now);
  const pending = st.items.filter((x) => x.status === "pending");
  return {
    dayKey: st.dayKey,
    pendingCount: pending.length,
    items: pending.slice(0, MAX_SHOWN_ITEMS),
  };
}

export function decideNightlySafetyNetItem(
  id: string,
  decision: "add" | "dismiss",
  opts?: {
    now?: number;
    addTodoFn?: (what: string, originNote: string, dueAt?: string) => boolean;
  },
): { ok: boolean; message: string; item?: BorderlineTodoItem } {
  const now = opts?.now ?? Date.now();
  const st = loadStore(now);
  const item = st.items.find((x) => x.id === id);
  if (!item) return { ok: false, message: "未找到这条今日兜底项（可能已跨天清零）" };

  if (decision === "dismiss") {
    item.status = "dismissed";
    saveStore(st);
    return { ok: true, item, message: `已确认不算待办：「${item.what}」` };
  }

  const originNote = `睡前兜底补录（${item.source}｜原句：${item.quote || item.what}）`;
  const dueIso = /^\d{4}-\d{2}-\d{2}/.test(item.dueHint) ? item.dueHint : undefined;
  const added = opts?.addTodoFn
    ? opts.addTodoFn(item.what, originNote, dueIso)
    : addTodo({
        what: item.what,
        origin: "told",
        originNote,
        dueAt: dueIso,
        confidence: null,
        discharge: dueIso ? "at_time" : "on_say_done",
      });

  if (!added) {
    item.status = "added";
    saveStore(st);
    return { ok: true, item, message: `这条待办似乎已经在列表里了：「${item.what}」` };
  }
  item.status = "added";
  saveStore(st);
  return { ok: true, item, message: `已补进正式待办：「${item.what}」` };
}
