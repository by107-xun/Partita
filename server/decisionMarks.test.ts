import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _setMarksFile, buildDecisionItems, decisionMarks, marksFromLines, offerKey, offersFromLog, saveDecisionMark, todoKey } from "./decisionMarks";
import type { OwnerDecision } from "./ownerDecisions";

const work = (over: Partial<OwnerDecision>): OwnerDecision => ({ at: "2026-10-10T02:00:00.000Z", kind: "work_offer", via: "console", choice: "no", ...over });

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "marks-")), "marks.jsonl");
}

test("✅ 点头库：说法一样的并成一条，每次的回答都留着；只记不办单独写", () => {
  const items = buildDecisionItems([
    work({ ask: "要我查下停水通知吗", task: "查停水", why: "群里提到", from: "群A", origin: "event" }),
    work({ ask: "要我查下 停水通知吗", choice: "yes", dryRun: true, at: "2026-10-11T02:00:00.000Z" }),
    work({ ask: "要我查下 停水通知吗", choice: "yes", at: "2026-10-12T02:00:00.000Z" }),
  ], []);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].answers, ["不用", "只记不办", "去办"]);
  assert.equal(items[0].detail, "查停水");
  assert.equal(items[0].origin, "听到看到的事");
});

test("✅ 点头库：要不要记按标题+原话算一条；同标题不同原话不合", () => {
  const todo = (quote: string, choice: OwnerDecision["choice"]): OwnerDecision => ({ at: "2026-10-10T02:00:00.000Z", kind: "todo_offer", via: "console", choice, title: "交报告", quote });
  const items = buildDecisionItems([todo("周五交", "yes"), todo("周五交", "no"), todo("周六交", "no")], []);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.answers), [["记了", "没记"], ["没记"]]);
  assert.equal(items[0].key, todoKey("交报告", "周五交"));
});

test("✅ 点头库：日志只补账上没有的，没答的 answers 是空的；按时间排", () => {
  const items = buildDecisionItems(
    [work({ ask: "账上有的", at: "2026-10-10T02:00:00.000Z" })],
    [{ atMs: Date.parse("2026-10-11T00:00:00Z"), from: "群B", ask: "账上有的", task: "" },
      { atMs: Date.parse("2026-10-09T00:00:00Z"), from: "群C", ask: "没答的", task: "查一下" }],
  );
  assert.deepEqual(items.map((i) => i.text), ["没答的", "账上有的"]);
  assert.deepEqual(items[0].answers, []);
  assert.equal(items[1].answers.length, 1);
});

test("✅ 点头库：从日志捞提议，两种写法都认，时间按东八区", () => {
  const text = [
    "[14:03:09] [提议·事情里来的] 从「群A」想到一件：要我查吗（点头后做：查一下｜要紧 2）",
    "[14:04:00] [提议·事情里来的] 从「群B」想到一件：要我写吗（要交文件，点头后建任务文件夹）",
    "[14:05:00] [提议·事情里来的] 从「群C」那段没有能先替他做的事",
    "随便一行",
  ].join("\n");
  const got = offersFromLog(text, "2026-10-20");
  assert.equal(got.length, 2);
  assert.deepEqual([got[0].from, got[0].ask, got[0].task], ["群A", "要我查吗", "查一下"]);
  assert.equal(got[1].task, "");
  assert.equal(got[0].atMs, Date.parse("2026-10-20T14:03:09+08:00"));
});

test("✅ 点头库：标记存得下读得回，改主意以最后一次为准，撤掉就没了", () => {
  const file = tmpFile();
  _setMarksFile(file);
  const key = offerKey("要我查吗");
  assert.deepEqual(saveDecisionMark({ key, label: "yes", note: " 值得问 ", at: 100 }), { ok: true, mark: { label: "yes", note: "值得问", at: 100 } });
  saveDecisionMark({ key, label: "no", note: "", at: 200 });
  assert.equal(decisionMarks()[key].label, "no");
  _setMarksFile(file);
  assert.equal(decisionMarks()[key].label, "no");
  assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 2, "改主意的过程留着");
  assert.deepEqual(saveDecisionMark({ key, label: null, note: "", at: 300 }), { ok: true, mark: null });
  _setMarksFile(file);
  assert.equal(decisionMarks()[key], undefined);
  _setMarksFile(null);
});

test("✅ 点头库：晚到的旧标记盖不掉新的（大脑重启时前端攒着补发）", () => {
  const file = tmpFile();
  _setMarksFile(file);
  const key = offerKey("要我查吗");
  saveDecisionMark({ key, label: "no", note: "", at: 200 });
  assert.deepEqual(saveDecisionMark({ key, label: "yes", note: "", at: 100 }), { ok: true, mark: { label: "no", note: "", at: 200 } });
  _setMarksFile(file);
  assert.equal(decisionMarks()[key].label, "no");
  _setMarksFile(null);
});

test("✅ 点头库：同时刻补发同一条也只算一次结果；坏行跳过；乱来的标记不进库", () => {
  const key = offerKey("x");
  const text = `${JSON.stringify({ key, label: "yes", note: "", at: 1 })}\n坏了的一行\n${JSON.stringify({ key: "../../evil", label: "yes", note: "", at: 2 })}\n`;
  assert.deepEqual(Object.keys(marksFromLines(text)), [key]);
  const file = tmpFile();
  _setMarksFile(file);
  assert.equal(saveDecisionMark({ key: "__proto__", label: "yes", note: "", at: 1 }).ok, false);
  assert.equal(saveDecisionMark({ key, label: "yes", note: "", at: "不是时间" }).ok, false);
  const r = saveDecisionMark({ key, label: "乱写", note: "只有备注", at: 5 });
  assert.deepEqual(r, { ok: true, mark: { label: null, note: "只有备注", at: 5 } }, "不认识的标记当没标，备注照留");
  _setMarksFile(null);
});

test("✅ 点头库：写不进去照实说，不假装存上", () => {
  _setMarksFile(path.join(os.tmpdir(), "没有这个目录-marks", "x", "marks.jsonl"));
  const r = saveDecisionMark({ key: offerKey("x"), label: "yes", note: "", at: 1 });
  assert.equal(r.ok, false);
  assert.equal(decisionMarks()[offerKey("x")], undefined);
  _setMarksFile(null);
});

test("✅ 点头库：快查只有帮办提议能标，要不要记进待办标了也不算", () => {
  const file = tmpFile();
  _setMarksFile(file);
  const offer = offerKey("要我查吗"), todo = todoKey("交表", "周五交");
  assert.deepEqual(saveDecisionMark({ key: offer, label: "quick", note: "", at: 1 }), { ok: true, mark: { label: "quick", note: "", at: 1 } });
  assert.deepEqual(saveDecisionMark({ key: todo, label: "quick", note: "", at: 1 }), { ok: true, mark: null });
  _setMarksFile(file);
  assert.equal(decisionMarks()[offer].label, "quick");
  assert.equal(decisionMarks()[todo], undefined);
  _setMarksFile(null);
});
