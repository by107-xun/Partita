import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openEventOffers, resetEventOffersForTest, restoreRetiredOffersForTodo, retireEventOffer, type EventOffer } from "../goals/eventOffers";
import { _setReceivedFile, isReceivedLine, markReceivedAsked, noteReceived, noteReceivedAnswer, receivedBrief, receivedFor, receivedScore } from "./received";
import { offersToRetire } from "./closeSync";

test("📬 对方回的「收到」才算；他自己说收到、对方说别的都不算", () => {
  assert.ok(isReceivedLine("小林：收到了，谢谢"));
  assert.ok(isReceivedLine("小林：好的已收"));
  assert.ok(!isReceivedLine("我（主人自己）：收到"), "他自己说的不算");
  assert.ok(!isReceivedLine("小林：章已经盖好了"), "对方把事办了，照旧算办完，不走这里");
});

test("📬 回了收到 → 等着问；问过就不再问；他答了以后对方又回一次收到，再问一次（11-10 那件回了两次）；对照数对得上", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-recv-"));
  _setReceivedFile(path.join(dir, "r.jsonl"));
  try {
    const at = Date.parse("2026-10-20T16:30:00+08:00");
    assert.ok(noteReceived(7, "小林：收到了", "微信·小林", at));
    assert.ok(!noteReceived(7, "小林：收到啦", "微信·小林", at + 1000), "已经在等着问，不重记");
    assert.equal(receivedFor(7)?.quote, "小林：收到了");
    assert.match(receivedBrief("把观测数据发给小林", receivedFor(7)!), /16:30 前后对方在「小林」回了「小林：收到了」.*问他这件是不是办完了.*别说你已经划掉了/);
    markReceivedAsked(7, at + 60_000);
    assert.equal(receivedFor(7), undefined, "问过了");
    noteReceivedAnswer(7, "no", at + 120_000);
    assert.deepEqual(receivedScore(), { seen: 1, right: 0, early: 1, open: 0 }, "他说还没办完 = 自动结会结早");
    assert.ok(noteReceived(7, "小林：这回真收到了", "微信·小林", at + 3600_000), "又回一次收到，再问");
    markReceivedAsked(7, at + 3_660_000);
    noteReceivedAnswer(7, "yes", at + 3_700_000);
    assert.deepEqual(receivedScore(), { seen: 2, right: 1, early: 1, open: 0 });
    noteReceived(8, "阿杰：收到", "微信·阿杰", at);
    assert.deepEqual(receivedScore(), { seen: 3, right: 1, early: 1, open: 1 });
    _setReceivedFile(path.join(dir, "r.jsonl"));
    assert.equal(receivedFor(8)?.from, "微信·阿杰");
    assert.equal(receivedFor(7), undefined);
  } finally {
    _setReceivedFile(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧾 待办关了撤哪几条帮办：为它建的、要交的那件说法一样的；别的聊天里只是字像的不撤", () => {
  const o = (id: string, from: string, todo?: string): EventOffer => ({ id, from, why: "", at: 0, ask: `要我先做「${todo ?? id}」吗？`, task: "", ...(todo ? { deliver: { files: "文档", todo } } : {}) });
  const t = { id: 7, what: "把观测数据和脚本发给小林", originNote: "微信原话（微信·小林，2026/10/20 10:00）：观测数据和脚本整理好了发我一下" };
  const offers = [
    o("event:todo-prep:7", "待办"),
    o("event:todo-prep:9", "待办"),
    o("todo:7", "你最近在做的：把观测数据和脚本发给小林"),
    o("todo:9", "你最近在做的：别的事"),
    o("event:a", "微信·阿杰", "把观测数据和脚本发给小林"),
    o("event:b", "微信·小林", "观测数据和脚本发给小林"),
    o("event:c", "微信·阿杰", "观测数据和脚本发给小林"),
    o("event:d", "微信·小林", "整理观测笔记"),
    o("event:e", "微信·小林"),
  ];
  assert.deepEqual(offersToRetire(t, offers).map((x) => x.id), ["event:todo-prep:7", "todo:7", "event:a", "event:b"]);
});

test("🧾 待办关了才通知；本来就关着的再关一次不通知", async () => {
  const { addTodo, closeTodo, onTodoClosed } = await import("../todos");
  const got: string[] = [];
  onTodoClosed(({ id, state }) => got.push(`${id}:${state}`));
  const id = addTodo({ what: "周五前交报名表（编的）", origin: "told", discharge: "on_say_done", confidence: null, originNote: "测试" });
  if (!id) return;
  closeTodo(id, "done", "测试");
  closeTodo(id, "dropped", "测试再关一次");
  assert.deepEqual(got, [`${id}:done`]);
});

test("🧾 待办误关联动撤掉的帮办，主人点恢复后原样放回；用户自己答掉的不恢复（2026-12-07 回归）", () => {
  const now = Date.now();
  resetEventOffersForTest({
    lastOfferAt: 0,
    items: [
      { id: "event:a", from: "微信·小林", why: "测试", at: now - 1000, ask: "要我先核对这份表吗？", task: "核对表格" },
      { id: "event:b", from: "微信·小林", why: "测试", at: now - 1000, ask: "另一条已答掉的", task: "别的", used: true },
    ],
  });
  retireEventOffer("event:a", 88);
  assert.equal(openEventOffers(now).length, 0);
  assert.equal(restoreRetiredOffersForTodo(99, now), 0, "别的待办恢复不动这条");
  assert.equal(restoreRetiredOffersForTodo(88, now), 1);
  assert.deepEqual(openEventOffers(now).map((x) => x.id), ["event:a"], "只放回因 #88 联动撤掉的那条");
  resetEventOffersForTest();
});

test("🧾 待办被标为 invalid（误抽清理）时，挂载的 event:todo-prep 帮办同样立即撤掉", async () => {
  const { addTodo, closeTodo, initTodos } = await import("../todos");
  const { initMemory } = await import("../memory");
  const { startTicketSync } = await import("./closeSync");
  initMemory();
  initTodos();
  const id = addTodo({ what: "测试误抽待办清理帮办", origin: "extracted", discharge: "on_say_done", confidence: null, originNote: "测试" });
  assert.ok(id > 0);
  const now = Date.now();
  resetEventOffersForTest({
    lastOfferAt: 0,
    items: [
      { id: `event:todo-prep:${id}`, from: "待办", why: "测试", at: now - 1000, ask: "快到了，要准备吗？", task: "准备测试材料" },
    ],
  });
  let changed = 0;
  startTicketSync(() => { changed++; });
  closeTodo(id, "invalid", "误抽为待办，清理");
  assert.equal(openEventOffers(now).length, 0, "标为 invalid 后挂着的 todo-prep 帮办必须立即撤掉");
  assert.ok(changed >= 1);
  resetEventOffersForTest();
});
