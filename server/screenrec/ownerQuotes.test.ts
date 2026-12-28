import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerQuotes, stripFillers } from "./ownerQuotes";

const NAMES = ["志远", "陈志远"];
const P = (min: number, text: string, unsure = false) => ({ atMs: min * 60_000, text, unsure });

test("★★ 叫到他的那一块原话引出来；名字在块尾就连下一块", () => {
  const q = ownerQuotes([
    P(0, "今天先说分工"),
    P(1, "问卷统计这块是晓楠和志远"),
    P(1.2, "你们两个跟我做，下周三之前交"),
    P(5, "别的没事了"),
  ], NAMES);
  assert.equal(q.length, 1);
  assert.equal(q[0].why, "named");
  assert.equal(q[0].text, "问卷统计这块是晓楠和志远你们两个跟我做，下周三之前交");
});

test("★★ 没叫名字、但刚叫过他：「你们两个 / 你这边」一分钟内算，过了就不算", () => {
  const q = ownerQuotes([
    P(0, "志远你先看一下样本"),
    P(0.5, "然后你们两个把表对一遍"),
    P(3, "你们两个明天再说"),
  ], NAMES);
  assert.deepEqual(q.map((x) => x.why), ["named", "afterNamed"]);
});

test("★ 对所有人说的：得带日期 / 截止 / 禁止才列；挨着的并成一条；「字号」不算日期", () => {
  const q = ownerQuotes([
    P(0, "大家辛苦了今天的会很顺利"),
    P(1, "大家二十号之前把附件填好"),
    P(1.2, "大家也不要把数据发到外面去"),
    P(3, "大家的表格字号统一一下"),
  ], NAMES);
  assert.equal(q.length, 1);
  assert.equal(q[0].why, "everyone");
  assert.equal(q[0].text, "大家二十号之前把附件填好大家也不要把数据发到外面去");
});

test("名字只凭弱迹象认出来的，带上「不确定」；口头语去掉、别的一个字不改", () => {
  const q = ownerQuotes([P(0, "呃嗯志远你跟师姐然后然后沟通一下", true)], NAMES);
  assert.equal(q[0].unsure, true);
  assert.equal(stripFillers("呃嗯志远你跟师姐然后然后沟通一下"), "志远你跟师姐然后沟通一下");
});

test("★★ 名字在块头：带上上一块的后半截（「是什么事」常在前面）", () => {
  const q = ownerQuotes([P(0, "关于样本展示这件事师姐会带"), P(0.3, "志远去做你们回头沟通一下"), P(3, "好")], NAMES);
  assert.equal(q[0].text, "关于样本展示这件事师姐会带志远去做你们回头沟通一下");
});

test("★★ 他自己说的（麦克风那路）：答应了什么就连前面在问什么一起列；随口的「嗯」不列", () => {
  const q = ownerQuotes([
    { atMs: 0, text: "表格这块谁有空接一下" },
    { atMs: 5_000, text: "嗯", self: true },
    { atMs: 8_000, text: "好的我来吧", self: true },
    { atMs: 60_000, text: "别的没事了" },
  ], NAMES);
  assert.equal(q.length, 1);
  assert.equal(q[0].why, "self");
  assert.equal(q[0].text, "表格这块谁有空接一下【你】好的我来吧");
});

test("他一开口，后面别人接着说「你这边 / 你跟」也算在跟他说", () => {
  const q = ownerQuotes([
    { atMs: 0, text: "我这周比较空", self: true },
    { atMs: 20_000, text: "那你这边先把初稿写了吧" },
  ], NAMES);
  assert.deepEqual(q.map((x) => x.why), ["afterNamed"]);
});
