import type { SceneState } from "../attention/scene";
import { noPhysicalEvidence } from "./taskConditions";
import { CONFERENCE_WORDS } from "../attention/scheduleWindow";
import { type FloorGuess, floorOfPlace } from "../devices/floorTrack";
import { appAtDayKey, appDayKey } from "../timezone";
import type { PlaceCategory, SemanticPlace } from "../whereSemantic";
import { metersBetween, type Stay } from "../whereTrail";

const MEETING = CONFERENCE_WORDS;
const CLASS = /上课|听课|课程|讲座|听报告|实验课|选修课|必修课|专业课|公开课|早八|第[一二三四五六七八九十\d]+节|去上(?!海|饶|班|早班|中班|晚班|夜班|全班|半班|自习|厕所|洗手间|卫生间|楼|车|网|门|交|传|报|台|场|街|山|药|牌|户口|坟|香|菜|货|机|号|分)[\u4e00-\u9fffA-Za-z0-9·]{1,22}(?:课|班|学|论|导论|概论|分析|原理|设计|实务|实验|数学|英语|物理|化学|体育|政治|历史|管理|经济|工程|系统|算法|编程|结构|医学|药学|临床|解剖|教学楼|教室|教\d|[A-Za-z]\d{2,4})|(?:去上|听课|讲课|第[一二三四五六七八九十\d]+节).{0,22}(?:教学楼|教室)/;
const EXAM = /考试|测验|期中|期末|答辩/;
const HARD_EXAM = /考试|测验|答辩|笔试|机试|监考|期末考|期中考/;
const GATHER = /集合|报到|签到|面试|到场|参加/;
const MEETUP_VERB_RE = /见面|碰头|碰面|约见|见一面|开会|讨论|商量|脑暴|聊一聊|聊一下|面聊|面谈/;
const STRIP_PAREN_NOTE_RE = /[（(][^）)]{0,40}[）)]/g;

function stripParenNotes(what: string): string {
  return what.replace(STRIP_PAREN_NOTE_RE, "").trim() || what;
}

export const ATTEND_BEFORE_MS = 10 * 60_000;
export const ATTEND_AFTER_MS = 90 * 60_000;

const PLAN_ONLY = /日程|课表|待办|日历/;

export interface AttendTodo { id: number; what: string; dueAt: string; createdAt?: string; originNote?: string }
export interface AttendVerdict { why: string; floorNote: string }

export function originNoteTimestampMs(originNote?: string): number | null {
  const first = String(originNote ?? "").split(/\r?\n/)[0] ?? "";
  const m = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(first);
  if (!m) return null;
  const ymd = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const hm = `${m[4].padStart(2, "0")}:${m[5]}`;
  const ms = appAtDayKey(ymd, hm);
  return Number.isFinite(ms) ? ms : null;
}

export function effectiveOriginMs(t: { createdAt?: string; originNote?: string }): number | null {
  const created = t.createdAt ? Date.parse(t.createdAt) : Number.NaN;
  const noteMs = originNoteTimestampMs(t.originNote);
  if (Number.isFinite(created) && noteMs !== null && noteMs <= created && created - noteMs <= 24 * 3600_000) {
    return noteMs;
  }
  if (Number.isFinite(created)) return created;
  return noteMs;
}

const OTHER_DAY_HINT_RE = /明天|明早|明晚|后天|大后天|下周|下星期|下礼拜|下个?月|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{1,2}\.\d{1,2}/;
const EXPLICIT_HM_RE = /(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/;

export function effectiveEventAnchorMs(t: { what: string; dueAt?: string; createdAt?: string; originNote?: string }): number | null {
  if (t.dueAt) {
    const due = Date.parse(t.dueAt);
    if (Number.isFinite(due)) return due;
  }
  if (!t.what || OTHER_DAY_HINT_RE.test(t.what)) return null;
  const m = EXPLICIT_HM_RE.exec(t.what);
  if (!m) return null;
  const originMs = effectiveOriginMs(t);
  if (originMs === null) return null;
  const hm = `${m[1].padStart(2, "0")}:${m[2]}`;
  const anchored = appAtDayKey(appDayKey(originMs), hm);
  if (!Number.isFinite(anchored)) return null;
  if (anchored < originMs - 3 * 3600_000 || anchored > originMs + 18 * 3600_000) return null;
  return anchored;
}

export function attendScene(what: string, originNote?: string): "开会" | "上课" | "考试" | "任意" | null {
  if (noPhysicalEvidence({ what, originNote })) return null;
  const core = stripParenNotes(what);
  if (EXAM.test(core) && !(MEETUP_VERB_RE.test(core) && !HARD_EXAM.test(core))) return "考试";
  if (MEETING.test(core)) return "开会";
  if (CLASS.test(core)) return "上课";
  if (GATHER.test(core)) return "任意";
  return null;
}

export function attendedVerdict(t: AttendTodo, now: number, scene: SceneState | null, floor: FloorGuess | null): AttendVerdict | null {
  const want = attendScene(t.what, t.originNote);
  const due = Date.parse(t.dueAt);
  if (!want || !Number.isFinite(due) || now < due - ATTEND_BEFORE_MS || now > due + ATTEND_AFTER_MS) return null;
  if (!scene?.scene || want === "任意" || scene.scene !== want || hasFurtherWork(t.what)) return null;
  const heard = scene.basis.filter((b) => !PLAN_ONLY.test(b));
  if (!heard.length) return null;
  if (scene.since < due - 60 * 60_000) return null;
  const roomFloor = floorOfPlace(t.what);
  let floorNote = "";
  if (roomFloor !== null && floor) {
    if (Math.abs(floor.floor - roomFloor) >= 2 && floor.heightM >= 5) return null;
    if (Math.abs(floor.floor - roomFloor) <= 1) floorNote = `，手表气压看你在 ${floor.floor} 楼左右（比地面高 ${Math.round(floor.heightM)} 米）`;
  }
  return { why: `到点时听着你在${scene.scene}（凭${heard.join("、")}）${floorNote}`, floorNote };
}

export function attendedBubble(what: string): string {
  return `「${what.slice(0, 20)}」看你已经在那儿了，我先划掉了；不对的话控制台待办页一天内能恢复`;
}

export function recordedClassVerdict(
  t: AttendTodo,
  now: number,
  segments: readonly CoPresenceSegment[],
): AttendVerdict | null {
  const want = attendScene(t.what, t.originNote);
  if (want !== "上课" || hasFurtherWork(t.what)) return null;
  const due = Date.parse(t.dueAt);
  if (!Number.isFinite(due)) return null;
  if (now < due + 20 * 60_000 || now > due + 12 * 3600_000) return null;
  const winStart = due - 5 * 60_000;
  const winEnd = due + 110 * 60_000;
  const hits = segments
    .filter(
      (s) =>
        s.channel === "recording" &&
        s.at >= winStart &&
        s.at <= winEnd &&
        /(?:^|\s*\/\s*)课上[：:]/.test(s.gist || ""),
    )
    .sort((a, b) => a.at - b.at);
  if (hits.length < 2) return null;
  const firstAt = Math.max(hits[0].at, due);
  const lastEnd = hits[hits.length - 1].endAt;
  if (lastEnd < due + 15 * 60_000) return null;
  const spanMs = Math.max(0, lastEnd - firstAt);
  if (spanMs < 15 * 60_000) return null;
  const spanMin = Math.round(Math.max(0, lastEnd - hits[0].at) / 60_000);
  return {
    why: `随身听课堂记录确认已上课约 ${spanMin} 分钟（命中 ${hits.length} 段课堂内容）`,
    floorNote: "",
  };
}

export const PLACE_ARRIVED_MIN_PAST_MS = 30 * 60_000;
export const PLACE_ARRIVED_MAX_PAST_MS = 12 * 3600_000;
export const PLACE_ARRIVED_LEAD_MS = 60 * 60_000;
export const PLACE_ARRIVED_MIN_DWELL_MS = 15 * 60_000;

const NON_ARRIVAL_DELIVERABLE_RE = /交(?:给|上|稿|表|材料|作业|报告|作品|一下)|提交|发给|发送|发过去|回复|回消息|汇报|演讲|答辩|转文字|报销|签字|手签|盖章|买|取快递|拿快递|寄快递|付钱|转账|结账|演示|剪辑|报价|改稿|(?:记得|别忘|顺便|顺手)带|带(?:上|去|回|过去|过来|着|好|一下|个)|忘带|还给|借给|借书|还书/;

export function hasFurtherWork(what: string): boolean {
  return NON_ARRIVAL_DELIVERABLE_RE.test(what) || /交付|上传|发出|撰写|拍摄|制作|提交|写完|领取|借还|收集|录制|整理|下载|打印|填表|登记|材料|文档|文件|讲稿|PPT|报告书/i.test(what);
}

const WORK_TIME_MODIFIER_RE = /(?:上|下|值)班(?:前|后|时|期间|路上|顺路|表|名单|安排|群|记录)/;

const PLACE_CATEGORY_CUE: ReadonlyArray<{ category: PlaceCategory; re: RegExp }> = [
  { category: "work", re: /(?:去|到|回|在)(?:工位|公司|办公室|办公点|实验室|工作室|单位|课题组|实习|兼职)|(?:去|到|回|来|下午|上午|今天|明天|今晚|明早)?(?:上(?:早|中|晚|夜|全|半)?班|值(?:早|晚|夜)?班|坐班)(?!前|后|时|期间|路上|顺路|表|名单|安排|群|记录)/ },
  { category: "home", re: /(?:回|去|到)(?:家|家里|宿舍|寝室|住处|公寓|租房)/ },
  { category: "study", re: /(?:去|到|回)(?:图书馆|自习室|教室|教学楼)|去上自习/ },
  { category: "fitness", re: /(?:去|到)(?:健身房|球馆|游泳馆|泳池|运动场|瑜伽馆)/ },
  { category: "medical", re: /(?:去|到)(?:医院|诊所|门诊|卫生院)/ },
  { category: "shopping", re: /(?:去|到)(?:商场|超市|购物中心)/ },
];

function confirmedHomePlaces(places: readonly SemanticPlace[]): SemanticPlace[] {
  const strong = places.filter(
    (p) => p.category === "home" && (p.source === "user" || (p.source === "auto_night" && p.confidence >= 0.6)),
  );
  const poiHomes = places.filter(
    (p) =>
      p.category === "home"
      && p.source === "auto_poi"
      && p.confidence >= 0.6
      && (strong.length === 0 || strong.some((h) => metersBetween(h, p) <= 350)),
  );
  return [...strong, ...poiHomes];
}

function isStayAtHome(stay: Pick<Stay, "lat" | "lon" | "poi">, places: readonly SemanticPlace[]): boolean {
  const homePlaces = confirmedHomePlaces(places);
  if (!homePlaces.length) return false;
  const homePois = new Set(
    homePlaces
      .map((p) => p.label.replace(/（[^）]*）/g, "").trim())
      .filter((s) => s.length >= 3 && s !== "家 / 住处" && s !== "寝室 / 住处"),
  );
  const poi = (stay.poi || "").trim();
  if (poi && homePois.has(poi)) return true;
  return homePlaces.some((hp) => metersBetween(stay, hp) <= Math.max(hp.radiusM || 150, 220));
}

export function todoTargetPlaceCategory(what: string): PlaceCategory | null {
  if (!what || noPhysicalEvidence({ what }) || NON_ARRIVAL_DELIVERABLE_RE.test(what)) return null;
  for (const row of PLACE_CATEGORY_CUE) {
    if (row.category === "work" && WORK_TIME_MODIFIER_RE.test(what) && !/(?:去|到|回)(?:工位|公司|办公室|办公点|实验室|工作室|单位|课题组)/.test(what)) {
      continue;
    }
    if (row.re.test(what)) return row.category;
  }
  return null;
}

const TEMP_VENUE_RE = /([\u4e00-\u9fffA-Za-z0-9·]{2,14}?(?:会议中心|会展中心|体育中心|文化中心|活动中心|服务中心|心理健康中心|心理中心|卫生中心|科技园|产业园|练歌房|排练厅|排练室|桌游馆|棋牌室|电影院|咖啡馆|咖啡店|台球厅|健身房|游泳馆|羽毛球馆|篮球馆|教学楼|实验楼|办公楼|综合楼|行政楼|科研楼|经管楼|信息楼|艺术楼|研发楼|科技楼|创新楼|门诊楼|住院部|报告厅|酒店|宾馆|饭店|餐厅|大厦|中心|会展|广场|大楼|医院|诊所|车站|机场|学院|大学|校区|剧院|礼堂|会堂|园区|体育馆|博物馆|图书馆|美术馆|展览馆|俱乐部|影城|琴房|录音棚|密室|清吧|酒吧|茶馆|网吧|球馆|KTV|ktv))/g;
const TEMP_VENUE_SUFFIX_RE = /(?:会议中心|会展中心|体育中心|文化中心|活动中心|服务中心|心理健康中心|心理中心|卫生中心|科技园|产业园|练歌房|排练厅|排练室|桌游馆|棋牌室|电影院|咖啡馆|咖啡店|台球厅|健身房|游泳馆|羽毛球馆|篮球馆|教学楼|实验楼|办公楼|综合楼|行政楼|科研楼|经管楼|信息楼|艺术楼|研发楼|科技楼|创新楼|门诊楼|住院部|报告厅|酒店|宾馆|饭店|餐厅|大厦|中心|会展|广场|大楼|医院|诊所|车站|机场|学院|大学|校区|剧院|礼堂|会堂|园区|体育馆|博物馆|图书馆|美术馆|展览馆|俱乐部|影城|琴房|录音棚|密室|清吧|酒吧|茶馆|网吧|球馆|KTV|ktv)$/;
const NAMED_BUILDING_RE = /(?:^|[\s（(【「，,、]|前往|到达|来到|回到|[去到在回])([\u4e00-\u9fffA-Za-z0-9]{1,5}(?:号楼|楼|馆|座|栋))(?=[\s\dA-Za-z\-—）)】」，,。、去到在参值开上做拿送找等]|$)/g;
const GENERIC_BUILDING_RE = /^(?:(?:[一二三四五六七八九十百两\d]+|负[一二三四五六七八九十\d]+|[BbFf]\d+|第[一二三四五六七八九十\d]+)[楼层]|(?:上|下|顶|底|高|低|大|小|某|该|这|那|本|同|各|每|全|整|半|几|多|隔|对|楼|门|室|厅|房|家|住|红|白|青|旧|酒|茶)楼|(?:宿舍|寝室|公寓|住宅|居民|教学|办公|写字|商业)楼|(?:本|该|这|那|大|小|一|二|三|四|五|几|某|\d+)[馆座栋])$/;
const GENERIC_VENUE_PREFIX = /^(?:国际|环球|世纪|时代|现代|人民|中心|第一|第二|第三|第四|第五|新|大|老|南|北|东|西|中|市|区|省|国家|城市|科技|创新|软件|金融|商务|商业|经济|北京|上海|广州|深圳|南京|杭州|成都|武汉|西安|重庆|苏州|天津|江宁|朝阳|海淀|浦东|南山)$/;
const NORM_PLACE_RE = /[\s·・\-—_()（）【】\[\]「」"'，,。、/]/g;

export function extractTodoVenues(what: string): string[] {
  const out: string[] = [];
  const normalized = what.replace(/\d{1,2}[:：]\d{2}/g, " ").replace(/(\d)\s+(?=广场|大厦|园区|中心|大楼)/g, "$1");
  for (const m of normalized.matchAll(TEMP_VENUE_RE)) {
    const cleaned = m[1]
      .replace(/^(?:今天|明天|后天|上午|下午|晚上|早[上晨]?|\d{1,2}[:：]\d{2}|\d{1,2}点半?|\d+月\d+[日号])+/, "")
      .replace(/^(?:前往|到达|来到|回到|到|去|在|回)+/, "")
      .trim();
    if (cleaned.length >= 3 && !GENERIC_BUILDING_RE.test(cleaned) && !out.includes(cleaned)) out.push(cleaned);
  }
  for (const m of normalized.matchAll(NAMED_BUILDING_RE)) {
    const cleaned = m[1]
      .replace(/^(?:今天|明天|后天|上午|下午|晚上|早[上晨]?|\d{1,2}点半?|\d+月\d+[日号])+/, "")
      .replace(/^(?:前往|到达|来到|回到|到|去|在|回)+/, "")
      .trim();
    if (cleaned.length < 2 || GENERIC_BUILDING_RE.test(cleaned)) continue;
    if (out.some((existing) => existing === cleaned || existing.includes(cleaned))) continue;
    out.push(cleaned);
  }
  return out;
}

export function matchTempVenueStay(venues: readonly string[], stay: Pick<Stay, "poi" | "place">): string | null {
  if (!venues.length) return null;
  const poiNorm = (stay.poi ?? "").replace(NORM_PLACE_RE, "");
  const fullNorm = `${stay.poi ?? ""}${stay.place ?? ""}`.replace(NORM_PLACE_RE, "");
  if (!fullNorm) return null;
  for (const v of venues) {
    const vNorm = v.replace(NORM_PLACE_RE, "");
    if (vNorm.length < 2) continue;
    if (vNorm.length === 2) {
      if (poiNorm && poiNorm.includes(vNorm)) return v;
      continue;
    }
    if (fullNorm.includes(vNorm)) return v;
    const core = vNorm.replace(TEMP_VENUE_SUFFIX_RE, "");
    if (core.length >= 2 && !GENERIC_VENUE_PREFIX.test(core) && fullNorm.includes(core)) return v;
    if (poiNorm && core.length >= 4) {
      for (const len of [3, 2]) {
        const prefix = core.slice(0, len);
        if (!GENERIC_VENUE_PREFIX.test(prefix) && poiNorm.includes(prefix)) return v;
      }
    }
  }
  return null;
}

export interface PlaceArrivedVerdict {
  why: string;
  placeLabel: string;
  dwellMin: number;
}

export function placeArrivedVerdict(
  t: AttendTodo,
  now: number,
  places: readonly SemanticPlace[],
  stays: readonly Stay[],
  currentFix: { lat?: number; lon?: number; atMs?: number } | null = null,
): PlaceArrivedVerdict | null {
  const due = effectiveEventAnchorMs(t);
  if (due === null) return null;
  if (now < due + PLACE_ARRIVED_MIN_PAST_MS || now > due + PLACE_ARRIVED_MAX_PAST_MS) return null;
  if (noPhysicalEvidence(t) || hasFurtherWork(t.what) || /签到|打卡|报名|报到/.test(t.what)) return null;

  const wantCat = todoTargetPlaceCategory(t.what);
  const matchedPlaces = places.filter((p) => {
    if (p.source !== "user" && p.confidence < 0.7) return false;
    if (wantCat && p.category === wantCat) return true;
    const cleanLabel = p.label.replace(/（[^）]*）/g, "").trim();
    if (p.source === "user" && cleanLabel.length >= 2 && t.what.includes(cleanLabel)) return true;
    return false;
  });
  const tempVenues = extractTodoVenues(t.what);
  if (!matchedPlaces.length && !tempVenues.length) return null;

  const winStart = due - PLACE_ARRIVED_LEAD_MS;
  const winEnd = now;
  const hasFreshCurrentFix =
    !!currentFix &&
    Number.isFinite(currentFix.lat) &&
    Number.isFinite(currentFix.lon) &&
    Number.isFinite(currentFix.atMs) &&
    (currentFix.atMs as number) <= now && now - (currentFix.atMs as number) <= 15 * 60_000;

  let best: { label: string; dwellMs: number; viaTempPoi?: boolean } | null = null;
  for (const s of stays) {
    if ((s.acc ?? 0) > 120 || s.last > now) continue;
    const stayEnd = Math.max(s.last, hasFreshCurrentFix ? currentFix!.atMs! : s.last);
    if (stayEnd < winStart || s.from > winEnd) continue;
    if (wantCat !== "home" && isStayAtHome(s, places)) continue;
    let label = "";
    let viaTempPoi = false;
    if (tempVenues.length) {
      const venue = matchTempVenueStay(tempVenues, s);
      if (venue) {
        label = venue;
        viaTempPoi = true;
      }
    }
    if (!label && matchedPlaces.length) {
      const matched = matchedPlaces.find((p) => {
        const r = Math.max(p.radiusM || 150, 180);
        return metersBetween(s, p) <= r;
      });
      if (matched) {
        const clean = matched.label.replace(/（[^）]*）/g, "").trim() || matched.label;
        const contradictsExplicitVenue =
          tempVenues.length > 0
          && !matchTempVenueStay(tempVenues, { poi: clean, place: matched.label })
          && Boolean((s.poi || "").trim());
        if (!contradictsExplicitVenue) label = clean;
      }
    }
    if (!label) continue;
    const stationaryStillHere =
      !s.left &&
      hasFreshCurrentFix &&
      metersBetween(s, { lat: currentFix!.lat as number, lon: currentFix!.lon as number }) <= 220;
    const effEnd = stationaryStillHere ? Math.max(s.last, currentFix!.atMs!) : s.last;
    if (effEnd < due || s.from > due + 90 * 60_000 && attendScene(t.what)) continue;
    const dwellMs = Math.max(0, Math.min(effEnd, winEnd) - Math.max(s.from, winStart));
    if (dwellMs >= PLACE_ARRIVED_MIN_DWELL_MS && (!best || dwellMs > best.dwellMs)) {
      best = { label, dwellMs, viaTempPoi };
    }
  }

  if (!best) return null;
  const dwellMin = Math.round(best.dwellMs / 60_000);
  return {
    placeLabel: best.label,
    dwellMin,
    why: best.viaTempPoi
      ? `定位 POI 显示已到「${best.label}」附近并停留约 ${dwellMin} 分钟（已过原定时间）`
      : `定位轨迹显示已到「${best.label}」并停留约 ${dwellMin} 分钟（已过原定时间）`,
  };
}

export function placeArrivedBubble(what: string, placeLabel: string): string {
  return `「${what.slice(0, 20)}」看你已经到「${placeLabel}」待过一阵了，我先划掉了；要是还没办完，控制台待办页一天内能恢复`;
}

export const CO_PRESENCE_MIN_HITS = 2;
export const CO_PRESENCE_MIN_SPAN_MS = 20 * 60_000;
export const CO_PRESENCE_QUIET_DEPART_MS = 30 * 60_000;
export const CO_PRESENCE_DEPART_METERS = 200;
export const CO_PRESENCE_LEAD_MS = 60 * 60_000;
export const CO_PRESENCE_MAX_PAST_MS = 14 * 3600_000;
export const MEETUP_ARRIVAL_MIN_PAST_MS = 10 * 60_000;
export const MEETUP_ARRIVAL_LEAD_MS = 15 * 60_000;
export const MEETUP_ARRIVAL_MIN_SPAN_MS = 3 * 60_000;

const OFFLINE_PERSON_ERRAND_RE = /去|到|来|过去|过来|找|碰头|见面|约|一起|帮忙|搭把手|搬|擦|打扫|收拾|整理|布置|修|装|陪|吃饭|聚餐|喝|逛|拿|还|送|接|看|取(?!快递)|参加|开会|讨论|聊/;
const CHORE_OR_ERRAND_RE = /帮忙|搭把手|搬|擦|打扫|收拾|整理|布置|修|装|买|拿|还|送|接|取|领|填|测|评|练|排练|看病|体检|理发|洗车|吃饭|聚餐|喝|逛/;

export interface CoPresenceTodo extends AttendTodo {
  createdAt?: string;
  originNote?: string;
}

export interface CoPresenceSegment {
  at: number;
  endAt: number;
  channel: string;
  doing?: string;
  gist: string;
  people?: ReadonlyArray<{ who: string; role?: string }>;
}

export interface PersonCoPresenceVerdict {
  person: string;
  spanMin: number;
  hitCount: number;
  meetupArrived?: boolean;
  why: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function offlineTodoPersonTargets(
  t: CoPresenceTodo,
  knownNames: readonly string[] = [],
): string[] {
  const out: string[] = [];
  const add = (raw: string) => {
    const clean = String(raw || "").trim().replace(/[\d.]+$/, "").trim();
    if (clean.length < 2 || clean.length > 14) return;
    if (/^(?:主人|自己|对方|大家|老师|同学|同事|朋友|老板|客户|群聊|微信|手机|随身听)$/.test(clean)) return;
    if (!out.includes(clean)) out.push(clean);
  };
  for (const name of knownNames) {
    const clean = String(name || "").trim();
    if (clean.length >= 2 && t.what.includes(clean)) add(clean);
  }
  const primaryNote = String(t.originNote || "").split(/\r?\n(?:又提到[：:]|\[事件综合更新)/)[0] ?? "";
  for (const m of primaryNote.matchAll(/(?:微信|飞书|钉钉|企微|企业微信)·([^，）)\r\n]{2,18})/g)) {
    const base = m[1].split(/[-—_（(\s]/)[0]?.replace(/[\d.]+$/, "") ?? "";
    add(base);
    const zh = base.match(/[\u4e00-\u9fff]{2,6}/g) ?? [];
    for (const part of zh) add(part);
  }
  return out;
}

function segmentHasPersonVoice(seg: CoPresenceSegment, person: string): boolean {
  if (seg.channel !== "recording") return false;
  if (seg.people?.some((p) => p.who === person && p.role !== "被提到")) return true;
  const re = new RegExp(`(?:^|\\s*/\\s*)(?:像是)?${escapeRegExp(person)}(?:说|问)[：:]`);
  return re.test(seg.gist || "");
}

export function personCoPresenceVerdict(
  t: CoPresenceTodo,
  now: number,
  segments: readonly CoPresenceSegment[],
  stays: readonly Stay[],
  knownNames: readonly string[] = [],
  currentFix: { lat?: number; lon?: number; atMs?: number; acc?: number } | null = null,
  places: readonly SemanticPlace[] = [],
): PersonCoPresenceVerdict | null {
  if (!t.what || noPhysicalEvidence(t) || hasFurtherWork(t.what)) return null;
  const sceneKind = attendScene(t.what, t.originNote);
  if (sceneKind === "上课" || sceneKind === "考试") return null;
  if (!OFFLINE_PERSON_ERRAND_RE.test(t.what)) return null;

  const due = t.dueAt ? Date.parse(t.dueAt) : Number.NaN;
  const created = t.createdAt ? Date.parse(t.createdAt) : Number.NaN;
  const whatCore = stripParenNotes(t.what);
  const isTimedPureMeetup = Number.isFinite(due) && MEETUP_VERB_RE.test(whatCore) && !CHORE_OR_ERRAND_RE.test(whatCore);
  let winStart: number;
  if (Number.isFinite(due)) {
    const minPast = isTimedPureMeetup ? MEETUP_ARRIVAL_MIN_PAST_MS : PLACE_ARRIVED_MIN_PAST_MS;
    if (now < due + minPast || now > due + CO_PRESENCE_MAX_PAST_MS) return null;
    winStart = due - CO_PRESENCE_LEAD_MS;
  } else if (Number.isFinite(created)) {
    if (now - created < 45 * 60_000 || now - created > 24 * 3600_000) return null;
    winStart = created;
  } else {
    return null;
  }

  const targets = offlineTodoPersonTargets(t, knownNames);
  if (!targets.length) return null;
  const todoAtHome = todoTargetPlaceCategory(t.what) === "home" || /在家|回家|宿舍|寝室|家里|住处|来我家/.test(t.what);
  const fixAtHome =
    !!currentFix
    && Number.isFinite(currentFix.lat)
    && Number.isFinite(currentFix.lon)
    && (currentFix.acc ?? 0) <= 65
    && isStayAtHome({ lat: currentFix.lat as number, lon: currentFix.lon as number }, places);

  for (const person of targets) {
    const hits = segments
      .filter((s) => s.endAt >= winStart && s.at <= now && segmentHasPersonVoice(s, person))
      .sort((a, b) => a.at - b.at);
    if (hits.length < CO_PRESENCE_MIN_HITS) continue;
    const firstAt = hits[0].at;
    const lastEnd = hits[hits.length - 1].endAt;
    const spanMs = Math.max(0, lastEnd - firstAt);

    const duringStays = stays.filter((s) => (s.left ?? s.last) >= firstAt && s.from <= lastEnd);
    if (!todoAtHome && ((duringStays.length > 0 && duringStays.every((s) => isStayAtHome(s, places))) || (duringStays.length === 0 && fixAtHome))) {
      continue;
    }

    const quietDeparted = now - lastEnd >= CO_PRESENCE_QUIET_DEPART_MS;
    let gpsDeparted = false;
    const anchor = [...duringStays].reverse().find((s) => (s.acc ?? 0) <= 65) ?? duringStays[duringStays.length - 1];
    if (anchor && (anchor.acc ?? 0) <= 65) {
      const anchorPoi = (anchor.poi || "").trim();
      const anchorAtHome = isStayAtHome(anchor, places);
      const isTrueDeparture = (pt: { lat: number; lon: number; acc?: number; poi?: string }): boolean => {
        if ((pt.acc ?? 0) > 65) return false;
        const minDist = Math.max(CO_PRESENCE_DEPART_METERS, (anchor.acc ?? 30) + (pt.acc ?? 30) + 120);
        if (metersBetween(pt, anchor) <= minDist) return false;
        const ptPoi = (pt.poi || "").trim();
        if (anchorPoi && ptPoi && anchorPoi === ptPoi) return false;
        if (anchorAtHome && isStayAtHome(pt, places)) return false;
        return true;
      };
      const laterMoved = stays.some((s) => s.from >= lastEnd - 10 * 60_000 && isTrueDeparture(s));
      const fixMoved =
        !!currentFix &&
        Number.isFinite(currentFix.lat) &&
        Number.isFinite(currentFix.lon) &&
        Number.isFinite(currentFix.atMs) &&
        (currentFix.atMs as number) >= lastEnd - 5 * 60_000 &&
        isTrueDeparture({ lat: currentFix.lat as number, lon: currentFix.lon as number, acc: currentFix.acc });
      gpsDeparted = laterMoved || fixMoved;
    }

    if (spanMs >= CO_PRESENCE_MIN_SPAN_MS && (quietDeparted || gpsDeparted)) {
      const spanMin = Math.round(spanMs / 60_000);
      return {
        person,
        spanMin,
        hitCount: hits.length,
        why: `随身听声纹确认已与「${person}」线下共处约 ${spanMin} 分钟（命中 ${hits.length} 段）并已${gpsDeparted ? "离开现场" : "散场"}`,
      };
    }

    if (isTimedPureMeetup) {
      const meetupHits = hits.filter((s) => s.endAt >= due - MEETUP_ARRIVAL_LEAD_MS);
      if (meetupHits.length >= CO_PRESENCE_MIN_HITS) {
        const mFirst = meetupHits[0].at;
        const mLast = meetupHits[meetupHits.length - 1].endAt;
        const mSpanMs = Math.max(0, mLast - mFirst);
        if (mSpanMs >= MEETUP_ARRIVAL_MIN_SPAN_MS) {
          const mStays = stays.filter((s) => (s.left ?? s.last) >= mFirst && s.from <= mLast);
          if (!todoAtHome && ((mStays.length > 0 && mStays.every((s) => isStayAtHome(s, places))) || (mStays.length === 0 && fixAtHome))) {
            continue;
          }
          const spanMin = Math.max(1, Math.round(mSpanMs / 60_000));
          return {
            person,
            spanMin,
            hitCount: meetupHits.length,
            meetupArrived: true,
            why: `随身听声纹确认已按时与「${person}」碰头会面（命中 ${meetupHits.length} 段发言，跨度约 ${spanMin} 分钟）`,
          };
        }
      }
    }
  }
  return null;
}

export function personCoPresenceBubble(what: string, person: string, spanMin: number, meetupArrived = false): string {
  if (meetupArrived) {
    return `「${what.slice(0, 20)}」听着你已经跟${person}碰上头在聊了，我先划掉了；要是还没见上，控制台待办页一天内能恢复`;
  }
  return `「${what.slice(0, 20)}」看你刚跟${person}一起待了约${spanMin}分钟、现在也散场了，我先划掉了；要是还没办完，控制台待办页一天内能恢复`;
}

export type VisualActivityDomain = "meal" | "drink" | "movie_show" | "fitness" | "outing_visit";

export interface VisualPhotoEvidence {
  atMs: number;
  statement: string;
  source: "phone" | "chat";
}

export interface VisualActivityTodo extends AttendTodo {
  createdAt?: string;
}

export interface VisualActivityVerdict {
  domain: VisualActivityDomain;
  photoCount: number;
  awayPlace?: string;
  why: string;
}

export const VISUAL_LEAD_MS = 35 * 60_000;
export const VISUAL_EVAL_LEAD_MS = 25 * 60_000;
export const VISUAL_PAST_MS = 3 * 3600_000;
export const VISUAL_MAX_SWEEP_PAST_MS = 12 * 3600_000;
const VISUAL_PHOTO_DEDUP_MS = 90_000;

const VISUAL_CORE_OBLIGATION_RE = /汇报|答辩|演讲|上台|展示|宣讲|路演|试讲|讲课|说课|考试|笔试|机试|测验|期中|期末|面试|复试|评审|验收|比赛|竞赛|演出|表演|主持|开题|预答辩|中期检查/;
const VISUAL_NON_CONSUMPTION_ERRAND_RE = /买菜|做饭|点外卖|订餐|定餐|订位|定餐厅|订桌|带饭|带餐|打包带|帮.{0,6}买|给.{0,6}带|取外卖|拿外卖|送饭|查餐厅|找餐厅|选餐厅|买票|抢票|订票|退票/;

const VISUAL_TODO_RULES: ReadonlyArray<{ domain: VisualActivityDomain; re: RegExp }> = [
  {
    domain: "meal",
    re: /约饭|聚餐|聚会吃饭|干饭|搓一顿|请客吃饭|请吃|吃(?:早饭|早餐|午饭|午餐|中饭|晚饭|晚餐|饭|夜宵|宵夜|大餐|顿|个饭|火锅|烧烤|烤肉|自助|日料|韩餐|川菜|湘菜|粤菜|东北|锅包肉|铁锅炖|铁板烧|烤鱼|串串|麻辣烫|牛排|披萨|西餐|拉面|米线|面条|面|粉|饺子|包子|烧腊|小龙虾|炸鸡|汉堡|海底捞|砂锅|盖饭|炒菜|菜)|(?:去|一起|约|和.{1,8}去?)吃[\u4e00-\u9fffA-Za-z0-9/·]{1,12}/,
  },
  {
    domain: "drink",
    re: /喝(?:奶茶|咖啡|下午茶|果茶|一杯|酒|茶)|下午茶|咖啡馆|咖啡店|奶茶店|清吧|酒吧小酌/,
  },
  {
    domain: "movie_show",
    re: /看电影|观影|电影院|看演出|演唱会|看话剧|话剧|音乐会|脱口秀|音乐节|看展|逛展|画展|展览|博物馆/,
  },
  {
    domain: "fitness",
    re: /去健身|健身房|撸铁|去游泳|游泳馆|打羽毛球|打篮球|打网球|打乒乓球|去跑步|夜跑|晨跑|去爬山|徒步|登山|攀岩|去瑜伽|瑜伽课/,
  },
  {
    domain: "outing_visit",
    re: /逛公园|去公园|游乐园|迪士尼|环球影城|动物园|植物园|水族馆|海洋馆|景区|景点|古镇|逛街|看海|海边|露营|野餐|郊游|踏青|打卡/,
  },
];

const VISUAL_PHOTO_REJECT_RE = /^截图[：:]|截图|截屏|聊天记录|界面|页面|菜单|价目表|外卖订单|订单详情|付款码|二维码|海报|宣传图|广告图|表情包|原拍于|拍摄时间未知/;

const VISUAL_PHOTO_CUES: Record<VisualActivityDomain, RegExp> = {
  meal: /餐桌|菜肴|几道菜|几盘|一盘|一碗|米饭|白米饭|红烧肉|糖醋|锅包肉|炖菜|炒菜|一碗汤|汤碗|火锅|锅底|烤肉|烧烤|烤盘|蘸料|碗筷|筷子|餐具|盘子|食物|饭菜|菜品|盖饭|面条|拉面|饺子|寿司|披萨|汉堡|炸鸡|炸物|牛排|烤鱼|串串|铁锅|餐厅|饭店|餐馆|食堂|菜色|就餐|美食/,
  drink: /奶茶|咖啡|拿铁|美式|饮品|果茶|饮料杯|咖啡杯|甜品|蛋糕|松饼|下午茶|咖啡店|茶饮|酒杯|鸡尾酒/,
  movie_show: /电影院|影厅|银幕|大银幕|电影票|票根|演唱会|舞台|荧光棒|剧院|剧场|观众席|展厅|展览|画作|雕塑|博物馆|展品/,
  fitness: /健身房|跑步机|哑铃|杠铃|器械|球场|羽毛球|篮球场|网球场|泳池|游泳池|山顶|登山道|步道|运动场|跑道|瑜伽垫/,
  outing_visit: /公园|湖面|海边|沙滩|海浪|摩天轮|过山车|游乐园|景区|古镇|亭子|花海|草坪|山景|商场中庭|风景|夜景|落日|日落/,
};

const VISUAL_DOMAIN_LABEL: Record<VisualActivityDomain, string> = {
  meal: "吃饭聚餐",
  drink: "喝饮品/下午茶",
  movie_show: "观影/看展演出",
  fitness: "运动健身",
  outing_visit: "外出游玩",
};

export function classifyVisualTodoDomain(what: string, originNote?: string): VisualActivityDomain | null {
  if (!what || noPhysicalEvidence({ what, originNote }) || hasFurtherWork(what)) return null;
  const sceneKind = attendScene(what, originNote);
  if (sceneKind === "上课" || sceneKind === "考试") return null;
  if (VISUAL_CORE_OBLIGATION_RE.test(what) || VISUAL_NON_CONSUMPTION_ERRAND_RE.test(what)) return null;
  for (const row of VISUAL_TODO_RULES) {
    if (row.re.test(what)) return row.domain;
  }
  return null;
}

export function photoMatchesVisualDomain(statement: string, domain: VisualActivityDomain): boolean {
  const s = String(statement || "").trim();
  if (s.length < 6 || VISUAL_PHOTO_REJECT_RE.test(s)) return false;
  return VISUAL_PHOTO_CUES[domain].test(s);
}

function countDistinctPhotos(photos: readonly VisualPhotoEvidence[]): number {
  const sorted = [...photos].sort((a, b) => a.atMs - b.atMs);
  let count = 0;
  let lastAt = -Infinity;
  for (const p of sorted) {
    if (p.atMs - lastAt >= VISUAL_PHOTO_DEDUP_MS) {
      count++;
      lastAt = p.atMs;
    }
  }
  return count;
}

function minDistanceToHomeM(pt: { lat: number; lon: number }, places: readonly SemanticPlace[]): number | null {
  const homes = confirmedHomePlaces(places);
  if (!homes.length) return null;
  return Math.min(...homes.map((h) => metersBetween(pt, h)));
}

export function visualActivityVerdict(
  t: VisualActivityTodo,
  now: number,
  photos: readonly VisualPhotoEvidence[],
  stays: readonly Stay[],
  places: readonly SemanticPlace[] = [],
  allOpenTodos: readonly VisualActivityTodo[] = [],
  currentFix: { lat?: number; lon?: number; atMs?: number; acc?: number; place?: string } | null = null,
): VisualActivityVerdict | null {
  const domain = classifyVisualTodoDomain(t.what, t.originNote);
  if (!domain) return null;
  const due = Date.parse(t.dueAt);
  if (!Number.isFinite(due)) return null;
  if (now < due - VISUAL_EVAL_LEAD_MS || now > due + VISUAL_MAX_SWEEP_PAST_MS) return null;

  const createdMs = t.createdAt ? Date.parse(t.createdAt) : Number.NaN;
  const minPhotoAt = Math.max(
    due - VISUAL_LEAD_MS,
    Number.isFinite(createdMs) ? createdMs : 0,
  );
  const maxPhotoAt = Math.min(now, due + VISUAL_PAST_MS);
  if (maxPhotoAt < minPhotoAt) return null;

  const matchedPhotos = photos
    .filter((p) => p.atMs >= minPhotoAt && p.atMs <= maxPhotoAt && photoMatchesVisualDomain(p.statement, domain))
    .sort((a, b) => a.atMs - b.atMs);
  if (!matchedPhotos.length) return null;

  const firstPhotoAt = matchedPhotos[0].atMs;
  const lastPhotoAt = matchedPhotos[matchedPhotos.length - 1].atMs;
  const hasSameDomainCompetitor = allOpenTodos.some((other) => {
    if (other.id === t.id) return false;
    if (classifyVisualTodoDomain(other.what, other.originNote) !== domain) return false;
    const oDue = Date.parse(other.dueAt);
    if (!Number.isFinite(oDue)) return false;
    return (
      Math.abs(oDue - due) <= 2 * 3600_000 ||
      matchedPhotos.some((p) => p.atMs >= oDue - VISUAL_LEAD_MS && p.atMs <= oDue + VISUAL_PAST_MS)
    );
  });
  if (hasSameDomainCompetitor) return null;

  const distinctPhotos = countDistinctPhotos(matchedPhotos);
  const todoAtHome = todoTargetPlaceCategory(t.what) === "home" || /在家|家里|宿舍|寝室|外卖|住处/.test(t.what);

  const locWinStart = due - 75 * 60_000;
  const locWinEnd = Math.min(now, due + VISUAL_PAST_MS);
  type LocPoint = { lat: number; lon: number; from: number; end: number; poi?: string; place?: string };
  const locPoints: LocPoint[] = [];
  const lastStay = stays[stays.length - 1];
  for (const s of stays) {
    if ((s.acc ?? 0) > 150) continue;
    const isLatestOpen = s === lastStay && !s.left;
    const end = s.left ?? (isLatestOpen ? Math.min(now, Math.max(s.last, s.from) + 4 * 3600_000) : Math.max(s.last, s.from));
    if (end < locWinStart || s.from > locWinEnd) continue;
    locPoints.push({ lat: s.lat, lon: s.lon, from: s.from, end: Math.max(end, s.last), poi: s.poi, place: s.place });
  }
  if (
    currentFix &&
    Number.isFinite(currentFix.lat) &&
    Number.isFinite(currentFix.lon) &&
    Number.isFinite(currentFix.atMs) &&
    (currentFix.acc ?? 0) <= 150 &&
    (currentFix.atMs as number) >= locWinStart &&
    (currentFix.atMs as number) <= locWinEnd
  ) {
    locPoints.push({
      lat: currentFix.lat as number,
      lon: currentFix.lon as number,
      from: currentFix.atMs as number,
      end: Math.min(now, (currentFix.atMs as number) + 45 * 60_000),
      place: currentFix.place,
    });
  }

  let awayPlace = "";
  let awayPlaceHasPoi = false;
  let confirmedAway = false;
  let hasHomeDuringPhoto = false;
  const hasKnownHome = confirmedHomePlaces(places).length > 0;

  for (const pt of locPoints) {
    const atHome = isStayAtHome(pt, places);
    const homeDist = minDistanceToHomeM(pt, places);
    const overlapsPhoto = pt.from <= lastPhotoAt + 20 * 60_000 && pt.end >= firstPhotoAt - 15 * 60_000;
    if (!overlapsPhoto) continue;
    const isAwayPoint = !atHome && (hasKnownHome ? (homeDist === null || homeDist > 250) : Boolean(pt.poi && /商场|广场|商业|城|中心|餐厅|饭店|影城|电影院|公园|景区|健身|球馆|酒店/.test(pt.poi)));
    if (isAwayPoint) {
      confirmedAway = true;
      const poi = (pt.poi || "").trim();
      const place = (pt.place || "").trim();
      if (poi) {
        awayPlace = poi;
        awayPlaceHasPoi = true;
      } else if (!awayPlaceHasPoi && place) {
        awayPlace = place;
      }
    } else if (atHome) {
      hasHomeDuringPhoto = true;
    }
  }

  if (!todoAtHome) {
    if (hasHomeDuringPhoto && !confirmedAway) return null;
    if (confirmedAway) {
      if (distinctPhotos < 1) return null;
    } else if (distinctPhotos < 2) {
      return null;
    }
  }

  const locNote = confirmedAway
    ? `定位显示已外出${awayPlace ? `到「${awayPlace.slice(0, 18)}」一带` : ""}`
    : todoAtHome
      ? "居家场景"
      : "时间窗内多张现场实拍";
  return {
    domain,
    photoCount: distinctPhotos,
    ...(awayPlace ? { awayPlace } : {}),
    why: `${locNote}，且拍到 ${distinctPhotos} 张${VISUAL_DOMAIN_LABEL[domain]}现场照（已进入原定时间窗）`,
  };
}

export function visualActivityBubble(what: string, awayPlace?: string): string {
  const where = awayPlace ? `已经在「${awayPlace.slice(0, 14)}」一带` : "已经在现场";
  return `「${what.slice(0, 20)}」看你${where}拍了现场照，我先划掉了；不对的话控制台待办页一天内能恢复`;
}

export type AmbientActivityDomain =
  | "singing_rehearsal"
  | "meal"
  | "movie_show"
  | "sports_fitness"
  | "tabletop_social";

export interface AmbientActivityVerdict {
  domain: AmbientActivityDomain;
  segmentCount: number;
  dwellMin: number;
  awayPlace?: string;
  departed: boolean;
  why: string;
}

export const AMBIENT_ACTIVITY_MIN_PAST_MS = 45 * 60_000;
export const AMBIENT_ACTIVITY_MAX_PAST_MS = 14 * 3600_000;
export const AMBIENT_ACTIVITY_MIN_DWELL_MS = 25 * 60_000;
const AWAY_CLUSTER_MERGE_METERS = 110;
const AWAY_CLUSTER_MERGE_GAP_MS = 10 * 60_000;
const AWAY_DEPART_METERS = 120;

const AMBIENT_TODO_RULES: ReadonlyArray<{ domain: AmbientActivityDomain; re: RegExp }> = [
  {
    domain: "singing_rehearsal",
    re: /KTV|唱[歌kK]|合唱|练歌|排练|彩排|声乐|乐队|琴房|伴奏|翻唱|点歌/i,
  },
  {
    domain: "meal",
    re: VISUAL_TODO_RULES.find((r) => r.domain === "meal")!.re,
  },
  {
    domain: "movie_show",
    re: VISUAL_TODO_RULES.find((r) => r.domain === "movie_show")!.re,
  },
  {
    domain: "sports_fitness",
    re: VISUAL_TODO_RULES.find((r) => r.domain === "fitness")!.re,
  },
  {
    domain: "tabletop_social",
    re: /剧本杀|密室|逃脱|桌游|麻将|狼人杀|扑克|德州|棋牌|台球/,
  },
];

const AMBIENT_AUDIO_CUES: Record<AmbientActivityDomain, RegExp> = {
  singing_rehearsal: /唱歌|哼唱|合唱|翻唱|歌曲|歌词|伴奏|点歌|排练|练歌|ktv|包厢|包间|声乐|旋律|乐器|弹琴/i,
  meal: /点菜|上菜|菜单|火锅|烧烤|烤肉|吃饭|聚餐|服务员|结账|买单|锅底|蘸料|餐桌|加菜|米饭|饭菜/,
  movie_show: /电影|影厅|放映|散场|演出|舞台|剧场|观众|话剧|演唱会|脱口秀|音乐会|展览|展厅/,
  sports_fitness: /打球|发球|比分|球场|羽毛球|篮球|网球|乒乓球|健身|器械|跑步|游泳|泳池|热身|拉伸/,
  tabletop_social: /剧本|线索|投票|狼人|密室|解密|出牌|胡了|麻将|桌游|台球|斯诺克/,
};

const AMBIENT_DOMAIN_LABEL: Record<AmbientActivityDomain, string> = {
  singing_rehearsal: "唱歌/排练",
  meal: "聚餐就餐",
  movie_show: "观影/演出",
  sports_fitness: "运动健身",
  tabletop_social: "桌游/娱乐",
};

interface AwayStayCluster {
  from: number;
  lastFix: number;
  end: number;
  left?: number;
  lat: number;
  lon: number;
  placeLabel: string;
  departed: boolean;
}

function buildAwayStayClusters(
  stays: readonly Stay[],
  places: readonly SemanticPlace[],
  winStart: number,
  winEnd: number,
  now: number,
  currentFix: { lat?: number; lon?: number; atMs?: number; acc?: number } | null = null,
): AwayStayCluster[] {
  const hasKnownHome = confirmedHomePlaces(places).length > 0;
  const sorted = [...stays]
    .filter((s) => (s.acc ?? 0) <= 120 && s.from <= winEnd)
    .sort((a, b) => a.from - b.from);

  const awayRaw = sorted.filter((s) => {
    const sEnd = s.left ?? s.last;
    if (sEnd < winStart) return false;
    if (isStayAtHome(s, places)) return false;
    if (hasKnownHome) {
      const dist = minDistanceToHomeM(s, places);
      if (dist !== null && dist < 250) return false;
    }
    return true;
  });

  const clusters: AwayStayCluster[] = [];
  for (const s of awayRaw) {
    const rawLast = Math.max(s.last, s.from);
    const boundedEnd = s.left ? Math.min(s.left, rawLast + 25 * 60_000) : rawLast;
    const label = (s.poi || s.place || "").trim();
    const prev = clusters[clusters.length - 1];
    if (
      prev
      && s.from <= (prev.left ?? prev.end) + AWAY_CLUSTER_MERGE_GAP_MS
      && metersBetween(prev, s) <= AWAY_CLUSTER_MERGE_METERS
    ) {
      prev.lastFix = Math.max(prev.lastFix, rawLast);
      prev.end = Math.max(prev.end, boundedEnd);
      prev.left = s.left;
      if (label && !prev.placeLabel) prev.placeLabel = label;
    } else {
      clusters.push({
        from: s.from,
        lastFix: rawLast,
        end: boundedEnd,
        left: s.left,
        lat: s.lat,
        lon: s.lon,
        placeLabel: label,
        departed: false,
      });
    }
  }

  for (const c of clusters) {
    const afterStart = c.left ?? c.end;
    const laterMovedStay = sorted.some(
      (s) =>
        s.from >= afterStart - 2 * 60_000
        && (s.acc ?? 0) <= 100
        && (isStayAtHome(s, places) || metersBetween(c, s) >= AWAY_DEPART_METERS),
    );
    const laterMovedFix =
      !!currentFix
      && Number.isFinite(currentFix.lat)
      && Number.isFinite(currentFix.lon)
      && Number.isFinite(currentFix.atMs)
      && (currentFix.acc ?? 0) <= 100
      && (currentFix.atMs as number) >= afterStart - 2 * 60_000
      && (
        isStayAtHome({ lat: currentFix.lat as number, lon: currentFix.lon as number }, places)
        || metersBetween(c, { lat: currentFix.lat as number, lon: currentFix.lon as number }) >= AWAY_DEPART_METERS
      );
    const leftEnoughAgo = c.left !== undefined && now >= c.left + 10 * 60_000;
    c.departed = laterMovedStay || laterMovedFix || leftEnoughAgo;
  }

  return clusters;
}

export function classifyAmbientTodoDomain(what: string, originNote?: string): AmbientActivityDomain | null {
  if (!what || noPhysicalEvidence({ what, originNote }) || hasFurtherWork(what)) return null;
  const sceneKind = attendScene(what, originNote);
  if (sceneKind === "上课" || sceneKind === "考试") return null;
  if (VISUAL_CORE_OBLIGATION_RE.test(what) || VISUAL_NON_CONSUMPTION_ERRAND_RE.test(what)) return null;
  for (const row of AMBIENT_TODO_RULES) {
    if (row.re.test(what)) return row.domain;
  }
  return null;
}

export function ambientActivityVerdict(
  t: CoPresenceTodo,
  now: number,
  segments: readonly CoPresenceSegment[],
  stays: readonly Stay[],
  places: readonly SemanticPlace[] = [],
  allOpenTodos: readonly CoPresenceTodo[] = [],
  currentFix: { lat?: number; lon?: number; atMs?: number; acc?: number } | null = null,
): AmbientActivityVerdict | null {
  const domain = classifyAmbientTodoDomain(t.what, t.originNote);
  if (!domain) return null;
  const due = effectiveEventAnchorMs(t);
  if (due === null) return null;
  if (now < due + AMBIENT_ACTIVITY_MIN_PAST_MS || now > due + AMBIENT_ACTIVITY_MAX_PAST_MS) return null;

  const todoAtHome = todoTargetPlaceCategory(t.what) === "home" || /在家|家里|宿舍|寝室|外卖|住处/.test(t.what);
  if (todoAtHome) return null;

  const hasCompetitor = allOpenTodos.some((other) => {
    if (other.id === t.id) return false;
    if (classifyAmbientTodoDomain(other.what, other.originNote) !== domain) return false;
    const oDue = effectiveEventAnchorMs(other);
    return oDue !== null && Math.abs(oDue - due) <= 2 * 3600_000;
  });
  if (hasCompetitor) return null;

  const winStart = due - 45 * 60_000;
  const winEnd = Math.min(now, due + 4 * 3600_000);
  const clusters = buildAwayStayClusters(stays, places, winStart, winEnd, now, currentFix);
  if (!clusters.length) return null;

  const cueRe = AMBIENT_AUDIO_CUES[domain];
  for (const c of clusters) {
    const dwellMs = Math.max(0, c.end - c.from);
    if (dwellMs < AMBIENT_ACTIVITY_MIN_DWELL_MS) continue;
    const matchedSegs = segments.filter(
      (s) =>
        s.channel === "recording"
        && s.endAt >= Math.max(c.from - 10 * 60_000, due - 30 * 60_000)
        && s.at <= Math.min(c.end + 10 * 60_000, due + 4 * 3600_000)
        && cueRe.test(`${s.doing || ""} ${s.gist || ""}`),
    );
    if (!matchedSegs.length) continue;
    const lastAudioEnd = Math.max(...matchedSegs.map((s) => s.endAt));
    const finishedByQuiet = dwellMs >= 60 * 60_000 && now >= due + 90 * 60_000 && now - lastAudioEnd >= 20 * 60_000;
    const strongEvidence =
      (matchedSegs.length >= 2 && (c.departed || finishedByQuiet))
      || (matchedSegs.length >= 1 && dwellMs >= 45 * 60_000 && c.departed);
    if (!strongEvidence) continue;
    const dwellMin = Math.round(dwellMs / 60_000);
    return {
      domain,
      segmentCount: matchedSegs.length,
      dwellMin,
      ...(c.placeLabel ? { awayPlace: c.placeLabel } : {}),
      departed: c.departed,
      why: `定位显示已外出${c.placeLabel ? `在「${c.placeLabel.slice(0, 18)}」一带` : ""}停留约 ${dwellMin} 分钟${c.departed ? "并已离开" : ""}，期间随身听录到 ${matchedSegs.length} 段${AMBIENT_DOMAIN_LABEL[domain]}现场动静`,
    };
  }
  return null;
}

export function ambientActivityBubble(what: string, awayPlace?: string, dwellMin?: number): string {
  const where = awayPlace ? `在「${awayPlace.slice(0, 14)}」一带` : "在外面";
  const span = dwellMin ? `待了约${dwellMin}分钟` : "待过一阵";
  return `「${what.slice(0, 20)}」看你${where}${span}、随身听也录到现场动静且已散场，我先划掉了；不对的话控制台待办页一天内能恢复`;
}

const EPHEMERAL_ARRIVAL_PING_RE = /(?:到达|到了)(?:后|之后|了)?(?:发|发个|发一下|给|告诉|通知|说一声|报一下).{0,8}(?:定位|位置|地址|房间号?|包厢|包间|门牌|一声)/;
const NON_ARRIVAL_PING_TASK_RE = /交(?:给|上|稿|表|材料|作业|报告)|提交|报告|作业|材料|文档|文件|表格|PPT|付钱|付款|转账|打钱|还钱|转钱|交钱|退钱|结账|买单|报销|签字|盖章|买|带|取快递|寄快递|还给|借给|考试|汇报|答辩/i;

export interface ArrivalPingVerdict {
  awayPlace?: string;
  dwellMin: number;
  why: string;
}

export function ephemeralArrivalPingVerdict(
  t: CoPresenceTodo,
  now: number,
  places: readonly SemanticPlace[],
  stays: readonly Stay[],
  currentFix: { lat?: number; lon?: number; atMs?: number; acc?: number } | null = null,
): ArrivalPingVerdict | null {
  if (!t.what || !EPHEMERAL_ARRIVAL_PING_RE.test(t.what) || NON_ARRIVAL_PING_TASK_RE.test(t.what)) return null;
  if (noPhysicalEvidence(t)) return null;
  const dueMs = t.dueAt ? Date.parse(t.dueAt) : Number.NaN;
  const anchorMs = Number.isFinite(dueMs) ? dueMs : effectiveOriginMs(t);
  if (anchorMs === null) return null;
  if (now < anchorMs + 45 * 60_000 || now > anchorMs + 14 * 3600_000) return null;

  const clusters = buildAwayStayClusters(stays, places, anchorMs - 15 * 60_000, Math.min(now, anchorMs + 5 * 3600_000), now, currentFix);
  for (const c of clusters) {
    const dwellMs = Math.max(0, c.end - c.from);
    if (dwellMs >= 20 * 60_000 && c.departed) {
      const dwellMin = Math.round(dwellMs / 60_000);
      return {
        ...(c.placeLabel ? { awayPlace: c.placeLabel } : {}),
        dwellMin,
        why: `定位显示已外出${c.placeLabel ? `在「${c.placeLabel.slice(0, 18)}」一带` : ""}停留约 ${dwellMin} 分钟并已离开现场，到达发定位提醒已自然结束`,
      };
    }
  }
  return null;
}

export function ephemeralArrivalPingBubble(what: string): string {
  return `「${what.slice(0, 20)}」看你已经到外面待过一阵、现在也离开现场了，我先划掉了；不对的话控制台待办页一天内能恢复`;
}
