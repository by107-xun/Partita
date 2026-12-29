import { appDayKey, appHm, appParts, getAppTimeZone } from "./timezone";

export type TodoOrigin =
  | "extracted"
  | "residue"
  | "told";

export type TodoDischarge =
  | "at_time"
  | "on_resume"
  | "on_say_done";

export type TodoState = "open" | "done" | "dropped" | "invalid";

export type TodoAskTone =
  | "confirm"
  | "unsure";

export interface TodoLike {
  what: string;
  origin: TodoOrigin;
  discharge: TodoDischarge;
  dueAt: string;
  createdAt: string;
  originNote: string;
  confidence: number | null;
  state: TodoState;
  askedAt: string;
  leadMin: number;
  remindedAt: string;
}

export const MIN_LEAD_MIN = 0;
export const MAX_LEAD_MIN = 240;
export const DEFAULT_LEAD_MIN = 15;

export function groundedLead(raw: unknown): number {
  const s = typeof raw === "string" ? raw.trim() : raw;
  if (s === "") return DEFAULT_LEAD_MIN;
  const n = typeof s === "number" ? s : typeof s === "string" ? Number(s) : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_LEAD_MIN;
  return Math.min(MAX_LEAD_MIN, Math.max(MIN_LEAD_MIN, Math.round(n)));
}

export const UNSURE_BELOW = 0.8;

export const EXPIRE_AFTER_DUE_MS = 24 * 3600_000;

export const EXPIRE_NO_DUE_MS = 7 * 24 * 3600_000;

const UNDATED_KEEP_DELIVERABLE_RE = /报价|制作|开发|部署|演示视频|视频|项目|大作业|综合作业|作业|论文|报告|汇报|答辩|PPT|方案|合同|报销|发票|申请|交付|设计|搭建|撰写|编写|调研|整理|审核|评审|验收|修改|改稿|提交|归档|签约|付款|结算|收款|采购|外包|接单|客户|甲方|材料|文档|表格|证明|证件|办理|缴费|还款|续费/i;

export function isProtectedUndatedTodo(t: Pick<TodoLike, "what" | "origin">): boolean {
  if (t.origin === "told") return true;
  return UNDATED_KEEP_DELIVERABLE_RE.test(t.what || "");
}

export function canCreate(t: Pick<TodoLike, "what" | "discharge" | "dueAt">): { ok: boolean; why: string } {
  if (!t.what.trim()) return { ok: false, why: "没写要做什么" };
  if (t.discharge === "at_time" && !t.dueAt) {
    return { ok: false, why: "销账条件是『到点』，却没给时间点 —— 那就永远不会到点" };
  }
  return { ok: true, why: "" };
}

export function dischargeAfterDueEdit(cur: TodoDischarge, oldDue: string, newDue: string): TodoDischarge {
  if (newDue === oldDue || cur === "on_resume") return cur;
  return newDue ? "at_time" : "on_say_done";
}

export function keepsOldDue(oldDue: string, newDue: string | undefined, dayOnly: boolean, dayKey: (ms: number) => string): boolean {
  if (!dayOnly || !oldDue || !newDue) return false;
  const a = Date.parse(oldDue), b = Date.parse(newDue);
  return Number.isFinite(a) && Number.isFinite(b) && dayKey(a) === dayKey(b);
}

const RESCHED_CN_HOUR: Record<string, number> = {
  零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12,
};

function parseTitleClockHourMin(hRaw: string, mRaw?: string): { h: number; m: number } | null {
  const h = /^\d+$/.test(hRaw) ? Number(hRaw) : (RESCHED_CN_HOUR[hRaw] ?? Number.NaN);
  if (!Number.isInteger(h) || h < 0 || h > 23) return null;
  if (!mRaw) return { h, m: 0 };
  const cleanM = mRaw.replace(/分$/, "").trim();
  const m = cleanM === "半" ? 30 : cleanM === "一刻" ? 15 : cleanM === "三刻" ? 45 : Number(cleanM);
  if (!Number.isInteger(m) || m < 0 || m > 59) return null;
  return { h, m };
}

function periodForHour(h: number): string {
  if (h < 6) return "凌晨";
  if (h < 9) return "早上";
  if (h < 12) return "上午";
  if (h < 14) return "中午";
  if (h < 18) return "下午";
  return "晚上";
}

function periodFitsHour(period: string, h: number): boolean {
  if (/^(?:凌晨)$/.test(period)) return h >= 0 && h < 6;
  if (/^(?:早上|清晨|今早|明早)$/.test(period)) return h >= 5 && h < 10;
  if (period === "上午") return h >= 8 && h < 12;
  if (period === "中午") return h >= 11 && h < 14;
  if (period === "下午") return h >= 12 && h < 19;
  if (period === "傍晚") return h >= 17 && h < 20;
  if (/^(?:晚上|今晚|明晚)$/.test(period)) return h >= 17 && h <= 23;
  return true;
}

export function syncTitleTimeForReschedule(what: string, oldDueAt: string, newDueAt: string): string {
  if (!what || !oldDueAt || !newDueAt || oldDueAt === newDueAt) return what;
  const oldMs = Date.parse(oldDueAt);
  const newMs = Date.parse(newDueAt);
  if (!Number.isFinite(oldMs) || !Number.isFinite(newMs)) return what;
  const oldP = appParts(oldMs);
  const newP = appParts(newMs);
  const oldHm = appHm(oldMs);
  const newHm = appHm(newMs);
  const sameDay = appDayKey(oldMs) === appDayKey(newMs);

  let out = what;
  if (oldHm !== newHm) {
    const CLOCK_IN_TITLE_RE = /(今早|今晚|明早|明晚|凌晨|早上|清晨|上午|中午|下午|傍晚|晚上)?(\s*)(?:(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)|(?<!\d)(\d{1,2}|十[一二]?|[一两二三四五六七八九])点(半|[一三]刻|[0-5]?\d分?)?)(?!\s*[-–~～至到]\s*(?:\d|[一两二三四五六七八九十]))/g;
    let replacedClock = false;
    out = out.replace(CLOCK_IN_TITLE_RE, (full, period: string | undefined, gap: string, ch: string | undefined, cm: string | undefined, zh: string | undefined, zm: string | undefined) => {
      if (replacedClock) return full;
      const parsed = ch !== undefined
        ? parseTitleClockHourMin(ch, cm)
        : zh !== undefined
          ? parseTitleClockHourMin(zh, zm)
          : null;
      if (!parsed) return full;
      const pmHint = Boolean(period && /下午|傍晚|晚上|今晚|明晚/.test(period));
      const matched24 = parsed.h === oldP.hour && parsed.m === oldP.minute;
      const matched12 = (pmHint || oldP.hour >= 12) && parsed.h >= 1 && parsed.h <= 11 && parsed.h + 12 === oldP.hour && parsed.m === oldP.minute;
      if (!matched24 && !matched12) return full;
      replacedClock = true;
      let nextPeriod = period ?? "";
      if (nextPeriod) {
        if (!sameDay && /^(?:今晚|今早|明晚|明早)$/.test(nextPeriod)) {
          nextPeriod = `${newP.month}月${newP.day}日${gap ? " " : ""}${periodForHour(newP.hour)}`;
        } else if (!periodFitsHour(nextPeriod, newP.hour)) {
          if (nextPeriod === "今晚" || nextPeriod === "今早") nextPeriod = `今天${periodForHour(newP.hour)}`;
          else if (nextPeriod === "明晚" || nextPeriod === "明早") nextPeriod = `明天${periodForHour(newP.hour)}`;
          else nextPeriod = periodForHour(newP.hour);
        }
      }
      return `${nextPeriod}${gap}${newHm}`;
    });
  }

  if (!sameDay) {
    const dotRe = new RegExp(`(?<!\\d)0?${oldP.month}\\.0?${oldP.day}(?!\\d)`);
    if (dotRe.test(out)) {
      out = out.replace(dotRe, `${newP.month}.${newP.day}`);
    } else {
      const zhRe = new RegExp(`(?<!\\d)0?${oldP.month}\\s*月\\s*0?${oldP.day}\\s*([日号])`);
      if (zhRe.test(out)) {
        out = out.replace(zhRe, `${newP.month}月${newP.day}$1`);
      }
    }
  }
  return out;
}

export type DueVerdict =
  | { act: "wait"; why: string }
  | { act: "remind"; tone: TodoAskTone; leftMin: number; why: string }
  | { act: "ask"; tone: TodoAskTone; why: string }
  | { act: "expire"; why: string };

export function dueCheck(t: TodoLike, now: number, parse = Date.parse): DueVerdict {
  if (t.state !== "open") return { act: "wait", why: `已经是 ${t.state}` };

  const due = t.dueAt ? parse(t.dueAt) : Number.NaN;
  const hasDue = Number.isFinite(due);

  if (hasDue && now - due > EXPIRE_AFTER_DUE_MS) {
    return { act: "expire", why: "到点之后挂太久，没等到任何说法" };
  }
  if (!hasDue && t.askedAt && now - parse(t.askedAt) > EXPIRE_NO_DUE_MS && !isProtectedUndatedTodo(t)) {
    return { act: "expire", why: "没有时间点，问过之后又挂了太久" };
  }

  if (t.discharge !== "at_time" || !hasDue) {
    return { act: "wait", why: "等状态变化来销账，不靠时钟催" };
  }

  if (now >= due) {
    if (t.askedAt) return { act: "wait", why: "已经问过一次了" };
    return { act: "ask", tone: askTone(t), why: "到点了" };
  }

  if (now >= due - groundedLead(t.leadMin) * 60_000) {
    if (t.remindedAt) return { act: "wait", why: "已经提醒过一次了" };
    return {
      act: "remind", tone: askTone(t),
      leftMin: Math.max(1, Math.round((due - now) / 60_000)),
      why: `提前量到了（提前 ${groundedLead(t.leadMin)} 分钟）`,
    };
  }
  return { act: "wait", why: "还没到提醒的点" };
}

export function askTone(t: Pick<TodoLike, "origin" | "confidence">): TodoAskTone {
  if (t.origin === "told") return "confirm";
  if (t.confidence === null) return "unsure";
  return t.confidence >= UNSURE_BELOW ? "confirm" : "unsure";
}

export function askBrief(t: Pick<TodoLike, "what">, _tone?: TodoAskTone): string {
  return `（你记着主人有一件事：「${t.what}」，时候到了。简单提醒他一句就行，像朋友顺口说「记得买牛奶」那样：`
    + "**陈述句，不问他做没做 / 去不去**，不说「是我听岔了」这类自我怀疑，不催、别念条目、别像闹钟。**只说一句话、20字以内**。）";
}

export const RESIDUE_QUIET_MS = 10 * 60_000;

const norm = (s: string): string => s.trim().toLowerCase().replace(/[\s，。、,.!！?？]/g, "");

export function sameThing(a: string, b: string): boolean {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

export type ResidueVerdict =
  | { act: "wait"; why: string }
  | { act: "discharge"; why: string }
  | { act: "ask"; tone: TodoAskTone; why: string }
  | { act: "expire"; why: string };

export function residueCheck(
  t: TodoLike, currentFocus: string, now: number, parse = Date.parse,
): ResidueVerdict {
  if (t.state !== "open") return { act: "wait", why: `已经是 ${t.state}` };
  if (t.origin !== "residue") return { act: "wait", why: "不是残留型，不归这儿管" };

  if (currentFocus && sameThing(currentFocus, t.what)) {
    return { act: "discharge", why: "他回到这件事上了" };
  }

  const born = parse(t.createdAt);
  const age = Number.isFinite(born) ? now - born : 0;

  if (age > EXPIRE_NO_DUE_MS) return { act: "expire", why: "没有时间点，挂了太久也没见他回来" };

  if (t.askedAt) return { act: "wait", why: "已经提过一次了" };
  if (age < RESIDUE_QUIET_MS) return { act: "wait", why: "刚被打断，先让他去忙" };

  if (currentFocus && t.originNote && sameThing(currentFocus, t.originNote)) {
    return { act: "wait", why: `他还在${t.originNote.slice(0, 12)}` };
  }
  return { act: "ask", tone: askTone(t), why: "打断它的那件事过去了" };
}

export function residueBrief(t: Pick<TodoLike, "what" | "originNote">, tone: TodoAskTone): string {
  const head = `（主人先前在「${t.what}」，${t.originNote ? `中途去${t.originNote}了，现在那件事像是告一段落。` : "中途被岔开了。"}`;
  if (tone === "confirm") {
    return head + "顺口提一句那件事还没弄完，别念条目、别像催工。**只说一句话、25字以内**。）";
  }
  return head + "不过**你也不确定他是不是其实已经弄完了**，所以是问一句、不是提醒。"
    + "**只说一句话、25字以内**。）";
}

export const ROUNDUP_COOLDOWN_MS = 3 * 3600_000;
export const ROUNDUP_MAX = 3;
export const ROUNDUP_QUIET_MS = 30 * 60_000;

export function saidAtWords(iso: string, now: number, parse = Date.parse): string {
  const t = parse(iso);
  if (!Number.isFinite(t)) return "";
  const tz = getAppTimeZone();
  const d = new Date(t);
  const h = Number(d.toLocaleString("en-GB", { timeZone: tz, hour: "2-digit", hour12: false })) % 24;
  const m = d.toLocaleString("en-GB", { timeZone: tz, minute: "2-digit" }).padStart(2, "0");
  const period = h < 6 ? "凌晨" : h < 12 ? "上午" : h < 13 ? "中午" : h < 18 ? "下午" : "晚上";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const clock = `${period}${h12}点${m === "00" ? "" : m + "分"}`;
  const dayKey = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: tz });
  const days = Math.round((Date.parse(`${dayKey(now)}T00:00:00Z`) - Date.parse(`${dayKey(t)}T00:00:00Z`)) / 86400_000);
  if (days <= 0) return clock;
  if (days === 1) return `昨天${clock}`;
  return `${days} 天前${clock}`;
}

export function dueAtWords(iso: string, now: number, parse = Date.parse): string {
  const t = parse(iso);
  if (!Number.isFinite(t)) return "";
  const tz = getAppTimeZone();
  const bj = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: tz });
  const days = Math.round((Date.parse(`${bj(t)}T00:00:00Z`) - Date.parse(`${bj(now)}T00:00:00Z`)) / 86400_000);
  const d = new Date(t);
  const h = Number(d.toLocaleString("en-GB", { timeZone: tz, hour: "2-digit", hour12: false })) % 24;
  const m = d.toLocaleString("en-GB", { timeZone: tz, minute: "2-digit" }).padStart(2, "0");
  const period = h < 6 ? "凌晨" : h < 12 ? "上午" : h < 13 ? "中午" : h < 18 ? "下午" : "晚上";
  const clock = `${period}${h % 12 === 0 ? 12 : h % 12}点${m === "00" ? "" : `${m}分`}`;
  const day = days === 0 ? "今天" : days === 1 ? "明天" : days === 2 ? "后天"
    : days < 0 ? `${-days} 天前` : `${bj(t).slice(5, 7).replace(/^0/, "")}月${bj(t).slice(8, 10).replace(/^0/, "")}日`;
  return `${day}${clock}`;
}

export interface TodoEcho {
  at: number;
  said: string;
  outcome: "recorded" | "not_recorded";
  what?: string;
  dueAt?: string;
}

export const TODO_ECHO_FRESH_MS = 30 * 60_000;
export const TODO_RECENT_CLOSED_MS = 2 * 3600_000;
export const TODO_LEDGER_MAX = 5;

export interface RecentClosedTodoLike {
  what: string;
  state: TodoState;
  closedAt: string;
  closedWhy: string;
}

export function todoLedgerText(
  todos: readonly Pick<TodoLike, "what" | "dueAt" | "createdAt" | "state">[],
  echo: TodoEcho | null,
  now: number,
  parse = Date.parse,
  recentClosed: readonly RecentClosedTodoLike[] = [],
): string {
  const open = todos.filter((t) => t.state === "open");
  const sorted = [...open].sort((a, b) => {
    const da = a.dueAt ? parse(a.dueAt) : Infinity, db = b.dueAt ? parse(b.dueAt) : Infinity;
    return da !== db ? da - db : parse(a.createdAt) - parse(b.createdAt);
  });
  const lines: string[] = [];
  if (!sorted.length) lines.push("他现在没有记着的待办。");
  else {
    lines.push(`他现在记着 ${sorted.length} 条待办${sorted.length > TODO_LEDGER_MAX ? `（只列最早要办的 ${TODO_LEDGER_MAX} 条）` : ""}：`);
    const tz = getAppTimeZone();
    const dayKey = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: tz });
    const todayKey = dayKey(now);
    const STALE_REL_DAY_RE = /^(?:明早|明天|明日|今早|今天|今日|今晚|后天)|(?:明早|明天|明日)(?:去|到|回|要|得|上午|早上)/;
    for (const t of sorted.slice(0, TODO_LEDGER_MAX)) {
      const due = t.dueAt ? dueAtWords(t.dueAt, now, parse) : "没定时间";
      const said = saidAtWords(t.createdAt, now, parse);
      const dueMs = t.dueAt ? parse(t.dueAt) : Number.NaN;
      const createdMs = t.createdAt ? parse(t.createdAt) : Number.NaN;
      let overdueTag = "";
      if (Number.isFinite(dueMs) && dueMs < now) {
        const pastMin = Math.max(1, Math.round((now - dueMs) / 60_000));
        const pastText = pastMin >= 60 ? `${Math.round(pastMin / 6) / 10} 小时` : `${pastMin} 分钟`;
        const staleRelHint =
          STALE_REL_DAY_RE.test(t.what) && Number.isFinite(createdMs) && dayKey(createdMs) < todayKey
            ? "，标题里的「明早/明天」是记下那天说的，并非明天"
            : "";
        overdueTag = `【已过点约 ${pastText}${staleRelHint}】`;
      }
      lines.push(`  · ${t.what} —— ${due}${overdueTag}${said ? `（${said}记的）` : ""}`);
    }
  }
  if (echo && now - echo.at <= TODO_ECHO_FRESH_MS) {
    lines.push(echo.outcome === "recorded"
      ? `他前面那句「${echo.said}」：**已记成待办**「${echo.what ?? ""}」${echo.dueAt ? `，${dueAtWords(echo.dueAt, now, parse)}` : "，没定时间"}。`
      : `他前面那句「${echo.said}」：**没记成待办**。`);
  }
  const freshClosed = recentClosed
    .filter((r) => {
      if (r.state === "open") return false;
      const ms = parse(r.closedAt);
      return Number.isFinite(ms) && ms <= now + 60_000 && now - ms <= TODO_RECENT_CLOSED_MS;
    })
    .slice(0, 3);
  if (freshClosed.length) {
    lines.push("最近 2 小时内刚划掉/取消的待办（若主人问刚才划掉了哪条、说划错了或要恢复，指的就是这里，绝不要去旧往事里乱猜）：");
    for (const r of freshClosed) {
      const agoMin = Math.max(1, Math.round((now - parse(r.closedAt)) / 60_000));
      const agoText = agoMin >= 60 ? `${Math.round(agoMin / 6) / 10} 小时前` : `${agoMin} 分钟前`;
      const why = (r.closedWhy || "").replace(/\s+/g, " ").trim().slice(0, 56);
      lines.push(`  · 「${r.what}」（${r.state === "done" ? "办完" : "划掉/取消"}，约 ${agoText}${why ? `，原因：${why}` : ""}）`);
    }
  }
  return lines.join("\n");
}

export function askedToRemember(text: string): boolean {
  return /提醒我|提醒一下我|叫我一下|到时候叫我|帮我记|给我记|记一下|记着点|记住这个|别让我忘/.test(String(text));
}

export function todoEchoLine(echo: TodoEcho, askedExplicitly: boolean, now: number): string {
  if (echo.outcome === "recorded") {
    return `记下了：${echo.what ?? ""}（${echo.dueAt ? dueAtWords(echo.dueAt, now) : "没定时间"}）`;
  }
  return askedExplicitly ? `这句我没记成待办：「${echo.said}」` : "";
}

const compactNorm = (s: string): string => s.trim().toLowerCase().replace(/[\s\u3000，。、,.!！?？「」『』“”"'：:（）()【】\[\]]+/g, "");

export function isCoveredByActiveWork(todoWhat: string, activeWorkTexts: readonly string[]): boolean {
  if (!activeWorkTexts.length) return false;
  const core = (todoWhat || "").replace(/^[^：:]{1,14}(?:要|让|请|说|通知)[：:]/, "").trim();
  const cNorm = compactNorm(core);
  if (!cNorm) return false;
  const fileTokens = (todoWhat.match(/[\w\u4e00-\u9fff()（）\-.\s]{2,40}\.[a-z0-9]{2,5}/gi) ?? [])
    .map((f) => compactNorm(f))
    .filter((f) => f.length >= 4);
  for (const raw of activeWorkTexts) {
    if (!raw) continue;
    if (sameThing(todoWhat, raw) || sameThing(core, raw)) return true;
    const wNorm = compactNorm(raw);
    if (!wNorm) continue;
    if (cNorm.length >= 4 && wNorm.includes(cNorm)) return true;
    if (fileTokens.some((ft) => wNorm.includes(ft))) return true;
    if (cNorm.length >= 6) {
      let hits = 0;
      const total = cNorm.length - 1;
      for (let i = 0; i < total; i++) {
        if (wNorm.includes(cNorm.slice(i, i + 2))) hits++;
      }
      if (hits / total >= 0.45) return true;
    }
  }
  return false;
}

export function roundupPick<T extends TodoLike>(
  todos: T[],
  now: number,
  parse = Date.parse,
  activeWorkTexts: readonly string[] = [],
): T[] {
  return todos
    .filter((t) => t.state === "open" && !t.dueAt)
    .filter((t) => !t.askedAt)
    .filter((t) => !isCoveredByActiveWork(t.what, activeWorkTexts))
    .filter((t) => {
      const born = parse(t.createdAt);
      return !Number.isFinite(born) || now - born >= ROUNDUP_QUIET_MS;
    })
    .slice(0, ROUNDUP_MAX);
}

export function roundupBrief(todos: readonly TodoLike[], now: number): string {
  const lines = todos.map((t) => {
    const when = saidAtWords(t.createdAt, now);
    return `· ${when ? `${when}说的` : "先前说过"}「${t.what}」`;
  });
  return [
    "（他这会儿闲着。你记着他有这么几件没时间点的事，一直没见他办：",
    ...lines,
    "**一句话把它们一起提一下**，别一条条念、别像清单、别催。"
    + "说不定他早办完了，所以是顺口提，不是问。**只说一句话、35字以内**。）",
  ].join("\n");
}

export function remindBrief(t: Pick<TodoLike, "what" | "origin">, _tone: TodoAskTone, leftMin: number, routeNote = ""): string {
  const when = leftMin >= 60
    ? `还有 ${Math.floor(leftMin / 60)} 小时${leftMin % 60 ? ` ${leftMin % 60} 分钟` : ""}`
    : `还有 ${leftMin} 分钟`;
  return `（你记着主人有一件事：「${t.what}」，${when}就到时候了。${routeNote}`
    + "简单提醒他一句让他心里有数（像「快到点了，记得…」那样的陈述句），不问他、不自我怀疑、别念条目、别像闹钟。**只说一句话、25字以内**。）";
}

const LIGHTWEIGHT_MINI_VERB_RE = /^(?:去?查看|去?看看|打开|点开|进入|核对一下|去核对|查一下|看一下|去填一下|查看并填写|查看并确认)/;
const LIGHTWEIGHT_MINI_TARGET_RE = /(?:小程序|金山文档|WPS云文档|腾讯文档|腾讯收集表|腾讯问卷|问卷星|群投票|接龙管家|群接龙|群抽签|抽签帮手|报名工具|学习通|雨课堂|收集表|在线表)/i;
const CONCRETE_DELIVERABLE_RE = /(?:提交|上交|交.{0,8}(?:PPT|文档|报告|作业|论文|表)|撰写|起草|汇报|答辩|考试|开会|集合|出发|值班|签字|盖章|报销)/i;

export function isLightweightMiniProgramTodo(what: string, originNote = ""): boolean {
  const w = String(what || "").trim();
  if (!w) return false;
  if (LIGHTWEIGHT_MINI_VERB_RE.test(w) && LIGHTWEIGHT_MINI_TARGET_RE.test(w)) {
    return !CONCRETE_DELIVERABLE_RE.test(w);
  }
  if (/^(?:去?查看|打开|点开)/.test(w) && !CONCRETE_DELIVERABLE_RE.test(w) && /\[小程序/.test(originNote)) {
    return true;
  }
  return false;
}

const UNCLAIMED_DIVISION_VERB_RE = /^(?:去?)?(?:领取|认领|选择|挑选|抽签(?:确定)?|确定|报一下|选一下|领一下)/;
const UNCLAIMED_DIVISION_TARGET_RE = /(?:分工|分组|负责(?:的)?部分|任务分配)/;
const MULTI_OPTION_DIVISION_PAREN_RE = /[（(][^）)]*(?:[1-9][-–~～][1-9]\s*\/\s*[1-9]|\/[^）)]*\/|部分[、/][^）)]*部分)[^）)]*[）)]/;

export function isUnclaimedDivisionPlaceholderTodo(what: string): boolean {
  const w = String(what || "").trim();
  if (!w) return false;
  if (UNCLAIMED_DIVISION_VERB_RE.test(w) && UNCLAIMED_DIVISION_TARGET_RE.test(w)) return true;
  if (/(?:领取|认领|待选|待抽签|待分配)/.test(w) && MULTI_OPTION_DIVISION_PAREN_RE.test(w)) return true;
  return false;
}

const FIXED_TIME_EVENT_RE = /(?:考试|测验|小测|笔试|机考|口试|监考|巡考|汇报|答辩|演讲|上台|展示|宣讲|路演|试讲|开题|面试|讲座|听报告|值(?:早|中|晚|夜)?班|坐班|上(?:早|中|晚|夜|全|半)?班|上课|开会|例会|组会|就诊|看病|复诊|体检|接种|航班|高铁|火车|动车|登机|乘车|演出|音乐会|看电影|见面|碰头|聚餐|约会)/;
const PRE_EVENT_DELIVERABLE_RE = /(?:提交|上交|交(?:上去|给|完|一下)?|发送?|发给|转发|报名|预约|买票|购票|抢票|订票|订座|打印|制作|撰写|起草|写完?|做(?:完|好)?(?:PPT|ppt|报告|论文|材料|文档|表|作业|题)|复习|预习|准备(?:材料|文档|PPT|讲稿|简历|题目)|寄|取|领|核对|汇总|整理|修改|改稿)/i;
const ASSUMED_OR_PERIOD_END_RE = /(?:(?:默认|以为|觉得|猜|估计|(?<!总)算|应该|大概|可能|如果|要是|假如|本来|原本|打算|准备|计划)[^，,。！？!?\n]{0,18}(?:结束了|完了|搞定了|完成了))|(?:(?:那周|这周|下周|这星期|下星期|学期|寒假|暑假|这个月|这学期|那学期|那天|那阵|考试周)就?结束了)/;

/**
 * 未来定点日程（考试/监考/开会/上课/答辩/面试/出行/值班/就诊等非前置交付类事项）：
 * 1) 当前时间尚未到达开始时间前，绝不允许自动标为 done（仅明确取消时允许 cancelled）；
 * 2) 远早于日程发生时间（> 2 小时前）的历史聊天原话，绝不能作为该日程已完成的依据。
 */
export function isFutureFixedScheduleBlockedFromDone(
  todo: { what: string; dueAt?: string; discharge?: string },
  nowMs: number,
  evidenceAtMs?: number,
): boolean {
  const dueMs = todo.dueAt ? Date.parse(todo.dueAt) : Number.NaN;
  if (!Number.isFinite(dueMs)) return false;
  const w = String(todo.what || "").trim();
  if (!w) return false;
  const strippedDonePrep = w.replace(/[（(][^）)]{0,12}已提交[）)]/g, "");
  if (!FIXED_TIME_EVENT_RE.test(w) || PRE_EVENT_DELIVERABLE_RE.test(strippedDonePrep)) return false;
  if (nowMs < dueMs - 15 * 60_000) return true;
  if (evidenceAtMs && Number.isFinite(evidenceAtMs) && evidenceAtMs > 0 && evidenceAtMs < dueMs - 2 * 3_600_000) {
    return true;
  }
  return false;
}

/**
 * 拦截假设/推测/周期结束型「结束了」（如「我看八号考英语就默认那周就结束了」「本来以为这周就结束了」），
 * 防止裸匹配 `结束了` 误将未发生的日程或待办直接销账。
 */
export function isAssumedOrPeriodEndPhrase(quote: string): boolean {
  const q = String(quote || "").trim();
  if (!q) return false;
  return ASSUMED_OR_PERIOD_END_RE.test(q);
}
