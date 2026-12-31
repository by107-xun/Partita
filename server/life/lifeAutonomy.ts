import fs from "node:fs";
import path from "node:path";
import { phoneBluetoothView } from "../devices/bluetooth";
import { getEnvironmentState } from "../devices/envState";
import { healthSummaryView } from "../devices/health";
import { listAdoptedSmartDeviceSummaries } from "../devices/smartHome";
import { getSpatialContinuitySnapshot } from "../devices/spatialContinuity";
import { listFacts } from "../memory";
import { observedDb } from "../observed/store";
import { readyParcels } from "../parcels/store";
import { dataPath } from "../paths";
import { calendarEntries } from "../phone/calendarAgenda";
import { privacyOn } from "../privacy";
import { extractVenueHint } from "../goals/prepCards";
import { matchesCourseName } from "../goals/collectiveRelevance";
import { holidayOf } from "../goals/cnHolidays";
import { isEntryActiveOn } from "../schedule/logic";
import { currentTermStart, timetable } from "../schedule/store";
import { envState } from "../state/envState";
import { writeFileAtomic } from "../system/atomicWrite";
import { appDayKey, appMdHm, appParts, appTimeAt, getAppTimeZone } from "../timezone";
import { openTodos } from "../todos";
import { getCachedWeather, type WeatherSnapshot } from "../weather";
import { listSmartWatchers, type SmartWatcher } from "../goals/smartWatchers";
import { activeLifeGoalPlans, extractGoalPlanNextStepHints, type GoalPlanNextStepHint } from "./goalPlans";
import { resolveCulturalFestivals, type CulturalFestivalTip } from "./culturalHolidays";
import {
  listLifeRecurring,
  listLifeWishes,
  recommendWishlistItems,
  type LifeRecurringItem,
  type LifeWishItem,
} from "./lifeWishlist";

export type LifeDomainKey =
  | "weatherCare"
  | "errandBundle"
  | "bodyRhythm"
  | "homeSafety"
  | "culturalFestivals"
  | "socialCare"
  | "lifeWishlist"
  | "scheduleConflicts"
  | "tripPrep"
  | "subscriptionGuard"
  | "goalPlans";

export const LIFE_DOMAIN_META: Record<LifeDomainKey, { label: string; desc: string }> = {
  culturalFestivals: { label: "节气与节日饮食", desc: "冬至/端午/中秋等饮食文化与特色节日建议" },
  weatherCare: { label: "天气骤变与带伞", desc: "明早降雨或大幅降温提前一晚/早间提醒" },
  homeSafety: { label: "离家设备巡检", desc: "离开家门后检查忘关的灯具/空调，提供一键关停建议" },
  errandBundle: { label: "顺路合单", desc: "出门/外出时打包待取快递与日用品补货小事" },
  bodyRhythm: { label: "精力与睡眠护航", desc: "结合手表个人基线做睡眠债降噪、体征关心与电量提醒" },
  socialCare: { label: "重要日子预警", desc: "提前 1–3 天轻声提醒在意之人的生日/纪念日" },
  lifeWishlist: { label: "愿望单与生活倒计时", desc: "7 天退货/续费倒计时与饭点/放松期零决策推荐" },
  scheduleConflicts: { label: "日程撞车调解", desc: "跨课表、手机日历与定时待办提前发现时间重叠或跨地点赶场冲突" },
  tripPrep: { label: "放假与出行筹备", desc: "联动车票盯守与已购票行程：放票预热 → 打包天气清点 → 临出发快检" },
  subscriptionGuard: { label: "隐形续费守护", desc: "从短信与通知自动捕获即将扣费的会员自动续费和免费试用期" },
  goalPlans: { label: "多步目标推进", desc: "对跨周旅行/健身/备考等大目标在合适节点温和提醒当下这一小步" },
};

export interface LifeAutonomyPrefs {
  enabled: boolean;
  domains: Record<LifeDomainKey, boolean>;
  dailyNudgeCap: number;
  quietStartHour: number;
  quietEndHour: number;
}

export interface LifeAutonomyRuntimeState {
  dayKey: string;
  nudgedToday: number;
  nudgedCardIds: Record<string, number>;
  dismissedIds: Record<string, number>;
  domainDismissStreak: Partial<Record<LifeDomainKey, number>>;
  domainLastNudgeAt: Partial<Record<LifeDomainKey, number>>;
}

interface LifeAutonomyStoreFile {
  version: 1;
  prefs: LifeAutonomyPrefs;
  runtime: LifeAutonomyRuntimeState;
}

export interface LifeCareCardAction {
  kind: "smarthome_off" | "complete_recurring" | "complete_wish" | "complete_goal_step" | "open_parcels" | "none";
  label: string;
  targetId?: string;
}

export interface LifeCareCard {
  id: string;
  domain: LifeDomainKey;
  delivery: "card" | "nudge";
  priority: number;
  badge: string;
  title: string;
  detail: string;
  action?: LifeCareCardAction;
}

export interface ActiveHomeDeviceBrief {
  deviceKey: string;
  alias: string;
  domain: string;
}

export interface SocialMilestoneHint {
  id: string;
  label: string;
  daysUntil: number;
  detail: string;
}

export interface ScheduleBlock {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  location?: string;
  originNote?: string;
  source: "timetable" | "calendar" | "todo";
}

export interface ScheduleConflictHint {
  id: string;
  kind: "overlap" | "tight_commute";
  startsInHours: number;
  title: string;
  detail: string;
}

export interface TripPrepHint {
  id: string;
  stage: "presale_soon" | "unbought_urgent" | "packing" | "depart_now";
  title: string;
  detail: string;
  urgent: boolean;
}

export interface SubscriptionAlertHint {
  id: string;
  service: string;
  snippet: string;
  source: string;
}

export interface LifeAutonomySignals {
  now: number;
  tz?: string;
  privacyOn: boolean;
  busyOrQuiet: boolean;
  sleeping: boolean;
  homeState: "at_home" | "away" | "unknown";
  awayMinutes: number;
  weather: WeatherSnapshot | null;
  readyParcelsCount: number;
  readyParcelsPreview: string[];
  activeHomeDevices: ActiveHomeDeviceBrief[];
  lastSleepMin: number | null;
  stressLevel: "low" | "normal" | "elevated" | "high" | null;
  hrAbovePersonalHigh: boolean;
  wristTempElevated: boolean;
  phoneBatteryPct: number | null;
  watchBatteryPct: number | null;
  chargingAtDesk: boolean;
  wishes: readonly LifeWishItem[];
  recurring: readonly LifeRecurringItem[];
  socialMilestones: readonly SocialMilestoneHint[];
  justFinishedIntenseFocus?: boolean;
  scheduleBlocks?: readonly ScheduleBlock[];
  tripHints?: readonly TripPrepHint[];
  subscriptionAlerts?: readonly SubscriptionAlertHint[];
  goalPlanSteps?: readonly GoalPlanNextStepHint[];
}

export interface LifeAutonomyEvalResult {
  cards: LifeCareCard[];
  eligibleNudge: LifeCareCard | null;
  todayFestival: CulturalFestivalTip | null;
  upcomingFestival: CulturalFestivalTip | null;
}

export const DEFAULT_LIFE_AUTONOMY_PREFS: LifeAutonomyPrefs = {
  enabled: true,
  domains: {
    culturalFestivals: true,
    weatherCare: true,
    homeSafety: true,
    errandBundle: true,
    bodyRhythm: true,
    socialCare: true,
    lifeWishlist: true,
    scheduleConflicts: true,
    tripPrep: true,
    subscriptionGuard: true,
    goalPlans: true,
  },
  dailyNudgeCap: 4,
  quietStartHour: 23,
  quietEndHour: 8,
};

const BASE_DOMAIN_COOLDOWN_MS = 4 * 3_600_000;
const DISMISS_TTL_MS = 24 * 3_600_000;

let fileOverride: string | null = null;
let storeCache: LifeAutonomyStoreFile | null = null;
let cachedHomeOnDevices: ActiveHomeDeviceBrief[] = [];
let cachedChargingAtDesk = false;

function storePath(): string {
  return fileOverride ?? dataPath("life-autonomy.json");
}

export function _setLifeAutonomyFileForTest(p: string | null): void {
  fileOverride = p;
  storeCache = null;
  cachedHomeOnDevices = [];
  cachedChargingAtDesk = false;
}

export function emptyLifeRuntimeState(now = Date.now()): LifeAutonomyRuntimeState {
  return {
    dayKey: appDayKey(now),
    nudgedToday: 0,
    nudgedCardIds: {},
    dismissedIds: {},
    domainDismissStreak: {},
    domainLastNudgeAt: {},
  };
}

function normalizePrefs(raw?: Partial<LifeAutonomyPrefs>): LifeAutonomyPrefs {
  const domains = { ...DEFAULT_LIFE_AUTONOMY_PREFS.domains };
  if (raw?.domains && typeof raw.domains === "object") {
    for (const k of Object.keys(domains) as LifeDomainKey[]) {
      if (typeof raw.domains[k] === "boolean") domains[k] = raw.domains[k]!;
    }
  }
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_LIFE_AUTONOMY_PREFS.enabled,
    domains,
    dailyNudgeCap: typeof raw?.dailyNudgeCap === "number" && Number.isFinite(raw.dailyNudgeCap)
      ? Math.max(0, Math.min(12, Math.round(raw.dailyNudgeCap)))
      : DEFAULT_LIFE_AUTONOMY_PREFS.dailyNudgeCap,
    quietStartHour: typeof raw?.quietStartHour === "number" ? Math.max(0, Math.min(23, Math.round(raw.quietStartHour))) : 23,
    quietEndHour: typeof raw?.quietEndHour === "number" ? Math.max(0, Math.min(23, Math.round(raw.quietEndHour))) : 8,
  };
}

function loadStore(now = Date.now()): LifeAutonomyStoreFile {
  if (!storeCache) {
    storeCache = {
      version: 1,
      prefs: normalizePrefs(),
      runtime: emptyLifeRuntimeState(now),
    };
    try {
      const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<LifeAutonomyStoreFile>;
      if (raw.prefs) storeCache.prefs = normalizePrefs(raw.prefs);
      if (raw.runtime && typeof raw.runtime === "object") {
        storeCache.runtime = {
          ...emptyLifeRuntimeState(now),
          ...raw.runtime,
        };
      }
    } catch {  }
  }
  const today = appDayKey(now);
  if (storeCache.runtime.dayKey !== today) {
    storeCache.runtime.dayKey = today;
    storeCache.runtime.nudgedToday = 0;
    storeCache.runtime.nudgedCardIds = {};
  }
  for (const [id, at] of Object.entries(storeCache.runtime.dismissedIds)) {
    if (now - at > DISMISS_TTL_MS) delete storeCache.runtime.dismissedIds[id];
  }
  return storeCache;
}

function saveStore(): void {
  if (!storeCache) return;
  try {
    writeFileAtomic(storePath(), JSON.stringify(storeCache, null, 2));
  } catch {  }
}

export function getLifeAutonomyPrefs(): LifeAutonomyPrefs {
  const p = loadStore().prefs;
  return { ...p, domains: { ...p.domains } };
}

export function patchLifeAutonomyPrefs(patch: {
  enabled?: boolean;
  domains?: Partial<Record<LifeDomainKey, boolean>>;
  dailyNudgeCap?: number;
  quietStartHour?: number;
  quietEndHour?: number;
}): LifeAutonomyPrefs {
  const st = loadStore();
  st.prefs = normalizePrefs({
    ...st.prefs,
    ...patch,
    domains: { ...st.prefs.domains, ...(patch.domains ?? {}) },
  });
  saveStore();
  return getLifeAutonomyPrefs();
}

export function dismissLifeCareCard(cardId: string, domain?: LifeDomainKey, now = Date.now()): void {
  const st = loadStore(now);
  if (cardId) st.runtime.dismissedIds[cardId] = now;
  if (domain) {
    st.runtime.domainDismissStreak[domain] = Math.min(4, (st.runtime.domainDismissStreak[domain] ?? 0) + 1);
  }
  saveStore();
}

export function noteLifeCareNudgeSent(card: Pick<LifeCareCard, "id" | "domain">, now = Date.now()): void {
  const st = loadStore(now);
  st.runtime.nudgedToday += 1;
  st.runtime.nudgedCardIds[card.id] = now;
  st.runtime.domainLastNudgeAt[card.domain] = now;
  saveStore();
}

function isInQuietHours(hour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  if (startHour > endHour) return hour >= startHour || hour < endHour;
  return hour >= startHour && hour < endHour;
}

export function extractUpcomingSocialMilestones(
  facts: readonly { id?: number; category?: string; content: string }[],
  now = Date.now(),
  tz = getAppTimeZone(),
): SocialMilestoneHint[] {
  const out: SocialMilestoneHint[] = [];
  const seen = new Set<string>();
  const targetDays: Array<{ month: number; day: number; offset: number }> = [];
  for (let d = 0; d <= 3; d++) {
    const p = appParts(now + d * 86_400_000, tz);
    targetDays.push({ month: p.month, day: p.day, offset: d });
  }

  for (const f of facts) {
    const text = String(f.content || "").trim();
    if (!/(?:生日|纪念日|周年)/.test(text)) continue;
    const m = /(?:(\d{1,2})\s*[月/.\-]\s*(\d{1,2})\s*[日号]?)/.exec(text);
    if (!m) continue;
    const month = parseInt(m[1], 10);
    const day = parseInt(m[2], 10);
    const hit = targetDays.find((t) => t.month === month && t.day === day);
    if (!hit) continue;
    const key = `${month}-${day}:${text.slice(0, 16)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const when = hit.offset === 0 ? "今天" : hit.offset === 1 ? "明天" : `${hit.offset}天后`;
    out.push({
      id: `social_${f.id ?? key}`,
      label: `${when}重要日子`,
      daysUntil: hit.offset,
      detail: `${when}（${month}月${day}日）：${text.slice(0, 40)}`,
    });
  }
  return out.sort((a, b) => a.daysUntil - b.daysUntil).slice(0, 3);
}

const ASYNC_DEADLINE_ONLY_RE =
  /(?:截止|ddl|提交|上交|交作业|交报告|发给|发到群|发群里|上传|填写|填表|填报|报备|告知|回复|核对|汇总|买票|购票|抢票|退货|续费|缴费|打卡|携带|自带|带好|带齐|带电脑|带笔记本|答题|在线答题|线上答题|综合作业答题|刷课|章节测验)/i;
const LIVE_ATTENDANCE_RE =
  /(?:上课|开会|例会|组会|会议|汇报|答辩|展示|演讲|上台|考试|笔试|机考|面试|测验|小测|讲座|论坛|研讨|实验课|做实验|上机|实训|监考|巡考|值班|实习|出差|出发|高铁|火车|航班|飞机|体检|挂号|看病|复诊|牙医|预约|约见|约饭|赴约|见面|聚餐|聚会|彩排|演出|比赛|训练|健身|理发|现场|到场|参加|出席|\bpre\b|presentation)/i;
const IN_CLASS_OR_SUBEVENT_RE =
  /(?:汇报|展示|演讲|上台|答辩|\bpre\b|presentation|随堂|课堂|小测|测验|考试|考核|期中|期末|笔试|机考|作业|实验|上机|签到|点名|考勤|调课|补课|换教室|带电脑|带笔记本|ppt|讲稿|讨论|分享|评讲|复盘|总结)/i;
const SPECIFIC_ROOM_RE =
  /[a-z]?\d{3,4}|(?:教室|会议室|实验室|报告厅|礼堂|机房|办公室|教学楼|实验楼|体育馆|操场|室|厅|馆)/i;
const GENERIC_2CHAR_STEMS = new Set([
  "专业", "课程", "大学", "现代", "基础", "综合", "应用", "理论", "实践", "实训",
  "专题", "研究", "管理", "系统", "分析", "技术", "信息", "中国", "社会", "小组",
  "工作", "日常", "安排", "活动", "通知", "提醒", "会议",
]);
const GENERIC_SCHEDULE_BIGRAMS = new Set([
  "管理", "实务", "系统", "政策", "技术", "分析", "研究", "学术", "信息", "学生",
  "课程", "专题", "实训", "实验", "写作", "方法", "导论", "概论", "原理", "基础",
  "应用", "理论", "综合", "医学", "医药", "卫生", "企业", "社会", "经济", "法律",
  "法规", "科学", "工程", "设计", "程序", "中国", "特色", "现代", "评估", "小组",
  "汇报", "会议", "通知", "安排", "时间", "同学", "作业", "考试", "测验",
]);

export function isCompetingScheduleTodo(what: string): boolean {
  const s = String(what || "").trim();
  if (!s) return false;
  return !(ASYNC_DEADLINE_ONLY_RE.test(s) && !LIVE_ATTENDANCE_RE.test(s));
}

function normScheduleText(s: string): string {
  return String(s || "").replace(/[\s（()）【】\[\]·\-—_:：,，。！？!?/\\]+/g, "").toLowerCase();
}

function scheduleCoreTitle(title: string): string {
  let out = String(title || "")
    .replace(/[（(\[【][^）)\]】]*[）)\]】]/g, "")
    .replace(/^(?:20\d{2}[./\-年])?(?:0?[1-9]|1[0-2])[./\-月](?:0?[1-9]|[12]\d|3[01])[日号]?\s*/g, "")
    .replace(/^(?:今天|明天|后天|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上)\s*/g, "");
  out = normScheduleText(out);
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/(?:第?[一二三四五六七八九十\d]+[班组]|(?:[a-z]\d?|\d+)班|(?:实验|理论|通识|必修|选修)?课程?|小组|班级)$/i, "")
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function normRoom(loc?: string): string {
  return String(loc || "").replace(/[\s\-—_·()（）【】\[\]]+/g, "").toLowerCase();
}

function roomsMatch(locA?: string, locB?: string): boolean {
  const a = normRoom(locA);
  const b = normRoom(locB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 3 && b.includes(a)) return true;
  if (b.length >= 3 && a.includes(b)) return true;
  return false;
}

function roomsExplicitlyDiffer(locA?: string, locB?: string): boolean {
  const a = normRoom(locA);
  const b = normRoom(locB);
  return Boolean(a && b && !roomsMatch(a, b));
}

function specificScheduleBigrams(core: string): Set<string> {
  const out = new Set<string>();
  const runs = core.match(/[\u4e00-\u9fff]{2,}|[a-z0-9]{3,}/g) ?? [];
  for (const run of runs) {
    if (/^[a-z0-9]+$/.test(run)) {
      out.add(run);
      continue;
    }
    for (let i = 0; i + 2 <= run.length; i++) {
      const bg = run.slice(i, i + 2);
      if (!GENERIC_SCHEDULE_BIGRAMS.has(bg)) out.add(bg);
    }
  }
  return out;
}

function areSameOrNestedScheduleEvents(a: ScheduleBlock, b: ScheduleBlock): boolean {
  const na = normScheduleText(a.title);
  const nb = normScheduleText(b.title);
  if (na && nb && (na.includes(nb) || nb.includes(na))) return true;

  const ca = scheduleCoreTitle(a.title);
  const cb = scheduleCoreTitle(b.title);
  if (ca.length >= 3 && (nb.includes(ca) || cb.includes(ca))) return true;
  if (cb.length >= 3 && (na.includes(cb) || ca.includes(cb))) return true;

  const closeStart = Math.abs(a.startMs - b.startMs) <= 15 * 60_000;
  if (a.source !== b.source) {
    if (ca.length === 2 && !GENERIC_2CHAR_STEMS.has(ca) && nb.includes(ca) && (IN_CLASS_OR_SUBEVENT_RE.test(b.title) || closeStart)) {
      return true;
    }
    if (cb.length === 2 && !GENERIC_2CHAR_STEMS.has(cb) && na.includes(cb) && (IN_CLASS_OR_SUBEVENT_RE.test(a.title) || closeStart)) {
      return true;
    }
  }

  const course = a.source === "timetable" && b.source !== "timetable"
    ? a
    : b.source === "timetable" && a.source !== "timetable"
      ? b
      : null;
  if (course) {
    const other = course === a ? b : a;
    const courseCore = scheduleCoreTitle(course.title);
    const note = String(other.originNote || "").trim();
    if (note) {
      const linkedByNote = matchesCourseName(note, [course.title])
        || (courseCore.length >= 3 && normScheduleText(note).includes(courseCore));
      if (linkedByNote && (!roomsExplicitlyDiffer(course.location, other.location) || IN_CLASS_OR_SUBEVENT_RE.test(other.title))) {
        return true;
      }
    }
    const courseRoom = normRoom(course.location);
    if (courseRoom.length >= 3 && SPECIFIC_ROOM_RE.test(course.location || "") && normScheduleText(other.title).includes(courseRoom) && IN_CLASS_OR_SUBEVENT_RE.test(other.title)) {
      return true;
    }
  }

  if (a.location && b.location && roomsMatch(a.location, b.location)) {
    const specific = SPECIFIC_ROOM_RE.test(a.location) || SPECIFIC_ROOM_RE.test(b.location);
    if (specific || (course && IN_CLASS_OR_SUBEVENT_RE.test((course === a ? b : a).title))) {
      return true;
    }
  }

  if (a.source !== b.source && Math.abs(a.startMs - b.startMs) <= 30 * 60_000 && !roomsExplicitlyDiffer(a.location, b.location)) {
    const ga = specificScheduleBigrams(ca);
    const gb = specificScheduleBigrams(cb);
    const denom = Math.min(ga.size, gb.size);
    if (denom >= 2) {
      let hits = 0;
      for (const g of ga) if (gb.has(g)) hits++;
      if (hits >= 2 && hits / denom >= 0.5) return true;
    }
  }

  return false;
}

function clipScheduleTitle(s: string, max = 18): string {
  const t = String(s || "").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function detectScheduleConflicts(
  blocks: readonly ScheduleBlock[],
  now = Date.now(),
  tz = getAppTimeZone(),
): ScheduleConflictHint[] {
  const win = blocks
    .filter((b) => Number.isFinite(b.startMs) && Number.isFinite(b.endMs) && b.endMs > b.startMs && b.endMs > now && b.startMs <= now + 36 * 3_600_000)
    .sort((a, b) => a.startMs - b.startMs);
  const out: ScheduleConflictHint[] = [];

  for (let i = 0; i < win.length; i++) {
    for (let j = i + 1; j < win.length; j++) {
      const a = win[i];
      const b = win[j];
      if (b.startMs - a.endMs > 15 * 60_000) break;
      const na = normScheduleText(a.title);
      const nb = normScheduleText(b.title);
      if (na && nb && (na.includes(nb) || nb.includes(na))) continue;

      const overlapMin = Math.round((Math.min(a.endMs, b.endMs) - b.startMs) / 60_000);
      const startsInHours = Math.max(0, Math.round((a.startMs - now) / 3_600_000));
      const aTime = appMdHm(a.startMs, tz);
      const bTime = appMdHm(b.startMs, tz);

      if (overlapMin >= 10) {
        if (areSameOrNestedScheduleEvents(a, b)) continue;
        out.push({
          id: `conflict:overlap:${a.id}:${b.id}`,
          kind: "overlap",
          startsInHours,
          title: `日程撞车：「${clipScheduleTitle(a.title)}」与「${clipScheduleTitle(b.title)}」重叠约 ${overlapMin} 分钟`,
          detail: `${aTime}「${a.title}」撞上 ${bTime}「${b.title}」，建议提前协调改期、请假或分派顺序`,
        });
      } else {
        const gapMin = Math.round((b.startMs - a.endMs) / 60_000);
        const locA = (a.location || "").trim();
        const locB = (b.location || "").trim();
        if (gapMin >= 0 && gapMin <= 15 && locA && locB && !roomsMatch(locA, locB)) {
          out.push({
            id: `conflict:commute:${a.id}:${b.id}`,
            kind: "tight_commute",
            startsInHours,
            title: `紧挨跨地点赶场：${locA} → ${locB} 仅间隔 ${gapMin} 分钟`,
            detail: `「${a.title}」结束后仅 ${gapMin} 分钟就要在 ${locB} 开始「${b.title}」，建议提前规划路线或预留缓冲`,
          });
        }
      }
      if (out.length >= 2) return out;
    }
  }
  return out;
}

export function extractTripPrepHints(watchers: readonly SmartWatcher[], now = Date.now()): TripPrepHint[] {
  const out: TripPrepHint[] = [];
  for (const w of watchers) {
    if (w.kind !== "ticket_sale" || !w.ticket) continue;
    const t = w.ticket;
    if (w.state === "active") {
      if (t.saleOpenMs) {
        const hrsToSale = (t.saleOpenMs - now) / 3_600_000;
        if (hrsToSale > 0 && hrsToSale <= 72) {
          const leftTxt = hrsToSale < 24 ? `${Math.max(1, Math.round(hrsToSale))} 小时` : `${Math.round(hrsToSale / 24)} 天`;
          out.push({
            id: `trip:presale:${w.id}`,
            stage: "presale_soon",
            title: `距离「${w.title}」放票还有约 ${leftTxt}`,
            detail: `${t.saleOpenLabel || "即将开售"}，建议提前在 12306/售票端预填乘车人与备选车次，开售前 30 分钟我会再提醒`,
            urgent: hrsToSale <= 24,
          });
          continue;
        }
      }
      if (t.travelDateMs) {
        const daysToTravel = (t.travelDateMs - now) / 86_400_000;
        if (daysToTravel > 0 && daysToTravel <= 5) {
          out.push({
            id: `trip:unbought:${w.id}`,
            stage: "unbought_urgent",
            title: `距「${w.title}」不足 ${Math.max(1, Math.ceil(daysToTravel))} 天，尚未检测到出票`,
            detail: "如果已经买好票直接跟我说一声（或同步日历），我会自动取消购票盯守并转为出发提醒",
            urgent: daysToTravel <= 3,
          });
        }
      }
    } else if (w.state === "fulfilled" && t.confirmedTrip) {
      const departMs = t.travelDateMs || t.confirmedTrip.at;
      const hrsToDepart = (departMs - now) / 3_600_000;
      const code = t.confirmedTrip.carrierCode ? `（${t.confirmedTrip.carrierCode}）` : "";
      if (hrsToDepart > 0 && hrsToDepart <= 6) {
        out.push({
          id: `trip:depart:${w.id}`,
          stage: "depart_now",
          title: `即将出发${code}：「${w.title}」临行快检`,
          detail: "检查身份证/学生证、充电宝、耳机与随身水杯，出门前顺手确认宿舍/家里灯与电器已关",
          urgent: true,
        });
      } else if (hrsToDepart > 6 && hrsToDepart <= 72) {
        out.push({
          id: `trip:packing:${w.id}`,
          stage: "packing",
          title: `还有约 ${Math.max(1, Math.round(hrsToDepart / 24))} 天出发${code}，可以开始理行李了`,
          detail: `行程已确认（${t.confirmedTrip.summary.slice(0, 40)}），记得按目的地天气准备换洗衣物、充电器与身份证件`,
          urgent: false,
        });
      }
    }
  }
  return out.slice(0, 3);
}

const SUB_CHARGE_RE = /(?:自动续费|即将扣费|即将自动扣款|免费试用.{0,12}(?:结束|到期|扣费)|会员.{0,8}(?:即将到期|续费)|次月自动续费|7天免费|连续包月.{0,10}(?:扣款|到期))/;
const SUB_CANCELLED_RE = /(?:已取消自动续费|已关闭自动续费|退订成功|取消续费成功)/;
const AWAY_EXEMPT_DEVICE_RE = /(?:桌面副屏|副屏|desk[_-]?screen|充电站|桌充|排插|插排|路由器|网关|光猫|冰箱|净水器|鱼缸|监控|摄像头|\bNAS\b)/i;

export function isAwaySafetyExemptDevice(d: { deviceKey?: string; alias?: string; domain?: string; domains?: readonly string[] }): boolean {
  const key = String(d.deviceKey || "").trim();
  const alias = String(d.alias || "").trim();
  if (/desk[_-]?screen/i.test(key) || /(?:桌面副屏|副屏)/.test(alias)) return true;
  if (AWAY_EXEMPT_DEVICE_RE.test(alias) || AWAY_EXEMPT_DEVICE_RE.test(key)) {
    const doms = d.domains ? [...d.domains] : (d.domain ? [d.domain] : []);
    if (!doms.some((x) => x === "light" || x === "climate" || x === "fan")) return true;
  }
  return false;
}

export function extractSubscriptionAlerts(
  lines: readonly { at: number; text: string; source: string }[],
  now = Date.now(),
): SubscriptionAlertHint[] {
  const out: SubscriptionAlertHint[] = [];
  const seen = new Set<string>();
  const since = now - 10 * 86_400_000;
  for (const l of lines) {
    if (l.at < since) continue;
    const text = String(l.text || "").replace(/\s+/g, " ").trim();
    if (text.length < 6 || !SUB_CHARGE_RE.test(text) || SUB_CANCELLED_RE.test(text)) continue;
    const subProdM = /【([^】]{2,16})】\s*([A-Za-z0-9\u4e00-\u9fff]{2,16})[：:]/.exec(text);
    const brandM = /【([^】]{2,16})】/.exec(text) ?? /([A-Za-z0-9\u4e00-\u9fff]{2,12})(?:会员|VIP|自动续费|免费试用|连续包月)/.exec(text);
    const service = (subProdM?.[2] && subProdM[2].length >= (subProdM[1]?.length ?? 0)
      ? subProdM[2]
      : brandM?.[1] || "某会员服务").trim();
    const key = service.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `sub:${key}:${appDayKey(l.at)}`,
      service,
      snippet: text.slice(0, 96),
      source: l.source || "通知消息",
    });
    if (out.length >= 2) break;
  }
  return out;
}

export function evaluateLifeAutonomy(
  signals: LifeAutonomySignals,
  prefs: LifeAutonomyPrefs,
  runtime: LifeAutonomyRuntimeState,
): LifeAutonomyEvalResult {
  const tz = signals.tz || getAppTimeZone();
  const parts = appParts(signals.now, tz);
  const day = appDayKey(signals.now, tz);
  const hour = parts.hour;
  const { today: todayFestival, upcoming: upcomingFestival } = resolveCulturalFestivals(signals.now, {
    tz,
    tempC: signals.weather?.tempC ?? null,
  });

  if (!prefs.enabled) {
    return { cards: [], eligibleNudge: null, todayFestival, upcomingFestival };
  }

  const cards: LifeCareCard[] = [];

  if (prefs.domains.culturalFestivals) {
    const fest = todayFestival ?? upcomingFestival;
    if (fest) {
      cards.push({
        id: `festival:${day}:${fest.id}`,
        domain: "culturalFestivals",
        delivery: fest.daysUntil === 0 && hour >= 9 && hour <= 20 ? "nudge" : "card",
        priority: fest.daysUntil === 0 ? 78 : 58,
        badge: fest.daysUntil === 0 ? `今日·${fest.name}` : `${fest.daysUntil}天后·${fest.name}`,
        title: fest.headline,
        detail: `${fest.ritualTip}（应景推荐：${fest.foodSuggestions.join(" / ")}）`,
        action: { kind: "none", label: "知道了" },
      });
    }
  }

  if (prefs.domains.weatherCare && signals.weather) {
    const w = signals.weather;
    const tomorrowRainy = w.tomorrowCode === "rain" || w.tomorrowCode === "storm" || w.tomorrowCode === "snow"
      || (typeof w.tomorrowRainProbPct === "number" && w.tomorrowRainProbPct >= 55);
    const tempDrop = typeof w.highC === "number" && typeof w.tomorrowHighC === "number"
      ? w.highC - w.tomorrowHighC
      : 0;
    const todayRainy = w.code === "rain" || w.code === "storm" || w.code === "snow"
      || (typeof w.rainProbPct === "number" && w.rainProbPct >= 60);

    if ((tomorrowRainy || tempDrop >= 6) && hour >= 18) {
      const reasons: string[] = [];
      if (tomorrowRainy) {
        reasons.push(`明天${w.tomorrowLabel || "有降水"}${typeof w.tomorrowRainProbPct === "number" ? `（概率 ${w.tomorrowRainProbPct}%）` : ""}`);
      }
      if (tempDrop >= 6) {
        reasons.push(`最高温比今天降 ${Math.round(tempDrop)}°C（约 ${w.tomorrowLowC ?? "--"}°/${w.tomorrowHighC}°C）`);
      }
      cards.push({
        id: `weather:${day}:tomorrow_shift`,
        domain: "weatherCare",
        delivery: "nudge",
        priority: 86,
        badge: tempDrop >= 6 ? "明日骤降温" : "明早带伞",
        title: `明早出门提前备好：${reasons.join("，")}`,
        detail: tomorrowRainy && tempDrop >= 6
          ? "睡前把雨伞和厚外套放在顺手的位置，明早出门不手忙脚乱"
          : tomorrowRainy
            ? "明早记得带伞，路上多留一点通勤余量"
            : "明天明显转凉，注意加一件保暖外套防着凉",
      });
    } else if (todayRainy && hour >= 7 && hour <= 11) {
      cards.push({
        id: `weather:${day}:today_rain`,
        domain: "weatherCare",
        delivery: "nudge",
        priority: 84,
        badge: "今日降水",
        title: `今天有${w.label}（${w.tempC}°C），出门别忘带伞`,
        detail: typeof w.lowC === "number" && typeof w.highC === "number"
          ? `今日气温 ${w.lowC}°/${w.highC}°C，建议随身带伞并注意防滑`
          : "出门顺手带上雨伞，少淋点雨",
      });
    }
  }

  const hazardAwayDevices = signals.activeHomeDevices.filter((d) => !isAwaySafetyExemptDevice(d));
  if (prefs.domains.homeSafety && signals.homeState === "away" && signals.awayMinutes >= 5 && hazardAwayDevices.length > 0) {
    const first = hazardAwayDevices[0];
    const names = hazardAwayDevices.slice(0, 3).map((d) => d.alias).join("、");
    cards.push({
      id: `home:${day}:away_on:${first.deviceKey}`,
      domain: "homeSafety",
      delivery: "nudge",
      priority: 94,
      badge: "离家巡检",
      title: `已离家约 ${signals.awayMinutes} 分钟，${names} 还开着`,
      detail: "为防误判我没有私自断电；确认不需要的话可以一键远程关闭",
      action: { kind: "smarthome_off", label: `关闭 ${first.alias}`, targetId: first.deviceKey },
    });
  }

  if (prefs.domains.errandBundle && !signals.privacyOn) {
    const restocks = signals.recurring.filter((r) => r.status === "active" && r.kind === "restock");
    const hasErrands = signals.readyParcelsCount > 0 || (signals.homeState === "away" && restocks.length > 0);
    if (hasErrands && (signals.readyParcelsCount > 0 && restocks.length > 0 || signals.homeState === "away")) {
      const bits: string[] = [];
      if (signals.readyParcelsCount > 0) {
        const preview = signals.readyParcelsPreview.slice(0, 2).join("、");
        bits.push(`待取快递 ${signals.readyParcelsCount} 件${preview ? `（${preview}）` : ""}`);
      }
      if (restocks.length > 0) {
        bits.push(`顺手补货：${restocks.slice(0, 2).map((r) => r.title.replace(/^补货：/, "")).join("、")}`);
      }
      cards.push({
        id: `errand:${day}:${signals.readyParcelsCount}:${restocks.length}`,
        domain: "errandBundle",
        delivery: signals.homeState === "away" ? "nudge" : "card",
        priority: signals.homeState === "away" ? 88 : 66,
        badge: "顺路合单",
        title: signals.homeState === "away" ? "在外顺路可以一块办完的小事" : "今天出门可顺路合单",
        detail: bits.join(" · "),
        action: signals.readyParcelsCount > 0 ? { kind: "open_parcels", label: "看取件码" } : undefined,
      });
    }
  }

  if (prefs.domains.bodyRhythm && !signals.privacyOn) {
    if (signals.hrAbovePersonalHigh && signals.wristTempElevated && !signals.sleeping) {
      cards.push({
        id: `body:${day}:vital_care`,
        domain: "bodyRhythm",
        delivery: "nudge",
        priority: 90,
        badge: "体征关心",
        title: "手表心率高于你的日常上沿且腕温偏高",
        detail: "今天是不是有点累或着凉了？记得多喝温水，不急的待办可以先往后挪",
      });
    } else if (
      !signals.sleeping
      && hour >= 22
      && ((typeof signals.lastSleepMin === "number" && signals.lastSleepMin > 0 && signals.lastSleepMin < 390)
        || signals.stressLevel === "high"
        || signals.stressLevel === "elevated")
    ) {
      const sleepTxt = typeof signals.lastSleepMin === "number" && signals.lastSleepMin > 0
        ? `昨晚只睡了约 ${(signals.lastSleepMin / 60).toFixed(1)} 小时`
        : "今晚手表监测压力偏高";
      cards.push({
        id: `body:${day}:wind_down`,
        domain: "bodyRhythm",
        delivery: "nudge",
        priority: 76,
        badge: "温和降噪",
        title: `${sleepTxt}，差不多可以收尾放松了`,
        detail: "要不要把灯光调暖调暗一点、早点休息补补精力？",
      });
    }

    const lowPhone = typeof signals.phoneBatteryPct === "number" && signals.phoneBatteryPct > 0 && signals.phoneBatteryPct <= 22;
    const lowWatch = typeof signals.watchBatteryPct === "number" && signals.watchBatteryPct > 0 && signals.watchBatteryPct <= 20;
    if ((lowPhone || lowWatch) && !signals.chargingAtDesk && !signals.sleeping) {
      const who = lowPhone && lowWatch
        ? `手机(${signals.phoneBatteryPct}%)和手表(${signals.watchBatteryPct}%)`
        : lowPhone
          ? `手机(${signals.phoneBatteryPct}%)`
          : `手表(${signals.watchBatteryPct}%)`;
      cards.push({
        id: `body:${day}:low_battery`,
        domain: "bodyRhythm",
        delivery: "card",
        priority: 72,
        badge: "续航提醒",
        title: `${who}电量偏低，出门或睡前记得补电`,
        detail: "检测到当前未在桌面充电站充电，顺手插上避免出门掉电",
      });
    }
  }

  if (prefs.domains.socialCare && !signals.privacyOn && signals.socialMilestones.length > 0) {
    const top = signals.socialMilestones[0];
    cards.push({
      id: `social:${day}:${top.id}`,
      domain: "socialCare",
      delivery: top.daysUntil <= 1 ? "nudge" : "card",
      priority: top.daysUntil === 0 ? 85 : 68,
      badge: top.label,
      title: top.detail,
      detail: top.daysUntil === 0 ? "今天记得发句问候或送出准备好的心意" : "提前提一句，方便你从容选礼物或安排联系",
    });
  }

  if (prefs.domains.lifeWishlist && !signals.privacyOn) {
    const urgentCare = signals.recurring
      .filter((r) => r.status === "active" && typeof r.dueAtMs === "number" && r.dueAtMs > signals.now && r.dueAtMs - signals.now <= 48 * 3_600_000)
      .sort((a, b) => (a.dueAtMs ?? 0) - (b.dueAtMs ?? 0))[0];
    if (urgentCare && urgentCare.dueAtMs) {
      const hoursLeft = Math.max(1, Math.round((urgentCare.dueAtMs - signals.now) / 3_600_000));
      cards.push({
        id: `recurring:${urgentCare.id}`,
        domain: "lifeWishlist",
        delivery: "nudge",
        priority: 87,
        badge: urgentCare.kind === "return_window" ? "退货倒计时" : "续费提醒",
        title: `${urgentCare.title}（还剩约 ${hoursLeft} 小时）`,
        detail: urgentCare.kind === "return_window"
          ? "临近 7 天无理由截止窗，别错过免费退换"
          : "临近自动续费/缴费节点，提前确认是否保留",
        action: { kind: "complete_recurring", label: "标为已办", targetId: urgentCare.id },
      });
    }

    const isMealHour = (hour >= 11 && hour <= 13) || (hour >= 17 && hour <= 19);
    const intent = isMealHour ? "meal" : signals.justFinishedIntenseFocus ? "unwind" : "weekend";
    const picks = recommendWishlistItems(signals.wishes, {
      weatherCode: signals.weather?.code ?? null,
      tempC: signals.weather?.tempC ?? null,
      intent,
      limit: 3,
    });
    if (picks.length > 0) {
      cards.push({
        id: `wishlist:${day}:${intent}`,
        domain: "lifeWishlist",
        delivery: "card",
        priority: isMealHour ? 64 : 52,
        badge: isMealHour ? "饭点吃什么" : intent === "unwind" ? "忙完放松一下" : "生活愿望单",
        title: isMealHour
          ? `不用纠结，你攒的清单里这几个挺合适：${picks.map((p) => p.title).join(" / ")}`
          : `抽空可以犒劳自己：${picks.map((p) => p.title).join(" / ")}`,
        detail: signals.weather
          ? `已结合当前天气（${signals.weather.label} ${signals.weather.tempC}°C）优先筛出最顺口的选项`
          : "来自你平时记下的生活愿望单，点一下即可划掉",
        action: { kind: "complete_wish", label: `选「${picks[0].title.slice(0, 8)}」`, targetId: picks[0].id },
      });
    }
  }

  if (prefs.domains.scheduleConflicts && !signals.privacyOn && signals.scheduleBlocks?.length) {
    const conflicts = detectScheduleConflicts(signals.scheduleBlocks, signals.now, tz);
    if (conflicts.length > 0) {
      const top = conflicts[0];
      cards.push({
        id: `${top.id}:${day}`,
        domain: "scheduleConflicts",
        delivery: top.startsInHours <= 18 ? "nudge" : "card",
        priority: top.kind === "overlap" ? 92 : 83,
        badge: top.kind === "overlap" ? "日程撞车" : "赶场预警",
        title: top.title,
        detail: top.detail,
      });
    }
  }

  if (prefs.domains.tripPrep && !signals.privacyOn && signals.tripHints?.length) {
    const top = signals.tripHints[0];
    cards.push({
      id: `${top.id}:${day}`,
      domain: "tripPrep",
      delivery: top.urgent ? "nudge" : "card",
      priority: top.stage === "depart_now" ? 95 : top.urgent ? 88 : 74,
      badge: top.stage === "depart_now" ? "临行快检" : top.stage === "packing" ? "行前打包" : "放票筹备",
      title: top.title,
      detail: top.detail,
    });
  }

  if (prefs.domains.subscriptionGuard && !signals.privacyOn && signals.subscriptionAlerts?.length) {
    const top = signals.subscriptionAlerts[0];
    cards.push({
      id: `subguard:${top.id}`,
      domain: "subscriptionGuard",
      delivery: "nudge",
      priority: 89,
      badge: "防忘扣费",
      title: `检测到「${top.service}」临近自动续费/试用期结束`,
      detail: `${top.snippet}（来源：${top.source}），不需要的话记得提前关闭自动扣款`,
    });
  }

  if (prefs.domains.goalPlans && !signals.privacyOn && signals.goalPlanSteps?.length) {
    const top = signals.goalPlanSteps[0];
    cards.push({
      id: `goalplan:${top.planId}:${top.stepId}:${day}`,
      domain: "goalPlans",
      delivery: top.urgent ? "nudge" : "card",
      priority: top.urgent ? 82 : 63,
      badge: `目标 ${top.progressText}`,
      title: `「${top.planTitle.slice(0, 18)}」下一步：${top.stepTitle}`,
      detail: `${top.phaseLabel} · ${top.dueHint}（办完点一下即可自动推进到下一步）`,
      action: { kind: "complete_goal_step", label: "这步搞定了", targetId: `${top.planId}:${top.stepId}` },
    });
  }

  const visible = cards
    .filter((c) => !runtime.dismissedIds[c.id])
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 8);

  let eligibleNudge: LifeCareCard | null = null;
  const inQuiet = isInQuietHours(hour, prefs.quietStartHour, prefs.quietEndHour);
  if (!signals.busyOrQuiet && !signals.sleeping && runtime.nudgedToday < prefs.dailyNudgeCap) {
    for (const c of visible) {
      if (c.delivery !== "nudge") continue;
      if (runtime.nudgedCardIds[c.id]) continue;
      if (inQuiet && c.domain !== "bodyRhythm" && c.domain !== "homeSafety") continue;
      const streak = runtime.domainDismissStreak[c.domain] ?? 0;
      const cooldownMs = BASE_DOMAIN_COOLDOWN_MS * Math.pow(2, Math.min(3, streak));
      const lastDomainAt = runtime.domainLastNudgeAt[c.domain] ?? 0;
      if (lastDomainAt > 0 && signals.now - lastDomainAt < cooldownMs) continue;
      eligibleNudge = c;
      break;
    }
  }

  return { cards: visible, eligibleNudge, todayFestival, upcomingFestival };
}

function collectLiveSignals(now: number, busyOrQuiet: boolean): LifeAutonomySignals {
  const env = getEnvironmentState(now);
  const health = healthSummaryView(now);
  const priv = privacyOn();
  const continuity = (() => {
    try { return getSpatialContinuitySnapshot(now); } catch { return null; }
  })();
  const parcels = priv ? [] : (() => {
    try { return readyParcels(now); } catch { return []; }
  })();
  const facts = priv ? [] : (() => {
    try { return listFacts(); } catch { return []; }
  })();
  const exertingNow = health.activityState === "active" || health.motionHint === "running" || health.motionHint === "walking" || health.motionHint === "climbing";
  const hrAbovePersonalHigh = Boolean(
    health.baseline?.hrBaselineReady
    && typeof health.heartRateBpm === "number"
    && typeof health.baseline.typicalHighBpm === "number"
    && health.heartRateBpm >= health.baseline.typicalHighBpm + 8
    && !exertingNow,
  );
  const wristTempElevated = Boolean(
    typeof health.wristTempC === "number"
    && typeof health.baseline?.wristTempC === "number"
    && health.wristTempC >= health.baseline.wristTempC + 0.6,
  );
  const sleeping = env.activity === "sleep" || (health.ongoingSleepMin ?? 0) >= 10;
  const bt = phoneBluetoothView(now, priv);
  const drivingCar = bt.fresh && bt.carConnected;
  const envBusy = busyOrQuiet
    || drivingCar
    || env.activity === "meeting"
    || env.activity === "class"
    || env.activity === "game"
    || Boolean(envState.envFullscreen);

  const scheduleBlocks: ScheduleBlock[] = priv ? [] : (() => {
    const blocks: ScheduleBlock[] = [];
    const tz = getAppTimeZone();
    try {
      for (const c of calendarEntries(now)) {
        if (c.end > now && c.start <= now + 36 * 3_600_000) {
          blocks.push({ id: `cal:${c.id}`, title: c.title, startMs: c.start, endMs: c.end, source: "calendar" });
        }
      }
    } catch {  }
    try {
      const tt = timetable();
      const termStart = currentTermStart();
      for (const offset of [0, 1]) {
        const dMs = now + offset * 86_400_000;
        if (holidayOf(appDayKey(dMs, tz))?.kind === "休") continue;
        const dp = appParts(dMs, tz);
        const dow = new Date(Date.UTC(dp.year, dp.month - 1, dp.day)).getUTCDay();
        const weekday = dow === 0 ? 7 : dow;
        for (const e of tt) {
          if (e.weekday !== weekday || !e.start || !e.end) continue;
          if (!isEntryActiveOn(e, dMs, termStart)) continue;
          const [sh, sm] = e.start.split(":").map(Number);
          const [eh, em] = e.end.split(":").map(Number);
          if (!Number.isFinite(sh) || !Number.isFinite(eh)) continue;
          const sMs = appTimeAt(dMs, sh, sm || 0, tz);
          const eMs = appTimeAt(dMs, eh, em || 0, tz);
          if (eMs > sMs) blocks.push({ id: `tt:${e.id}:${offset}`, title: e.course, startMs: sMs, endMs: eMs, location: e.place, source: "timetable" });
        }
      }
    } catch {  }
    try {
      for (const t of openTodos(60)) {
        if (!t.dueAt || !/T\d{2}:\d{2}/.test(t.dueAt)) continue;
        if (!isCompetingScheduleTodo(t.what)) continue;
        const sMs = Date.parse(t.dueAt);
        if (Number.isFinite(sMs) && sMs > now && sMs <= now + 36 * 3_600_000) {
          const venue = extractVenueHint(t.what, t.originNote || "");
          blocks.push({
            id: `todo:${t.id}`,
            title: t.what,
            startMs: sMs,
            endMs: sMs + 45 * 60_000,
            ...(venue ? { location: venue } : {}),
            ...(t.originNote ? { originNote: t.originNote } : {}),
            source: "todo",
          });
        }
      }
    } catch {  }
    return blocks;
  })();

  const tripHints: TripPrepHint[] = priv ? [] : (() => {
    try { return extractTripPrepHints(listSmartWatchers(), now); } catch { return []; }
  })();

  const subscriptionAlerts: SubscriptionAlertHint[] = priv ? [] : (() => {
    try {
      const db = observedDb();
      if (!db) return [];
      const since = now - 10 * 86_400_000;
      const rows = db.prepare(`select content, captured_at, context_json from evidence where captured_at > ?
        and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.localOnly'), 0) else 0 end) = 0
        and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.channel'), '') else '' end) in ('notify', 'mail', 'sms', 'email')
        and (content like '%续费%' or content like '%扣费%' or content like '%扣款%' or content like '%试用%' or content like '%会员%')
        order by captured_at desc limit 30`).all(since) as { content: string; captured_at: number; context_json: string | null }[];
      return extractSubscriptionAlerts(
        rows.map((r) => {
          let source = "通知";
          try { source = (JSON.parse(r.context_json ?? "{}") as { sourceLabel?: string }).sourceLabel || source; } catch {  }
          return { at: r.captured_at, text: r.content, source };
        }),
        now,
      );
    } catch { return []; }
  })();

  const goalPlanSteps: GoalPlanNextStepHint[] = priv ? [] : (() => {
    try { return extractGoalPlanNextStepHints(activeLifeGoalPlans(), now); } catch { return []; }
  })();

  return {
    now,
    tz: getAppTimeZone(),
    privacyOn: priv,
    busyOrQuiet: envBusy,
    sleeping,
    homeState: env.home.state,
    awayMinutes: continuity?.awayMinutes ?? 0,
    weather: getCachedWeather(now),
    readyParcelsCount: parcels.length,
    readyParcelsPreview: parcels.slice(0, 2).map((p) => p.station || p.itemSummary || p.carrier || "快递"),
    activeHomeDevices: cachedHomeOnDevices,
    lastSleepMin: health.lastSleepMin > 0 ? health.lastSleepMin : null,
    stressLevel: health.stressLevel === "偏高" ? "high" : health.stressLevel === "偏紧" ? "elevated" : health.stressLevel === "平稳" ? "normal" : health.stressLevel === "放松" ? "low" : null,
    hrAbovePersonalHigh,
    wristTempElevated,
    phoneBatteryPct: env.phoneBatteryPct,
    watchBatteryPct: health.watchBatteryPct ?? null,
    chargingAtDesk: cachedChargingAtDesk,
    wishes: priv ? [] : listLifeWishes(),
    recurring: priv ? [] : listLifeRecurring(),
    socialMilestones: priv ? [] : extractUpcomingSocialMilestones(facts, now),
    scheduleBlocks,
    tripHints,
    subscriptionAlerts,
    goalPlanSteps,
  };
}

export function getCachedActiveHomeDevices(): ActiveHomeDeviceBrief[] {
  return cachedHomeOnDevices.map((d) => ({ ...d }));
}

export async function refreshLifeSmartHomeCache(): Promise<void> {
  try {
    const devs = await listAdoptedSmartDeviceSummaries();
    const onList: ActiveHomeDeviceBrief[] = [];
    let deskCharging = false;
    for (const d of devs) {
      if ((d.totalPowerW ?? 0) >= 3 || d.ports?.some((p) => p.active && (p.powerW ?? 0) >= 3)) {
        deskCharging = true;
      }
      const isControlDomain = d.domains.some((dom) => dom === "light" || dom === "climate" || dom === "fan" || dom === "switch");
      if (isControlDomain && d.online && d.powerState === "on" && !isAwaySafetyExemptDevice(d)) {
        onList.push({ deviceKey: d.deviceKey, alias: d.alias, domain: d.domains[0] || "switch" });
      }
    }
    cachedHomeOnDevices = onList;
    cachedChargingAtDesk = deskCharging;
  } catch {  }
}

export interface LifeAutonomySnapshotView {
  ok: true;
  now: number;
  prefs: LifeAutonomyPrefs;
  nudgedToday: number;
  todayFestival: CulturalFestivalTip | null;
  upcomingFestival: CulturalFestivalTip | null;
  cards: LifeCareCard[];
  wishes: LifeWishItem[];
  recurring: LifeRecurringItem[];
  domainMeta: typeof LIFE_DOMAIN_META;
}

export function getLifeAutonomySnapshotSync(now = Date.now(), busyOrQuiet = false): LifeAutonomySnapshotView {
  const st = loadStore(now);
  const signals = collectLiveSignals(now, busyOrQuiet);
  const evaluated = evaluateLifeAutonomy(signals, st.prefs, st.runtime);
  return {
    ok: true,
    now,
    prefs: getLifeAutonomyPrefs(),
    nudgedToday: st.runtime.nudgedToday,
    todayFestival: evaluated.todayFestival,
    upcomingFestival: evaluated.upcomingFestival,
    cards: evaluated.cards,
    wishes: signals.privacyOn ? [] : listLifeWishes(),
    recurring: signals.privacyOn ? [] : listLifeRecurring(),
    domainMeta: LIFE_DOMAIN_META,
  };
}

export async function getLifeAutonomySnapshot(now = Date.now()): Promise<LifeAutonomySnapshotView> {
  await refreshLifeSmartHomeCache();
  return getLifeAutonomySnapshotSync(now, false);
}

export function peekLifeAutonomyNudge(now = Date.now(), busyOrQuiet = false): { key: string; text: string; card: LifeCareCard } | null {
  const st = loadStore(now);
  const signals = collectLiveSignals(now, busyOrQuiet);
  const evaluated = evaluateLifeAutonomy(signals, st.prefs, st.runtime);
  if (!evaluated.eligibleNudge) return null;
  return {
    key: `life:${evaluated.eligibleNudge.id}`,
    text: `🌿 ${evaluated.eligibleNudge.title}`,
    card: evaluated.eligibleNudge,
  };
}

export function pickLifeAutonomyNudge(now = Date.now(), busyOrQuiet = false): { key: string; text: string; card: LifeCareCard } | null {
  const hit = peekLifeAutonomyNudge(now, busyOrQuiet);
  if (!hit) return null;
  noteLifeCareNudgeSent(hit.card, now);
  return hit;
}
