import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _resetAgentQueueForTest, _setWorkQueueFileForTest, cancelWorkTask, lastLine, listWorkTasks, onWorkEvent, queuedWorkTasks, startWorkTaskQueued, taskFolderOf } from "./work";

test("🔁 失败的任务换个智能体重做：文件夹先看记下的 cwd，没有就从任务书那句里取", () => {
  assert.equal(taskFolderOf({ cwd: "D:\\桌宠任务\\11-12-交报告", input: "随便" }), "D:\\桌宠任务\\11-12-交报告");
  assert.equal(taskFolderOf({ input: "按任务文件夹「D:\\桌宠任务\\11-12-交报告」办：整理问卷。先读 任务书.md" }), "D:\\桌宠任务\\11-12-交报告", "老记录 / dsh 跑的");
  assert.equal(taskFolderOf({ input: "打开 b 站" }), "");
});

test("🔁 失败原因：输出最后一行有字的，截到 150 字", () => {
  assert.equal(lastLine("开始\n读任务书…\n\nError: usage limit reached\n\n"), "Error: usage limit reached");
  assert.equal(lastLine(""), "");
  assert.equal(lastLine("x".repeat(300)).length, 150);
});

test("🔁 排队中的任务落盘到 work-queue.json，清空后删除文件", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-wq-"));
  const qf = path.join(dir, "work-queue.json");
  _setWorkQueueFileForTest(qf);
  _resetAgentQueueForTest();
  t.after(() => {
    _resetAgentQueueForTest();
    for (const r of listWorkTasks()) if (r.status === "running" && r.skillId === "sk_test_q") cancelWorkTask(r.id);
    _setWorkQueueFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const slowSkill = { id: "sk_test_q", name: "测试队列", desc: "", kind: "command" as const, target: "Start-Sleep -Seconds 3", cwd: os.tmpdir(), confirm: false, timeoutSec: 15, updatedAt: "" };
  startWorkTaskQueued(slowSkill, "第一件", "manual", [], { cwd: os.tmpdir() });
  startWorkTaskQueued(slowSkill, "第二件", "manual", ["Read"], { cwd: dir });
  assert.equal(queuedWorkTasks().length, 1);
  assert.equal(queuedWorkTasks()[0].input, "第二件");
  assert.ok(fs.existsSync(qf), "排队任务已落盘");
  const disk = JSON.parse(fs.readFileSync(qf, "utf8")) as { input: string; cwd?: string }[];
  assert.equal(disk.length, 1);
  assert.equal(disk[0].input, "第二件");
  assert.equal(disk[0].cwd, dir);
  _resetAgentQueueForTest();
  assert.equal(fs.existsSync(qf), false);
});

test("🔁 排队任务真正开跑时都会发 task_started（含第二件接棒出队），确保干活投影不漏", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-wq-ev-"));
  const qf = path.join(dir, "work-queue.json");
  _setWorkQueueFileForTest(qf);
  _resetAgentQueueForTest();
  const started: { id: number; input: string }[] = [];
  onWorkEvent((ev) => {
    if (ev.kind === "task_started") started.push({ id: ev.task.id, input: ev.task.input });
  });
  t.after(() => {
    onWorkEvent(() => {});
    _resetAgentQueueForTest();
    for (const r of listWorkTasks()) if (r.status === "running" && r.skillId === "sk_test_q_ev") cancelWorkTask(r.id);
    _setWorkQueueFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const slowSkill = { id: "sk_test_q_ev", name: "测试事件队列", desc: "", kind: "command" as const, target: "Start-Sleep -Seconds 3", cwd: os.tmpdir(), confirm: false, timeoutSec: 15, updatedAt: "" };
  startWorkTaskQueued(slowSkill, "第一棒", "manual", [], { cwd: os.tmpdir() });
  startWorkTaskQueued(slowSkill, "第二棒", "manual", [], { cwd: os.tmpdir() });
  assert.equal(started.length, 1);
  assert.equal(started[0].input, "第一棒");
  assert.equal(queuedWorkTasks().length, 1);

  cancelWorkTask(started[0].id);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(started.length, 2);
  assert.equal(started[1].input, "第二棒");
  cancelWorkTask(started[1].id);
});
