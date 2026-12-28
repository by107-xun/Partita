import assert from "node:assert/strict";
import { test } from "node:test";
import { FOLLOW_MS, FOLLOW_TURNS, contextBefore, isDirectTodoRetraction, judgeFollowUp, looksLikeTodoCancel, planFromReply, stillFollowing } from "./todoFollowUp";
import { namesThirdParty } from "./assignee";
import { hasExplicitSelfSubject, makeTodoExtractor, needsContext, shouldDeferAmbientVoiceTodo, withContext } from "./todoJudge";

const NOW = Date.parse("2026-09-21T09:00:00+08:00");
const recent = { what: "去体检" };

test("🔗 不是补充就不动；坏回复也不动", () => {
  assert.equal(planFromReply('{"add":false}', recent, "今天好冷", NOW), null);
  assert.equal(planFromReply("不是 JSON", recent, "今天好冷", NOW), null);
});

test("🔗 补时间：时间由代码从他这句话里找，模型说的不算", () => {
  const p = planFromReply('{"add":true,"what":"去体检","when":"下周二"}', recent, "明天上午九点吧", NOW);
  assert.ok(p?.dueAt && p.dueAt.startsWith("2026-09-2"));
  assert.equal(p?.what, undefined, "标题没变就不改");
  const none = planFromReply('{"add":true,"what":"去体检"}', recent, "在市医院那边", NOW);
  assert.deepEqual(none, {}, "他没说时间，就不安时间");
});

test("🔗 补内容：新标题要对得上原来那条加这句话，编的不收", () => {
  const add = { what: "周一要寄个东西" };
  assert.equal(planFromReply('{"add":true,"what":"周一把合同寄给房东"}', add, "是寄给房东的合同", NOW)?.what, "周一把合同寄给房东");
  assert.equal(planFromReply('{"add":true,"what":"明晚飞去外地出差开大会"}', add, "是寄给房东的合同", NOW)?.what, undefined);
});

test("🔗 只看刚记下的：过了几分钟、过了几句就不算接着说", () => {
  const r = { id: 1, what: "x", at: NOW, turns: 0 };
  assert.equal(stillFollowing(r, NOW + 1000), true);
  assert.equal(stillFollowing(r, NOW + FOLLOW_MS + 1), false);
  assert.equal(stillFollowing({ ...r, turns: FOLLOW_TURNS }, NOW + 1000), false);
  assert.equal(stillFollowing(null, NOW), false);
});

test("🔗 判的时候给模型看记下的和他接着说的", async () => {
  let seen = "";
  await judgeFollowUp(async (q) => { seen = q.user; return '{"add":false}'; }, recent, "周三吧", NOW);
  assert.match(seen, /去体检[\s\S]*周三吧/);
});

test("🔗 上文：取这句之前的几句，不含这句和它的回复", () => {
  const h = [
    { role: "system", content: "人格" },
    { role: "user", content: "导师让我写个报告" },
    { role: "assistant", content: "什么时候要" },
    { role: "user", content: "那就周五吧" },
    { role: "assistant", content: "好" },
  ];
  assert.deepEqual(contextBefore(h, "那就周五吧"), ["他：导师让我写个报告", "你：什么时候要"]);
  assert.deepEqual(contextBefore(h, "那就周五吧", 1), ["你：什么时候要"]);
  assert.deepEqual(contextBefore([], "x"), []);
});

test("🔗 别人让我做的是我的活，我让别人做的才是第三方", () => {
  for (const s of ["导师让我写个报告", "老板叫我明天去开会", "老师请我周五交材料", "喊我去吃饭", "让咱们下午开会"]) assert.equal(namesThirdParty(s), false, s);
  for (const s of ["让小王去交", "我让小王交", "叫前台寄", "让他来弄", "老板让我叫小王去交"]) assert.equal(namesThirdParty(s), true, s);
});

test("🔗 说不全的句子才带上文", () => {
  for (const s of ["那就周五吧", "周五下午吧", "这个明天交", "把那个发给他明天之前弄好吧大概"]) assert.equal(needsContext(s), true, s);
  assert.equal(needsContext("明天下午三点要去会议室开组会"), false);
  assert.match(withContext("那就周五吧", ["他：写报告"]), /写报告[\s\S]*他刚说的这句：那就周五吧/);
});

const pickerOf = (seen: string[]) => (async (req: { user: string }) => { seen.push(req.user); return { best: "YES", confidence: 0.9, from: "text" }; }) as never;

test("🔗 说不全的句子：模型看得到上文，事情可以从上文来，时间只认他这句", async () => {
  const seen: string[] = [];
  const ex = makeTodoExtractor(pickerOf(seen), async (q) => { seen.push(q.user); return JSON.stringify({ what: "写报告", when: "周五" }); }, () => "现在");
  const r = await ex("那就周五吧", NOW, ["他：导师让我写个报告"]);
  assert.equal(r.draft?.what, "写报告");
  assert.ok(r.draft?.dueAt);
  assert.ok(seen.every((u) => u.includes("写个报告")));
});

test("🔗 说全了的句子跟以前完全一样：不带上文，事情也不能从上文来", async () => {
  const seen: string[] = [];
  const ex = makeTodoExtractor(pickerOf(seen), async (q) => { seen.push(q.user); return JSON.stringify({ what: "写报告", when: "" }); }, () => "现在");
  const r = await ex("明天下午三点要去会议室开组会", NOW, ["他：导师让我写个报告"]);
  assert.ok(seen.every((u) => u === "明天下午三点要去会议室开组会"));
  assert.equal(r.draft, null, "抠出来的跟这句对不上，照旧不记");
});

test("🔗 澄清撤回：刚记下待办后说「不是我，是单纯吐槽」等直接撤回，普通闲聊不误撤", async () => {
  for (const s of ["不是我，是单纯吐槽", "这不是我的活", "记错了，别记", "纯吐槽而已", "不是待办"]) {
    assert.equal(isDirectTodoRetraction(s), true, s);
    let called = 0;
    const p = await judgeFollowUp(async () => { called++; return '{"add":false}'; }, { what: "回工位干活" }, s, NOW);
    assert.deepEqual(p, { cancel: true }, s);
    assert.equal(called, 0, "直白澄清零模型直撤");
  }
  assert.equal(looksLikeTodoCancel("刚那是说舍友的，别当成我的"), true);
  assert.deepEqual(planFromReply('{"cancel":true}', { what: "回工位干活" }, "刚那是说舍友的", NOW), { cancel: true });
  assert.equal(planFromReply('{"cancel":true}', { what: "回工位干活" }, "今天天气不错", NOW), null, "原话没撤回字眼时不信模型乱撤");
});

test("🎙 一直听未点名防误抽：无主语吐槽降级进待确认，明说「我」或打字/提醒照常直记", () => {
  assert.equal(hasExplicitSelfSubject("马上快要十点了还要回工位要干活"), false);
  assert.equal(hasExplicitSelfSubject("我操马上快要十点了还要回工位"), false, "粗口里的「我」不算主语");
  assert.equal(hasExplicitSelfSubject("给我发个文件"), false, "受事「给我」不算主语");
  assert.equal(hasExplicitSelfSubject("我明天十点要去开会"), true);
  assert.equal(hasExplicitSelfSubject("咱们下午三点碰一下"), true);

  assert.equal(shouldDeferAmbientVoiceTodo({ text: "马上快要十点了还要回工位要干活", ambientVoice: true, asked: false, confidence: null }).defer, true);
  assert.equal(shouldDeferAmbientVoiceTodo({ text: "我明天十点要去开会", ambientVoice: true, asked: false, confidence: 0.55 }).defer, true, "把握低于 0.7 也先确认");
  assert.equal(shouldDeferAmbientVoiceTodo({ text: "我明天十点要去开会", ambientVoice: true, asked: false, confidence: null }).defer, false, "明说「我」且没低把握 → 直接记");
  assert.equal(shouldDeferAmbientVoiceTodo({ text: "帮我记一下十点交表", ambientVoice: true, asked: true, confidence: null }).defer, false, "明确叫记 → 直接记");
  assert.equal(shouldDeferAmbientVoiceTodo({ text: "十点交表", ambientVoice: false, asked: false, confidence: null }).defer, false, "控制台打字/点名说话 → 照旧直接记");
});
