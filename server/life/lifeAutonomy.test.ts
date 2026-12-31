import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LIFE_AUTONOMY_PREFS,
  detectScheduleConflicts,
  emptyLifeRuntimeState,
  evaluateLifeAutonomy,
  extractSubscriptionAlerts,
  extractTripPrepHints,
  extractUpcomingSocialMilestones,
  isCompetingScheduleTodo,
  type LifeAutonomySignals,
} from "./lifeAutonomy";

const TZ = "Asia/Shanghai";
const atTime = (ymdHm: string) => Date.parse(`${ymdHm}:00+08:00`);

function baseSignals(overrides: Partial<LifeAutonomySignals> = {}): LifeAutonomySignals {
  return {
    now: atTime("2026-12-22T20:00"),
    tz: TZ,
    privacyOn: false,
    busyOrQuiet: false,
    sleeping: false,
    homeState: "at_home",
    awayMinutes: 0,
    weather: {
      tempC: 8,
      lowC: 3,
      highC: 12,
      code: "cloudy",
      label: "阴",
      tomorrowCode: "rain",
      tomorrowLabel: "中雨",
      tomorrowLowC: 1,
      tomorrowHighC: 5,
      tomorrowRainProbPct: 80,
      updatedAt: atTime("2026-12-22T19:50"),
    },
    readyParcelsCount: 0,
    readyParcelsPreview: [],
    activeHomeDevices: [],
    lastSleepMin: 450,
    stressLevel: "normal",
    hrAbovePersonalHigh: false,
    wristTempElevated: false,
    phoneBatteryPct: 75,
    watchBatteryPct: 68,
    chargingAtDesk: false,
    wishes: [],
    recurring: [],
    socialMilestones: [],
    ...overrides,
  };
}

test("generates cultural festival + tomorrow rain/temp-drop shift cards and respects priority", () => {
  const res = evaluateLifeAutonomy(
    baseSignals(),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(atTime("2026-12-22T20:00")),
  );
  assert.equal(res.todayFestival?.id, "winter_solstice");
  assert.ok(res.cards.some((c) => c.domain === "culturalFestivals" && /冬至/.test(c.title)));
  assert.ok(res.cards.some((c) => c.domain === "weatherCare" && /降 7°C/.test(c.title)));
  assert.equal(res.eligibleNudge?.domain, "weatherCare", "weather shift outranks festival card for evening nudge");
});

test("away-from-home device check emits confirmable smarthome_off card without auto-cutting power", () => {
  const res = evaluateLifeAutonomy(
    baseSignals({
      homeState: "away",
      awayMinutes: 12,
      activeHomeDevices: [{ deviceKey: "lamp_desk", alias: "书桌台灯", domain: "light" }],
    }),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(atTime("2026-12-22T20:00")),
  );
  const homeCard = res.cards.find((c) => c.domain === "homeSafety");
  assert.ok(homeCard);
  assert.equal(homeCard.action?.kind, "smarthome_off");
  assert.equal(homeCard.action?.targetId, "lamp_desk");
  assert.equal(res.eligibleNudge?.domain, "homeSafety");
});

test("body rhythm detects sleep debt wind-down, elevated vitals, and low battery", () => {
  const res = evaluateLifeAutonomy(
    baseSignals({
      now: atTime("2026-12-22T22:30"),
      lastSleepMin: 320,
      phoneBatteryPct: 18,
    }),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(atTime("2026-12-22T22:30")),
  );
  assert.ok(res.cards.some((c) => c.id.includes("wind_down")));
  assert.ok(res.cards.some((c) => c.id.includes("low_battery")));

  const vital = evaluateLifeAutonomy(
    baseSignals({
      hrAbovePersonalHigh: true,
      wristTempElevated: true,
    }),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(atTime("2026-12-22T20:00")),
  );
  assert.ok(vital.cards.some((c) => c.id.includes("vital_care")));
});

test("guardrails: busy/quiet blocks nudge, daily cap blocks nudge, privacy masks personal domains", () => {
  const busy = evaluateLifeAutonomy(
    baseSignals({ busyOrQuiet: true }),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(atTime("2026-12-22T20:00")),
  );
  assert.equal(busy.eligibleNudge, null);

  const cappedState = { ...emptyLifeRuntimeState(atTime("2026-12-22T20:00")), nudgedToday: 4 };
  const capped = evaluateLifeAutonomy(baseSignals(), DEFAULT_LIFE_AUTONOMY_PREFS, cappedState);
  assert.equal(capped.eligibleNudge, null);

  const priv = evaluateLifeAutonomy(
    baseSignals({
      privacyOn: true,
      readyParcelsCount: 2,
      socialMilestones: [{ id: "m1", label: "明天重要日子", daysUntil: 1, detail: "好友生日" }],
    }),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(atTime("2026-12-22T20:00")),
  );
  assert.ok(!priv.cards.some((c) => c.domain === "socialCare" || c.domain === "errandBundle"));
  assert.ok(priv.cards.some((c) => c.domain === "culturalFestivals"), "public holiday advice still works in privacy mode");
});

test("extractUpcomingSocialMilestones catches birthdays 0..3 days ahead", () => {
  const hits = extractUpcomingSocialMilestones(
    [
      { id: 1, category: "在意的人", content: "好朋友林林的生日是12月24日" },
      { id: 2, category: "在意的人", content: "同学小周生日是3月10日" },
    ],
    atTime("2026-12-22T12:00"),
    TZ,
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].daysUntil, 2);
  assert.match(hits[0].detail, /12月24日/);
});

test("Muse-grade domains: scheduleConflicts detects overlap & tight commute, tripPrep drives pre-sale/packing/depart, subscriptionGuard catches auto-renewal", () => {
  const now = atTime("2026-12-22T10:00");
  const conflicts = detectScheduleConflicts(
    [
      { id: "c1", title: "专业课", startMs: atTime("2026-12-22T14:00"), endMs: atTime("2026-12-22T15:30"), location: "教学楼A201", source: "timetable" },
      { id: "c2", title: "课题组汇报", startMs: atTime("2026-12-22T14:30"), endMs: atTime("2026-12-22T16:00"), location: "实验楼B302", source: "calendar" },
    ],
    now,
    TZ,
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].kind, "overlap");

  const tripHints = extractTripPrepHints(
    [
      {
        id: "sw_1",
        kind: "ticket_sale",
        title: "12月24日回家车票",
        rawText: "盯车票",
        state: "fulfilled",
        createdAt: now - 86_400_000,
        updatedAt: now,
        ticket: {
          category: "train_12306",
          label: "12月24日回家车票",
          travelDateMs: atTime("2026-12-24T09:00"),
          firedStages: [],
          confirmedTrip: { at: atTime("2026-12-24T09:00"), summary: "G1234 杭州东→家", carrierCode: "G1234", source: "手机短信" },
        },
        alerts: [],
      },
    ],
    now,
  );
  assert.equal(tripHints.length, 1);
  assert.equal(tripHints[0].stage, "packing");

  const subs = extractSubscriptionAlerts(
    [
      { at: now - 3_600_000, text: "【某云盘】您的连续包月VIP将于明日自动续费扣款30元", source: "手机短信" },
      { at: now - 1_800_000, text: "【某视频】您已取消自动续费，不会继续扣费", source: "手机短信" },
    ],
    now,
  );
  assert.equal(subs.length, 1);
  assert.equal(subs[0].service, "某云盘");

  const res = evaluateLifeAutonomy(
    baseSignals({
      now,
      scheduleBlocks: [
        { id: "c1", title: "专业课", startMs: atTime("2026-12-22T14:00"), endMs: atTime("2026-12-22T15:30"), source: "timetable" },
        { id: "c2", title: "课题组汇报", startMs: atTime("2026-12-22T14:30"), endMs: atTime("2026-12-22T16:00"), source: "calendar" },
      ],
      tripHints,
      subscriptionAlerts: subs,
    }),
    DEFAULT_LIFE_AUTONOMY_PREFS,
    emptyLifeRuntimeState(now),
  );
  assert.ok(res.cards.some((c) => c.domain === "scheduleConflicts"));
  assert.ok(res.cards.some((c) => c.domain === "tripPrep"));
  assert.ok(res.cards.some((c) => c.domain === "subscriptionGuard"));
});

test("scheduleConflicts ignores in-class activities of the same course (class suffix, originNote link, same classroom, reordered title) while keeping genuine conflicts", () => {
  const now = atTime("2026-12-29T10:00");

  // 1. Course with section suffix ("1班") vs in-class group presentation todo at class start
  assert.deepEqual(
    detectScheduleConflicts(
      [
        { id: "tt:1", title: "公共政策导论1班", startMs: atTime("2026-12-29T18:30"), endMs: atTime("2026-12-29T20:50"), location: "教A-201", source: "timetable" },
        { id: "todo:1", title: "12.29公共政策导论18组汇报：负责第二章上台，补齐PPT信息", startMs: atTime("2026-12-29T18:30"), endMs: atTime("2026-12-29T19:15"), source: "todo" },
      ],
      now,
      TZ,
    ),
    [],
    "course section suffix + in-class presentation should not be flagged as overlap conflict",
  );

  // 2. Todo title omits course name, but originNote links it to the course chat group
  assert.deepEqual(
    detectScheduleConflicts(
      [
        { id: "tt:2", title: "应用统计学（A班）", startMs: atTime("2026-12-29T14:00"), endMs: atTime("2026-12-29T15:40"), location: "教B-305", source: "timetable" },
        {
          id: "todo:2",
          title: "随堂考核：带电脑完成综述撰写",
          startMs: atTime("2026-12-29T14:00"),
          endMs: atTime("2026-12-29T14:45"),
          originNote: "微信原话（微信群「应用统计学课程群」，叫到你）：本节课进行随堂考核",
          source: "todo",
        },
      ],
      now,
      TZ,
    ),
    [],
    "in-class quiz/assessment linked via originNote to the same course is nested, not conflicting",
  );

  // 3. Same specific classroom + exam/subevent even when title uses shorter subject word
  assert.deepEqual(
    detectScheduleConflicts(
      [
        { id: "tt:3", title: "学术英语读写2班", startMs: atTime("2026-12-29T09:00"), endMs: atTime("2026-12-29T10:40"), location: "B304", source: "timetable" },
        { id: "todo:3", title: "B304 英语期末考试", startMs: atTime("2026-12-29T09:00"), endMs: atTime("2026-12-29T09:45"), location: "B304", source: "todo" },
      ],
      now,
      TZ,
    ),
    [],
    "same classroom exam during the same course slot is not a conflict",
  );

  // 4. Cross-source reordered same-event title (calendar vs todo)
  assert.deepEqual(
    detectScheduleConflicts(
      [
        { id: "cal:1", title: "星图课题组每周例会", startMs: atTime("2026-12-29T16:00"), endMs: atTime("2026-12-29T17:00"), source: "calendar" },
        { id: "todo:4", title: "每周星图课题组例会汇报", startMs: atTime("2026-12-29T16:00"), endMs: atTime("2026-12-29T16:45"), source: "todo" },
      ],
      now,
      TZ,
    ),
    [],
    "reordered same-event across calendar and todo should not be flagged as conflict",
  );

  // 5. Genuine conflict: unrelated exam proctoring/meeting during a course in a different room
  const realConflict = detectScheduleConflicts(
    [
      { id: "tt:5", title: "公共政策导论1班", startMs: atTime("2026-12-29T18:30"), endMs: atTime("2026-12-29T20:50"), location: "教A-201", source: "timetable" },
      { id: "todo:5", title: "学院期末巡考动员会", startMs: atTime("2026-12-29T19:00"), endMs: atTime("2026-12-29T19:45"), location: "实验楼C302", source: "todo" },
    ],
    now,
    TZ,
  );
  assert.equal(realConflict.length, 1);
  assert.equal(realConflict[0].kind, "overlap");

  // 6. Async deadline/notify-only todos vs physical attendance todos
  assert.equal(isCompetingScheduleTodo("18:30前提交实验报告给学委"), false);
  assert.equal(isCompetingScheduleTodo("确定回家车票后告知班长"), false);
  assert.equal(isCompetingScheduleTodo("12.29公共政策导论18组汇报：负责第二章上台"), true);
  assert.equal(isCompetingScheduleTodo("去B311帮忙监考"), true);
  assert.equal(isCompetingScheduleTodo("完成综合作业答题（截止时间：12月28日20:00）"), false);
});

test("homeSafety ignores desk_screen & charging station switches, and subscriptionGuard parses product name after 【品牌】", () => {
  const now = atTime("2026-12-31T10:00");
  const baseSignals = {
    now,
    tz: TZ,
    privacyOn: false,
    busyOrQuiet: false,
    sleeping: false,
    homeState: "away" as const,
    awayMinutes: 18,
    weather: null,
    readyParcelsCount: 0,
    readyParcelsPreview: [],
    activeHomeDevices: [
      { deviceKey: "desk_screen", alias: "桌面副屏", domain: "switch" },
      { deviceKey: "switch.charging_hub", alias: "桌面充电站", domain: "switch" },
    ],
    lastSleepMin: null,
    stressLevel: null,
    hrAbovePersonalHigh: false,
    wristTempElevated: false,
    phoneBatteryPct: null,
    watchBatteryPct: null,
    chargingAtDesk: false,
    wishes: [],
    recurring: [],
    socialMilestones: [],
  };
  const prefs = {
    enabled: true,
    dailyNudgeCap: 5,
    quietStartHour: 23,
    quietEndHour: 7,
    domains: {
      culturalFestivals: false,
      weatherCare: false,
      homeSafety: true,
      errandBundle: false,
      bodyRhythm: false,
      socialCare: false,
      lifeWishlist: false,
      scheduleConflicts: false,
      tripPrep: false,
      subscriptionGuard: true,
      goalPlans: false,
    },
  };
  const runtime = { dayKey: "2026-12-31", nudgedToday: 0, nudgedCardIds: {}, dismissedIds: {}, domainLastNudgeAt: {}, domainDismissStreak: {} };
  const resNoLight = evaluateLifeAutonomy(baseSignals, prefs, runtime);
  assert.equal(resNoLight.cards.some((c) => c.domain === "homeSafety"), false, "仅桌面副屏与充电站开着时不应报离家巡检");

  const resWithLight = evaluateLifeAutonomy(
    { ...baseSignals, activeHomeDevices: [...baseSignals.activeHomeDevices, { deviceKey: "light.living", alias: "客厅吸顶灯", domain: "light" }] },
    prefs,
    runtime,
  );
  const homeCard = resWithLight.cards.find((c) => c.domain === "homeSafety");
  assert.ok(homeCard);
  assert.match(homeCard!.title, /客厅吸顶灯/);
  assert.doesNotMatch(homeCard!.title, /桌面副屏|充电站/);

  const subs = extractSubscriptionAlerts([
    {
      at: now - 3600_000,
      source: "信息",
      text: "信息的通知：10684：【网易】网易UU远程：你的连续包月卡即将到期，系统将于2027-01-05自动扣费24.00元。",
    },
  ], now);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].service, "网易UU远程", "应提取具体产品名而非泛品牌「网易」");
});
