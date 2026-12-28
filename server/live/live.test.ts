import assert from "node:assert/strict";
import { test } from "node:test";
import { LIVE_CALLS_PER_HOUR, judgeLiveReply, livePrompt, parseLiveAnswer, underLiveFuse } from "./answer";
import { LIVE_OFF, LIVE_SETTLE_MS, liveCommandOf, sceneSettled, setManual, shouldTellAutoOn, stepMode } from "./mode";
import { PAUSE_MS, QuestionWatcher, type RecognizerPort, looksLikeQuestion } from "./trigger";

test("⚡ 没答要说得出为什么：不是 JSON / 模型判不算 / 口头禅 / 问题对不上，答得了的照常答", () => {
  const tail = "这种材料属于甲级还是乙级";
  const say = (q: string, a: string) => JSON.stringify({ q, a });
  assert.deepEqual(judgeLiveReply("不是 JSON", tail, ""), { why: "模型回的不是 JSON" });
  assert.deepEqual(judgeLiveReply(say("", ""), tail, ""), { why: "模型判不是能答的提问" });
  assert.deepEqual(judgeLiveReply(say("懂了吗？", "懂了"), "懂了吗", ""), { why: "只是口头禅", q: "懂了吗？" });
  assert.deepEqual(judgeLiveReply(say("某设备怎么装零件？", "从上面装"), tail, ""), { why: "模型改写的问题跟听到的对不上", q: "某设备怎么装零件？" });
  assert.deepEqual(judgeLiveReply(say("这种材料属于甲级还是乙级？", "乙级"), tail, ""), { answer: { q: "这种材料属于甲级还是乙级？", a: "乙级" } });
});

const T = Date.parse("2026-10-27T10:00:00+08:00");

function fakeRec(script: { atMs: number; text: string }[], endpoints: number[] = []): RecognizerPort & { heard: number } {
  let heard = 0, base = "", off = 0;
  return {
    get heard() { return heard; },
    feed(s) { heard += (s.length / 16000) * 1000; },
    partial() { const cur = [...script].reverse().find((x) => x.atMs <= heard)?.text ?? ""; return cur.startsWith(base) ? cur.slice(base.length + off) : cur; },
    endpoint() { return endpoints.some((e) => Math.abs(e - heard) < 50); },
    reset() { base = [...script].reverse().find((x) => x.atMs <= heard)?.text ?? ""; off = 0; },
  };
}
const loud = (ms: number) => new Int16Array((16000 * ms) / 1000).fill(3000);
const quiet = (ms: number) => new Int16Array((16000 * ms) / 1000);

test("⚡ 像在问：疑问词 / 还是 / 吗呢；太短、陈述句不算", () => {
  assert.equal(looksLikeQuestion("某类材料它是甲级还是乙级啊"), true);
  assert.equal(looksLikeQuestion("这个为什么要先预热"), true);
  assert.equal(looksLikeQuestion("我们来看下一页"), false);
  assert.equal(looksLikeQuestion("吗"), false);
});

test("⚡ 一停下来就触发（不等识别器判一句说完），同一截只触发一次", () => {
  const w = new QuestionWatcher(fakeRec([{ atMs: 0, text: "" }, { atMs: 400, text: "今天讲分级" }, { atMs: 1500, text: "今天讲分级某类材料它是甲级还是乙级啊" }]));
  let fired = null;
  for (let i = 0; i < 20 && !fired; i++) fired = w.feed(loud(100));
  assert.equal(fired, null, "一直在说就不触发");
  for (let i = 0; i < 6 && !fired; i++) fired = w.feed(quiet(100));
  assert.ok(fired, `静 ${PAUSE_MS} 毫秒左右就该触发`);
  assert.match(fired!.tail, /甲级还是乙级/);
  let again = null;
  for (let i = 0; i < 10; i++) again = again ?? w.feed(quiet(100));
  assert.equal(again, null, "接着静着不再重复触发");
});

test("⚡ 停了但不像问：这截算看过，后面新说的问句才触发，前面那截当前文", () => {
  const w = new QuestionWatcher(fakeRec([{ atMs: 0, text: "今天讲某类材料的分级" }, { atMs: 1500, text: "今天讲某类材料的分级它是甲级还是乙级" }]));
  let f = null;
  for (let i = 0; i < 10; i++) f = f ?? w.feed(quiet(100));
  assert.equal(f, null);
  for (let i = 0; i < 6; i++) w.feed(loud(100));
  for (let i = 0; i < 6 && !f; i++) f = w.feed(quiet(100));
  assert.ok(f);
  assert.equal(f!.tail, "它是甲级还是乙级");
  assert.match(f!.context, /分级$/);
});

test("⚡ 答案要跟听到的那截对得上：编一个别的问题来答的不收；空的、口头禅不收", () => {
  const tail = "某类材料它是甲级还是乙级啊";
  assert.deepEqual(parseLiveAnswer(JSON.stringify({ q: "某类材料是甲级还是乙级？", a: "乙级" }), tail, ""), { q: "某类材料是甲级还是乙级？", a: "乙级" });
  assert.equal(parseLiveAnswer(JSON.stringify({ q: "某设备怎么装零件？", a: "从上面装" }), tail, ""), null);
  assert.equal(parseLiveAnswer(JSON.stringify({ q: "", a: "" }), tail, ""), null);
  assert.equal(parseLiveAnswer(JSON.stringify({ q: "懂了吗？", a: "懂了" }), "懂了吗", ""), null);
  assert.equal(parseLiveAnswer("不是 JSON", tail, ""), null);
  assert.match(livePrompt(tail, "", "上课", []), /没搜到/);
});

test("⚡ 保险丝：一小时最多问这么多次", () => {
  const log: number[] = [];
  for (let i = 0; i < LIVE_CALLS_PER_HOUR; i++) assert.equal(underLiveFuse(T, log), true);
  assert.equal(underLiveFuse(T, log), false);
  assert.equal(underLiveFuse(T + 3600_001, log), true, "一小时后又能问");
});

test("⚡ 像在上课就自动开；场合结束自动关", () => {
  let r = stepMode(LIVE_OFF, "上课", T);
  assert.equal(r.event, "auto_on");
  assert.deepEqual([r.next.on, r.next.by, r.next.scene], [true, "auto", "上课"]);
  r = stepMode(r.next, "上课", T + 10_000);
  assert.equal(r.event, null);
  r = stepMode(r.next, null, T + 20_000);
  assert.equal(r.event, "auto_off");
  assert.equal(r.next.on, false);
});

test("⚡ 他手动关了：这个场合里不再自动开；场合换了（下课）才解除，下一节课又能自动开", () => {
  let m = stepMode(LIVE_OFF, "上课", T).next;
  m = setManual(m, false, "上课", T + 1000);
  assert.equal(m.muted, "上课");
  assert.equal(stepMode(m, "上课", T + 60_000).event, null, "还在这节课里：不开");
  m = stepMode(m, null, T + 3600_000).next;
  assert.equal(m.muted, null, "下课了：解除");
  assert.equal(stepMode(m, "上课", T + 7200_000).event, "auto_on", "下一节课：又自动开");
});

test("⚡ 他手动开的：场合没了也不自动关；他关了才关", () => {
  let m = setManual(LIVE_OFF, true, null, T);
  assert.deepEqual([m.on, m.by], [true, "manual"]);
  m = stepMode(m, null, T + 60_000).next;
  assert.equal(m.on, true);
  m = setManual(m, false, null, T + 120_000);
  assert.equal(m.on, false);
  assert.equal(m.muted, "（无）");
  assert.equal(stepMode(m, "开会", T + 180_000).event, "auto_on", "关的时候没场合，后来开会了 = 场合换了，照样自动开");
});

test("⚡ 口头开关：要说到「实时」或「答题模式」，再说开 / 关；别的话不算", () => {
  assert.equal(liveCommandOf("帮我开一下实时答题"), true);
  assert.equal(liveCommandOf("把实时模式关了"), false);
  assert.equal(liveCommandOf("实时答题不用了"), false);
  assert.equal(liveCommandOf("关掉吧"), null, "没说关什么");
  assert.equal(liveCommandOf("帮我答题"), null, "让它答一道题，不是开模式");
  assert.equal(liveCommandOf("今天的实时答题效果怎么样，感觉延迟还挺高的你说呢"), null, "长句是在聊，不是命令");
});

test("⚡ 讲课的口头话不算在问：连接词的呢、这么那么、什么的", () => {
  assert.equal(looksLikeQuestion("我们先看第二部分然后呢"), false);
  assert.equal(looksLikeQuestion("这个样本量但是呢"), false);
  assert.equal(looksLikeQuestion("把图表表格什么的放后面"), false);
  assert.equal(looksLikeQuestion("这组数据也没什么差别"), false);
  assert.equal(looksLikeQuestion("结果就这么放上去"), false);
});

test("⚡ 真在问的照样触发：句尾的吗呢、疑问词（宁可多问不能漏）", () => {
  assert.equal(looksLikeQuestion("这个结论大家同意吗"), true);
  assert.equal(looksLikeQuestion("那第二种方法的问题呢"), true);
  assert.equal(looksLikeQuestion("这两组为什么不一样"), true);
  assert.equal(looksLikeQuestion("没什么问题那这个指标是什么"), true, "去掉口头话后还有疑问词");
  assert.equal(looksLikeQuestion("它是甲级还是乙级啊"), true);
});

test("⚡ 答不上来不算答案，不往手机上弹", () => {
  const v = judgeLiveReply('{"q":"某药的半衰期是多少","a":"搜索结果未涉及，无法确认（不确定）"}', "某药的半衰期是多少", "");
  assert.ok("why" in v && v.why === "模型答不上来");
  assert.ok("answer" in judgeLiveReply('{"q":"某药的半衰期是多少","a":"约六小时（不确定）"}', "某药的半衰期是多少", ""));
});

test("⚡ 重启后接着上课不再提示；刚开始的场合才说一次", () => {
  const now = 1_000_000_000;
  assert.equal(shouldTellAutoOn(now - 5_000, now), true);
  assert.equal(shouldTellAutoOn(now - 90 * 60_000, now), false);
  assert.equal(shouldTellAutoOn(undefined, now), true);
});

test("📝 考试时实时答题不自动开；开着的遇上考试就关", () => {
  const NOW = Date.parse("2026-09-21T10:00:00+08:00");
  assert.equal(stepMode(LIVE_OFF, "考试", NOW).event, null);
  assert.equal(stepMode(LIVE_OFF, "考试", NOW).next.on, false);
  const on = stepMode(LIVE_OFF, "上课", NOW).next;
  assert.equal(on.on, true);
  const off = stepMode(on, "考试", NOW + 1000);
  assert.equal(off.event, "auto_off");
  assert.equal(off.next.on, false);
});

test("⏳ 判成上课先等三分钟再开实时答题；稳了以后自动开时照样告诉他", () => {
  const NOW = Date.parse("2026-09-21T10:00:00+08:00");
  assert.equal(sceneSettled(NOW - 60_000, NOW), false);
  assert.equal(sceneSettled(NOW - LIVE_SETTLE_MS, NOW), true);
  assert.equal(sceneSettled(undefined, NOW), true);
  assert.equal(shouldTellAutoOn(NOW - LIVE_SETTLE_MS - 10_000, NOW), true, "等过了才开，开的时候还是要说");
});
