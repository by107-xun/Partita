import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { setPrivacy } from "../privacy";
import {
  _resetAmbientWorldForTest,
  isMeaningfulAmbientSpeech,
  recordAmbientBystanderSpeech,
  recordWorldLocationTransition,
  recordWorldWeatherObserved,
} from "./ambientWorld";
import { closeObservedForTest, initObserved, listObserved } from "./store";

const T0 = Date.parse("2026-12-22T09:00:00+08:00");

beforeEach(() => {
  setPrivacy(false);
  _resetAmbientWorldForTest();
  closeObservedForTest();
  assert.equal(initObserved(":memory:"), true);
});

after(() => {
  setPrivacy(false);
  closeObservedForTest();
});

test("ambient 渠道：写入非主人旁人有效对话（localOnly=true），过滤短噪声与重复，尊重隐私开关", () => {
  assert.equal(isMeaningfulAmbientSpeech("嗯嗯好"), false);
  assert.equal(isMeaningfulAmbientSpeech("下午三点实验室要开组会别忘了"), true);

  assert.equal(recordAmbientBystanderSpeech({ text: "明天去图书馆借书吧", isOwner: true, atMs: T0 }), false);
  assert.equal(recordAmbientBystanderSpeech({ text: "帮我查下明天的天气", addressedToPet: true, atMs: T0 }), false);

  assert.equal(recordAmbientBystanderSpeech({
    text: "下午三点实验室要开组会记得带数据",
    speakerLabel: "小林",
    atMs: T0,
  }), true);

  assert.equal(recordAmbientBystanderSpeech({
    text: "下午三点实验室要开组会记得带数据",
    speakerLabel: "小林",
    atMs: T0 + 60_000,
  }), false);

  setPrivacy(true);
  assert.equal(recordAmbientBystanderSpeech({
    text: "周五晚上聚餐定在南门那家店",
    speakerLabel: "小周",
    atMs: T0 + 120_000,
  }), false);
  setPrivacy(false);

  const rows = listObserved({ channel: "ambient" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].localOnly, true);
  assert.match(rows[0].statement, /小林提到：下午三点实验室要开组会/);
});

test("world 渠道：写入每日天气（按时段/显著变化节流）与显著位置变更（localOnly=true）", () => {
  const w1 = recordWorldWeatherObserved({
    tempC: 16, lowC: 10, highC: 19, rainProbPct: 45,
    code: "cloudy", label: "阴", city: "东城", coarseKey: "32.0,118.8",
    tomorrowLabel: "小雨", tomorrowLowC: 9, tomorrowHighC: 14,
  }, T0);
  assert.equal(w1, true);

  const w2 = recordWorldWeatherObserved({
    tempC: 17, lowC: 10, highC: 19,
    code: "cloudy", label: "阴", city: "东城", coarseKey: "32.0,118.8",
  }, T0 + 30 * 60_000);
  assert.equal(w2, false);

  const w3 = recordWorldWeatherObserved({
    tempC: 11, lowC: 10, highC: 19,
    code: "rain", label: "小雨", city: "东城", coarseKey: "32.0,118.8",
  }, T0 + 60 * 60_000);
  assert.equal(w3, true);

  const p1 = recordWorldLocationTransition({
    prevPlace: "北区宿舍", nextPlace: "科技园图书馆",
    prevCoarseKey: "32.0,118.8", nextCoarseKey: "32.1,118.9",
    source: "phone", atMs: T0 + 90 * 60_000,
  });
  assert.equal(p1, true);

  const pDup = recordWorldLocationTransition({
    prevPlace: "科技园图书馆", nextPlace: "科技园图书馆",
    prevCoarseKey: "32.1,118.9", nextCoarseKey: "32.1,118.9",
    source: "phone", atMs: T0 + 92 * 60_000,
  });
  assert.equal(pDup, false);

  setPrivacy(true);
  assert.equal(recordWorldLocationTransition({
    prevPlace: "科技园图书馆", nextPlace: "南站",
    source: "said", atMs: T0 + 120 * 60_000,
  }), false);
  setPrivacy(false);

  const rows = listObserved({ channel: "world" });
  assert.ok(rows.length >= 2);
  const placeRow = rows.find((r) => r.doing === "世界信息·位置变更");
  assert.ok(placeRow);
  assert.equal(placeRow.localOnly, true);
  assert.match(placeRow.statement, /北区宿舍.*科技园图书馆/);
});
