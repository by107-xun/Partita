import assert from "node:assert/strict";
import { test } from "node:test";
import type { OwnerDecision } from "../ownerDecisions";
import type { TodoRow } from "../todos";
import type { CardSource } from "../observed/eventCards";
import { type StageInput, ticketKeys, ticketOf, ticketTodoIds } from "./stage";

const T = (s: string) => Date.parse(`2026-10-20T${s}:00+08:00`);
const ask: CardSource = { key: "ask:把观测数据和脚本发给小林", kind: "ask", title: "把观测数据和脚本发给小林", quote: "观测数据和脚本整理好了发我一下", where: "微信·小林", atMs: T("10:00"), said: "yes" };
const yes: OwnerDecision = { at: new Date(T("10:05")).toISOString(), offeredAt: new Date(T("10:02")).toISOString(), kind: "todo_offer", via: "console", choice: "yes", title: "把观测数据和脚本发给小林", from: "微信·小林", todoId: 7 };
const todo = (over: Partial<TodoRow> = {}): TodoRow => ({
  id: 7, what: "把观测数据和脚本发给小林", dueAt: "", createdAt: new Date(T("10:05")).toISOString(), origin: "extracted", originNote: "",
  confidence: null, discharge: "manual" as TodoRow["discharge"], state: "open", askedAt: "", closedAt: "", closedWhy: "", leadMin: 15, remindedAt: "", ...over,
});
const base = (over: Partial<StageInput> = {}): StageInput => ({
  card: { sources: [ask], at: T("10:00") }, decisions: [yes], todos: new Map([[7, todo()]]), logged: [], ...over,
});

test("🧾 有人要 → 他接了：点了「记」= 他接了，凭据带「什么时候问的、什么时候答的」，还挂上那条待办", () => {
  const t0 = ticketOf(base({ decisions: [], todos: new Map() }));
  assert.equal(t0.step, "有人要");
  assert.match(t0.next, /等他接/);
  assert.equal(t0.proofs[0].line, "观测数据和脚本整理好了发我一下", "原话真在");

  const t = ticketOf(base());
  assert.equal(t.step, "他接了");
  assert.deepEqual(t.todoIds, [7]);
  const nod = t.proofs.find((p) => p.kind === "他点头")!;
  assert.deepEqual([nod.askedAt, nod.at], [T("10:02"), T("10:05")]);
  assert.ok(t.proofs.some((p) => p.kind === "记进待办" && p.ref === "todo:7"));
});

test("🧾 「不用」不算推掉：事情还在，停在有人要（常是问法不对）", () => {
  const t = ticketOf(base({ decisions: [{ ...yes, choice: "no", todoId: undefined }], todos: new Map() }));
  assert.equal(t.step, "有人要");
});

test("🧾 在准备 → 准备好了 → 交出去了：去办 / 电脑里提起后动过的文件 / 像做好了 / 发出去了；提起之前的旧文件不算在准备", () => {
  const old = { path: "D:\\天文社\\旧.xlsx", name: "旧.xlsx", dir: "D:\\天文社", mtime: T("08:00"), size: 1, clue: "观测", where: "name" as const, final: false };
  assert.equal(ticketOf(base({ card: { sources: [ask], at: T("10:00"), files: [old] } })).step, "他接了", "旧文件不算");

  const draft = { ...old, path: "D:\\天文社\\中间\\脚本.R", name: "脚本.R", mtime: T("11:00") };
  assert.equal(ticketOf(base({ card: { sources: [ask], at: T("10:00"), files: [draft] } })).step, "在准备");

  const fin = { ...old, path: "D:\\天文社\\最终版\\观测数据和脚本.zip", name: "观测数据和脚本.zip", mtime: T("15:00"), final: true };
  const ready = ticketOf(base({ card: { sources: [ask], at: T("10:00"), files: [fin, draft], filesDone: true } }));
  assert.equal(ready.step, "准备好了");
  assert.match(ready.next, /还没看到他发出去/);

  const sent = ticketOf(base({ card: { sources: [ask], at: T("10:00"), files: [fin], filesDone: true }, logged: [{ step: "交出去了", at: T("16:01"), kind: "发出去", line: "他在「小林」发了「观测数据和脚本.zip」" }] }));
  assert.equal(sent.step, "交出去了");
  assert.deepEqual(sent.proofs.map((p) => p.step), ["有人要", "他接了", "他接了", "准备好了", "交出去了"], "按时间排");

  const task = { folder: "C:\\桌宠任务\\10-20-观测数据", agent: "dsh", at: T("12:00") };
  assert.equal(ticketOf(base({ card: { sources: [ask], at: T("10:00"), task } })).step, "在准备");
  assert.equal(ticketOf(base({ card: { sources: [ask], at: T("10:00"), task }, output: { files: 2, mtime: T("12:30") } })).step, "准备好了");
});

test("🧾 只发了文件不算结了；结了只认他销的账，挂着的待办全销了才算", () => {
  const sent = { step: "交出去了" as const, at: T("16:01"), kind: "发出去" as const, line: "发了" };
  assert.equal(ticketOf(base({ logged: [sent] })).step, "交出去了");

  const done = ticketOf(base({ logged: [sent], todos: new Map([[7, todo({ state: "done", closedAt: new Date(T("17:00")).toISOString(), closedWhy: "他说办完了" })]]) }));
  assert.equal(done.step, "结了");
  assert.equal(done.next, "");
  assert.match(done.proofs[done.proofs.length - 1].line, /他说办完了/);

  const dropped = ticketOf(base({ todos: new Map([[7, todo({ state: "dropped", closedAt: new Date(T("17:00")).toISOString(), closedWhy: "他说不用了" })]]) }));
  assert.equal(dropped.step, "不做了");

  const ask2: CardSource = { ...ask, key: "todo:9", kind: "todo", title: "把说明文档也发小林" };
  const half = ticketOf(base({ card: { sources: [ask, ask2], at: T("10:00") }, todos: new Map([[7, todo({ state: "done", closedAt: new Date(T("17:00")).toISOString() })], [9, todo({ id: 9 })]]) }));
  assert.notEqual(half.step, "结了");
  assert.deepEqual(half.todoIds, [7, 9]);
});

test("🧾 不是他的事压过一切；凭据账用原处的编号（卡会合会拆，原处编号不变）", () => {
  assert.equal(ticketOf(base({ card: { sources: [ask], at: T("10:00"), notMine: T("18:00") } })).step, "不是他的");
  assert.deepEqual(ticketKeys([ask], ticketTodoIds([ask], [yes])), ["ask:把观测数据和脚本发给小林", "todo:7"]);
});

test("🧾 待办页「让它先做」接进单子：运行中该它、交出产出该你核对、失败退回给你，同文件夹不重复记", () => {
  const folder = "C:\\桌宠任务\\10-20-观测数据";
  const tt = { todoId: 7, folder, agent: "dsh", at: T("11:00") };

  const running = ticketOf(base({
    todoTasks: [tt],
    taskRuns: [{ folder, status: "running", agent: "dsh", at: T("11:05") }],
  }));
  assert.equal(running.step, "在准备");
  assert.equal(running.owner, "它");
  assert.match(running.next, /正在准备/);
  assert.ok(running.proofs.some((p) => p.kind === "点了去办" && p.line.includes("待办 #7")));

  const ready = ticketOf(base({
    todoTasks: [tt],
    taskRuns: [{ folder, status: "done", agent: "dsh", at: T("11:20") }],
    output: { files: 2, mtime: T("11:19") },
  }));
  assert.equal(ready.step, "准备好了");
  assert.equal(ready.owner, "我");
  assert.match(ready.next, /核对后交出去/);
  assert.ok(ready.proofs.some((p) => p.kind === "产出" && p.ref === folder));

  const failed = ticketOf(base({
    todoTasks: [tt],
    taskRuns: [{ folder, status: "failed", agent: "干活的手", at: T("11:15"), note: "quota exceeded" }],
  }));
  assert.equal(failed.step, "在准备");
  assert.equal(failed.owner, "我");
  assert.match(failed.next, /失败了/);
  assert.ok(failed.proofs.some((p) => p.kind === "执行失败" && p.line.includes("quota exceeded")));

  const dedup = ticketOf(base({
    card: { sources: [ask], at: T("10:00"), task: { folder, agent: "dsh", at: T("11:00") } },
    todoTasks: [tt],
  }));
  assert.equal(dedup.proofs.filter((p) => p.kind === "点了去办").length, 1);

  const sent = ticketOf(base({ logged: [{ step: "交出去了", at: T("16:00"), kind: "发出去", line: "已发" }] }));
  assert.equal(sent.owner, "对方");
  assert.equal(sent.kind, "once");
  assert.equal(sent.waitingFor?.who, "对方");
  assert.equal(sent.requester?.where, "微信·小林");
  assert.equal(failed.budget?.runsUsed, 1);
  const withDue = ticketOf(base({ todos: new Map([[7, todo({ dueAt: new Date(T("18:00")).toISOString() })]]) }));
  assert.equal(withDue.waitingFor?.until, T("18:00"));
  const done = ticketOf(base({ todos: new Map([[7, todo({ state: "done", closedAt: new Date(T("17:00")).toISOString() })]]) }));
  assert.equal(done.owner, "");
  assert.equal(done.waitingFor, undefined);
});
