import fs from "node:fs";
import type http from "node:http";
import { createHash } from "node:crypto";
import { openTodos, todoById } from "../todos";
import { enqueueLowPriorityTask } from "../eventLoopWatchdog";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { writeFileAtomic } from "../system/atomicWrite";
import { buildEnergyRhythmProfile, shouldDeferNonUrgentOfferByRhythm } from "../life/energyRhythm";
import { appDayKey, appMdHm, getAppTimeZone } from "../timezone";
import { listObserved, observedReady } from "../observed/store";
import { findReadyFiles, type ReadyFile } from "../readyFiles";
import type { FileRow } from "../fileIndex";
import { findTemplateFiles } from "../fileTemplates";
import {
  findMatchingTemplatePacks,
  recentStitchedTemplatePacks,
  type StitchedTemplatePack,
} from "../appTasks/templateStitch";
import { createTaskFolder } from "../appTasks/folder";
import { outputDir } from "../filePolicy";
import { markTodoTask, todoTaskInput, todoTaskOf } from "../appTasks/todoTasks";
import { sharesConcreteTopic } from "./chatFollowup";

export interface AutoAdvanceTodoInput {
  id: number;
  what: string;
  dueAt: string;
  state: string;
  origin?: string;
  originNote?: string;
  createdAt?: string;
}

export type TodoAdvanceKind = "deliverable" | "research" | "prep" | "physical_only" | "risky";

export interface TodoImportanceScore {
  todoId: number;
  what: string;
  dueAt: string;
  score: number;
  tier: "high" | "medium" | "low";
  kind: TodoAdvanceKind;
  eligible: boolean;
  blockReason?: string;
  reasons: string[];
}

export interface AutoAdvanceConfig {
  enabled: boolean;
  dailyCap: number;
  minScore: number;
  createPrepFolder: boolean;
}

export interface AutoAdvanceRecord {
  id: string;
  todoId: number;
  what: string;
  score: number;
  reasons: string[];
  mode: "quick_brief" | "prep_folder";
  summary: string;
  briefMarkdown: string;
  cluesCount: number;
  filesCount: number;
  templatePages: number;
  templateTitle?: string;
  folder?: string;
  at: number;
  dismissed?: boolean;
}

interface TodoAdvanceTrack {
  count: number;
  lastAt: number;
  lastScore: number;
  lastMode: "quick_brief" | "prep_folder";
}

interface AutoAdvanceStore {
  config: AutoAdvanceConfig;
  dayKey: string;
  todayUsed: number;
  byTodo: Record<string, TodoAdvanceTrack>;
  recent: AutoAdvanceRecord[];
}

export interface AutoAdvanceDeps {
  findReadyFiles?: (query: string, sinceMs: number, now: number, limit: number) => ReadyFile[];
  findTemplateFiles?: (query: string, opts: { limit: number }) => FileRow[];
  findTemplatePacks?: (query: string, opts: { limit: number; now: number }) => StitchedTemplatePack[];
  recentClues?: (query: string, now: number) => { at: number; source: string; text: string }[];
  hasTaskFolder?: (todoId: number) => boolean;
  createPrepFolder?: (
    todo: AutoAdvanceTodoInput,
    briefMd: string,
    templatePacks: readonly StitchedTemplatePack[],
    now: number,
  ) => string | undefined;
}

const DEFAULT_CONFIG: AutoAdvanceConfig = {
  enabled: true,
  dailyCap: 3,
  minScore: 55,
  createPrepFolder: true,
};

const COOLDOWN_MS = 18 * 3_600_000;
const MAX_ADVANCES_PER_TODO = 2;
const MAX_RECENT_RECORDS = 30;
const TICK_INTERVAL_MS = 30 * 60_000;
const WARMUP_DELAY_MS = 3 * 60_000;

const DELIVERABLE_RE =
  /PPT|幻灯片|演示文稿|答辩|汇报|述职|开题|论文|报告|方案|计划书|申请书|讲稿|简历|结题|实验报告|综述|大作业|课程作业|文档|表格|评审材料|总结材料/i;
const RESEARCH_OR_PREP_RE =
  /调研|查一下|查资料|整理|汇总|对比|梳理|大纲|提纲|复习|备考|考试|面试|准备|材料|数据|分析|统计|模板|代码|脚本|调试|搭建|配置|写一份|撰写|起草|修改|核对|复盘/i;
const URGENCY_GRAVITY_RE =
  /重要|紧急|必须|务必|截止|ddl|导师|老师|教授|组会|老板|领导|期末|期中|答辩|验收|竞赛|比赛|投稿|评奖|奖学金/i;
const PHYSICAL_ONLY_RE =
  /取快递|拿快递|寄快递|取外卖|拿外卖|倒垃圾|洗澡|洗头|理发|剪头发|买菜|做饭|吃饭|午饭|晚饭|早饭|睡觉|午睡|喝水|吃药|运动|跑步|健身|洗衣服|晒衣服|打扫|拖地|扫地|买水|买奶茶|拿奶茶|充话费|给手机充电|关灯|锁门|开门|签到|打卡|起床|刷牙/;
const PURE_RISKY_MUTATION_RE =
  /^(?:去|帮我|替我|记得|要)?(?:给.+?)?(?:转账|付款|支付|打款|缴费|充值|下单|退货|退款|删除|清空|群发|代发|替我回复|帮我回复|自动回复|登录.+?提交|网申提交|提交缴费)/;

let storeCache: AutoAdvanceStore | null = null;
let storeFileOverride: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let warmupTimer: ReturnType<typeof setTimeout> | null = null;
let onNotifyCb: ((record: AutoAdvanceRecord, notice: string) => void) | null = null;
let onChangeCb: (() => void) | null = null;

const storeFile = (): string => storeFileOverride ?? dataPath("todo-auto-advance.json");

function clampInt(n: unknown, min: number, max: number, fallback: number): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function emptyStore(now = Date.now()): AutoAdvanceStore {
  return {
    config: { ...DEFAULT_CONFIG },
    dayKey: appDayKey(now),
    todayUsed: 0,
    byTodo: {},
    recent: [],
  };
}

function loadStore(now = Date.now()): AutoAdvanceStore {
  if (!storeCache) {
    try {
      const raw = JSON.parse(fs.readFileSync(storeFile(), "utf8")) as Partial<AutoAdvanceStore>;
      storeCache = {
        config: {
          enabled: raw.config?.enabled ?? DEFAULT_CONFIG.enabled,
          dailyCap: clampInt(raw.config?.dailyCap, 1, 8, DEFAULT_CONFIG.dailyCap),
          minScore: clampInt(raw.config?.minScore, 30, 90, DEFAULT_CONFIG.minScore),
          createPrepFolder: raw.config?.createPrepFolder ?? DEFAULT_CONFIG.createPrepFolder,
        },
        dayKey: typeof raw.dayKey === "string" && raw.dayKey ? raw.dayKey : appDayKey(now),
        todayUsed: clampInt(raw.todayUsed, 0, 100, 0),
        byTodo: raw.byTodo && typeof raw.byTodo === "object" ? raw.byTodo : {},
        recent: Array.isArray(raw.recent) ? raw.recent.slice(0, MAX_RECENT_RECORDS) : [],
      };
    } catch {
      storeCache = emptyStore(now);
    }
  }
  const today = appDayKey(now);
  if (storeCache.dayKey !== today) {
    storeCache.dayKey = today;
    storeCache.todayUsed = 0;
  }
  return storeCache;
}

function saveStore(): void {
  if (!storeCache) return;
  try {
    writeFileAtomic(storeFile(), JSON.stringify(storeCache, null, 2));
  } catch (e) {
    console.warn("[主动推进] 状态存盘失败：", e instanceof Error ? e.message : e);
  }
}

export function _resetAutoAdvanceForTest(filePath: string | null): void {
  storeCache = null;
  storeFileOverride = filePath;
}

export function scoreTodoImportance(
  todo: AutoAdvanceTodoInput,
  opts: { now?: number; hasTemplatePack?: boolean; hasLocalFiles?: boolean } = {},
): TodoImportanceScore {
  const now = opts.now ?? Date.now();
  const what = String(todo.what || "").trim();
  const note = String(todo.originNote || "").trim();
  const combined = `${what} ${note}`.trim();

  const baseResult = (
    kind: TodoAdvanceKind,
    eligible: boolean,
    score: number,
    reasons: string[],
    blockReason?: string,
  ): TodoImportanceScore => {
    const clamped = Math.max(0, Math.min(100, Math.round(score)));
    const tier = clamped >= 70 ? "high" : clamped >= 50 ? "medium" : "low";
    return {
      todoId: todo.id,
      what,
      dueAt: todo.dueAt || "",
      score: clamped,
      tier,
      kind,
      eligible,
      ...(blockReason ? { blockReason } : {}),
      reasons,
    };
  };

  if (todo.state !== "open") return baseResult("prep", false, 0, [], "已完结或未打开");
  if (todo.origin === "residue") return baseResult("prep", false, 0, [], "历史遗留暂不自动推进");
  if (note.startsWith("任务补料·")) return baseResult("prep", false, 0, [], "补料子项由任务台跟踪");
  if (note.includes("仅本机")) return baseResult("prep", false, 0, [], "标记为仅本机的私密条目");

  const isDeliverable = DELIVERABLE_RE.test(combined);
  const isResearchOrPrep = RESEARCH_OR_PREP_RE.test(combined);

  if (PURE_RISKY_MUTATION_RE.test(what) && !isDeliverable) {
    return baseResult("risky", false, 15, ["涉及外发/支付/删除等高风险动作"], "高风险操作需主人亲自确认");
  }

  if (PHYSICAL_ONLY_RE.test(what) && !isDeliverable && !isResearchOrPrep) {
    return baseResult("physical_only", false, 12, ["线下日常事务"], "线下动作无法自动预做");
  }

  let score = 0;
  const reasons: string[] = [];

  const dueMs = Date.parse(todo.dueAt || "");
  if (Number.isFinite(dueMs)) {
    const diffH = (dueMs - now) / 3_600_000;
    if (diffH >= -2 && diffH <= 24) {
      score += 36;
      reasons.push("24 小时内到期");
    } else if (diffH > 24 && diffH <= 72) {
      score += 28;
      reasons.push("3 天内到期");
    } else if (diffH > 72 && diffH <= 168) {
      score += 20;
      reasons.push("本周内到期");
    } else if (diffH > 168 && diffH <= 336) {
      score += 12;
      reasons.push("两周内日程");
    } else if (diffH < -2 && diffH >= -48) {
      score += 16;
      reasons.push("刚过截止，可能仍在推进");
    } else if (diffH > 336) {
      score += 6;
    }
  } else {
    score += 8;
  }

  let kind: TodoAdvanceKind = "prep";
  if (isDeliverable) {
    kind = "deliverable";
    score += 34;
    reasons.push("涉及文档/汇报/作品交付");
  } else if (isResearchOrPrep) {
    kind = "research";
    score += 24;
    reasons.push("可提前搜集材料与整理提纲");
  } else {
    score += 10;
  }

  if (URGENCY_GRAVITY_RE.test(combined)) {
    score += 15;
    reasons.push("含重要节点或关键汇报线索");
  }

  if (opts.hasTemplatePack) {
    score += 12;
    reasons.push("命中已拼合多页模板截图");
  }
  if (opts.hasLocalFiles) {
    score += 8;
    reasons.push("本机已有相关参考文件");
  }

  const eligible = isDeliverable || isResearchOrPrep || !!opts.hasTemplatePack;
  return baseResult(kind, eligible, score, reasons, eligible ? undefined : "暂无可自动筹备的资料型任务特征");
}

function defaultRecentClues(query: string, now: number): { at: number; source: string; text: string }[] {
  if (privacyOn() || !observedReady()) return [];
  try {
    const items = listObserved({ sinceMs: now - 14 * 86_400_000, limit: 240 })
      .filter((o) => !o.localOnly && now - o.fromMs <= 14 * 86_400_000);
    const hits: { at: number; source: string; text: string }[] = [];
    for (const o of items) {
      if (!o.statement || /私密内容，图上的字没存/.test(o.statement)) continue;
      if (!sharesConcreteTopic(o.statement, query)) continue;
      hits.push({
        at: o.fromMs,
        source: o.sourceLabel || o.channel,
        text: o.statement.replace(/\s+/g, " ").trim().slice(0, 140),
      });
      if (hits.length >= 6) break;
    }
    return hits;
  } catch {
    return [];
  }
}

function buildPrepBriefMarkdown(params: {
  todo: AutoAdvanceTodoInput;
  scored: TodoImportanceScore;
  readyFiles: readonly ReadyFile[];
  templateFiles: readonly FileRow[];
  templatePacks: readonly StitchedTemplatePack[];
  clues: readonly { at: number; source: string; text: string }[];
  now: number;
}): string {
  const { todo, scored, readyFiles, templateFiles, templatePacks, clues, now } = params;
  const dueLine = todo.dueAt ? appMdHm(Date.parse(todo.dueAt)) : "未定时间";

  const lines: string[] = [
    `# 主动筹备简报：${todo.what}`,
    "",
    `- 筹备时间：${appMdHm(now)}`,
    `- 截止时间：${dueLine}`,
    `- 重要度评估：${scored.score} / 100（${scored.reasons.join(" · ") || "常规跟进"}）`,
    `- 安全边界：本简报仅汇总本机已有资料与近期公开线索，未修改原文件，也未对外发送任何消息。`,
    "",
  ];

  if (todo.originNote?.trim()) {
    lines.push("## 原始背景", "", todo.originNote.trim().slice(0, 500), "");
  }

  if (templatePacks.length) {
    lines.push("## 已自动拼合的多页模板截图", "");
    for (const p of templatePacks) {
      const miss = p.missingPages.length ? `（缺第 ${p.missingPages.join("、")} 页）` : "（页序完整）";
      lines.push(`- **${p.title}**：共拼合 ${p.pageCount} 页${p.expectedTotal ? ` / 标称 ${p.expectedTotal} 页` : ""} ${miss}`);
    }
    lines.push("");
  }

  if (readyFiles.length || templateFiles.length) {
    lines.push("## 本机已找到的相关文件与模板（只读参考）", "");
    const seenPath = new Set<string>();
    for (const f of readyFiles) {
      const k = f.path.toLowerCase();
      if (seenPath.has(k)) continue;
      seenPath.add(k);
      lines.push(`- [本机文件] \`${f.name}\`（路径：\`${f.path}\`）`);
    }
    for (const t of templateFiles) {
      const k = t.path.toLowerCase();
      if (seenPath.has(k)) continue;
      seenPath.add(k);
      lines.push(`- [参考模板] \`${t.name}\`（路径：\`${t.path}\`）`);
    }
    lines.push("");
  }

  if (clues.length) {
    lines.push("## 近期散落线索（聊天 / 录音 / 手机）", "");
    for (const c of clues.slice(0, 5)) {
      lines.push(`- [${appMdHm(c.at)} · ${c.source}] ${c.text}`);
    }
    lines.push("");
  }

  lines.push("## 建议第一步", "");
  if (scored.kind === "deliverable") {
    lines.push("1. 先核对上方参考模板与本机已有初稿，确定目录框架与核心数据是否齐备；");
    lines.push("2. 如需直接起草或深度返工，可在待办页点「先做」或进入任务工作台继续。");
  } else {
    lines.push("1. 先快速过一遍上方汇总的线索与本机材料，确认还缺哪些输入；");
    lines.push("2. 缺关键信息时可补截屏或发给 Partita，会自动并入这份筹备单。");
  }

  return lines.join("\n") + "\n";
}

function isQuietNightHour(now: number): boolean {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: getAppTimeZone(),
    }).formatToParts(new Date(now));
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 12);
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    const mins = h * 60 + m;
    return mins >= 23 * 60 + 30 || mins < 7 * 60 + 30;
  } catch {
    return false;
  }
}

export function getAutoAdvanceConfig(now = Date.now()): AutoAdvanceConfig {
  return { ...loadStore(now).config };
}

export function updateAutoAdvanceConfig(
  patch: Partial<AutoAdvanceConfig>,
  now = Date.now(),
): AutoAdvanceConfig {
  const s = loadStore(now);
  if (typeof patch.enabled === "boolean") s.config.enabled = patch.enabled;
  if (patch.dailyCap !== undefined) s.config.dailyCap = clampInt(patch.dailyCap, 1, 8, s.config.dailyCap);
  if (patch.minScore !== undefined) s.config.minScore = clampInt(patch.minScore, 30, 90, s.config.minScore);
  if (typeof patch.createPrepFolder === "boolean") s.config.createPrepFolder = patch.createPrepFolder;
  saveStore();
  onChangeCb?.();
  return { ...s.config };
}

export function dismissAutoAdvanceRecord(id: string, now = Date.now()): boolean {
  const s = loadStore(now);
  const rec = s.recent.find((r) => r.id === id);
  if (!rec) return false;
  rec.dismissed = true;
  saveStore();
  onChangeCb?.();
  return true;
}

export function evaluateAutoAdvanceCandidates(
  todos: readonly AutoAdvanceTodoInput[],
  opts: { now?: number; deps?: AutoAdvanceDeps } = {},
): TodoImportanceScore[] {
  const now = opts.now ?? Date.now();
  const findPacks = opts.deps?.findTemplatePacks ?? ((q, o) => findMatchingTemplatePacks(q, o));
  const findFiles = opts.deps?.findReadyFiles ?? ((q, s, n, l) => findReadyFiles(q, s, n, l));

  return todos
    .map((t) => {
      const q = `${t.what} ${t.originNote ?? ""}`;
      const packs = findPacks(q, { limit: 1, now });
      const files = findFiles(q, 0, now, 2);
      return scoreTodoImportance(t, {
        now,
        hasTemplatePack: packs.length > 0,
        hasLocalFiles: files.length > 0,
      });
    })
    .sort((a, b) => {
      if (b.eligible !== a.eligible) return Number(b.eligible) - Number(a.eligible);
      if (b.score !== a.score) return b.score - a.score;
      const da = Date.parse(a.dueAt || "");
      const db = Date.parse(b.dueAt || "");
      const aHas = Number.isFinite(da);
      const bHas = Number.isFinite(db);
      if (aHas !== bHas) return Number(bHas) - Number(aHas);
      if (aHas && bHas && da !== db) return da - db;
      return a.todoId - b.todoId;
    });
}

export function runTodoAutoAdvanceCycle(opts: {
  now?: number;
  todos?: readonly AutoAdvanceTodoInput[];
  targetTodoId?: number;
  manual?: boolean;
  deps?: AutoAdvanceDeps;
} = {}): {
  ran: boolean;
  reason?: string;
  advanced?: AutoAdvanceRecord;
} {
  const now = opts.now ?? Date.now();
  if (privacyOn()) return { ran: false, reason: "privacy_on" };

  const store = loadStore(now);
  if (!opts.manual && !store.config.enabled) return { ran: false, reason: "disabled" };
  if (!opts.manual && isQuietNightHour(now)) return { ran: false, reason: "quiet_hours" };
  if (!opts.manual && store.todayUsed >= store.config.dailyCap) return { ran: false, reason: "daily_cap_reached" };

  const allTodos: readonly AutoAdvanceTodoInput[] =
    opts.todos ??
    (() => {
      try {
        return openTodos(60);
      } catch {
        return [];
      }
    })();

  if (!allTodos.length) return { ran: false, reason: "no_open_todos" };

  const findPacks = opts.deps?.findTemplatePacks ?? ((q, o) => findMatchingTemplatePacks(q, o));
  const findFiles = opts.deps?.findReadyFiles ?? ((q, s, n, l) => findReadyFiles(q, s, n, l));
  const findTemplates = opts.deps?.findTemplateFiles ?? ((q, o) => findTemplateFiles(q, o));
  const getClues = opts.deps?.recentClues ?? defaultRecentClues;
  const hasFolder = opts.deps?.hasTaskFolder ?? ((id) => !!todoTaskOf(id));

  let pickedTodo: AutoAdvanceTodoInput | undefined;
  let pickedScore: TodoImportanceScore | undefined;
  const rhythmDefer = !opts.manual && !opts.deps && !opts.todos
    ? shouldDeferNonUrgentOfferByRhythm(buildEnergyRhythmProfile({ nowMs: now }))
    : { defer: false, reason: "", suggestWindow: "" };

  if (opts.targetTodoId !== undefined) {
    pickedTodo = allTodos.find((t) => t.id === opts.targetTodoId);
    if (!pickedTodo) return { ran: false, reason: "todo_not_found" };
    const q = `${pickedTodo.what} ${pickedTodo.originNote ?? ""}`;
    pickedScore = scoreTodoImportance(pickedTodo, {
      now,
      hasTemplatePack: findPacks(q, { limit: 1, now }).length > 0,
      hasLocalFiles: findFiles(q, 0, now, 2).length > 0,
    });
    if (pickedScore.kind === "risky") return { ran: false, reason: "risky_blocked" };
  } else {
    const scoredList = evaluateAutoAdvanceCandidates(allTodos, { now, deps: opts.deps });
    for (const sc of scoredList) {
      if (!sc.eligible) continue;
      if (!opts.manual && sc.score < store.config.minScore) continue;
      const track = store.byTodo[String(sc.todoId)];
      if (!opts.manual && track) {
        if (track.count >= MAX_ADVANCES_PER_TODO) continue;
        if (now - track.lastAt < COOLDOWN_MS) continue;
      }
      if (rhythmDefer.defer && sc.score < 82) continue;
      pickedScore = sc;
      pickedTodo = allTodos.find((t) => t.id === sc.todoId);
      if (pickedTodo) break;
    }
    if (!pickedTodo && rhythmDefer.defer) {
      return { ran: false, reason: "rhythm_deferred" };
    }
  }

  if (!pickedTodo || !pickedScore) {
    return { ran: false, reason: "no_eligible_candidate" };
  }

  const query = `${pickedTodo.what} ${pickedTodo.originNote ?? ""}`;
  const readyFiles = findFiles(query, 0, now, 4);
  const templateFiles = findTemplates(query, { limit: 3 });
  const templatePacks = findPacks(query, { limit: 2, now });
  const clues = getClues(query, now);

  const briefMarkdown = buildPrepBriefMarkdown({
    todo: pickedTodo,
    scored: pickedScore,
    readyFiles,
    templateFiles,
    templatePacks,
    clues,
    now,
  });

  const canCreateFolder =
    store.config.createPrepFolder &&
    pickedScore.kind === "deliverable" &&
    (pickedScore.score >= 65 || opts.manual === true) &&
    !hasFolder(pickedTodo.id);

  let folder: string | undefined;
  let mode: AutoAdvanceRecord["mode"] = "quick_brief";

  if (canCreateFolder) {
    try {
      if (opts.deps?.createPrepFolder) {
        folder = opts.deps.createPrepFolder(pickedTodo, briefMarkdown, templatePacks, now);
      } else {
        const input = todoTaskInput(pickedTodo, "主动筹备", now, {
          ready: readyFiles.length ? { files: readyFiles, done: false } : null,
          raws: [{ name: "筹备简报.md", text: briefMarkdown, note: "Partita 主动持续推进生成的安全筹备简报" }],
          templatePacks,
        });
        folder = createTaskFolder(outputDir(), input);
        markTodoTask(pickedTodo.id, { folder, agent: "主动筹备", at: now });
      }
      if (folder) mode = "prep_folder";
    } catch (e) {
      console.warn("[主动推进] 建筹备文件夹失败，退回纯简报：", e instanceof Error ? e.message : e);
    }
  }

  const filesCount = new Set([...readyFiles.map((f) => f.path.toLowerCase()), ...templateFiles.map((f) => f.path.toLowerCase())]).size;
  const templatePages = templatePacks.reduce((sum, p) => sum + p.pageCount, 0);
  const summaryParts: string[] = [];
  if (templatePacks.length) summaryParts.push(`拼合了 ${templatePages} 页模板截图`);
  if (filesCount) summaryParts.push(`找到 ${filesCount} 份本机参考文件`);
  if (clues.length) summaryParts.push(`整理了 ${clues.length} 条相关线索`);
  if (!summaryParts.length) summaryParts.push("已生成初步推进清单与准备提纲");
  const summary =
    mode === "prep_folder"
      ? `已建好筹备文件夹并${summaryParts.join("、")}`
      : `已整理筹备简报：${summaryParts.join("、")}`;

  const id = "adv_" + createHash("sha1").update(`${pickedTodo.id}:${now}:${mode}`).digest("hex").slice(0, 10);
  const record: AutoAdvanceRecord = {
    id,
    todoId: pickedTodo.id,
    what: pickedTodo.what,
    score: pickedScore.score,
    reasons: pickedScore.reasons,
    mode,
    summary,
    briefMarkdown,
    cluesCount: clues.length,
    filesCount,
    templatePages,
    ...(templatePacks[0] ? { templateTitle: templatePacks[0].title } : {}),
    ...(folder ? { folder } : {}),
    at: now,
  };

  store.todayUsed += 1;
  const prev = store.byTodo[String(pickedTodo.id)];
  store.byTodo[String(pickedTodo.id)] = {
    count: (prev?.count ?? 0) + 1,
    lastAt: now,
    lastScore: pickedScore.score,
    lastMode: mode,
  };
  store.recent = [record, ...store.recent.filter((r) => r.id !== record.id)].slice(0, MAX_RECENT_RECORDS);
  saveStore();

  const notice = `主动推进「${pickedTodo.what.slice(0, 24)}」：${summary}（今日 ${store.todayUsed}/${store.config.dailyCap}）`;
  try {
    onNotifyCb?.(record, notice);
  } catch {  }
  onChangeCb?.();

  return { ran: true, advanced: record };
}

export function autoAdvanceStatusView(now = Date.now()) {
  const store = loadStore(now);
  let todos: AutoAdvanceTodoInput[] = [];
  try {
    todos = openTodos(40);
  } catch {
    todos = [];
  }
  const candidates = evaluateAutoAdvanceCandidates(todos, { now })
    .filter((c) => c.eligible)
    .slice(0, 6);
  const templatePacks = recentStitchedTemplatePacks({ now, limit: 5 }).map((p) => ({
    id: p.id,
    title: p.title,
    pageCount: p.pageCount,
    expectedTotal: p.expectedTotal,
    missingPages: p.missingPages,
    toMs: p.toMs,
  }));
  return {
    config: { ...store.config },
    dayKey: store.dayKey,
    todayUsed: store.todayUsed,
    remainingQuota: Math.max(0, store.config.dailyCap - store.todayUsed),
    candidates,
    recent: store.recent.filter((r) => !r.dismissed).slice(0, 12),
    templatePacks,
  };
}

export function startTodoAutoAdvance(opts: {
  onNotify?: (record: AutoAdvanceRecord, notice: string) => void;
  onChange?: () => void;
} = {}): void {
  onNotifyCb = opts.onNotify ?? null;
  onChangeCb = opts.onChange ?? null;
  if (timer) return;
  const tick = () => {
    enqueueLowPriorityTask("todoAutoAdvance", () => {
      runTodoAutoAdvanceCycle();
    }, { dedupeKey: "todoAutoAdvance:cycle" });
  };
  warmupTimer = setTimeout(tick, WARMUP_DELAY_MS);
  warmupTimer.unref?.();
  timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref?.();
}

function sendJson(res: http.ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(data));
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 64 * 1024) {
        reject(new Error("body_too_large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error("bad_json"));
      }
    });
    req.on("error", reject);
  });
}

export async function handleAutoAdvanceHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;
  if (!pathname.startsWith("/api/agent/auto-advance")) return false;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }

  if (req.method === "GET" && pathname === "/api/agent/auto-advance/status") {
    sendJson(res, 200, { ok: true, ...autoAdvanceStatusView() });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/agent/auto-advance/config") {
    try {
      const body = await readJson(req);
      const config = updateAutoAdvanceConfig({
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(body.dailyCap !== undefined ? { dailyCap: Number(body.dailyCap) } : {}),
        ...(body.minScore !== undefined ? { minScore: Number(body.minScore) } : {}),
        ...(typeof body.createPrepFolder === "boolean" ? { createPrepFolder: body.createPrepFolder } : {}),
      });
      sendJson(res, 200, { ok: true, ...autoAdvanceStatusView(), config });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : "bad_config" });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/agent/auto-advance/run") {
    try {
      const body = await readJson(req);
      const targetTodoId =
        typeof body.todoId === "number" && Number.isInteger(body.todoId) ? body.todoId : undefined;
      const result = runTodoAutoAdvanceCycle({
        manual: true,
        ...(targetTodoId !== undefined ? { targetTodoId } : {}),
        ...(targetTodoId !== undefined && todoById(targetTodoId) ? { todos: [todoById(targetTodoId)!] } : {}),
      });
      sendJson(res, 200, { ok: true, result, ...autoAdvanceStatusView() });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : "run_failed" });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/agent/auto-advance/dismiss") {
    try {
      const body = await readJson(req);
      const id = String(body.id || "").trim();
      if (!id) {
        sendJson(res, 400, { ok: false, error: "missing_id" });
        return true;
      }
      dismissAutoAdvanceRecord(id);
      sendJson(res, 200, { ok: true, ...autoAdvanceStatusView() });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : "dismiss_failed" });
    }
    return true;
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
  return true;
}
