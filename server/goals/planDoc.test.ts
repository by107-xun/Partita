import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { itemKey, newlyDoneFromDiff, pendingNear, planClause, planItems, repoPlan, shortTitle } from "./planDoc";
import { residueFromLeft } from "./pcResidue";
import { resumeLine, todoAbout } from "./resume";

const T = Date.parse("2026-10-28T15:00:00+08:00");

const plan = (b2: boolean) => [
  "# 小工具方案",
  "## A 读配置 ✅",
  "## B 导出",
  "### B1 导出 CSV ✅",
  `### B2 导出 Excel${b2 ? " ✅" : ""}`,
  "### B3 导出 PDF：要排版",
  "### B4 导出图片",
  "### B5 云端同步（暂缓）",
  "## 远期",
  "- [ ] 手机端",
  "- [ ] 插件",
  "```",
  "### 代码块里的不算 ✅",
  "```",
].join("\n");

test("🗒 刚勾了 B2 → 同一批排在后面、没勾的 B3 B4；暂缓的不算；远期那批没碰过不算", () => {
  const items = planItems(plan(true));
  assert.equal(items.find((i) => i.key.startsWith("代码块")), undefined, "代码块里的不认");
  const r = pendingNear(items, [itemKey("### B2 导出 Excel ✅")]);
  assert.deepEqual(r, { done: ["B2导出Excel"], pending: ["B3导出PDF", "B4导出图片"] });
  assert.deepEqual(pendingNear(items, []).pending, [], "这一趟一项都没勾：什么都不说");
  assert.equal(shortTitle(itemKey("### B3 导出 PDF：要排版")), "B3导出PDF");
});

test("🗒 列表也认：同一缩进、同一个上级；[x] 算勾了、[ ] 算没勾", () => {
  const md = "## 本周\n- [x] 写引言\n- [x] 画图\n  - [ ] 图注\n- [ ] 写结论\n- [ ] 投稿\n## 别的\n- [ ] 不相干";
  const r = pendingNear(planItems(md), [itemKey("- [x] 画图")]);
  assert.deepEqual(r.pending, ["写结论", "投稿"], "子项「图注」不同级、别的标题下的不同批");
});

test("🗒 只认「原来就有、从没勾变成勾了」的行；新写进去就带着 ✅ 的是状态说明，不算", () => {
  const diff = [
    "diff --git a/docs/方案.md b/docs/方案.md", "--- a/docs/方案.md", "+++ b/docs/方案.md", "@@ -5 +5 @@",
    "-### B2 导出 Excel", "+### B2 导出 Excel ✅",
    "+- **见闻库**（存内容）✅：都进同一个库",
    "--- a/README.md", "+++ b/README.md", "@@ -3 +3 @@", "-- [ ] 装依赖", "+- [x] 装依赖",
  ].join("\n");
  assert.deepEqual([...newlyDoneFromDiff(diff)], [["docs/方案.md", ["B2导出Excel✅"]], ["README.md", ["装依赖"]]]);
  assert.equal(planClause([{ doc: "方案.md", done: ["B2导出Excel"], pending: ["B3导出PDF", "B4导出图片"] }]), "方案.md 里刚勾了「B2导出Excel」，同一批还有「B3导出PDF」「B4导出图片」没勾");
  assert.equal(planClause([{ doc: "方案.md", done: ["B2"], pending: [] }]), "");
});

test("🗒 真仓库：提交里勾了 B2 → 找得到 B3 B4；残留待办和回来时那句都用上", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-"));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  try {
    git("init", "-q");
    fs.writeFileSync(path.join(dir, "方案.md"), plan(false));
    git("add", "-A");
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "方案"], { cwd: dir, stdio: "ignore", env: { ...process.env, GIT_AUTHOR_DATE: hourAgo, GIT_COMMITTER_DATE: hourAgo } });
    const since = Date.now() - 60_000;
    fs.writeFileSync(path.join(dir, "方案.md"), plan(true));
    git("add", "-A"); git("commit", "-q", "-m", "做完 B2");
    const ps = repoPlan(dir, since);
    assert.deepEqual(ps, [{ doc: "方案.md", done: ["B2导出Excel"], pending: ["B3导出PDF", "B4导出图片"] }]);
    const left = { key: "写代码：小工具", activity: "写代码", detail: "小工具", stretchMs: 50 * 60_000, leftAt: T };
    assert.deepEqual(residueFromLeft(left, { uncommitted: 0, stillOpen: false, planPending: ps.flatMap((p) => p.pending) }),
      { what: "小工具 方案里同一批还有 2 项没勾（「B3导出PDF」「B4导出图片」）", confidence: 0.6 });
    const sw = { key: "写代码：小工具", activity: "写代码", detail: "小工具", gapMs: 3 * 3600_000 };
    assert.match(resumeLine({ sw, todos: [], trail: { uncommitted: 0 }, plan: planClause(ps) }, T), /回到「小工具」了，上次是今天 12:00，方案\.md 里刚勾了「B2导出Excel」，同一批还有「B3导出PDF」「B4导出图片」没勾。/);
    assert.deepEqual(repoPlan(dir, Date.now() + 60_000), [], "这之后没勾过东西：什么都没有");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🗒 待办跟文件对得上（两字词重合，扩展名不碍事）—— 聊天 / 随身听里来的待办，打开那个文件时会被列出来", () => {
  assert.equal(todoAbout("周五前交期末报告", "期末报告.docx"), true);
  assert.equal(todoAbout("老师说实验数据第二张表再核一遍", "实验数据.xlsx"), true);
  assert.equal(todoAbout("周五前交报告", "报告.docx"), true, "名字短也认（偏松：可能是另一份报告，代价只是回来时多列一条）");
  assert.equal(todoAbout("给妈妈打电话", "期末报告.docx"), false);
});

test("🗒 中间隔着一段正文的是两份列表；「1：名字」这种短标题不在编号处截断", () => {
  const md = "### B\n**清单**\n- [x] 2a：空着的部分\n- [x] 1：计划走到哪了\n- [ ] 观测层补接手机\n\n**做法 = 下面这几条**\n\n1. 每件事维护下一步\n2. 他开始做时给";
  const r = pendingNear(planItems(md), [itemKey("- [x] 1：计划走到哪了")]);
  assert.deepEqual(r, { done: ["1 计划走到哪了"], pending: ["观测层补接手机"] });
});
