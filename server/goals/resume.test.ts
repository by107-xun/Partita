import assert from "node:assert/strict";
import { test } from "node:test";
import { repoRootOf } from "../terminalProject";
import { noteSustainTick, resetGoalsForTest } from "./ownerGoals";
import { RESUME_COOLDOWN_MS, RESUME_GAP_MS, _resetResumeForTest, resumeFor, resumeLine, todoAbout } from "./resume";

const T = Date.parse("2026-10-27T20:00:00+08:00");
const H = 3600_000;
const sw = (gapMs: number | null) => ({ key: "敲命令行：小鱼塘", activity: "敲命令行", detail: "小鱼塘", gapMs });

test("↩ 切进一件事：上一下不是它才算切进；带上隔了多久（从没碰过 = null）", () => {
  resetGoalsForTest();
  const first = noteSustainTick({ activity: "敲命令行", detail: "小鱼塘" }, 0.5, T);
  assert.deepEqual(first, { key: "敲命令行：小鱼塘", activity: "敲命令行", detail: "小鱼塘", gapMs: null });
  assert.equal(noteSustainTick({ activity: "敲命令行", detail: "小鱼塘" }, 0.5, T + 30_000), null, "接着做不算切进");
  noteSustainTick({ activity: "看视频", detail: "某系列" }, 0.5, T + 60_000);
  const back = noteSustainTick({ activity: "敲命令行", detail: "小鱼塘" }, 0.5, T + 2 * H);
  assert.equal(back?.gapMs, 2 * H - 30_000, "从上次最后在做那一下算起");
  noteSustainTick({ activity: "看视频" }, 0.5, T + 3 * H);
  assert.ok(noteSustainTick({ activity: "敲命令行", detail: "小鱼塘" }, 0.5, T + 3 * H + 30_000), "断开后再回来也算切进");
});

test("↩ 有半路的证据才说：相关待办 / 没提交的改动；光是隔了很久、或者只有一个提交，不说", () => {
  const trail = { lastCommit: { subject: "加了回复推荐先查", at: T - 20 * H }, uncommitted: 3 };
  const line = resumeLine({ sw: sw(26 * H), todos: [], trail }, T);
  assert.match(line, /回到「小鱼塘」了，上次是昨天/);
  assert.match(line, /最后一个提交是「加了回复推荐先查」/);
  assert.match(line, /还有 3 个文件改了没提交/);
  assert.equal(resumeLine({ sw: sw(20 * H), todos: [], trail: { ...trail, uncommitted: 0 } }, T), "", "全提交了 = 没停在半路");
  assert.equal(resumeLine({ sw: sw(20 * H), todos: [], trail: null }, T), "", "什么证据都没有");
  assert.match(resumeLine({ sw: sw(5 * H), todos: ["小鱼塘周五前交演示"], trail: null }, T), /还挂着：「小鱼塘周五前交演示」/);
});

test("↩ 来回切（隔得不够久）不说；同一件事说过一次，几个小时内不再说", () => {
  const todos = ["小鱼塘周五前交演示"];
  assert.equal(resumeLine({ sw: sw(RESUME_GAP_MS - 1), todos, trail: null }, T), "");
  assert.equal(resumeLine({ sw: sw(null), todos, trail: null }, T), "", "从没碰过 = 不是回来");
  assert.equal(resumeLine({ sw: sw(5 * H), todos, trail: null, lastTold: T - RESUME_COOLDOWN_MS + 1 }, T), "");
  assert.notEqual(resumeLine({ sw: sw(5 * H), todos, trail: null, lastTold: T - RESUME_COOLDOWN_MS - 1 }, T), "");
});

test("↩ 待办跟这件事有没有关：事名出现在待办里（不分大小写）/ 两字词重合够高", () => {
  assert.equal(todoAbout("给 Partita 写周报", "partita"), true);
  assert.equal(todoAbout("整理读书报告的引用", "读书报告"), true);
  assert.equal(todoAbout("取快递", "小鱼塘"), false);
});

test("↩ 开关没开就什么都不说", () => {
  const was = process.env.PARTITA_RESUME;
  delete process.env.PARTITA_RESUME;
  try {
    _resetResumeForTest();
    assert.equal(resumeFor(sw(5 * H), [{ what: "小鱼塘周五前交演示" }], "", T), "");
  } finally { if (was !== undefined) process.env.PARTITA_RESUME = was; }
});

test("↩ 仓库根：往上找到有 .git 的那层；找不到 = undefined", () => {
  const repos = new Set(["E:\\code\\小鱼塘"]);
  assert.equal(repoRootOf("E:\\code\\小鱼塘\\src\\ui", (d) => repos.has(d)), "E:\\code\\小鱼塘");
  assert.equal(repoRootOf("E:\\别处\\文件夹", (d) => repos.has(d)), undefined);
});
