import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { clockOf, coreWord, countHabit, daysOfQuote, groundNeed, habitCandidates, habitPrompt, nearHabitWords, sameWordCandidates, looksRegular, offCovers, ownerOnIt, parentEvidence, parseHabits, parseTold, resetRoutinesForTest, routineDue, routineLine, routineSayLine, routinesTick, routinesView, ROUTINE_HABIT_SYSTEM, ROUTINE_TOLD_SYSTEM, sameRoutine, schoolRoutines, stopRoutine, todayException, type Routine, type RoutineDeps, type RoutineLine } from "./routines";

const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+08:00`);
const MON = at("2026-05-11", "15:40");
const TEACHER = "周老师：各位家长好，孩子每天上午八点半到校，下午三点半放学，请按时接送。";
const toldLine: RoutineLine = { at: at("2026-03-01", "09:00"), text: TEACHER, source: "二年级家长群", own: false };
const toldRaw = JSON.stringify({ routines: [
  { what: "孩子放学", when: "下午三点半", need: "接孩子", lead: 30, quote: "孩子每天上午八点半到校，下午三点半放学", keywords: ["放学", "接孩子"] },
  { what: "孩子到校", when: "上午八点半", need: "送孩子", lead: 30, quote: "孩子每天上午八点半到校", keywords: ["到校", "送孩子"] },
] });
const routine = (over: Partial<Routine> = {}): Routine => ({ id: "r1", kind: "安排", what: "孩子放学", need: "接孩子", time: "16:00", days: [1, 2, 3, 4, 5], leadMin: 30, quote: "下午四点放学", source: "群", keywords: ["放学", "接孩子"], seenAt: 0, ...over });
const own = (d: string, t: string, text: string): RoutineLine => ({ at: at(d, t), text: `我（主人自己）：${text}`, source: "群", own: true });

function fresh(): void { resetRoutinesForTest(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-routines-")), "routines.json")); }

test("🔁 钟点代码算：没说上下午的一到五点按下午；「快一点」不是钟点", () => {
  assert.equal(clockOf("下午四点放学"), "16:00");
  assert.equal(clockOf("四点半放学"), "16:30");
  assert.equal(clockOf("早上九点到校"), "09:00");
  assert.equal(clockOf("七点上学"), "07:00");
  assert.equal(clockOf("16:10 校门口"), "16:10");
  assert.equal(clockOf("你快一点"), "");
  assert.equal(clockOf("多等一点时间"), "");
  assert.equal(clockOf("等两小时"), "");
});

test("🔁 只有听上去固定的才给模型看：一次性的事归待办", () => {
  assert.equal(looksRegular(TEACHER), true);
  assert.equal(looksRegular("班车每天下午五点四十发车"), true);
  assert.equal(looksRegular("本周五下午三点开家长会"), false);
  assert.equal(looksRegular("明天下午三点放学时间不变"), false);
  assert.equal(looksRegular("从下周起放学时间改到四点半"), true);
  assert.equal(looksRegular("每天都要开心"), false);
});

test("🔁 星期从原文算；上学的事默认周一到周五", () => {
  assert.deepEqual(daysOfQuote("每天下午四点放学"), [1, 2, 3, 4, 5]);
  assert.deepEqual(daysOfQuote("班车每天五点四十发车"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(daysOfQuote("工作日七点半班车"), [1, 2, 3, 4, 5]);
  assert.deepEqual(daysOfQuote("每周二、周四晚上七点钢琴课"), [2, 4]);
  assert.deepEqual(daysOfQuote("周一到周三值班"), [1, 2, 3]);
  assert.deepEqual(daysOfQuote("周五到周日开放"), [0, 5, 6]);
});

test("🔁 安排：一句两个钟点拆两条，钟点按原文算不信模型；原文对不上不收", () => {
  const list = parseTold(toldRaw, [toldLine], true, MON);
  assert.deepEqual(list.map((r) => [r.what, r.time, r.need, r.days.length]), [["孩子放学", "15:30", "接孩子", 5], ["孩子到校", "08:30", "送孩子", 5]]);
  assert.equal(parseTold(JSON.stringify({ routines: [{ what: "孩子放学", when: "下午五点", need: "接孩子", quote: "孩子每天上午八点半到校，下午三点半放学", keywords: ["放学"] }] }), [toldLine], true, MON).length, 0);
  assert.equal(parseTold(JSON.stringify({ routines: [{ what: "孩子放学", when: "下午三点半", need: "接孩子", quote: "这句是模型自己编的放学时间", keywords: ["放学"] }] }), [toldLine], true, MON).length, 0);
});

test("🔁 不是家长的人，孩子的事不算；别人说自己的安排也不算", () => {
  assert.equal(parseTold(toldRaw, [toldLine], false, MON).length, 0);
  const colleague: RoutineLine = { at: MON, text: "老周：我每天下午四点去接孩子，所以早走", source: "项目组", own: false };
  assert.equal(parseTold(JSON.stringify({ routines: [{ what: "接孩子", when: "下午四点", need: "接孩子", quote: "我每天下午四点去接孩子", keywords: ["接孩子"] }] }), [colleague], true, MON).length, 0);
});

test("🔁 他是不是家长：画像、家长群、他自己说的都算；同事群里别人的孩子不算", () => {
  assert.equal(parentEvidence(["女儿刚上小学"], []), true);
  assert.equal(parentEvidence([], [toldLine]), true);
  assert.equal(parentEvidence([], [own("2026-05-11", "16:00", "我去接孩子了")]), true);
  assert.equal(parentEvidence(["在读研二"], [{ at: MON, text: "老周：我女儿放学了", source: "项目组", own: false }]), false);
});

test("🔁 例行上课开会只记不提醒", () => {
  const line: RoutineLine = { at: MON, text: "导师：每周三下午两点组会，大家准时", source: "课题组", own: false };
  const [r] = parseTold(JSON.stringify({ routines: [{ what: "组会", when: "下午两点", need: "去开会", quote: "每周三下午两点组会", keywords: ["组会"] }] }), [line], false, MON);
  assert.equal(r.need, "");
  assert.deepEqual(r.days, [3]);
  assert.equal(routineDue(r, at("2026-05-13", "13:50")), false);
});

test("🔁 习惯是数出来的：够多天、跨周、钟点扎堆才算", () => {
  const days = ["2026-04-20", "2026-04-21", "2026-04-27", "2026-04-28", "2026-05-04", "2026-05-05"];
  const lines = days.map((d, i) => own(d, i % 2 ? "15:35" : "15:45", "我去接孩子了"));
  const c = countHabit(lines, ["接孩子"]);
  assert.ok(c);
  assert.equal(c.days, 6);
  assert.equal(c.time >= "15:35" && c.time <= "15:45", true);
  assert.deepEqual(c.weekdays, [1, 2]);
  assert.equal(countHabit(lines.slice(0, 3), ["接孩子"]), null);
  assert.equal(countHabit(["2026-05-11", "2026-05-12", "2026-05-13", "2026-05-14"].map((d) => own(d, "15:40", "接孩子")), ["接孩子"]), null);
  assert.equal(countHabit(["09:00", "11:00", "13:00", "15:00", "17:00", "19:00"].map((t, i) => own(days[i], t, "接孩子")), ["接孩子"]), null);
  assert.equal(countHabit(days.map((d) => ({ at: at(d, "15:40"), text: "老周：我去接孩子了", source: "群", own: false })), ["接孩子"]), null);
});

test("🔁 习惯：代码自己找词，模型只挑编号；闲聊和别人的话进不来，发给模型的只有候选和例句", () => {
  const days = ["2026-04-20", "2026-04-22", "2026-04-27", "2026-04-29", "2026-05-04"];
  const lines: RoutineLine[] = [
    ...days.map((d) => own(d, "18:10", "我去赶班车了")),
    ...days.map((d, i) => own(d, `${String(9 + i * 2).padStart(2, "0")}:00`, "这个方案再看看")),
    { at: MON, text: "老周：我也去赶班车", source: "群", own: false },
  ];
  const cands = habitCandidates(lines);
  assert.equal(cands.some((c) => c.word.includes("班车")), true);
  assert.equal(cands.some((c) => c.word.includes("方案")), false);
  const prompt = habitPrompt(cands);
  assert.equal(prompt.includes("方案"), false);
  assert.equal(prompt.includes("老周"), false);
  const no = cands.findIndex((c) => c.word.includes("班车")) + 1;
  const [r] = parseHabits(JSON.stringify({ habits: [{ no, what: "赶班车", need: "赶班车" }, { no: 99, what: "编的", need: "编的" }] }), cands, MON);
  assert.deepEqual([r.what, r.need, r.time, r.dayCount], ["赶班车", "赶班车", "18:10", 5]);
  assert.equal(parseHabits('{"habits":[{"no":99,"what":"编的","need":"编的"}]}', cands, MON).length, 0);
  const [wrong] = parseHabits(JSON.stringify({ habits: [{ no, what: "接孩子", need: "去接孩子" }] }), cands, MON);
  assert.equal(wrong.what.includes("班车"), true);
  assert.equal(wrong.need.includes("孩子"), false);
  assert.equal(coreWord("我去接娃"), "接娃");
  assert.equal(coreWord("上班车了"), "上班车");
});

test("🔁 上学放学代码直接认，一句两个钟点各算各的；不是家长、别人说自己的都不算", () => {
  const list = schoolRoutines(toldLine, true, MON);
  assert.deepEqual(list.map((r) => [r.what, r.need, r.time, r.days.length]), [["孩子到校", "送孩子", "08:30", 5], ["孩子放学", "接孩子", "15:30", 5]]);
  assert.deepEqual(schoolRoutines(toldLine, false, MON), []);
  assert.deepEqual(schoolRoutines({ at: MON, text: "老周：我女儿每天下午四点放学", source: "项目组", own: false }, true, MON), []);
  assert.deepEqual(schoolRoutines({ at: MON, text: "周老师：本周五下午三点放学", source: "家长群", own: false }, true, MON), []);
});

test("🔁 模型写的要做的事跟原文不沾就退回事情本身", () => {
  assert.equal(groundNeed("去制药厂上班", "赶班车", "班车每天下午五点四十发车"), "赶班车");
  assert.equal(groundNeed("赶班车", "赶班车", "班车每天五点发车"), "赶班车");
  assert.equal(groundNeed("", "组会", "每周三组会"), "");
});

test("🔁 孩子上学和孩子放学是两件事；同一件换钟点算一件", () => {
  assert.equal(sameRoutine(routine(), routine({ what: "孩子上学", need: "送孩子", time: "08:30" })), false);
  assert.equal(sameRoutine(routine(), routine({ time: "16:30" })), true);
});

test("🔁 什么时候提醒：今天对、提前量内、到点就不说了、只说一次", () => {
  assert.equal(routineDue(routine(), MON), true);
  assert.equal(routineDue(routine(), at("2026-05-11", "15:20")), false);
  assert.equal(routineDue(routine(), at("2026-05-11", "16:00")), false);
  assert.equal(routineDue(routine(), at("2026-05-16", "15:40")), false);
  assert.equal(routineDue(routine({ firedDay: "2026-05-11" }), MON), false);
  assert.equal(routineDue(routine({ need: "" }), MON), false);
  assert.equal(routineDue(routine({ stopped: true }), MON), false);
});

test("🔁 话是代码拼的：安排是问句，习惯说常这个点", () => {
  assert.equal(routineLine(routine()), "孩子放学 16:00，今天要接孩子吗？");
  assert.equal(routineLine(routine({ kind: "习惯", need: "赶班车", time: "18:10" })), "这个点你常赶班车（18:10），差不多了");
});

test("🔁 今天的例外：放假不提；今天改了钟点按改的；说不清哪天照常提醒", () => {
  const r = routine();
  const note = (text: string, when = at("2026-05-10", "20:00")): RoutineLine => ({ at: when, text, source: "家长群", own: false });
  assert.ok("off" in (todayException(r, [note("老师：明天学校放假一天")], MON) ?? {}));
  assert.ok("off" in (todayException(r, [note("老师：5月10日至5月12日全校放假")], MON) ?? {}));
  assert.equal(todayException(r, [note("老师：5月20日至5月22日全校放假")], MON), null);
  assert.equal(todayException(r, [note("老师：端午放假安排另行通知")], MON), null);
  assert.deepEqual(todayException(r, [note("老师：明天放学时间改到两点半")], MON), { time: "14:30" });
  assert.equal(todayException(r, [note("老师：后天放学时间改到两点半")], MON), null);
  assert.equal(todayException(r, [note("今晚吃什么")], MON), null);
  assert.equal(offCovers("明天放假", at("2026-05-10", "20:00"), MON), true);
});

test("🔁 他今天自己提过就不提；昨天提的不算", () => {
  const r = routine();
  assert.equal(ownerOnIt(r, [own("2026-05-11", "12:00", "今天我老婆接孩子")], MON), true);
  assert.equal(ownerOnIt(r, [own("2026-05-10", "12:00", "我去接孩子")], MON), false);
  assert.equal(ownerOnIt(r, [{ at: at("2026-05-11", "12:00"), text: "老周：接孩子去了", source: "群", own: false }], MON), false);
});

function deps(over: Partial<RoutineDeps> = {}) {
  const said: string[] = [], recorded: string[] = [];
  let calls = 0;
  const d: RoutineDeps = {
    judge: async (r) => { calls++; return r.system === ROUTINE_TOLD_SYSTEM ? toldRaw : JSON.stringify({ habits: [] }); },
    facts: () => ["女儿在上小学"],
    lines: () => [toldLine],
    todos: () => [],
    record: (_r, t) => recorded.push(t),
    notify: (t) => { said.push(t); return true; },
    ...over,
  };
  return { d, said, recorded, calls: () => calls };
}

test("🔁 整条走一遍：扫到老师那句 → 到点前飘一次并记一条；第二天再飘；钟点外不说", async () => {
  fresh();
  const t = deps();
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  assert.deepEqual(routinesView().map((r) => [r.what, r.time, r.days]), [["孩子到校", "08:30", "周一到周五"], ["孩子放学", "15:30", "周一到周五"]]);
  assert.equal(t.calls(), 0);
  assert.deepEqual(t.said, []);
  await routinesTick(t.d, at("2026-05-11", "15:10"));
  await routinesTick(t.d, at("2026-05-11", "15:11"));
  assert.deepEqual(t.said, ["孩子放学 15:30，今天要接孩子吗？"]);
  assert.deepEqual(t.recorded, ["孩子放学 15:30，今天要接孩子吗？"]);
  await routinesTick(t.d, at("2026-05-12", "15:10"));
  assert.equal(t.said.length, 2);
  await routinesTick(t.d, at("2026-05-16", "15:10"));
  assert.equal(t.said.length, 2);
});

test("🔁 模型把班车写成去上班：还是提醒赶班车；同一件事安排和习惯各一条，只说一次", async () => {
  const bus: RoutineLine = { at: MON, text: "行政：班车每天下午五点四十发车", source: "通勤群", own: false };
  const raw = JSON.stringify({ routines: [{ what: "赶班车", when: "下午五点四十", need: "去制药厂上班", lead: 15, quote: "班车每天下午五点四十发车", keywords: ["班车"] }] });
  assert.equal(parseTold(raw, [bus], false, MON)[0].need, "赶班车");
  fresh();
  const days = ["2026-04-20", "2026-04-21", "2026-04-27", "2026-04-28", "2026-05-04", "2026-05-05"];
  const t = deps({ facts: () => [], lines: () => [bus, ...days.map((d) => own(d, "17:30", "上班车了"))], judge: async (r) => r.system === ROUTINE_TOLD_SYSTEM ? raw : JSON.stringify({ habits: [{ no: 1, what: "赶班车", need: "赶班车" }] }) });
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  assert.equal(routinesView().length, 2);
  for (const m of ["17:20", "17:25"]) await routinesTick(t.d, at("2026-05-11", m));
  assert.equal(t.said.length, 1);
});

test("🔁 这会儿说不出去（桌宠没开）：到点前接着试、记只记一次；过了点就算了", async () => {
  fresh();
  let open = false;
  const said: string[] = [], recorded: string[] = [];
  const t = deps({ notify: (x) => { if (!open) return false; said.push(x); return true; }, record: (_r, x) => recorded.push(x) });
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  await routinesTick(t.d, at("2026-05-11", "15:10"));
  await routinesTick(t.d, at("2026-05-11", "15:12"));
  assert.equal(recorded.length, 1);
  assert.equal(said.length, 0);
  open = true;
  await routinesTick(t.d, at("2026-05-11", "15:40"));
  assert.equal(said.length, 0);
  await routinesTick(t.d, at("2026-05-12", "15:10"));
  assert.equal(said.length, 1);
});

test("🔁 筛不到不调模型；模型挂了一小时后再试，不丢", async () => {
  fresh();
  const none = deps({ lines: () => [{ at: MON, text: "今晚吃什么", source: "群", own: false }], facts: () => [] });
  await routinesTick(none.d, at("2026-05-11", "10:00"));
  assert.equal(none.calls(), 0);
  fresh();
  let fail = true;
  const bus = { at: MON, text: "行政：班车每天下午五点四十发车", source: "通勤群", own: false };
  const busRaw = JSON.stringify({ routines: [{ what: "赶班车", when: "下午五点四十", need: "赶班车", lead: 15, quote: "班车每天下午五点四十发车", keywords: ["班车"] }] });
  const t = deps({ facts: () => [], lines: () => [bus], judge: async (r) => { if (fail) throw new Error("本机没开"); return r.system === ROUTINE_TOLD_SYSTEM ? busRaw : '{"habits":[]}'; } });
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  assert.equal(routinesView().length, 0);
  fail = false;
  await routinesTick(t.d, at("2026-05-11", "10:30"));
  assert.equal(routinesView().length, 0);
  await routinesTick(t.d, at("2026-05-11", "11:01"));
  assert.deepEqual(routinesView().map((r) => [r.what, r.time]), [["赶班车", "17:40"]]);
});

test("🔁 老师改了时间：下一遍扫到就按新的；他说不用的不捡回来", async () => {
  fresh();
  let lines = [toldLine];
  const t = deps({ lines: () => lines });
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  lines = [{ at: at("2026-05-11", "20:00"), text: "周老师：各位家长，从下周起放学时间改到下午四点。", source: "二年级家长群", own: false }];
  t.d.judge = async (r) => r.system === ROUTINE_TOLD_SYSTEM ? JSON.stringify({ routines: [{ what: "孩子放学", when: "下午四点", need: "接孩子", lead: 30, quote: "从下周起放学时间改到下午四点", keywords: ["放学", "接孩子"] }] }) : '{"habits":[]}';
  await routinesTick(t.d, at("2026-05-12", "21:00"));
  assert.equal(routinesView().find((r) => r.what === "孩子放学")?.time, "16:00");
  assert.equal(routinesView().length, 2);
  const id = routinesView().find((r) => r.what === "孩子放学")!.id;
  assert.equal(stopRoutine(id), true);
  await routinesTick(t.d, at("2026-05-14", "21:00"));
  assert.equal(routinesView().find((r) => r.what === "孩子放学")?.stopped, true);
  const said: string[] = [];
  t.d.notify = (x) => { said.push(x); return true; };
  await routinesTick(t.d, at("2026-05-15", "15:40"));
  assert.deepEqual(said, []);
});

test("🔁 习惯不这样了自己停，又这样接着提醒；他说不用的不恢复", async () => {
  fresh();
  const days = ["2026-04-20", "2026-04-21", "2026-04-27", "2026-04-28", "2026-05-04", "2026-05-05"];
  let lines: RoutineLine[] = days.map((d) => own(d, "18:10", "我去赶班车了"));
  const t = deps({ facts: () => [], lines: () => lines, judge: async (r) => r.system === ROUTINE_HABIT_SYSTEM ? JSON.stringify({ habits: [{ no: 1, what: "赶班车", need: "赶班车" }] }) : '{"routines":[]}' });
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  assert.equal(routinesView().length, 1);
  lines = [];
  await routinesTick(t.d, at("2026-05-12", "10:00"));
  assert.equal(routinesView().length, 0);
  lines = days.map((d) => own(d, "18:10", "我去赶班车了"));
  await routinesTick(t.d, at("2026-05-13", "10:00"));
  assert.equal(routinesView().length, 1);
  assert.equal(routinesView()[0].stopped, false);
});

test("🔁 嘴上说：不用提醒哪件停哪件；问几点照存的答；问规律列出来；别的话不插手", async () => {
  fresh();
  const t = deps();
  await routinesTick(t.d, at("2026-05-11", "10:00"));
  assert.match(routineSayLine("孩子几点放学"), /周一到周五 15:30 孩子放学/);
  assert.match(routineSayLine("你摸到我什么规律了"), /孩子到校/);
  assert.equal(routineSayLine("今天吃什么"), "");
  assert.equal(routineSayLine("不用提醒我开会"), "");
  assert.match(routineSayLine("不用提醒接孩子了"), /不再提醒「孩子放学」/);
  assert.equal(routinesView().find((r) => r.what === "孩子放学")?.stopped, true);
  assert.equal(routinesView().find((r) => r.what === "孩子到校")?.stopped, false);
});

test("🔁 习惯换说法：单看都不够天数，模型说是同一件事才合起来数，够不够还是代码算", () => {
  const days = ["2026-05-04", "2026-05-06", "2026-05-11", "2026-05-13"];
  const lines = days.map((d, i) => own(d, "19:05", i % 2 ? "我去撸铁了" : "我去练胸了"));
  assert.equal(habitCandidates(lines).some((c) => /练胸|撸铁/.test(c.word)), false, "单个词数不到");
  const near = nearHabitWords(lines);
  assert.ok(near.includes("练胸") && near.includes("撸铁"));
  const [c] = sameWordCandidates('{"groups":[["练胸","撸铁"]]}', near, lines);
  assert.deepEqual(c.words, ["练胸", "撸铁"]);
  assert.equal(c.count.days, 4);
  assert.match(habitPrompt([c]), /练胸／撸铁/);
  const [r] = parseHabits(JSON.stringify({ habits: [{ no: 1, what: "撸铁", need: "" }] }), [c], MON);
  assert.deepEqual(r.keywords, ["练胸", "撸铁"], "以后两个词都算他提过");
  assert.deepEqual(sameWordCandidates('{"groups":[["练胸","编的词"]]}', near, lines), [], "清单外的词不算，剩一个不成组");
  assert.deepEqual(sameWordCandidates("乱七八糟", near, lines), []);
  const twoDays = lines.slice(0, 2);
  assert.deepEqual(sameWordCandidates('{"groups":[["练胸","撸铁"]]}', ["练胸", "撸铁"], twoDays), [], "合起来还不够天数");
});
