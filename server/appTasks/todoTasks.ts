import fs from "node:fs";
import type { WorkTask } from "../../shared/protocol";
import type { EventOffer } from "../goals/eventOffers";
import { dataPath } from "../paths";
import { type ReadyFile, dirTail, readyBrief } from "../readyFiles";
import { OFFLINE_PHYSICAL } from "../goals/petCan";
import { isLightweightMiniProgramTodo } from "../todoLogic";
import { lastLine, taskFolderOf } from "../work";
import { checkFolderCached } from "./check";
import type { TaskInput, TaskMatter, TaskSource } from "./folder";
import type { StitchedTemplatePack } from "./templateStitch";

export interface TodoTask { folder: string; agent: string; at: number }
interface TodoLike { id: number; what: string; dueAt: string; state: string; origin?: string; originNote?: string; createdAt?: string }
export interface TodoTaskExtra {
  ready?: { files: readonly ReadyFile[]; done: boolean } | null;
  matter?: TaskMatter;
  mailUpdates?: readonly { at: number; from: string; subject: string; preview?: string; snippet?: string }[];
  lore?: readonly string[];
  guide?: string;
  raws?: readonly { name: string; text: string; note?: string }[];
  templatePacks?: readonly StitchedTemplatePack[];
}
export interface TodoTaskStatus {
  state: "running" | "ready" | "failed" | "done";
  files?: number;
  note?: string;
}

let cache: Record<string, TodoTask> | null = null;
let fileOverride: string | null = null;
const file = (): string => fileOverride ?? dataPath("todo-tasks.json");
function load(): Record<string, TodoTask> {
  if (cache) return cache;
  try { const j = JSON.parse(fs.readFileSync(file(), "utf8")); cache = j && typeof j === "object" ? j : {}; } catch { cache = {}; }
  return cache!;
}
export function _resetTodoTasksForTest(p: string | null): void { cache = null; fileOverride = p; }

export function todoTaskOf(id: number): TodoTask | null { return load()[String(id)] ?? null; }

export function todoIdByFolder(folder: string): number | null {
  const want = folder.trim().toLowerCase();
  if (!want) return null;
  for (const [k, v] of Object.entries(load())) {
    if (v?.folder && v.folder.trim().toLowerCase() === want) {
      const id = Number(k);
      if (Number.isInteger(id) && id > 0) return id;
    }
  }
  return null;
}

export function markTodoTask(id: number, t: TodoTask): void {
  load()[String(id)] = t;
  saveTodoTasks();
}

function saveTodoTasks(): void {
  try {
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(load()), "utf8");
    fs.renameSync(tmp, file());
  } catch (e) { console.warn("[待办·任务] 记录存不上：", e instanceof Error ? e.message : e); }
}

export function transferTodoTask(fromTodoId: number, toTodoId: number): boolean {
  if (fromTodoId === toTodoId) return false;
  const map = load();
  const src = map[String(fromTodoId)];
  if (!src) return false;
  if (!map[String(toTodoId)]) {
    map[String(toTodoId)] = src;
  }
  delete map[String(fromTodoId)];
  saveTodoTasks();
  return true;
}

export function todoTaskStatus(
  folder: string,
  runs: readonly Pick<WorkTask, "status" | "skillName" | "cwd" | "input" | "output" | "endedAt" | "startedAt">[],
  outputOverride?: { files: number; mtime: number } | null,
): TodoTaskStatus {
  const want = folder.trim().toLowerCase();
  const mine = runs.filter((r) => taskFolderOf(r).trim().toLowerCase() === want);
  const latest = mine[0];
  if (latest?.status === "running") return { state: "running", note: `${latest.skillName} 正在做` };
  const chk = outputOverride !== undefined ? outputOverride : checkFolderCached(folder);
  if (chk && chk.files > 0) return { state: "ready", files: chk.files, note: `已交出 ${chk.files} 个文件，等你核对并交出去` };
  if (latest?.status === "failed") {
    const why = lastLine(latest.output);
    return { state: "failed", note: `上次交给 ${latest.skillName} 失败${why ? `（${why}）` : ""}，需你接手或换智能体重做` };
  }
  if (latest?.status === "done") return { state: "done", note: "已跑完（产出目录未见文件，看交接.md）" };
  if (latest?.status === "canceled") return { state: "failed", note: `上次交给 ${latest.skillName} 已手动停止，需你接手或重跑` };
  return { state: "failed", note: "任务未在运行（可能因重启中断或已结束，请核对文件夹）" };
}

export function todoTaskInput(t: TodoLike, agentName: string, now: number, extra?: TodoTaskExtra): TaskInput {
  const at = Date.parse(t.createdAt ?? "") || now;
  const note = (t.originNote ?? "").trim();
  const sources: TaskSource[] = note ? [{ at, where: "待办", text: note }] : [];
  for (const m of extra?.mailUpdates ?? []) {
    const line = [m.subject, m.preview ?? m.snippet ?? ""].map((x) => x.trim()).filter(Boolean).join("｜");
    if (line) sources.push({ at: m.at, where: m.from ? `后续邮件·${m.from}` : "后续邮件", text: line });
  }
  const top = extra?.ready?.files[0];
  const appTask = extra?.ready?.done && top
    ? `核对「${t.what}」：电脑里「${dirTail(top.dir)}」的「${top.name}」像是已经做好了，先核对是不是就是要交的，对得上就不重做`
    : t.what;
  const raws: { name: string; text: string; note?: string }[] = [...(extra?.raws ?? [])];
  const tplNotes: string[] = [];
  for (const [i, pack] of (extra?.templatePacks ?? []).entries()) {
    const fileName = i === 0 ? "多页模板拼合.md" : `多页模板拼合-${i + 1}.md`;
    const miss = pack.missingPages.length ? `，缺第 ${pack.missingPages.join("、")} 页` : "";
    const note = `多页模板截图拼合：${pack.title}（${pack.pageCount} 页${pack.expectedTotal ? `/共 ${pack.expectedTotal} 页` : ""}${miss}）`;
    raws.push({ name: fileName, text: pack.markdown, note });
    tplNotes.push(note);
  }
  const guideParts = [
    extra?.guide?.trim() ?? "",
    tplNotes.length
      ? `已附带自动拼合的多页模板截图（${tplNotes.join("；")}），请严格参考其页序与版式结构，不要照搬模板中的示例数据。`
      : "",
  ].filter(Boolean);
  const guide = guideParts.join("\n");
  return {
    userTodo: t.what, appTask, where: "待办", fromMs: at, toMs: Math.max(at, ...(extra?.mailUpdates ?? []).map((m) => m.at)),
    sources, raws, files: null, quote: note || null, agentName, approvedAt: now,
    ...(guide ? { guide } : {}),
    ...(extra?.ready?.files.length ? { ready: { lines: readyBrief(extra.ready.files, now), done: extra.ready.done } } : {}),
    ...(extra?.matter ? { matter: extra.matter } : {}),
    ...(extra?.lore?.length ? { lore: extra.lore } : {}),
  };
}

const PURE_SEND_EXISTING_TODO = /(?:转发给|转发到|转给|拍照.{0,4}(?:发|给|分享|传)|把.*?(?:上次|之前|那份|这份|原件|已有).*?(?:发|传|交)|把[^，,；]{1,24}(?:汇报|报告|课件|老师|同学|原件|已有)[^，,；]{0,12}(?:分享|传)给)/;
const SPECULATIVE_QUOTE_TODO = /^(?:应该是|好像|可能是|大概是|不知道|问一下|确认一下是不是)/;
export const NON_DELEGABLE_TODO_RE = /(?:值班|监考|参加.{0,6}(?:考试|笔试|仪式|典礼|班会|活动)|(?:期中|期末|英语|专业课|四六级|雅思|托福|结课)?考试|当堂测试|随堂测验|笔试|体检|核酸|打疫苗|买票|订票|抢票|车票|机票|火车票|高铁票|放假通知|充电器|充电线|拿(?:一下|个|取)?(?:快递|包裹|餐|饭|东西)|取快递|寄快递|寄件|搬东西|打扫|清扫|聚餐|约饭|吃(?:饭|火锅|烧烤)|喝奶茶|打球|爬山|看电影|ktv|唱k|排练|开黑|五排|签到|打卡|点名|选课|缴费|领(?:打分表|纸质|物资|装备)|听.{0,6}(?:汇报|答辩|讲座|报告)|观看|看比赛)/i;
const COORD_REMIND_ONLY_RE = /(?:督促|提醒|通知|催(?:一下|促)?|转告|告知|招呼|叮嘱|叫|喊|联系).{0,14}(?:同学|同事|组员|队友|伙伴|大家|群里|到场|早点|准时|按时|提交|参加|开会|汇报|答辩|打卡|签到|填写|核对)|(?:督促|催(?:一下|促)?|提醒|通知)(?:一下)?.{0,10}(?:早点|准时|按时)?(?:到场|出席|到位|集合)/;
const EXPLICIT_DIGITAL_CREATE_RE = /(?:起草|撰写|准备|制作|做|写|整理|防\s*AI|文字版|初稿|PPT|讲稿|代码|脚本|数据分析|统计|转写|转成?文字|检索|调研|翻译|润色)/i;
const EXPLICIT_WRITE_NOTICE_RE = /(?:起草|撰写|制作|做一份|写一份|写个|整理).{0,8}(?:通知|PPT|讲稿|文档|报告|初稿)/i;

const TODO_TRANSCRIBE_RE = /(?:转成?文字|转文字|转写|语音转|录音转|音频转|视频转|提取字幕|整理成?文字稿|出文字稿|转文本)/;
const TODO_DATA_RE = /(?:数据分析|统计分析|亚组|疗效数据|安全性数据|基线数据|个体数据|临床数据|提取数据|整理数据|汇总数据|处理数据|清洗数据|数据汇总|数据整理|数据提取|做.{0,12}(?:数据|统计|图表|表格|分析)|Excel|表格|xlsx|csv|画图|制图|图表|建模|回归分析|显著性|Meta分析|生存分析|KM曲线|森林图)/i;
const SLIDE_WORDS = /(?:答辩|汇报|述职|演讲|路演|开题|ppt|幻灯片|演示文稿|讲稿)/i;
const EXPLICIT_WRITTEN_REPORT_RE = /(?:文字版(?:报告|论文|材料|作业|文稿)?|小论文|书面报告|纸质版报告|课程论文|综述论文|论文初稿|Word版)/i;
const TODO_RESEARCH_RE = /(?:文献检索|系统检索|文献综述|综述|查文献|找文献|查资料|找资料|收集资料|调研|市场调研|竞品分析|政策梳理|案例对比|对比分析|资料汇总|证据检索)/i;
const TODO_CODE_RE = /(?:写|编|跑|调试|开发|实现|修改|优化)?(?:代码|脚本|python|sql|r语言|stata|spss|matlab|爬虫|自动化脚本|程序代码)/i;
const TODO_WRITING_RE = /(?:报告|方案|论文|简历|申请书|大作业|小组作业|课程作业|书面作业|作业|初稿|文稿|文档|提纲|大纲|总结|心得|体会|书评|案例分析|策论|翻译|润色|校对|降重|排版|改写|回复审稿意见|\bWord\b|\bPDF\b)/i;
const ONLINE_DRILL_ONLY_RE = /(?:刷课|看视频|网课视频|章节测验|在线测验|随堂测验|在线选择题|选择题|判断题|填空题|在线答题|线上答题|综合作业答题|答题|题库|刷题|课后习题|线上作业|背单词|打卡)/;
const WRITING_STRONG_RE = /(?:报告|论文|分析|PPT|代码|脚本|表格|文档|初稿|Part\s*\d|论述|案例|翻译|综述|方案|提纲)/i;

/** True when a todo is a human-coordination/reminder, offline physical errand, or online quiz drill that should not trigger file-drafting work offers. */
export function isNonDeliverableWorkTodo(what: string, originNote = ""): boolean {
  const w = String(what || "").trim();
  const note = String(originNote || "").trim();
  if (w.length < 3) return true;
  if (/^(?:任务补料·|仅本机)/.test(note)) return true;
  if (isLightweightMiniProgramTodo(w, note)) return true;
  if (PURE_SEND_EXISTING_TODO.test(w) || SPECULATIVE_QUOTE_TODO.test(w)) return true;
  if (NON_DELEGABLE_TODO_RE.test(w)) return true;
  if (COORD_REMIND_ONLY_RE.test(w) && !EXPLICIT_WRITE_NOTICE_RE.test(w)) return true;
  if (OFFLINE_PHYSICAL.test(w) && !EXPLICIT_DIGITAL_CREATE_RE.test(w)) return true;
  if (ONLINE_DRILL_ONLY_RE.test(w) && !WRITING_STRONG_RE.test(w)) return true;
  return false;
}
const INTERVIEW_WORD = /面试/;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const PREP_MIN_MS = 2 * HOUR_MS;
const PREP_SOON_MS = 5 * DAY_MS;
const SLIDE_MAX_MS = 14 * DAY_MS;
const WORK_MAX_MS = 30 * DAY_MS;

export const prepOfferId = (todoId: number): string => `event:todo-prep:${todoId}`;
export function todoIdOfOffer(id: string): number | null {
  const m = /^event:todo-prep:(\d+)$/.exec(id);
  return m ? Number(m[1]) : null;
}

function shortTodoLabel(what: string, max = 24): string {
  const s = what.trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max).replace(/[（(【\[][^）)】\]]*$/, "").replace(/[：:，,、\s]+$/, "").trim();
  return cut.length >= 4 ? cut : s.slice(0, max);
}

export type DelegableTodoKind = "transcribe" | "data" | "slide" | "research" | "code" | "writing" | "interview";
export function classifyDelegableTodo(what: string, originNote = ""): { kind: DelegableTodoKind; files: string } | null {
  const w = String(what || "").trim();
  const note = String(originNote || "").trim();
  if (isNonDeliverableWorkTodo(w, note)) return null;

  if (TODO_TRANSCRIBE_RE.test(w)) return { kind: "transcribe", files: "文字稿" };
  if (TODO_DATA_RE.test(w)) return { kind: "data", files: "数据与表格" };
  const wNoParen = w.replace(/[（(][^）)]*[）)]/g, "");
  if (EXPLICIT_WRITTEN_REPORT_RE.test(w) && !SLIDE_WORDS.test(wNoParen)) {
    return { kind: "writing", files: "文档" };
  }
  if (SLIDE_WORDS.test(w)) return { kind: "slide", files: "PPT 和讲稿" };
  if (TODO_RESEARCH_RE.test(w)) return { kind: "research", files: "调研文档" };
  if (TODO_CODE_RE.test(w)) return { kind: "code", files: "代码" };
  if (TODO_WRITING_RE.test(w)) {
    if (ONLINE_DRILL_ONLY_RE.test(w) && !WRITING_STRONG_RE.test(w)) return null;
    return { kind: "writing", files: "文档" };
  }
  if (INTERVIEW_WORD.test(w)) return { kind: "interview", files: "文档" };
  return null;
}

export function prepOfferOf(t: TodoLike, now: number, alreadyHanded: boolean): EventOffer | null {
  if (t.state !== "open" || alreadyHanded || t.origin === "residue") return null;
  const cls = classifyDelegableTodo(t.what, t.originNote ?? "");
  if (!cls) return null;

  const hasDue = Boolean((t.dueAt ?? "").trim());
  const due = hasDue ? Date.parse(t.dueAt) : Number.NaN;
  const dueValid = hasDue && Number.isFinite(due);
  if (hasDue && !dueValid) return null;

  if (cls.kind === "interview" && !dueValid) return null;

  const minMs = cls.kind === "transcribe" ? -2 * HOUR_MS : PREP_MIN_MS;
  const maxMs = cls.kind === "slide" || cls.kind === "interview" ? SLIDE_MAX_MS : WORK_MAX_MS;
  if (dueValid && (due - now < minMs || due - now > maxMs)) return null;

  const soon = dueValid && due - now <= PREP_SOON_MS;
  const label = shortTodoLabel(t.what, 24);
  let ask: string;
  let task: string;

  switch (cls.kind) {
    case "transcribe":
      ask = `「${label}」要我先帮你转成文字稿吗？`;
      task = `为「${t.what}」找到相关音视频，用桌宠自带的转写工具整理成文字稿放到任务目录（只产出文字稿，不替他发送）`;
      break;
    case "data":
      ask = soon
        ? `「${label}」快到了，要我先帮你做数据处理并整理成表格吗？`
        : `「${label}」要做数据处理和分析，要我先帮你整理出结果和表格吗？`;
      task = `为「${t.what}」查找电脑与聊天里的相关数据，完成数据处理/统计分析并整理成表格与说明文档放到任务目录（只产出文件，不替他发送）`;
      break;
    case "slide":
      ask = soon
        ? `「${label}」快到了，要我先把材料准备起来吗？`
        : `「${label}」要我先帮你准备 PPT 和讲稿吗？`;
      task = `为「${t.what}」准备 PPT、讲稿和相关材料放到任务目录（只产出文件，不替他发送）`;
      break;
    case "research":
      ask = soon
        ? `「${label}」快到了，要我先帮你检索资料并整理出来吗？`
        : `「${label}」要我先帮你检索文献并整理成调研文档吗？`;
      task = `为「${t.what}」检索公开文献与资料，梳理关键指标、依据与出处并整理成调研文档放到任务目录（只产出文件，不替他发送）`;
      break;
    case "code":
      ask = soon
        ? `「${label}」快到了，要我先帮你把代码/脚本初版写出来吗？`
        : `「${label}」要我先帮你写好代码/脚本初版吗？`;
      task = `为「${t.what}」整理实现思路并编写可运行的代码/脚本与说明放到任务目录（只产出新文件，不覆盖已有文件）`;
      break;
    case "interview":
      ask = `「${label}」快到了，要我先把材料准备起来吗？`;
      task = `为「${t.what}」整理面试准备材料与高频问题清单放到任务目录`;
      break;
    case "writing":
    default:
      ask = soon
        ? `「${label}」快到了，要我先把材料准备起来吗？`
        : `「${label}」要我先帮你起草初稿吗？`;
      task = `为「${t.what}」检索相关资料并起草文档初稿放到任务目录（只产出文件，不替他提交或发送）`;
      break;
  }

  return {
    id: prepOfferId(t.id),
    from: "待办",
    at: now,
    weight: soon ? 3 : 2,
    ask,
    task,
    why: t.originNote?.trim() || t.what,
    deliver: { files: cls.files, todo: t.what },
  };
}
