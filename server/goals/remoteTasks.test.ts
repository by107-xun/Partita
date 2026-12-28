import assert from "node:assert/strict";
import { test } from "node:test";
import { attendScene, attendedVerdict, placeArrivedVerdict, personCoPresenceVerdict } from "./attended";
import { intentLines } from "./arrival";
import { destinationOf } from "./routeLead";
import { eventProgress, linkEvent, type EventLine, type ScheduledTarget } from "./eventProgress";
import { taskConditions } from "./taskConditions";
import { lastTaskChangeAt } from "../todos";
import { ownDoneLine } from "./ownDone";
import { parseCardRefine } from "../observed/cardTodoRefine";
import { parseFollowups, type FollowItem } from "./chatFollowup";
import { runFollowupReferee } from "./followupReferee";

const minute = 60_000, at = Date.parse("2026-08-20T05:00:00Z");
const dueAt = new Date(at - 30 * minute).toISOString();
const item = (what: string, id = 1): ScheduledTarget & FollowItem => ({
  id, what, kind: "todo", ref: id, hasDue: true, crossChat: true, dueAt, quote: "", createdAt: at - 4 * 60 * minute,
});
const mine = (body: string) => "我（主人自己）：" + body;
const msg = (body: string, delta = 0): EventLine => ({ text: mine(body), atMs: at + delta * minute, channelId: "chat" });
const venue = { venue: "云杉大厦", inherited: false };
const stay = { lat: 0, lon: 0, from: at - 35 * minute, last: at, poi: venue.venue };
const check = (task: FollowItem, lines: string[], force = false, candidates = [task]) => parseFollowups(
  force ? JSON.stringify({ followups: [{ ref: task.ref, state: "done", quote: lines.at(-1) }] }) : '{"followups":[]}',
  lines, candidates, at, at, "微信·茶话会", [], lines.map((_, i) => at - (lines.length - i - 1) * minute),
);

test("线上活动由标题、原通知和入会方式判定，排除定位、同处、出行和无关场合", () => {
  for (const what of ["参加 Teams 周会", "参加远程组会", "在线参加研讨会", "参加视频会议", "Google Meet 例会", "听直播课", "参加讲座（入会码 9462）"]) {
    const t = item(what);
    assert.equal(taskConditions(t).remote, true, what);
    assert.equal(attendScene(what), null);
    assert.equal(destinationOf("到云杉大厦" + what), "");
    assert.equal(intentLines([{ source: "待办", at, text: what + " 集合" }]).length, 0);
    assert.equal(placeArrivedVerdict({ ...t, createdAt: new Date(t.createdAt).toISOString() }, at, [], [stay]), null);
    assert.equal(personCoPresenceVerdict({ ...t, createdAt: new Date(t.createdAt).toISOString() }, at, [], [stay]), null);
    assert.equal(eventProgress(t, [t], venue, [], [stay], at).holdUntil, 0);
  }
  const original = "入会链接 https://new.example.org/join/abc";
  const t = { ...item("参加季度例会"), originNote: original, original };
  assert.equal(attendedVerdict({ ...t, createdAt: new Date(t.createdAt).toISOString() }, at, { scene: "开会", basis: ["麦克风"], at, since: at - 20 * minute }, null), null);
  assert.equal(linkEvent(t, []).remote, true);
  assert.equal(attendScene("去云杉大厦开会"), "开会");
  assert.equal(attendScene("提交课程作业"), null);
  assert.equal(attendScene("报名参加研讨会"), null);
});

test("入会或同平台音频只暂缓提醒，平台冲突、会话重叠和软件退出不能消账", () => {
  const t = item("参加 Teams 周会");
  const tick = (source: string, peers = [t]) => eventProgress(t, peers, venue, [], [], at, source);
  assert.equal(tick("Teams").stage, "joined");
  assert.ok(tick("Teams").holdUntil > at);
  assert.equal(tick("Zoom").holdUntil, 0);
  assert.equal(tick("Teams", [t, item("参加线上复盘会", 2)]).holdUntil, 0);
  assert.equal(tick("").report, undefined);
  const p = eventProgress(t, [t], venue, [msg("进会了")], [], at);
  assert.equal(p.stage, "joined");
  assert.equal(p.presenceAt, undefined);
  assert.equal(p.report, undefined);
  for (const text of [mine("进会了"), mine("会议已结束"), mine("我还没开完会"), mine("等我开完会了再联系"), mine("开完会了吗"), mine("他说开完会了"), "群友：开完会了", mine("（回复 朋友「开完会了」）[引用] 好的")]) {
    assert.equal(check(t, [text], true).length, 0, text);
  }
});

test("线上课会、明确提交、指定收件人、报名均可在模型失败或空结果时无定位完成", async () => {
  for (const [what, body] of [
    ["参加 Teams 周会", "开完会了"], ["参加远程组会", "组会开完了"], ["听网课", "我上完课了"],
    ["提交植物观察作业", "植物观察作业已经提交了"], ["把物候报告发给协调员", "物候报告已经发给协调员了"],
    ["在网上报名社区比赛", "社区比赛报名成功了"], ["上传访谈记录", "访谈记录上传成功"],
  ]) {
    const t = item(what);
    assert.equal(check(t, [mine(body)]).length, 1, what);
    assert.equal(eventProgress(t, [t], venue, [msg(body)], [], at).stage, "reported", body);
    const res = await runFollowupReferee({ from: "微信·茶话会", items: [t], points: [mine(body)], saidAt: at, now: at,
      historyLines: [], chat: async () => { throw new Error("offline"); } });
    assert.equal(res.followups.length, 1, body);
  }
  const early = { ...item("提交物候报告"), dueAt: new Date(at + 480 * minute).toISOString() };
  assert.equal(check(early, [mine("物候报告提交成功")]).length, 1);
  assert.equal(check({ ...early, hasDue: false, dueAt: "" }, [mine("物候报告提交成功")]).length, 1);
});

test("同类活动、改口、收件人或对象不符、草稿、未来计划和转述都要保留原待办", () => {
  const a = item("参加线上周会"), b = item("参加远程组会", 2);
  assert.equal(check(a, [mine("开完会了")], true, [a, b]).length, 0);
  assert.equal(check(a, [mine("周会开完了")], false, [a, b])[0]?.item.id, a.id);
  assert.equal(check(a, [mine("开完会了"), mine("刚才说错了")]).length, 0);
  assert.equal(check({ ...a, dueAt: new Date(at + minute).toISOString() }, [mine("开完会了")], true).length, 0);
  const task = item("把物候报告发给协调员");
  for (const text of ["物候报告已经发给负责人了", "物候报告草稿发给协调员了", "排班表发给协调员了"]) {
    assert.equal(check(task, [mine(text)], true).length, 0, text);
  }
  const sub = item("提交植物观察作业");
  for (const text of ["植物观察作业还没提交", "植物观察作业提交失败", "植物观察作业提交了再走", "植物观察作业正在提交", "植物观察作业草稿已提交", "别人提交了植物观察作业"]) {
    assert.equal(check(sub, [mine(text)]).length, 0, text);
    assert.equal(check(sub, [mine(text)], true).length, 0, text);
  }
  assert.equal(check(sub, [mine("植物观察作业提交成功"), mine("提交失败了")]).length, 0);
  assert.equal(check(sub, [mine("植物观察作业提交成功")], false, [sub, { ...sub, id: 2, ref: 2 }]).length, 0);
});

test("复合任务需要本人参会和后续交付两项证据，可跨聊天补齐，顺序不对保持未完成", () => {
  const t = item("参加线上周会并提交纪要");
  const end = msg("开完会了", -8), receipt = { ...msg("纪要已提交"), channelId: "other" };
  const p = (evidence: EventLine[]) => eventProgress(t, [t], venue, evidence, [], at);
  assert.equal(p([end]).stage, "awaitingResult");
  assert.equal(p([receipt]).report, undefined);
  assert.equal(p([receipt, end]).report?.text, receipt.text);
  assert.equal(p([end, { ...receipt, atMs: end.atMs - 1 }]).report, undefined);
  assert.equal(check(t, [end.text], true).length, 0);
  assert.equal(check(t, [receipt.text], true).length, 0);
  assert.equal(check(t, [end.text, receipt.text]).length, 1);
  assert.equal(check(t, [mine("我开完会了，纪要已经提交了")]).length, 1);
  assert.equal(check(t, [mine("会开完了，纪要也提交了")]).length, 1);
  assert.equal(check(t, [mine("开完会了，纪要晚点再交")], true).length, 0);
  assert.equal(check(t, [mine("开完会了，组员说纪要已提交")], true).length, 0);
  assert.equal(check(item("提交会议纪要"), [end.text], true).length, 0);
  assert.equal(check({ ...t, sessionEndedAt: end.atMs }, [receipt.text]).length, 1);
  assert.equal(check(t, [receipt.text, end.text]).length, 0);
  assert.equal(check(item("上完网课后提交课后作业"), [mine("我上完课了")], true).length, 0);
});

test("原通知能提供线上线索，改期前的消息和记录卡的散会通知不核销当前任务", () => {
  const t = item("参加线上周会并提交纪要");
  assert.equal(ownDoneLine(t.what, "别忘了周会", ["同事：别忘了周会", mine("开完会了")]), "");
  const quote = "线上周会结束了";
  const decision = parseCardRefine(JSON.stringify({ action: "close", closeState: "done", quote }),
    { ...t, createdAt: new Date(t.createdAt).toISOString() },
    [{ where: "测试", kind: "source", key: "e1", atMs: at, text: quote }], at, () => false);
  assert.equal(decision.action, "keep");
  const v = { ...item("参加周会"), quote: "会议号 818181", protectedUntil: lastTaskChangeAt("改期消息[" + (at + minute) + "] 更改") };
  assert.equal(taskConditions(v).remote, true);
  assert.equal(check(v, [mine("开完会了")], true).length, 0);
  assert.equal(check(v, [mine("开完会了")]).length, 0);
});

test("跨会话实表回放覆盖暂停手机提醒、会后交付、收件人核对、重放幂等和恢复", async () => {
  if (!process.env.PARTITA_DATA_DIR) return;
  const { initMemory } = await import("../memory");
  const { initTodos, addTodo, closeTodo, openTodos, reopenTodo, todoById } = await import("../todos");
  const { initObserved, recordObserved, closeObservedForTest } = await import("../observed/store");
  const { sweepEvents, progressFor } = await import("./eventTracking");
  const { applyFollowups } = await import("./chatFollowup");
  const { timedPlans } = await import("../phone/timed");
  initMemory();
  initTodos();
  closeObservedForTest();
  assert.ok(initObserved(":memory:"));
  const due = Date.now() + 15 * minute;
  const create = (what: string, after: number) => addTodo({
    what, dueAt: new Date(due + after * minute).toISOString(), origin: "told", originNote: "模拟",
    confidence: null, discharge: "at_time", leadMin: 12,
  });
  const id = create("参加 Teams 观测周会并提交会议纪要", 0);
  const sendId = create("把观测报告发给协调员", 65);
  const closed: number[] = [];
  const record = (peer: string, after: number, body: string) => {
    const at = due + after * minute;
    recordObserved({ channel: "chat", sourceLabel: peer, groupId: "wx:" + peer + ":" + after,
      fromMs: at, toMs: at, points: [mine(body)] });
  };
  const tick = (after: number, source = "") => {
    const now = due + after * minute;
    sweepEvents(now, (event, proof) => {
      if (![id, sendId].includes(event.id)) return;
      const changes = applyFollowups([{
        item: { ref: 1, kind: "todo", id: event.id, what: event.what, dueAt: event.dueAt, hasDue: true, quote: "", crossChat: true },
        state: "done", evidenceAt: proof.atMs, quote: proof.text, dueAt: "",
      }], "本人聊天");
      assert.equal(changes.length, 1);
      closed.push(event.id);
    }, source);
    return progressFor(todoById(id)!, now);
  };
  try {
    const planned = () => timedPlans(openTodos(-1), due - 3 * minute).some(x => x.todoId === id);
    assert.equal(planned(), true);
    assert.equal(tick(-3, "Teams")?.stage, "joined");
    assert.equal(planned(), false);
    record("planning", 20, "观测周会开完了");
    assert.equal(tick(21)?.reason, "已参会，待提交会议纪要");
    assert.equal(todoById(id)?.state, "open");
    record("report", 22, "观测报告已经发给负责人了");
    tick(22);
    assert.equal(todoById(sendId)?.state, "open");
    record("notes", 23, "会议纪要已经提交了");
    tick(24);
    tick(25);
    assert.deepEqual(closed, [id]);
    assert.ok(reopenTodo(id));
    initTodos();
    record("delivery", 27, "观测报告已经发给协调员了");
    tick(28);
    tick(29);
    assert.deepEqual(closed, [id, sendId]);
    assert.equal(todoById(id)?.state, "open");
    assert.equal(todoById(sendId)?.state, "done");
  } finally {
    closeTodo(id, "dropped", "测试结束");
    closeTodo(sendId, "dropped", "测试结束");
    closeObservedForTest();
    sweepEvents(due, () => {});
  }
});
