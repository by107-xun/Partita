import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import { mergeBackfillFixes, resetTrailForTest, staysForDay, type Stay } from "../whereTrail";
import { _resetHealthForTest, _setHealthFileForTest, healthSummaryView } from "./health";
import {
  activityContextForRange,
  activityTimelineView,
  clearActivityTimeline,
  ingestJournalBatch,
  recordLiveHealth,
  recordLiveWhere,
  resetTimelineForTest,
  timelineContextLine,
} from "./activityTimeline";

function tmpFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-timeline-"));
  return path.join(dir, name);
}

const at = (hhmm: string) => Date.parse(`2026-11-28T${hhmm}:00+08:00`);
const HOME = { lat: 31.23, lon: 121.47, place: "青石区云杉路" };
const GYM = { lat: 31.245, lon: 121.47, place: "青石区枫叶街" };
const CAFE = { lat: 31.26, lon: 121.485, place: "青石区梧桐广场" };

test("🧭 whereTrail mergeBackfillFixes：晚到补传的早间轨迹按时间升序合并在最新停留前，且保留原 poi", () => {
  const existing: Stay[] = [
    { lat: HOME.lat, lon: HOME.lon, place: HOME.place, poi: "云杉小区", from: at("18:00"), last: at("18:10"), acc: 15 },
  ];
  const merged = mergeBackfillFixes(existing, [
    { lat: HOME.lat, lon: HOME.lon, place: HOME.place, atMs: at("08:30"), accuracyM: 20 },
    { lat: GYM.lat, lon: GYM.lon, place: GYM.place, atMs: at("10:00"), accuracyM: 18 },
    { lat: GYM.lat, lon: GYM.lon, place: GYM.place, atMs: at("11:30"), accuracyM: 18 },
    { lat: CAFE.lat, lon: CAFE.lon, place: CAFE.place, atMs: at("12:15"), accuracyM: 20 },
    { lat: CAFE.lat, lon: CAFE.lon, place: CAFE.place, atMs: at("13:20"), accuracyM: 20 },
  ]);
  assert.equal(merged.length, 4);
  assert.equal(merged[0].from, at("08:30"));
  assert.equal(merged[0].poi, "云杉小区");
  assert.equal(merged[1].place, GYM.place);
  assert.equal(merged[1].left, at("12:15"));
  assert.equal(merged[2].place, CAFE.place);
  assert.equal(merged[3].from, at("18:00"));
  assert.equal(merged[3].poi, "云杉小区");
});

test("📅 离线补传完整闭环：去重 + 回放轨迹/睡眠 + 不误覆实时心率 + 压缩时间线 + 对话克制注入", () => {
  setPrivacy(false);
  _setHealthFileForTest(tmpFile("device-health.json"));
  _resetHealthForTest();
  resetTrailForTest(tmpFile("where-trail.json"));
  resetTimelineForTest(tmpFile("activity-timeline.json"));

  const now = at("18:30");

  recordLiveWhere({ lat: HOME.lat, lon: HOME.lon, place: HOME.place, accuracyM: 15, atMs: at("18:15") }, now);
  recordLiveHealth({ type: "health", heartRate: { bpm: 74, atMs: at("18:15") }, onWrist: true, activityState: "still", at: at("18:15") }, "watch", now);

  const batch = [
    { id: "e1", kind: "where" as const, at: at("09:40"), deviceKind: "phone" as const, lat: HOME.lat, lon: HOME.lon, place: HOME.place, speedMps: 4.8 },
    { id: "e2", kind: "health" as const, at: at("09:45"), deviceKind: "watch" as const, motionHint: "cycling_like" as const, bpm: 136, activityState: "active" as const },
    { id: "e3", kind: "health" as const, at: at("10:00"), deviceKind: "watch" as const, motionHint: "cycling_like" as const, bpm: 154, activityState: "active" as const },
    { id: "e4", kind: "where" as const, at: at("10:10"), deviceKind: "phone" as const, lat: GYM.lat, lon: GYM.lon, place: GYM.place, accuracyM: 15 },
    { id: "e5", kind: "health" as const, at: at("10:15"), deviceKind: "watch" as const, motionHint: "still" as const, bpm: 102, activityState: "light" as const },
    { id: "e6", kind: "where" as const, at: at("11:35"), deviceKind: "phone" as const, lat: GYM.lat, lon: GYM.lon, place: GYM.place, accuracyM: 15 },
    { id: "e7", kind: "bluetooth" as const, at: at("14:00"), deviceKind: "phone" as const, btNames: ["AirPods"], btCategories: ["headphones"], audioPrivate: true },
    { id: "e8", kind: "bluetooth" as const, at: at("15:10"), deviceKind: "phone" as const, btNames: [], btCategories: [], audioPrivate: false },
    { id: "e9", kind: "health" as const, at: at("16:00"), deviceKind: "watch" as const, bpm: 122, stressLevel: "偏高" as const, stressScore: 82, motionHint: "still" as const },
    {
      id: "e10",
      kind: "health" as const,
      at: at("13:10"),
      deviceKind: "watch" as const,
      sleep: [{ startMs: at("12:20"), endMs: at("13:05"), source: "Demo Watch" }],
    },
  ];

  const r1 = ingestJournalBatch(batch, { deviceKind: "watch", now });
  assert.equal(r1.accepted, 10);
  assert.equal(r1.whereCount, 3);
  assert.equal(r1.sleepCount, 1);
  assert.equal(r1.backfilledCount, 10);

  const rDup = ingestJournalBatch(batch, { deviceKind: "watch", now });
  assert.equal(rDup.accepted, 0);

  const liveHealth = healthSummaryView(now);
  assert.equal(liveHealth.heartRateBpm, null);

  const stays = staysForDay("2026-11-28", now);
  assert.ok(stays.some((s) => s.place === GYM.place), "健身房停留段必须已补进 whereTrail");

  const view = activityTimelineView("2026-11-28", now);
  assert.equal(view.privacyOn, false);
  assert.equal(view.backfilledCount, 10);
  assert.ok(view.segments.some((s) => s.kind === "motion" && s.title === "骑行" && s.backfilled), JSON.stringify(view.segments));
  assert.ok(view.segments.some((s) => s.kind === "stay" && s.title.includes("枫叶街") && s.backfilled));
  assert.ok(view.segments.some((s) => s.kind === "sleep" && s.title === "睡眠"));
  assert.ok(view.segments.some((s) => s.kind === "bluetooth" && s.title === "佩戴耳机"));
  assert.ok(view.segments.some((s) => s.kind === "hr_peak" && s.title === "心率偏高"));

  const rangeCtx = activityContextForRange(at("10:30"), at("10:45"), now);
  assert.match(rangeCtx, /枫叶街/);

  assert.equal(timelineContextLine(now, "晚饭吃啥好呢"), "");
  const askLine = timelineContextLine(now, "我今天都干了啥");
  assert.match(askLine, /骑行/);
  assert.match(askLine, /枫叶街/);
  assert.doesNotMatch(askLine, /31\.24/);
  const softLine = timelineContextLine(now, "刚回到家好累啊");
  assert.match(softLine, /骑行/);

  const cleared = clearActivityTimeline("2026-11-28", now);
  assert.equal(cleared.rawCount, 0);
});

test("🔒 隐私模式：停收补传日志，不暴露时间线也不进对话", () => {
  resetTimelineForTest(tmpFile("priv-timeline.json"));
  setPrivacy(true);
  try {
    const r = ingestJournalBatch([{ id: "p1", kind: "health", at: at("10:00"), bpm: 120 }], { now: at("11:00") });
    assert.equal(r.accepted, 0);
    assert.equal(r.ignoredPrivacy, true);
    const v = activityTimelineView("2026-11-28", at("11:00"));
    assert.equal(v.privacyOn, true);
    assert.equal(v.segments.length, 0);
    assert.equal(timelineContextLine(at("11:00"), "我今天干了啥"), "");
  } finally {
    setPrivacy(false);
  }
});
