import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "../paths";
import { fileIndexReady } from "../fileIndex";
import { listObserved, observedReady } from "../observed/store";
import { privacyOn } from "../privacy";
import { findReadyFiles } from "../readyFiles";
import { isEntryActiveOn, teachingWeekAt, type TimetableEntry } from "../schedule/logic";
import { currentTermStart, timetable } from "../schedule/store";
import { listSessions, type SessionRecord } from "../sessions/store";
import { appAtDayKey, appDayKey, appHm, appParts } from "../timezone";
import { openTodos, type TodoRow } from "../todos";
import { getCachedWeather, type WeatherSnapshot } from "../weather";
import { holidayOf } from "./cnHolidays";
import { sharesConcreteTopic } from "./chatFollowup";
import { matchesCourseName, normCourseGroupToken } from "./collectiveRelevance";
import { ledgerFromTodo, slotDisplayLabel } from "./taskDivision";
import { findEntitiesInText, queryRelatedCurrentEdges } from "../memory/entityGraph";
import { ownerAliases } from "../ownerAliases";

export interface PrepChecklistItem {
  kind: "weather" | "file" | "essential" | "clue" | "course" | "division";
  status: "ok" | "warn" | "info";
  text: string;
}

export interface ActionablePrepCard {
  cardKey: string;
  kind: "todo" | "class";
  todoId: number;
  what: string;
  dueAt: string;
  dueHm: string;
  minutesUntil: number;
  urgency: "imminent" | "today" | "upcoming";
  venue: string;
  departureHint: string;
  weatherSummary: string;
  weatherAdvice: string;
  divisionHint?: string;
  linkedFolder?: string;
  checklist: PrepChecklistItem[];
  readyFiles: Array<{ name: string; path: string; mtime: number }>;
  recentClues: Array<{ atMs: number; source: string; text: string }>;
}

const HORIZON_MS = 36 * 3_600_000;
const CLASS_HORIZON_MS = 18 * 3_600_000;
const OVERDUE_GRACE_MS = 30 * 60_000;
const COURSE_CLUE_LOOKBACK_MS = 16 * 86_400_000;
const GENERAL_CLUE_LOOKBACK_MS = 48 * 3_600_000;

const COURSE_CLUE_ACTIONABLE_RE =
  /(?:携带|带电脑|自带|带好|带齐|自备|随堂|作业|小测|测验|考试|考核|综述|汇报|答辩|点名|签到|考勤|调课|补课|停课|换教室|改到.{0,8}教室|教室|手写|纸质|材料|PPT|实验服|按时上课|准时上课|@所有人|@全体成员|各位同学|下次课|下节课|后面的课程)/i;
const COURSE_CLUE_CARRY_OR_URGENT_RE =
  /(?:携带(?:电脑|笔记本|证件|校园卡|身份证|准考证|纸质|材料|实验服|文具)|(?:请|记得|务必|均|都|自带|自备).{0,8}(?:带|携带)(?:好|齐)?(?:电脑|笔记本|校园卡|身份证|准考证|纸质|实验服)|随堂(?:作业|测|考核)|手写作业|调课|补课|停课|换教室|改到.{0,8}教室|提前\d+分钟|小测|期末|期中|考试)/i;
const NON_COURSE_SYSTEM_NOTIFY_RE =
  /(?:奖学金|银行限额|卡号|开户行|联行号|取件码|快递|驿站|菜鸟|验证码|动态码|账单|话费|还款|余额|外卖|美团|饿了么|滴滴|打车|高德|反恐怖|反诈|防诈骗|公益短信|补贴政策|报废更新|以旧换新|详情可拨打12345|12345|中国移动|中国联通|中国电信|10086|10010|10000|国家反诈|温馨提示.{0,12}关注|连续包月|自动扣费|自动续费)/;
const GENERIC_COURSE_BIGRAMS = new Set([
  "管理", "实务", "系统", "政策", "技术", "分析", "研究", "学术", "信息", "学生",
  "课程", "专题", "实训", "实验", "写作", "英语", "方法", "导论", "概论", "原理",
  "基础", "应用", "理论", "综合", "医学", "医药", "卫生", "企业", "社会", "经济",
  "法律", "法规", "科学", "工程", "辅助", "设计", "程序", "中国", "特色", "现代",
]);
const SYSTEM_NOTIFY_SOURCE_RE = /^(?:信息|短信|通知|系统通知|手机通知)$/;
const SCREEN_OR_APP_CLUE_SOURCE_RE = /(?:^屏幕$|^screen$|chrome|edge|firefox|safari|chatgpt|openai|claude|cursor|vscode|visual\s*studio|electron|partita|桌宠|管理台|soul-?link|powershell|终端|网易云|bilibili|哔哩哔哩|抖音|小红书)/i;
const LEISURE_GAME_GROUP_RE = /(?:虎牙|斗鱼|王者|荣耀|开黑|瓦瓦|无畏契约|星露谷|吃鸡|原神|崩铁|炉石|电竞|手游|游戏群|粉丝群)/i;
const BLURRY_IMAGE_ONLY_RE = /(?:只有缩略图|看不清|图里具体写了啥看不清|^\[图片\]$|^\[表情\]$)/;
const FILE_SHARE_CLUE_RE = /(?:发来文件[：:]|上传了|\.(?:pptx?|docx?|pdf|xlsx?)\b)/i;
const GENERIC_PREP_CLUE_WORDS = new Set([
  ...GENERIC_COURSE_BIGRAMS,
  "文献", "汇报", "报告", "作业", "考试", "测试", "测验", "结课", "论文",
  "小组", "材料", "文件", "通知", "要求", "说明", "安排", "时间", "地点",
  "教室", "电脑", "提交", "准备", "参加", "完成", "复习", "内容", "第",
]);

export function isNoisyPrepClueObs(
  obs: { sourceLabel: string; statement: string; channel?: string },
  targetContext = "",
): boolean {
  const src = String(obs.sourceLabel || "").trim();
  const stmt = String(obs.statement || "").replace(/\s+/g, " ").trim();
  if (!stmt || stmt.length < 6) return true;
  if (obs.channel === "screen") return true;
  if (SCREEN_OR_APP_CLUE_SOURCE_RE.test(src) || /管理台|Live2D|live2d|Soul-Link/i.test(stmt)) return true;
  if (BLURRY_IMAGE_ONLY_RE.test(stmt)) return true;
  if (NON_COURSE_SYSTEM_NOTIFY_RE.test(stmt) && !NON_COURSE_SYSTEM_NOTIFY_RE.test(targetContext)) return true;
  if (LEISURE_GAME_GROUP_RE.test(src) && !LEISURE_GAME_GROUP_RE.test(targetContext)) return true;
  if (SYSTEM_NOTIFY_SOURCE_RE.test(src) && !/(?:调课|停课|补课|换教室|考场|准考证|考试时间|航班|高铁|列车)/.test(stmt)) {
    return true;
  }
  return false;
}

function specificClueTokens(text: string): Set<string> {
  const out = new Set<string>();
  const clean = text.replace(/\.(?:pptx?|docx?|pdf|xlsx?)\b/gi, " ");
  for (const m of clean.matchAll(/[A-Za-z]{3,}/g)) {
    const tok = m[0].toLowerCase();
    if (tok !== "ppt" && tok !== "pdf" && tok !== "doc" && tok !== "docx" && tok !== "pptx" && tok !== "word" && tok !== "excel") {
      out.add(tok);
    }
  }
  for (const run of clean.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const bg = run.slice(i, i + 2);
      if (!GENERIC_PREP_CLUE_WORDS.has(bg)) out.add(bg);
    }
  }
  return out;
}

function isUnrelatedFileOrTopicClue(stmt: string, target: string): boolean {
  if (!FILE_SHARE_CLUE_RE.test(stmt)) return false;
  const stmtToks = specificClueTokens(stmt);
  const targetToks = specificClueTokens(target);
  if (!stmtToks.size || !targetToks.size) return false;
  for (const tok of stmtToks) {
    if (targetToks.has(tok)) return false;
  }
  return true;
}

export function matchesCoursePrepClue(
  obs: { fromMs: number; sourceLabel: string; statement: string; channel?: string },
  course: string,
  now: number,
): { matched: boolean; byCourseGroup: boolean; actionable: boolean; carryOrUrgent: boolean } {
  const stmt = obs.statement.replace(/\s+/g, " ").trim();
  if (isNoisyPrepClueObs(obs, course)) {
    return { matched: false, byCourseGroup: false, actionable: false, carryOrUrgent: false };
  }
  if (isUnrelatedFileOrTopicClue(stmt, course)) {
    return { matched: false, byCourseGroup: false, actionable: false, carryOrUrgent: false };
  }
  const ageMs = now - obs.fromMs;
  if (ageMs < -60_000 || ageMs > COURSE_CLUE_LOOKBACK_MS) {
    return { matched: false, byCourseGroup: false, actionable: false, carryOrUrgent: false };
  }
  const actionable = COURSE_CLUE_ACTIONABLE_RE.test(stmt);
  const carryOrUrgent = COURSE_CLUE_CARRY_OR_URGENT_RE.test(stmt);
  const byCourseGroup = matchesCourseName(obs.sourceLabel, [course]);

  if (byCourseGroup) {
    const bareBody = stmt
      .replace(/^[^：:\n]{1,28}[：:]\s*/, "")
      .replace(/@(?:所有人|全体成员|全体)\s*/g, "")
      .trim();
    if (bareBody.length < 4) {
      return { matched: false, byCourseGroup: true, actionable: false, carryOrUrgent: false };
    }
    if (actionable) {
      return { matched: true, byCourseGroup: true, actionable: true, carryOrUrgent };
    }
    if (ageMs <= GENERAL_CLUE_LOOKBACK_MS && /(?:通知|提醒|注意|地点|时间|老师|助教|提交|要求|说明)/.test(bareBody)) {
      return { matched: true, byCourseGroup: true, actionable: false, carryOrUrgent: false };
    }
    return { matched: false, byCourseGroup: true, actionable: false, carryOrUrgent: false };
  }

  if (ageMs > GENERAL_CLUE_LOOKBACK_MS) {
    return { matched: false, byCourseGroup: false, actionable, carryOrUrgent };
  }
  if (SYSTEM_NOTIFY_SOURCE_RE.test(obs.sourceLabel.trim())) {
    return { matched: false, byCourseGroup: false, actionable, carryOrUrgent };
  }
  const core = normCourseGroupToken(course);
  if (core.length < 3) {
    return { matched: false, byCourseGroup: false, actionable, carryOrUrgent };
  }
  const flatStmt = stmt.replace(/[\s\-—_·:：,，。！？!?/\\]+/g, "").toLowerCase();
  if (flatStmt.includes(core)) {
    return { matched: actionable || carryOrUrgent, byCourseGroup: false, actionable, carryOrUrgent };
  }
  if (!actionable && !carryOrUrgent) {
    return { matched: false, byCourseGroup: false, actionable, carryOrUrgent };
  }
  const zhRuns = core.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  const allGrams = new Set<string>();
  const specificGrams = new Set<string>();
  for (const run of zhRuns) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const bg = run.slice(i, i + 2);
      allGrams.add(bg);
      if (!GENERIC_COURSE_BIGRAMS.has(bg)) specificGrams.add(bg);
    }
  }
  let hits = 0;
  let specificHits = 0;
  for (const bg of allGrams) {
    if (!flatStmt.includes(bg)) continue;
    hits++;
    if (specificGrams.has(bg)) specificHits++;
  }
  const matched = hits >= 2 && specificHits >= 1;
  return { matched, byCourseGroup: false, actionable, carryOrUrgent };
}

const EXAM_RE = /考试|笔试|面试|答辩|考核|测验|机考/;
const MEETING_RE = /开会|会议|例会|组会|研讨会|峰会|报告会|汇报|讲座|论坛|上课|实训/;
const TRAVEL_RE = /高铁|火车|航班|飞机|出发|出行|出差|医院|体检|挂号|见面|约/;
const DELIVERABLE_RE = /PPT|汇报|报告|作业|材料|文档|表格|Excel|Word|PDF|打印|提交|演讲|展示|论文|简历/i;
const ONLINE_RE = /(?:线上|腾讯会议|钉钉会议|飞书会议|zoom|teams|网课|雨课堂|远程|在线答题|线上答题|综合作业答题|在线测验|章节测验|刷课|打瓦|玩瓦|瓦瓦|无畏契约|开黑|五排|双排|王者荣耀|英雄联盟|星露谷|打游戏|联机|上线玩|发邮箱|邮件提交|上传群|传群里|网上提交)/i;
const STRICT_ONLINE_RE = /(?:线上|腾讯会议|钉钉会议|飞书会议|zoom|teams|网课|雨课堂|远程)/i;

const VENUE_RE = /(?:在|到|去|于|地点[：:]?\s*)?(教?[A-Za-z]-?\d{3,4}(?:教室)?|[\u4e00-\u9fff]{1,6}(?:教学楼|实验楼|报告厅|礼堂|会议室|会场|酒店|大厅|图书馆|体育馆|医院|车站|机场|教室|办公室|实验室)\d*[A-Za-z0-9楼厅室号]*|\d+楼[\u4e00-\u9fff0-9]{0,6}(?:会场|会议室|教室|厅))|(?:在|到|去|于)\s*(\d{3,4}(?:教室|室|房间)?)(?![点分时年])/;

export function extractVenueHint(what: string, originNote = ""): string {
  const cleanVenue = (s: string) => s.replace(/^(?:今天|明天|后天|今晚|明早|上午|下午|晚上|早上|中午|周[一二三四五六日天]|星期[一二三四五六日天])+/, "").trim();
  const pick = (text: string) => {
    const m = VENUE_RE.exec(text);
    const raw = m?.[1] || m?.[2] || "";
    return raw ? cleanVenue(raw) : "";
  };
  return pick(what) || pick(originNote) || "";
}

export function buildWeatherAdvice(w: WeatherSnapshot | null, isOnline: boolean): { summary: string; advice: string; needWarn: boolean } {
  if (!w) return { summary: "", advice: "", needWarn: false };
  const deg = Math.round(w.tempC);
  const range = typeof w.lowC === "number" && typeof w.highC === "number"
    ? `（${Math.round(w.lowC)}°/${Math.round(w.highC)}°）`
    : "";
  const summary = `${w.label} ${deg}°C${range}`;
  if (isOnline) return { summary, advice: "", needWarn: false };
  if (w.code === "rain" || w.code === "storm") {
    return { summary, advice: `天气「${w.label}」${deg}°C，出门记得带伞并预留路况余量`, needWarn: true };
  }
  if (w.code === "snow" || deg <= 8) {
    return { summary, advice: `室外偏冷（${deg}°C${range}），出门记得加件保暖外套`, needWarn: true };
  }
  if (deg >= 30) {
    return { summary, advice: `室外偏热（${deg}°C），注意防晒补水`, needWarn: false };
  }
  return { summary, advice: `当前${summary}，出行体感较舒适`, needWarn: false };
}

export interface PrepCardDeps {
  now?: number;
  todos?: readonly TodoRow[];
  timetableEntries?: readonly TimetableEntry[];
  termStart?: string;
  weather?: WeatherSnapshot | null;
  privacy?: boolean;
  readyFilesLookup?: (topic: string, askAt: number, now: number) => Array<{ name: string; path: string; mtime: number }>;
  recentObsLookup?: (now: number) => Array<{ fromMs: number; sourceLabel: string; statement: string; channel?: string }>;
  courseObsLookup?: (now: number) => Array<{ fromMs: number; sourceLabel: string; statement: string; channel?: string }>;
  sessionsLookup?: () => readonly SessionRecord[];
  ownerAliases?: readonly string[];
  holidayLookup?: (dayKey: string) => ReturnType<typeof holidayOf>;
}

interface UpcomingClassSlot {
  entry: TimetableEntry;
  dayKey: string;
  startMs: number;
  weekNo: number | null;
}

function findUpcomingActiveClasses(
  entries: readonly TimetableEntry[],
  now: number,
  termStart?: string,
  lookupHoliday: (dayKey: string) => ReturnType<typeof holidayOf> = holidayOf,
): UpcomingClassSlot[] {
  if (!entries.length) return [];
  const slots: UpcomingClassSlot[] = [];
  for (const dayOffset of [0, 1]) {
    const probeMs = now + dayOffset * 86_400_000;
    const dayKey = appDayKey(probeMs);
    if (lookupHoliday(dayKey)?.kind === "休") continue;
    const rawWd = appParts(probeMs).weekday;
    const wd = rawWd === 0 ? 7 : rawWd;
    for (const entry of entries) {
      if (entry.weekday !== wd || !entry.start) continue;
      const startMs = appAtDayKey(dayKey, entry.start);
      if (!Number.isFinite(startMs)) continue;
      if (startMs < now - 15 * 60_000 || startMs > now + CLASS_HORIZON_MS) continue;
      if (!isEntryActiveOn(entry, startMs, termStart)) continue;
      slots.push({
        entry,
        dayKey,
        startMs,
        weekNo: teachingWeekAt(startMs, termStart),
      });
    }
  }
  return slots.sort((a, b) => a.startMs - b.startMs);
}

export function buildActionablePrepCards(deps: PrepCardDeps = {}): ActionablePrepCard[] {
  const now = deps.now ?? Date.now();
  const priv = deps.privacy ?? privacyOn();
  const todos = deps.todos ?? openTodos(40);
  const ttEntries = deps.timetableEntries !== undefined ? deps.timetableEntries : timetable();
  const termStart = deps.termStart !== undefined ? deps.termStart : currentTermStart();
  const weather = deps.weather !== undefined ? deps.weather : getCachedWeather(now);
  const lookupHoliday = deps.holidayLookup ?? holidayOf;

  const upcomingTodos = todos
    .filter((t) => t.state === "open" && !!t.dueAt)
    .map((t) => ({ t, dueMs: Date.parse(t.dueAt) }))
    .filter((x) => Number.isFinite(x.dueMs) && x.dueMs >= now - OVERDUE_GRACE_MS && x.dueMs <= now + HORIZON_MS)
    .sort((a, b) => a.dueMs - b.dueMs)
    .slice(0, 4);

  const upcomingClasses = findUpcomingActiveClasses(ttEntries, now, termStart, lookupHoliday);

  if (!upcomingTodos.length && !upcomingClasses.length) return [];

  const recentObs = priv
    ? []
    : deps.recentObsLookup
      ? deps.recentObsLookup(now)
      : observedReady()
        ? listObserved({ sinceMs: now - GENERAL_CLUE_LOOKBACK_MS, limit: 200 })
            .filter((it) => it.fromMs >= now - GENERAL_CLUE_LOOKBACK_MS && it.channel !== "screen")
            .map((it) => ({
              fromMs: it.fromMs,
              sourceLabel: it.sourceLabel || it.channel,
              statement: it.statement,
              channel: it.channel,
            }))
        : [];
  const courseObs = priv
    ? []
    : deps.courseObsLookup
      ? deps.courseObsLookup(now)
      : deps.recentObsLookup
        ? recentObs
        : observedReady()
          ? (() => {
              const merged = [...recentObs];
              const seen = new Set(merged.map((o) => `${o.fromMs}|${o.sourceLabel}|${o.statement.slice(0, 32)}`));
              for (const it of listObserved({ channel: "chat", sinceMs: now - COURSE_CLUE_LOOKBACK_MS, limit: 600 })) {
                if (it.fromMs < now - COURSE_CLUE_LOOKBACK_MS) continue;
                const item = {
                  fromMs: it.fromMs,
                  sourceLabel: it.sourceLabel || it.channel,
                  statement: it.statement,
                  channel: it.channel,
                };
                const key = `${item.fromMs}|${item.sourceLabel}|${item.statement.slice(0, 32)}`;
                if (seen.has(key)) continue;
                seen.add(key);
                merged.push(item);
              }
              return merged;
            })()
          : recentObs;
  const allSessions: readonly SessionRecord[] = priv
    ? []
    : deps.sessionsLookup
      ? deps.sessionsLookup()
      : deps.timetableEntries !== undefined
        ? []
        : (() => { try { return listSessions(); } catch { return []; } })();

  const resolvedOwnerAliases = deps.ownerAliases ?? (() => {
    try { return ownerAliases().map((a) => a.alias); } catch { return []; }
  })();
  const cards: ActionablePrepCard[] = [];
  const coveredClassIds = new Set<string>();

  for (const { t, dueMs } of upcomingTodos) {
    const minutesUntil = Math.round((dueMs - now) / 60_000);
    const urgency: ActionablePrepCard["urgency"] =
      minutesUntil <= 90 ? "imminent" : minutesUntil <= 12 * 60 ? "today" : "upcoming";
    const fullText = `${t.what} ${t.originNote || ""}`;
    const isExam = EXAM_RE.test(fullText);
    const isMeeting = MEETING_RE.test(fullText);
    const isTravel = TRAVEL_RE.test(fullText);
    const needsDeliverable = DELIVERABLE_RE.test(fullText);

    const matchedClass = upcomingClasses.find(
      (c) => Math.abs(c.startMs - dueMs) <= 35 * 60_000
        && (fullText.includes(c.entry.course) || /上课|课程|教室|课堂/.test(fullText)),
    );
    if (matchedClass) coveredClassIds.add(`${matchedClass.entry.id}:${matchedClass.dayKey}`);

    const venue = extractVenueHint(t.what, t.originNote || "") || matchedClass?.entry.place || "";
    const isOnline = STRICT_ONLINE_RE.test(fullText) || (ONLINE_RE.test(t.what) && !venue);

    const leadMin = isOnline ? 10 : isTravel ? 40 : isExam ? 30 : venue || isMeeting ? 20 : 15;
    const departMs = dueMs - leadMin * 60_000;
    const departureHint = isOnline
      ? `线上进行 · 建议 ${appHm(departMs)} 提前测试设备就位`
      : venue
        ? `地点「${venue}」· 建议最晚 ${appHm(departMs)} 动身（提前 ${leadMin} 分钟）`
        : `建议提前 ${leadMin} 分钟（约 ${appHm(departMs)}）做好准备`;

    const wInfo = buildWeatherAdvice(weather, isOnline);
    const checklist: PrepChecklistItem[] = [];

    if (matchedClass) {
      const wk = matchedClass.weekNo ? `第 ${matchedClass.weekNo} 周 · ` : "";
      const teacher = matchedClass.entry.teacher ? ` · ${matchedClass.entry.teacher}` : "";
      checklist.push({
        kind: "course",
        status: "info",
        text: `匹配课表：${wk}${matchedClass.entry.course}${teacher}`,
      });
    }

    const divLedger = ledgerFromTodo(t.what, t.originNote || "", resolvedOwnerAliases);
    const divisionHint = divLedger.ownerSlots.size
      ? [...divLedger.ownerSlots].map(slotDisplayLabel).join("、")
      : "";
    if (divisionHint) {
      checklist.push({
        kind: "division",
        status: "info",
        text: `你负责的部分：${divisionHint}`,
      });
    } else if (divLedger.peerSlots.get("role:present")) {
      checklist.push({
        kind: "division",
        status: "info",
        text: `本组汇报主讲：${divLedger.peerSlots.get("role:present")}（非你上台）`,
      });
    }

    let linkedFolder = "";
    if (!priv) {
      try {
        for (const ent of findEntitiesInText(fullText, 3)) {
          const folderEdge = queryRelatedCurrentEdges(ent.id, now, 10).find((e) => e.predicate === "has_folder");
          if (folderEdge?.objectName) { linkedFolder = folderEdge.objectName; break; }
        }
      } catch {  }
    }

    if (wInfo.advice) {
      checklist.push({
        kind: "weather",
        status: wInfo.needWarn ? "warn" : "info",
        text: wInfo.advice,
      });
    }

    const createdMs = Date.parse(t.createdAt) || (now - 7 * 86_400_000);
    const readyFiles = priv
      ? []
      : deps.readyFilesLookup
        ? deps.readyFilesLookup(t.what, createdMs, now)
        : fileIndexReady()
          ? findReadyFiles(t.what, createdMs, now, 2).map((f) => ({ name: f.name, path: f.path, mtime: f.mtime }))
          : [];

    if (needsDeliverable) {
      if (readyFiles.length) {
        checklist.push({
          kind: "file",
          status: "ok",
          text: `本机已定位相关文件：${readyFiles.map((f) => f.name).slice(0, 2).join("、")}`,
        });
      } else {
        checklist.push({
          kind: "file",
          status: "warn",
          text: "暂未在本机找到对应成稿/材料，出发前记得核对是否已准备好",
        });
      }
    }

    if (isExam) {
      checklist.push({ kind: "essential", status: "warn", text: "考前必备：核对证件（校园卡/身份证/准考证）与文具" });
    } else if (isTravel) {
      checklist.push({ kind: "essential", status: "info", text: "出行前核对身份证件、充电宝与行程票务信息" });
    } else if (isMeeting && !needsDeliverable) {
      checklist.push({ kind: "essential", status: "info", text: "可提前开随身听/实时答题，散会后自动归档提纲与 Q&A" });
    }

    const recentClues: ActionablePrepCard["recentClues"] = [];
    for (const obs of recentObs) {
      if (recentClues.length >= 2) break;
      const stmt = obs.statement.replace(/\s+/g, " ").trim();
      if (isNoisyPrepClueObs(obs, t.what)) continue;
      if (isUnrelatedFileOrTopicClue(stmt, t.what)) continue;
      if (t.originNote && t.originNote.includes(stmt.slice(0, 20))) continue;
      if (sharesConcreteTopic(stmt, t.what)) {
        recentClues.push({ atMs: obs.fromMs, source: obs.sourceLabel, text: stmt.slice(0, 88) });
        checklist.push({ kind: "clue", status: "info", text: `近期补充（${obs.sourceLabel}）：${stmt.slice(0, 56)}` });
      }
    }

    cards.push({
      cardKey: `todo:${t.id}`,
      kind: "todo",
      todoId: t.id,
      what: t.what,
      dueAt: t.dueAt,
      dueHm: appHm(dueMs),
      minutesUntil,
      urgency,
      venue,
      departureHint,
      weatherSummary: wInfo.summary,
      weatherAdvice: wInfo.advice,
      ...(divisionHint ? { divisionHint } : {}),
      ...(linkedFolder ? { linkedFolder } : {}),
      checklist: checklist.slice(0, 6),
      readyFiles,
      recentClues,
    });
  }

  for (const cls of upcomingClasses) {
    const cKey = `${cls.entry.id}:${cls.dayKey}`;
    if (coveredClassIds.has(cKey)) continue;
    const minutesUntil = Math.round((cls.startMs - now) / 60_000);
    const urgency: ActionablePrepCard["urgency"] =
      minutesUntil <= 90 ? "imminent" : minutesUntil <= 12 * 60 ? "today" : "upcoming";
    const venue = cls.entry.place || "";
    const isOnline = ONLINE_RE.test(`${cls.entry.course} ${venue}`);
    const leadMin = isOnline ? 10 : 20;
    const departMs = cls.startMs - leadMin * 60_000;
    const departureHint = isOnline
      ? `线上课程 · 建议 ${appHm(departMs)} 提前进课堂`
      : venue
        ? `教室「${venue}」· 建议最晚 ${appHm(departMs)} 出发（提前 ${leadMin} 分钟）`
        : `建议提前 ${leadMin} 分钟（约 ${appHm(departMs)}）做好课前准备`;

    const wInfo = buildWeatherAdvice(weather, isOnline);
    const checklist: PrepChecklistItem[] = [];
    const wkText = cls.weekNo ? `第 ${cls.weekNo} 周` : "本学期";
    const metaParts = [wkText, cls.entry.teacher ? `任课 ${cls.entry.teacher}` : "", cls.entry.weeks || ""].filter(Boolean);
    checklist.push({ kind: "course", status: "info", text: `课表生效：${metaParts.join(" · ")}` });

    if (wInfo.advice) {
      checklist.push({ kind: "weather", status: wInfo.needWarn ? "warn" : "info", text: wInfo.advice });
    }

    const readyFiles = priv
      ? []
      : deps.readyFilesLookup
        ? deps.readyFilesLookup(cls.entry.course, now - 14 * 86_400_000, now)
        : fileIndexReady()
          ? findReadyFiles(cls.entry.course, now - 14 * 86_400_000, now, 2).map((f) => ({ name: f.name, path: f.path, mtime: f.mtime }))
          : [];
    if (readyFiles.length) {
      checklist.push({
        kind: "file",
        status: "ok",
        text: `课程相关材料：${readyFiles.map((f) => f.name).slice(0, 2).join("、")}`,
      });
    }

    if (allSessions.length) {
      const courseLow = cls.entry.course.toLowerCase();
      const prevSession = allSessions
        .filter((s) =>
          !s.blocked
          && s.status === "好了"
          && s.fromMs < cls.startMs
          && (
            (s.course && (s.course.toLowerCase().includes(courseLow) || courseLow.includes(s.course.toLowerCase())))
            || (s.summary?.topic && s.summary.topic.toLowerCase().includes(courseLow))
          ),
        )
        .sort((a, b) => b.fromMs - a.fromMs)[0];
      if (prevSession?.summary) {
        const qList = prevSession.summary.questions ?? [];
        const outline = prevSession.summary.outline ?? [];
        const snippet = qList.length
          ? `上节课留有 ${qList.length} 个问题：${String(qList[0]?.question || "").slice(0, 36)}`
          : outline.length
            ? `上节课要点：${outline.slice(0, 2).join("；").slice(0, 56)}`
            : prevSession.summary.topic
              ? `上节课主题：${prevSession.summary.topic.slice(0, 48)}`
              : "";
        if (snippet) {
          checklist.push({ kind: "course", status: "info", text: snippet });
        }
      }
    }

    const recentClues: ActionablePrepCard["recentClues"] = [];
    const matchedCourseObs = courseObs
      .map((obs) => ({ obs, hit: matchesCoursePrepClue(obs, cls.entry.course, now) }))
      .filter((x) => x.hit.matched)
      .sort((a, b) =>
        Number(b.hit.carryOrUrgent) - Number(a.hit.carryOrUrgent)
        || Number(b.hit.byCourseGroup) - Number(a.hit.byCourseGroup)
        || b.obs.fromMs - a.obs.fromMs,
      );
    const seenClueTexts = new Set<string>();
    for (const { obs, hit } of matchedCourseObs) {
      if (recentClues.length >= 2) break;
      const stmt = obs.statement.replace(/\s+/g, " ").trim();
      const dedupKey = stmt.slice(0, 32);
      if (seenClueTexts.has(dedupKey)) continue;
      seenClueTexts.add(dedupKey);
      recentClues.push({ atMs: obs.fromMs, source: obs.sourceLabel, text: stmt.slice(0, 88) });
      checklist.push({
        kind: "clue",
        status: hit.carryOrUrgent ? "warn" : "info",
        text: `课前提醒（${obs.sourceLabel}）：${stmt.slice(0, 56)}`,
      });
    }

    cards.push({
      cardKey: `class:${cKey}`,
      kind: "class",
      todoId: 0,
      what: `${cls.entry.course}（课前准备）`,
      dueAt: new Date(cls.startMs).toISOString(),
      dueHm: appHm(cls.startMs),
      minutesUntil,
      urgency,
      venue,
      departureHint,
      weatherSummary: wInfo.summary,
      weatherAdvice: wInfo.advice,
      checklist: checklist.slice(0, 5),
      readyFiles,
      recentClues,
    });
  }

  return cards
    .sort((a, b) => a.minutesUntil - b.minutesUntil)
    .slice(0, 4);
}

export type PrepBubbleReason = "missing_file" | "new_clue" | "weather_warn" | "exam_essential";

export interface ActionablePrepTrigger {
  card: ActionablePrepCard;
  reasons: PrepBubbleReason[];
  summaryLine: string;
}

const PRE_EVENT_MIN_MIN = 15;
const PRE_EVENT_MAX_MIN = 135;
const PREP_SENT_KEEP_MS = 24 * 3_600_000;
const sentPrepBubbleKeys = new Map<string, number>();
let prepBubbleFileOverride: string | null = null;
let prepBubbleLoaded = false;
let prepBubbleMemoryOnlyForTest = false;

const prepBubbleStorePath = () => prepBubbleFileOverride ?? dataPath("prep-bubble-sent.json");

function loadSentPrepBubbles(now = Date.now()): void {
  if (prepBubbleLoaded) return;
  prepBubbleLoaded = true;
  if (prepBubbleMemoryOnlyForTest && !prepBubbleFileOverride) return;
  try {
    const raw = JSON.parse(fs.readFileSync(prepBubbleStorePath(), "utf8")) as Record<string, unknown>;
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw)) {
        const ts = Number(v);
        if (k && Number.isFinite(ts) && now - ts <= PREP_SENT_KEEP_MS) {
          sentPrepBubbleKeys.set(k, ts);
        }
      }
    }
  } catch {  }
}

function saveSentPrepBubbles(now = Date.now()): void {
  if (prepBubbleMemoryOnlyForTest && !prepBubbleFileOverride) return;
  const obj: Record<string, number> = {};
  for (const [k, ts] of sentPrepBubbleKeys.entries()) {
    if (now - ts <= PREP_SENT_KEEP_MS) obj[k] = ts;
  }
  const p = prepBubbleStorePath();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch {  }
}

export function _setPrepBubbleFileForTest(p: string | null): void {
  prepBubbleFileOverride = p;
  prepBubbleLoaded = false;
  prepBubbleMemoryOnlyForTest = false;
  sentPrepBubbleKeys.clear();
}

export function _resetPrepBubbleSentForTest(): void {
  sentPrepBubbleKeys.clear();
  prepBubbleLoaded = true;
  if (!prepBubbleFileOverride) {
    prepBubbleMemoryOnlyForTest = true;
  }
}

export function actionableReasonsOfPrepCard(card: ActionablePrepCard): PrepBubbleReason[] {
  const reasons: PrepBubbleReason[] = [];
  if (card.checklist.some((c) => c.kind === "file" && c.status === "warn")) reasons.push("missing_file");
  if (card.recentClues.length > 0) reasons.push("new_clue");
  if (card.checklist.some((c) => c.kind === "weather" && c.status === "warn")) reasons.push("weather_warn");
  if (card.checklist.some((c) => c.kind === "essential" && c.status === "warn")) reasons.push("exam_essential");
  return reasons;
}

export function pickActionablePrepTrigger(
  now = Date.now(),
  deps: PrepCardDeps = {},
): ActionablePrepTrigger | null {
  loadSentPrepBubbles(now);
  for (const [k, at] of sentPrepBubbleKeys.entries()) {
    if (now - at > PREP_SENT_KEEP_MS) sentPrepBubbleKeys.delete(k);
  }
  const cards = buildActionablePrepCards({ ...deps, now });
  for (const card of cards) {
    if (card.minutesUntil < PRE_EVENT_MIN_MIN || card.minutesUntil > PRE_EVENT_MAX_MIN) continue;
    const prevAt = sentPrepBubbleKeys.get(card.cardKey);
    if (prevAt && now - prevAt < 18 * 3_600_000) continue;
    const reasons = actionableReasonsOfPrepCard(card);
    if (!reasons.length) continue;

    const bits: string[] = [];
    if (card.divisionHint) bits.push(`你负责 ${card.divisionHint}`);
    for (const c of card.checklist) {
      if (c.status === "warn" || c.kind === "clue") {
        bits.push(c.text);
        if (bits.length >= 2) break;
      }
    }
    const lead = card.minutesUntil >= 60
      ? `约 ${Math.round(card.minutesUntil / 30) * 0.5} 小时后（${card.dueHm}）`
      : `${card.minutesUntil} 分钟后（${card.dueHm}）`;
    const summaryLine = `${lead}「${card.what}」：${bits.join("；") || card.departureHint}`;
    return { card, reasons, summaryLine };
  }
  return null;
}

export function markPrepBubbleSent(cardKey: string, now = Date.now()): void {
  loadSentPrepBubbles(now);
  sentPrepBubbleKeys.set(cardKey, now);
  saveSentPrepBubbles(now);
}

export function formatPrepReminderSuffix(
  todo: TodoRow,
  deps: Omit<PrepCardDeps, "todos"> = {},
): string {
  const card = buildActionablePrepCards({ ...deps, todos: [todo], timetableEntries: deps.timetableEntries ?? [] })[0];
  if (!card) return "";
  const bits: string[] = [];
  if (card.venue && !todo.what.includes(card.venue)) bits.push(`地点 ${card.venue}`);
  const weatherWarn = card.checklist.find((c) => c.kind === "weather" && c.status === "warn");
  if (weatherWarn) {
    bits.push(/带伞/.test(weatherWarn.text) ? "有雨带伞" : /外套/.test(weatherWarn.text) ? "天冷添衣" : weatherWarn.text.slice(0, 14));
  }
  const fileItem = card.checklist.find((c) => c.kind === "file");
  if (fileItem) {
    bits.push(fileItem.status === "ok" ? `已备 ${card.readyFiles[0]?.name.slice(0, 18) || "材料"}` : "记得核对材料");
  } else {
    const essentialWarn = card.checklist.find((c) => c.kind === "essential" && c.status === "warn");
    if (essentialWarn) bits.push("带好证件文具");
  }
  if (!bits.length) return "";
  return bits.join(" · ").slice(0, 72);
}

export function handlePrepCardsHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method !== "GET" || url.pathname !== "/api/agent/prep-cards") return false;
  const cards = buildActionablePrepCards();
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify({ ok: true, cards, at: Date.now() }));
  return true;
}
