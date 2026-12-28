import { TEST_TZ } from "../testTz";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import { resetPlacesForTest, gcj02ToWgs84 } from "../wherePlace";
import { wgs84ToGcj02 } from "../whereNow";
import type { Stay } from "../whereTrail";
import {
  arrivalTick, arrived, fallbackIntent, freshPois, nearbyText, parseIntent, planPush, resetArrivalForTest, tripNow, visitDays,
  type ArrivalDeps, type IntentLine,
} from "./arrival";

void TEST_TZ;
const MIN = 60_000;
const T = (h: number, m: number) => Date.UTC(2026, 10, 29, h - 8, m);
const BASE = { lat: 30.0, lon: 120.0 };
const st = (lat: number, from: number, last: number, left?: number): Stay => ({ lat, lon: 120.0, from, last, ...(left ? { left } : {}) });
const dayStays = (): Stay[] => [
  st(30.0, T(12, 15), T(13, 0), T(13, 6)),
  st(30.006, T(13, 6), T(13, 10), T(13, 10)),
  st(30.012, T(13, 10), T(13, 16), T(13, 16)),
  st(30.02, T(13, 23), T(13, 23)),
];

function tmp(name: string): string { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-arrive-")), name); }

function fakeTencent(calls: string[]) {
  return async (p: string, q: Record<string, string>) => {
    calls.push(`${p}:${q.keyword}`);
    const center = p.includes("suggestion")
      ? wgs84ToGcj02(30.05, 120.0)
      : (() => { const [lat, lon] = /nearby\(([\d.]+),([\d.]+)/.exec(q.boundary)!.slice(1).map(Number); return { lat, lon }; })();
    const data = [1, 2, 3, 4].map((i) => ({ title: `${q.keyword}${p.includes("suggestion") ? "编的广场" : `测试店${i}`}`, category: `美食:${q.keyword}`, location: { lat: center.lat + i * 0.001, lng: center.lon } }));
    return { status: 0, data };
  };
}

function deps(over: Omit<Partial<ArrivalDeps>, "stays" | "lines"> & { stays?: Stay[]; judgeOut?: string; lines?: IntentLine[] }, sent: string[], calls: string[]): ArrivalDeps {
  const { stays: _s, judgeOut: _j, lines: _l, ...rest } = over;
  void _s; void _j; void _l;
  const lines = over.lines ?? [{ at: T(12, 46), text: "朋友：中午吃不吃饭，出来吃", source: "微信" }];
  const judge: JudgeChat = async () => over.judgeOut ?? '{"kind":"meal_open","area":"","why":"微信里约了吃饭"}';
  return {
    judge, stays: () => over.stays ?? dayStays(), lines: () => lines,
    contactAt: () => Number.MAX_SAFE_INTEGER, motion: () => null, scene: () => null,
    notify: (t) => { sent.push(t); return true; },
    place: { get: fakeTencent(calls) },
    ...rest,
  } as ArrivalDeps;
}

function fresh(): void { resetArrivalForTest(tmp("arrival.json")); resetPlacesForTest(tmp("place.json")); }

test("📍 出门 / 到了：离开待满 20 分钟的地方 500 米以上算出门；新地方停满 5 分钟、没在坐车才算到了", () => {
  const trip = tripNow(dayStays(), T(13, 24))!;
  assert.ok(trip);
  assert.equal(trip.startAt, T(13, 6));
  assert.ok(trip.distM > 2000);
  assert.equal(arrived(trip, T(13, 25), T(13, 25), null), false, "才停了 2 分钟");
  assert.equal(arrived(trip, T(13, 28), T(13, 28), null), true);
  assert.equal(arrived(trip, T(13, 28), T(13, 28), "riding"), false, "还在车上");
  assert.equal(arrived(trip, T(13, 28), T(13, 23), null), false, "手机好几分钟没联系，说不准");
  assert.equal(tripNow([st(30.0, T(12, 0), T(13, 0))], T(13, 10)), null, "没出门");
  assert.equal(tripNow([st(30.0, T(12, 0), T(13, 0), T(13, 1)), st(30.002, T(13, 1), T(13, 1))], T(13, 10)), null, "楼下转一圈不算");
});

test("📍 推不推：店没定推吃的、逛推逛的加吃的、店定了 / 接人办事不推；看不出来的陌生地方要待满 20 分钟；熟地方和推过两次的不推", () => {
  const base = { distM: 2200, stayMs: 6 * MIN, visitDays: 0, areaPushes: 0, privateSpot: false, now: T(13, 30) };
  const it = (kind: "meal_open" | "meal_set" | "leisure" | "errand" | "none") => ({ kind, area: "", why: "" });
  assert.deepEqual(planPush({ ...base, intent: it("meal_open") }).kinds, ["food"]);
  assert.deepEqual(planPush({ ...base, intent: it("leisure") }).kinds, ["fun", "food"]);
  assert.deepEqual(planPush({ ...base, intent: it("meal_set") }).kinds, []);
  assert.deepEqual(planPush({ ...base, intent: it("errand") }).kinds, []);
  const unsure = planPush({ ...base, intent: it("none") });
  assert.deepEqual(unsure.kinds, []);
  assert.equal(unsure.final, false, "临时停一下也说不定，过会儿再看");
  assert.deepEqual(planPush({ ...base, intent: it("none"), stayMs: 25 * MIN, now: T(12, 30) }).kinds, ["food"], "饭点推吃的");
  assert.deepEqual(planPush({ ...base, intent: it("none"), stayMs: 25 * MIN, now: T(15, 30) }).kinds, ["fun", "food"]);
  assert.deepEqual(planPush({ ...base, intent: it("none"), stayMs: 25 * MIN, visitDays: 1 }).kinds, [], "以前来过的不算陌生");
  assert.deepEqual(planPush({ ...base, intent: it("meal_open"), visitDays: 3 }).kinds, [], "常来的地方");
  assert.deepEqual(planPush({ ...base, intent: it("meal_open"), areaPushes: 2 }).kinds, [], "推过两次了");
  assert.deepEqual(planPush({ ...base, intent: it("meal_open"), privateSpot: true }).kinds, []);

  const stays = [st(30.02, T(9, 0) - 86_400_000 * 2, T(10, 0) - 86_400_000 * 2, T(10, 0) - 86_400_000 * 2), st(30.0201, T(9, 0) - 86_400_000, T(10, 0) - 86_400_000, T(10, 0) - 86_400_000), ...dayStays()];
  assert.equal(visitDays({ lat: 30.02, lon: 120 }, stays, T(13, 30), T(13, 23)), 2, "这一趟到的那一处不算");
});

test("📍 读模型的回答：要去的地名必须是材料里原样有的；没答上来按词猜；推的那句话带距离、推过的店不再出现", () => {
  const lines: IntentLine[] = [{ at: 0, text: "朋友：去编的广场那边吃吧", source: "微信" }];
  assert.deepEqual(parseIntent('{"kind":"meal_open","area":"编的广场","why":"约了"}', lines), { kind: "meal_open", area: "编的广场", why: "约了" });
  assert.equal(parseIntent('{"kind":"meal_open","area":"没提过的地方","why":""}', lines).area, "", "编的地名不要");
  assert.equal(parseIntent('{"kind":"乱写"}', lines).kind, "none");
  assert.equal(fallbackIntent([{ at: 0, text: "等下去接一下孩子", source: "微信" }]).kind, "errand");
  assert.equal(fallbackIntent([{ at: 0, text: "出来吃火锅", source: "微信" }]).kind, "meal_open");

  const p = (name: string, distM: number) => ({ name, distM, category: "", lat: 0, lon: 0 });
  assert.equal(nearbyText("编的路", [p("面馆", 120), p("饺子馆", 1300)], [], false), "到编的路一带了，附近吃的：面馆（100 米）、饺子馆（1.3 公里）");
  assert.match(nearbyText("编的广场", [p("面馆", 120)], [p("公园", 600)], true), /^去编的广场的话，那边能逛的：公园（600 米）；吃的：面馆/);
  assert.equal(nearbyText("", [], [], false), "");
  assert.deepEqual(freshPois([p("A", 1), p("B", 2), p("A", 3), p("C", 4)], new Set(["B"]), 2).map((x) => x.name), ["A", "C"]);
  const g = wgs84ToGcj02(30.02, 120.0), w = gcj02ToWgs84(g.lat, g.lon);
  assert.ok(Math.abs(w.lat - 30.02) < 1e-5 && Math.abs(w.lon - 120.0) < 1e-5, "坐标换回来误差一米上下");
});

test("📍 整条（编的一天）：13:06 出门判成约饭 → 13:28 停满 5 分钟推附近吃的到手机 → 同一趟不再推；同一片推过两次不再推", async () => {
  fresh();
  const sent: string[] = [], calls: string[] = [];
  const d = deps({}, sent, calls);
  await arrivalTick({ ...d, stays: () => dayStays().slice(0, 2).map((s, i) => (i === 1 ? { ...s, left: undefined } : s)) }, T(13, 8));
  assert.equal(sent.length, 0, "路上：判了去意，没说去哪一片，不推");
  await arrivalTick(d, T(13, 25));
  assert.equal(sent.length, 0, "才停 2 分钟");
  await arrivalTick(d, T(13, 28));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /一带了，附近吃的：美食测试店1（100 米）/);
  assert.deepEqual(calls, ["/ws/place/v1/search:美食"], "只查了吃的，一次");
  await arrivalTick(d, T(13, 40));
  assert.equal(sent.length, 1, "同一趟只推一次");

  const day2 = dayStays().map((s) => ({ ...s, from: s.from + 86_400_000, last: s.last + 86_400_000, ...(s.left ? { left: s.left + 86_400_000 } : {}) }));
  const d2 = deps({ stays: day2 }, sent, calls);
  await arrivalTick(d2, T(13, 8) + 86_400_000);
  await arrivalTick(d2, T(13, 28) + 86_400_000);
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[1], /测试店1（|测试店2（|测试店3（/, "推过的店去掉");
  const day3 = day2.map((s) => ({ ...s, from: s.from + 86_400_000, last: s.last + 86_400_000, ...(s.left ? { left: s.left + 86_400_000 } : {}) }));
  const d3 = deps({ stays: day3 }, sent, calls);
  await arrivalTick(d3, T(13, 8) + 2 * 86_400_000);
  await arrivalTick(d3, T(13, 28) + 2 * 86_400_000);
  assert.equal(sent.length, 2);
});

test("📍 店定了 / 接人不推；上课开会不推；看不出去干嘛的陌生地方待满 20 分钟才推", async () => {
  for (const out of ['{"kind":"meal_set","area":"","why":"说了哪家店"}', '{"kind":"errand","area":"","why":"去接人"}']) {
    fresh();
    const sent: string[] = [];
    const d = deps({ judgeOut: out }, sent, []);
    await arrivalTick(d, T(13, 8));
    await arrivalTick(d, T(13, 28));
    await arrivalTick(d, T(13, 50));
    assert.equal(sent.length, 0, out);
  }
  fresh();
  const s1: string[] = [];
  const meeting = deps({ scene: () => "开会" }, s1, []);
  await arrivalTick(meeting, T(13, 8));
  await arrivalTick(meeting, T(13, 28));
  assert.equal(s1.length, 0);

  fresh();
  const s2: string[] = [], c2: string[] = [];
  const unsure = deps({ lines: [] }, s2, c2);
  await arrivalTick(unsure, T(13, 8));
  await arrivalTick(unsure, T(13, 30));
  assert.equal(s2.length, 0, "看不出来，先不推");
  await arrivalTick(unsure, T(13, 44));
  assert.equal(s2.length, 1, "陌生地方待满 20 分钟");
});

test("📍 路上：说了去哪一片、店没定 → 先推那一片；到了那一片不再重复推", async () => {
  fresh();
  const sent: string[] = [], calls: string[] = [];
  const lines: IntentLine[] = [{ at: T(12, 46), text: "朋友：去编的广场那边吃吧", source: "微信" }];
  const near = (lat: number): Stay[] => [st(30.0, T(12, 15), T(13, 0), T(13, 6)), st(lat, T(13, 6), T(13, 8))];
  const d = deps({ lines, judgeOut: '{"kind":"meal_open","area":"编的广场","why":"约在那边吃"}', stays: near(30.006) }, sent, calls);
  await arrivalTick(d, T(13, 8));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^去编的广场的话，那边吃的：/);
  assert.deepEqual(calls, ["/ws/place/v1/suggestion:编的广场", "/ws/place/v1/search:美食"]);
  const at = gcj02ToWgs84(wgs84ToGcj02(30.05, 120).lat + 0.001, wgs84ToGcj02(30.05, 120).lon);
  const arrivedStays = [st(30.0, T(12, 15), T(13, 0), T(13, 6)), { lat: at.lat, lon: at.lon, from: T(13, 23), last: T(13, 23) }];
  await arrivalTick({ ...d, stays: () => arrivedStays }, T(13, 30));
  assert.equal(sent.length, 1);
});

test("📍 往回走：只看到了起点以后说的话，出门前约饭那句不再算一遍", async () => {
  fresh();
  let askedFrom = 0;
  const back: Stay[] = [st(30.0, T(12, 15), T(13, 0), T(13, 6)), st(30.02, T(13, 23), T(13, 40), T(13, 49)), st(30.0, T(14, 14), T(14, 14))];
  const d = deps({ stays: back }, [], []);
  await arrivalTick({ ...d, lines: (from) => { askedFrom = from; return []; } }, T(14, 15));
  assert.equal(askedFrom, T(13, 23), "从到了饭店那会儿起算，不是出门前 3 小时");
});

test("📍 途中熟地方短停不锁死整趟：16:46 途经熟区域停 7 分钟跳过 → 17:06 到真正新片区停满 5 分钟照常推", async () => {
  fresh();
  const sent: string[] = [], calls: string[] = [];
  const DAY = 86_400_000;
  const familiarHist: Stay[] = [1, 2, 3].map((d) =>
    st(30.010, T(10, 0) - d * DAY, T(10, 15) - d * DAY, T(10, 15) - d * DAY),
  );
  const leg1: Stay[] = [
    ...familiarHist,
    st(30.0, T(15, 0), T(16, 40), T(16, 44)),
    st(30.010, T(16, 46), T(16, 52)),
  ];
  const d1 = deps({ stays: leg1, lines: [{ at: T(16, 30), text: "朋友：晚上出来吃个饭", source: "微信" }] }, sent, calls);
  await arrivalTick(d1, T(16, 52));
  await arrivalTick(d1, T(16, 53));
  assert.equal(sent.length, 0, "途中熟地方跳过不推");
  assert.equal(calls.length, 0, "熟地方不发搜索请求");

  const leg2: Stay[] = [
    ...familiarHist,
    st(30.0, T(15, 0), T(16, 40), T(16, 44)),
    st(30.010, T(16, 46), T(16, 53), T(16, 53)),
    st(30.030, T(17, 6), T(17, 11)),
  ];
  const d2 = deps({ stays: leg2, lines: [{ at: T(16, 30), text: "朋友：晚上出来吃个饭", source: "微信" }] }, sent, calls);
  await arrivalTick(d2, T(17, 11));
  assert.equal(sent.length, 1, "到达真正新片区必须推荐附近吃的");
  assert.match(sent[0], /附近吃的：/);
  await arrivalTick(d2, T(17, 30));
  assert.equal(sent.length, 1, "推过后整趟锁住不重复推");
});

test("📍 刚出门时还看不出去干嘛，路上新发约饭消息 → 补判去意后到新片区 5 分钟即推", async () => {
  fresh();
  const sent: string[] = [], calls: string[] = [];
  const leg1: Stay[] = [
    st(30.0, T(15, 0), T(16, 40), T(16, 44)),
    st(30.008, T(16, 46), T(16, 47)),
  ];
  await arrivalTick(deps({ stays: leg1, lines: [] }, sent, calls), T(16, 47));
  assert.equal(sent.length, 0);

  const leg2: Stay[] = [
    st(30.0, T(15, 0), T(16, 40), T(16, 44)),
    st(30.008, T(16, 46), T(16, 49), T(16, 49)),
    st(30.028, T(17, 0), T(17, 6)),
  ];
  await arrivalTick(
    deps({ stays: leg2, lines: [{ at: T(16, 52), text: "朋友：咱们一会儿去吃火锅吧", source: "微信" }] }, sent, calls),
    T(17, 6),
  );
  assert.equal(sent.length, 1, "路上补判为约饭后，到新片区 5 分钟即推");
});
