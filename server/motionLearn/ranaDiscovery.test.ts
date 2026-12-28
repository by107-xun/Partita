import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
  _setMotionLearnFileForTest,
  decideMotionIdea,
  extractMotionIdeasFromRanaItems,
  getMotionLearnState,
  patchMotionLearnPrefs,
  type RawRanaSearchItem,
} from "./ranaDiscovery";

let tmpDir = "";

describe("✨ P3: rana 收藏动作灵感发现与额度护栏", () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-mlearn-"));
    _setMotionLearnFileForTest(path.join(tmpDir, "state.json"));
  });

  afterEach(() => {
    _setMotionLearnFileForTest(null);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
  });

  test("从 rana 收藏筛选可学动作灵感：精准命中手势舞/伸懒腰/探头，过滤掉技术教程与论文", () => {
    const items: RawRanaSearchItem[] = [
      { item: { id: "1", platform: "bilibili", title: "超可爱手指舞比心教程慢放", url: "https://b23.tv/1" } },
      { item: { id: "2", platform: "douyin", title: "橘猫早晨伸懒腰打哈欠合集", url: "https://douyin.com/2" } },
      { item: { id: "3", platform: "bilibili", title: "TypeScript 泛型代码架构深度解析", url: "https://b23.tv/3" } },
      { item: { id: "4", platform: "wechat", title: "2026考研真题汇总", url: "https://mp.weixin.qq.com/4" } },
      { item: { id: "5", platform: "bilibili", title: "MMD动作配布 超甜元气宅舞", url: "https://b23.tv/5" } },
    ];
    const ideas = extractMotionIdeasFromRanaItems(items, new Set());
    assert.equal(ideas.length, 3);
    assert.deepEqual(ideas.map((i) => i.suggestedSlot), ["heart", "stretch", "dance"]);
    const again = extractMotionIdeasFromRanaItems(items, new Set(ideas.map((i) => i.sourceKey)));
    assert.equal(again.length, 0);
  });

  test("默认三开关全关 + 每日额度上限硬守护", () => {
    const init = getMotionLearnState();
    assert.equal(init.prefs.enabled, false);
    assert.equal(init.prefs.fromRana, false);
    assert.equal(init.prefs.allow2dAiGen, false);
    assert.equal(init.prefs.dailyQuotaMax, 1);

    const stFile = path.join(tmpDir, "state.json");
    const seeded = extractMotionIdeasFromRanaItems(
      [
        { item: { id: "a", platform: "bilibili", title: "可爱比心手势舞", url: "https://b23.tv/a" } },
        { item: { id: "b", platform: "douyin", title: "猫猫探头暗中观察", url: "https://douyin.com/b" } },
      ],
      new Set(),
    );
    fs.writeFileSync(stFile, JSON.stringify({ version: 1, prefs: init.prefs, ideas: seeded, lastScanAt: 0 }), "utf8");

    const blocked = decideMotionIdea(seeded[0].id, "learn", { recordMemory: false });
    assert.equal(blocked.ok, false);
    assert.match(blocked.message, /总开关/);

    patchMotionLearnPrefs({ enabled: true, fromRana: true, dailyQuotaMax: 1 });
    const ok1 = decideMotionIdea(seeded[0].id, "learn", { recordMemory: false });
    assert.equal(ok1.ok, true);
    assert.equal(ok1.quotaRemaining, 0);
    assert.ok(ok1.item?.learnedPrompt?.includes("固定机位"));

    const over = decideMotionIdea(seeded[1].id, "learn", { recordMemory: false });
    assert.equal(over.ok, false);
    assert.match(over.message, /额度已达上限/);

    const skip = decideMotionIdea(seeded[1].id, "dismiss", { recordMemory: false });
    assert.equal(skip.ok, true);
    assert.equal(skip.item?.status, "dismissed");
  });
});
