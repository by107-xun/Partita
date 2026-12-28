import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EXPIRE_AFTER_DUE_MS, EXPIRE_NO_DUE_MS, type TodoLike, UNSURE_BELOW,
  askBrief, askTone, canCreate, dueCheck, isProtectedUndatedTodo,
} from "./todoLogic";

const T0 = Date.parse("2026-09-21T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const hour = (n: number) => n * 3600_000;

const todo = (over: Partial<TodoLike> = {}): TodoLike => ({
  what: "三点去会议室开会",
  origin: "extracted",
  discharge: "at_time",
  dueAt: iso(T0 + hour(6)),
  confidence: 0.9,
  state: "open",
  askedAt: "",
  leadMin: 0,
  remindedAt: "",
  createdAt: iso(T0),
  originNote: "",
  ...over,
});

test("★★★ 销账条件是『到点』却没给时间点 → 不许创建", () => {
  const r = canCreate({ what: "开会", discharge: "at_time", dueAt: "" });
  assert.equal(r.ok, false);
  assert.match(r.why, /永远不会到点/);
});

test("没写要做什么 → 不许创建", () => {
  assert.equal(canCreate({ what: "   ", discharge: "on_say_done", dueAt: "" }).ok, false);
});

test("没有时间点但销账靠『他说做完』→ 合法", () => {
  assert.equal(canCreate({ what: "整理数据", discharge: "on_say_done", dueAt: "" }).ok, true);
});

test("★ 还没到点 → 等着", () => {
  assert.equal(dueCheck(todo(), T0).act, "wait");
});

test("★ 到点了 → 该问", () => {
  const d = dueCheck(todo(), T0 + hour(6));
  assert.equal(d.act, "ask");
});

test("★★ 问过一次就别再问 —— 反复触发很招人烦", () => {
  const d = dueCheck(todo({ askedAt: iso(T0 + hour(6)) }), T0 + hour(7));
  assert.equal(d.act, "wait");
  assert.match(d.why, /已经问过/);
});

test("★★★ 先看作废再看该不该问 —— 早就凉了的别在作废前再骚扰一次", () => {
  const cold = todo({ dueAt: iso(T0), askedAt: "" });
  const d = dueCheck(cold, T0 + EXPIRE_AFTER_DUE_MS + 1000);
  assert.equal(d.act, "expire", `实际 ${d.act}`);
});

test("没有时间点、问过之后又挂了太久 → 作废", () => {
  const t = todo({ discharge: "on_say_done", dueAt: "", askedAt: iso(T0) });
  assert.equal(dueCheck(t, T0 + EXPIRE_NO_DUE_MS + 1000).act, "expire");
  assert.equal(dueCheck(t, T0 + EXPIRE_NO_DUE_MS - 1000).act, "wait");
});

test("★ 靠状态变化销账的那两种，不由时钟催", () => {
  for (const discharge of ["on_resume", "on_say_done"] as const) {
    const d = dueCheck(todo({ discharge, dueAt: "" }), T0 + hour(100));
    assert.equal(d.act, "wait");
    assert.match(d.why, /不靠时钟催/);
  }
});

test("已经销过账的不再动", () => {
  for (const state of ["done", "dropped", "invalid"] as const) {
    assert.equal(dueCheck(todo({ state }), T0 + hour(99)).act, "wait");
  }
});

test("★★★ 低把握 → 得把『可能是我记错了』摆出来", () => {
  assert.equal(askTone({ origin: "extracted", confidence: UNSURE_BELOW - 0.01 }), "unsure");
  assert.equal(askTone({ origin: "extracted", confidence: UNSURE_BELOW }), "confirm");
});

test("★★★ 不知道把握 ≠ 有把握", () => {
  assert.equal(askTone({ origin: "extracted", confidence: null }), "unsure");
});

test("★★ 他亲口交代的，就不用怀疑自己抽错了 —— 哪怕没有把握值", () => {
  assert.equal(askTone({ origin: "told", confidence: null }), "confirm");
  assert.equal(askTone({ origin: "told", confidence: 0.1 }), "confirm");
});

test("残留型（他做到一半被打断）低把握时同样要留余地", () => {
  assert.equal(askTone({ origin: "residue", confidence: 0.3 }), "unsure");
});

test("★★ 到点那句：简单提醒一句，不问、不自我怀疑（主人 2026-12-01）", () => {
  for (const t of [
    { what: "三点开会", origin: "extracted" as const, confidence: 0.3 },
    { what: "交报告", origin: "told" as const, confidence: null },
  ]) {
    for (const tone of ["confirm", "unsure"] as const) {
      const s = askBrief(t, tone);
      assert.ok(s.includes(t.what));
      assert.match(s, /简单提醒/);
      assert.match(s, /不问他做没做/);
      assert.doesNotMatch(s, /有可能记错了|压根没这回事/, "不把拿不准压给他");
      assert.ok(s.includes("20字以内"));
    }
  }
});

import {
  DEFAULT_LEAD_MIN, MAX_LEAD_MIN, MIN_LEAD_MIN, groundedLead, remindBrief,
} from "./todoLogic";

test("★★ 模型给的提前量不许直接信 —— 一律夹在 [0,240]", () => {
  assert.equal(groundedLead(25), 25);
  assert.equal(groundedLead(120), 120);
  assert.equal(groundedLead(-5), MIN_LEAD_MIN, "负的提前量 = 到点之后才提醒，那不叫提醒");
  assert.equal(groundedLead(99999), MAX_LEAD_MIN, "★ 它算飞了也只能飞到上限");
  assert.equal(groundedLead(30.6), 31, "小数取整");
  assert.equal(groundedLead("45"), 45, "它有时把数字写成字符串");
});

test("★ 提前量核不过 → 换默认值，不像时间点那样整条不收", () => {
  for (const bad of [null, undefined, "", "半小时", NaN, {}, []]) {
    assert.equal(groundedLead(bad), DEFAULT_LEAD_MIN, String(bad));
  }
});

test("★★★ 到点前 lead 分钟 → 提醒；过点 → 追问。两个时刻各问一次", () => {
  const due = T0 + hour(2);
  const t = todo({ dueAt: iso(due), leadMin: 30 });

  assert.equal(dueCheck(t, due - 31 * 60_000).act, "wait");
  const r = dueCheck(t, due - 30 * 60_000);
  assert.equal(r.act, "remind");
  assert.equal(r.act === "remind" && r.leftMin, 30);
  assert.equal(dueCheck({ ...t, remindedAt: iso(due - 30 * 60_000) }, due - 10 * 60_000).act, "wait");
  const a = dueCheck({ ...t, remindedAt: iso(due - 30 * 60_000) }, due + 1000);
  assert.equal(a.act, "ask");
  assert.equal(dueCheck({ ...t, remindedAt: iso(due), askedAt: iso(due) }, due + hour(1)).act, "wait");
});

test("★★ 过点了就别再说「该准备了」—— 销账那支排在提醒前面", () => {
  const due = T0 + hour(1);
  const r = dueCheck(todo({ dueAt: iso(due), leadMin: MAX_LEAD_MIN }), due + 60_000);
  assert.equal(r.act, "ask");
});

test("★ 九点五十才说十点的航班 → 第一次检查就提醒，不是跳过", () => {
  const due = T0 + 10 * 60_000;
  const r = dueCheck(todo({ what: "赶航班", dueAt: iso(due), leadMin: 120 }), T0);
  assert.equal(r.act, "remind");
  assert.equal(r.act === "remind" && r.leftMin, 10);
});

test("没有时间点的（残留那种）不由时钟催，提前量也用不上", () => {
  const t = todo({ discharge: "on_resume", dueAt: "", leadMin: 60 });
  assert.equal(dueCheck(t, T0 + hour(5)).act, "wait");
});

test("★ 先看作废，再看提醒 —— 早凉了的别在作废前再骚扰一次", () => {
  const due = T0;
  const r = dueCheck(todo({ dueAt: iso(due), leadMin: 60 }), due + EXPIRE_AFTER_DUE_MS + 1000);
  assert.equal(r.act, "expire");
});

test("提醒那句给的是【状态】不是台词，而且分得清有没有把握", () => {
  const t = { what: "去会议室开会", origin: "extracted" as const };
  const sure = remindBrief(t, "confirm", 25);
  assert.match(sure, /还有 25 分钟/);
  assert.match(sure, /别像闹钟/);

  const unsure = remindBrief(t, "unsure", 90);
  assert.match(unsure, /还有 1 小时 30 分钟/, "★ 超过一小时要说人话，不能报 90 分钟");
  assert.doesNotMatch(unsure, /有可能记错了|确认一下有没有这回事/, "主人 2026-12-01：提醒就是提醒，不让他确认");
  assert.match(unsure, /不问他/);
});

test("整点的提前量不带零头", () => {
  assert.match(remindBrief({ what: "赶航班", origin: "told" }, "confirm", 120), /还有 2 小时就/);
});

import { RESIDUE_QUIET_MS, residueBrief, residueCheck, sameThing } from "./todoLogic";

const residue = (over: Partial<TodoLike> = {}): TodoLike => todo({
  what: "整理数据",
  origin: "residue",
  discharge: "on_resume",
  dueAt: "",
  originNote: "吃饭",
  createdAt: iso(T0),
  confidence: 0.9,
  ...over,
});

test("★ 同一件事只认相等和包含，不算相似度（这仓实测过相似度做不了语义去重）", () => {
  assert.equal(sameThing("整理数据", "整理数据"), true);
  assert.equal(sameThing("整理数据", "继续整理数据"), true);
  assert.equal(sameThing("整理数据 ", "整理数据。"), true, "标点空白归一");
  assert.equal(sameThing("整理数据", "吃饭"), false);
  assert.equal(sameThing("", "整理数据"), false, "空的不算同一件");
});

test("★★★ 他回到那件事上了 → 销账，别再问", () => {
  const r = residueCheck(residue(), "继续整理数据", T0 + hour(2));
  assert.equal(r.act, "discharge");
});

test("★★★ 主人给的场景②：整理数据 → 吃饭 → 吃完了 → 提醒", () => {
  const t = residue();
  assert.equal(residueCheck(t, "吃饭", T0 + hour(1)).act, "wait");
  const r = residueCheck(t, "", T0 + hour(1));
  assert.equal(r.act, "ask");
  assert.match(r.why, /打断它的那件事过去了/);
  assert.equal(residueCheck(t, "刷视频", T0 + hour(1)).act, "ask");
});

test("★ 刚被打断先别急着提 —— 也顺手兜住「模型把打断者换了个说法」那一下", () => {
  assert.equal(residueCheck(residue(), "", T0 + RESIDUE_QUIET_MS - 1000).act, "wait");
  assert.equal(residueCheck(residue(), "", T0 + RESIDUE_QUIET_MS + 1000).act, "ask");
});

test("提过一次就别再提", () => {
  assert.equal(residueCheck(residue({ askedAt: iso(T0 + hour(1)) }), "", T0 + hour(3)).act, "wait");
});

test("★ 没有时间点的也得能凉 —— 从【记下来】算起，不是从问过算起", () => {
  const r = residueCheck(residue(), "", T0 + EXPIRE_NO_DUE_MS + 1000);
  assert.equal(r.act, "expire");
});

test("★★ 回来了优先于作废 —— 挂了很久才回来，那也是好消息不是垃圾", () => {
  const r = residueCheck(residue(), "整理数据", T0 + EXPIRE_NO_DUE_MS + 1000);
  assert.equal(r.act, "discharge");
});

test("抽取型不走这条路", () => {
  assert.equal(residueCheck(todo({ origin: "extracted" }), "", T0 + hour(5)).act, "wait");
});

test("★ 残留那句：这件事真发生过，但『做完没』仍然是判断出来的", () => {
  const t = { what: "整理数据", originNote: "吃饭" };
  const sure = residueBrief(t, "confirm");
  assert.match(sure, /中途去吃饭了/);
  assert.match(sure, /别像催工/);

  const unsure = residueBrief(t, "unsure");
  assert.match(unsure, /不确定他是不是其实已经弄完了/);
});

import {
  ROUNDUP_MAX, ROUNDUP_QUIET_MS, isUnclaimedDivisionPlaceholderTodo, roundupBrief, roundupPick, saidAtWords,
} from "./todoLogic";

const noDue = (over: Partial<TodoLike> = {}): TodoLike => todo({
  what: "去拿文件", origin: "told", discharge: "on_say_done",
  dueAt: "", createdAt: iso(T0 - hour(2)), ...over,
});

test("★★ 「上午十点说的」—— 没有到点的事，能让他想起来的锚是【我什么时候说的】", () => {
  const at = Date.parse("2026-09-21T02:00:00.000Z");
  assert.equal(saidAtWords(iso(at), at + hour(3)), "上午10点");
  assert.equal(saidAtWords(iso(Date.parse("2026-09-21T05:30:00.000Z")), at + hour(6)), "下午1点30分");
});

test("★ 跨天要说清楚，否则「上午十点」会被当成今天", () => {
  const now = Date.parse("2026-09-22T06:00:00.000Z");
  assert.match(saidAtWords(iso(Date.parse("2026-09-21T02:00:00.000Z")), now), /^昨天/);
  assert.match(saidAtWords(iso(Date.parse("2026-09-19T02:00:00.000Z")), now), /天前/);
});

test("读不出来的时刻就不编一个", () => {
  assert.equal(saidAtWords("", T0), "");
  assert.equal(saidAtWords("回头", T0), "");
});

test("★★★ 只凑【没有时间点】的 —— 有到点的那些 dueCheck 自己会提，别重复", () => {
  const picked = roundupPick([
    noDue({ what: "去拿文件" }),
    todo({ what: "三点开会", dueAt: iso(T0 + hour(3)), createdAt: iso(T0 - hour(2)) }),
  ], T0);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].what, "去拿文件");
});

test("★★ 刚记下来的先放一放 —— 刚说完就飘一句，像没在听", () => {
  assert.equal(roundupPick([noDue({ createdAt: iso(T0 - ROUNDUP_QUIET_MS + 1000) })], T0).length, 0);
  assert.equal(roundupPick([noDue({ createdAt: iso(T0 - ROUNDUP_QUIET_MS - 1000) })], T0).length, 1);
});

test("★ 提过一次就不再凑 —— 无声也不许反复飘", () => {
  assert.equal(roundupPick([noDue({ askedAt: iso(T0 - hour(1)) })], T0).length, 0);
});

test("已经销账的不凑", () => {
  assert.equal(roundupPick([noDue({ state: "done" }), noDue({ state: "invalid" })], T0).length, 0);
});

test("★ 一次最多几条 —— 再多就成了念清单", () => {
  const many = Array.from({ length: 9 }, (_, i) => noDue({ what: `事情${i}` }));
  assert.equal(roundupPick(many, T0).length, ROUNDUP_MAX);
});

test("★★ 泛型：传进去带 id，拿出来还得带着 id", () => {
  const picked = roundupPick([{ ...noDue(), id: 7 }], T0);
  assert.equal(picked[0].id, 7);
});

test("★★★ 汇总那一段：每条都带【当初什么时候说的】，而且要求一起说", () => {
  const brief = roundupBrief([
    noDue({ what: "去拿文件", createdAt: iso(Date.parse("2026-09-21T02:00:00.000Z")) }),
    noDue({ what: "把表填了", createdAt: iso(Date.parse("2026-09-21T03:30:00.000Z")) }),
  ], Date.parse("2026-09-21T06:00:00.000Z"));
  assert.match(brief, /上午10点说的.*去拿文件/);
  assert.match(brief, /上午11点30分说的.*把表填了/);
  assert.match(brief, /一起提一下/, "★ 主人要的是综合起来说，不是一条条念");
  assert.match(brief, /别一条条念/);
});

import { TODO_LEDGER_MAX, askedToRemember, dueAtWords, todoEchoLine, todoLedgerText } from "./todoLogic";

const BJ9 = Date.parse("2026-09-24T01:00:00.000Z");

test("★ 到点时刻说成人话：按北京的日历日算今天/明天/后天", () => {
  assert.equal(dueAtWords("2026-09-24T07:00:00.000Z", BJ9), "今天下午3点");
  assert.equal(dueAtWords("2026-09-25T01:00:00.000Z", BJ9), "明天上午9点");
  assert.equal(dueAtWords("2026-09-26T12:30:00.000Z", BJ9), "后天晚上8点30分");
  assert.equal(dueAtWords("2026-09-30T01:00:00.000Z", BJ9), "9月30日上午9点");
  assert.equal(dueAtWords("2026-09-25T01:00:00.000Z", Date.parse("2026-09-24T15:00:00.000Z")), "明天上午9点");
});

const open = (what: string, dueAt: string, createdAt = "2026-09-24T00:00:00.000Z") =>
  ({ what, dueAt, createdAt, state: "open" as const });

test("★★ 待办那一块：有到点的按先后排前面，没时间点的排后面，关掉的不列", () => {
  const txt = todoLedgerText([
    open("去财务处交表", ""),
    open("交报告", "2026-09-25T01:00:00.000Z"),
    open("开组会", "2026-09-24T07:00:00.000Z"),
    { ...open("早办完的", ""), state: "done" as const },
  ], null, BJ9);
  assert.match(txt, /记着 3 条待办/);
  const order = ["开组会", "交报告", "去财务处交表"].map((w) => txt.indexOf(w));
  assert.deepEqual([...order].sort((a, b) => a - b), order, txt);
  assert.match(txt, /去财务处交表 —— 没定时间/);
  assert.doesNotMatch(txt, /早办完的/);
});

test("★★ 一条都没有就明说没有 —— 他问起来不许编", () => {
  assert.equal(todoLedgerText([], null, BJ9), "他现在没有记着的待办。");
});

test("★ 太多就只列最早要办的几条，并且说清楚只列了几条", () => {
  const many = Array.from({ length: 8 }, (_, i) => open(`事${i}`, `2026-09-2${5 + (i % 3)}T0${i}:00:00.000Z`));
  const txt = todoLedgerText(many, null, BJ9);
  assert.match(txt, new RegExp(`只列最早要办的 ${TODO_LEDGER_MAX} 条`));
  assert.equal((txt.match(/ —— /g) ?? []).length, TODO_LEDGER_MAX);
});

test("★★ 上一句的结果：记上了/没记上都说清楚；太久以前的不提", () => {
  const rec = todoLedgerText([], { at: BJ9 - 60_000, said: "明天提醒我交报告", outcome: "recorded", what: "交报告", dueAt: "2026-09-25T01:00:00.000Z" }, BJ9);
  assert.match(rec, /已记成待办.*交报告.*明天上午9点/);
  const no = todoLedgerText([], { at: BJ9 - 60_000, said: "帮我记一下那个", outcome: "not_recorded" }, BJ9);
  assert.match(no, /没记成待办/);
  const old = todoLedgerText([], { at: BJ9 - 2 * 3600_000, said: "很久以前那句", outcome: "not_recorded" }, BJ9);
  assert.doesNotMatch(old, /很久以前那句/);
});

test("★ 明确要求记的才算 —— 只有这种没记上才出声", () => {
  for (const s of ["明天提醒我交报告", "帮我记一下周五开会", "这个记一下", "别让我忘了带钥匙"]) assert.ok(askedToRemember(s), s);
  for (const s of ["明天要开会", "我下午去趟财务处", "记得挺清楚的"]) assert.ok(!askedToRemember(s), s);
});

test("★★ 气泡文字照着表拼，不经过模型；随口一句没记上不出声", () => {
  const e = { at: BJ9, said: "明天提醒我交报告", what: "交报告", dueAt: "2026-09-25T01:00:00.000Z" };
  assert.equal(todoEchoLine({ ...e, outcome: "recorded" }, true, BJ9), "记下了：交报告（明天上午9点）");
  assert.equal(todoEchoLine({ ...e, outcome: "recorded", dueAt: "" }, false, BJ9), "记下了：交报告（没定时间）");
  assert.equal(todoEchoLine({ ...e, outcome: "not_recorded" }, true, BJ9), "这句我没记成待办：「明天提醒我交报告」");
  assert.equal(todoEchoLine({ ...e, outcome: "not_recorded" }, false, BJ9), "", "★ 他没明确要求记，就别打扰他");
});

import { dischargeAfterDueEdit } from "./todoLogic";

test("⏰ 改到点时间：补上 → 到点算完（不然永远不提醒）；清掉 → 他说办完；没变 / 残留型不动", () => {
  const a = "2026-11-30T04:00:00.000Z", b = "2026-11-30T06:00:00.000Z";
  assert.equal(dischargeAfterDueEdit("on_say_done", "", a), "at_time", "没时间记下的，补了时间就该到点提醒");
  assert.equal(dischargeAfterDueEdit("at_time", a, b), "at_time");
  assert.equal(dischargeAfterDueEdit("at_time", a, ""), "on_say_done", "清掉时间不能留着 at_time（canCreate 会拦）");
  assert.equal(dischargeAfterDueEdit("on_say_done", a, a), "on_say_done", "时间没变不动");
  assert.equal(dischargeAfterDueEdit("on_resume", "", a), "on_resume", "残留型跟时间无关");
  const due = Date.parse(b);
  const t = todo({ discharge: dischargeAfterDueEdit("on_say_done", "", b), dueAt: b, leadMin: 25 });
  assert.equal(dueCheck(t, due - 20 * 60_000).act, "remind");
});

import { keepsOldDue } from "./todoLogic";

test("⏰ 并进同一件事：新来的只说了日子（钟点是补的）、同一天 → 原来说定的钟点留着；说了钟点 / 不同天照换", () => {
  const day = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
  const old = "2026-11-30T07:40:00.000Z";
  assert.equal(keepsOldDue(old, "2026-11-30T01:00:00.000Z", true, day), true, "同一天的默认 9 点不盖");
  assert.equal(keepsOldDue(old, "2026-11-30T01:00:00.000Z", false, day), false, "真说了 9 点就换");
  assert.equal(keepsOldDue(old, "2026-12-01T01:00:00.000Z", true, day), false, "改到别的日子了，换");
  assert.equal(keepsOldDue("", "2026-11-30T01:00:00.000Z", true, day), false, "原来没时间，收下日子");
});

import { isCoveredByActiveWork } from "./todoLogic";

test("🫧 后台帮办正在执行某条待办时，待办汇总跳过该条不再催问；无关待办照常提醒", () => {
  const active = [
    "要做的是：从微信或电脑里找到「测试录音 12(1).mp4」，用桌宠自带的转写工具转成文字稿",
  ];
  assert.equal(isCoveredByActiveWork("同事要：把测试录音12(1).mp4转成文字", active), true);
  assert.equal(isCoveredByActiveWork("把下周出差机票订了", active), false);

  const t1 = todo({ what: "同事要：把测试录音12(1).mp4转成文字", dueAt: "", createdAt: iso(T0 - hour(2)) });
  const t2 = todo({ what: "把下周出差机票订了", dueAt: "", createdAt: iso(T0 - hour(2)) });
  const picked = roundupPick([t1, t2], T0, Date.parse, active);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].what, "把下周出差机票订了");
});

test("⏰ 已过点且标题含「明早/明天」的待办在账本中显式标出已过点与相对时间提示，避免模型误说成明天", () => {
  const created = "2026-09-23T09:00:00.000Z";
  const due = "2026-09-23T23:00:00.000Z";
  const now = Date.parse("2026-09-24T03:30:00.000Z");
  const txt = todoLedgerText(
    [{ what: "明早去工位整理桌面", dueAt: due, createdAt: created, state: "open" }],
    null,
    now,
  );
  assert.match(txt, /已过点约 4\.5 小时/);
  assert.match(txt, /并非明天/);
});

test("🛡 无时间点的真实交付/项目/大作业与主人亲口交代的待办：满 7 天绝不静默标为不做了，随口约饭仍可过期", () => {
  const quoteProject = todo({
    what: "按每分钟报价为客户制作演示视频，先确认内容",
    origin: "extracted",
    discharge: "on_say_done",
    dueAt: "",
    askedAt: iso(T0),
  });
  const courseProject = todo({
    what: "完成AI大作业：搭建问答库并部署展示",
    origin: "extracted",
    discharge: "on_say_done",
    dueAt: "",
    askedAt: iso(T0),
  });
  const ownerTold = todo({
    what: "记得抽空去剪个头发",
    origin: "told",
    discharge: "on_say_done",
    dueAt: "",
    askedAt: iso(T0),
  });
  const casualInvite = todo({
    what: "同学约中午去吃羊肉馆",
    origin: "extracted",
    discharge: "on_say_done",
    dueAt: "",
    askedAt: iso(T0),
  });

  assert.equal(isProtectedUndatedTodo(quoteProject), true);
  assert.equal(isProtectedUndatedTodo(courseProject), true);
  assert.equal(isProtectedUndatedTodo(ownerTold), true);
  assert.equal(isProtectedUndatedTodo(casualInvite), false);

  const after8Days = T0 + EXPIRE_NO_DUE_MS + 24 * 3600_000;
  assert.equal(dueCheck(quoteProject, after8Days).act, "wait", "商业制作项目满 7 天不得静默作废");
  assert.equal(dueCheck(courseProject, after8Days).act, "wait", "课程大作业满 7 天不得静默作废");
  assert.equal(dueCheck(ownerTold, after8Days).act, "wait", "主人亲口交代的无截止待办不得静默作废");
  assert.equal(dueCheck(casualInvite, after8Days).act, "expire", "随口约饭满 7 天仍可正常过期");
});

import { syncTitleTimeForReschedule } from "./todoLogic";

test("🕒 改期同步更新标题里的旧钟点与旧日期（不误伤时间段与房间号）", () => {
  assert.equal(
    syncTitleTimeForReschedule(
      "今晚 21:00 与小张组队打《星际对战》",
      "2026-12-23T13:00:00.000Z",
      "2026-12-23T10:30:00.000Z",
    ),
    "今晚 18:30 与小张组队打《星际对战》",
  );
  assert.equal(
    syncTitleTimeForReschedule(
      "今晚 21:00 与小张组队打《星际对战》",
      "2026-12-23T13:00:00.000Z",
      "2026-12-23T06:30:00.000Z",
    ),
    "今天下午 14:30 与小张组队打《星际对战》",
  );
  assert.equal(
    syncTitleTimeForReschedule(
      "下午三点半开项目复盘会",
      "2026-12-23T07:30:00.000Z",
      "2026-12-23T09:00:00.000Z",
    ),
    "下午17:00开项目复盘会",
  );
  assert.equal(
    syncTitleTimeForReschedule(
      "12.23 18:30 小组复盘会",
      "2026-12-23T10:30:00.000Z",
      "2026-12-24T06:00:00.000Z",
    ),
    "12.24 14:00 小组复盘会",
  );
  assert.equal(
    syncTitleTimeForReschedule(
      "1月13日下午14-16点去A101监考",
      "2027-01-13T06:00:00.000Z",
      "2027-01-13T07:00:00.000Z",
    ),
    "1月13日下午14-16点去A101监考",
  );
  assert.equal(
    syncTitleTimeForReschedule(
      "去302教室开组会",
      "2026-12-23T06:00:00.000Z",
      "2026-12-23T08:00:00.000Z",
    ),
    "去302教室开组会",
  );
  assert.equal(
    syncTitleTimeForReschedule(
      "今晚 21:00 组队开黑",
      "2026-12-23T11:00:00.000Z",
      "2026-12-23T12:00:00.000Z",
    ),
    "今晚 21:00 组队开黑",
  );
});

test("🧩 isUnclaimedDivisionPlaceholderTodo：识别待认领小组分工占位，不误伤具体已认领任务与普通领取", () => {
  assert.equal(isUnclaimedDivisionPlaceholderTodo("领取课程A PPT 分工（1-3/4-6/7-9/10+汇总）"), true);
  assert.equal(isUnclaimedDivisionPlaceholderTodo("确定小组汇报分工（Part1/Part2/Part3）"), true);
  assert.equal(isUnclaimedDivisionPlaceholderTodo("抽签确定课题作业负责部分"), true);
  assert.equal(isUnclaimedDivisionPlaceholderTodo("负责课程A PPT 第 1-3 部分制作与封面"), false);
  assert.equal(isUnclaimedDivisionPlaceholderTodo("领取快递（站点取件码 66-3）"), false);
  assert.equal(isUnclaimedDivisionPlaceholderTodo("提交小组分工表"), false);
});
