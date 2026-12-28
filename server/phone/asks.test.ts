import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { _setExecutorDir, startSupervisedRun } from "../work/supervisedExecutor";
import { test } from "node:test";
import type { BrainToPhone } from "../../shared/protocol";
import { formatPendingButtonText } from "../conn/consoleMsgs";
import { clients } from "../state/clients";
import { _setAskLookupForTest, dedupePendingOffer, handlePhoneAnswer } from "./asks";

_setAskLookupForTest({ meeting: (id) => id === 7, event: (id) => id === "event:abc" });
import type { PhoneSession } from "./session";

function fakeSession() {
  const out: BrainToPhone[] = [];
  return { s: { send: (m: BrainToPhone) => out.push(m) } as unknown as PhoneSession, out };
}

test("📱🙋 手机点头：桌宠那张卡已经不等了 → 照实说，不往下传", () => {
  const { s, out } = fakeSession();
  handlePhoneAnswer(s, { type: "answer", kind: "pending", ok: true });
  assert.equal(out[0].type, "answer_result");
  assert.equal((out[0] as Extract<BrainToPhone, { type: "answer_result" }>).ok, false);
});

test("📱🙋 手机点头：★ 跟控制台点的走同一段 —— 原样交给桌宠那条连接", () => {
  const was = clients.petSocket;
  const pet = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1 });
  const got: unknown[] = [];
  pet.on("message", (raw: Buffer, isBinary: boolean) => { assert.equal(isBinary, false); got.push(JSON.parse(raw.toString())); });
  clients.petSocket = pet as never;
  try {
    const { s, out } = fakeSession();
    handlePhoneAnswer(s, { type: "answer", kind: "event", id: "event:abc", ok: true });
    handlePhoneAnswer(s, { type: "answer", kind: "meeting", id: 7, picks: [{ i: 0 }, { i: 2 }] });
    assert.deepEqual(got, [
      { type: "answer_event_offer", payload: { id: "event:abc", ok: true } },
      { type: "answer_meeting_offer", payload: { id: 7, picks: [{ i: 0 }, { i: 2 }] } },
    ]);
    assert.ok(out.every((m) => m.type === "answer_result" && m.ok));
  } finally { clients.petSocket = was; }
});

test("📱🙋 手机点头：桌宠没开着时「去办」办不了，照实说", () => {
  const was = clients.petSocket;
  clients.petSocket = null;
  try {
    const { s, out } = fakeSession();
    handlePhoneAnswer(s, { type: "answer", kind: "event", id: "event:abc", ok: true });
    const r = out[0] as Extract<BrainToPhone, { type: "answer_result" }>;
    assert.equal(r.ok, false);
    assert.ok(r.text.includes("桌宠没开着"));
  } finally { clients.petSocket = was; }
});

test("📱🙋 手机点头：点的那件已经不在了（或 id 对不上）→ 照实说、把清单再推一遍，不往下传", () => {
  const was = clients.petSocket;
  const pet = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1 });
  const got: unknown[] = [];
  pet.on("message", (raw: Buffer) => got.push(JSON.parse(raw.toString())));
  clients.petSocket = pet as never;
  try {
    const { s, out } = fakeSession();
    handlePhoneAnswer(s, { type: "answer", kind: "meeting", id: -1528434324, picks: [] });
    handlePhoneAnswer(s, { type: "answer", kind: "event", id: "event:gone", ok: false });
    assert.deepEqual(got, []);
    const results = out.filter((m) => m.type === "answer_result") as Extract<BrainToPhone, { type: "answer_result" }>[];
    assert.equal(results.length, 2);
    assert.ok(results.every((r) => !r.ok && r.text.includes("不在了")));
  } finally { clients.petSocket = was; }
});

test("📱🙋 卡片按钮文本：明确点出「划掉待办 / 婉拒某条提议」，防串台与裸「好/算了」", () => {
  const todoCard = { kind: "todoDone" as const, todoId: 42, what: "整理周会PPT", why: "发过文件了", at: Date.now() - 20 * 60_000 };
  assert.equal(formatPendingButtonText(todoCard, true), "好，把「整理周会PPT」这条待办划掉");
  assert.equal(formatPendingButtonText(todoCard, false), "不用，「整理周会PPT」还没办完");

  const offerCard = { kind: "workOffer" as const, ask: "要我帮你找评审材料吗？", task: "找评审材料", goalId: "event:1", at: Date.now() };
  assert.equal(formatPendingButtonText(offerCard, false), "不用了，「要我帮你找评审材料」这件事算了");
  assert.equal(formatPendingButtonText({ ...offerCard, doneChecked: true }, true), "好，继续「找评审材料」");
});

test("🙋 同一件帮办不上下双挂：按 ask / task / 旧格式「帮你：task」去重，别类待确认（如放行权限）保留", () => {
  const offers = [{ ask: "「星图汇总表.xlsx」像是做好了，要我核对吗？", task: "核对星图汇总表" }];
  assert.equal(dedupePendingOffer({ what: "「星图汇总表.xlsx」像是做好了，要我核对吗？", detail: "核对星图汇总表" }, offers), null, "按 ask 去重");
  assert.equal(dedupePendingOffer({ what: "帮你：核对星图汇总表", detail: "核对星图汇总表" }, offers), null, "兼容旧格式「帮你：task」");
  assert.deepEqual(dedupePendingOffer({ what: "放行：写临时文件", detail: "tmp.txt" }, offers), { what: "放行：写临时文件", detail: "tmp.txt" }, "不同项照常保留");
});

test("🤖📱 手机/手表端受控执行单审批：asksNow 下发 execApprovals，点批复/驳回无需桌宠打开即可落地", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-ask-exec-"));
  _setExecutorDir(tmp);
  const was = clients.petSocket;
  clients.petSocket = null;
  try {
    const run = await startSupervisedRun({ goal: "整理周报发群里" }, { dryRun: true });
    assert.ok(run && run.status === "awaiting_approval");

    const { s, out } = fakeSession();
    handlePhoneAnswer(s, { type: "answer", kind: "exec", id: run!.id, ok: false });
    const res = out.find((m) => m.type === "answer_result") as Extract<BrainToPhone, { type: "answer_result" }>;
    assert.ok(res && res.ok === true && res.text.includes("已驳回"));
  } finally {
    clients.petSocket = was;
    _setExecutorDir(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
