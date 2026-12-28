import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import {
  _setWellnessGuardrailFileForTest,
  assessWellnessGuardrail,
  getWellnessGuardrailPrefs,
  getWellnessGuardrailView,
  maybeRunWarmLightGuardrail,
  saveWellnessGuardrailPrefs,
} from "./wellnessGuardrail";

test("🛡️🌙 体征×屏幕×家居无感护栏：正常不干预、疲劳自动降噪、深夜过载可选调暖灯光且每晚限一次", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-wellness-"));
  _setWellnessGuardrailFileForTest(path.join(tmp, "wellness-guardrail.json"));
  setPrivacy(false);
  try {
    const prefs0 = getWellnessGuardrailPrefs();
    assert.equal(prefs0.quietBubblesEnabled, true);
    assert.equal(prefs0.haWarmLightEnabled, false, "暖光联动默认关闭，避免未授权动灯");

    const dayMs = Date.parse("2026-12-26T15:00:00+08:00");
    const normal = assessWellnessGuardrail({
      now: dayMs,
      privacyOn: false,
      lastSleepMin: 450,
      stressLevel: "normal",
      wristTempDeltaC: 0.1,
      lateNightActiveMin: 0,
      todayTotalScreenMin: 240,
      hour: 15,
    }, prefs0);
    assert.equal(normal.level, "normal");
    assert.equal(normal.quietBubbleMode, false);
    assert.equal(normal.warmLightEligible, false);

    const soft = assessWellnessGuardrail({
      now: Date.parse("2026-12-26T21:30:00+08:00"),
      privacyOn: false,
      lastSleepMin: 305,
      stressLevel: "偏紧",
      wristTempDeltaC: 0.2,
      lateNightActiveMin: 0,
      todayTotalScreenMin: 420,
      hour: 21,
    }, prefs0);
    assert.equal(soft.level, "soft_quiet");
    assert.equal(soft.quietBubbleMode, true);
    assert.equal(soft.gentleBriefingTone, true);
    assert.equal(soft.warmLightEligible, false);

    const lateMs = Date.parse("2026-12-27T00:20:00+08:00");
    const lateOff = assessWellnessGuardrail({
      now: lateMs,
      privacyOn: false,
      lastSleepMin: 310,
      stressLevel: "偏高",
      wristTempDeltaC: 0,
      lateNightActiveMin: 65,
      todayTotalScreenMin: 560,
      hour: 0,
    }, prefs0);
    assert.equal(lateOff.level, "late_overload");
    assert.equal(lateOff.warmLightEligible, false);

    const prefsOn = saveWellnessGuardrailPrefs({ haWarmLightEnabled: true });
    const lateOn = assessWellnessGuardrail({
      now: lateMs,
      privacyOn: false,
      lastSleepMin: 310,
      stressLevel: "偏高",
      wristTempDeltaC: 0,
      lateNightActiveMin: 65,
      todayTotalScreenMin: 560,
      hour: 0,
    }, prefsOn);
    assert.equal(lateOn.warmLightEligible, true);

    const calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];
    const r1 = await maybeRunWarmLightGuardrail({
      now: lateMs,
      assessment: lateOn,
      pickLight: async () => ({
        deviceKey: "d1",
        entityId: "light.desk_lamp",
        alias: "书桌台灯",
        state: "on",
        brightnessPct: 80,
        colorTempKelvin: 5000,
        minKelvin: 2700,
        maxKelvin: 6500,
        supportsColorTemp: true,
        manuallyTouchedRecently: false,
      }),
      callService: async (domain, service, data) => {
        calls.push({ domain, service, data });
        return true;
      },
    });
    assert.equal(r1.triggered, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].data.brightness_pct, 35);
    assert.equal(calls[0].data.color_temp_kelvin, 2700);

    const r2 = await maybeRunWarmLightGuardrail({
      now: lateMs + 20 * 60_000,
      assessment: lateOn,
      pickLight: async () => null,
      callService: async () => true,
    });
    assert.equal(r2.triggered, false);
    assert.equal(r2.reason, "already_done_tonight");

    const privRes = assessWellnessGuardrail({
      now: lateMs,
      privacyOn: true,
      lastSleepMin: 240,
      stressLevel: "high",
      wristTempDeltaC: 1.0,
      lateNightActiveMin: 120,
      todayTotalScreenMin: 700,
      hour: 1,
    }, prefsOn);
    assert.equal(privRes.level, "normal");

    setPrivacy(true);
    const maskedView = getWellnessGuardrailView(lateMs);
    assert.equal(maskedView.privacyMasked, true);
    assert.equal(maskedView.signals.lastSleepMin, null);
    assert.equal(maskedView.prefs.haWarmLightEnabled, true);
  } finally {
    setPrivacy(false);
    _setWellnessGuardrailFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
