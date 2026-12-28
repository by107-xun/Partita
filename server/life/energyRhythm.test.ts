import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildEnergyRhythmProfile,
  energyRhythmPromptHint,
  shouldDeferNonUrgentOfferByRhythm,
  type RhythmSampleInput,
} from "./energyRhythm";

test("📈 个人精力节律画像：准确识别黄金专注段、摸鱼高发段与深夜护肝顺延", () => {
  const mk = (day: number, hour: number, channel: string, doing: string): RhythmSampleInput => ({
    fromMs: Date.parse(`2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:15:00+08:00`),
    channel,
    doing,
  });

  const samples: RhythmSampleInput[] = [];
  for (let d = 10; d <= 20; d++) {
    samples.push(mk(d, 10, "screen", "写代码"), mk(d, 10, "screen", "写论文"));
    samples.push(mk(d, 15, "screen", "科研文档"), mk(d, 16, "screen", "写代码"));
    samples.push(mk(d, 13, "media", "看视频"), mk(d, 13, "media", "刷B站"));
    if (d % 2 === 0) samples.push(mk(d, 1, "media", "刷视频"));
  }

  const atPeak = buildEnergyRhythmProfile({
    privacy: false,
    nowMs: Date.parse("2026-12-26T10:30:00+08:00"),
    samples,
    sleepMinutes: 460,
    stressLevel: 35,
  });
  assert.equal(atPeak.privacyMasked, false);
  assert.ok(atPeak.peakHours.includes(10), `peakHours 应包含 10 点，实际 ${atPeak.peakHours}`);
  assert.ok(atPeak.procrastinationHours.includes(13), "13 点刷视频应识别为易摸鱼窗口");
  assert.equal(atPeak.currentBand, "peak");
  assert.equal(shouldDeferNonUrgentOfferByRhythm(atPeak).defer, false);
  assert.match(energyRhythmPromptHint(atPeak), /黄金专注段/);

  const atNight = buildEnergyRhythmProfile({
    privacy: false,
    nowMs: Date.parse("2026-12-26T01:30:00+08:00"),
    samples,
    sleepMinutes: 320,
    stressLevel: 60,
  });
  assert.equal(atNight.currentBand, "late_night_guard");
  const defer = shouldDeferNonUrgentOfferByRhythm(atNight);
  assert.equal(defer.defer, true);
  assert.match(defer.reason, /深夜护肝/);
  assert.match(atNight.sleepDebtHint, /睡眠/);
});

test("🔒 精力节律画像严守隐私模式", () => {
  const masked = buildEnergyRhythmProfile({ privacy: true, nowMs: Date.parse("2026-12-26T10:00:00+08:00") });
  assert.equal(masked.privacyMasked, true);
  assert.equal(masked.totalSamples, 0);
  assert.equal(energyRhythmPromptHint(masked), "");
});
