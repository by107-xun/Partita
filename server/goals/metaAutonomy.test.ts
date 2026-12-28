import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { DesktopCommandPayload } from "../../shared/protocol";
import {
  _setMetaFileForTest,
  calmDownMeta,
  evaluateMetaSafety,
  getMetaStatePayload,
  planGentleAmbientLightTweak,
  restoreMetaAmbientLight,
  runMetaAutonomyTick,
  setMetaSettings,
} from "./metaAutonomy";

test("✨ Meta 四道硬安全护栏：默认关、隐私/旁人/会议/游戏/睡眠/冷却/日上限/别闹了一律拦截", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-meta-"));
  _setMetaFileForTest(path.join(dir, "meta.json"));
  const now = Date.parse("2026-12-10T20:00:00+08:00");
  const cleanCtx = {
    privacyOn: false,
    othersPresent: false,
    inMeetingOrClass: false,
    inGameOrFocus: false,
    isSleeping: false,
    petReplying: false,
    ownerSeated: true,
    atHome: true,
    now,
  };
  try {
    assert.equal(evaluateMetaSafety(cleanCtx).reason, "meta_disabled");
    setMetaSettings({ enabled: true }, now);
    assert.equal(evaluateMetaSafety(cleanCtx).allowed, true);
    assert.equal(evaluateMetaSafety({ ...cleanCtx, privacyOn: true }).reason, "privacy_on");
    assert.equal(evaluateMetaSafety({ ...cleanCtx, othersPresent: true }).reason, "others_present");
    assert.equal(evaluateMetaSafety({ ...cleanCtx, inMeetingOrClass: true }).reason, "meeting_or_class");
    assert.equal(evaluateMetaSafety({ ...cleanCtx, inGameOrFocus: true }).reason, "game_or_focus");
    assert.equal(evaluateMetaSafety({ ...cleanCtx, isSleeping: true }).reason, "sleeping");
    assert.equal(evaluateMetaSafety({ ...cleanCtx, ownerSeated: false }).reason, "owner_not_seated");
    calmDownMeta(now);
    assert.equal(evaluateMetaSafety({ ...cleanCtx, now: now + 60_000 }).reason, "silenced_by_owner");
  } finally {
    _setMetaFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("💡 Meta 中度氛围灯：只柔和微调已开着的灯、记录原始快照、必发明确提醒，并可一键 100% 还原", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-meta-light-"));
  _setMetaFileForTest(path.join(dir, "meta.json"));
  const now = Date.parse("2026-12-10T20:30:00+08:00");
  try {
    setMetaSettings({ enabled: true, allowAmbientLight: true, allowEdgeMove: false }, now);

    assert.equal(planGentleAmbientLightTweak({ deviceKey: "d1", entityId: "light.desk", alias: "桌灯", state: "off" }), null);
    assert.equal(planGentleAmbientLightTweak({ deviceKey: "d1", entityId: "light.desk", alias: "桌灯", state: "on", manuallyTouchedRecently: true }), null);

    const notices: string[] = [];
    const cmds: DesktopCommandPayload[] = [];
    const haCalls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];

    const tick = await runMetaAutonomyTick({
      safety: {
        privacyOn: false,
        othersPresent: false,
        inMeetingOrClass: false,
        inGameOrFocus: false,
        isSleeping: false,
        petReplying: false,
        ownerSeated: true,
        atHome: true,
        now,
      },
      sendDesktopCommand: (c) => cmds.push(c),
      sendSilentNotice: (t) => notices.push(t),
      pickAmbientLight: async () => ({
        deviceKey: "d1",
        entityId: "light.desk",
        alias: "桌灯",
        state: "on",
        brightnessPct: 70,
        colorTempKelvin: 4200,
        minKelvin: 2700,
        maxKelvin: 6500,
        supportsColorTemp: true,
      }),
      callLightService: async (entityId, params) => {
        haCalls.push({ domain: "light", service: "turn_on", data: { entity_id: entityId, ...params } });
        return true;
      },
      rng: () => 0.99,
    });

    assert.equal(tick.acted, true);
    assert.equal(tick.reason, "ambient_light");
    assert.equal(notices.length, 1, "必须有明确知晓提醒");
    assert.match(notices[0], /桌灯.*恢复灯光/);
    assert.equal(getMetaStatePayload(now).canRestoreLight, true);
    assert.equal(haCalls[0].data.brightness_pct, 60);
    assert.equal(haCalls[0].data.color_temp_kelvin, 3850);

    const tick2 = await runMetaAutonomyTick({
      safety: {
        privacyOn: false, othersPresent: false, inMeetingOrClass: false,
        inGameOrFocus: false, isSleeping: false, petReplying: false, ownerSeated: true, atHome: true,
        now: now + 5 * 60_000,
      },
      sendDesktopCommand: () => {},
      sendSilentNotice: () => {},
    });
    assert.equal(tick2.acted, false);
    assert.equal(tick2.reason, "cooldown");

    const res = await restoreMetaAmbientLight(async (domain, service, data) => {
      haCalls.push({ domain, service, data });
      return true;
    }, now + 10_000);
    assert.equal(res.restored, true);
    assert.equal(haCalls[1].data.brightness_pct, 70);
    assert.equal(haCalls[1].data.color_temp_kelvin, 4200);
    assert.equal(getMetaStatePayload(now + 10_000).canRestoreLight, false);
  } finally {
    _setMetaFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
