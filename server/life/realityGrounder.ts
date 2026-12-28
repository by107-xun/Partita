import type { PersonaCard } from "../../shared/protocol";
import { noticesView } from "../goals/notices";
import { loadRuntimeState, saveRuntimeState } from "../memory";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import type { TimetableEntry } from "../schedule/logic";
import { searchEnabled, webSearch, type SearchHit } from "../search";
import { appDayKey, appParts } from "../timezone";
import { getCachedWeather, type WeatherSnapshot } from "../weather";

export type SocialRoleType = "campus" | "colleague" | "family" | "neighbor_friend";

export const ROLE_LABELS: Record<SocialRoleType, string> = {
  campus: "校园同学",
  colleague: "职场同事",
  family: "现实家人",
  neighbor_friend: "邻家 / 现实朋友",
};

export interface PersonaRealityProfile {
  role: SocialRoleType;
  roleLabel: string;
  isStudent: boolean;
  school: string;
  sameSchool: boolean;
  grade: string;
  major: string;
  sameMajor: boolean;
  isColleague: boolean;
  company: string;
  sameCompany: boolean;
  department: string;
  sameDepartment: boolean;
  industry: string;
  jobTitle: string;
  isFamily: boolean;
  kinship: string;
  hometown: string;
  city: string;
  sameCity: boolean;
}

export interface GroundedCampusItem {
  title: string;
  date: string;
  source: string;
  detail?: string;
}

export interface GroundedNewsItem {
  title: string;
  snippet: string;
  site: string;
  date: string;
}

export interface GroundedCourseItem {
  course: string;
  weekday: number;
  start?: string;
  end?: string;
  place?: string;
  teacher?: string;
}

export interface RealityBrief {
  personaId: string;
  personaName: string;
  signature: string;
  fetchedAt: number;
  dayKey: string;
  calendarNote: string;
  isolationLabel: string;
  profile: PersonaRealityProfile;
  weatherLabel: string;
  campusNotices: GroundedCampusItem[];
  domainUpdates: GroundedCampusItem[];
  worldNews: GroundedNewsItem[];
  majorCourses: GroundedCourseItem[];
  verifiedTeachers: string[];
  forbiddenOwnerCourses: string[];
  forbiddenOwnerTeachers: string[];
}

export interface RealityGrounderDeps {
  now: () => number;
  privacyOn: () => boolean;
  searchEnabled: () => boolean;
  webSearch: (query: string, count?: number, ori?: string) => Promise<SearchHit[]>;
  getWeather: () => WeatherSnapshot | null;
  getNotices: () => {
    school: string;
    found: Array<{ at: number; title: string; date: string; source: string; detail?: string }>;
    topics?: Array<{ topic: string; why: string; stopped?: boolean }>;
  };
  getTimetable: () => TimetableEntry[];
  loadCache: () => RealityBrief | null;
  saveCache: (brief: RealityBrief) => void;
}

const CACHE_KEY = "reality_grounding_v2";
export const REALITY_TTL_MS = 4 * 3600_000;
const WEEKDAY_CN = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

const defaultDeps: RealityGrounderDeps = {
  now: () => Date.now(),
  privacyOn,
  searchEnabled,
  webSearch,
  getWeather: getCachedWeather,
  getNotices: () => {
    try {
      const v = noticesView();
      return { school: v.school || "", found: v.found || [], topics: v.topics || [] };
    } catch {
      return { school: "", found: [], topics: [] };
    }
  },
  getTimetable: () => {
    try { return timetable(); } catch { return []; }
  },
  loadCache: () => {
    try {
      const row = loadRuntimeState<RealityBrief | string>(CACHE_KEY);
      if (!row?.value) return null;
      const val = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
      return val && typeof val === "object" ? (val as RealityBrief) : null;
    } catch {
      return null;
    }
  },
  saveCache: (brief) => {
    try { saveRuntimeState(CACHE_KEY, brief); } catch {  }
  },
};

let deps: RealityGrounderDeps = defaultDeps;
let memCache: RealityBrief | null = null;
let inflight: Promise<RealityBrief> | null = null;

export function _setRealityGrounderDepsForTest(custom: Partial<RealityGrounderDeps> | null): void {
  deps = custom ? { ...defaultDeps, ...custom } : defaultDeps;
  memCache = null;
  inflight = null;
}

export function extractRealityProfile(
  card: Pick<PersonaCard, "id" | "name" | "personality" | "background">,
  ownerSchool = "",
): PersonaRealityProfile {
  const text = `${card.name || ""}\n${card.personality || ""}\n${card.background || ""}`;

  const kinshipMatch = text.match(/(亲姐姐?|亲哥哥?|亲妹妹?|亲弟弟?|表姐|表哥|表妹|表弟|堂姐|堂哥|堂妹|堂弟|老妈|老爸|妈妈|爸爸|母亲|父亲|爷爷|奶奶|外公|外婆|姑姑|阿姨|叔叔|舅舅|哥哥|姐姐|弟弟|妹妹|家人|亲人)/);
  const kinship = kinshipMatch ? kinshipMatch[1] : "";
  const isFamily = Boolean(kinship);
  const hometownMatch = text.match(/(?:老家在|老家[：:\s]*|住在老家)([一-龥]{2,6}?)(?:市|省|县|区|镇|村|这边)?(?:[，。,.\s]|$)/);
  const hometown = hometownMatch ? hometownMatch[1] : (/(老家|家里长辈|父母家)/.test(text) ? "老家" : "");

  const isColleague = /(同事|前同事|工位|同公司|同一家公司|同部门|同一个部门|项目组|研发部|产品部|市场部|运营部|财务部|人事部|行政部|法务部|设计部|测试部|职场|上班族|打工人|实习生|实习搭子|同行|合伙人|茶水间|周报|写字楼)/.test(text);
  const companyMatch = text.match(/(?:在|就职于?|供职于?)\s*([一-龥A-Za-z0-9]{2,14}?(?:公司|集团|科技|药业|银行|医院|研究院|事务所|厂|大厂|互联网公司))/);
  const company = companyMatch ? companyMatch[1].replace(/^(?:同|同一家|另一家|别的|在)+/, "") : "";
  const saysDiffCompany = /(不同公司|别的公司|另一家公司|前同事|同行但不在一家|外司)/.test(text);
  const saysSameCompany = /(同公司|同一家公司|一家公司|同事|工位|同部门|同项目组|茶水间|一起上班)/.test(text) && !saysDiffCompany;
  const sameCompany = isColleague && saysSameCompany;

  const deptPatterns = [
    /(?:在|属于?|负责)\s*([一-龥A-Za-z]{2,10}?(?:部|组|团队|中心))/g,
    /([一-龥A-Za-z]{2,8}?(?:研发|产品|运营|市场|财务|人事|行政|法务|设计|测试|临床|销售|数据|算法))(?:部|组|岗位|方向|团队)?/g,
  ];
  const BAD_DEPT_RE = /^(?:同部门|不同部门|别的部门|另一个部门|隔壁部门|项目组|一个组|同项目组|公司|工作|部门)$/;
  let department = "";
  for (const re of deptPatterns) {
    for (const m of text.matchAll(re)) {
      const raw = (m[1] || "").replace(/^(?:不同|跨|隔壁|别的|另一个|同|在|做|搞)+/, "").trim();
      if (raw.length >= 2 && !BAD_DEPT_RE.test(raw)) {
        department = raw;
        break;
      }
    }
    if (department) break;
  }
  const saysDiffDept = /(不同部门|跨部门|隔壁部门|别的部门|另一个部门|不同组|不是一个组|不是同部门)/.test(text);
  const saysSameDept = /(同部门|同一个部门|一个部门|同项目组|同一个项目组|一个组|同组|一起做项目|工位隔壁)/.test(text);
  const sameDepartment = sameCompany && saysSameDept && !saysDiffDept;

  const industryMatch = text.match(/([一-龥]{2,8}?)(?:行业|领域|赛道)/);
  const industry = industryMatch ? industryMatch[1].replace(/^(?:在|做|从事|这个|那个)+/, "") : "";
  const jobMatch = text.match(/(前端|后端|全栈|算法|测试|运维|产品经理|设计师|运营|市场|销售|财务|会计|人事|HR|法务|医药代表|临床研究员|研发工程师|程序员|工程师|实习生|老师|医生|护士|律师|公务员|编辑)/);
  const jobTitle = jobMatch ? jobMatch[1] : "";

  const univMatch = text.match(/([一-龥]{2,12}?(?:大学|中学|高中|小学))/);
  const collegeMatch = text.match(/([一-龥]{2,12}?学院)/);
  const cleanInst = (s: string) => s.replace(/^(?:在|就读于?|读|上|毕业于?|考上|来自|是)/, "");
  const explicitUniv = univMatch ? cleanInst(univMatch[1]) : "";
  const explicitCollege = collegeMatch ? cleanInst(collegeMatch[1]) : "";

  const saysSameSchool = /(同校|同一所学校|一个学校|同一个大学|本校|校友|同班|同系|同专业|同课题组|同门|一起上课|同课)/.test(text);
  const saysDiffSchool = /(外校|不同学校|另一所学校|别的学校)/.test(text);

  let school = explicitUniv || (!saysSameSchool ? explicitCollege : "");
  let sameSchool = false;
  if (!saysDiffSchool) {
    if (school && ownerSchool && (school.includes(ownerSchool) || ownerSchool.includes(school))) {
      sameSchool = true;
      school = ownerSchool;
    } else if (saysSameSchool) {
      sameSchool = true;
      if (ownerSchool) school = ownerSchool;
      else if (!school && explicitCollege) school = explicitCollege;
    }
  }

  const isStudent = Boolean(
    school ||
    sameSchool ||
    /(同学|校友|学长|学姐|学弟|学妹|研究生|研一|研二|研三|本科|大一|大二|大三|大四|博士|博一|博二|高中生|大学生|专业|院系|课表|期末|导师|实验室|宿舍|教学楼)/.test(text),
  );

  const gradeMatch = text.match(/(研[一二三]|硕士[一二三]年级|博[一二三四]|博士生?|大[一二三四]|高[一二三]|初[一二三]|研究生|本科生|大专生|实习生|上班族|应届生|在职|退休)/);
  const grade = gradeMatch ? gradeMatch[1] : (/(同届|同年级)/.test(text) ? "同届" : "");

  const majorPatterns = [
    /(?:学的是?|专业是?|读的是?|主修|就读于?|读|学|在)\s*([一-龥A-Za-z]{2,14}?)(?:专业|方向|系|学院)/g,
    /([一-龥A-Za-z]{2,12}?)(?:专业|学院)/g,
  ];
  const BAD_MAJOR_RE = /^(?:大学|学校|同校|不同|跨|隔壁|外校|外|这个|那个|一个|什么|别的|另一个|同|本)$/;
  let major = "";
  for (const re of majorPatterns) {
    for (const m of text.matchAll(re)) {
      if (!m[1]) continue;
      const cleaned = m[1]
        .replace(/^(?:同校|不同|跨|另一个|别的|一个|同|本|在|读|学|是|的|就读于?|主修)+/, "")
        .trim();
      if (cleaned.length >= 2 && !BAD_MAJOR_RE.test(cleaned) && !(school && cleaned === school.replace(/学院$/, ""))) {
        major = cleaned;
        break;
      }
    }
    if (major) break;
  }

  const saysDiffMajor = /(不同专业|跨专业|不是一个专业|不是同专业|别的专业|另一个专业|外院|隔壁院|隔壁学院|不同学院|不同系)/.test(text);
  const saysSameMajor = /(同专业|同一个专业|一个专业|同班|一个班|同班同学|同系|同课题组|同门|一起上课|上同样的课|同课)/.test(text);
  const sameMajor = sameSchool && saysSameMajor && !saysDiffMajor;
  if (sameMajor && !major) major = "同专业";

  const cityMatch = text.match(/(?:住在|在|来自|坐标[：:\s]*|老家在)([一-龥]{2,6}?)(?:市|区|县|这边|本地)/);
  const city = cityMatch
    ? cityMatch[1].replace(/^(?:同城|附近|隔壁|老家)/, "")
    : (hometown && hometown !== "老家" ? hometown : "");
  const saysDiffCity = /(异地|外地|别的城市|另一个城市|老家|不同城市|国外|海外|留学|出差在外)/.test(text) && !/(也在同城|在同一个城市|同城老家)/.test(text);
  const saysSameCity = /(同城|同一个城市|一个城市|邻家|邻居|住在隔壁|同校|同一所学校|一个学校|发小|同公司|同一家公司|一起上班|工位)/.test(text);
  const sameCity = !saysDiffCity && (sameSchool || sameCompany || saysSameCity || !city);

  let role: SocialRoleType = "neighbor_friend";
  if (isFamily) role = "family";
  else if (isColleague && !sameSchool) role = "colleague";
  else if (isStudent) role = "campus";

  return {
    role,
    roleLabel: ROLE_LABELS[role],
    isStudent,
    school,
    sameSchool,
    grade,
    major,
    sameMajor,
    isColleague,
    company,
    sameCompany,
    department,
    sameDepartment,
    industry,
    jobTitle,
    isFamily,
    kinship,
    hometown,
    city,
    sameCity,
  };
}

function briefSignature(card: PersonaCard, dayKey: string): string {
  return `${card.id}:${card.updatedAt || card.name}:${dayKey}`;
}

function loadValidCache(card: PersonaCard, now: number): RealityBrief | null {
  const dayKey = appDayKey(now);
  const sig = briefSignature(card, dayKey);
  if (memCache && memCache.signature === sig && now - memCache.fetchedAt < REALITY_TTL_MS) {
    return memCache;
  }
  const persisted = deps.loadCache();
  if (persisted && persisted.signature === sig && now - persisted.fetchedAt < REALITY_TTL_MS) {
    memCache = persisted;
    return persisted;
  }
  return null;
}

export function getCachedRealityBrief(card: PersonaCard): RealityBrief | null {
  const now = deps.now();
  const valid = loadValidCache(card, now);
  if (valid) return valid;
  if (memCache && memCache.personaId === card.id) return memCache;
  const persisted = deps.loadCache();
  if (persisted && persisted.personaId === card.id) {
    memCache = persisted;
    return persisted;
  }
  return null;
}

function computeIsolationLabel(p: PersonaRealityProfile, courseCount: number): string {
  if (p.role === "campus") {
    if (p.sameMajor) return `同专业共享课表（${courseCount} 门）`;
    return p.sameSchool ? "同校非同专业 · 严格隔离课表" : "外校同学 · 独立校园动态";
  }
  if (p.role === "colleague") {
    if (p.sameDepartment) return "同公司同部门 · 共享工作节奏";
    if (p.sameCompany) return "同公司不同部门 · 严格隔离业务";
    return "独立公司/同行 · 同步行业与职场节律";
  }
  if (p.role === "family") {
    return p.sameCity ? "同城家人 · 同步本地天气与民生" : "老家/异地家人 · 独立天气不同步本地晴雨";
  }
  return p.sameCity ? "同城朋友 · 同步天气与今日新闻" : "异地朋友 · 独立天气同步公共新闻";
}

function buildBaseBrief(card: PersonaCard, now: number): RealityBrief {
  const dayKey = appDayKey(now);
  const parts = appParts(now);
  const isoWeekday = parts.weekday === 0 ? 7 : parts.weekday;
  const isWeekend = isoWeekday === 6 || isoWeekday === 7;
  const calendarNote = `${WEEKDAY_CN[isoWeekday]}${isWeekend ? "（周末休息日）" : "（工作日）"}`;

  const notices = deps.getNotices();
  const profile = extractRealityProfile(card, notices.school);
  const weather = deps.getWeather();
  const weatherLabel = profile.sameCity
    ? (weather ? `${weather.label} ${weather.tempC}°C` : "未知天气")
    : (profile.city ? `${profile.city}（异地未接实时天气，绝勿套用本地晴雨）` : "异地/老家（未接当地实时天气，绝勿套用本地晴雨）");

  const recentThreshold = now - 25 * 86_400_000;
  const campusNotices: GroundedCampusItem[] = profile.sameSchool
    ? notices.found
        .filter((n) => n.at >= recentThreshold || /考试|期末|放假|校历|选课|寒假|暑假/.test(n.title))
        .slice(0, 6)
        .map((n) => ({
          title: n.title,
          date: n.date || appDayKey(n.at),
          source: n.source || profile.school || "校园公告",
          ...(n.detail ? { detail: n.detail.slice(0, 120) } : {}),
        }))
    : [];

  const allEntries = deps.getTimetable();
  const majorCourses: GroundedCourseItem[] = [];
  const verifiedTeachers: string[] = [];
  const forbiddenOwnerCourses: string[] = [];
  const forbiddenOwnerTeachers: string[] = [];

  if (profile.sameMajor) {
    const teacherSet = new Set<string>();
    for (const e of allEntries) {
      majorCourses.push({
        course: e.course,
        weekday: e.weekday,
        ...(e.start ? { start: e.start } : {}),
        ...(e.end ? { end: e.end } : {}),
        ...(e.place ? { place: e.place } : {}),
        ...(e.teacher ? { teacher: e.teacher } : {}),
      });
      if (e.teacher && e.teacher.trim().length >= 2) teacherSet.add(e.teacher.trim());
    }
    verifiedTeachers.push(...teacherSet);
  } else if (profile.isStudent || profile.role === "colleague") {
    const courseSet = new Set<string>();
    const teacherSet = new Set<string>();
    for (const e of allEntries) {
      const c = e.course.trim();
      if (c.length >= 3 && !/^(?:体育|英语|政治|思政|马原|自然辩证法|学术英语)/.test(c)) {
        courseSet.add(c);
      }
      if (e.teacher && e.teacher.trim().length >= 2) {
        teacherSet.add(e.teacher.trim());
      }
    }
    forbiddenOwnerCourses.push(...courseSet);
    forbiddenOwnerTeachers.push(...teacherSet);
  }

  return {
    personaId: card.id,
    personaName: card.name,
    signature: briefSignature(card, dayKey),
    fetchedAt: now,
    dayKey,
    calendarNote,
    isolationLabel: computeIsolationLabel(profile, majorCourses.length),
    profile,
    weatherLabel,
    campusNotices,
    domainUpdates: [...campusNotices],
    worldNews: [],
    majorCourses,
    verifiedTeachers,
    forbiddenOwnerCourses,
    forbiddenOwnerTeachers,
  };
}

function dedupeHits(hits: readonly SearchHit[], limit: number): GroundedNewsItem[] {
  const seen = new Set<string>();
  const out: GroundedNewsItem[] = [];
  for (const h of hits) {
    const title = (h.title || "").replace(/\s+/g, " ").trim().slice(0, 70);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    out.push({
      title,
      snippet: (h.snippet || "").replace(/\s+/g, " ").trim().slice(0, 110),
      site: (h.site || "").trim().slice(0, 24),
      date: (h.date || "").trim().slice(0, 20),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function syncRealityBrief(card: PersonaCard, opts?: { force?: boolean }): Promise<RealityBrief> {
  const now = deps.now();
  if (!opts?.force) {
    const cached = loadValidCache(card, now);
    if (cached) return cached;
  }
  if (inflight && !opts?.force) return inflight;

  const task = (async (): Promise<RealityBrief> => {
    const brief = buildBaseBrief(card, now);
    const parts = appParts(now);

    if (deps.privacyOn() || !deps.searchEnabled()) {
      memCache = brief;
      deps.saveCache(brief);
      return brief;
    }

    const queries: Array<{ kind: "domain" | "news"; q: string; count: number }> = [];
    const p = brief.profile;

    if (p.role === "campus" && p.school) {
      if (!p.sameSchool || (!p.sameMajor && p.major)) {
        const majorTerm = !p.sameMajor && p.major ? ` ${p.major}` : "";
        queries.push({
          kind: "domain",
          q: `${p.school}${majorTerm} ${parts.year}年${parts.month}月 期末 放假 通知`,
          count: 4,
        });
      } else if (brief.campusNotices.length === 0) {
        queries.push({
          kind: "domain",
          q: `${p.school} ${parts.year}年${parts.month}月 通知 考试 放假`,
          count: 4,
        });
      }
    } else if (p.role === "colleague") {
      const workTerm = p.industry || p.company || p.department || p.jobTitle;
      if (workTerm) {
        queries.push({
          kind: "domain",
          q: `${workTerm} ${parts.year}年${parts.month}月 行业 最新 动态 新闻`,
          count: 4,
        });
      }
    } else if (p.role === "family" && !p.sameCity && p.city) {
      queries.push({
        kind: "domain",
        q: `${p.city} ${parts.year}年${parts.month}月${parts.day}日 天气 降温 民生 新闻`,
        count: 3,
      });
    }

    let newsTopic = `${parts.year}年${parts.month}月${parts.day}日 今日 热点新闻 社会 科技`;
    if (p.role === "family") {
      newsTopic = p.city
        ? `${p.city} ${parts.year}年${parts.month}月 今日 民生 天气 热点新闻`
        : `${parts.year}年${parts.month}月${parts.day}日 今日 社会 民生 降温 热点新闻`;
    } else if (p.city) {
      newsTopic = `${p.city} ${parts.year}年${parts.month}月 今日 热点 新闻`;
    }
    queries.push({ kind: "news", q: newsTopic, count: 4 });

    const results = await Promise.all(
      queries.map(async (item) => {
        try {
          const hits = await deps.webSearch(item.q, item.count);
          return { kind: item.kind, hits };
        } catch {
          return { kind: item.kind, hits: [] as SearchHit[] };
        }
      }),
    );

    for (const r of results) {
      if (r.kind === "domain") {
        const existing = new Set(brief.domainUpdates.map((c) => c.title));
        for (const h of dedupeHits(r.hits, 4)) {
          if (existing.has(h.title)) continue;
          existing.add(h.title);
          const item: GroundedCampusItem = {
            title: h.title,
            date: h.date || brief.dayKey,
            source: h.site || p.school || p.industry || p.city || "公开动态检索",
            ...(h.snippet ? { detail: h.snippet } : {}),
          };
          brief.domainUpdates.push(item);
          if (p.role === "campus") brief.campusNotices.push(item);
        }
      } else {
        brief.worldNews = dedupeHits(r.hits, 4);
      }
    }

    brief.campusNotices = brief.campusNotices.slice(0, 6);
    brief.domainUpdates = brief.domainUpdates.slice(0, 6);
    memCache = brief;
    deps.saveCache(brief);
    return brief;
  })();

  inflight = task;
  try {
    return await task;
  } finally {
    if (inflight === task) inflight = null;
  }
}

export function warmRealityBriefInBackground(card: PersonaCard): void {
  const now = deps.now();
  if (loadValidCache(card, now) || inflight) return;
  void syncRealityBrief(card).catch(() => {});
}

export function formatRealityBriefForPrompt(brief: RealityBrief, now = Date.now()): string {
  const parts = appParts(now);
  const weekday = parts.weekday === 0 ? 7 : parts.weekday;
  const tomorrow = (weekday % 7) + 1;
  const isWeekend = weekday === 6 || weekday === 7;
  const p = brief.profile;

  const lines: string[] = [
    `【此刻现实世界同步简报（${brief.dayKey} ${brief.calendarNote} · 角色类型：${p.roleLabel} · 天气：${brief.weatherLabel}）】`,
  ];

  const identityBits = [
    p.kinship ? `关系称谓：${p.kinship}` : "",
    p.school ? `学校：${p.school}${p.sameSchool ? "（与对方同校）" : ""}` : "",
    p.grade ? `阶段/年级：${p.grade}` : "",
    p.major ? `专业/院系：${p.major}${p.sameMajor ? "（同专业）" : "（独立专业，严禁串用对方专业课与老师）"}` : (p.sameSchool ? "专业：未设同专业（严禁串用对方专业课与老师）" : ""),
    p.company ? `单位/公司：${p.company}${p.sameCompany ? "（同公司）" : ""}` : (p.sameCompany ? "同公司同事" : ""),
    p.department ? `部门/团队：${p.department}${p.sameDepartment ? "（同部门/同组）" : "（独立部门，严禁跨部门乱认对方项目与同事）"}` : "",
    p.jobTitle ? `岗位：${p.jobTitle}` : "",
    p.industry ? `行业：${p.industry}` : "",
    p.city ? `所在城市：${p.city}${p.sameCity ? "（同城）" : "（异地）"}` : (p.sameCity ? "同城生活" : "异地/老家"),
  ].filter(Boolean);
  if (identityBits.length) lines.push(`· 你的现实坐标：${identityBits.join(" · ")}`);

  if (p.role === "campus") {
    if (p.sameMajor && brief.majorCourses.length) {
      const todayCourses = brief.majorCourses.filter((c) => c.weekday === weekday);
      const tomorrowCourses = brief.majorCourses.filter((c) => c.weekday === tomorrow);
      const fmtCourse = (c: GroundedCourseItem) =>
        `${c.course}${c.start ? `(${c.start}${c.end ? `-${c.end}` : ""})` : ""}${c.place ? `@${c.place}` : ""}${c.teacher ? `[${c.teacher}老师]` : ""}`;
      if (todayCourses.length) {
        lines.push(`· 你今天（${WEEKDAY_CN[weekday]}）真实课表：${todayCourses.map(fmtCourse).join("、")}`);
      } else {
        lines.push(`· 你今天（${WEEKDAY_CN[weekday]}）课表上没排课`);
      }
      if (tomorrowCourses.length) {
        lines.push(`· 明天（${WEEKDAY_CN[tomorrow]}）课表：${tomorrowCourses.map(fmtCourse).join("、")}`);
      }
      if (brief.verifiedTeachers.length) {
        lines.push(`· 本专业真实存在的任课老师（想吐槽/提起老师时【只能】从这里挑，绝不编造不存在的老师或跨专业老师）：${brief.verifiedTeachers.join("、")}`);
      }
    } else {
      lines.push(`· 【严禁跨专业红线】你与对方并非同专业（或未设定同班同课）：绝不要提对方本专业的专属课程与任课老师，也不要凭空杜撰具体老师姓氏；只聊全校公共事（天气、期末周、食堂、宿舍、公共通知）或你自己专业的大类日常。`);
    }
  } else if (p.role === "colleague") {
    if (isWeekend) {
      lines.push(`· 【周末作息同步】今天是${WEEKDAY_CN[weekday]}（周末）：除非设定明确倒班/加班，否则按休息日节奏过日常，绝别写成正在开常规周一晨会或刚下早班通勤。`);
    } else {
      lines.push(`· 【工作日职场同步】今天是${WEEKDAY_CN[weekday]}（工作日）：按真实上班/午休/下班通勤/写周报/行业动态过日常。`);
    }
    if (!p.sameDepartment) {
      lines.push(`· 【严禁跨部门串业务红线】你与对方并非同部门/同项目组（或不同公司）：绝不要假装参与了对方部门的专属项目、会议或替对方干活，也不要凭空杜撰具体同事/领导全名；可聊行业新闻、通勤天气、午饭、放假调休等真实职场共鸣。`);
    } else {
      lines.push(`· 【同部门同事边界】你可以自然吐槽工作日节奏、天气、行业动态和自己手头忙的事，但绝不可凭空编造未核实的同事/领导全名，也绝不可声称已经替对方交了周报、改了代码或替对方开了会。`);
    }
  } else if (p.role === "family") {
    if (!p.sameCity) {
      lines.push(`· 【异地/老家天气边界】你与对方不在同一座城市：绝不要把对方当地的下雨/晴天当成你窗外的天气（若简报里有你所在城市天气则以简报为准，否则只说家里日常，不瞎编晴雨）。`);
    } else {
      lines.push(`· 【同城家人天气同步】你与对方同城，窗外天气须与「${brief.weatherLabel}」完全一致（下雨天绝不写晒被子/晒太阳）。`);
    }
    lines.push(`· 【真实家庭边界·红线】你可以写自己买菜做饭、散步、看新闻、惦记对方天冷加衣或留了吃的等下次见面带给对方，但【绝不可】虚构已经寄出快递/快递单号、已经转了账、家里某位亲戚生病出事，或声称对方今天已经回家。`);
  }

  if (brief.domainUpdates.length) {
    const label = p.role === "campus"
      ? "近期真实校园动态/考务公告"
      : p.role === "colleague"
        ? "近期真实行业/职场公开动态"
        : "近期当地/民生公开动态";
    lines.push(`· ${label}（真实存在，可自然聊起或吐槽）：`);
    for (const n of brief.domainUpdates.slice(0, 4)) {
      lines.push(`  - [${n.date}] ${n.title}${n.detail ? `（${n.detail.slice(0, 70)}）` : ""}`);
    }
  }

  if (brief.worldNews.length) {
    lines.push("· 今日真实世界新闻热点（你刷手机能看到的真事，绝不编造清单外的假新闻/假比分）：");
    for (const w of brief.worldNews.slice(0, 3)) {
      lines.push(`  - ${w.title}${w.site ? `（${w.site}）` : ""}`);
    }
  }

  const missEachOtherHint =
    p.role === "family"
      ? "你俩就像真实生活在各自忙活的家人一样，平时线上语音/发消息惦记彼此，因为各自工作学业或异地/作息错开暂时没碰面"
      : p.role === "colleague"
        ? "你们就像真实活在同一时空的职场人，各自通勤、开会、赶进度，只是因为楼层/排班/外勤或机缘巧合一直刚好错开还没线下撞上"
        : "你就真实生活在这个时空里，各自忙着上课/生活/刷新闻，只是机缘巧合一直刚好错开还没线下撞上";
  lines.push(`· 【同处一时空的自然错位感】${missEachOtherHint}；绝不说「我在虚拟空间/屏幕里/没有肉身」。`);
  return lines.join("\n");
}

export function checkDomainIsolationViolation(text: string, brief: RealityBrief | null): { violated: boolean; reason?: string } {
  if (!brief) return { violated: false };
  const s = String(text || "");
  if (!s) return { violated: false };

  if (!brief.profile.sameMajor) {
    for (const course of brief.forbiddenOwnerCourses) {
      if (course.length >= 3 && s.includes(course)) {
        return { violated: true, reason: `跨领域串课：角色提到了用户专属课程「${course}」` };
      }
    }
    for (const teacher of brief.forbiddenOwnerTeachers) {
      if (teacher.length >= 2 && s.includes(teacher)) {
        return { violated: true, reason: `跨领域串师：角色提到了用户专属任课老师「${teacher}」` };
      }
    }
  }

  if (brief.profile.role === "family") {
    if (/(已经给你寄出|刚给你寄了快递|快递单号是|刚给你转了\d+|已经转了账给你|已经到你家楼下了|你今天回家吃饭)/.test(s)) {
      return { violated: true, reason: "家人虚构已完成现实交互（寄快递/转账/线下见面）" };
    }
  }

  return { violated: false };
}

export const checkCrossMajorViolation = checkDomainIsolationViolation;
