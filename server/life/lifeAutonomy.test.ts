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
