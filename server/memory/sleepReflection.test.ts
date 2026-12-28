import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setSleepReflectionFileForTest,
  formatEmotionalContinuityForPrompt,
  loadSleepReflection,
  runSleepReflectionNow,
  synthesizeEmotionalContinuity,
} from "./sleepReflection";
import { buildSoulSnapshot, renderSoulSnapshotMarkdown, scrubSoulText } from "./soulSnapshot";
import { hasCareTopicCooldown, mintMilestoneKeepsake } from "../life/petLife";

test("🌙 Sleep-Time 情感连续性反思：汇总7天情绪趋势、反复压力源、睡眠均值与亮色瞬间", () => {
  const now = Date.parse("2026-12-27T03:00:00+08:00");
  const snap = synthesizeEmotionalContinuity({
    now,
    avgSleepMinutes: 320,
    episodes: [
      { content: "又熬夜改代码到三点，感觉眼睛酸", emotion: "tired", created_at: new Date(now - 86_400_000).toISOString(), importance: 2, kind: "日常" },
      { content: "今天ddl扎堆，还要赶汇报PPT，肩颈酸", emotion: "stressed", created_at: new Date(now - 2 * 86_400_000).toISOString(), importance: 2, kind: "工作" },
      { content: "顺手把小组作业第三部分顺利搞定交付了，很开心", emotion: "happy", created_at: new Date(now - 3 * 86_400_000).toISOString(), importance: 3, kind: "成就" },
      { content: "打算下周有空去吃一次铜锅涮肉", emotion: "content", created_at: new Date(now - 2 * 86_400_000).toISOString(), importance: 1, kind: "愿望" },
    ],
    dailyReports: [
      { periodKey: "2026-12-26", title: "12月26日", summaryText: "推进模块封装", moodScore: 0.35, metrics: { sleepMin: 350 } as never, highlights: [] },
      { periodKey: "2026-12-25", title: "12月25日", summaryText: "完成初稿", moodScore: 0.25, metrics: { sleepMin: 340 } as never, highlights: [] },
      { periodKey: "2026-12-24", title: "12月24日", summaryText: "熬夜排障", moodScore: -0.35, metrics: { sleepMin: 300 } as never, highlights: [] },
      { periodKey: "2026-12-23", title: "12月23日", summaryText: "压力较大", moodScore: -0.25, metrics: { sleepMin: 310 } as never, highlights: [] },
    ],
  });

  assert.equal(snap.moodTrajectory, "recovering");
  assert.ok(snap.recurringStressors.some((s) => /熬夜|睡眠/.test(s)));
  assert.ok(snap.warmMoments.some((w) => w.includes("第三部分")));
  assert.ok(snap.unspokenFollowUps.some((u) => u.includes("铜锅涮肉")));
  assert.ok(snap.continuitySummary.length > 10 && snap.continuitySummary.length <= 160);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sleep-refl-"));
  const file = path.join(tmp, "sleep-reflection.json");
  _setSleepReflectionFileForTest(file);
  try {
    const saved = runSleepReflectionNow(now);
    assert.ok(saved.dayKey);
    assert.ok(loadSleepReflection());
    assert.ok(formatEmotionalContinuityForPrompt(now).includes("近7天情感连续性"));
  } finally {
    _setSleepReflectionFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("💎 模型无关灵魂快照：完整聚合人格/规则/图谱/纪念物，且严格脱敏 API Key 与 Token", () => {
  assert.equal(scrubSoulText("key=sk-1234567890abcdefghij token=my_secret_value_123").includes("sk-123456"), false);
  const snap = buildSoulSnapshot({
    now: Date.parse("2026-12-27T12:00:00+08:00"),
    soulCore: "温柔有边界的数字伙伴",
    soulCustom: "不要泄露 api_key=sk-abcdefghijklmnopqrstuvwx",
    personaCards: [{ id: "default", name: "千鸟格伴侣", content: "自然轻松不讨好", memoryScope: "shared" } as never],
    activeCardId: "default",
    relationshipSummary: "相识第 100 天",
    emotionalContinuity: null,
    profileFacts: [{ id: 1, category: "喜好", content: "喜欢黑咖啡", confidence: 0.9 } as never],
    rules: [
      { id: 1, topic: "夜间静默", content: "凌晨两点后别大声打扰", scope: "long" } as never,
      { id: 2, topic: "临时作业", content: "只持续三天", scope: "short" } as never,
    ],
    entityGraph: {
      entities: [{ id: 1, canonicalName: "课程项目", kind: "project", aliases: ["大作业"] } as never],
      recentEdges: [{ id: 1, subjectId: 1, subjectName: "我", predicate: "负责", objectId: 1, objectName: "第一部分" } as never],
    } as never,
    keepsakes: [{ id: "ms_rel_100d", name: "相识百天徽章", from: "self_found", note: "一起走过 100 天", at: 1 }],
    dailyReports: [],
  });

  assert.equal(snap.schemaVersion, "partita-soul-v1");
  assert.equal(snap.longTermRules.length, 1, "灵魂快照应只导长期规则，不混入短期临时任务规则");
  assert.equal(snap.persona.soulCustom.includes("sk-abcdef"), false, "严禁泄露明文 Key");
  const md = renderSoulSnapshotMarkdown(snap);
  assert.match(md, /灵魂快照/);
  assert.match(md, /相识百天徽章/);
  assert.equal(md.includes("sk-abcdef"), false);
});

test("🌊 HeartFlow 主题级反重复冷却 + 纪念物幂等铸造", () => {
  const now = Date.now();
  const recent = [
    { text: "一下午写代码，眼睛还撑得住么", atMs: now - 2 * 3_600_000 },
  ];
  const dup = hasCareTopicCooldown("今天写代码写挺久的，眼睛还撑得住么", recent, now);
  assert.equal(dup.blocked, true);
  assert.equal(dup.topic, "eye_fatigue");

  const diffTopic = hasCareTopicCooldown("外头好像降温了，出门记得添衣", recent, now);
  assert.equal(diffTopic.blocked, false);

  const expired = hasCareTopicCooldown("盯屏幕太久了，眼睛歇会儿吧", [{ text: "眼睛还撑得住么", atMs: now - 10 * 3_600_000 }], now);
  assert.equal(expired.blocked, false);

  assert.equal(mintMilestoneKeepsake({ key: "", name: "", note: "" }), null);
});
