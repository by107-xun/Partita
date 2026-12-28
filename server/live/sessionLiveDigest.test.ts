import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLiveSessionDigestFromLines } from "./sessionLiveDigest";

test("🎙📋 课会进行中实时要点与追问：提取滚动要点、现场提问并生成启发追问", () => {
  const now = Date.parse("2026-12-16T10:30:00+08:00");
  const sinceMs = now - 25 * 60_000;
  const lines = [
    { atMs: sinceMs + 60_000, text: "同学们我们今天核心讲一下临床试验的样本量估算方法，重点看非劣效边界的设定" },
    { atMs: sinceMs + 180_000, text: "临床试验里如果样本量不足，统计检验效能会下降到 65% 以下，这是最常见的问题" },
    { atMs: sinceMs + 300_000, text: "大家思考一下，为什么在多中心临床试验中分层随机比简单随机更能控制混杂偏倚？" },
    { atMs: sinceMs + 420_000, text: "第二点要注意终点指标的选择，主要终点和次要终点必须在方案锁定前写清楚" },
    { atMs: sinceMs + 500_000, text: "这个我记一下", self: true },
  ];

  const digest = buildLiveSessionDigestFromLines({ scene: "上课", sinceMs, now, lines, pendingAudio: 1 });
  assert.equal(digest.active, true);
  assert.equal(digest.scene, "上课");
  assert.equal(digest.durationMin, 25);
  assert.equal(digest.pendingAudio, 1);
  assert.ok(digest.points.length >= 2, "应提取出多条核心滚动要点");
  assert.equal(digest.heardQuestions.length, 1, "应识别出现场提出的思考题");
  assert.match(digest.heardQuestions[0].text, /分层随机/);
  assert.ok(digest.suggestedAsks.length >= 1, "应生成至少 1 条建议追问");

  const idle = buildLiveSessionDigestFromLines({ scene: null, sinceMs: 0, now, lines: [] });
  assert.equal(idle.active, false);
});
