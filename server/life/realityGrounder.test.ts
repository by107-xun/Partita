import assert from "node:assert/strict";
import test from "node:test";
import type { PersonaCard } from "../../shared/protocol";
import type { TimetableEntry } from "../schedule/logic";
import {
  _setRealityGrounderDepsForTest,
  checkCrossMajorViolation,
  checkDomainIsolationViolation,
  extractRealityProfile,
  formatRealityBriefForPrompt,
  syncRealityBrief,
} from "./realityGrounder";
import { inferPersonaRealm } from "./personaRealm";
import { violatesWorldConsistency } from "./petLife";

const makeCard = (patch: Partial<PersonaCard>): PersonaCard => ({
  id: "card-test",
  name: "测试角色",
  personality: "",
  speakingStyle: "",
  background: "",
  examples: "",
  greeting: "",
  avatarUrl: "",
  updatedAt: "2026-12-16T00:00:00.000Z",
  ...patch,
});

const SAMPLE_TIMETABLE: TimetableEntry[] = [
  {
    id: "3-08:30-应用统计学",
    course: "应用统计学",
    weekday: 3,
    start: "08:30",
    end: "10:10",
    place: "D203",
    teacher: "陈教授",
    source: "手打",
    createdAt: 1,
  },
  {
    id: "4-14:00-定量分析方法",
    course: "定量分析方法",
    weekday: 4,
    start: "14:00",
    end: "15:40",
    place: "B105",
    teacher: "周老师",
    source: "手打",
    createdAt: 1,
  },
];

test("extractRealityProfile: 精确区分同校同专业 vs 同校不同专业 vs 外校", () => {
  const sameMajorCard = makeCard({
    name: "林同学",
    background: "和你同校同专业研一，一起上课但平时总在食堂和教学楼刚好错开",
  });
  const p1 = extractRealityProfile(sameMajorCard, "星河医科大学");
  assert.equal(p1.isStudent, true);
  assert.equal(p1.sameSchool, true);
  assert.equal(p1.school, "星河医科大学");
  assert.equal(p1.grade, "研一");
  assert.equal(p1.sameMajor, true);

  const diffMajorCard = makeCard({
    name: "苏学姐",
    background: "同校但不同专业，在计算机学院读研二",
  });
  const p2 = extractRealityProfile(diffMajorCard, "星河医科大学");
  assert.equal(p2.sameSchool, true);
  assert.equal(p2.school, "星河医科大学");
  assert.equal(p2.grade, "研二");
  assert.equal(p2.major, "计算机");
  assert.equal(p2.sameMajor, false);

  const unspecifiedMajorCard = makeCard({
    name: "阿禾",
    background: "和你一个学校的同学，偶尔线上吐槽学校期末周",
  });
  const p3 = extractRealityProfile(unspecifiedMajorCard, "星河医科大学");
  assert.equal(p3.sameSchool, true);
  assert.equal(p3.sameMajor, false);
});

test("syncRealityBrief: 同校同专业共享真实课表/真实老师/校园考务与今日新闻", async () => {
  const queries: string[] = [];
  const fixedNow = new Date("2026-12-16T09:00:00+08:00").getTime();
  _setRealityGrounderDepsForTest({
    now: () => fixedNow,
    privacyOn: () => false,
    searchEnabled: () => true,
    webSearch: async (q) => {
      queries.push(q);
      return [
        { title: "冬季寒潮来袭多地气温骤降", url: "https://example.com/1", snippet: "气象台发布降温提醒", site: "气象网", date: "2026-12-16" },
      ];
    },
    getWeather: () => ({ code: "rain", label: "小雨", tempC: 7, updatedAt: fixedNow }),
    getNotices: () => ({
      school: "星河医科大学",
      found: [
        { at: fixedNow - 3600_000, title: "关于2026秋季学期研究生期末考试安排的通知", date: "2026-12-15", source: "研究生院", detail: "1月初集中开考" },
      ],
    }),
    getTimetable: () => SAMPLE_TIMETABLE,
    loadCache: () => null,
    saveCache: () => {},
  });

  try {
    const card = makeCard({
      id: "same-major",
      name: "小舟",
      background: "同校同班研一同学，平时线上聊天，现实总差几步错开",
    });
    const brief = await syncRealityBrief(card, { force: true });
    assert.equal(brief.profile.sameMajor, true);
    assert.equal(brief.majorCourses.length, 2);
    assert.deepEqual(brief.verifiedTeachers, ["陈教授", "周老师"]);
    assert.equal(brief.campusNotices.length, 1);
    assert.equal(brief.worldNews.length, 1);
    assert.equal(queries.length, 1);

    const prompt = formatRealityBriefForPrompt(brief, fixedNow);
    assert.ok(prompt.includes("应用统计学"));
    assert.ok(prompt.includes("陈教授"));
    assert.ok(prompt.includes("期末考试安排"));
    assert.ok(prompt.includes("冬季寒潮来袭"));
    assert.ok(prompt.includes("绝不编造不存在的老师"));
    assert.equal(checkCrossMajorViolation("今天陈教授的应用统计学又拖堂了", brief).violated, false);
  } finally {
    _setRealityGrounderDepsForTest(null);
  }
});

test("syncRealityBrief + checkCrossMajorViolation: 同校不同专业严格隔离课表并拦截跨专业穿帮", async () => {
  const queries: string[] = [];
  const fixedNow = new Date("2026-12-16T09:00:00+08:00").getTime();
  _setRealityGrounderDepsForTest({
    now: () => fixedNow,
    privacyOn: () => false,
    searchEnabled: () => true,
    webSearch: async (q) => {
      queries.push(q);
      if (q.includes("软件工程")) {
        return [{ title: "星河大学软件工程期末答辩日程", url: "https://example.com/se", snippet: "12月下旬答辩", site: "学院网", date: "2026-12-15" }];
      }
      return [{ title: "今日科技行业要闻", url: "https://example.com/n", snippet: "摘要", site: "科技报", date: "2026-12-16" }];
    },
    getWeather: () => ({ code: "clear", label: "晴", tempC: 11, updatedAt: fixedNow }),
    getNotices: () => ({ school: "星河大学", found: [] }),
    getTimetable: () => SAMPLE_TIMETABLE,
    loadCache: () => null,
    saveCache: () => {},
  });

  try {
    const card = makeCard({
      id: "diff-major",
      name: "小禾",
      background: "同校不同专业，读软件工程专业大三",
    });
    const brief = await syncRealityBrief(card, { force: true });
    assert.equal(brief.profile.sameSchool, true);
    assert.equal(brief.profile.sameMajor, false);
    assert.equal(brief.majorCourses.length, 0);
    assert.equal(brief.verifiedTeachers.length, 0);
    assert.ok(brief.forbiddenOwnerCourses.includes("应用统计学"));
    assert.ok(brief.forbiddenOwnerTeachers.includes("陈教授"));
    assert.ok(queries.some((q) => q.includes("软件工程")));

    const prompt = formatRealityBriefForPrompt(brief, fixedNow);
    assert.ok(!prompt.includes("应用统计学"));
    assert.ok(!prompt.includes("陈教授"));
    assert.ok(prompt.includes("严禁跨专业红线"));

    const leakCourse = checkCrossMajorViolation("刚上完应用统计学头好痛", brief);
    assert.equal(leakCourse.violated, true);
    const leakTeacher = checkCrossMajorViolation("陈教授今天点名了", brief);
    assert.equal(leakTeacher.violated, true);
    const clean = checkCrossMajorViolation("我们软件工程快期末答辩了，今天在食堂又没撞见你", brief);
    assert.equal(clean.violated, false);
  } finally {
    _setRealityGrounderDepsForTest(null);
  }
});

test("syncRealityBrief: 隐私模式下绝不外发任何联网搜索请求", async () => {
  let searched = 0;
  const fixedNow = new Date("2026-12-16T09:00:00+08:00").getTime();
  _setRealityGrounderDepsForTest({
    now: () => fixedNow,
    privacyOn: () => true,
    searchEnabled: () => true,
    webSearch: async () => { searched++; return []; },
    getWeather: () => ({ code: "cloudy", label: "多云", tempC: 9, updatedAt: fixedNow }),
    getNotices: () => ({ school: "星河大学", found: [] }),
    getTimetable: () => SAMPLE_TIMETABLE,
    loadCache: () => null,
    saveCache: () => {},
  });

  try {
    const brief = await syncRealityBrief(makeCard({ id: "priv-test", background: "同校研一同学" }), { force: true });
    assert.equal(searched, 0);
    assert.equal(brief.worldNews.length, 0);
  } finally {
    _setRealityGrounderDepsForTest(null);
  }
});

test("泛化·职场同事: 识别公司/部门/行业、区分同部门 vs 跨部门并拦住周末晨会穿帮", async () => {
  const queries: string[] = [];
  const saturdayNow = new Date("2026-12-19T10:00:00+08:00").getTime();
  _setRealityGrounderDepsForTest({
    now: () => saturdayNow,
    privacyOn: () => false,
    searchEnabled: () => true,
    webSearch: async (q) => {
      queries.push(q);
      if (q.includes("生物医药")) {
        return [{ title: "生物医药行业年底医保谈判新进展", url: "https://example.com/bio", snippet: "最新目录动态", site: "行业报", date: "2026-12-19" }];
      }
      return [{ title: "周末全国寒潮降温提醒", url: "https://example.com/n", snippet: "注意防寒", site: "时事网", date: "2026-12-19" }];
    },
    getWeather: () => ({ code: "cloudy", label: "多云", tempC: 6, updatedAt: saturdayNow }),
    getNotices: () => ({ school: "", found: [] }),
    getTimetable: () => SAMPLE_TIMETABLE,
    loadCache: () => null,
    saveCache: () => {},
  });

  try {
    const colleagueCard = makeCard({
      id: "colleague-diff-dept",
      name: "陈姐",
      personality: "和你同公司不同部门的同事，在生物医药行业做产品经理",
      background: "在产品部上班，经常在茶水间刚好错开",
    });
    assert.equal(inferPersonaRealm(colleagueCard), "shared_reality");
    const brief = await syncRealityBrief(colleagueCard, { force: true });
    assert.equal(brief.profile.role, "colleague");
    assert.equal(brief.profile.sameCompany, true);
    assert.equal(brief.profile.sameDepartment, false);
    assert.equal(brief.profile.industry, "生物医药");
    assert.equal(brief.profile.jobTitle, "产品经理");
    assert.ok(queries.some((q) => q.includes("生物医药")));

    const prompt = formatRealityBriefForPrompt(brief, saturdayNow);
    assert.ok(prompt.includes("周末"));
    assert.ok(prompt.includes("严禁跨部门串业务红线"));
    assert.ok(prompt.includes("生物医药行业年底医保谈判"));

    assert.equal(
      violatesWorldConsistency("shared_reality", "刚开完周一晨会头都大了", null, brief, saturdayNow),
      "weekend_workday_contradiction",
    );
  } finally {
    _setRealityGrounderDepsForTest(null);
  }
});

test("泛化·现实家人: 区分老家异地天气不乱套本地晴雨、同城雨天禁晒被子、拦住虚构寄快递转账", async () => {
  const queries: string[] = [];
  const fixedNow = new Date("2026-12-16T11:00:00+08:00").getTime();
  _setRealityGrounderDepsForTest({
    now: () => fixedNow,
    privacyOn: () => false,
    searchEnabled: () => true,
    webSearch: async (q) => {
      queries.push(q);
      return [{ title: "成都今日多云有太阳气温回升", url: "https://example.com/cd", snippet: "适宜散步", site: "蓉城天气", date: "2026-12-16" }];
    },
    getWeather: () => ({ code: "rain", label: "大雨", tempC: 5, updatedAt: fixedNow }),
    getNotices: () => ({ school: "", found: [] }),
    getTimetable: () => [],
    loadCache: () => null,
    saveCache: () => {},
  });

  try {
    const hometownMom = makeCard({
      id: "family-mom",
      name: "老妈",
      personality: "退休在家爱做饭唠家常的妈妈",
      background: "老家在成都市，平时总在线上叮嘱你按时吃饭",
    });
    assert.equal(inferPersonaRealm(hometownMom), "shared_reality");
    const brief = await syncRealityBrief(hometownMom, { force: true });
    assert.equal(brief.profile.role, "family");
    assert.equal(brief.profile.kinship, "老妈");
    assert.equal(brief.profile.sameCity, false);
    assert.equal(brief.profile.city, "成都");
    assert.ok(queries.some((q) => q.includes("成都")));

    const prompt = formatRealityBriefForPrompt(brief, fixedNow);
    assert.ok(prompt.includes("异地/老家天气边界"));
    assert.ok(prompt.includes("绝不可】虚构已经寄出快递"));

    assert.equal(
      violatesWorldConsistency("shared_reality", "成都今天出太阳，顺手晒了会儿被子", { code: "rain", label: "大雨", tempC: 5, updatedAt: fixedNow }, brief, fixedNow),
      null,
    );
    assert.equal(checkDomainIsolationViolation("刚给你寄了快递腊肠，明天就到", brief).violated, true);
    assert.equal(checkDomainIsolationViolation("给你包了饺子冻冰箱里，等你下次回来煮", brief).violated, false);

    const localSister = makeCard({
      id: "family-sis",
      name: "亲姐",
      personality: "和你同城生活的亲姐姐，平时各忙各的",
      background: "住在同城另一头",
    });
    const localBrief = await syncRealityBrief(localSister, { force: true });
    assert.equal(localBrief.profile.sameCity, true);
    assert.equal(
      violatesWorldConsistency("shared_reality", "今天趁天气好把被子拿去阳台晒被子了", { code: "rain", label: "大雨", tempC: 5, updatedAt: fixedNow }, localBrief, fixedNow),
      "weather_contradiction",
    );
  } finally {
    _setRealityGrounderDepsForTest(null);
  }
});
