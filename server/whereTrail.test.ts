import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { resetHolidaysForTest } from "./goals/cnHolidays";
import { resetRoutinesForTest, routineSayLine, routinesTick, routinesView, type Routine, type RoutineDeps, type RoutineLine } from "./goals/routines";
import { addFix, beenThereToday, learnSpot, metersBetween, noteTrail, resetTrailForTest, trailContextLine, trailLine, trailSayLine, trailSince, visitsAt, visitWordsThisWeek, withVisitDays, type Stay } from "./whereTrail";

const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+08:00`);
const HOME = { lat: 20.0, lon: 120.0, place: "青石区云杉路" };
const GYM = { lat: 20.01, lon: 120.0, place: "青石区枫叶街" };
const OFFICE = { lat: 20.03, lon: 120.0, place: "青石区松柏大道8号" };
const tmp = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-trail-")), name);
const fix = (where: { lat: number; lon: number; place?: string }, when: number, accuracyM = 15) => ({ ...where, atMs: when, accuracyM });
const stay = (where: { lat: number; lon: number; place?: string }, from: number, left?: number): Stay => ({ ...where, from, last: from, ...(left ? { left } : {}) });
const own = (when: number, text: string): RoutineLine => ({ at: when, text: `我（主人自己）：${text}`, source: "聊天", own: true });

function gymWeeks(weekdays: number[], weeks = 3, say = "我去健身了") {
  const stays: Stay[] = [];
  const lines: RoutineLine[] = [];
  for (let w = 0; w < weeks; w++) for (const d of weekdays) {
    const day = at("2026-03-02", "00:00") + (w * 7 + ((d + 6) % 7)) * 86_400_000;
    const t = (h: number, m: number) => day + (h * 60 + m) * 60_000;
    stays.push(stay(HOME, t(7, 0), t(19, 5)), stay(GYM, t(19, 20), t(20, 30)));
    lines.push(own(t(19, 0), say));
  }
  return { stays, lines };
}

test("🧭 定位连成停留：近的并一处，远的另起；太不准的和倒着来的不要", () => {
  let s = addFix([], fix(HOME, at("2026-03-02", "08:00")));
  s = addFix(s, fix({ lat: 20.0005, lon: 120.0 }, at("2026-03-02", "08:30")));
  assert.equal(s.length, 1);
  assert.equal(s[0].last, at("2026-03-02", "08:30"));
  s = addFix(s, fix(GYM, at("2026-03-02", "09:00")));
  assert.equal(s.length, 2);
  assert.equal(s[0].left, at("2026-03-02", "09:00"));
  assert.equal(s[1].left, undefined);
  assert.equal(addFix(s, fix(HOME, at("2026-03-02", "08:10"))).length, 2);
  assert.equal(addFix(s, fix(HOME, at("2026-03-02", "09:30"), 900)).length, 2);
  assert.ok(Math.abs(metersBetween(HOME, GYM) - 1112) < 5);
});

test("🧭 认健身房：说完紧接着待的地方，不是说话时在的家", () => {
  const { stays, lines } = gymWeeks([1, 3, 5]);
  const spot = learnSpot(stays, lines, ["健身"], at("2026-03-22", "12:00"));
  assert.ok(spot);
  assert.ok(metersBetween(spot, GYM) < 10);
});

test("🧭 只说过一天不认；他一天到晚待着的地方不认；一路经过的不认", () => {
  const now = at("2026-03-22", "12:00");
  const one = gymWeeks([1], 1);
  assert.equal(learnSpot(one.stays, one.lines, ["健身"], now), null);
  const office: Stay[] = [];
  const lines: RoutineLine[] = [];
  for (let d = 2; d <= 13; d++) {
    const day = String(d).padStart(2, "0");
    office.push(stay(OFFICE, at(`2026-03-${day}`, "18:50"), at(`2026-03-${day}`, "23:50")));
    lines.push(own(at(`2026-03-${day}`, "19:00"), "去健身了"));
  }
  assert.equal(learnSpot(office, lines, ["健身"], now), null);
  const passing = [1, 2, 3].map((i) => stay(GYM, at(`2026-03-0${i + 1}`, "19:10"), at(`2026-03-0${i + 1}`, "19:25")));
  const said = [1, 2, 3].map((i) => own(at(`2026-03-0${i + 1}`, "19:00"), "去健身了"));
  assert.equal(learnSpot(passing, said, ["健身"], now), null);
});

test("🧭 周四多去一次只记一笔；连着两周的周四才算进星期", () => {
  const thu = (d: string) => at(d, "19:20");
  assert.deepEqual(withVisitDays([1, 3, 5], [thu("2026-03-05")]), [1, 3, 5]);
  assert.deepEqual(withVisitDays([1, 3, 5], [thu("2026-03-05"), thu("2026-03-12")]), [1, 3, 4, 5]);
  assert.deepEqual(withVisitDays([1, 3, 5], [at("2026-03-05", "10:00"), at("2026-03-05", "19:00")]), [1, 3, 5]);
});

test("🧭 今天去过：刚到也算、路过不算、昨天的不算、很久没报的不算", () => {
  const spot = { ...GYM, days: 3 };
  const now = at("2026-03-05", "19:30");
  assert.equal(beenThereToday(spot, [stay(GYM, at("2026-03-05", "19:25"))], now), true);
  assert.equal(beenThereToday(spot, [stay(GYM, at("2026-03-05", "10:00"), at("2026-03-05", "11:00"))], now), true);
  assert.equal(beenThereToday(spot, [stay(GYM, at("2026-03-05", "10:00"), at("2026-03-05", "10:05"))], now), false);
  assert.equal(beenThereToday(spot, [stay(GYM, at("2026-03-04", "19:00"), at("2026-03-04", "20:00"))], now), false);
  assert.equal(beenThereToday(spot, [stay(GYM, at("2026-03-05", "08:00"))], now), false);
  assert.deepEqual(visitsAt(spot, [stay(GYM, at("2026-03-05", "10:00"), at("2026-03-05", "11:00")), stay(GYM, at("2026-03-05", "15:00"), at("2026-03-05", "16:00"))], now), [at("2026-03-05", "10:00")]);
  assert.equal(visitWordsThisWeek(spot, [stay(GYM, at("2026-03-02", "19:00"), at("2026-03-02", "20:00")), stay(GYM, at("2026-03-05", "19:00"), at("2026-03-05", "20:00")), stay(GYM, at("2026-02-23", "19:00"), at("2026-02-23", "20:00"))], at("2026-03-06", "10:00")), "周一、周四");
});

test("🧭 回话那一行：只有地名、没有坐标和门牌；路过的不带；最多三处；太旧就不说", () => {
  const now = at("2026-03-05", "12:00");
  const stays: Stay[] = [
    stay({ lat: 20.5, lon: 120.5, place: "昨晚的地方" }, at("2026-03-04", "20:00"), at("2026-03-05", "01:00")),
    stay(HOME, at("2026-03-05", "01:00"), at("2026-03-05", "08:00")),
    stay({ lat: 20.2, lon: 120.2, place: "路过的地方" }, at("2026-03-05", "08:00"), at("2026-03-05", "08:15")),
    stay(OFFICE, at("2026-03-05", "08:30")),
  ];
  stays[3].last = at("2026-03-05", "11:48");
  const line = trailLine(stays, now);
  assert.equal(line, "01:00–08:00 青石区云杉路；08:30 起在 青石区松柏大道（手机最后一次报是 12 分钟前）");
  assert.ok(!/\d{2}\.\d/.test(line));
  assert.equal(trailLine(stays, at("2026-03-06", "12:00")), "");
  assert.equal(trailLine([], now), "");
  assert.equal(trailLine([stay({ lat: 20, lon: 120 }, at("2026-03-05", "11:00"))], now), "");
  const label = trailLine([stay(GYM, at("2026-03-05", "11:30"))], now, [{ spot: { ...GYM, days: 3 }, what: "去健身" }]);
  assert.ok(label.includes("青石区枫叶街（他常在这儿健身）"), label);
});

test("🧭 存盘：隐私模式不记、开关关了不记；说「清掉我的行踪」全删；问去过哪照实答", () => {
  const file = tmp("where-trail.json");
  resetTrailForTest(file);
  const now = at("2026-03-05", "12:00");
  noteTrail(fix(HOME, at("2026-03-05", "08:00")), now);
  noteTrail(fix(GYM, at("2026-03-05", "09:00")), now);
  noteTrail(fix(OFFICE, at("2026-03-05", "11:00")), now);
  resetTrailForTest(file);
  assert.equal(trailSince(0).length, 3);
  assert.ok(trailContextLine([], now).includes("青石区松柏大道"));
  process.env.PARTITA_TRAIL_IN_REPLY = "0";
  assert.equal(trailContextLine([], now), "");
  delete process.env.PARTITA_TRAIL_IN_REPLY;
  process.env.PARTITA_TRAIL = "0";
  noteTrail(fix(HOME, at("2026-03-05", "11:30")), now);
  delete process.env.PARTITA_TRAIL;
  assert.equal(trailSince(0).length, 3);
  const asked = trailSayLine("我今天去过哪", [], now);
  assert.ok(asked.includes("青石区云杉路") && asked.includes("青石区枫叶街"), asked);
  assert.equal(trailSayLine("他今天去哪了", [], now), "");
  const named = trailSince(0).length;
  assert.equal(named, 3);
  const noName = tmp("where-trail.json");
  resetTrailForTest(noName);
  noteTrail({ lat: 20, lon: 120, atMs: at("2026-03-05", "08:00") }, now);
  noteTrail({ lat: 20.01, lon: 120, atMs: at("2026-03-05", "10:00") }, now);
  const blank = trailSayLine("我今天去过哪", [], now);
  assert.ok(blank.includes("2 个地方") && blank.includes("没换出地名"), blank);
  resetTrailForTest(file);
  assert.equal(trailSayLine("今晚吃什么", [], now), "");
  assert.ok(trailSayLine("把我的行踪清掉吧", [], now).includes("全删"));
  assert.equal(trailSince(0).length, 0);
  resetTrailForTest(file);
  assert.equal(trailSince(0).length, 0);
});

test("🧭 老数据过 30 天自己没了", () => {
  resetTrailForTest(tmp("where-trail.json"));
  noteTrail(fix(HOME, at("2026-01-01", "08:00")), at("2026-01-01", "08:00"));
  noteTrail(fix(GYM, at("2026-01-01", "09:00")), at("2026-01-01", "09:00"));
  noteTrail(fix(OFFICE, at("2026-03-05", "09:00")), at("2026-03-05", "09:00"));
  const left = trailSince(0);
  assert.equal(left[left.length - 1].place, OFFICE.place);
  assert.ok(left.every((s) => (s.left ?? s.last) > at("2026-02-01", "00:00")), JSON.stringify(left.map((s) => s.place)));
});

const gymHabit = (over: Partial<Routine> = {}): Routine => ({ id: "g1", kind: "习惯", what: "健身", need: "去健身", time: "19:00", days: [1, 3, 5], leadMin: 10, quote: "我去健身了", source: "他自己说的", keywords: ["健身"], seenAt: 0, ...over });
function seed(r: Routine[], now: number, recountDay?: string): void {
  const file = tmp("routines.json");
  fs.writeFileSync(file, JSON.stringify({ routines: r, toldAt: now, habitAt: now, recountDay: recountDay ?? new Date(now + 8 * 3600_000).toISOString().slice(0, 10), said: {} }));
  resetRoutinesForTest(file);
  resetHolidaysForTest(tmp("cn-holidays.json"));
}
function deps(lines: RoutineLine[], stays: Stay[]) {
  const said: string[] = [];
  const d: RoutineDeps = {
    judge: async () => { throw new Error("这里不该调模型"); },
    facts: () => [], lines: (since) => lines.filter((l) => l.at > since), todos: () => [], record: () => {},
    notify: (t) => { said.push(t); return true; },
    stays: (since) => stays.filter((s) => (s.left ?? Date.now()) > since),
  };
  return { said, d };
}

test("🏋 今天已经在健身房了就不提醒；不接定位时跟以前一样提醒", async () => {
  const now = at("2026-03-23", "18:55");
  seed([gymHabit({ spot: { ...GYM, days: 3 } })], now);
  const inGym = deps([], [stay(GYM, at("2026-03-23", "18:40"))]);
  await routinesTick(inGym.d, now);
  assert.deepEqual(inGym.said, []);
  seed([gymHabit({ spot: { ...GYM, days: 3 } })], now);
  const atHome = deps([], [stay(HOME, at("2026-03-23", "07:00"))]);
  await routinesTick(atHome.d, now);
  assert.equal(atHome.said.length, 1);
  seed([gymHabit()], now);
  const noPhone = deps([], []);
  delete noPhone.d.stays;
  await routinesTick(noPhone.d, now);
  assert.equal(noPhone.said.length, 1);
});

test("🏋 每天重数：认出地点；周四只去一次不多提醒；连着两周周四才加", async () => {
  const { stays, lines } = gymWeeks([1, 3, 5]);
  const thu = (d: string) => stay(GYM, at(d, "19:20"), at(d, "20:30"));
  const fri = at("2026-03-13", "08:00");
  seed([gymHabit()], fri, "2026-03-12");
  const once = deps(lines, [...stays, thu("2026-03-12")]);
  await routinesTick(once.d, fri);
  const view = routinesView()[0];
  assert.equal(view.days, "周一、周三、周五");
  const twice = at("2026-03-20", "08:00");
  seed([gymHabit()], twice, "2026-03-19");
  await routinesTick(deps(lines, [...stays, thu("2026-03-12"), thu("2026-03-19")]).d, twice);
  assert.equal(routinesView()[0].days, "周一、周三、周四、周五");
});

test("🏋 不在微信说了，但定位看他还在去：习惯不算淡掉；也不去了才淡掉", async () => {
  const { stays } = gymWeeks([1, 3, 5]);
  const now = at("2026-03-22", "08:00");
  seed([gymHabit({ spot: { ...GYM, days: 3 } })], now, "2026-03-21");
  await routinesTick(deps([], stays).d, now);
  assert.equal(routinesView().length, 1);
  seed([gymHabit({ spot: { ...GYM, days: 3 } })], now, "2026-03-21");
  await routinesTick(deps([], []).d, now);
  assert.equal(routinesView().length, 0);
});

test("🏋 问「这周去健身了吗」：有定位照定位答，没认出地点不答", () => {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms + 8 * 3600_000).toISOString();
  resetTrailForTest(tmp("where-trail.json"));
  const when = now - 3 * 3600_000;
  noteTrail(fix(GYM, when), now);
  noteTrail(fix(HOME, when + 3600_000), now);
  seed([gymHabit({ spot: { ...GYM, days: 3 } })], now);
  const line = routineSayLine("这周去健身了吗");
  assert.ok(line.includes("手机定位记的这周") && line.includes(`周${"日一二三四五六"[new Date(iso(when)).getUTCDay()]}`), line);
  seed([gymHabit()], now);
  assert.ok(!routineSayLine("这周去健身了吗").includes("手机定位"));
  resetTrailForTest(tmp("where-trail.json"));
});
