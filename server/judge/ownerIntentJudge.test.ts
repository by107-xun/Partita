import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GUESS_COOLDOWN_MS, INTENT_MIN_CONFIDENCE, type IntentClues,
  cleanGuess, cluesText, evidenceHolds, makeOwnerIntentJudge, worthGuessingIntent,
} from "./ownerIntentJudge";

const T0 = 1_700_000_000_000;
const clues = (over: Partial<IntentClues> = {}): IntentClues => ({
  ownerState: { label: "写代码", basis: "probed", since: T0, updatedAt: T0, freshness: "active", urgency: 0.1 },
  recentOwnerLines: ["周五之前得把那个报告交了", "这段数据还得再理一遍"],
  ...over,
});

test("★ 两样线索都有才值得问", () => {
  assert.equal(worthGuessingIntent(clues(), 0, T0), true);
});

test("★★ 只知道他在用什么软件 → 不问。那推不出目标，只是 STATE 换个说法", () => {
  assert.equal(worthGuessingIntent(clues({ recentOwnerLines: [] }), 0, T0), false);
  assert.equal(worthGuessingIntent(clues({ recentOwnerLines: ["嗯", "哦"] }), 0, T0), false);
});

test("★★ 不知道他在做什么 → 不问。没有锚，推出来的一定是编的", () => {
  const none = { label: "", basis: "none" as const, since: 0, updatedAt: 0, freshness: "gone" as const, urgency: 0 };
  assert.equal(worthGuessingIntent(clues({ ownerState: none }), 0, T0), false);
});

test("★ 十分钟冷却 —— 目标不是秒级的东西，每轮都猜纯属烧钱", () => {
  assert.equal(worthGuessingIntent(clues(), T0 - GUESS_COOLDOWN_MS + 1000, T0), false);
  assert.equal(worthGuessingIntent(clues(), T0 - GUESS_COOLDOWN_MS - 1000, T0), true);
});

test("★★★ evidence 必须在线索里原样出现", () => {
  const text = cluesText(clues());
  assert.equal(evidenceHolds("周五之前得把那个报告交了", text), true);
  assert.equal(evidenceHolds("把那个报告交了", text), true, "抄一小段也算");
  assert.equal(evidenceHolds("他说要准备年终述职", text), false, "★ 线索里根本没有这句 —— 这就是编的");
});

test("★★ 标点空白不算数，但内容得真有", () => {
  const text = cluesText(clues());
  assert.equal(evidenceHolds("周五之前，得把那个报告交了。", text), true);
  assert.equal(evidenceHolds("周五之前得把那个 PPT 交了", text), false, "改了一个词就不是抄的了");
});

test("★ 太短的片段不算担保 —— 随便撞上等于没核", () => {
  const text = cluesText(clues());
  assert.equal(evidenceHolds("报告", text), false);
  assert.equal(evidenceHolds("", text), false);
  assert.equal(evidenceHolds(null, text), false);
  assert.equal(evidenceHolds(42, text), false);
});

test("句子太长太短都不收", () => {
  assert.equal(cleanGuess("「做那个季度报告」"), "做那个季度报告");
  assert.equal(cleanGuess("交"), "");
  assert.equal(cleanGuess("啊".repeat(31)), "");
});

const picker = (best: string, confidence: number | null) =>
  (async () => ({ best, p: null, confidence, from: "logprobs", mass: 1 })) as never;
const chatOf = (reply: string) => (async () => reply) as never;

test("★ 三段都过 → 猜出来，把握跟着带出来", async () => {
  const j = makeOwnerIntentJudge(picker("YES", 0.95), chatOf(JSON.stringify({
    attention: "整理报告数据", goal: "周五交掉报告", evidence: "周五之前得把那个报告交了",
  })));
  const r = await j(clues());
  assert.equal(r.guess?.goal, "周五交掉报告");
  assert.equal(r.guess?.confidence, 0.95);
});

test("★★★ 指不出出处 → 整条不收，哪怕它答得很像样", async () => {
  const j = makeOwnerIntentJudge(picker("YES", 0.99), chatOf(JSON.stringify({
    attention: "准备年终述职", goal: "升职", evidence: "他说想升职",
  })));
  const r = await j(clues());
  assert.equal(r.guess, null);
  assert.match(r.why, /指不出出处/);
});

test("★★ 判了看不出 → 不猜。猜不出来是常态，不是失败", async () => {
  let called = 0;
  const j = makeOwnerIntentJudge(picker("NO", 0.8), (async () => { called++; return "{}"; }) as never);
  const r = await j(clues());
  assert.equal(r.guess, null);
  assert.equal(called, 0, "② 说没有就别进第三段");
});

test("★★ 它连 YES 都不太想说 → 省下第二次调用", async () => {
  let called = 0;
  const j = makeOwnerIntentJudge(picker("YES", INTENT_MIN_CONFIDENCE - 0.01),
    (async () => { called++; return "{}"; }) as never);
  const r = await j(clues());
  assert.equal(r.guess, null);
  assert.equal(called, 0);
  assert.match(r.why, /连问都不值得问/);
});

test("★★★ 0.84 这种【真阳性】必须放过去 —— 借来的 0.9 门槛当初把它杀了", async () => {
  const j = makeOwnerIntentJudge(picker("YES", 0.84), chatOf(JSON.stringify({
    attention: "整理报告数据", goal: "周五交掉报告", evidence: "周五之前得把那个报告交了",
  })));
  assert.equal((await j(clues())).guess?.goal, "周五交掉报告");
});

test("★ 拿不到把握（没走本机）→ 丢", async () => {
  const j = makeOwnerIntentJudge(picker("YES", null), chatOf("{}"));
  assert.match((await j(clues())).why, /拿不准就丢/);
});

test("★★ 吐坏 JSON / 判挂了 → 当没猜出来，绝不影响这一轮对话", async () => {
  assert.equal((await makeOwnerIntentJudge(picker("YES", 0.95), chatOf("我觉得…"))(clues())).guess, null);
  const boom = (async () => { throw new Error("ollama 没应"); }) as never;
  assert.match((await makeOwnerIntentJudge(boom, chatOf("{}"))(clues())).why, /猜意图出错/);
});

test("★ 线索里只放【他自己说的】—— 桌宠说的不算线索", () => {
  const text = cluesText(clues());
  assert.ok(text.includes("周五之前得把那个报告交了"));
  assert.ok(text.includes("写代码"));
  assert.ok(text.includes("探到的"), "★ 凭什么知道的要摆在线索里 —— 粗类别和他亲口说的不是一回事");
});

import { INTENT_MAX_EVIDENCE_CHARS } from "./ownerIntentJudge";

test("★★★ 出处长度闸已校准为 48 字（允许跨行短锚点，拦截整段糊抄）", () => {
  assert.equal(INTENT_MAX_EVIDENCE_CHARS, 48);
});

test("★ 跨行短锚点（<=48 字）通过，整段超长糊抄（>48 字）被拦住", async () => {
  const shortCrossLine = clues().recentOwnerLines.join("");
  assert.ok(shortCrossLine.length <= INTENT_MAX_EVIDENCE_CHARS);
  const jOk = makeOwnerIntentJudge(picker("YES", 0.9), chatOf(JSON.stringify({
    attention: "整理报告", goal: "交报告", evidence: shortCrossLine,
  })));
  assert.ok((await jOk(clues())).guess, "合法跨行短出处应放行");

  const longLines = [
    "周五之前得把那个季度总结报告的数据表格全部重新核对并导出成图表再发过去",
    "另外这一段文字太长了把整段话原样糊抄进去并不能证明模型锚定了具体哪一句",
  ];
  const longClues = clues({ recentOwnerLines: longLines });
  const tooLong = longLines[0] + longLines[1];
  assert.ok(tooLong.length > INTENT_MAX_EVIDENCE_CHARS);
  const jBad = makeOwnerIntentJudge(picker("YES", 0.9), chatOf(JSON.stringify({
    attention: "整理报告", goal: "交报告", evidence: tooLong,
  })));
  const res = await jBad(longClues);
  assert.equal(res.guess, null, "超长整段糊抄应被长度闸拦住");
  assert.match(res.why, /太长/);
});
