import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amendToolRun, closeWorklog, countRunsSince, initWorklog, lastOwnJob, lastUnfinishedTaskId, lastWorkRun, logToolRun,
  noteOwnJob, pruneWorklog,
  recentOwnJobs, recentToolRuns, setToolFeedback, toolStats,
} from "./worklog";

function fresh(): void { closeWorklog(); initWorklog(":memory:"); }

test("做事的账记得下每次动手的成败，并按工具统计", () => {
  fresh();
  try {
    logToolRun({ tool: "work", arg: "打包", ok: true, ms: 120, result: "构建通过" });
    logToolRun({ tool: "work", arg: "打包", ok: false, ms: 90, note: "退出码 1" });
    logToolRun({ tool: "search", arg: "今天天气", ok: true, result: "命中 5 条" });

    const s = toolStats("work");
    assert.equal(s.runs, 2);
    assert.equal(s.ok, 1);
    assert.equal(s.fail, 1);
    assert.equal(s.lastFailNote, "退出码 1");
    assert.equal(toolStats("search").runs, 1);
    assert.equal(toolStats("screen").runs, 0);
  } finally { closeWorklog(); }
});

test("同一个工具能按具体对象分开算账", () => {
  fresh();
  try {
    logToolRun({ tool: "work", arg: "打包", ok: true });
    logToolRun({ tool: "work", arg: "打包", ok: true });
    logToolRun({ tool: "work", arg: "拉代码", ok: false, note: "网络不通" });

    assert.equal(toolStats("work").runs, 3);
    assert.equal(toolStats("work", 30, "打包").runs, 2);
    assert.equal(toolStats("work", 30, "打包").fail, 0);
    assert.equal(toolStats("work", 30, "拉代码").lastFailNote, "网络不通");
  } finally { closeWorklog(); }
});

test("主人的反馈单独记，不改成败", () => {
  fresh();
  try {
    const id = logToolRun({ tool: "search", arg: "谁赢了", ok: true, result: "命中 3 条" });
    setToolFeedback(id, "bad");

    const s = toolStats("search");
    assert.equal(s.ok, 1, "主人说不对，不等于工具没跑通");
    assert.equal(s.bad, 1);
    assert.equal(s.good, 0);
    assert.equal(recentToolRuns(10, "search")[0]?.feedback, "bad");
  } finally { closeWorklog(); }
});

test("过期的账会清掉，这是账不是档案", () => {
  fresh();
  try {
    logToolRun({ tool: "search", arg: "旧的", ok: true, at: Date.now() - 200 * 86400_000 });
    logToolRun({ tool: "search", arg: "新的", ok: true });

    assert.equal(pruneWorklog(90), 1, "两百天前那条该清掉");
    assert.deepEqual(recentToolRuns(10).map((r) => r.arg), ["新的"]);
    assert.equal(pruneWorklog(0), 0, "keepDays 传 0 也不许把账一把抹了——最少留一天");
  } finally { closeWorklog(); }
});

test("没开库时记账静默跳过，绝不挡住干活", () => {
  closeWorklog();
  assert.equal(logToolRun({ tool: "search", arg: "x", ok: true }), 0);
  assert.deepEqual(recentToolRuns(10), []);
  assert.equal(toolStats("search").runs, 0);
  assert.doesNotThrow(() => setToolFeedback(1, "good"));
});

test("★ 配额是从账本【现算】的 —— 不另立一个会漂、会随重启归零的计数器", () => {
  fresh();
  try {
    const now = Date.now();
    const since = now - 3600_000;
    logToolRun({ tool: "mcp:文件:write", arg: "a", ok: true, at: now - 60_000 });
    logToolRun({ tool: "mcp:文件:write", arg: "b", ok: false, at: now - 30_000 });
    logToolRun({ tool: "mcp:邮件:send", arg: "c", ok: true, at: now - 10_000 });
    logToolRun({ tool: "mcp:文件:write", arg: "老黄历", ok: true, at: since - 60_000 });

    assert.equal(countRunsSince(since, ["mcp:文件:write"]), 2, "更早的那笔不该算进今天");
    assert.equal(countRunsSince(since, ["mcp:文件:write", "mcp:邮件:send"]), 3);
  } finally { closeWorklog(); }
});

test("★ 砸了的也算一次 —— 配额管的是【动了多少次手】，不是成了多少次", () => {
  fresh();
  try {
    const now = Date.now();
    logToolRun({ tool: "mcp:x:run", ok: false, at: now - 1000 });
    assert.equal(countRunsSince(now - 60_000, ["mcp:x:run"]), 1,
      "失败的调用一样花了时间、一样可能有副作用，不能白送一次额度");
  } finally { closeWorklog(); }
});

test("一个能力都没有时是 0，不是崩", () => {
  fresh();
  try {
    assert.equal(countRunsSince(Date.now() - 60_000, []), 0);
  } finally { closeWorklog(); }
});

test("★ 「再试试」要跨得过大脑重启 —— 内存里的记录早没了，账本还在", () => {
  fresh();
  try {
    const now = Date.now();
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: false, note: "它说被权限挡住了", taskId: "7", at: now - 60_000 });
    assert.equal(lastUnfinishedTaskId(), "7");
  } finally { closeWorklog(); }
});

test("办成了的活别莫名其妙又跑一遍", () => {
  fresh();
  try {
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: true, taskId: "8", at: Date.now() - 1000 });
    assert.equal(lastUnfinishedTaskId(), "", "最近这一件是成的，就没什么可重试的");
  } finally { closeWorklog(); }
});

test("★ 只看最近那一件 —— 更早失败过不代表现在要重跑", () => {
  fresh();
  try {
    const now = Date.now();
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: false, taskId: "1", at: now - 300_000 });
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: true, taskId: "2", at: now - 1000 });
    assert.equal(lastUnfinishedTaskId(), "");
  } finally { closeWorklog(); }
});

test("太久以前的不算", () => {
  fresh();
  try {
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: false, taskId: "9", at: Date.now() - 8 * 3600_000 });
    assert.equal(lastUnfinishedTaskId(), "");
  } finally { closeWorklog(); }
});

test("★ 一小时前失败的还算数 —— 主人常常隔一阵才说「再试试」", () => {
  fresh();
  try {
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: false, taskId: "10", at: Date.now() - 65 * 60_000 });
    assert.equal(lastUnfinishedTaskId(), "10");
  } finally { closeWorklog(); }
});

test("★ 门卫和重试必须读同一行 —— 真机栽过：两边查出来不是同一件活", () => {
  fresh();
  try {
    const now = Date.now();
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: false, taskId: "7", at: now - 10 * 3600_000 });
    assert.equal(lastUnfinishedTaskId(), "", "隔太久了，别替主人做主直接重跑");
    const r = lastWorkRun();
    assert.equal(r?.taskId, "7");
    assert.equal(r?.ok, false);
  } finally { closeWorklog(); }
});

test("办成了的那件也要认得出来 —— 不重跑，但得说得出是哪件", () => {
  fresh();
  try {
    logToolRun({ tool: "work", arg: "干活的手·结果", ok: true, taskId: "8", at: Date.now() - 1000 });
    assert.equal(lastUnfinishedTaskId(), "");
    assert.equal(lastWorkRun()?.taskId, "8");
    assert.equal(lastWorkRun()?.ok, true);
  } finally { closeWorklog(); }
});

test("一件活都没跑过时是 null，不是崩", () => {
  fresh();
  try {
    assert.equal(lastWorkRun(), null);
  } finally { closeWorklog(); }
});

test("★ 事后改判：进程退出码 0，但活没办成 —— 账本得改对", () => {
  fresh();
  try {
    const id = logToolRun({ tool: "work", arg: "干活的手", ok: true, ms: 93_000, result: "…" });
    amendToolRun(id, false, "它说被权限挡住了，桌面上还没有 elza.docx");
    const r = recentToolRuns(5, "work")[0];
    assert.equal(r.ok, false, "不改的话「跑过几次成了几次」统计的是进程退出，挑能力会被带偏");
    assert.match(r.note, /权限/);
  } finally { closeWorklog(); }
});

test("改判不存在的行不会崩", () => {
  fresh();
  try {
    amendToolRun(0, false, "x");
    amendToolRun(99999, true, "x");
  } finally { closeWorklog(); }
});

test("★★ 循环跑过的活记得住 —— 而且要带着【完整的那句活】，指代全靠它", () => {
  fresh();
  assert.equal(lastOwnJob(), null, "一件没跑过就是 null，不许瞎编一件");
  noteOwnJob("在E:\agent_test文件夹里新建一个bat文件，双击运行后显示文字“你好”", true, true, 1000);
  const j = lastOwnJob();
  assert.match(j!.goal, /E:\agent_test/, "路径必须原样留着——丢了它，下一句「那个bat」就没处对");
  assert.equal(j!.ok, true);
});

test("★ 只留最近那一件，成没成都记", () => {
  fresh();
  noteOwnJob("早一点的活", true, true, 1000);
  noteOwnJob("晚一点的活", false, true, 2000);
  assert.equal(lastOwnJob()?.goal, "晚一点的活");
  assert.equal(lastOwnJob()?.ok, false, "没办成也要记——「再试试」正是冲着它来的");
});

test("★ 空的活不记 —— 记一条没内容的，比没有还糟（指代会指到空处）", () => {
  fresh();
  noteOwnJob("   ", true, true, 1000);
  assert.equal(lastOwnJob(), null);
});

test("★★ 跑完了 ≠ 动过东西 —— 只查了查的那一趟，账上得写明白", () => {
  fresh();
  noteOwnJob("修复E盘那个输出你好的bat文件", true, false, 1000);
  const j = lastOwnJob()!;
  assert.equal(j.ok, true, "循环确实跑完了，这一列不该改判——判意图必漂");
  assert.equal(j.touched, false, "但它一个字节都没动，这一列必须是 false");
  assert.equal(recentOwnJobs(3600_000, 1500)[0].touched, false, "回填事实层那一路也得看得见");
});

test("★ 真动过手的照旧记成 touched", () => {
  fresh();
  noteOwnJob("在E盘写个bat", true, true, 1000);
  assert.equal(lastOwnJob()!.touched, true);
});
