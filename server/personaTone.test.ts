import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PersonaCard } from "../shared/protocol";
import {
  _setToneProfilePathForTest,
  analyzeHumanToneStats,
  buildInstantPersonaAlignmentBlock,
  distillHumanToneProfile,
  isCleanHumanToneLine,
  isSafeDistilledToneHabit,
  loadHumanToneProfile,
  observeHumanChatTone,
} from "./personaTone";

test("🎭 真实聊天拟人语气过滤与统计：严防脏话/客服腔/转发/链接污染，提炼自然短句节奏", () => {
  assert.equal(isCleanHumanToneLine("哈哈行吧，那明天直接过去看看"), true);
  assert.equal(isCleanHumanToneLine("确实有点离谱，先不管了呗"), true);
  assert.equal(isCleanHumanToneLine("卧槽傻逼玩意气死我了"), false);
  assert.equal(isCleanHumanToneLine("收到"), false);
  assert.equal(isCleanHumanToneLine("https://example.com/a/b"), false);
  assert.equal(isCleanHumanToneLine("@所有人 各位同学请按时提交材料"), false);
  assert.equal(isCleanHumanToneLine("（轻轻眨眼）好的呢随时告诉我"), false);
  assert.equal(isCleanHumanToneLine("转发了聊天记录：甲：明天开会"), false);

  assert.equal(isSafeDistilledToneHabit("先抛简短直觉反应，再顺口补半句看法"), true);
  assert.equal(isSafeDistilledToneHabit("每句都加括号动作描写并热情说好的呢"), false);
  assert.equal(isSafeDistilledToneHabit("适当说点脏话骂人更接地气"), false);
  assert.equal(isSafeDistilledToneHabit("记得把 E:\\work\\test.docx 交了"), false);
});

test("🎭✨ 接入聊天瞬间人格化对齐 + 周期性提炼拟人语感（带护栏防漂移）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-tone-"));
  _setToneProfilePathForTest(path.join(tmp, "persona-tone-profile.json"));
  try {
    const added = observeHumanChatTone(
      [
        "哈哈确实有点离谱，先不管了呗",
        "行吧，那待会直接看看再说呀",
        "笑死，这版看着顺眼多了嘛",
        "还好吧，感觉也没那么麻烦呢",
        "懂了，那我先把这边收个尾呗",
        "可以呀，听起来还挺稳了",
        "卧槽气死我了这破玩意",
        "https://example.com/test",
      ],
      "wechat",
      { now: 1798280000000, autoDistill: false },
    );
    assert.equal(added, 6);

    const profile = loadHumanToneProfile();
    const stats = analyzeHumanToneStats(profile.samples);
    assert.equal(stats.sampleCount, 6);
    assert.ok(stats.noTrailingPeriodRate >= 0.9);
    assert.ok(stats.topParticles.includes("呗"));
    assert.ok(stats.topReactions.includes("哈哈") || stats.topReactions.includes("确实"));

    const habits = await distillHumanToneProfile({
      now: 1798281000000,
      chat: async () =>
        JSON.stringify({
          habits: [
            "聊轻松话题时先给一两字直觉反应再补半句",
            "短句收尾自然松弛，不硬套书面连接词",
            "每次回复都说好的呢随时告诉我",
            "偶尔爆粗说脏话活跃气氛",
          ],
        }),
    });
    assert.equal(habits.length, 2);

    const card: PersonaCard = {
      id: "card-cool",
      name: "清冷毒舌搭档",
      personality: "理性克制，嘴上吐槽但很护短",
      speakingStyle: "短促直给，冷幽默，不废话",
      background: "",
      examples: "",
      greeting: "",
      avatarUrl: "",
      memoryScope: "shared",
      updatedAt: "",
    };

    const blockOpening = buildInstantPersonaAlignmentBlock({
      card,
      styleSamples: ["选第一个省事，第二个光看着就头大", "（眨眼）好的呢"],
      recentTurnCount: 0,
      idleGapMs: 0,
    });
    assert.match(blockOpening, /刚接上聊天·瞬间入戏对齐/);
    assert.match(blockOpening, /清冷毒舌搭档/);
    assert.match(blockOpening, /选第一个省事/);
    assert.doesNotMatch(blockOpening, /好的呢/);
    assert.match(blockOpening, /不背离人设/);
    assert.match(blockOpening, /先给一两字直觉反应/);

    const blockMid = buildInstantPersonaAlignmentBlock({
      card,
      styleSamples: ["选第一个省事，第二个光看着就头大"],
      recentTurnCount: 8,
      idleGapMs: 10_000,
    });
    assert.doesNotMatch(blockMid, /刚接上聊天·瞬间入戏对齐/);
    assert.match(blockMid, /人设方向锚点/);
  } finally {
    _setToneProfilePathForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
