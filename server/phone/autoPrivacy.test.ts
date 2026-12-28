import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { BrainToPhone } from "../../shared/protocol";
import { privacyOn, setPrivacy } from "../privacy";
import type { Stay } from "../whereTrail";
import {
  _resetAutoPrivacyForTest,
  autoPrivacyStateView,
  clusterFrequentPlaces,
  getAutoPrivacyConfig,
  handleZonePrivacyState,
  isZonePrivacyActive,
  overrideZonePrivacyFromConsole,
  saveAutoPrivacyConfig,
  watchEffectivePrivacy,
} from "./autoPrivacy";
import type { PhoneSession } from "./session";

const T0 = Date.parse("2026-12-06T09:00:00+08:00");

function makeStay(lat: number, lon: number, from: number, durMin: number, poi?: string, place?: string): Stay {
  return {
    lat,
    lon,
    from,
    last: from + durMin * 60_000,
    left: from + durMin * 60_000,
    ...(poi ? { poi } : {}),
    ...(place ? { place } : {}),
  };
}

test("🔒 clusterFrequentPlaces：过滤短停留、聚类高频地点、排除已添加地点", () => {
  const stays: Stay[] = [
    makeStay(31.2000, 121.4000, T0 - 3 * 86_400_000, 120, "科技园办公区"),
    makeStay(31.2002, 121.4001, T0 - 2 * 86_400_000, 150, "科技园办公区"),
    makeStay(31.1999, 121.3998, T0 - 1 * 86_400_000, 180, "科技园办公区"),
    makeStay(31.2500, 121.4500, T0 - 1 * 86_400_000, 60, "市图书馆"),
    makeStay(31.3000, 121.5000, T0 - 1 * 86_400_000, 5, "地铁站"),
  ];
  const cands = clusterFrequentPlaces(stays, [], T0);
  assert.equal(cands.length, 2);
  assert.equal(cands[0].name, "科技园办公区");
  assert.equal(cands[0].days, 3);
  assert.equal(cands[0].visits, 3);
  assert.equal(cands[0].avgMin, 150);
  assert.equal(cands[1].name, "市图书馆");

  const afterAdd = clusterFrequentPlaces(
    stays,
    [{ id: "ap_1", name: "办公区", enabled: true, lat: 31.2000, lon: 121.4000, radiusM: 200 }],
    T0,
  );
  assert.equal(afterAdd.length, 1);
  assert.equal(afterAdd[0].name, "市图书馆");
});

test("🔒 saveAutoPrivacyConfig + handleZonePrivacyState：进出圈、下班尾巴提醒、默认不关停家里电脑", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-privacy-"));
  const cfgPath = path.join(dir, "auto-privacy.json");
  const prevPrivacy = privacyOn();
  setPrivacy(false);
  _resetAutoPrivacyForTest(cfgPath);

  try {
    const saved = saveAutoPrivacyConfig({
      places: [
        {
          id: "ap_office",
          name: "办公园区",
          enabled: true,
          lat: 31.2000,
          lon: 121.4000,
          radiusM: 200,
          exitNoteReminder: true,
        },
      ],
      syncPcPrivacyOnZone: false,
    }, T0);
    assert.equal(saved.places.length, 1);
    assert.equal(getAutoPrivacyConfig().places[0].name, "办公园区");

    const sent: BrainToPhone[] = [];
    const fakeSession = {
      id: "phone-1",
      deviceKind: "phone",
      closed: false,
      send(m: BrainToPhone) { sent.push(m); },
    } as unknown as PhoneSession;

    handleZonePrivacyState({ active: true, placeId: "ap_office", reason: "enter", at: T0 + 1000 }, fakeSession, T0 + 1000);
    assert.equal(isZonePrivacyActive(), true);
    assert.equal(watchEffectivePrivacy(), true);
    assert.equal(privacyOn(), false);
    assert.equal(autoPrivacyStateView(T0 + 2000).activePlaceName, "办公园区");

    handleZonePrivacyState({ active: false, placeId: "ap_office", reason: "exit", at: T0 + 60_000 }, fakeSession, T0 + 60_000);
    assert.equal(isZonePrivacyActive(), false);
    assert.equal(watchEffectivePrivacy(), false);
    assert.ok(sent.some((m) => m.type === "notice" && m.text.includes("工作尾巴")));

    handleZonePrivacyState({ active: true, placeId: "ap_office", reason: "enter", at: T0 + 120_000 }, fakeSession, T0 + 120_000);
    assert.equal(isZonePrivacyActive(), true);
    const afterOverride = overrideZonePrivacyFromConsole(T0 + 125_000);
    assert.equal(afterOverride.zoneActive, false);
    assert.equal(afterOverride.lastReason, "temp_override");
    assert.equal(isZonePrivacyActive(), false);

    handleZonePrivacyState({ active: true, placeId: "ap_office", reason: "enter", at: T0 + 130_000 }, fakeSession, T0 + 130_000);
    assert.equal(isZonePrivacyActive(), true);
    saveAutoPrivacyConfig({ places: [], syncPcPrivacyOnZone: false }, T0 + 135_000);
    assert.equal(isZonePrivacyActive(), false);
  } finally {
    setPrivacy(prevPrivacy);
    _resetAutoPrivacyForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
