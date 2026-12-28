import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initMemory, addEpisode, emotionToValence, listStarField } from "../memory";
import { initTodos, addTodo, closeTodo } from "../todos";
import { _resetHealthForTest, _setHealthFileForTest, mergeBackfillSleep } from "../devices/health";
import {
  backfillMissingSleepReports,
  currentPeriodKey,
  generatePeriodicReport,
  getPeriodicReport,
  listPeriodicReports,
  previewDailyReportReadOnly,
  renderReportMarkdown,
  resolvePeriod,
  updateReportOwnerNote,
} from "./periodicReports";

test("📖 金字塔周期报告：日整理 → 周报 → 月报滚雪球聚合 + 批注保留 + Markdown 导出 + 星表效价", async () => {
  initMemory();
  initTodos();

  assert.ok(emotionToValence("happy") > 0.5);
  assert.ok(emotionToValence("sad") < -0.5);
  assert.equal(emotionToValence("neutral"), 0);

  const day1 = "2026-11-10";
  const day2 = "2026-11-11";
  const ep1 = addEpisode("顺利做完实验数据分析，整体推进很稳", {
    type: "经历",
    entities: "实验,数据分析",
    emotion: "happy",
    importance: 4,
    kind: "互动",
    at: "2026-11-10T06:30:00.000Z",
  });
  const ep2 = addEpisode("晚上复盘时有点累但把初稿收尾了", {
    type: "经历",
    entities: "复盘,初稿",
    emotion: "tired",
    importance: 3,
    kind: "互动",
    at: "2026-11-11T13:10:00.000Z",
  });
  assert.ok(ep1 && ep2);

  const stars = listStarField();
  const s1 = stars.find((s) => s.id === ep1!.id);
  assert.ok(s1);
  assert.ok(s1!.valence > 0.5);
  assert.deepEqual(s1!.entities, ["实验", "数据分析"]);

  const tid = addTodo({
    what: "提交实验数据分析小结",
    origin: "told",
    discharge: "at_time",
    confidence: null,
    originNote: "测试",
    dueAt: "2026-11-10T10:00:00.000Z",
  });
  if (tid) closeTodo(tid, "done", "测试完成");

  const r1 = await generatePeriodicReport("daily", day1, {
    force: true,
    tz: "Asia/Shanghai",
    now: Date.parse("2026-11-15T12:00:00+08:00"),
    judge: null,
  });
  assert.ok(r1);
  assert.equal(r1!.granularity, "daily");
  assert.equal(r1!.periodKey, day1);
  assert.ok(r1!.metrics.episodeCount >= 1);
  assert.ok(r1!.moodScore > 0.4);
  assert.ok(r1!.highlights.some((h) => h.episodeId === ep1!.id));

  const noted = updateReportOwnerNote("daily", day1, "今天手感很好，实验推进顺畅");
  assert.equal(noted?.ownerNote, "今天手感很好，实验推进顺畅");
  const regen = await generatePeriodicReport("daily", day1, {
    force: true,
    tz: "Asia/Shanghai",
    now: Date.parse("2026-11-15T12:00:00+08:00"),
    judge: null,
  });
  assert.equal(regen?.ownerNote, "今天手感很好，实验推进顺畅", "重算不应覆盖主人手写批注");

  const weekKey = currentPeriodKey("weekly", Date.parse("2026-11-10T12:00:00+08:00"), "Asia/Shanghai");
  const wPeriod = resolvePeriod("weekly", weekKey, "Asia/Shanghai");
  assert.ok(wPeriod && wPeriod.childKeys.includes(day1) && wPeriod.childKeys.includes(day2));

  const rw = await generatePeriodicReport("weekly", weekKey, {
    force: true,
    tz: "Asia/Shanghai",
    now: Date.parse("2026-11-15T12:00:00+08:00"),
    judge: null,
  });
  assert.ok(rw);
  assert.ok(rw!.metrics.childReportCount >= 2, "周报应自动汇总两天子日报");
  assert.ok(rw!.metrics.episodeCount >= 2);
  assert.ok(getPeriodicReport("daily", day2), "有记录的子日期应自动补建落库");

  const rm = await generatePeriodicReport("monthly", "2026-11", {
    force: true,
    tz: "Asia/Shanghai",
    now: Date.parse("2026-11-20T12:00:00+08:00"),
    judge: null,
  });
  assert.ok(rm && rm.metrics.episodeCount >= 2);

  const dailies = listPeriodicReports("daily", 10);
  assert.ok(dailies.length >= 2);
  const md = renderReportMarkdown(regen!);
  assert.match(md, /# 2026年11月10日/);
  assert.match(md, /今天手感很好/);
  assert.match(md, new RegExp(`#${ep1!.id}`));
});

test("📖 日报高光去噪防宠物独白刷屏 + 延迟补传睡眠自动回填 + 只读实时预览", async () => {
  initMemory();
  initTodos();
  const tmpHealth = fs.mkdtempSync(path.join(os.tmpdir(), "partita-report-health-"));
  _setHealthFileForTest(path.join(tmpHealth, "device-health.json"));
  _resetHealthForTest();

  const targetDay = "2026-11-24";
  try {
    addEpisode("独处时在「桌面角落」盯着空着的星图格发呆：那两格还空着，等他回来一起填。", {
      kind: "自我念想", emotion: "curious", importance: 2, at: "2026-11-24T01:00:00.000Z",
    });
    addEpisode("独处时在「桌面角落」翻着星图空位发呆：两格还空着，先记在心里等他冒头。", {
      kind: "自我念想", emotion: "curious", importance: 2, at: "2026-11-24T02:00:00.000Z",
    });
    addEpisode("独处时在「桌面角落」看着空星图格打盹：那两块空地还是空的。", {
      kind: "自我念想", emotion: "neutral", importance: 2, at: "2026-11-24T03:00:00.000Z",
    });
    addEpisode("[视频·哔哩哔哩 里的「测试直播回放」] 选手打出精彩操作", {
      kind: "互动", emotion: "happy", importance: 3, at: "2026-11-24T05:00:00.000Z",
    });
    addEpisode("完成了课程项目中期架构评审并敲定了接口方案", {
      kind: "互动", emotion: "happy", importance: 3, at: "2026-11-24T07:00:00.000Z",
    });
    addEpisode("晚间去操场慢跑了五公里，整个人轻松很多", {
      kind: "他的事", emotion: "happy", importance: 3, at: "2026-11-24T12:00:00.000Z",
    });

    const r = await generatePeriodicReport("daily", targetDay, {
      force: true,
      tz: "Asia/Shanghai",
      now: Date.parse("2026-11-24T23:55:00+08:00"),
      judge: null,
    });
    assert.ok(r);
    assert.equal(r!.metrics.sleepMin, null);
    assert.ok(r!.highlights.some((h) => h.text.includes("中期架构评审")));
    assert.ok(r!.highlights.some((h) => h.text.includes("慢跑了五公里")));
    assert.ok(!r!.highlights.some((h) => h.text.startsWith("[视频·")), "被动视频片段不应挤占日报高光");
    const soliloquyHits = r!.highlights.filter((h) => h.kind === "自我念想" || h.text.startsWith("独处时在"));
    assert.ok(soliloquyHits.length <= 1, "存在真实互动时，宠物独白高光最多保留 1 条");

    const sleepStart = Date.parse("2026-11-24T01:00:00+08:00");
    const sleepEnd = Date.parse("2026-11-24T08:30:00+08:00");
    mergeBackfillSleep([{ startMs: sleepStart, endMs: sleepEnd }], Date.parse("2026-11-25T11:00:00+08:00"));

    const hydrated = getPeriodicReport("daily", targetDay);
    assert.equal(hydrated?.metrics.sleepMin, 450, "读取时应立即水合延迟补传的睡眠时长");
    const patched = backfillMissingSleepReports(Date.parse("2026-11-25T11:00:00+08:00"), "Asia/Shanghai");
    assert.ok(patched >= 1);

    const preview = previewDailyReportReadOnly("2026-11-25", {
      now: Date.parse("2026-11-25T11:00:00+08:00"),
      tz: "Asia/Shanghai",
    });
    assert.ok(preview);
    assert.equal(preview!.id, 0);
    assert.equal(getPeriodicReport("daily", "2026-11-25"), null);
  } finally {
    _resetHealthForTest();
    _setHealthFileForTest(null);
    fs.rmSync(tmpHealth, { recursive: true, force: true });
  }
});
