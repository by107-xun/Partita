import assert from "node:assert/strict";
import { test } from "node:test";
import { InertialChannels, ScalarInertia, TRANSITION_DEGREES_PER_SECOND, TRANSITION_MAX_SECONDS, TRANSITION_MIN_SECONDS, clampInertialDuration, clampInertialVelocity, inertialDecay, transitionSecondsFor } from "./inertialization";

const at = (x0: number, v0: number, t: number, t1: number) => inertialDecay(x0, v0, t, t1);

test("★★ 起点必须原样交回 x0 和 v0 —— 接不住当前状态就不叫惯性化", () => {
  assert.equal(at(1, -2, 0, 0.4), 1, "t=0 就是 x0");
  const h = 1e-4;
  const slope = (at(1, -2, h, 0.4) - at(1, -2, 0, 0.4)) / h;
  assert.ok(Math.abs(slope - -2) < 0.02, `起点斜率应≈v0=-2，实际 ${slope.toFixed(3)}`);
});

test("★★ 终点必须【值/速度/加速度】三样都归零 —— 否则收尾还会顿一下", () => {
  const t1 = 0.4;
  assert.equal(at(1, -2, t1, t1), 0);
  const h = 1e-4;
  const near = at(1, -2, t1 - h, t1);
  assert.ok(Math.abs(near) < 1e-6, `终点前一瞬也该几乎为 0，实际 ${near}`);
  const a = (at(1, -2, t1 - 2 * h, t1) - 2 * at(1, -2, t1 - h, t1) + at(1, -2, t1, t1)) / (h * h);
  assert.ok(Math.abs(a) < 1e-2, `终点加速度应≈0，实际 ${a}`);
});

test("★ 窗口之外恒为 0；x0=0 或时长非正时不做任何事", () => {
  assert.equal(at(1, -2, 0.5, 0.4), 0);
  assert.equal(at(0, -2, 0.1, 0.4), 0);
  assert.equal(at(1, -2, 0.1, 0), 0);
  assert.equal(at(1, -2, -1, 0.4), 1, "t<0 当还没开始");
});

test("★★★ 偏移还在扩大时，初速度一律按住取 0 —— 顺着它冲必然过头", () => {
  assert.equal(clampInertialVelocity(1, 5, 0.4), 0);
  assert.equal(clampInertialVelocity(1, 0, 0.4), 0);
});

test("★★ 靠拢方向也要封顶 —— 估出来的 v0 本来就只是相邻两帧的近似", () => {
  const capped = clampInertialVelocity(1, -999, 0.4);
  assert.ok(capped > -999, "离谱的速度要被压住");
  assert.equal(capped, -4 / 0.4, "封顶 = 整段时长内匀速走完的 4 倍");
  assert.equal(clampInertialVelocity(1, -2, 0.4), -2, "正常范围内的原样放行");
});

test("★ 非有限值当没速度 —— 垃圾值不许走封顶那一支", () => {
  assert.equal(clampInertialVelocity(1, NaN, 0.4), 0);
  assert.equal(clampInertialVelocity(1, -Infinity, 0.4), 0);
  assert.equal(clampInertialVelocity(1, Infinity, 0.4), 0);
});

test("★★ 靠拢太快就缩短时长 —— 免得冲过目标再荡回来", () => {
  assert.equal(clampInertialDuration(1, -100, 0.4), 0.05, "-5*x0/v0 更短就用它");
  assert.equal(clampInertialDuration(1, -2, 0.4), 0.4, "不快就用原时长");
  assert.equal(clampInertialDuration(1, 3, 0.4), 0.4, "扩大方向不缩（速度那边已经按住了）");
});

test("★★★ 从当前值和当前速度出发收敛到 0 —— 这就是给表情/参数用的那一半", () => {
  const s = new ScalarInertia();
  s.start(0.4, -0.2, 0.5, 100);
  assert.equal(s.isRunning, true);
  assert.ok(Math.abs(s.offsetAt(100) - 0.4) < 1e-9, "起点交回偏移本身");
  const mid = s.offsetAt(100.25);
  assert.ok(mid > 0 && mid < 0.4, `中途应在 0 和 x0 之间，实际 ${mid}`);
  assert.equal(s.offsetAt(100.5), 0, "到点归零");
  assert.equal(s.isRunning, false, "归零后自己收摊，别一直挂着");
});

test("★★ 起段之后目标可以随便改 —— 偏移是叠在目标上的，不是插值到目标", () => {
  const s = new ScalarInertia();
  s.start(0.3, 0, 0.4, 0);
  const a = s.offsetAt(0.2);
  s.start(a, -0.1, 0.4, 0.2);
  assert.ok(Math.abs(s.offsetAt(0.2) - a) < 1e-9, "接得住当时的实际偏移");
});

test("★★ 顺序要紧：先按原时长钳速度，再拿钳过的速度算该缩多短", () => {
  const s = new ScalarInertia();
  s.start(1, -9999, 0.4, 0);
  assert.ok(s.offsetAt(0.05) !== 0, "窗口不该被缩没");
  const capped = clampInertialVelocity(1, -9999, 0.4);
  assert.equal(clampInertialDuration(1, capped, 0.4), 0.4, "钳过之后就不该再缩了");
});

test("★ 退化输入一律当没这回事", () => {
  const s = new ScalarInertia();
  s.start(0, -1, 0.4, 0);
  assert.equal(s.isRunning, false, "偏移为 0 没什么可收的");
  s.start(0.5, -1, 0, 0);
  assert.equal(s.isRunning, false, "时长为 0");
  s.start(NaN, -1, 0.4, 0);
  assert.equal(s.isRunning, false);
  assert.equal(s.offsetAt(1), 0);
});

test("★ cancel 之后立刻不再吐偏移", () => {
  const s = new ScalarInertia();
  s.start(0.4, 0, 0.5, 0);
  s.cancel();
  assert.equal(s.isRunning, false);
  assert.equal(s.offsetAt(0.1), 0);
});

const goalsOf = (o: Record<string, number>) => new Map(Object.entries(o));

test("★★★ 平常帧写出去的就是目标本身 —— 包络形状一点不许被拖慢", () => {
  const ch = new InertialChannels();
  let out = ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  assert.equal(out.get("happy"), 0.8);
  out = ch.step(goalsOf({ happy: 0.5 }), false, 0.22, 1 / 60, 1 / 60);
  assert.equal(out.get("happy"), 0.5, "目标怎么动就怎么写，不追不滞后");
});

test("★★★ 换人时【退场那一半】必须也吐出来 —— 不写它就又变回硬切", () => {
  const ch = new InertialChannels();
  ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  const out = ch.step(goalsOf({ sad: 0.7 }), true, 0.22, 0.02, 1 / 60);
  assert.ok(out.has("happy"), "旧表情必须还在返回里");
  assert.ok((out.get("happy") ?? 0) > 0.5, `旧表情该从 0.8 附近平滑退，实际 ${out.get("happy")}`);
  assert.ok((out.get("sad") ?? 0) < 0.7, `新表情该从低处升上去，实际 ${out.get("sad")}`);
});

test("★★★ 两头都收敛到位 —— 旧的归零、新的落到目标", () => {
  const ch = new InertialChannels();
  ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  ch.step(goalsOf({ sad: 0.7 }), true, 0.22, 0.02, 1 / 60);
  const out = ch.step(goalsOf({ sad: 0.7 }), false, 0.22, 0.02 + 0.3, 1 / 60);
  assert.equal(out.get("happy"), 0, "旧的得真的归零，不能渐近着挂住");
  assert.equal(out.get("sad"), 0.7, "新的得真的到位");
});

test("★★ 起新一段的判据是【换人】这个确定事实，不是幅度阈值", () => {
  const ch = new InertialChannels();
  ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  const out = ch.step(goalsOf({ happy: 0.1 }), false, 0.22, 1 / 60, 1 / 60);
  assert.equal(out.get("happy"), 0.1, "没换人就不该有偏移——这仓不吃手抄阈值那一套");
});

test("★★ 退干净的通道要腾出来，别一直占着名额", () => {
  const ch = new InertialChannels();
  ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  ch.step(goalsOf({ sad: 0.7 }), true, 0.22, 0.02, 1 / 60);
  ch.step(goalsOf({ sad: 0.7 }), false, 0.22, 0.4, 1 / 60);
  const out = ch.step(goalsOf({ sad: 0.7 }), false, 0.22, 0.5, 1 / 60);
  assert.equal(out.has("happy"), false, "彻底退场之后就不该再出现在返回里");
});

test("★ 连着换两次也接得住 —— 从当时的实际值继续，不是从目标值重来", () => {
  const ch = new InertialChannels();
  ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  ch.step(goalsOf({ sad: 0.7 }), true, 0.22, 0.02, 1 / 60);
  const mid = ch.step(goalsOf({ sad: 0.7 }), false, 0.22, 0.1, 1 / 60).get("sad") ?? 0;
  const out = ch.step(goalsOf({ angry: 0.6 }), true, 0.22, 0.12, 1 / 60);
  const sadNow = out.get("sad") ?? 0;
  assert.ok(Math.abs(sadNow - mid) < 0.06, `第二次换人时 sad 该从它当时的实际值 ${mid.toFixed(3)} 附近继续，实际 ${sadNow.toFixed(3)}`);
});

test("★ reset 之后干干净净 —— 换模型别把上一只的余量带过来", () => {
  const ch = new InertialChannels();
  ch.step(goalsOf({ happy: 0.8 }), false, 0.22, 0, 1 / 60);
  ch.step(goalsOf({ sad: 0.7 }), true, 0.22, 0.02, 1 / 60);
  ch.reset();
  const out = ch.step(goalsOf({ sad: 0.7 }), false, 0.22, 0.03, 1 / 60);
  assert.equal(out.has("happy"), false);
  assert.equal(out.get("sad"), 0.7, "新模型第一帧就该是目标本身");
});

test("★★ 负偏移和正偏移对称 —— 表情是双向的，别只在一个方向上对", () => {
  const up = new ScalarInertia();
  const down = new ScalarInertia();
  up.start(0.4, 0, 0.5, 0);
  down.start(-0.4, 0, 0.5, 0);
  for (const t of [0.1, 0.25, 0.4]) {
    assert.ok(Math.abs(up.offsetAt(t) + down.offsetAt(t)) < 1e-9, `t=${t} 两向应当镜像`);
  }
});

test("★★★ 落差大就给长，落差小就给短 —— 固定时长在两头都不对", () => {
  assert.ok(transitionSecondsFor(121) > 0.35, `大落差该比固定值长，实际 ${transitionSecondsFor(121)}`);
  assert.ok(transitionSecondsFor(10) < 0.35, `小落差该比固定值短，实际 ${transitionSecondsFor(10)}`);
});

test("★★ 两头都夹住 —— 再小也有一拍，再大也不许让桌宠迟钝", () => {
  assert.equal(transitionSecondsFor(0.01), TRANSITION_MIN_SECONDS);
  assert.equal(transitionSecondsFor(99999), TRANSITION_MAX_SECONDS);
  assert.ok(TRANSITION_MAX_SECONDS <= 0.75, "上限再放宽就该考虑响应速度了");
});

test("★ 中段就是 落差 ÷ 角速度", () => {
  const gap = 60;
  assert.ok(Math.abs(transitionSecondsFor(gap) - gap / TRANSITION_DEGREES_PER_SECOND) < 1e-9);
});

test("★ 非法输入退到下限，不返回 0/NaN", () => {
  for (const bad of [0, -5, NaN, Infinity]) {
    assert.equal(transitionSecondsFor(bad), TRANSITION_MIN_SECONDS, String(bad));
  }
});

test("★★ MMD 那侧的老名字仍然指向同一份实现 —— 不许有第二份", async () => {
  const bridge = await import("./MmdPoseBridge");
  assert.equal(bridge.bridgeSecondsFor, transitionSecondsFor, "同一个函数对象，不是复制的");
  assert.equal(bridge.BRIDGE_DEGREES_PER_SECOND, TRANSITION_DEGREES_PER_SECOND);
  assert.equal(bridge.BRIDGE_MIN_SECONDS, TRANSITION_MIN_SECONDS);
  assert.equal(bridge.BRIDGE_MAX_SECONDS, TRANSITION_MAX_SECONDS);
});

test("★★★ 叠在动画之上的修正量【只许往短了调】—— 往长了放会看出僵硬", () => {
  const cap = 0.35;
  const capped = (gap: number) => Math.min(cap, transitionSecondsFor(gap));
  assert.ok(capped(121) <= cap, "大落差不许超过原来的固定值");
  assert.ok(capped(10) < cap, "小落差仍然该更短（保留「别黏着」那半好处）");
  assert.equal(capped(10), transitionSecondsFor(10), "没到上限时就是按落差算的那个数");
});

test("★★★ 上限可调：VRM 的惯性可以比 MMD 的桥走得久", () => {
  assert.equal(transitionSecondsFor(9999), TRANSITION_MAX_SECONDS, "默认上限（MMD 的桥用它）");
  assert.equal(transitionSecondsFor(9999, 0.85), 0.85, "调用方给的上限说了算");
});

test("★★ 上限只是【上限】—— 小落差照旧很快，不会因为放宽就变黏", () => {
  assert.equal(transitionSecondsFor(10, 0.85), transitionSecondsFor(10), "10° 该走多久还是多久，放宽上限碰不到它");
  assert.equal(transitionSecondsFor(10, 0.85), TRANSITION_MIN_SECONDS, "小落差落在下限上（再小也有一拍）");
  const mid = transitionSecondsFor(60, 0.85);
  assert.ok(Math.abs(mid - 60 / TRANSITION_DEGREES_PER_SECOND) < 1e-9, "中段还是 落差÷角速度，两个上限下都一样");
});

test("★ 上限比下限还小时按下限来 —— 别算出个 0 让过渡等于没有", () => {
  assert.equal(transitionSecondsFor(9999, 0.01), TRANSITION_MIN_SECONDS);
  assert.equal(transitionSecondsFor(9999, -1), TRANSITION_MIN_SECONDS);
});
