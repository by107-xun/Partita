import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { holidayOf, parseHolidayFile, refreshHolidays, resetHolidaysForTest, yearsToFetch } from "./cnHolidays";
import { countHabit, habitCandidates, resetRoutinesForTest, routineDue, routineLine, routineSayLine, routinesTick, runsToday, type Routine, type RoutineDeps, type RoutineLine } from "./routines";

const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+08:00`);
const tmp = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-holiday-")), name);
const freshCalendar = () => resetHolidaysForTest(tmp("cn-holidays.json"));
const school = (over: Partial<Routine> = {}): Routine => ({ id: "r1", kind: "安排", what: "孩子放学", need: "接孩子", time: "16:00", days: [1, 2, 3, 4, 5], leadMin: 30, quote: "下午四点放学", source: "群", keywords: ["放学", "接孩子"], seenAt: 0, ...over });
const gym = (days: number[]): Routine => school({ id: "g1", kind: "习惯", what: "健身", need: "去健身", time: "19:00", days, leadMin: 10, keywords: ["健身"] });
const own = (when: number, text: string): RoutineLine => ({ at: when, text: `我（主人自己）：${text}`, source: "聊天", own: true });
const weekly = (weekdays: number[], text: string, weeks = 4, hhmm = "19:00"): RoutineLine[] => {
  const out: RoutineLine[] = [];
  for (let w = 0; w < weeks; w++) for (const d of weekdays) out.push(own(at("2026-03-02", hhmm) + (w * 7 + ((d + 6) % 7)) * 86_400_000, text));
  return out;
};

test("📅 2026 放假调休和国务院通知一致：放假、补班、平常日子", () => {
  freshCalendar();
  assert.deepEqual(holidayOf("2026-10-01"), { kind: "休", name: "国庆节" });
  assert.deepEqual(holidayOf("2026-10-07"), { kind: "休", name: "国庆节" });
  assert.deepEqual(holidayOf("2026-10-10"), { kind: "班", name: "国庆节" });
  assert.deepEqual(holidayOf("2026-02-14"), { kind: "班", name: "春节" });
  assert.deepEqual(holidayOf("2026-02-23"), { kind: "休", name: "春节" });
  assert.equal(holidayOf("2026-11-04"), null);
  assert.equal(holidayOf("2031-10-01"), null);
});

test("📅 下载的那份：有一条不对或者还没发布，整份不用", () => {
  const day = (date: string, isOffDay = true, name = "春节") => ({ name, date, isOffDay });
  const good = Array.from({ length: 16 }, (_, i) => day(`2027-02-${String(i + 1).padStart(2, "0")}`)).concat(day("2027-10-01", true, "国庆节"), day("2027-10-09", false, "国庆节"));
  assert.equal(Object.keys(parseHolidayFile(JSON.stringify({ days: good }), 2027) ?? {}).length, 18);
  assert.equal(parseHolidayFile(JSON.stringify({ days: good }), 2027)?.["2027-10-09"].kind, "班");
  assert.equal(parseHolidayFile(JSON.stringify({ days: [] }), 2027), null);
  assert.equal(parseHolidayFile("<html>not json", 2027), null);
  assert.equal(parseHolidayFile(JSON.stringify({ days: good }), 2028), null);
  assert.equal(parseHolidayFile(JSON.stringify({ days: [...good, day("2027-13-40")] }), 2027), null);
  assert.equal(parseHolidayFile(JSON.stringify({ days: [...good, day("2027-02-30")] }), 2027), null);
  assert.equal(parseHolidayFile(JSON.stringify({ days: [...good, { name: "春节", date: "2027-03-01", isOffDay: "true" }] }), 2027), null);
  assert.equal(parseHolidayFile(JSON.stringify({ days: [...good, day("2027-03-01", true, "<script>")] }), 2027), null);
  assert.equal(parseHolidayFile(" ".repeat(70_000), 2027), null);
});

test("📅 该问哪年：今年有就不问；十月起才问明年", () => {
  const has2026 = (y: string) => y === "2026";
  assert.deepEqual(yearsToFetch(at("2026-05-01", "12:00"), has2026), []);
  assert.deepEqual(yearsToFetch(at("2026-11-04", "12:00"), has2026), [2027]);
  assert.deepEqual(yearsToFetch(at("2027-01-05", "12:00"), has2026), [2027]);
});

test("📅 取到就存下来，换个进程还在；取不到不要紧，半天内不再问", async () => {
  const file = tmp("cn-holidays.json");
  resetHolidaysForTest(file);
  const days = Array.from({ length: 16 }, (_, i) => ({ name: "春节", date: `2027-02-${String(i + 1).padStart(2, "0")}`, isOffDay: true })).concat({ name: "国庆节", date: "2027-10-01", isOffDay: true });
  let asks = 0;
  const failing = async () => { asks++; throw new Error("断网"); };
  await refreshHolidays(at("2026-11-04", "12:00"), failing);
  await refreshHolidays(at("2026-11-04", "13:00"), failing);
  assert.equal(asks, 1);
  assert.equal(holidayOf("2027-10-01"), null);
  await refreshHolidays(at("2026-11-05", "12:00"), async (y) => { asks++; assert.equal(y, 2027); return JSON.stringify({ days }); });
  assert.equal(asks, 2);
  resetHolidaysForTest(file);
  assert.deepEqual(holidayOf("2027-10-01"), { kind: "休", name: "国庆节" });
  await refreshHolidays(at("2026-11-07", "12:00"), async () => { asks++; return ""; });
  assert.equal(asks, 2);
});

test("📅 上学放学：放假不提，补班的周末要提；每天健身放假照常", () => {
  freshCalendar();
  const r = school();
  assert.equal(runsToday(r, at("2026-10-01", "15:40")), "放假");
  assert.equal(routineDue(r, at("2026-10-01", "15:40")), false);
  assert.equal(runsToday(r, at("2026-10-10", "15:40")), "调休");
  assert.equal(routineDue(r, at("2026-10-10", "15:40")), true);
  assert.equal(runsToday(r, at("2026-10-17", "15:40")), "不是今天");
  assert.equal(runsToday(r, at("2026-11-04", "15:40")), "照常");
  const daily = gym([0, 1, 2, 3, 4, 5, 6]);
  assert.equal(runsToday(daily, at("2026-10-01", "18:55")), "照常");
  assert.equal(routineDue(daily, at("2026-10-01", "18:55")), true);
  const threeDays = gym([1, 3, 5]);
  assert.equal(runsToday(threeDays, at("2026-05-01", "18:55")), "照常");
  assert.equal(runsToday(threeDays, at("2026-10-10", "18:55")), "不是今天");
  assert.equal(runsToday(gym([1, 2, 3, 4, 5]), at("2026-10-01", "18:55")), "放假");
});

test("📅 话：补班那天说清楚为什么周六也提醒", () => {
  assert.equal(routineLine(school(), "16:00", true), "今天调休，孩子放学 16:00，要接孩子吗？");
  assert.equal(routineLine(school()), "孩子放学 16:00，今天要接孩子吗？");
  assert.equal(routineLine(gym([1, 2, 3, 4, 5]), "19:00", true), "今天调休，这个点你常去健身（19:00），差不多了");
});

test("📅 不知道这一年的安排：按星期走，宁可多提醒", () => {
  freshCalendar();
  const r = school();
  assert.equal(runsToday(r, at("2031-10-01", "15:40")), "照常");
  assert.equal(runsToday(r, at("2031-10-04", "15:40")), "不是今天");
});

test("🏋 不只家长：一三五去健身就是一三五，不是周一到周五", () => {
  freshCalendar();
  assert.deepEqual(countHabit(weekly([1, 3, 5], "我去健身了"), ["健身"])?.weekdays, [1, 3, 5]);
  assert.deepEqual(countHabit(weekly([1, 2, 3, 4, 5], "我去健身了"), ["健身"])?.weekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(countHabit(weekly([0, 1, 2, 3, 4, 5, 6], "去健身了"), ["健身"])?.weekdays, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(countHabit(weekly([0, 6], "去健身房了", 4, "10:00"), ["健身"])?.weekdays, [0, 6]);
  assert.deepEqual(countHabit(weekly([1, 2, 4, 5], "去健身了"), ["健身"])?.weekdays, [1, 2, 4, 5]);
  const stray = [...weekly([1, 3, 5], "去健身了"), own(at("2026-03-03", "19:00"), "去健身了"), own(at("2026-03-12", "19:00"), "去健身了")];
  assert.deepEqual(countHabit(stray, ["健身"])?.weekdays, [1, 3, 5]);
});

test("🏋 数据少时五天班不会被算窄：两周见过四个工作日就够", () => {
  freshCalendar();
  const lines = ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-16", "2026-03-19", "2026-03-20"].map((d) => own(at(d, "17:30"), "上班车了"));
  assert.deepEqual(countHabit(lines, ["班车"])?.weekdays, [1, 2, 3, 4, 5]);
});

test("🏋 补班的周六算工作日，不会多出一个「周六也这样」", () => {
  freshCalendar();
  const base = weekly([1, 2, 3, 4, 5], "上班车了", 4, "17:30");
  const c = countHabit([...base, own(at("2026-02-28", "17:30"), "上班车了")], ["班车"]);
  assert.deepEqual(c?.weekdays, [1, 2, 3, 4, 5]);
});

test("🏋 事后才说的不当开始的钟点：「健身完了」不会让它练完才提醒", () => {
  freshCalendar();
  assert.equal(countHabit(weekly([1, 3, 5], "健身完了，累死"), ["健身"]), null);
  assert.equal(countHabit(weekly([1, 3, 5], "刚健身，腿软"), ["健身"]), null);
  const both = [...weekly([1, 3, 5], "我去健身了"), ...weekly([1, 3, 5], "健身完了", 4, "20:30")];
  const c = countHabit(both, ["健身"]);
  assert.equal(c?.time.slice(0, 2), "19");
});

test("🏋 候选不留半截词：「身了」不是词", () => {
  freshCalendar();
  const words = habitCandidates(weekly([1, 3, 5], "我去健身了")).map((c) => c.word);
  assert.ok(words.includes("健身"), words.join());
  assert.ok(!words.includes("身了"), words.join());
});

function tickFixture(lines: RoutineLine[]) {
  const said: string[] = [];
  const deps: RoutineDeps = {
    judge: async () => { throw new Error("这里不该调模型"); },
    facts: () => [],
    lines: (since) => lines.filter((l) => l.at > since),
    todos: () => [],
    record: () => {},
    notify: (t) => { said.push(t); return true; },
  };
  return { said, deps };
}
function seed(routines: Routine[], now: number): void {
  const file = tmp("routines.json");
  fs.writeFileSync(file, JSON.stringify({ routines, toldAt: now, habitAt: now, recountDay: new Date(now + 8 * 3600_000).toISOString().slice(0, 10), said: {} }));
  resetRoutinesForTest(file);
}

test("📅 走一趟：国庆不提接孩子，也不害得每天健身不提", async () => {
  freshCalendar();
  const now = at("2026-10-01", "15:40");
  seed([school(), gym([0, 1, 2, 3, 4, 5, 6])], now);
  const { said, deps } = tickFixture([]);
  await routinesTick(deps, now);
  assert.deepEqual(said, []);
  await routinesTick(deps, at("2026-10-01", "18:55"));
  assert.deepEqual(said, ["这个点你常去健身（19:00），差不多了"]);
});

test("📅 走一趟：补班的周六提醒接孩子，并说明是调休", async () => {
  freshCalendar();
  const now = at("2026-10-10", "15:40");
  seed([school()], now);
  const { said, deps } = tickFixture([]);
  await routinesTick(deps, now);
  assert.deepEqual(said, ["今天调休，孩子放学 16:00，要接孩子吗？"]);
});

test("📅 走一趟：假期里老师明说今天改了钟点（补课）→ 听老师的", async () => {
  freshCalendar();
  const now = at("2026-10-02", "14:10");
  seed([school()], now);
  const { said, deps } = tickFixture([{ at: at("2026-10-01", "20:00"), text: "老师：明天放学时间改到两点半", source: "群", own: false }]);
  await routinesTick(deps, now);
  assert.deepEqual(said, ["孩子放学 14:30，今天要接孩子吗？"]);
});

test("📅 走一趟：补班那天老师说不上课 → 不提", async () => {
  freshCalendar();
  const now = at("2026-10-10", "15:40");
  seed([school()], now);
  const { said, deps } = tickFixture([{ at: at("2026-10-09", "18:00"), text: "老师：明天学校放假，不上课", source: "群", own: false }]);
  await routinesTick(deps, now);
  assert.deepEqual(said, []);
});

test("📅 问几点放学碰上放假：告诉模型今天没有这件事", () => {
  freshCalendar();
  const now = Date.now();
  seed([school()], now);
  const line = routineSayLine("孩子几点放学来着");
  assert.ok(line.includes("16:00"), line);
  const today = holidayOf(new Date(now + 8 * 3600_000).toISOString().slice(0, 10));
  assert.equal(line.includes("放假"), today?.kind === "休");
});
