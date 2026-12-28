import assert from "node:assert/strict";
import { test } from "node:test";
import { eventProgress, linkEvent, type EventLine, type ScheduledTarget } from "./eventProgress";
import { attendedVerdict } from "./attended";
import { intentLines } from "./arrival";
import { appTimeAt } from "../timezone";

const m = 60_000;
const due = appTimeAt(Date.parse("2026-09-10T02:00:00Z"), 9);
const task: ScheduledTarget = { id: 1, what: "参加街道巡河活动（提前到场）", dueAt: new Date(due).toISOString(), createdAt: due - 8 * 60 * m };
const source = "社区巡河周日活动通知，集合地点：青藤桥（栖霞馆大门外）";
const original = { channelId: "a", text: "组织者：" + source, atMs: due - 72 * 60 * m };
const reply = "组织者：（回复 组织者「" + source.slice(0, 15) + "」）[引用] ";
const notice = { channelId: "a", text: reply + "街道巡河调整至明天上午九点", atMs: due - 18 * 60 * m };
const link = linkEvent(task, [original, notice]);
const here = { from: due - 5 * m, last: due - 5 * m, lat: 0, lon: 0, acc: 40, poi: "北区栖霞馆" };
const line = (text: string, min: number): EventLine => ({ text, channelId: "b", atMs: due + min * m });
const progress = (min: number, lines: EventLine[] = [], stays = [here]) => eventProgress(task, [task], link, lines, stays, due + min * m);

test("活动时间来自现行通知，只有同会话唯一原文的地点可作为弱线索，明确换场或取消优先", () => {
  assert.equal(link.venue, "青藤桥（栖霞馆大门外）");
  assert.equal(link.inherited, true);
  assert.equal(link.originalAt, original.atMs);
  assert.equal(link.noticeAt, notice.atMs);
  assert.equal(linkEvent(task, [{ ...original, channelId: "b" }, notice]).venue, "");
  assert.equal(linkEvent(task, [original, { ...notice, text: notice.text.replace("九点", "十点") }]).venue, "");
  assert.equal(linkEvent(task, [original, { ...notice, text: notice.text + "，地点改到紫云亭" }]).venue, "紫云亭");
  assert.equal(linkEvent(task, [original, { ...notice, text: notice.text + "，地点待定" }]).venue, "");
  assert.equal(linkEvent(task, [original, notice, { ...notice, text: "组织者：街道巡河取消", atMs: due - m }]).conflict, true);
  assert.equal(linkEvent(task, [original, notice, { ...notice, channelId: "b", text: notice.text + "，地点：新桥" }]).conflict, true);
});

test("出发、附近、持续在场、离开、本人确认分别处理，晚到消息按收到时间生效", () => {
  const heading = progress(-12, [line("我（主人自己）：街道巡河我已经出发了", -14)], []);
  assert.equal(heading.stage, "heading");
  assert.ok(heading.holdUntil > due);
  const unknown = progress(4, [], [{ ...here, poi: "" }]);
  assert.ok(unknown.holdUntil > due + 4 * m);
  assert.equal(progress(4, [], [{ ...here, acc: 800 }]).holdUntil, 0);
  assert.equal(progress(4).stage, "nearby");
  assert.equal(progress(4).presenceAt, undefined);
  assert.equal(progress(12, [], [{ ...here, last: due + 10 * m }]).presenceAt, due + 10 * m);
  assert.equal(progress(12, [], [{ ...here, last: due + 10 * m }]).stage, "present");
  const left = { ...here, left: due + 19 * m };
  const photos = [line("队友：我巡完河了", 14), line("队友：发了图片，巡河结束", 16)];
  const missing = progress(20, photos, [left]);
  assert.equal(missing.stage, "awaiting");
  assert.ok(missing.holdUntil > due + 20 * m);
  assert.ok(progress(100, photos, [left]).holdUntil < due + 100 * m);
  const late = { ...line("我（主人自己）：巡完河了", 15), receivedAt: due + 25 * m };
  assert.equal(progress(24, [...photos, late], [left]).report, undefined);
  assert.equal(progress(26, [...photos, late], [left]).report?.atMs, late.atMs);
  assert.equal(progress(26, [late, line("我（主人自己）：说错了", 17)]).report, undefined);
  assert.equal(progress(30, [line("我（主人自己）：我还没巡完河", 29)]).report, undefined);
  assert.equal(eventProgress(task, [task, { ...task, id: 2 }], link, [late], [], due + 30 * m).report, undefined);
  assert.equal(eventProgress(task, [task], { ...link, conflict: true }, [late], [], due + 30 * m).report, undefined);
  assert.equal(progress(5, [], [{ ...here, poi: "其他地点" }]).holdUntil, 0);
});

test("有出席义务的待办进入出行判断，无关课堂声音、代交文件和签到登记不能替代出席", () => {
  const l = { text: task.what, source: "待办", at: due };
  assert.equal(intentLines([l]).length, 1);
  assert.equal(intentLines([{ ...l, source: "聊天" }]).length, 0);
  const scene = { scene: "上课" as const, basis: ["麦克风"], since: due, at: due };
  const attendTask = { ...task, createdAt: new Date(task.createdAt).toISOString() };
  assert.equal(attendedVerdict(attendTask, due, scene, null), null);
  assert.equal(attendedVerdict({ ...attendTask, what: "上课并交报告" }, due, scene, null), null);
  assert.equal(eventProgress({ ...task, what: task.what + "并交文件" }, [], link, [], [here], due).holdUntil, 0);
});

test("2 字具名楼栋 POI 命中与本人在聊自述已在现场均可进入在场暂缓提醒", () => {
  const duty: ScheduledTarget = {
    id: 9,
    what: "去东楼 130 参加助理值班（东楼130）",
    dueAt: new Date(due).toISOString(),
    createdAt: due - 120 * m,
  };
  const dutyLink = linkEvent(duty, []);
  assert.equal(dutyLink.venue, "东楼");

  const atEast = { from: due + 4 * m, last: due + 24 * m, lat: 0, lon: 0, acc: 30, poi: "某园区综合东楼" };
  const byStay = eventProgress(duty, [duty], dutyLink, [], [atEast], due + 26 * m);
  assert.equal(byStay.stage, "present");
  assert.ok(byStay.holdUntil > due + 26 * m);

  const roadOnly = { from: due + 4 * m, last: due + 24 * m, lat: 0, lon: 0, acc: 30, poi: "", place: "东楼路" };
  assert.equal(eventProgress(duty, [duty], dutyLink, [], [roadOnly], due + 26 * m).stage, "scheduled");
  const byChat = eventProgress(duty, [duty], dutyLink, [line("我（主人自己）：我在东楼这边当助理来的", 20)], [], due + 26 * m);
  assert.equal(byChat.stage, "present");
  assert.ok(byChat.holdUntil > due + 26 * m);
  const byLateChat = eventProgress(duty, [duty], dutyLink, [line("我（主人自己）：我在东楼这边当助理来的", 108)], [], due + 110 * m);
  assert.equal(byLateChat.stage, "present");
  assert.ok(byLateChat.holdUntil > due + 110 * m);
  const notYet = eventProgress(duty, [duty], dutyLink, [line("我（主人自己）：我还没去东楼值班呢", 20)], [], due + 26 * m);
  assert.equal(notYet.stage, "scheduled");
});
