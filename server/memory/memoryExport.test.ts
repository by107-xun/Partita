import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { unzipSync } from "fflate";
import {
  _setMemoryControlsFileForTest,
  buildMemoryTransparencyView,
  getMemoryControl,
  memoryControlMultiplier,
  setMemoryControl,
} from "./memoryTransparency";
import { buildSecondBrainMarkdownZip } from "./obsidianExport";

const NOW = Date.parse("2026-12-26T15:00:00+08:00");

test("🔍🔒 记忆透明化：锁死免疫衰减、一键淡化降权且保留原始记忆、来源溯源清晰", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-memctrl-"));
  const file = path.join(dir, "memory-controls.json");
  _setMemoryControlsFileForTest(file);
  try {
    setMemoryControl("fact", 1, "pinned", "核心长期目标", NOW);
    setMemoryControl("fact", 2, "faded", "旧阶段习惯", NOW);
    setMemoryControl("episode", 10, "pinned", "重要里程碑", NOW);

    assert.equal(getMemoryControl("fact", 1), "pinned");
    assert.equal(memoryControlMultiplier("fact", 1), 1.35);
    assert.equal(memoryControlMultiplier("fact", 2), 0.3);

    const view = buildMemoryTransparencyView({
      privacy: false,
      nowMs: NOW,
      facts: [
        { id: 1, category: "其他", content: "最近在准备统计建模竞赛", created_at: "2026-09-01T08:00:00Z", updated_at: "2026-09-01T08:00:00Z" },
        { id: 2, category: "喜好", content: "喜欢喝气泡水", created_at: "2026-10-01T08:00:00Z", updated_at: "2026-10-01T08:00:00Z" },
      ],
      episodes: [
        {
          id: 10, type: "经历", content: "完成了第一份独立调研报告", entities: "调研报告", emotion: "happy",
          importance: 4, created_at: "2026-12-20T10:00:00Z", happened_at: "2026-12-20", time_note: "",
          last_seen: "2026-12-20T10:00:00Z", kind: "互动", self_gist: "夸奖进展顺利", basis: "said", evidence: "",
        },
      ],
    });

    assert.equal(view.pinnedCount, 2);
    assert.equal(view.fadedCount, 1);
    assert.equal(view.facts[0].freshness, "permanent", "被锁死的临时事实应免疫衰减");
    assert.equal(view.facts[1].control, "faded");
    assert.match(view.episodes[0].whyRemembered, /重要度 4\/5/);
  } finally {
    _setMemoryControlsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📚✨ Obsidian 第二大脑 Markdown ZIP 导出：含 YAML/双向链接、默认跳过淡化条目、强制脱敏密钥", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-obsexp-"));
  const file = path.join(dir, "memory-controls.json");
  _setMemoryControlsFileForTest(file);
  try {
    setMemoryControl("fact", 2, "faded", "", NOW);
    const out = buildSecondBrainMarkdownZip({
      privacy: false,
      nowMs: NOW,
      facts: [
        { id: 1, category: "喜好", content: "偏好清爽胶片色调", created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-01T08:00:00Z" },
        { id: 2, category: "其他", content: "应被淡化跳过的测试条目", created_at: "2026-12-02T08:00:00Z", updated_at: "2026-12-02T08:00:00Z" },
        { id: 3, category: "其他", content: "误粘贴测试 sk-1234567890abcdefghijklmnop", created_at: "2026-12-03T08:00:00Z", updated_at: "2026-12-03T08:00:00Z" },
      ],
      episodes: [
        {
          id: 11, type: "计划", content: "计划下周完成课程汇报", entities: "课程汇报", emotion: "calm",
          importance: 3, created_at: "2026-12-21T08:00:00Z", happened_at: "2026-12-21", time_note: "",
          last_seen: "2026-12-21T08:00:00Z", kind: "互动", self_gist: "", basis: "said", evidence: "",
        },
      ],
      campaigns: [
        {
          id: "course:应用统计学", kind: "course", title: "应用统计学", aliases: [], teachers: ["周老师"],
          rooms: ["南楼302"], scheduleText: "周二 08:00-09:40", openTodoCount: 1, doneRecentCount: 0,
          nearestDueAt: "", nearestDueLabel: "", groupNames: ["统计小组群"], folderPaths: ["D:\\Study\\Stat"],
          sessionCount: 0, ranaCount: 0, myDivisionLabel: "第三部分", suggestedGoal: "", suggestedWorkspace: "",
          urgencyScore: 10,
          todos: [{ id: 1, what: "完成第三部分PPT", dueAt: "", dueLabel: "无明确截止", urgent: false, originNote: "", mySlots: ["第三部分"], teammates: [] }],
          recentChats: [], recentFiles: [], sessions: [], ranaItems: [],
        },
      ],
      reports: [],
      ranaItems: [
        {
          itemKey: "b1", kind: "article", platform: "wechat", title: "数据可视化配色指南", author: "设计号",
          url: "https://example.com/color", summary: "强调低饱和度克制配色", takeaways: ["主色不超过两种"],
          topics: ["可视化"], rawSnippet: "", sourceTs: NOW, syncedAt: NOW, memeScanned: false, hits: 0, vec: null,
        },
      ],
    });

    assert.match(out.fileName, /^partita-second-brain-2026-12-26\.zip$/);
    assert.equal(out.stats.facts, 2, "默认跳过 1 条已淡化事实");
    const unzipped = unzipSync(new Uint8Array(out.zipBuffer));
    const idxText = Buffer.from(unzipped["00-Index.md"]).toString("utf8");
    const profText = Buffer.from(unzipped["01-Profile/长期画像与核心记忆.md"]).toString("utf8");
    const campText = Buffer.from(unzipped["02-Courses-Projects/应用统计学.md"]).toString("utf8");

    assert.match(idxText, /\[\[长期画像与核心记忆\]\]/);
    assert.match(idxText, /\[\[应用统计学\]\]/);
    assert.ok(!profText.includes("应被淡化跳过的测试条目"));
    assert.ok(!profText.includes("sk-1234567890abcdefghijklmnop"), "API Key 必须经过脱敏过滤");
    assert.match(campText, /完成第三部分PPT/);

    assert.throws(() => buildSecondBrainMarkdownZip({ privacy: true }), /隐私模式/);
  } finally {
    _setMemoryControlsFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
