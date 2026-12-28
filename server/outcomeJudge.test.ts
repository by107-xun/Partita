import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./judge/JudgeChat";
import { judgeWorkOutcome, outcomeIsDone } from "./judge/outcomeJudge";

const say = (reply: string): JudgeChat => async () => reply;

test("★ 它在反问就是没办成 —— 真机原话：告诉我之后我马上建", async () => {
  const o = await judgeWorkOutcome(say('{"kind":"asked_back","why":"它说没看到具体内容，让你补充完再建"}'),
    { task: "建个 8.28.md", output: "你的消息似乎在「内容以」这里中断了…告诉我之后我马上建。" });
  assert.equal(o.kind, "asked_back");
  assert.equal(outcomeIsDone(o), false);
});

test("说没权限也是没办成", async () => {
  const o = await judgeWorkOutcome(say('{"kind":"refused","why":"它说被权限挡住了，够不到桌面"}'),
    { task: "建文件", output: "我被权限挡住了，需要你先放行。" });
  assert.equal(outcomeIsDone(o), false);
  assert.match(o.why, /权限/);
});

test("真办成了才算办成", async () => {
  const o = await judgeWorkOutcome(say('{"kind":"done","why":"它说文件已经写好了"}'),
    { task: "建文件", output: "已创建 8.28.md" });
  assert.equal(outcomeIsDone(o), true);
});

test("★ 空输出不许当成办成了", async () => {
  const o = await judgeWorkOutcome(say('{"kind":"done","why":"随便说的"}'), { task: "建文件", output: "   " });
  assert.equal(o.kind, "unclear", "一个字都没输出，凭什么算办成");
  assert.equal(outcomeIsDone(o), false);
});

test("★ 判断器坏了要往「没办成」那边倒，绝不能默认办成", async () => {
  const broken: JudgeChat = async () => { throw new Error("模型挂了"); };
  const o = await judgeWorkOutcome(broken, { task: "建文件", output: "一些输出" });
  assert.equal(outcomeIsDone(o), false,
    "★说没办成而其实办成了，主人再确认一下就好；反过来他要等到发现文件不存在");
});

test("模型乱填的档位一律落到 unclear", async () => {
  const o = await judgeWorkOutcome(say('{"kind":"成功了","why":"x"}'), { task: "t", output: "o" });
  assert.equal(o.kind, "unclear");
});

test("JSON 里裹了别的字也要能捞出来", async () => {
  const o = await judgeWorkOutcome(say('好的：{"kind":"refused","why":"它说做不了"} 以上'), { task: "t", output: "o" });
  assert.equal(o.kind, "refused");
});
