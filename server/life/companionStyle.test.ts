import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setCompanionStyleFileForTest,
  buildCompanionStylePrompt,
  buildIndependentLifeBeat,
  buildOutfitWeatherHint,
  getCompanionStyleConfig,
  resolveEffectiveSceneMode,
  saveCompanionStyleConfig,
} from "./companionStyle";

test("🎚️ 5 轴陪伴风格持久化、预设切换与区间夹紧", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-style-"));
  const file = path.join(dir, "companion-style.json");
  _setCompanionStyleFileForTest(file);
  try {
    const def = getCompanionStyleConfig();
    assert.equal(def.sceneMode, "auto");
    assert.equal(def.axes.chattiness, 55);

    const strict = saveCompanionStyleConfig({ preset: "strict_ddl_coach" });
    assert.equal(strict.axes.ddlStrictness, 92);
    assert.equal(strict.axes.lateNightFirmness, 90);

    const custom = saveCompanionStyleConfig({ axes: { chattiness: 180, teasing: -20 }, sceneMode: "deep_focus" });
    assert.equal(custom.axes.chattiness, 100, "超过 100 应夹紧到 100");
    assert.equal(custom.axes.teasing, 0, "小于 0 应夹紧到 0");
    assert.equal(custom.sceneMode, "deep_focus");

    _setCompanionStyleFileForTest(file);
    const reloaded = getCompanionStyleConfig();
    assert.equal(reloaded.sceneMode, "deep_focus");
    assert.equal(reloaded.axes.chattiness, 100);
  } finally {
    _setCompanionStyleFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎭 场景自动切档：开会/深夜/专注/周末自动解析且生成自然提示词", () => {
  const cfg = {
    version: 1 as const,
    sceneMode: "auto" as const,
    axes: { chattiness: 50, teasing: 35, ddlStrictness: 80, empathyFirst: 75, lateNightFirmness: 85 },
    outfitWeatherNudge: true,
    independentLifeBeats: true,
    updatedAt: 0,
  };
  const meeting = resolveEffectiveSceneMode({ inMeetingOrClass: true, nowMs: Date.parse("2026-12-24T10:00:00+08:00") }, cfg);
  assert.equal(meeting.effective, "class_meeting");
  assert.equal(meeting.suppressNonUrgent, true);

  const late = resolveEffectiveSceneMode({ nowMs: Date.parse("2026-12-25T01:15:00+08:00") }, cfg);
  assert.equal(late.effective, "late_night");
  assert.equal(late.suppressNonUrgent, true);

  const focus = resolveEffectiveSceneMode({ deepFocus: true, nowMs: Date.parse("2026-12-24T15:00:00+08:00") }, cfg);
  assert.equal(focus.effective, "deep_focus");
  assert.equal(focus.suppressNonUrgent, true);

  const wknd = resolveEffectiveSceneMode({ nowMs: Date.parse("2026-12-26T15:00:00+08:00") }, cfg);
  assert.equal(wknd.effective, "relaxed_weekend");
  assert.equal(wknd.suppressNonUrgent, false);

  const prompt = buildCompanionStylePrompt({ nowMs: Date.parse("2026-12-25T01:15:00+08:00") }, cfg);
  assert.match(prompt, /深夜护肝守夜/);
  assert.match(prompt, /强硬/);
});

test("🧥🐾 天气换装灵感与独立生活微节拍（与打字解耦）", () => {
  const cold = buildOutfitWeatherHint({ tempC: 5, label: "小雨", code: "rain" } as any);
  assert.equal(cold.seasonTag, "winter");
  assert.match(cold.suggestion, /冬装/);

  const hot = buildOutfitWeatherHint({ tempC: 29, label: "晴", code: "clear" } as any);
  assert.equal(hot.seasonTag, "summer");
  assert.match(hot.suggestion, /夏装/);

  const rainBeat = buildIndependentLifeBeat({
    nowMs: Date.parse("2026-12-26T15:00:00+08:00"),
    weather: { tempC: 10, label: "中雨", code: "rain" } as any,
  });
  assert.equal(rainBeat.source, "weather");
  assert.match(rainBeat.label, /雨/);

  const ranaBeat = buildIndependentLifeBeat({
    nowMs: Date.parse("2026-12-26T16:00:00+08:00"),
    weather: { tempC: 12, label: "晴", code: "clear" } as any,
    ranaTopics: ["可视化设计"],
    privacy: false,
  });
  assert.equal(ranaBeat.source, "rana");
  assert.match(ranaBeat.label, /可视化设计/);
});
