import assert from "node:assert/strict";
import { test } from "node:test";
import type { VisionResult } from "../shared/protocol";
import type { JudgeChat } from "./judge/JudgeChat";

import { givenFailure, lookAskFirst, lookFailure, lookGiven, lookInjection } from "./look";

function seen(): VisionResult {
  return {
    summary: "一个报错页面", activity: "在调代码", text: "TypeError: x is not a function",
    facts: ["屏幕上有一行红字 TypeError"], uncertainties: ["下面那行字太小看不清"],
    sensitive: false, sourceLabel: "鼠标所在屏幕",
    analyzedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
}
const ask = (reply: string): JudgeChat => async () => reply;
const base = { recentCtx: "", skills: [], running: [], pending: null };

test("★ 事实和推测必须分开摆，而且要明说别把推测当事实", () => {
  const t = lookInjection("看看这个报错", seen());
  assert.match(t, /直接看得见的：屏幕上有一行红字 TypeError/);
  assert.match(t, /看不太清、拿不准的：下面那行字太小看不清/);
  assert.match(t, /别把上面"拿不准"那栏当成事实讲/,
    "识图那步好不容易把两栏分开，这一步再和成一锅，前面那道闸就白设了");
});

test("★ 画面里有私密内容：可以说看到了，不许念内容", () => {
  const t = lookInjection("看看", { ...seen(), sensitive: true });
  assert.match(t, /别把具体内容念出来/);
  assert.match(t, /问他要不要聊这个/, "不是装看不见，是看到了但不替他念出来");
});

test("不敏感的画面别平白加一句警告", () => {
  assert.doesNotMatch(lookInjection("看看", seen()), /私密/);
});

test("没有推测项时不硬凑那一栏", () => {
  const t = lookInjection("看看", { ...seen(), uncertainties: [], activity: "" });
  assert.doesNotMatch(t, /拿不准的：/);
  assert.doesNotMatch(t, /他可能正在/);
});

test("★ 没看成就老实说——绝不能退化成「凭窗口标题猜」", () => {
  const t = lookFailure(new Error("连不上本机模型"));
  assert.match(t, /连不上本机模型/);
  assert.match(t, /别装作看到了/);
});

test("★ 话没说满那一档，文案里绝不能暗示已经截过屏了", () => {
  const t = lookAskFirst();
  assert.match(t, /别自作主张去截屏/);
  assert.doesNotMatch(t, /看到|画面里/, "还没看呢，一个字都不能说得像看过了");
});

test("★ 递过来的图，开头那句必须是「你给我看的」而不是「我去看了你的屏幕」", () => {
  const head = lookGiven(seen(), "这报错咋回事").split("\n")[0];
  assert.match(head, /主人给你看了一张图/);
  assert.doesNotMatch(head, /屏幕/, "他递的是一张图，别说成你去看了他的屏幕");
  assert.doesNotMatch(head, /看屏幕/);
});

test("★ 他说了话就顺着那句答，别把看到的整理成清单报给他听", () => {
  const t = lookGiven(seen(), "这报错咋回事");
  assert.match(t, /这报错咋回事/, "他那句话得原样带上，不然只能干瞪着图");
  assert.match(t, /顺着他那句话答/);
  assert.match(t, /别把看到的东西整理成清单/);
});

test("他什么都没说，就别硬猜他想干嘛", () => {
  const t = lookGiven(seen(), "");
  assert.match(t, /没说什么/);
  assert.match(t, /问他想让你看哪儿/);
});

test("★ 事实和拿不准的分开摆 —— 他手里有原图，编的每一句他都对得上", () => {
  const t = lookGiven(seen(), "看看");
  assert.match(t, /直接看得见的：屏幕上有一行红字 TypeError/);
  assert.match(t, /看不太清、拿不准的：下面那行字太小看不清/);
  assert.match(t, /他手里有原图/);
});

test("★ 私密内容：他自己递的也不逐条念 —— 那是念给他听，不是看懂了", () => {
  const r = { ...seen(), sensitive: true };
  const t = lookGiven(r, "帮我看看");
  assert.match(t, /别一条条念出来/);
});

test("没有拿不准的东西时，不该硬塞一栏空的", () => {
  const r = { ...seen(), uncertainties: [], facts: [] };
  const t = lookGiven(r, "看看");
  assert.doesNotMatch(t, /拿不准的：/);
  assert.doesNotMatch(t, /直接看得见的：/);
});

test("★ 看不成就说看不成，别装作看见了", () => {
  const t = givenFailure(new Error("图太大了（12.0MB）"));
  assert.match(t, /没看成/);
  assert.match(t, /12.0MB/, "原因要带上，不然主人不知道该缩图还是该重试");
  assert.match(t, /别装作看见了/);
});

test("★ 画面上的字要原样带上 —— 提示词不问，模型就不念", () => {
  const t = lookInjection("看看这个报错", seen());
  assert.match(t, /TypeError: x is not a function/);
  assert.match(t, /原样抄的/);
});

test("递过来的图同样要带上字", () => {
  assert.match(lookGiven(seen(), "这啥意思"), /TypeError: x is not a function/);
});

test("画面上没字就不硬摆这一栏", () => {
  const t = lookInjection("看看", { ...seen(), text: "" });
  assert.doesNotMatch(t, /原样抄的/);
});
