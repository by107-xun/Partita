import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkTask } from "../shared/protocol";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  agentHubWorkSkill, canBeFallback, cancelWorkTask, childEnv, fillInput, initWorkTasks, isAgentHubWorkSkill, listWorkTasks,
  looksLikeReference, looksLikeRetry, pollAgentHubTaskNow, resolveCwd,
  sendAgentHubTaskFeedback, setAgentHubWorkProviderForTests, startAgentHubTask, wantTooVague,
} from "./work";
import {
  closeWorklog, failStaleWorkTasks, initWorklog,
  loadWorkTasks, maxWorkTaskId, pruneWorkTasks, saveWorkTask,
} from "./worklog";
import { AgentHubHttpError } from "./agenthub/AgentHubWorkProvider";
import type {
  ExternalWorkRef, ExternalWorkRequest, ExternalWorkTask, WorkFeedback,
  WorkProvider, WorkProviderDescriptor, WorkProviderHealth,
} from "./work/WorkProvider";

function task(id: number, patch: Partial<WorkTask> = {}): WorkTask {
  return {
    id, skillId: "sk_1", skillName: "打包", kind: "command", input: "",
    status: "running", output: "", source: "chat",
    startedAt: new Date(2026, 0, 1, 0, 0, id).toISOString(), endedAt: "",
    ...patch,
  };
}

test("任务落盘后能原样捞回来，同一条重存是覆盖不是新增", () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    saveWorkTask(task(1, { output: "跑了一半" }));
    saveWorkTask(task(1, { status: "done", output: "跑完了", endedAt: "2026-01-01T00:05:00.000Z" }));
    saveWorkTask(task(2, { skillName: "拉代码" }));

    const rows = loadWorkTasks(10);
    assert.equal(rows.length, 2);
    const one = rows.find((r) => r.id === 1);
    assert.equal(one?.status, "done");
    assert.equal(one?.output, "跑完了");
    assert.equal(one?.endedAt, "2026-01-01T00:05:00.000Z");
  } finally { closeWorklog(); }
});

test("★开机把上次留下的假 running 据实收成失败，并写明原因", () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    saveWorkTask(task(1, { status: "running", output: "在跑…" }));
    saveWorkTask(task(2, { status: "done", output: "好了", endedAt: "x" }));
    saveWorkTask(task(3, {
      status: "running", provider: "agenthub", externalTaskId: "ext-3", externalState: "running",
    }));

    assert.equal(failStaleWorkTasks("（大脑重启了）"), 1, "只收 running 那条");

    const rows = loadWorkTasks(10);
    const one = rows.find((r) => r.id === 1)!;
    assert.equal(one.status, "failed");
    assert.ok(one.endedAt, "收尾了就得有结束时间，不能空着继续像在跑");
    assert.match(one.output, /在跑…/, "原来的输出不能丢");
    assert.match(one.output, /大脑重启了/, "得说清为什么失败");
    assert.equal(rows.find((r) => r.id === 2)?.status, "done", "已经收尾的别动");
    assert.equal(rows.find((r) => r.id === 3)?.status, "running", "外部任务不跟着大脑进程消失，留给恢复轮询");
  } finally { closeWorklog(); }
});

test("旧版 worklog 原地加列，原有任务无需清库", () => {
  closeWorklog();
  const file = path.join(os.tmpdir(), `partita-worklog-v1-${process.pid}-${Date.now()}.db`);
  const old = new Database(file);
  old.exec(`CREATE TABLE work_tasks (
    id INTEGER PRIMARY KEY, skill_id TEXT NOT NULL DEFAULT '', skill_name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'command', input TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'running',
    output TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL DEFAULT '', ended_at TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'chat', updated_at INTEGER NOT NULL DEFAULT 0
  )`);
  old.prepare(`INSERT INTO work_tasks (id, skill_name, started_at) VALUES (1, '旧任务', '2026-01-01')`).run();
  old.close();
  try {
    initWorklog(file);
    const restored = loadWorkTasks(10)[0];
    assert.equal(restored.skillName, "旧任务");
    assert.equal(restored.provider, "local");
    saveWorkTask(task(2, {
      provider: "agenthub", requestId: "partita.request-2", conversationId: "partita.conversation-2",
      externalTaskId: "ext-2", externalTaskCode: "T12345678", externalState: "queued",
      agent: "codex", routeId: "route-main", target: "local",
    }));
    const external = loadWorkTasks(10).find((item) => item.id === 2)!;
    assert.equal(external.externalTaskId, "ext-2");
    assert.equal(external.conversationId, "partita.conversation-2");
    assert.equal(external.routeId, "route-main");
  } finally {
    closeWorklog();
    fs.rmSync(file, { force: true });
  }
});

function externalSnapshot(patch: Partial<ExternalWorkTask> = {}): ExternalWorkTask {
  return {
    providerId: "agenthub", externalTaskId: "hub-task-1", taskCode: "T12345678", workItemCode: null,
    state: "running", providerState: "running", terminal: false, cancellable: true,
    agent: "codex", routeId: "route-main", target: "local", createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:01.000Z", summary: "", error: "", quality: null, feedback: null, result: null,
    ...patch,
  };
}

class FakeAgentHubProvider implements WorkProvider {
  readonly id = "agenthub";
  submitCalls: ExternalWorkRequest[] = [];
  getCalls: string[] = [];
  cancelCalls: Array<{ id: string; reason: string }> = [];
  feedbackCalls: Array<{ id: string; feedback: WorkFeedback }> = [];
  nextTask = externalSnapshot();
  getError: unknown = null;

  async describe(): Promise<WorkProviderDescriptor> {
    return { id: this.id, name: "fake", version: 1, capabilities: [] };
  }
  async health(): Promise<WorkProviderHealth> {
    return { online: true, ready: true, status: "ready", note: "fake" };
  }
  async submit(request: ExternalWorkRequest): Promise<ExternalWorkRef> {
    this.submitCalls.push(request);
    return {
      providerId: this.id, externalTaskId: "hub-task-1", taskCode: "T12345678", duplicate: false,
      agent: "codex", routeId: "route-main", target: "local", pollPath: "/api/v1/integration/tasks/hub-task-1",
    };
  }
  async getTask(externalTaskId: string): Promise<ExternalWorkTask> {
    this.getCalls.push(externalTaskId);
    if (this.getError) throw this.getError;
    return { ...this.nextTask, externalTaskId };
  }
  async cancel(externalTaskId: string, reason: string): Promise<ExternalWorkTask> {
    this.cancelCalls.push({ id: externalTaskId, reason });
    return externalSnapshot({ externalTaskId, state: "cancelled", providerState: "cancelled", terminal: true });
  }
  async sendFeedback(externalTaskId: string, feedback: WorkFeedback): Promise<ExternalWorkTask> {
    this.feedbackCalls.push({ id: externalTaskId, feedback });
    return this.nextTask;
  }
}

test("AgentHub 只有配置好 provider 才进入聊天能力清单，能力 id 跨重连不漂", () => {
  const provider = new FakeAgentHubProvider();
  setAgentHubWorkProviderForTests(provider);
  try {
    const first = agentHubWorkSkill();
    const second = agentHubWorkSkill();
    assert.ok(first && second);
    assert.equal(first?.id, "agenthub:general");
    assert.equal(second?.id, first?.id);
    assert.equal(first ? isAgentHubWorkSkill(first) : false, true);
    assert.match(first?.desc || "", /已有专用技能|已有专用/);
  } finally {
    setAgentHubWorkProviderForTests(null);
  }
  assert.equal(agentHubWorkSkill(), null, "未配置时不进入门卫，不影响原有聊天路由");
});

async function eventually(predicate: () => boolean, message: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

test("AgentHub 接单、轮询和结果都沿用 Partita 任务账本", async () => {
  closeWorklog(); initWorklog(":memory:");
  const provider = new FakeAgentHubProvider();
  setAgentHubWorkProviderForTests(provider);
  try {
    initWorkTasks();
    const task0 = startAgentHubTask("整理这个跨会话任务", "manual", { conversationId: "conversation:test-1" });
    await eventually(() => provider.submitCalls.length === 1, "应该异步提交给 provider");
    const accepted = listWorkTasks().find((item) => item.id === task0.id)!;
    assert.equal(accepted.provider, "agenthub");
    assert.equal(accepted.externalTaskId, "hub-task-1");
    assert.match(accepted.requestId || "", /^partita\./);
    assert.equal(provider.submitCalls[0].conversationId, "conversation:test-1");

    provider.nextTask = externalSnapshot({
      state: "succeeded", providerState: "succeeded", terminal: true,
      summary: "已经整理完成", result: { user_message: "成果可用：已经整理完成" },
    });
    await pollAgentHubTaskNow(task0.id);
    const done = listWorkTasks().find((item) => item.id === task0.id)!;
    assert.equal(done.status, "done");
    assert.equal(done.externalState, "succeeded");
    assert.match(done.output, /已经整理完成/);
    assert.equal(loadWorkTasks(10).find((item) => item.id === task0.id)?.status, "done", "终态也要落盘");
  } finally {
    setAgentHubWorkProviderForTests(null);
    closeWorklog();
  }
});

test("大脑重启后恢复轮询；AgentHub 暂时离线不把远端长任务误判失败", async () => {
  closeWorklog(); initWorklog(":memory:");
  const provider = new FakeAgentHubProvider();
  provider.getError = new AgentHubHttpError("tunnel offline", 503, "connection_failed", true);
  setAgentHubWorkProviderForTests(provider);
  try {
    saveWorkTask(task(8, { status: "running", provider: "local" }));
    saveWorkTask(task(9, {
      status: "running", provider: "agenthub", requestId: "partita.request-9",
      conversationId: "conversation:test-9", externalTaskId: "hub-task-9", externalState: "running",
    }));
    initWorkTasks();
    await eventually(() => provider.getCalls.length === 1, "重启后应该自动恢复轮询");
    assert.equal(listWorkTasks().find((item) => item.id === 8)?.status, "failed", "本地假 running 仍要收尾");
    const external = listWorkTasks().find((item) => item.id === 9)!;
    assert.equal(external.status, "running", "断线不是任务失败");
    assert.equal(external.externalState, "offline");

    provider.getError = null;
    provider.nextTask = externalSnapshot({
      externalTaskId: "hub-task-9", state: "succeeded", providerState: "succeeded", terminal: true,
      summary: "恢复连接后取回结果",
    });
    await pollAgentHubTaskNow(9);
    assert.equal(listWorkTasks().find((item) => item.id === 9)?.status, "done");
  } finally {
    setAgentHubWorkProviderForTests(null);
    closeWorklog();
  }
});

test("★★ 开机恢复不许把【刚新建的】任务也提交一遍 —— 同一件活提交两次", async () => {
  closeWorklog(); initWorklog(":memory:");
  const provider = new FakeAgentHubProvider();
  setAgentHubWorkProviderForTests(provider);
  try {
    initWorkTasks();
    const fresh = startAgentHubTask("刚交代的一件活", "manual", { conversationId: "conversation:fresh" });
    await eventually(() => provider.submitCalls.length >= 1, "新任务本来就该提交一次");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(provider.submitCalls.length, 1, `提交了 ${provider.submitCalls.length} 次，同一件活不能交两遍`);
    assert.equal(listWorkTasks().find((item) => item.id === fresh.id)?.externalTaskId, "hub-task-1");
  } finally {
    setAgentHubWorkProviderForTests(null);
    closeWorklog();
  }
});

test("Partita 成果评价使用外部任务号回传给 AgentHub", async () => {
  closeWorklog(); initWorklog(":memory:");
  const provider = new FakeAgentHubProvider();
  setAgentHubWorkProviderForTests(provider);
  try {
    initWorkTasks();
    const task = startAgentHubTask("整理成果", "chat", { conversationId: "conversation:feedback" });
    await eventually(() => !!listWorkTasks().find((item) => item.id === task.id)?.externalTaskId, "等待 AgentHub 接单号");
    const result = await sendAgentHubTaskFeedback(task.id, "useful", "主人确认成果可用");
    assert.equal(result.ok, true);
    assert.deepEqual(provider.feedbackCalls, [{
      id: "hub-task-1",
      feedback: { rating: "useful", comment: "主人确认成果可用" },
    }]);
  } finally {
    setAgentHubWorkProviderForTests(null);
    closeWorklog();
  }
});

test("AgentHub 任务取消走远端取消接口并等待其终态", async () => {
  closeWorklog(); initWorklog(":memory:");
  const provider = new FakeAgentHubProvider();
  setAgentHubWorkProviderForTests(provider);
  try {
    initWorkTasks();
    const started = startAgentHubTask("停止测试", "manual", { conversationId: "conversation:cancel" });
    await eventually(() => !!listWorkTasks().find((item) => item.id === started.id)?.externalTaskId, "先等接单编号");
    cancelWorkTask(started.id);
    await eventually(() => listWorkTasks().find((item) => item.id === started.id)?.status === "canceled", "等待远端确认取消");
    assert.equal(provider.cancelCalls.length, 1);
    assert.equal(provider.cancelCalls[0].id, "hub-task-1");
  } finally {
    setAgentHubWorkProviderForTests(null);
    closeWorklog();
  }
});

test("任务号从盘上接着排，不会撞上已经存下的行", () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    assert.equal(maxWorkTaskId(), 0, "空库从 0 起");
    saveWorkTask(task(7, { status: "done" }));
    saveWorkTask(task(3, { status: "done" }));
    assert.equal(maxWorkTaskId(), 7);

    initWorkTasks();
    const restored = listWorkTasks();
    assert.deepEqual(restored.map((t) => t.id), [7, 3], "新的在前");
  } finally { closeWorklog(); }
});

test("只留最近这些条，老的清掉", () => {
  closeWorklog(); initWorklog(":memory:");
  try {
    for (let i = 1; i <= 5; i++) saveWorkTask(task(i, { status: "done" }));
    assert.equal(pruneWorkTasks(3), 2);
    assert.deepEqual(loadWorkTasks(10).map((t) => t.id), [5, 4, 3]);
  } finally { closeWorklog(); }
});

test("★ 只有会跑命令的那两类能当兜底 —— 「打开某个应用」是固定动作，干不了没边界的活", () => {
  assert.equal(canBeFallback("command"), true);
  assert.equal(canBeFallback("agent"), true);
  assert.equal(canBeFallback("app"), false);
});

test("★ 兜底的手只拿它自己要用的那把 Key，别的一概不给", () => {
  const base = {
    PATH: "/usr/bin", DEEPSEEK_API_KEY: "sk-chat", DEEPSEEK_BASE_URL: "https://x",
    BOCHA_API_KEY: "sk-search", VISION_API_KEY: "sk-eye", OPENAI_API_KEY: "sk-oai",
  };
  const hand = childEnv(base, { fallback: true });
  assert.equal(hand.DEEPSEEK_API_KEY, "sk-chat", "★这把要留：dsh 自己从环境里读它，主人不用再填一遍");
  assert.equal(hand.DEEPSEEK_BASE_URL, "https://x");
  assert.equal(hand.BOCHA_API_KEY, undefined, "搜索那把跟它没关系");
  assert.equal(hand.VISION_API_KEY, undefined);
  assert.equal(hand.OPENAI_API_KEY, undefined);
  assert.equal(hand.PATH, "/usr/bin", "非机密的照常给，不然命令都跑不起来");
});

test("普通技能不动它的环境 —— 那是主人自己写死的命令，可能就要某个变量", () => {
  const base = { BOCHA_API_KEY: "sk-search", DEEPSEEK_API_KEY: "sk-chat" };
  const normal = childEnv(base, { fallback: false });
  assert.equal(normal.BOCHA_API_KEY, "sk-search");
});

test("嵌套会话标记照旧要摘掉（两类都摘）", () => {
  const base = { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli" };
  for (const fallback of [true, false]) {
    const e = childEnv(base, { fallback });
    assert.equal(e.CLAUDECODE, undefined);
    assert.equal(e.CLAUDE_CODE_ENTRYPOINT, undefined);
  }
});

test("★ 工作目录填了却不存在 → 自动建，绝不悄悄退回主目录", () => {
  const dir = path.join(os.tmpdir(), `partita-cwd-${Date.now()}`);
  try {
    assert.equal(fs.existsSync(dir), false);
    assert.equal(resolveCwd({ cwd: dir, name: "测试" }), dir);
    assert.equal(fs.existsSync(dir), true, "★悄悄退回主目录=它在 C:\Users\你 底下干活，而且没有任何提示");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("没填工作目录才用主目录", () => {
  assert.equal(resolveCwd({ cwd: "", name: "测试" }), os.homedir());
  assert.equal(resolveCwd({ cwd: "   ", name: "测试" }), os.homedir());
});

test("已经存在的目录原样用", () => {
  assert.equal(resolveCwd({ cwd: os.tmpdir(), name: "测试" }), os.tmpdir());
});

test("★ 弯引号必须归一 —— PowerShell 也拿它当引号，命令会当场被截断", () => {
  const L = String.fromCharCode(0x201c), R = String.fromCharCode(0x201d);
  const Q = String.fromCharCode(34), BT = String.fromCharCode(96);
  const out = fillInput(`claude -p ${Q}{输入}${Q}`, `内容以${L}你好${R}开头`);
  assert.doesNotMatch(out, new RegExp("[" + L + R + "]"), "弯引号一个都不许留下");
  assert.ok(out.includes(BT + Q + "你好" + BT + Q), "归一之后要照原来的规矩转义成 `\" ");
  const single = fillInput("x {输入}", String.fromCharCode(0x2018) + "a" + String.fromCharCode(0x2019));
  assert.equal(single, "x 'a'");
});

test("原有的转义没被弄丢", () => {
  const Q = String.fromCharCode(34), BT = String.fromCharCode(96), D = String.fromCharCode(36);
  assert.equal(fillInput("{输入}", Q), BT + Q);
  assert.equal(fillInput("{输入}", BT), BT + BT);
  assert.equal(fillInput("{输入}", D + "env"), BT + D + "env");
});

test("{input} 这种写法也一样填", () => {
  assert.equal(fillInput("a {input} b", "x"), "a x b");
});

test("★ 「刚才因为权限好像没做好，再试试」要认成重跑 —— 句子里没说那件活是什么", () => {
  for (const t of ["刚才因为权限好像没做好，再试试", "再试试", "重来一遍", "再跑一次", "权限批了，再来一遍", "你再弄一下"]) {
    assert.equal(looksLikeRetry(t), true, t);
  }
});

test("别把「再见」「再等等」认成重跑", () => {
  for (const t of ["新建一个word", "今天好累", "再见", "再等等", "我再想想"]) {
    assert.equal(looksLikeRetry(t), false, t);
  }
});

test("太长的话不认 —— 那多半在讲别的事，别硬套", () => {
  assert.equal(looksLikeRetry("我今天想了很久这件事到底要不要再试一次其实我也没想明白"), false);
});

test("★ 「是那个示例的word」这类纯指代要认出来 —— 真机就是这句被原封交出去的", () => {
  for (const t of ["是那个示例的word", "那个文档", "就刚才那件", "上次那个", "还是之前那个吧"]) {
    assert.equal(looksLikeReference(t), true, t);
  }
});

test("话说清楚了就不算指代 —— 别拦住能直接办的活", () => {
  for (const t of [
    "把那个会议纪要整理成word",
    "删了那个临时文件",
    "新建一个txt",
  ]) {
    assert.equal(looksLikeReference(t), false, t);
  }
});

test("长句子里出现「那个」很正常，不能当指代拦下来", () => {
  assert.equal(
    looksLikeReference("帮我把桌面上那个会议录音的文字稿整理一份出来发我"), false,
  );
});

test("★ 一句回答不是一件活 —— 循环拿着它会跑去乱翻", () => {
  assert.match(wantTooVague("嗯，也可以不是cli，当然如果是cll最好"), /回答/);
  for (const t of ["嗯嗯，那样也行", "好的，都可以", "对，就是那个意思", "可以，随便"]) {
    assert.notEqual(wantTooVague(t), "", t);
  }
});

test("★ 应答词开头但确实在派活的，不许拦 —— 拦了主人就得把话再说一遍", () => {
  for (const t of ["嗯嗯，帮我在桌面建个8.30.md", "好的，那你把它装到E盘", "行，打开b站"]) {
    assert.equal(wantTooVague(t), "", t);
  }
});

test("指代和太短的照旧拦住", () => {
  assert.match(wantTooVague("再试试"), /指代/);
  assert.match(wantTooVague("嗯"), /太短/);
  assert.match(wantTooVague(""), /太短/);
});

test("正经的活一个都别拦", () => {
  for (const t of [
    "在桌面建个 8.30.md，写上你好",
    "帮我安装一个示例工具到d盘",
    "把桌面上那个会议录音的文字稿整理一份",
  ]) assert.equal(wantTooVague(t), "", t);
});
