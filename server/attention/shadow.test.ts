import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AttentionCandidate, type AttentionInput, type Incumbent,
  HABITUATE_FLOOR, HABITUATE_WINDOW_MS, INTERRUPT_AT, IOR_MS, LN_CEIL, LN_FLOOR, MAX_HISTORY,
  RENT_FLOOR, SWITCH_COST, UNFINISHED_FLOOR,
  baseActivation, decideAttention, habituation, iorFactor, rentOf, traceLine,
} from "./shadow";

const NOW = 1_700_000_000_000;
const sec = (n: number) => n * 1000;
const min = (n: number) => n * 60_000;

const cand = (o: Partial<AttentionCandidate> & { signature: string }): AttentionCandidate => ({
  target: { kind: "object", id: o.signature },
  source: "EVENT",
  stimulation: 0.5,
  urgency: 0,
  ...o,
});

const run = (o: Partial<AttentionInput> & { candidates: AttentionCandidate[] }) => decideAttention({
  now: NOW, incumbent: null, seen: new Map(), leftAt: new Map(), ...o,
});

test("★ 没有历史 → 0", () => {
  assert.equal(baseActivation(undefined, NOW), 0);
  assert.equal(baseActivation([], NOW), 0);
});

test("★★★ 幂律不是指数：很久以前的一次仍然留得下痕迹（重尾）", () => {
  const hourAgo = baseActivation([NOW - min(60)], NOW);
  const dayAgo = baseActivation([NOW - min(60 * 24)], NOW);
  const weekAgo = baseActivation([NOW - min(60 * 24 * 7)], NOW);
  const monthAgo = baseActivation([NOW - min(60 * 24 * 30)], NOW);
  assert.ok(hourAgo > 0.2, `一小时前该还很有分量，实际 ${hourAgo}`);
  assert.ok(dayAgo > 0.1, `一天前不该归零，实际 ${dayAgo}`);
  assert.ok(weekAgo > 0.05, `一周前也不该归零，实际 ${weekAgo}`);
  assert.ok(monthAgo > 0, `一个月前仍留得下痕迹，实际 ${monthAgo}`);
  assert.ok(hourAgo > dayAgo && dayAgo > weekAgo && weekAgo > monthAgo, "但要单调递减");
});

test("★★★ 频次和新近是【同一个数】—— 碰过多次的比只碰过一次的高", () => {
  const once = baseActivation([NOW - sec(10)], NOW);
  const many = baseActivation([NOW - sec(50), NOW - sec(40), NOW - sec(30), NOW - sec(20), NOW - sec(10)], NOW);
  assert.ok(many > once, "同样是 10 秒前最后一次，碰过 5 次的该更活跃");
});

test("★★ 强化是「加一项会衰减的」，不是「顶到上限」—— 9-06 那个正反馈的根", () => {
  const justTouched = baseActivation([NOW - sec(1)], NOW);
  assert.ok(justTouched < 1, `刚碰过也不该满格，实际 ${justTouched}`);
  const later = baseActivation([NOW - sec(1)], NOW + min(30));
  assert.ok(later < justTouched, "过一会儿就该掉，不是锁死");
});

test("只取最近 MAX_HISTORY 条，不做近似（方案 §5.3）", () => {
  const many = Array.from({ length: 50 }, (_, i) => NOW - sec(50 - i));
  const capped = many.slice(-MAX_HISTORY);
  assert.equal(baseActivation(many, NOW), baseActivation(capped, NOW));
});

test("刚刚发生的不许炸成 Infinity", () => {
  const v = baseActivation([NOW, NOW, NOW], NOW);
  assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `实际 ${v}`);
});

test("★ 第一次出现不打折；重复越多压得越狠，但不压到零", () => {
  const seen = new Map<string, number[]>();
  seen.set("一次", [NOW - sec(5)]);
  assert.equal(habituation("一次", seen, NOW), 1);
  seen.set("很多次", Array.from({ length: 30 }, (_, i) => NOW - sec(i)));
  const h = habituation("很多次", seen, NOW);
  assert.ok(h < 0.3, `重复 30 次该压得很狠，实际 ${h}`);
  assert.ok(h >= HABITUATE_FLOOR, "但不许压到零——再重复的事也不该完全看不见");
});

test("★ 出了窗口的不算 —— 停一阵不出现，习惯会恢复", () => {
  const old = Array.from({ length: 20 }, (_, i) => NOW - HABITUATE_WINDOW_MS - sec(i));
  assert.equal(habituation("老黄历", new Map([["老黄历", old]]), NOW), 1);
});

test("★★★ 去习惯化不用单独实现 —— signature 一变就是新的一条", () => {
  const seen = new Map<string, number[]>([
    ["vscode/switch_file", Array.from({ length: 20 }, (_, i) => NOW - sec(i))],
  ]);
  assert.ok(habituation("vscode/switch_file", seen, NOW) < 0.3);
  assert.equal(habituation("vscode/crashed", seen, NOW), 1, "崩了不该被切文件的习惯压掉");
});

test("★★★ IOR 只管 EVENT，不管 GOAL / OBLIGATION", () => {
  const leftAt = new Map([["x", NOW - sec(1)]]);
  assert.ok(iorFactor("EVENT", "x", leftAt, NOW) < 1, "刚瞥过的弹窗，别再瞥");
  assert.equal(iorFactor("GOAL", "x", leftAt, NOW), 1, "被打断前在做的事，该回去");
  assert.equal(iorFactor("OBLIGATION", "x", leftAt, NOW), 1, "没答的问题，更该回去");
});

test("IOR 随时间线性恢复，到点完全解除", () => {
  const leftAt = new Map([["x", NOW]]);
  const a = iorFactor("EVENT", "x", leftAt, NOW);
  const b = iorFactor("EVENT", "x", leftAt, NOW + IOR_MS / 2);
  assert.ok(a < b && b < 1, "中途该恢复一半左右");
  assert.equal(iorFactor("EVENT", "x", leftAt, NOW + IOR_MS), 1, "到点解除");
});

test("没被切走过的目标不受 IOR", () => {
  assert.equal(iorFactor("EVENT", "没见过", new Map(), NOW), 1);
});

test("★★ 低于地板不收租；越强交得越多（ECAN）", () => {
  assert.equal(rentOf(0), 0);
  assert.equal(rentOf(RENT_FLOOR), 0, "正好在地板上不收");
  const low = rentOf(0.3), high = rentOf(0.9);
  assert.ok(low > 0 && high > low, `越在聚光灯中央交得越多：${low} → ${high}`);
});

test("★ 没人喂的在位者会自己掉下来（不需要谁去踢它）", () => {
  let s = 0.9;
  let rounds = 0;
  while (s > RENT_FLOOR && rounds < 500) { s -= rentOf(s); rounds++; }
  assert.ok(rounds < 500, `应该能自己衰到地板，实际跑了 ${rounds} 轮`);
});

test("原来没有焦点 → 最高分直接上位", () => {
  const d = run({ candidates: [cand({ signature: "a", stimulation: 0.3 }), cand({ signature: "b", stimulation: 0.8 })] });
  assert.equal(d.switched, true);
  assert.equal(d.winner?.signature, "b");
});

test("没有候选 → 不换，也不报错", () => {
  const d = run({ candidates: [] });
  assert.equal(d.winner, null);
  assert.equal(d.switched, false);
});

test("★★ 切换代价挡住抖动：分差不够就不换", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.6, since: NOW - min(5) };
  const d = run({ incumbent: inc, candidates: [cand({ signature: "新的", stimulation: 0.62 })] });
  assert.equal(d.switched, false);
  assert.equal(d.why, "没过切换代价");
});

test("★ 声明了打断 → 绕过切换代价，立刻换（circuit breaker）", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.95, since: NOW };
  const d = run({
    incumbent: inc,
    candidates: [cand({ signature: "主人叫它", stimulation: 1, urgency: 1, interrupt: 1, target: { kind: "user" } })],
  });
  assert.equal(d.switched, true);
  assert.equal(d.why, "打断通道");
});

test("★★★ 打断是【另一条通路】，不是【分特别高】", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.95, since: NOW };

  const loud = run({ incumbent: inc, candidates: [cand({ signature: "后台窗口闪了一下", stimulation: 1, urgency: 1 })] });
  assert.notEqual(loud.why, "打断通道", "分高不等于打断");

  const quiet = run({ incumbent: inc, candidates: [cand({ signature: "主人小声叫名字", stimulation: 0.1, interrupt: 1 })] });
  assert.equal(quiet.why, "打断通道");
  assert.equal(quiet.winner?.signature, "主人小声叫名字");
});

test("★★ 打断要在【所有候选】里找，不是只看分最高的那个", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.9, since: NOW };
  const d = run({
    incumbent: inc,
    candidates: [
      cand({ signature: "很吵的", stimulation: 1, urgency: 1 }),
      cand({ signature: "要害的", stimulation: 0.05, interrupt: 1 }),
    ],
  });
  assert.equal(d.winner?.signature, "要害的");
  assert.equal(d.why, "打断通道");
});

test("打断分不够门槛的，照常走切换代价那条路", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.6, since: NOW };
  const d = run({ incumbent: inc, candidates: [cand({ signature: "小事", stimulation: 0.2, interrupt: INTERRUPT_AT - 0.01 })] });
  assert.notEqual(d.why, "打断通道");
});

test("在位者自己又被提名 → 不算换台", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.6, since: NOW };
  const d = run({ incumbent: inc, candidates: [cand({ signature: "t", target: { kind: "task", id: "t" }, stimulation: 0.9 })] });
  assert.equal(d.switched, false);
  assert.equal(d.why, "在位者继续");
});

test("★★★ OBLIGATION 有地板：没答的问题不会饿死", () => {
  const d = run({ candidates: [cand({ signature: "没答的问题", source: "OBLIGATION", stimulation: 0, urgency: 0 })] });
  assert.ok((d.winner?.finalScore ?? 0) >= UNFINISHED_FLOOR * 0.99, `实际 ${d.winner?.finalScore}`);
});

test("★★ 但 validity 掉下去之后地板跟着降 —— 不许变成永生 bug（方案 §5.4）", () => {
  const dead = run({ candidates: [cand({ signature: "早就没意义了", source: "OBLIGATION", stimulation: 0, validity: 0 })] });
  assert.equal(dead.winner?.finalScore, 0, "复检判定作废之后，它必须能彻底掉出去");
});

test("★★ 在位者每轮扣租，这是它退场的唯一途径", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.8, since: NOW };
  const d = run({ incumbent: inc, candidates: [] });
  assert.ok(d.incumbentAfterRent < 0.8, `扣完租该少一点，实际 ${d.incumbentAfterRent}`);
});

test("★★★ 【两个量分开】：扣租只动 focusStrength，绝不碰候选的 baseActivation", () => {
  const history = [NOW - sec(30), NOW - sec(10)];
  const c = cand({ signature: "t", target: { kind: "task", id: "t" }, history });
  const asIncumbent = run({
    incumbent: { target: { kind: "task", id: "t" }, signature: "t", focusStrength: 0.9, since: NOW },
    candidates: [c],
  });
  const asChallenger = run({ candidates: [c] });
  assert.equal(
    asIncumbent.scored[0].baseActivation,
    asChallenger.scored[0].baseActivation,
    "在位者的历史激活不该因为交了租就变少 —— 那是重复惩罚",
  );
});

test("★ 习惯化和 IOR 真的压得动分数（机制有辨识力，方案 §6.2）", () => {
  const c = cand({ signature: "s", stimulation: 0.8 });
  const plain = run({ candidates: [c] }).scored[0].finalScore;
  const habituated = run({
    candidates: [c],
    seen: new Map([["s", Array.from({ length: 20 }, (_, i) => NOW - sec(i))]]),
  }).scored[0].finalScore;
  const iored = run({ candidates: [c], leftAt: new Map([["s", NOW]]) }).scored[0].finalScore;
  assert.ok(habituated < plain, `习惯化要压得动：${plain} → ${habituated}`);
  assert.ok(iored < plain, `IOR 要压得动：${plain} → ${iored}`);
});

test("分数一律夹在 0~1", () => {
  const d = run({
    candidates: [cand({ signature: "爆表", stimulation: 5, urgency: 9, history: [NOW, NOW, NOW, NOW] })],
  });
  for (const s of d.scored) assert.ok(s.finalScore >= 0 && s.finalScore <= 1, `实际 ${s.finalScore}`);
});

test("★★★ trace 必须记【落选的】—— 否则永远不知道它为什么没注意 B", () => {
  const inc: Incumbent = { target: { kind: "task", id: "t" }, signature: "编译中", focusStrength: 0.7, since: NOW };
  const d = run({
    incumbent: inc,
    candidates: [cand({ signature: "赢的", stimulation: 0.9 }), cand({ signature: "输的", stimulation: 0.1 })],
    leftAt: new Map([["输的", NOW]]),
  });
  const line = traceLine(d, inc);
  assert.ok(line.includes("赢的"), "赢家要在");
  assert.ok(line.includes("输的"), "★ 落选的也必须在");
  assert.ok(line.includes("IOR-"), "为什么输的也要写出来");
  assert.ok(line.includes("编译中"), "在位者和它扣租前后都要写");
  assert.ok(line.includes("→"), "扣租前后");
});

test("没有在位者、没有候选时 trace 也不许炸", () => {
  assert.doesNotThrow(() => traceLine(run({ candidates: [] }), null));
});

test("切换代价、打断线这些常量对得上方案里写的关系", () => {
  assert.ok(SWITCH_COST > 0 && SWITCH_COST < 1);
  assert.ok(INTERRUPT_AT > SWITCH_COST, "打断线必须明显高于切换代价，否则它就不是『打断』了");
  assert.ok(IOR_MS > 0 && HABITUATE_WINDOW_MS > IOR_MS, "习惯化看的窗口比 IOR 长");
  assert.ok(LN_FLOOR < 0 && LN_CEIL > 0 && LN_CEIL - LN_FLOOR >= 10, "归一化区间取窄了会把幂律做回指数");
});

test("★★★ trace 不许撒谎：GOAL / OBLIGATION 不报没被用上的折扣", () => {
  const seen = new Map<string, number[]>([["s", Array.from({ length: 20 }, (_, i) => NOW - sec(i))]]);
  const leftAt = new Map([["s", NOW]]);
  for (const source of ["GOAL", "OBLIGATION"] as const) {
    const d = run({ candidates: [cand({ signature: "s", source })], seen, leftAt });
    assert.equal(d.scored[0].habituationPenalty, 0, `${source} 不该报习惯化折扣`);
    assert.equal(d.scored[0].iorPenalty, 0, `${source} 不该报 IOR 折扣`);
    assert.ok(!traceLine(d, null).includes("习惯-"), `${source} 的 trace 里不该出现习惯化`);
  }
  const ev = run({ candidates: [cand({ signature: "s", source: "EVENT" })], seen, leftAt });
  assert.ok(ev.scored[0].habituationPenalty > 0);
  assert.ok(ev.scored[0].iorPenalty > 0);
});
