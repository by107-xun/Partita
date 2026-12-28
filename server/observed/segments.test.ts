import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _setLabelDir, labels, setEventNote, setSegLabel } from "./eventLabels";
import { backfillSegments, listSegments, segmentOf, speakerOf } from "./segments";
import { closeObservedForTest, initObserved, recordObserved } from "./store";

const T = Date.parse("2026-10-27T10:00:00+08:00");

test("🧵 微信要点 → 谁说的；「我（主人自己）」= 我", () => {
  assert.equal(speakerOf("小林：周五之前把海报发群里"), "小林");
  assert.equal(speakerOf("我（主人自己）：好的我来弄"), "我");
  assert.equal(speakerOf("小林 发来文件：迎新方案.docx"), "小林");
  assert.equal(speakerOf("没有冒号的一句话"), "");
});

test("🧵 一段见闻 → 片段：微信记发言人；随身听只记被提到的三字名（嘈杂转写的两字名多半是普通词）", () => {
  const chat = segmentOf({ channel: "chat", points: ["小林：周五之前把海报发群里", "我（主人自己）：好的"], sourceLabel: "社团干部群", doing: "微信群聊·社团干部群", fromMs: T, toMs: T + 60_000, groupId: "wx:g1:1" });
  assert.deepEqual(chat.people.filter((p) => p.role === "说话").map((p) => p.who), ["小林", "我"]);
  assert.equal(chat.id, "wx:g1:1");
  assert.match(chat.gist, /小林：周五之前把海报发群里 \/ 我（主人自己）：好的/);
  const rec = segmentOf({ channel: "recording", points: ["老师说下周让张小明带大家复习星图"], sourceLabel: "手机麦克风", doing: "上课", fromMs: T, toMs: T, groupId: "phone-mic:a" });
  assert.ok(rec.people.every((p) => p.role === "被提到"));
  const long = segmentOf({ channel: "recording", points: ["很长".repeat(200)], sourceLabel: "", doing: "", fromMs: T, toMs: T, groupId: "x" });
  assert.ok(long.gist.length <= 241);
});

test("🧵 从见闻库补片段：一组一段、再补不重复；默认不列看视频那类", () => {
  assert.ok(initObserved(":memory:"));
  try {
    recordObserved({ channel: "chat", points: ["小林：周五之前把海报发群里"], sourceLabel: "社团干部群", doing: "微信群聊", fromMs: T, toMs: T, groupId: "wx:g1:1" });
    recordObserved({ channel: "recording", points: ["讲到恒星演化的主序阶段"], sourceLabel: "手机麦克风", doing: "上课", fromMs: T + 3600_000, toMs: T + 3700_000, groupId: "phone-mic:a" });
    recordObserved({ channel: "media", points: ["视频里讲了一种做菜的方法"], sourceLabel: "某视频", doing: "看视频", fromMs: T + 7200_000, toMs: T + 7200_000, groupId: "media:1" });
    assert.equal(backfillSegments(T - 1000, T + 86_400_000), 0, "实时已写入时增量补齐不重复覆盖");
    assert.equal(backfillSegments(T - 1000, T + 86_400_000, { forceReplace: true }), 3, "显式 forceReplace 时覆盖重建 3 条");
    assert.deepEqual(listSegments(T - 1000, T + 86_400_000).map((s) => s.id), ["wx:g1:1", "phone-mic:a"]);
    assert.equal(listSegments(T - 1000, T + 86_400_000, { withMedia: true }).length, 3);
  } finally { closeObservedForTest(); }
});

test("🧵 同 groupId 连续写入片段：合并保留前句要点与发言人，不静默覆写丢上下文", () => {
  assert.ok(initObserved(":memory:"));
  try {
    recordObserved({
      channel: "chat",
      points: ["我（主人自己）：明天不行，下周再约时间吧"],
      sourceLabel: "赵经理",
      doing: "微信·赵经理",
      fromMs: T,
      toMs: T,
      groupId: "wx:zhao:100",
    });
    recordObserved({
      channel: "chat",
      points: ["赵经理：好的", "赵经理：那下周我们约时间"],
      sourceLabel: "赵经理",
      doing: "微信·赵经理",
      fromMs: T,
      toMs: T + 15_000,
      groupId: "wx:zhao:100",
    });
    const segs = listSegments(T - 1000, T + 60_000);
    assert.equal(segs.length, 1);
    assert.match(segs[0].gist, /下周再约时间吧/);
    assert.match(segs[0].gist, /那下周我们约时间/);
    assert.equal(segs[0].endAt, T + 15_000);
    assert.deepEqual(segs[0].people.filter((p) => p.role === "说话").map((p) => p.who).sort(), ["我", "赵经理"]);
  } finally { closeObservedForTest(); }
});

test("🏷 标注：同名 = 同一件事；无关；改名带着片段走；撤标后没人用的空事件名清掉", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evlabels-"));
  try {
    _setLabelDir(dir);
    setSegLabel("a", { event: " 迎新海报 " });
    setSegLabel("b", { event: "迎新海报" });
    setSegLabel("c", { unrelated: true });
    assert.deepEqual(Object.keys(labels().events), ["迎新海报"]);
    setEventNote("迎新海报", { userTodo: "周五前把海报发群里", appTask: "先出两版草稿" });
    setEventNote("迎新海报", { rename: "社团迎新海报" });
    const l = labels();
    assert.equal(l.segs.a.event, "社团迎新海报");
    assert.equal(l.events["社团迎新海报"].userTodo, "周五前把海报发群里");
    assert.equal(l.segs.c.unrelated, true);
    setSegLabel("e", { chitchat: true });
    setSegLabel("f", { event: " 闲聊 " });
    assert.equal(labels().segs.e.chitchat, true);
    assert.deepEqual(labels().segs.f, { chitchat: true, at: labels().segs.f.at }, "事件名写「闲聊」= 闲聊标记，不当成一件事");
    assert.ok(!labels().events["闲聊"], "闲聊不进事件列表");
    setSegLabel("d", { event: "临时起的名" });
    setSegLabel("d", {});
    assert.ok(!labels().events["临时起的名"], "撤标后空名字清掉");
  } finally { _setLabelDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});
