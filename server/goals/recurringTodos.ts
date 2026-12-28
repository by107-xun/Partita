import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { addTodo, listTodos, onTodoClosed, openTodos, todoById, type TodoRow } from "../todos";
import { appAtDayKey, appDayKey, appHm, appMdHm, appParts, appWeekIndex } from "../timezone";
import { eventChatLines } from "../observed/store";
import { listSegments } from "../observed/segments";
import { holidayOf } from "./cnHolidays";
import { clockOf } from "./routines";
import {
  applyTurnRollover,
  computeNextTurnDueAt,
  listTurnTrackedTodos,
  recentTurnRollovers,
  runTurnRolloverSweep,
} from "./turnRollover";

const DAY_MS = 86_400_000;
const SPAWN_HORIZON_DAYS = 6;

const RECUR_CADENCE_RE = /每周|每个?(?:星期|礼拜)|每逢周|固定(?:在)?周[一二三四五六日天]|每双周|隔周|周周/;
const RECUR_DELIVERABLE_RE = /汇报|周报|组会|例会|进度|总结|PPT|讲稿|作业|阅读笔记|读书报告|文献汇报|打卡|签到|交材料|提交|发群|分享|研讨|讨论会/i;
const RECUR_NOISE_RE = /[?？]|(?:吗|呢)[。!！~]*$|不用再|取消了|停开了|放假/;
const RECUR_SPECULATIVE_RE = /好像|似乎|应该|大概|估计|可能|或许|貌似|听说|据说|感觉|印象里|印象中|不确定|说不定|记不清|不知道|(?:是|来|去|走|做|交|讲|报|听|看|说|有|要|能|会)?吧(?=$|[，,。！!、\s])/;
const RECUR_THIRD_PARTY_RE = /(?:^|[，,、\s])(?:他|她|它|他们|她们|人家|隔壁组|别组)[^，,。！!；;\n]{0,8}(?:每周|每个?(?:星期|礼拜)|每双周|隔周|周周)/;
const RECUR_GROUP_ASSIGN_RE = /(?:叫|让|要求|通知|安排|组织|召集)(?:大家|你们|我们|全员|各位|每组|小组)/;
const RECUR_COMMITMENT_CUE_RE = /(?:以后|今后|固定|统一|都要|必须|务必|记得|需要|提交|上交|发群|交到|交至|打卡|签到|参加|准备|轮流|定在)/;
const WEEKDAY_MAP: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const WEEKDAY_LABEL = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export interface RecurringTodoRule {
  id: string;
  title: string;
  cadence: "weekly" | "biweekly";
  weekdays: number[];
  time: string;
  leadMin: number;
  skipHolidays: boolean;
  active: boolean;
  autoDetected: boolean;
  source: string;
  quote: string;
  lastTodoId?: number;
  lastSpawnedDay?: string;
  createdAt: number;
}

export interface RecurringTodoView extends RecurringTodoRule {
  cadenceText: string;
  nextDueAt: string;
  nextDueLabel: string;
  hasOpenTodo: boolean;
  openTodoId?: number;
}

interface RecurringStoreFile {
  rules: RecurringTodoRule[];
  dismissedKeys: string[];
  lastScanAt: number;
}

let dirOverride: string | null = null;
let storeCache: RecurringStoreFile | null = null;
let onTodosChanged: (() => void) | null = null;
let hookInstalled = false;

export function _setRecurringTodosDir(dir: string | null): void {
  dirOverride = dir;
  storeCache = null;
}

export function setOnRecurringTodosChanged(fn: (() => void) | null): void {
  onTodosChanged = fn;
}

function storePath(): string {
  return dirOverride ? path.join(dirOverride, "recurring-todos.json") : dataPath("recurring-todos.json");
}

function loadStore(): RecurringStoreFile {
  if (storeCache) return storeCache;
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<RecurringStoreFile>;
    storeCache = {
      rules: Array.isArray(j.rules) ? j.rules : [],
      dismissedKeys: Array.isArray(j.dismissedKeys) ? j.dismissedKeys : [],
      lastScanAt: Number(j.lastScanAt) || 0,
    };
  } catch {
    storeCache = { rules: [], dismissedKeys: [], lastScanAt: 0 };
  }
  return storeCache;
}

function saveStore(): void {
  if (!storeCache) return;
  try {
    const p = storePath();
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(storeCache, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[周期待办] 保存失败：", e instanceof Error ? e.message : e);
  }
}

export function normalizeRecurringKey(title: string): string {
  return title
    .replace(/\d{1,2}\s*[月./-]\s*\d{1,2}\s*[日号]?/g, "")
    .replace(/第\s*[0-9一二两三四五六七八九十百]+\s*[周次轮期]/g, "")
    .replace(/(?:每周|每个?(?:星期|礼拜)|每双周|隔周|本周|这周|下周|周[一二三四五六日天]|星期[一二三四五六日天])/g, "")
    .replace(/[\s·・\-—_()（）【】\[\]「」"'，,。、:：]/g, "")
    .toLowerCase();
}

export function formatCadenceText(rule: Pick<RecurringTodoRule, "cadence" | "weekdays" | "time">): string {
  const prefix = rule.cadence === "biweekly" ? "每双周" : "每周";
  const days = (rule.weekdays.length ? rule.weekdays : [1])
    .map((d) => WEEKDAY_LABEL[d] ?? "")
    .filter(Boolean)
    .join("、");
  return `${prefix} ${days} ${rule.time}`;
}

export function nextRecurringDueAt(
  rule: Pick<RecurringTodoRule, "cadence" | "weekdays" | "time" | "skipHolidays">,
  now: number,
  afterDayKey?: string,
): { dueAt: string; dayKey: string } {
  const days = rule.weekdays.length ? rule.weekdays : [1];
  const hhmm = /^\d{2}:\d{2}$/.test(rule.time) ? rule.time : "09:00";
  const minOffsetDays = afterDayKey
    ? (rule.cadence === "biweekly" ? 10 : 1)
    : 0;
  const baseMs = afterDayKey ? appAtDayKey(afterDayKey, "00:00") : now;

  for (let d = minOffsetDays; d <= 45; d++) {
    const probeMs = baseMs + d * DAY_MS;
    const dayKey = appDayKey(probeMs);
    if (afterDayKey && dayKey <= afterDayKey) continue;
    const parts = appParts(probeMs);
    const wd = parts.weekday === 0 ? 7 : parts.weekday;
    if (!days.includes(wd)) continue;
    if (rule.skipHolidays && holidayOf(dayKey)?.kind === "休") continue;
    const dueMs = appAtDayKey(dayKey, hhmm);
    if (!afterDayKey && dueMs <= now + 5 * 60_000) continue;
    return { dueAt: new Date(dueMs).toISOString(), dayKey };
  }
  const fallbackDay = appDayKey(now + 7 * DAY_MS);
  return { dueAt: new Date(appAtDayKey(fallbackDay, hhmm)).toISOString(), dayKey: fallbackDay };
}

function extractWeekdays(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?:每周|周|星期|礼拜)([一二三四五六日天])/g)) {
    const n = WEEKDAY_MAP[m[1]];
    if (n && !out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => a - b);
}

function cleanRuleTitle(raw: string): string {
  let s = raw
    .replace(/^[^：:\n]{1,20}[：:]\s*/, "")
    .replace(/^(?:提醒一下|通知一下|大家注意|以后|今后|从下周起|从本周起|记住|记得)[，,、\s]*/g, "")
    .replace(/[。！!；;]+.*$/, "")
    .trim();
  if (s.length > 42) s = s.slice(0, 42).trim();
  return s;
}

export function extractRecurringFromLines(
  lines: ReadonlyArray<{ text: string; source: string; at: number }>,
  entries: readonly TimetableEntry[] = [],
): Omit<RecurringTodoRule, "id" | "createdAt">[] {
  const out: Omit<RecurringTodoRule, "id" | "createdAt">[] = [];
  const seenKeys = new Set<string>();
  for (const ln of lines) {
    const body = ln.text.replace(/^[^：:\n]{1,20}[：:]\s*/, "").trim();
    if (body.length < 6 || body.length > 180) continue;
    if (!RECUR_CADENCE_RE.test(body) || !RECUR_DELIVERABLE_RE.test(body) || RECUR_NOISE_RE.test(body)) continue;
    if (RECUR_SPECULATIVE_RE.test(body)) continue;
    if (RECUR_THIRD_PARTY_RE.test(body) && !RECUR_GROUP_ASSIGN_RE.test(body)) continue;
    const title = cleanRuleTitle(body);
    const key = normalizeRecurringKey(title);
    if (key.length < 3 || seenKeys.has(key)) continue;

    let weekdays = extractWeekdays(body);
    let time = clockOf(body);
    const matchedCourse = (!weekdays.length || !time)
      ? entries.find((e) => e.course.length >= 2 && body.includes(e.course))
      : undefined;
    if (matchedCourse) {
      if (!weekdays.length) weekdays = [matchedCourse.weekday];
      if (!time && matchedCourse.start) time = matchedCourse.start;
    }
    const hasAnchor = weekdays.length > 0 || Boolean(matchedCourse) || (Boolean(time) && RECUR_COMMITMENT_CUE_RE.test(body));
    if (!hasAnchor) continue;
    if (!weekdays.length) weekdays = /周报|总结|作业/.test(body) ? [5] : [1];
    if (!time) time = /周报|总结|作业/.test(body) ? "18:00" : "09:30";

    seenKeys.add(key);
    out.push({
      title,
      cadence: /每双周|隔周/.test(body) ? "biweekly" : "weekly",
      weekdays,
      time,
      leadMin: 45,
      skipHolidays: true,
      active: false,
      autoDetected: true,
      source: ln.source || "对话整理",
      quote: body.slice(0, 90),
    });
  }
  return out;
}

export function extractRecurringFromTodoHistory(
  todos: readonly TodoRow[],
): Omit<RecurringTodoRule, "id" | "createdAt">[] {
  const groups = new Map<string, { weeks: Set<number>; rows: TodoRow[] }>();
  for (const t of todos) {
    if (t.state === "invalid" || !t.dueAt) continue;
    if (!RECUR_DELIVERABLE_RE.test(t.what)) continue;
    const ms = Date.parse(t.dueAt);
    if (!Number.isFinite(ms)) continue;
    const key = normalizeRecurringKey(t.what);
    if (key.length < 3) continue;
    let g = groups.get(key);
    if (!g) {
      g = { weeks: new Set<number>(), rows: [] };
      groups.set(key, g);
    }
    g.weeks.add(appWeekIndex(ms));
    g.rows.push(t);
  }
  const out: Omit<RecurringTodoRule, "id" | "createdAt">[] = [];
  for (const g of groups.values()) {
    if (g.weeks.size < 2 || g.rows.length < 2) continue;
    g.rows.sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));
    const latest = g.rows[0];
    const ms = Date.parse(latest.dueAt);
    const parts = appParts(ms);
    const wd = parts.weekday === 0 ? 7 : parts.weekday;
    const cleanTitle = latest.what
      .replace(/^\d{1,2}[./月]\d{1,2}[日号]?\s*/, "")
      .replace(/^第\s*[0-9一二三四五六七八九十]+\s*周\s*/, "")
      .trim() || latest.what;
    out.push({
      title: cleanTitle.slice(0, 42),
      cadence: "weekly",
      weekdays: [wd],
      time: appHm(ms),
      leadMin: latest.leadMin || 45,
      skipHolidays: true,
      active: true,
      autoDetected: true,
      source: "历史重复待办",
      quote: `近几周已重复出现 ${g.rows.length} 次`,
    });
  }
  return out;
}

export function discoverRecurringRules(now = Date.now()): RecurringTodoRule[] {
  if (privacyOn()) return [];
  const st = loadStore();
  const existingKeys = new Set(st.rules.map((r) => normalizeRecurringKey(r.title)));
  const dismissed = new Set(st.dismissedKeys);
  const entries = timetable();

  const evLines = (() => {
    const out: Array<{ text: string; source: string; at: number }> = [];
    try {
      for (const e of eventChatLines(now - 30 * DAY_MS, now, false).slice(-500)) {
        out.push({ text: e.text, source: "聊天记录", at: e.atMs });
      }
    } catch {  }
    try {
      for (const s of listSegments(now - 30 * DAY_MS, now).slice(-400)) {
        if (s.channel === "recording" || s.channel === "meeting" || s.channel === "ambient" || s.channel === "email") {
          out.push({ text: s.gist, source: s.label || "随身听/会议", at: s.at });
        }
      }
    } catch {  }
    return out;
  })();

  const fromLines = extractRecurringFromLines(evLines, entries);
  const fromHistory = extractRecurringFromTodoHistory(listTodos(200));
  const added: RecurringTodoRule[] = [];

  for (const cand of [...fromLines, ...fromHistory]) {
    const key = normalizeRecurringKey(cand.title);
    if (!key || existingKeys.has(key) || dismissed.has(key)) continue;
    const rule: RecurringTodoRule = {
      ...cand,
      id: `rec_${crypto.randomBytes(4).toString("hex")}`,
      createdAt: now,
    };
    st.rules.push(rule);
    existingKeys.add(key);
    added.push(rule);
  }
  st.lastScanAt = now;
  saveStore();
  if (added.length) console.log(`[周期待办] 新整理出 ${added.length} 条周期规律：${added.map((r) => r.title).join("、")}`);
  return added;
}

export function spawnDueRecurringTodos(now = Date.now(), onlyRuleId?: string, afterDayOverride?: string): number[] {
  if (privacyOn()) return [];
  const st = loadStore();
  const open = openTodos(150);
  const spawnedIds: number[] = [];
  let changed = false;

  for (const r of st.rules) {
    if (!r.active) continue;
    if (onlyRuleId && r.id !== onlyRuleId) continue;

    const key = normalizeRecurringKey(r.title);
    const existingOpen = open.find((t) => {
      if (r.lastTodoId && t.id === r.lastTodoId) return true;
      const tKey = normalizeRecurringKey(t.what);
      if (!tKey || !key) return false;
      return tKey === key || (key.length >= 4 && tKey.length >= 4 && (tKey.includes(key) || key.includes(tKey)));
    });
    if (existingOpen) {
      if (r.lastTodoId !== existingOpen.id) {
        r.lastTodoId = existingOpen.id;
        changed = true;
      }
      continue;
    }

    const afterDay = afterDayOverride ?? r.lastSpawnedDay;
    const next = nextRecurringDueAt(r, now, afterDay);
    const nextMs = Date.parse(next.dueAt);
    if (!Number.isFinite(nextMs)) continue;
    if (!afterDayOverride && nextMs - now > SPAWN_HORIZON_DAYS * DAY_MS) continue;

    const note = `周期待办自动续期（${formatCadenceText(r)}）${r.quote ? `\n原线索：${r.quote}` : ""}`;
    const todoId = addTodo({
      what: r.title,
      dueAt: next.dueAt,
      discharge: "at_time",
      origin: "extracted",
      originNote: note,
      leadMin: r.leadMin,
    });
    if (todoId > 0) {
      r.lastTodoId = todoId;
      r.lastSpawnedDay = next.dayKey;
      spawnedIds.push(todoId);
      changed = true;
    }
  }

  if (changed) saveStore();
  if (spawnedIds.length) {
    try { onTodosChanged?.(); } catch {  }
  }
  return spawnedIds;
}

export function initRecurringTodoHooks(): void {
  if (hookInstalled) return;
  hookInstalled = true;
  onTodoClosed(({ id, state }) => {
    const st = loadStore();
    const idx = st.rules.findIndex((r) => r.lastTodoId === id);
    if (idx < 0) return;
    const rule = st.rules[idx];
    const closed = todoById(id);
    const closedDay = closed?.dueAt && Number.isFinite(Date.parse(closed.dueAt))
      ? appDayKey(Date.parse(closed.dueAt))
      : appDayKey(Date.now());
    if (state === "done") {
      if (!rule.active) return;
      spawnDueRecurringTodos(Date.now(), rule.id, closedDay);
      return;
    }
    if (state === "dropped" || state === "invalid") {
      if (rule.autoDetected) {
        const key = normalizeRecurringKey(rule.title);
        if (key && !st.dismissedKeys.includes(key)) st.dismissedKeys.push(key);
        st.rules.splice(idx, 1);
        saveStore();
        console.log(`[周期待办] 主人取消了自动整理的「${rule.title}」(#${id}) → 已退役并记入忽略列表，不再续出`);
      } else {
        rule.lastSpawnedDay = closedDay;
        saveStore();
      }
    }
  });
}

export function upsertRecurringRule(input: {
  id?: string;
  title: string;
  cadence?: "weekly" | "biweekly";
  weekdays: number[];
  time: string;
  leadMin?: number;
  skipHolidays?: boolean;
  active?: boolean;
  fromTodoId?: number;
}): RecurringTodoRule | null {
  const title = input.title.trim().slice(0, 60);
  if (title.length < 2) return null;
  const weekdays = [...new Set(input.weekdays.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b);
  if (!weekdays.length) return null;
  const time = /^\d{2}:\d{2}$/.test(input.time.trim()) ? input.time.trim() : "09:30";
  const st = loadStore();
  const key = normalizeRecurringKey(title);
  st.dismissedKeys = st.dismissedKeys.filter((k) => k !== key);

  let rule = input.id ? st.rules.find((r) => r.id === input.id) : st.rules.find((r) => normalizeRecurringKey(r.title) === key);
  if (rule) {
    rule.title = title;
    rule.cadence = input.cadence === "biweekly" ? "biweekly" : "weekly";
    rule.weekdays = weekdays;
    rule.time = time;
    if (input.leadMin !== undefined) rule.leadMin = Math.max(5, Math.min(240, Number(input.leadMin) || 45));
    if (input.skipHolidays !== undefined) rule.skipHolidays = Boolean(input.skipHolidays);
    if (input.active !== undefined) rule.active = Boolean(input.active);
    rule.autoDetected = false;
  } else {
    rule = {
      id: `rec_${crypto.randomBytes(4).toString("hex")}`,
      title,
      cadence: input.cadence === "biweekly" ? "biweekly" : "weekly",
      weekdays,
      time,
      leadMin: Math.max(5, Math.min(240, Number(input.leadMin) || 45)),
      skipHolidays: input.skipHolidays ?? true,
      active: input.active ?? true,
      autoDetected: false,
      source: input.fromTodoId ? "由已有待办转为周期" : "控制台手建",
      quote: "",
      ...(input.fromTodoId ? { lastTodoId: input.fromTodoId } : {}),
      createdAt: Date.now(),
    };
    st.rules.push(rule);
  }
  saveStore();
  spawnDueRecurringTodos(Date.now(), rule.id);
  return rule;
}

export function toggleRecurringRule(id: string, active: boolean): boolean {
  const st = loadStore();
  const r = st.rules.find((x) => x.id === id);
  if (!r) return false;
  r.active = active;
  saveStore();
  if (active) spawnDueRecurringTodos(Date.now(), r.id);
  return true;
}

export function deleteRecurringRule(id: string): boolean {
  const st = loadStore();
  const idx = st.rules.findIndex((x) => x.id === id);
  if (idx < 0) return false;
  const [removed] = st.rules.splice(idx, 1);
  const key = normalizeRecurringKey(removed.title);
  if (key && !st.dismissedKeys.includes(key)) st.dismissedKeys.push(key);
  saveStore();
  return true;
}

export function listRecurringRules(now = Date.now()): RecurringTodoView[] {
  const st = loadStore();
  const open = openTodos(150);
  return st.rules.map((r) => {
    const key = normalizeRecurringKey(r.title);
    const openMatch = open.find((t) => (r.lastTodoId && t.id === r.lastTodoId) || normalizeRecurringKey(t.what) === key);
    const next = nextRecurringDueAt(r, now, openMatch?.dueAt ? appDayKey(Date.parse(openMatch.dueAt)) : undefined);
    return {
      ...r,
      cadenceText: formatCadenceText(r),
      nextDueAt: next.dueAt,
      nextDueLabel: appMdHm(Date.parse(next.dueAt)),
      hasOpenTodo: Boolean(openMatch),
      ...(openMatch ? { openTodoId: openMatch.id } : {}),
    };
  });
}

export function todoCyclesSnapshot(now = Date.now()) {
  const turnTodos = listTurnTrackedTodos(now);
  const recentRollovers = recentTurnRollovers(8);
  const rules = listRecurringRules(now);
  return {
    ok: true,
    turnTodos,
    recentRollovers,
    rules,
    summary: {
      turnCount: turnTodos.length,
      activeRuleCount: rules.filter((r) => r.active).length,
      totalRuleCount: rules.length,
    },
  };
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on("end", () => {
      if (total > maxBytes) { resolve({}); return; }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>);
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handleTodoCyclesHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/todos/cycles")) return false;
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return true;
  }
  if (req.method === "GET" && url === "/api/todos/cycles") {
    sendJson(res, 200, todoCyclesSnapshot());
    return true;
  }
  if (req.method === "POST" && url === "/api/todos/cycles/scan") {
    const discovered = discoverRecurringRules();
    const rolled = runTurnRolloverSweep();
    const spawned = spawnDueRecurringTodos();
    if (rolled.length || spawned.length) {
      try { onTodosChanged?.(); } catch {  }
    }
    sendJson(res, 200, {
      ...todoCyclesSnapshot(),
      discoveredCount: discovered.length,
      rolledCount: rolled.length,
      spawnedCount: spawned.length,
    });
    return true;
  }
  if (req.method === "POST" && url === "/api/todos/cycles/upsert") {
    const body = await readJsonBody(req);
    const weekdays = Array.isArray(body.weekdays)
      ? body.weekdays.map(Number)
      : [Number(body.weekday) || 1];
    const rule = upsertRecurringRule({
      id: typeof body.id === "string" ? body.id : undefined,
      title: String(body.title ?? ""),
      cadence: body.cadence === "biweekly" ? "biweekly" : "weekly",
      weekdays,
      time: String(body.time ?? "09:30"),
      leadMin: body.leadMin !== undefined ? Number(body.leadMin) : 45,
      skipHolidays: body.skipHolidays !== false,
      active: body.active !== false,
      fromTodoId: body.fromTodoId !== undefined ? Number(body.fromTodoId) : undefined,
    });
    if (!rule) {
      sendJson(res, 400, { ok: false, error: "请填写至少 2 字的标题与有效星期" });
      return true;
    }
    sendJson(res, 200, { ...todoCyclesSnapshot(), savedRule: rule });
    return true;
  }
  if (req.method === "POST" && url === "/api/todos/cycles/toggle") {
    const body = await readJsonBody(req);
    const ok = toggleRecurringRule(String(body.id ?? ""), Boolean(body.active));
    sendJson(res, ok ? 200 : 404, ok ? todoCyclesSnapshot() : { ok: false, error: "规则不存在" });
    return true;
  }
  if (req.method === "POST" && url === "/api/todos/cycles/delete") {
    const body = await readJsonBody(req);
    const ok = deleteRecurringRule(String(body.id ?? ""));
    sendJson(res, ok ? 200 : 404, ok ? todoCyclesSnapshot() : { ok: false, error: "规则不存在" });
    return true;
  }
  if (req.method === "POST" && url === "/api/todos/cycles/rollover") {
    const body = await readJsonBody(req);
    const todoId = Number(body.todoId);
    const cur = todoById(todoId);
    if (!cur || cur.state !== "open") {
      sendJson(res, 404, { ok: false, error: "待办不存在或已结束" });
      return true;
    }
    const next = computeNextTurnDueAt(cur.what, cur.originNote ?? "", cur.dueAt, timetable(), Date.now());
    const rec = applyTurnRollover(
      todoId,
      next.dueAt,
      next.via,
      typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "本轮未轮到，手动一键顺延至下一节",
    );
    if (rec) {
      try { onTodosChanged?.(); } catch {  }
    }
    sendJson(res, rec ? 200 : 400, rec ? { ...todoCyclesSnapshot(), rolled: rec } : { ok: false, error: "顺延失败" });
    return true;
  }
  return false;
}
