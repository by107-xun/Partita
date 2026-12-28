import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { remindBrief } from "../todoLogic";
import { notePhoneContact, resetTrailForTest, trailSayLine, type Stay } from "../whereTrail";
import { resetHolidaysForTest } from "./cnHolidays";
import { cityOf, destinationOf, unitNameOf, leadFromRoute, minutesOfRoute, pickDestination, pickMode, resetRoutesForTest, routeNote, routeTick, shouldEstimate, type RouteItem } from "./routeLead";
import { noteRoutineRoute, resetRoutinesForTest, routineDue, routineLine, routineRouteItems, routinesView, type Routine } from "./routines";

const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+08:00`);
const tmp = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-route-")), name);
const MIN = 60_000;
const HERE = { lat: 30.0, lon: 110.0 };

test("🛣 去哪：只取地名；说不清的、线上的、「我们学校」都算不知道", () => {
  assert.equal(destinationOf("去枫叶医院复查"), "枫叶医院");
  assert.equal(destinationOf("到青石大厦开会"), "青石大厦");
  assert.equal(destinationOf("枫叶医院复查"), "枫叶医院");
  assert.equal(destinationOf("开家长会（云杉小学）"), "云杉小学");
  assert.equal(destinationOf("去青山机场接人"), "青山机场");
  assert.equal(destinationOf("去公司"), "");
  assert.equal(destinationOf("去我们学校交表"), "");
  assert.equal(destinationOf("吃药"), "");
  assert.equal(destinationOf("开组会"), "");
  assert.equal(destinationOf("在腾讯会议和青石大厦的人开会"), "");
});

test("🛣 怎么去：话里说了听话里的；近的走路；有车开车；否则公交", () => {
  assert.equal(pickMode("开车去", [], 5000), "driving");
  assert.equal(pickMode("坐地铁去", ["他有车"], 5000), "transit");
  assert.equal(pickMode("去复查", [], 800), "walking");
  assert.equal(pickMode("去复查", ["每天开车上班"], 5000), "driving");
  assert.equal(pickMode("去复查", ["没有车"], 5000), "transit");
  assert.equal(pickMode("去复查", [], 5000), "transit");
});

test("🛣 路程 → 提前量：路上 + 余量；机场和火车站再加进站的时间", () => {
  assert.equal(leadFromRoute(10), 15);
  assert.equal(leadFromRoute(40), 50);
  assert.equal(leadFromRoute(50, "青山机场"), 150);
  assert.equal(leadFromRoute(30, "青山火车站"), 65);
  assert.equal(leadFromRoute(1000), 240);
});

test("🛣 目的地不确定就不算：名字对不上、几家隔太远", () => {
  const row = (title: string, lat: number, lng: number) => ({ title, location: { lat, lng } });
  assert.deepEqual(pickDestination({ data: [row("市立附属枫叶医院", 30.001, 110), row("枫叶医院(东院)", 30.005, 110)] }, "枫叶医院"), { lat: 30.001, lon: 110, campuses: false });
  const near = { ...row("市立附属枫叶医院(南院)", 30.01, 110), _distance: 1000, category: "医疗保健:综合医院" };
  const far = { ...row("市立附属枫叶医院(北院)", 30.2, 110), _distance: 23000, category: "医疗保健:综合医院" };
  assert.deepEqual(pickDestination({ data: [far, near] }, "枫叶医院"), { lat: 30.01, lon: 110, campuses: true });
  const stop = { ...row("枫叶医院[公交站]", 30.3, 110), category: "基础设施:交通设施:公交车站" };
  const gate = { ...row("市立附属枫叶医院-3号门", 30.4, 110), category: "室内及附属设施:通行设施类:门/出入口" };
  assert.deepEqual(pickDestination({ data: [{ ...near, title: "市立附属枫叶医院" }, stop, gate] }, "枫叶医院"), { lat: 30.01, lon: 110, campuses: false });
  const a = { ...row("青山火车站[地铁站]", 30.01, 110), category: "基础设施:交通设施:地铁站" };
  const b = { ...row("青山火车站-南进站口", 30.011, 110), category: "基础设施:火车站附属:进站口" };
  assert.deepEqual(pickDestination({ data: [a, b] }, "青山火车站"), { lat: 30.01, lon: 110, campuses: false });
  assert.equal(unitNameOf("市立附属枫叶医院(北院)"), "市立附属枫叶医院");
  assert.equal(pickDestination({ data: [row("云杉成长中心", 30.01, 110)] }, "云杉小学"), null);
  assert.equal(pickDestination({ data: [row("第一人民医院", 30.0, 110), row("第二人民医院", 30.2, 110)] }, "人民医院"), null);
  assert.equal(pickDestination({ data: [] }, "枫叶医院"), null);
  assert.equal(minutesOfRoute({ result: { routes: [{ duration: 37 }] } }), 37);
  assert.equal(minutesOfRoute({ result: { routes: [] } }), null);
  assert.equal(minutesOfRoute({ result: { routes: [{ duration: 0 }] } }), null);
  assert.equal(cityOf("青山市青石区枫叶街"), "青山市");
  assert.equal(cityOf("青石区枫叶街"), "");
  assert.equal(cityOf(undefined), "");
});

test("🛣 什么时候算：3 小时内第一次、快到提醒再算一回、挪了 1 公里也算；亲手改过和算满 3 回不算", () => {
  const now = at("2026-03-02", "12:00");
  const it = { dueMs: at("2026-03-02", "14:00"), lead: 30 };
  assert.equal(shouldEstimate(it, undefined, HERE, now), true);
  assert.equal(shouldEstimate({ ...it, dueMs: at("2026-03-02", "18:00") }, undefined, HERE, now), false);
  assert.equal(shouldEstimate({ ...it, dueMs: now + 2 * MIN }, undefined, HERE, now), false);
  const st = { first: 30, set: 40, at: now, ...HERE, n: 1 };
  assert.equal(shouldEstimate(it, st, HERE, now + 10 * MIN), false);
  assert.equal(shouldEstimate(it, st, HERE, at("2026-03-02", "13:06")), true);
  assert.equal(shouldEstimate(it, { ...st, n: 2 }, HERE, at("2026-03-02", "13:06")), false);
  assert.equal(shouldEstimate(it, { ...st, n: 2 }, { lat: 30.02, lon: 110 }, now + 25 * MIN), true);
  assert.equal(shouldEstimate(it, { ...st, n: 2 }, { lat: 30.02, lon: 110 }, now + 5 * MIN), false);
  assert.equal(shouldEstimate(it, { ...st, n: 3 }, { lat: 30.02, lon: 110 }, now + 25 * MIN), false);
  assert.equal(shouldEstimate(it, { ...st, owner: true }, HERE, at("2026-03-02", "13:06")), false);
});

function setup(stays: Stay[]): void {
  const file = tmp("where-trail.json");
  fs.writeFileSync(file, JSON.stringify(stays));
  resetTrailForTest(file);
  resetRoutesForTest(tmp("where-route.json"));
}
const here = (from: number): Stay => ({ ...HERE, place: "青山市青石区枫叶街", from, last: from });
const FOUND = { status: 0, data: [{ title: "枫叶医院", location: { lat: 30.05, lng: 110.0 } }] };
function net(minutes = 35) {
  const calls: { path: string; query: Record<string, string> }[] = [];
  return { calls, get: async (p: string, query: Record<string, string>) => { calls.push({ path: p, query }); return p.includes("place") ? FOUND : { status: 0, result: { routes: [{ duration: minutes }] } }; } };
}
function todo(over: Partial<RouteItem> = {}) {
  const got: number[] = [];
  const item: RouteItem = { key: "todo:1", dueMs: at("2026-03-02", "14:00"), name: "枫叶医院", lead: 60, text: "去枫叶医院复查", apply: (lead) => got.push(lead), ...over };
  return { item, got };
}

test("🛣 走一趟：搜目的地 → 算路线 → 改提前量；发出去的只有地名和约百米的位置", async () => {
  const now = at("2026-03-02", "12:00");
  setup([here(now - 30 * MIN)]);
  const n = net(35);
  const { item, got } = todo();
  await routeTick({ get: n.get, items: () => [item], facts: () => [] }, now);
  assert.deepEqual(got, [45]);
  assert.equal(n.calls.length, 2);
  assert.equal(n.calls[0].query.keyword, "枫叶医院");
  assert.match(n.calls[0].query.boundary, /^region\(青山市,0,[\d.]+,[\d.]+\)$/);
  assert.match(n.calls[1].query.from, /^\d+\.\d{3},\d+\.\d{3}$/);
  assert.ok(n.calls[1].path.includes("transit"));
  assert.ok(!JSON.stringify(n.calls).includes("复查"));
  assert.ok(routeNote("todo:1").includes("路上大概 35 分钟"));
  assert.ok(remindBrief({ what: "去枫叶医院复查", origin: "told" }, "confirm", 45, routeNote("todo:1")).includes("路上大概 35 分钟"));
});

test("🛣 睡一晚没新定位、手机还在联系：照样算路程", async () => {
  const now = at("2026-03-02", "08:00");
  notePhoneContact(now - 5 * MIN);
  setup([here(now - 13 * 3600_000)]);
  const n = net(35);
  const { item, got } = todo({ dueMs: at("2026-03-02", "10:00") });
  await routeTick({ get: n.get, items: () => [item], facts: () => [] }, now);
  assert.deepEqual(got, [45]);
  notePhoneContact(0);
});

test("🛣 公交没路线退开车；都没有就保持原来的提前量", async () => {
  const now = at("2026-03-02", "12:00");
  setup([here(now - 30 * MIN)]);
  const calls: string[] = [];
  const fallback = async (p: string) => { calls.push(p); return p.includes("place") ? FOUND : p.includes("transit") ? { status: 373, message: "无路线" } : { status: 0, result: { routes: [{ duration: 20 }] } }; };
  const a = todo();
  await routeTick({ get: fallback, items: () => [a.item], facts: () => [] }, now);
  assert.deepEqual(a.got, [25]);
  assert.ok(routeNote("todo:1").includes("开车"));

  setup([here(now - 30 * MIN)]);
  const none = async (p: string) => (p.includes("place") ? FOUND : { status: 373, message: "无路线" });
  const b = todo();
  await routeTick({ get: none, items: () => [b.item], facts: () => [] }, now);
  assert.deepEqual(b.got, []);
  assert.equal(routeNote("todo:1"), "");
});

test("🛣 不发的情况：不知道他在哪、目的地说不清（一个名字只搜一次）、开关关了、已经在那儿", async () => {
  const now = at("2026-03-02", "12:00");
  const a = todo(), n = net();
  notePhoneContact(0);
  setup([{ ...here(now - 10 * 3600_000) }]);
  await routeTick({ get: n.get, items: () => [a.item], facts: () => [] }, now);
  assert.equal(n.calls.length, 0);

  setup([here(now - 30 * MIN)]);
  process.env.PARTITA_ROUTE_LEAD = "0";
  await routeTick({ get: n.get, items: () => [a.item], facts: () => [] }, now);
  delete process.env.PARTITA_ROUTE_LEAD;
  assert.equal(n.calls.length, 0);

  setup([here(now - 30 * MIN)]);
  let searches = 0;
  const vague = async () => { searches++; return { status: 0, data: [{ title: "云杉成长中心", location: { lat: 30.05, lng: 110 } }] }; };
  const c = todo({ name: "云杉小学" });
  await routeTick({ get: vague, items: () => [c.item], facts: () => [] }, now);
  await routeTick({ get: vague, items: () => [c.item], facts: () => [] }, now + MIN);
  assert.equal(searches, 1);
  assert.deepEqual(c.got, []);

  setup([here(now - 30 * MIN)]);
  const there = async (p: string) => { assert.ok(p.includes("place")); return { status: 0, data: [{ title: "枫叶医院", location: { lat: 30.0, lng: 110.0 } }] }; };
  const d = todo({ at: { lat: 30.0, lon: 110.0 }, name: undefined });
  await routeTick({ get: there, items: () => [d.item], facts: () => [] }, now);
  assert.deepEqual(d.got, []);
});

test("🛣 他亲手改过提前量就不再碰；腾讯报上限歇一小时", async () => {
  const now = at("2026-03-02", "12:00");
  setup([here(now - 30 * MIN)]);
  const n = net(35);
  const a = todo();
  await routeTick({ get: n.get, items: () => [a.item], facts: () => [] }, now);
  assert.deepEqual(a.got, [45]);
  const edited = todo({ lead: 100 });
  await routeTick({ get: n.get, items: () => [edited.item], facts: () => [] }, at("2026-03-02", "13:10"));
  assert.deepEqual(edited.got, []);
  assert.equal(routeNote("todo:1"), "");

  setup([here(now - 30 * MIN)]);
  let asks = 0;
  const limited = async () => { asks++; return { status: 121, message: "上限" }; };
  const b = todo();
  await routeTick({ get: limited, items: () => [b.item], facts: () => [] }, now);
  await routeTick({ get: limited, items: () => [b.item], facts: () => [] }, now + 10 * MIN);
  assert.equal(asks, 1);
});

test("🛣 说「清掉我的行踪」路程记录一起删", async () => {
  const now = at("2026-03-02", "12:00");
  setup([here(now - 30 * MIN)]);
  const a = todo();
  await routeTick({ get: net().get, items: () => [a.item], facts: () => [] }, now);
  assert.notEqual(routeNote("todo:1"), "");
  trailSayLine("清掉我的行踪", [], now);
  assert.equal(routeNote("todo:1"), "");
});

const base = (over: Partial<Routine> = {}): Routine => ({ id: "r1", kind: "安排", what: "孩子放学", need: "接孩子", time: "16:00", days: [1, 2, 3, 4, 5], leadMin: 30, quote: "下午四点放学", source: "群", keywords: ["放学"], seenAt: 0, ...over });
function seed(r: Routine[], now: number): void {
  const file = tmp("routines.json");
  fs.writeFileSync(file, JSON.stringify({ routines: r, toldAt: now, habitAt: now, recountDay: new Date(now + 8 * 3600_000).toISOString().slice(0, 10), said: {} }));
  resetRoutinesForTest(file);
  resetHolidaysForTest(tmp("cn-holidays.json"));
}

test("🛣 接孩子：画像写了学校才算路程，没写就用固定 30 分钟", () => {
  const now = at("2026-03-02", "12:00");
  seed([base(), base({ id: "b1", what: "赶班车", need: "赶班车", time: "17:40", keywords: ["班车"] })], now);
  assert.deepEqual(routineRouteItems(["孩子在云杉路小学上二年级"], now).map((x) => [x.id, x.name]), [["r1", "云杉路小学"]]);
  assert.deepEqual(routineRouteItems([], now), []);
  seed([base({ kind: "习惯", what: "健身", need: "去健身", time: "19:00", spot: { ...HERE, days: 3 } })], now);
  assert.deepEqual(routineRouteItems([], now)[0].at, HERE);
});

test("🛣 算好了：提醒时间跟着路程走，当天有效，第二天退回固定值；路上多久写进那句话", () => {
  const now = at("2026-03-02", "12:00");
  seed([base()], now);
  noteRoutineRoute("r1", 65, 55, now);
  const r = routinesView();
  assert.equal(r.length, 1);
  const routed = base({ route: { day: "2026-03-02", leadMin: 65, minutes: 55 } });
  assert.equal(routineDue(routed, at("2026-03-02", "15:00")), true);
  assert.equal(routineDue(routed, at("2026-03-02", "14:50")), false);
  assert.equal(routineDue(base(), at("2026-03-02", "15:00")), false);
  assert.equal(routineDue(routed, at("2026-03-03", "15:00")), false);
  assert.equal(routineDue(routed, at("2026-03-03", "15:40")), true);
  assert.equal(routineLine(base(), "16:00", false, 55), "孩子放学 16:00，路上大概 55 分钟，今天要接孩子吗？");
  assert.equal(routineLine(base({ kind: "习惯", need: "去健身", time: "19:00" }), "19:00", false, 20), "这个点你常去健身（19:00），路上大概 20 分钟，差不多了");
  noteRoutineRoute("r1", 999, 600, now);
  assert.ok(routinesView().length === 1);
});
