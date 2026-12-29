import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyGroupTier,
  describeGroupMembershipContext,
  findMatchingTimetableCourse,
  findTimetableCourseInLines,
  isLowValueCollectiveNoise,
  isMandatoryCollectiveAction,
  matchesCourseName,
} from "./collectiveRelevance";
import { resolveScheduleAnchorTime } from "../context/groundingPacket";
import { meetsQuietBar } from "./chatHabit";
import type { TimetableEntry } from "../schedule/logic";

const SAMPLE_COURSES: TimetableEntry[] = [
  {
    id: "2-13:30-企业经营实务1班",
    course: "企业经营实务1班",
    weekday: 2,
    start: "13:30",
    end: "15:10",
    place: "教学楼B楼B213",
    teacher: "周老师",
    source: "截图",
    createdAt: 1,
  },
  {
    id: "4-13:30-技术评估方法1班",
    course: "技术评估方法1班",
    weekday: 4,
    start: "13:30",
    end: "15:10",
    place: "教学楼E楼E103",
    teacher: "吴老师",
    source: "截图",
    createdAt: 1,
  },
  {
    id: "3-13:30-定量分析方法1班",
    course: "定量分析方法1班",
    weekday: 3,
    start: "13:30",
    end: "15:10",
    place: "教学楼D楼D101",
    teacher: "林老师",
    source: "截图",
    createdAt: 1,
  },
];

test("📣 群归属分层与课表匹配：准确识别在修课程群/工作班群，严格隔离推广与兴趣大群", () => {
  const courseNames = SAMPLE_COURSES.map((e) => e.course);
  assert.equal(matchesCourseName("企业经营实务", courseNames), true);
  assert.equal(matchesCourseName("微信群「企业经营实务」", courseNames), true);
  assert.equal(matchesCourseName("技术评估方法PPT", courseNames), true);
  assert.equal(matchesCourseName("技术评估方法18小组", courseNames), true);
  assert.equal(matchesCourseName("品牌粉丝福利群", courseNames), false);

  const hit = findMatchingTimetableCourse("微信群「企业经营实务」", SAMPLE_COURSES);
  assert.equal(hit?.course, "企业经营实务1班");

  assert.equal(classifyGroupTier("微信群「企业经营实务」", courseNames), "course_timetable");
  assert.equal(classifyGroupTier("微信群「26级学生骨干群」", courseNames), "org_work_class");
  assert.equal(classifyGroupTier("QQ群「某二手交易闲置群2」", courseNames), "community_promo_hobby");
  assert.equal(classifyGroupTier("QQ群「某二次元交流3群」", courseNames), "community_promo_hobby");
  assert.equal(classifyGroupTier("QQ群「南区物管站-松苑1群」", courseNames), "community_promo_hobby");
  assert.equal(classifyGroupTier("微信群「开黑小分队」", courseNames), "neutral");

  const desc = describeGroupMembershipContext("微信群「企业经营实务」", SAMPLE_COURSES);
  assert.match(desc, /企业经营实务1班/);
  assert.match(desc, /每周二 13:30-15:10/);
  assert.match(desc, /直接适用主人/);
});

test("📣 @所有人/@全体成员 二维相关度：课程/工作硬准备放行，广告/祝福/物业常识/玩梗/自愿招募拦截", () => {
  const courseNames = SAMPLE_COURSES.map((e) => e.course);

  // 真待办：课程群携带电脑、随堂作业、提交PPT、放假报备
  assert.equal(
    isMandatoryCollectiveAction(
      "@所有人 各位同学，本课程考核将以随堂作业的形式进行，共安排三次。请大家在后面的课程中均携带电脑，以便完成随堂作业。",
      "微信群「企业经营实务」",
      courseNames,
    ),
    true,
  );
  assert.equal(
    isMandatoryCollectiveAction(
      "@所有人 各位同学，下次课完成第三次随堂作业，请大家携带电脑，按时上课，不排除线下提交手写作业的可能",
      "微信群「企业经营实务」",
      courseNames,
    ),
    true,
  );
  assert.equal(
    isMandatoryCollectiveAction("大家做好的PPT记得发到群里面@所有人", "微信群「技术评估方法PPT」", courseNames),
    true,
  );
  assert.equal(
    isMandatoryCollectiveAction("@所有人 放假通知已发，各位同学可购买24日及之后的车票，确定好后和我报备", "微信群「26级小群」", courseNames),
    true,
  );
  assert.equal(meetsQuietBar({ mandatoryAll: true }, false), true);

  // 非待办：自愿招募、空@所有人、节日生日祝福、求关注广告、抢票、物业卫生守则、休闲玩梗
  assert.equal(
    isMandatoryCollectiveAction("11月14日下午沙龙招募3名志愿者，有意向的同学私聊我报名！@所有人", "微信群「26秋学生助理群」", courseNames),
    false,
  );
  assert.ok(isLowValueCollectiveNoise("微信群「开黑小分队」", "阿明：@所有人"));
  assert.ok(isLowValueCollectiveNoise("QQ群「某兴趣交流12群」", "@全体成员 圣诞节快乐"));
  assert.ok(isLowValueCollectiveNoise("QQ群「某粉丝后援会」", "@全体成员 今天是我们最可爱的主播生日哦"));
  assert.ok(isLowValueCollectiveNoise("QQ群「校园逛逛二手群2」", "学弟学妹可以帮忙点点关注 分享行业最新资讯 @全体成员"));
  assert.ok(isLowValueCollectiveNoise("QQ群「某游戏吧/高层组织」", "@全体成员 兄弟们！音乐会今天12:15大麦开抢！另外为大家送上5份报销名额（抽取规则戳帖）"));
  assert.ok(isLowValueCollectiveNoise("QQ群「某二次元研究中心交流3群」", "管理员：我家猫干的，你们快骂他@全体成员"));
  assert.ok(isLowValueCollectiveNoise("微信群「开黑小分队」", "阿明：@所有人 打不打内战"));
  assert.ok(
    isLowValueCollectiveNoise(
      "QQ群「南区物管站-松苑1群」",
      "@全体成员 温馨提示：为了让大家拥有顺畅的居住环境，请同学们将卫生纸投入垃圾桶，不要冲入马桶，其他杂物也请勿丢入下水道。",
    ),
  );

  // 物业群里真实的停水/停电检修硬事项不被低价值噪音误杀
  assert.equal(
    isLowValueCollectiveNoise("QQ群「南区物管站-松苑1群」", "@全体成员 明天14:00-17:00全楼停水检修，请大家提前储水"),
    "",
  );
});

test("📣 当堂测试/结课考核与手机截图群标题：识别课表课程并自动锚定下周上课时间", () => {
  const courseNames = SAMPLE_COURSES.map((e) => e.course);

  assert.equal(
    isMandatoryCollectiveAction(
      "下周请大家带电脑来上课哈，咱们以当堂测试的形式结课 @所有人",
      "微信群「定量分析方法(81)」",
      courseNames,
    ),
    true,
  );
  assert.equal(
    isMandatoryCollectiveAction(
      "下周咱们以当堂测试的形式结课 @所有人",
      "微信群「定量分析方法(81)」",
      courseNames,
    ),
    true,
  );

  const shotLines = [
    "定量分析方法(81)",
    "15:04 同学甲：老师您好，请问我们的考试安排出来了么？",
    "15:29 林老师：下周请大家带电脑来上课哈，咱们以当堂测试的形式结课 @所有人",
  ];
  assert.equal(findTimetableCourseInLines(shotLines, SAMPLE_COURSES)?.course, "定量分析方法1班");

  const shotDesc = describeGroupMembershipContext("手机截图", SAMPLE_COURSES, shotLines);
  assert.match(shotDesc, /定量分析方法1班/);
  assert.match(shotDesc, /每周三 13:30-15:10/);
  assert.match(shotDesc, /直接适用主人/);

  // 2026-12-23 15:31 +08:00（周三下课后）收到手机截图，应按截图顶栏群名自动锚定到 2026-12-30 13:30 +08:00
  const atMs = Date.parse("2026-12-23T07:31:00.000Z");
  const anchored = resolveScheduleAnchorTime(
    "带电脑上课当堂测试结课",
    "下周请大家带电脑来上课哈，咱们以当堂测试的形式结课 @所有人",
    atMs,
    { timetable: SAMPLE_COURSES, calendar: [] },
    atMs,
    { source: "手机截图", contextTexts: shotLines },
  );
  assert.ok(anchored, "手机截图里的下周当堂测试应按顶部群名匹配课表");
  assert.equal(anchored.matchedTitle, "定量分析方法1班");
  assert.equal(anchored.dueAt, "2026-12-30T05:30:00.000Z");
  assert.match(anchored.enrichedWhat ?? "", /定量分析方法1班/);
});
