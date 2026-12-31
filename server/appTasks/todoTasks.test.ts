import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _resetTodoTasksForTest, markTodoTask, prepOfferId, prepOfferOf, todoIdByFolder, todoIdOfOffer, todoTaskInput, todoTaskOf, todoTaskStatus } from "./todoTasks";

const NOW = Date.parse("2026-09-21T09:00:00+08:00");
const DAY = 86_400_000;
const todo = (o: Partial<{ id: number; what: string; dueAt: string; state: string; originNote: string }>) => ({ id: 3, what: "周三开题汇报", dueAt: new Date(NOW + 2 * DAY).toISOString(), state: "open", ...o });

test("📋 可由桌宠代办的待办自动进帮办（含近期汇报、6~14天汇报、无截止日期的数据分析/写作/调研/代码/转写）", () => {
  const o = prepOfferOf(todo({}), NOW, false)!;
  assert.match(o.ask, /要我先把材料准备起来吗/);
  assert.equal(o.deliver?.files, "PPT 和讲稿");
  assert.equal(o.id, prepOfferId(3));
  assert.equal(o.weight, 3);
  assert.equal(prepOfferOf(todo({ what: "周三交实验报告" }), NOW, false)?.deliver?.files, "文档");

  const slide6d = prepOfferOf(todo({ id: 10, what: "下周四 13:30 某课程专题汇报（西楼204）", dueAt: new Date(NOW + 6 * DAY).toISOString() }), NOW, false);
  assert.ok(slide6d);
  assert.equal(slide6d!.deliver?.files, "PPT 和讲稿");
  assert.match(slide6d!.ask, /准备 PPT 和讲稿吗/);
  assert.doesNotMatch(slide6d!.ask, /（[^）]*」/, "截断标题不应残留未闭合的左括号");

  const dataUndated = prepOfferOf({ id: 11, what: "用个体数据做分层亚组疗效数据（甲方案 vs 乙方案）", dueAt: "", state: "open" }, NOW, false);
  assert.ok(dataUndated);
  assert.equal(dataUndated!.deliver?.files, "数据与表格");
  assert.match(dataUndated!.ask, /数据处理和分析/);
  assert.doesNotMatch(dataUndated!.ask, /快到了/, "无截止日期不应说快到了");

  const reportUndated = prepOfferOf({ id: 12, what: "完成课程小组作业第三部分（英文分析报告）", dueAt: "", state: "open" }, NOW, false);
  assert.ok(reportUndated);
  assert.equal(reportUndated!.deliver?.files, "文档");
  assert.match(reportUndated!.ask, /起草初稿吗/);

  const writtenWithParenPpt = prepOfferOf({
    id: 184,
    what: "完成公共政策小组文字版报告（含PPT内容小论文）及纸质版，1月8日前提交",
    dueAt: new Date(NOW + 8 * DAY).toISOString(),
    state: "open",
  }, NOW, false);
  assert.ok(writtenWithParenPpt);
  assert.equal(writtenWithParenPpt!.deliver?.files, "文档", "文字版报告括号里顺带提及 PPT 不应误判为做 PPT 和讲稿");
  assert.match(writtenWithParenPpt!.ask, /起草初稿吗/);

  const researchUndated = prepOfferOf({ id: 13, what: "做近五年新能源政策文献检索与综述", dueAt: "", state: "open" }, NOW, false);
  assert.ok(researchUndated);
  assert.equal(researchUndated!.deliver?.files, "调研文档");

  const codeUndated = prepOfferOf({ id: 14, what: "写一段 Python 脚本清洗实验原始日志", dueAt: "", state: "open" }, NOW, false);
  assert.ok(codeUndated);
  assert.equal(codeUndated!.deliver?.files, "代码");

  const transcribeUndated = prepOfferOf({ id: 15, what: "把访谈录音.m4a转成文字稿", dueAt: "", state: "open" }, NOW, false);
  assert.ok(transcribeUndated);
  assert.equal(transcribeUndated!.deliver?.files, "文字稿");
});

test("📋 这些绝不误进帮办：纯线下/考试/监考/值班/车票通知/实物/小程序查看/太远/太近/已交/已关/残留", () => {
  assert.equal(prepOfferOf(todo({ what: "周三去体检" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "周五去办公楼参加助理值班" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "阶梯教室201 英语期末考试" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "下周三下午去教室帮忙监考" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "寒假放假通知：可买车票勿提前", dueAt: "" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "帮同事找一个充电器或充电线", dueAt: "" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "查看「课程」群抽签小程序：确认分工", dueAt: "" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "去行政楼盖章交报告", dueAt: "" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "周三督促汇报同学早点到场" }), NOW, false), null, "督促/提醒同学到场不应判成做 PPT 和讲稿");
  assert.equal(prepOfferOf(todo({ what: "提醒组员按时提交实验报告" }), NOW, false), null, "提醒组员提交不算起草报告");
  assert.equal(prepOfferOf(todo({ what: "完成综合作业答题（截止时间：12月28日20:00）" }), NOW, false), null, "线上题库/综合答题不算起草文档");
  assert.equal(prepOfferOf(todo({ what: "打印同学的论文并代为提交", dueAt: "" }), NOW, false), null, "打印并代交他人成稿属于线下跑腿，绝不起草");
  assert.equal(prepOfferOf(todo({ what: "把上次那份表发给阿木", dueAt: "" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ what: "应该是下周吧 他每周好像汇报十组" }), NOW, false), null);
  assert.equal(prepOfferOf(todo({ dueAt: new Date(NOW + 20 * DAY).toISOString() }), NOW, false), null, "汇报超 14 天太早不问");
  assert.equal(prepOfferOf(todo({ dueAt: new Date(NOW + 1 * 3_600_000).toISOString() }), NOW, false), null, "不足 2 小时来不及不问");
  assert.equal(prepOfferOf(todo({ state: "done" }), NOW, false), null);
  assert.equal(prepOfferOf({ ...todo({}), origin: "residue" }, NOW, false), null);
  assert.equal(prepOfferOf(todo({}), NOW, true), null);
});

test("📋 提议编号能认回是哪条待办，要带 event: 才走任务文件夹", () => {
  assert.equal(todoIdOfOffer(prepOfferId(12)), 12);
  assert.equal(todoIdOfOffer("event:wx:abc"), null);
  assert.ok(prepOfferId(1).startsWith("event:"));
});

test("📋 任务书只放他说过的，没原话就不放；交过的记住，重启还在", () => {
  const withNote = todoTaskInput({ ...todo({ originNote: "导师说周三开题" }), createdAt: "" }, "dsh", NOW);
  assert.equal(withNote.appTask, "周三开题汇报");
  assert.equal(withNote.sources[0].text, "导师说周三开题");
  assert.equal(withNote.quote, "导师说周三开题");
  const bare = todoTaskInput(todo({}), "dsh", NOW);
  assert.deepEqual(bare.sources, []);
  assert.equal(bare.quote, null);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "todotask-"));
  _resetTodoTasksForTest(path.join(d, "t.json"));
  assert.equal(todoTaskOf(3), null);
  markTodoTask(3, { folder: "x", agent: "dsh", at: NOW });
  _resetTodoTasksForTest(path.join(d, "t.json"));
  assert.equal(todoTaskOf(3)?.agent, "dsh");
  assert.equal(todoIdByFolder("X"), 3, "按文件夹不区分大小写反查待办编号");
  assert.equal(todoIdByFolder("不存在"), null);
  _resetTodoTasksForTest(null);
  fs.rmSync(d, { recursive: true, force: true });
});

test("📋 待办派活带上电脑已有文件、关联事件卡材料与后续邮件；状态区分运行中 / 待核对 / 失败退回", () => {
  const ready = {
    done: true,
    files: [{ path: "C:\\Users\\demo\\Desktop\\天文社\\最终版\\星图汇报.pptx", name: "星图汇报.pptx", dir: "C:\\Users\\demo\\Desktop\\天文社\\最终版", mtime: NOW, size: 1024, clue: "星图", where: "name" as const, final: true }],
  };
  const matter = {
    said: [{ at: NOW - 1000, where: "微信·小林", text: "周三汇报" }],
    direct: [{ atMs: NOW - 2000, where: "微信·小林", use: "模板", quote: "用蓝底模板" }],
    maybe: [],
  };
  const mailUpdates = [{ at: NOW + 1000, from: "advisor@example.edu", subject: "汇报时间调整", snippet: "改为下午两点" }];
  const inp = todoTaskInput(todo({ originNote: "周三汇报" }), "dsh", NOW, { ready, matter, mailUpdates });
  assert.match(inp.appTask, /^核对「周三开题汇报」.*星图汇报\.pptx.*对得上就不重做/);
  assert.equal(inp.ready?.done, true);
  assert.equal(inp.matter?.direct.length, 1);
  assert.ok(inp.sources.some((s) => s.where.includes("后续邮件") && s.text.includes("汇报时间调整")));

  const folder = "C:\\桌宠任务\\0921-周三开题汇报";
  const baseRun = { cwd: folder, input: "", skillName: "干活的手", startedAt: "", endedAt: "" };
  assert.equal(todoTaskStatus(folder, [{ ...baseRun, status: "running", output: "" }], null).state, "running");
  assert.equal(todoTaskStatus(folder, [{ ...baseRun, status: "done", output: "" }], { files: 2, mtime: NOW }).state, "ready");
  const fail = todoTaskStatus(folder, [{ ...baseRun, status: "failed", output: "Error: quota reached" }], null);
  assert.equal(fail.state, "failed");
  assert.match(fail.note ?? "", /quota reached/);

  const orphan = todoTaskStatus(folder, [], null);
  assert.equal(orphan.state, "failed");
  assert.match(orphan.note ?? "", /未在运行/);
});
