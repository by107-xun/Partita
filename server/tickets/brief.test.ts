import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TodoRow } from "../todos";
import { _setBriefSentFile, briefSent, briefSlots, briefTimes, composeBrief, markBriefSent } from "./brief";

const at = (d: string, hm: string) => new Date(`2026-11-${d}T${hm}:00+08:00`).getTime();
let seq = 0;
const todo = (what: string, over: Partial<TodoRow> = {}): TodoRow => ({
  id: ++seq, what, dueAt: "", createdAt: new Date(at("10", "09:00")).toISOString(), origin: "told", originNote: "", confidence: null,
  discharge: "at_time", state: "open", askedAt: "", closedAt: "", closedWhy: "", leadMin: 15, remindedAt: "", ...over,
});
const iso = (d: string, hm: string) => new Date(at(d, hm)).toISOString();

test("邮件候选进入早中晚小结，仍是待确认；正式待办满三行时不挤掉原有事项", () => {
  for (const kind of ["morning", "noon", "evening"] as const) {
    const brief = composeBrief(kind, at("19", "08:00"), [], new Set(), "今天有雨", [], ["请提交统计表", "Please confirm the meeting"]);
    assert.match(brief!.lines[0], /^邮件待确认 2 件：/);
    assert.match(brief!.title, /记得带伞/);
  }
  const late = todo("昨天的事", { dueAt: iso("18", "10:00") });
  const asked = todo("等你确认的事");
  const b = composeBrief("morning", at("19", "08:00"), [late, asked, todo("今天的事", { dueAt: iso("19", "15:00") })], new Set([asked.id]), null, [], ["请提交统计表"]);
  assert.equal(b!.lines.length, 3);
  assert.equal(b!.lines.some((s) => s.includes("邮件待确认")), false);
});

test("后续邮件按已确认的待办提示，不算完成，且优先于新的邮件候选", () => {
  for (const kind of ["morning", "noon", "evening"] as const) {
    const b = composeBrief(kind, at("19", "12:00"), [], new Set(), null, [], ["请确认行程"], ["提交统计表"]);
    assert.deepEqual(b!.lines, ["待办有后续邮件：提交统计表", "邮件待确认：请确认行程"]);
    assert.ok(!b!.lines.some((s) => /办完|对方收到了/.test(s)));
  }
});

test("🗒 几次小结：每种取最近一次；刚过点还在两小时内的也算（电脑刚开着要补上）", () => {
  assert.deepEqual(briefSlots(at("13", "07:00"), briefTimes("")).map((s) => s.id), ["brief:20261113:morning", "brief:20261113:noon", "brief:20261113:evening"]);
  assert.deepEqual(briefSlots(at("13", "09:30"), briefTimes("")).map((s) => s.id), ["brief:20261113:morning", "brief:20261113:noon", "brief:20261113:evening"], "早上 8 点那次还在算数");
  assert.deepEqual(briefSlots(at("13", "10:30"), briefTimes("")).map((s) => s.id), ["brief:20261113:noon", "brief:20261113:evening", "brief:20261114:morning"], "过了两小时就作废，换成明天的");
  assert.deepEqual(briefSlots(at("13", "22:30"), briefTimes("")).map((s) => s.id), ["brief:20261113:evening", "brief:20261114:morning", "brief:20261114:noon"]);
});

test("🗒 早上：今天要做的（按时间）、过了时间还没说法的、在等他一句话的；同一类合一行，多的写「等 N 件」", () => {
  const slot = at("13", "08:00");
  const late = todo("交读书笔记", { dueAt: iso("12", "18:00") });
  const sent = todo("把问卷汇总表发给阿杰", { dueAt: iso("12", "17:00") });
  const todos = [
    todo("组会汇报", { dueAt: iso("13", "14:00") }), todo("取快递", { dueAt: iso("13", "10:30") }),
    todo("交实验报告", { dueAt: iso("13", "16:00") }), todo("给小林回电话", { dueAt: iso("13", "19:00") }),
    todo("下周的事", { dueAt: iso("16", "09:00") }), late, sent, todo("整理笔记", { discharge: "on_say_done" }),
  ];
  const b = composeBrief("morning", slot, todos, new Set([sent.id]))!;
  assert.equal(b.title, "早上小结");
  assert.deepEqual(b.lines, [
    "今天 4 件：10:30 取快递、14:00 组会汇报、16:00 交实验报告，等 1 件",
    "过了时间还没说法：交读书笔记（11月12日）",
    "像是办完了，等你说一声：把问卷汇总表发给阿杰",
  ]);
});

test("🗒 中午只说下午的；晚上说今天办完几件、明天的、还挂着的", () => {
  const todos = [
    todo("取快递", { dueAt: iso("13", "10:30"), state: "done", closedAt: iso("13", "10:40") }),
    todo("交实验报告", { dueAt: iso("13", "16:00") }),
    todo("早上没去的会", { dueAt: iso("13", "09:00") }),
    todo("明早的课", { dueAt: iso("14", "08:00") }),
    todo("昨天办完的", { state: "done", closedAt: iso("12", "20:00") }),
  ];
  assert.deepEqual(composeBrief("noon", at("13", "12:00"), todos)!.lines, ["下午：16:00 交实验报告", "过了时间还没说法：早上没去的会（09:00）"]);
  assert.deepEqual(composeBrief("evening", at("13", "21:00"), todos)!.lines, [
    "今天办完：取快递", "明天：08:00 明早的课", "还挂着 2 件：早上没去的会（09:00）、交实验报告（16:00）",
  ]);
});

test("🗒 时间能用环境变量改；格式不对的那个照默认", () => {
  assert.deepEqual(briefTimes(""), { morning: [8, 0], noon: [12, 0], evening: [21, 0] });
  assert.deepEqual(briefTimes("7:30,12:30,22:00"), { morning: [7, 30], noon: [12, 30], evening: [22, 0] });
  assert.deepEqual(briefTimes("7:30，乱写,25:00"), { morning: [7, 30], noon: [12, 0], evening: [21, 0] });
});

test("☂ 有雨写在标题里、不占三件；没别的可说就单独一行（2026-11-13：带伞提醒一次都没说出口过，借小结这条路说）", () => {
  const todos = [todo("明早的课", { dueAt: iso("14", "08:00") })];
  assert.deepEqual(composeBrief("evening", at("13", "21:00"), todos, new Set(), "明天 15 点前后有小雨"), { title: "晚上小结 · 明天 15 点前后有小雨，记得带伞", lines: ["明天：08:00 明早的课"] });
  assert.deepEqual(composeBrief("evening", at("13", "21:00"), [], new Set(), "明天 15 点前后有小雨"), { title: "晚上小结", lines: ["明天 15 点前后有小雨，出门记得带伞"] });
  assert.equal(composeBrief("evening", at("13", "21:00"), [], new Set(), null), null, "没雨也没事：不发");
});

test("🗒 一模一样的合成一个", () => {
  const todos = [todo("倒水", { state: "done", closedAt: iso("13", "10:00") }), todo("倒水", { state: "done", closedAt: iso("13", "15:00") }), todo("取快递", { state: "done", closedAt: iso("13", "16:00") })];
  assert.deepEqual(composeBrief("evening", at("13", "21:00"), todos)!.lines, ["今天办完 3 件：倒水 ×2、取快递"]);
});

test("🗒 没什么可说就不发；残留型（电脑上做到一半的）不算", () => {
  assert.equal(composeBrief("morning", at("13", "08:00"), []), null);
  assert.equal(composeBrief("morning", at("13", "08:00"), [todo("整理数据", { origin: "residue", dueAt: iso("13", "10:00") })]), null);
  assert.equal(composeBrief("evening", at("13", "21:00"), [todo("没时间的事", { discharge: "on_say_done" })]), null);
});

test("🗒 发过的记下来，重启不丢", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-brief-"));
  _setBriefSentFile(path.join(dir, "sent.json"));
  try {
    assert.equal(briefSent("brief:20261113:morning"), false);
    markBriefSent("brief:20261113:morning");
    _setBriefSentFile(path.join(dir, "sent.json"));
    assert.equal(briefSent("brief:20261113:morning"), true);
    assert.equal(briefSent("brief:20261113:noon"), false);
  } finally { _setBriefSentFile(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🗒 交办人改了要求进下一次小结（仍守最多 3 行上限，不挤掉正式日程与待办）", () => {
  const b = composeBrief("morning", at("13", "08:00"), [todo("交实验报告", { dueAt: iso("13", "16:00") })], new Set(), null, [], [], [], ["天文报告（小林改了要求：加一页误差分析）"]);
  assert.ok(b);
  assert.equal(b!.lines.length, 2);
  assert.match(b!.lines[1], /^交办人改了要求：天文报告/);
});
