import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Stay } from "./whereTrail";
import {
  _setSemanticPlacesFileForTest,
  deleteSemanticPlace,
  inferSemanticPlaces,
  listSemanticPlaces,
  parsePlaceCorrectionIntent,
  resolveSemanticPlace,
  upsertUserSemanticPlace,
} from "./whereSemantic";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE = Date.parse("2026-12-10T10:00:00+08:00");

test("🗺️ 通用语义地点自动聚类：夜间过夜→家/住处，白天多日长驻→工位/办公点，上下文共振→健身/医疗，且不覆写用户手动纠正", () => {
  const stays: Stay[] = [
    { lat: 31.2000, lon: 121.4000, from: Date.parse("2026-12-07T23:00:00+08:00"), last: Date.parse("2026-12-08T07:30:00+08:00"), left: Date.parse("2026-12-08T07:30:00+08:00"), acc: 25 },
    { lat: 31.2001, lon: 121.4001, from: Date.parse("2026-12-08T23:10:00+08:00"), last: Date.parse("2026-12-09T07:20:00+08:00"), left: Date.parse("2026-12-09T07:20:00+08:00"), acc: 20 },
    { lat: 31.2000, lon: 121.4002, from: Date.parse("2026-12-09T23:30:00+08:00"), last: Date.parse("2026-12-10T07:40:00+08:00"), left: Date.parse("2026-12-10T07:40:00+08:00"), acc: 30 },
    { lat: 31.2100, lon: 121.4100, from: Date.parse("2026-12-08T09:30:00+08:00"), last: Date.parse("2026-12-08T14:30:00+08:00"), left: Date.parse("2026-12-08T14:30:00+08:00"), acc: 25 },
    { lat: 31.2101, lon: 121.4101, from: Date.parse("2026-12-09T10:00:00+08:00"), last: Date.parse("2026-12-09T15:00:00+08:00"), left: Date.parse("2026-12-09T15:00:00+08:00"), acc: 20 },
    { lat: 31.2100, lon: 121.4100, from: Date.parse("2026-12-10T09:00:00+08:00"), last: Date.parse("2026-12-10T13:30:00+08:00"), left: Date.parse("2026-12-10T13:30:00+08:00"), acc: 25 },
    { lat: 31.2200, lon: 121.4200, from: Date.parse("2026-12-08T19:00:00+08:00"), last: Date.parse("2026-12-08T20:10:00+08:00"), left: Date.parse("2026-12-08T20:10:00+08:00"), acc: 20 },
    { lat: 31.2200, lon: 121.4201, from: Date.parse("2026-12-09T19:15:00+08:00"), last: Date.parse("2026-12-09T20:20:00+08:00"), left: Date.parse("2026-12-09T20:20:00+08:00"), acc: 20 },
  ];
  const signals = [
    { atMs: Date.parse("2026-12-08T18:50:00+08:00"), text: "我晚上去健身房撸铁一小时" },
    { atMs: Date.parse("2026-12-09T19:05:00+08:00"), text: "到健身房准备开练" },
  ];

  const places = inferSemanticPlaces(stays, [], signals, BASE + 5 * HOUR);
  const home = places.find((p) => p.category === "home");
  const work = places.find((p) => p.category === "work");
  const gym = places.find((p) => p.category === "fitness");
  assert.ok(home, "应自动识别夜间过夜点为 home");
  assert.ok(work, "应自动识别多日白天长驻点为 work");
  assert.ok(gym, "应通过上下文自动识别健身点为 fitness");

  const pinned = places.map((p) => p.id === work.id ? { ...p, label: "研发工作室", category: "work" as const, source: "user" as const } : p);
  const after = inferSemanticPlaces(stays, pinned, signals, BASE + DAY);
  const workAfter = after.find((p) => p.id === work.id);
  assert.equal(workAfter?.label, "研发工作室");
  assert.equal(workAfter?.source, "user");
});

test("✏️ 用户纠正与口语地点解析：支持口语纠正当前位置、持久化存盘与删除", () => {
  assert.deepEqual(parsePlaceCorrectionIntent("我这儿是公司工位"), { label: "公司工位", category: "work" });
  assert.deepEqual(parsePlaceCorrectionIntent("这里不是教室，是办公室"), { label: "办公室", category: "work" });
  assert.deepEqual(parsePlaceCorrectionIntent("把当前位置标成家里"), { label: "家里", category: "home" });
  assert.deepEqual(parsePlaceCorrectionIntent("这个地方是健身房"), { label: "健身房", category: "fitness" });
  assert.equal(parsePlaceCorrectionIntent("今天去哪里吃饭比较好"), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sem-place-"));
  _setSemanticPlacesFileForTest(path.join(dir, "where-semantic.json"));
  try {
    const saved = upsertUserSemanticPlace({ lat: 31.21, lon: 121.41, label: "我的办公工位", category: "work", now: BASE });
    assert.ok(saved);
    assert.equal(saved.source, "user");
    const hit = resolveSemanticPlace({ lat: 31.2102, lon: 121.4102, accuracyM: 30 }, BASE + 1000);
    assert.equal(hit?.label, "我的办公工位");
    assert.equal(hit?.category, "work");
    assert.equal(listSemanticPlaces(BASE + 1000).length, 1);
    assert.equal(deleteSemanticPlace(saved.id), true);
    assert.equal(resolveSemanticPlace({ lat: 31.2102, lon: 121.4102, accuracyM: 30 }, BASE + 2000), null);
  } finally {
    _setSemanticPlacesFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🛡 语义地点防专业词误归类：宿舍/校园聊「门诊/办公室」绝不错标为医院或常驻工位（2026-12-11）", () => {
  const campusStays: Stay[] = [
    { lat: 31.30, lon: 121.50, acc: 25, from: BASE, last: BASE + 3 * HOUR, left: BASE + 3 * HOUR, poi: "某大学东校区" },
    { lat: 31.3001, lon: 121.5001, acc: 25, from: BASE + DAY, last: BASE + DAY + 3 * HOUR, left: BASE + DAY + 3 * HOUR, poi: "某大学东校区" },
    { lat: 31.3001, lon: 121.5001, acc: 25, from: BASE + 2 * DAY, last: BASE + 2 * DAY + 3 * HOUR, left: BASE + 2 * DAY + 3 * HOUR, poi: "某大学东校区" },
    { lat: 31.305, lon: 121.505, acc: 30, from: BASE + 5 * HOUR, last: BASE + 6 * HOUR, left: BASE + 6 * HOUR, poi: "某公寓北门" },
  ];
  const signals = [
    { atMs: BASE + HOUR, text: "客户说明天拍门诊口播和查房视频" },
    { atMs: BASE + DAY + HOUR, text: "这个门诊脚本还需要改两句" },
    { atMs: BASE + 2 * DAY + HOUR, text: "剪完门诊片段就发过去" },
    { atMs: BASE + 5 * HOUR + 1800_000, text: "明天去王老师办公室送一下材料" },
  ];
  const places = inferSemanticPlaces(campusStays, [], signals, BASE + 3 * DAY);
  const campus = places.find((p) => p.label.includes("某大学东校区"));
  assert.ok(campus);
  assert.notEqual(campus.category, "medical", "高频讨论专业词「门诊」绝不能把非医院长期停留点标成医院");
  const nearHome = places.find((p) => p.label.includes("某公寓北门") || (p.category === "work" && p.visits === 1));
  if (nearHome) {
    assert.notEqual(nearHome.category, "work", "顺口提到一次「去办公室」绝不能把路过点标成常驻工位");
  }
});

test("🎯 语义地点分层优先级：同坐标重叠时，小半径楼栋优先于大半径园区", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sem-hier-"));
  _setSemanticPlacesFileForTest(path.join(dir, "where-semantic.json"));
  try {
    upsertUserSemanticPlace({ lat: 31.25, lon: 121.45, label: "青石园区", category: "other", radiusM: 300, now: BASE });
    const bld = upsertUserSemanticPlace({ lat: 31.2508, lon: 121.45, label: "格物楼办公室", category: "work", radiusM: 50, now: BASE + 1000 });
    assert.ok(bld);
    assert.equal(bld.radiusM, 50);
    const hit = resolveSemanticPlace({ lat: 31.2508, lon: 121.45, accuracyM: 20 }, BASE + 2000);
    assert.equal(hit?.label, "格物楼办公室", "小圈具体楼栋应优先于大圈园区");
  } finally {
    _setSemanticPlacesFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🛡 严防商住综合体与外出闲聊「回寝室/回家」污染家/住处 + 自愈历史误标 home", () => {
  const stays: Stay[] = [
    { lat: 31.2000, lon: 121.4000, from: Date.parse("2026-12-07T23:10:00+08:00"), last: Date.parse("2026-12-08T07:20:00+08:00"), left: Date.parse("2026-12-08T07:20:00+08:00"), acc: 25, poi: "青松学生宿舍" },
    { lat: 31.2001, lon: 121.4001, from: Date.parse("2026-12-08T23:20:00+08:00"), last: Date.parse("2026-12-09T07:30:00+08:00"), left: Date.parse("2026-12-09T07:30:00+08:00"), acc: 25, poi: "青松学生宿舍" },
    { lat: 31.1900, lon: 121.3900, from: Date.parse("2026-12-10T15:48:00+08:00"), last: Date.parse("2026-12-10T17:48:00+08:00"), left: Date.parse("2026-12-10T17:49:00+08:00"), acc: 30, poi: "星河华府商业广场" },
  ];
  const signals = [
    { atMs: Date.parse("2026-12-10T17:33:00+08:00"), text: "我（主人自己）：半个小时左右能到寝室" },
    { atMs: Date.parse("2026-12-10T17:48:00+08:00"), text: "队友：我下课到你们宿舍拿" },
    { atMs: Date.parse("2026-12-10T17:55:00+08:00"), text: "准备回家吃晚饭" },
  ];
  const staleExisting = [{
    id: "sp_stale_home",
    lat: 31.1900,
    lon: 121.3900,
    radiusM: 75,
    label: "家 / 住处",
    category: "home" as const,
    source: "auto_context" as const,
    confidence: 0.6,
    visits: 1,
    totalHours: 2,
    lastSeenAt: Date.parse("2026-12-10T17:48:00+08:00"),
    evidence: "停留上下文提到「回寝室」",
    updatedAt: BASE,
  }];
  const places = inferSemanticPlaces(stays, staleExisting, signals, Date.parse("2026-12-10T18:05:00+08:00"));
  const venue = places.find((p) => Math.abs(p.lat - 31.19) < 0.002);
  assert.ok(venue, "商住楼停留仍应保留为地点条目");
  assert.notEqual(venue.category, "home", "白天 0 过夜的商住楼与外出聊「回寝室」绝不能标成家/住处");
  const realHome = places.find((p) => p.category === "home");
  assert.ok(realHome && Math.abs(realHome.lat - 31.20) < 0.002, "真实过夜宿舍仍准确识别为 home");
});
