import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { notePhoneContact, resetTrailForTest, stillThere, type Stay } from "../whereTrail";
import { resetHolidaysForTest } from "./cnHolidays";
import { resetRoutinesForTest, routinePlans, type Routine } from "./routines";
import { pcUsableForWeather } from "../whereNow";
import { cellOf, validAdcode, whereForWeather, firstRain, homeOf, planWindow, rainPhrase, rainWords, rainyHours, resetUmbrellaForTest, stillHome, umbrellaLine, umbrellaSayLine, umbrellaTick, usualLeave, type HourRain } from "./umbrella";

const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+08:00`);
const tmp = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-umbrella-")), name);
const HOME = { lat: 30.0, lon: 110.0 };
const OFFICE = { lat: 30.03, lon: 110.0 };
const stay = (w: { lat: number; lon: number }, from: number, left?: number): Stay => ({ ...w, from, last: from, ...(left ? { left } : {}) });
const pad = (n: number) => String(n).padStart(2, "0");

function weekdays(weeks = 3, leave = "08:30"): Stay[] {
  const out: Stay[] = [];
  for (let w = 0; w < weeks; w++) for (let d = 0; d < 5; d++) {
    const day = new Date(Date.UTC(2026, 2, 2 + w * 7 + d));
    const iso = day.toISOString().slice(0, 10);
    const next = new Date(day.getTime() + 86_400_000).toISOString().slice(0, 10);
    out.push(stay(OFFICE, at(iso, "09:00"), at(iso, "18:30")));
    out.push(stay(HOME, at(iso, "19:00"), at(next, leave)));
  }
  return out;
}
const RAIN_15: HourRain[] = [{ at: at("2026-03-23", "15:00"), weather: "小雨" }];

test("☂ 预报：只留下雨下雪的小时；看这段时间最早什么时候下", () => {
  const hours = rainyHours({ result: { forecast_hours: [{ infos: [
    { hour: "2026-03-23 14:00:00", info: { weather: "阴" } },
    { hour: "2026-03-23 15:00:00", info: { weather: "小雨" } },
    { hour: "2026-03-23 16:00:00", info: { weather: "中雨" } },
    { hour: "2026-03-23 17:00:00", info: { weather: "雨夹雪" } },
  ] }] } });
  assert.deepEqual(hours.map((h) => h.weather), ["小雨", "中雨", "雨夹雪"]);
  assert.equal(firstRain(hours, at("2026-03-23", "09:00"), at("2026-03-23", "14:00")), null);
  assert.equal(firstRain(hours, at("2026-03-23", "09:00"), at("2026-03-23", "19:00"))?.weather, "小雨");
  assert.equal(firstRain(hours, at("2026-03-23", "15:30"), at("2026-03-23", "19:00"))?.weather, "小雨");
  assert.deepEqual(rainyHours({ result: {} }), []);
  assert.deepEqual(rainyHours({}), []);
});

test("☂ 话：正在下优先；将来的说几点", () => {
  const now = at("2026-03-23", "08:00");
  assert.equal(rainWords("中雨", RAIN_15[0], now), "外面正在下中雨");
  assert.equal(rainWords("阴", RAIN_15[0], now), "15 点前后有小雨");
  assert.equal(rainWords("阴", null, now), "");
  assert.equal(rainWords("阴", { at: at("2026-03-24", "07:00"), weather: "小雨" }, at("2026-03-23", "22:00")), "明天 7 点前后有小雨");
});

test("☂ 摸规律：过夜最多的是家；工作日几点走是数出来的；不够、太散都算不知道", () => {
  const now = at("2026-03-23", "08:00");
  const stays = weekdays();
  assert.deepEqual(homeOf(stays, now), HOME);
  assert.equal(usualLeave(stays, now), 8 * 60 + 30);
  assert.equal(usualLeave(weekdays(1).slice(0, 6), now), null);
  assert.equal(usualLeave(stays, at("2026-03-22", "08:00")), null);
  const messy = weekdays().map((s, i) => (s.left && metersBetween0(s, HOME) ? { ...s, left: s.from + (10 + (i * 37) % 300) * 60_000 + 12 * 3600_000 } : s));
  assert.equal(usualLeave(messy, now), null);
});
const metersBetween0 = (a: { lat: number }, b: { lat: number }) => a.lat === b.lat;

test("☂ 还在不在家：睡一晚不报位置也算在家（手机还在联系）；手机也没消息才算不知道", () => {
  const now = at("2026-03-23", "08:00");
  const stays = weekdays();
  const night = [...stays, stay(HOME, at("2026-03-22", "19:00"))];
  assert.equal(stillHome(night, now, now - 10 * 60_000), true);
  assert.equal(stillHome(night, now, 0), null);
  assert.equal(stillHome(night, now, now - 2 * 3600_000), null);
  assert.equal(stillHome([...stays, stay(OFFICE, at("2026-03-23", "07:50"))], now, now), false);
  assert.equal(stillHome([], now, now), null);
  assert.equal(stillThere(stay(HOME, at("2026-03-22", "19:00")), now, at("2026-03-22", "18:00")), false);
  assert.equal(stillThere(stay(HOME, at("2026-03-18", "19:00")), now, now), false);
  assert.equal(stillThere(stay(HOME, at("2026-03-22", "19:00")), now, now + 3600_000), false);
});

test("☂ 三层：知道要出门 > 摸到的规律 > 早上提一次；不下雨都不说", () => {
  const now = at("2026-03-23", "08:15");
  const home = [...weekdays(), stay(HOME, at("2026-03-22", "19:00"))];
  const base = { hours: RAIN_15, nowWeather: "阴", now, contactAt: now };
  const plan = planWindow("去枫叶医院复查", at("2026-03-23", "14:00"));
  assert.equal(umbrellaLine({ ...base, stays: home, plans: [plan] }), "等会儿要「去枫叶医院复查」，15 点前后有小雨，带把伞");
  assert.equal(umbrellaLine({ ...base, stays: home, plans: [planWindow("买菜", at("2026-03-23", "09:00"))] }), "");
  assert.equal(umbrellaLine({ ...base, stays: home, plans: [] }), "这个点你一般要出门了，15 点前后有小雨，带把伞");
  assert.equal(umbrellaLine({ ...base, stays: home, plans: [], now: at("2026-03-23", "07:30"), contactAt: at("2026-03-23", "07:25") }), "");
  assert.equal(umbrellaLine({ ...base, stays: home, plans: [], now: at("2026-03-23", "08:40"), contactAt: at("2026-03-23", "08:35") }), "");
  assert.equal(umbrellaLine({ ...base, stays: home, plans: [], hours: [] }), "");
  assert.equal(umbrellaLine({ ...base, stays: [...home, stay(OFFICE, at("2026-03-23", "08:10"))], plans: [] }), "");
  const fresh = [stay(HOME, at("2026-03-22", "20:00"))];
  assert.equal(umbrellaLine({ ...base, stays: fresh, plans: [], now: at("2026-03-23", "07:40"), contactAt: at("2026-03-23", "07:30") }), "今天 15 点前后有小雨，出门的话带把伞");
  assert.equal(umbrellaLine({ ...base, stays: fresh, plans: [], now: at("2026-03-23", "07:00"), contactAt: at("2026-03-23", "06:50") }), "");
  assert.equal(umbrellaLine({ ...base, stays: fresh, plans: [], now: at("2026-03-23", "12:00"), contactAt: at("2026-03-23", "11:50") }), "");
  assert.equal(umbrellaLine({ ...base, nowWeather: "小雨", stays: fresh, plans: [], now: at("2026-03-23", "07:40"), contactAt: at("2026-03-23", "07:30") }), "今天正在下小雨，出门的话带把伞");
});

test("☂ 看哪儿的天气：手机连着以手机为准，手机没连用电脑", () => {
  const now = at("2026-03-23", "12:00");
  const PC = { lat: 31.0, lon: 111.0 };
  const none = { from: "" as const, cell: "", adcode: "" };
  const phone = stay(HOME, at("2026-03-23", "11:00"));
  assert.deepEqual(whereForWeather(none, [phone], PC, now)?.from, "phone");
  assert.equal(whereForWeather(none, [stay(HOME, at("2026-03-22", "20:00"))], PC, now, ) === null, false);
  notePhoneContact(now - 5 * 60_000);
  assert.equal(whereForWeather(none, [stay(HOME, at("2026-03-22", "20:00"))], PC, now)?.from, "phone");
  notePhoneContact(0);
  assert.equal(whereForWeather(none, [stay(HOME, at("2026-03-22", "20:00"))], PC, now)?.from, "pc");
  assert.equal(whereForWeather(none, [], PC, now)?.from, "pc");
  const onPc = { from: "pc" as const, cell: cellOf(PC), adcode: "999901" };
  assert.equal(whereForWeather(onPc, [], { lat: 31.01, lon: 111.0 }, now), null);
  assert.equal(whereForWeather(onPc, [], { lat: 31.2, lon: 111.0 }, now)?.from, "pc");
  assert.equal(whereForWeather(onPc, [stay(HOME, at("2026-03-23", "11:55"))], PC, now)?.from, "phone");
  assert.equal(whereForWeather({ from: "phone", cell: "1,1", adcode: "999901" }, [stay(HOME, at("2026-03-23", "11:55"))], PC, now), null);
  assert.equal(whereForWeather(none, [stay(HOME, at("2026-03-20", "11:55"))], null, now)?.from, "phone");
  assert.equal(whereForWeather(onPc, [stay(HOME, at("2026-03-20", "11:55"))], null, now), null);
  assert.equal(whereForWeather(none, [], null, now), null);
});

test("☂ 手机没连：摸到过出门规律也用不上，退回早上提一次，不能一句不说", () => {
  const now = at("2026-03-23", "08:15");
  const home = [...weekdays(), stay(HOME, at("2026-03-22", "19:00"))];
  assert.equal(umbrellaLine({ stays: home, plans: [], hours: RAIN_15, nowWeather: "阴", now, contactAt: 0 }), "今天 15 点前后有小雨，出门的话带把伞");
  assert.equal(umbrellaLine({ stays: [], plans: [], hours: RAIN_15, nowWeather: "阴", now, contactAt: 0 }), "今天 15 点前后有小雨，出门的话带把伞");
});

test("☂ 只发很粗的坐标：约 1 公里", () => {
  assert.match(cellOf(HOME), /^\d+\.\d{2},\d+\.\d{2}$/);
});

function setup(stays: Stay[]): void {
  const t = tmp("where-trail.json");
  fs.writeFileSync(t, JSON.stringify(stays));
  resetTrailForTest(t);
  resetUmbrellaForTest(tmp("where-weather.json"));
  resetHolidaysForTest(tmp("cn-holidays.json"));
  notePhoneContact(at("2026-03-23", "08:10"));
}
function net(hours: { hour: string; weather: string }[], nowWeather = "阴") {
  const calls: { path: string; query: Record<string, string> }[] = [];
  return { calls, get: async (p: string, query: Record<string, string>) => {
    calls.push({ path: p, query });
    if (p.includes("geocoder")) return { status: 0, result: { ad_info: { adcode: "999901" } } };
    if (query.type === "hours") return { status: 0, result: { forecast_hours: [{ infos: hours.map((h) => ({ hour: h.hour, info: { weather: h.weather } })) }] } };
    return { status: 0, result: { realtime: [{ infos: { weather: nowWeather } }] } };
  } };
}
const FORECAST = [{ hour: "2026-03-23 15:00:00", weather: "小雨" }];

test("☂ 走一趟：一天只说一次；只发粗坐标和区县代码；取一次用三小时", async () => {
  const now = at("2026-03-23", "08:15");
  setup([...weekdays(), stay(HOME, at("2026-03-22", "19:00"))]);
  const n = net(FORECAST);
  const said: string[] = [];
  const d = { get: n.get, plans: () => [], notify: (t: string) => { said.push(t); return true; } };
  await umbrellaTick(d, now);
  await umbrellaTick(d, now + 60_000);
  assert.deepEqual(said, ["这个点你一般要出门了，15 点前后有小雨，带把伞"]);
  assert.equal(n.calls.length, 3);
  assert.match(n.calls[0].query.location, /^\d+\.\d{2},\d+\.\d{2}$/);
  assert.ok(!("location" in n.calls[1].query));
  assert.equal(n.calls[1].query.adcode, "999901");
});

test("☂ 桌宠没开就等开了再说；不用了就不说；隐私、开关；腾讯出错不崩", async () => {
  const now = at("2026-03-23", "08:15");
  setup([...weekdays(), stay(HOME, at("2026-03-22", "19:00"))]);
  const n = net(FORECAST);
  let up = false;
  const said: string[] = [];
  const d = { get: n.get, plans: () => [], notify: (t: string) => { if (!up) return false; said.push(t); return true; } };
  await umbrellaTick(d, now);
  assert.deepEqual(said, []);
  up = true;
  await umbrellaTick(d, now + 60_000);
  assert.equal(said.length, 1);

  setup([...weekdays(), stay(HOME, at("2026-03-22", "19:00"))]);
  assert.ok(umbrellaSayLine("不用提醒带伞了").includes("不再提醒"));
  const quiet = net(FORECAST);
  const none: string[] = [];
  await umbrellaTick({ get: quiet.get, plans: () => [], notify: (t) => { none.push(t); return true; } }, now);
  assert.equal(quiet.calls.length, 0);
  assert.ok(umbrellaSayLine("还是提醒我带伞吧").includes("又开始"));

  setup([...weekdays(), stay(HOME, at("2026-03-22", "19:00"))]);
  process.env.PARTITA_WEATHER = "0";
  await umbrellaTick({ get: quiet.get, plans: () => [], notify: () => true }, now);
  delete process.env.PARTITA_WEATHER;
  assert.equal(quiet.calls.length, 0);

  setup([...weekdays(), stay(HOME, at("2026-03-22", "19:00"))]);
  let asks = 0;
  await umbrellaTick({ get: async () => { asks++; throw new Error("断网"); }, plans: () => [], notify: () => true }, now);
  await umbrellaTick({ get: async () => { asks++; throw new Error("断网"); }, plans: () => [], notify: () => true }, now + 60_000);
  assert.equal(asks, 1);
});

test("☂ 电脑定位按网络猜的不算数：只信误差小的、新的", () => {
  const now = at("2026-03-23", "12:00");
  const fix = (accuracyM: number | undefined, atMs = now) => ({ source: "pc" as const, lat: 30, lon: 110, accuracyM, atMs });
  assert.deepEqual(pcUsableForWeather(fix(110), now), { lat: 30, lon: 110 });
  assert.deepEqual(pcUsableForWeather(fix(3000), now), { lat: 30, lon: 110 });
  assert.equal(pcUsableForWeather(fix(20_000), now), null);
  assert.equal(pcUsableForWeather(fix(undefined), now), null);
  assert.equal(pcUsableForWeather(fix(110, now - 3 * 3600_000), now), null);
  assert.equal(pcUsableForWeather(undefined, now), null);
  assert.equal(validAdcode("310101"), true);
  assert.equal(validAdcode("999999"), false);
  assert.equal(validAdcode(""), false);
});

test("☂ 查不了天气的地方（国外）：不提醒，也不一分钟问一次；电脑定位不算数时接着用确认过的区县", async () => {
  notePhoneContact(0);
  const now = at("2026-03-23", "08:15");
  const t = tmp("where-trail.json");
  fs.writeFileSync(t, "[]");
  resetTrailForTest(t);
  resetUmbrellaForTest(tmp("where-weather.json"));
  resetHolidaysForTest(tmp("cn-holidays.json"));
  const calls: string[] = [];
  const said: string[] = [];
  const abroad = async (p: string) => { calls.push(p); return { status: 0, result: { ad_info: {} } }; };
  const d = { get: abroad, plans: () => [], notify: (x: string) => { said.push(x); return true; }, pc: () => ({ lat: 1.3, lon: 103.8 }) };
  await umbrellaTick(d, now);
  await umbrellaTick(d, now + 60_000);
  assert.equal(calls.length, 1);
  assert.deepEqual(said, []);

  resetUmbrellaForTest(tmp("where-weather.json"));
  const n = net(FORECAST);
  let pc: { lat: number; lon: number } | null = { lat: 30, lon: 110 };
  const heard: string[] = [];
  const ok = { get: n.get, plans: () => [], notify: (x: string) => { heard.push(x); return true; }, pc: () => pc };
  await umbrellaTick(ok, now);
  assert.deepEqual(heard, ["今天 15 点前后有小雨，出门的话带把伞"]);
  pc = null;
  await umbrellaTick(ok, now + 4 * 3600_000);
  assert.equal(n.calls.filter((c) => c.query.adcode === "999901").length, 4);
  notePhoneContact(at("2026-03-23", "08:10"));
});

test("☂ 走一趟：手机没连，按电脑定位查天气并提醒；问的时候说明只知道大概哪片", async () => {
  notePhoneContact(0);
  const now = at("2026-03-23", "08:15");
  const t = tmp("where-trail.json");
  fs.writeFileSync(t, "[]");
  resetTrailForTest(t);
  resetUmbrellaForTest(tmp("where-weather.json"));
  resetHolidaysForTest(tmp("cn-holidays.json"));
  const n = net(FORECAST);
  const said: string[] = [];
  await umbrellaTick({ get: n.get, plans: () => [], notify: (x) => { said.push(x); return true; }, pc: () => ({ lat: 31.0, lon: 111.0 }) }, now);
  assert.deepEqual(said, ["今天 15 点前后有小雨，出门的话带把伞"]);
  assert.match(n.calls[0].query.location, /^\d+\.\d{2},\d+\.\d{2}$/);
  const asked = umbrellaSayLine("今天下雨吗", now);
  assert.ok(asked.includes("按电脑定位"), asked);
  notePhoneContact(at("2026-03-23", "08:10"));
});

test("☂ 夜里不查；问「今天下雨吗」有预报才答；「不用带伞吗」是在问，不是喊停", async () => {
  const night = at("2026-03-23", "03:00");
  setup([stay(HOME, at("2026-03-22", "20:00"))]);
  const n = net(FORECAST);
  await umbrellaTick({ get: n.get, plans: () => [], notify: () => true }, night);
  assert.equal(n.calls.length, 0);
  assert.ok(umbrellaSayLine("今天下雨吗", night).includes("不知道他在哪一带"));
  const now = at("2026-03-23", "08:00");
  await umbrellaTick({ get: n.get, plans: () => [], notify: () => true }, now);
  const asked = umbrellaSayLine("今天下雨吗", now);
  assert.ok(asked.includes("15 点前后有小雨"), asked);
  assert.equal(umbrellaSayLine("今晚吃什么", now), "");
  assert.ok(!umbrellaSayLine("今天不用带伞吗", now).includes("不再提醒"));
});

test("☂ 固定安排：真提醒过、要动身的才算要出门；吃药、今天没提醒的不算", () => {
  const now = at("2026-03-23", "15:40");
  const base = (over: Partial<Routine>): Routine => ({ id: "r1", kind: "安排", what: "孩子放学", need: "接孩子", time: "16:00", days: [1, 2, 3, 4, 5], leadMin: 30, quote: "", source: "群", keywords: ["放学"], seenAt: 0, ...over });
  const file = tmp("routines.json");
  const rows = [base({ recordedDay: "2026-03-23" }), base({ id: "r2", what: "吃药", need: "吃药", recordedDay: "2026-03-23" }), base({ id: "r3", what: "赶班车", need: "赶班车", time: "17:40" })];
  fs.writeFileSync(file, JSON.stringify({ routines: rows, toldAt: now, habitAt: now, recountDay: "2026-03-23", said: {} }));
  resetRoutinesForTest(file);
  resetHolidaysForTest(tmp("cn-holidays.json"));
  assert.deepEqual(routinePlans(now).map((p) => p.what), ["孩子放学"]);
  assert.deepEqual(routinePlans(at("2026-03-23", "16:30")), []);
});
test("☂ 给小结说的雨：今天 / 明天按他看到的时刻算；正在下的那个钟头也算；没雨就没有", () => {
  const hours: HourRain[] = [{ at: at("2026-03-03", "15:00"), weather: "小雨" }, { at: at("2026-03-03", "16:00"), weather: "中雨" }];
  assert.equal(rainPhrase(hours, at("2026-03-03", "06:00"), at("2026-03-03", "22:00"), at("2026-03-02", "21:00")), "明天 15 点前后有小雨", "前一晚看");
  assert.equal(rainPhrase(hours, at("2026-03-03", "08:00"), at("2026-03-03", "22:00"), at("2026-03-03", "08:00")), "今天 15 点前后有小雨", "当天早上看");
  assert.equal(rainPhrase(hours, at("2026-03-03", "15:30"), at("2026-03-03", "22:00"), at("2026-03-03", "15:30")), "今天 15 点前后有小雨", "15 点那格下到 16 点：15:30 也算");
  assert.equal(rainPhrase(hours, at("2026-03-03", "17:00"), at("2026-03-03", "22:00"), at("2026-03-03", "17:00")), null);
});
void pad;
