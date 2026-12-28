import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FRAGMENT_MAX_CHARS, HOLD_WINDOW_MS, type HoldInput, MAX_PARTS,
  appendHold, canHoldMore, canStitch, decideHold, holdAlive, openHold, stitchSpeech, worthHolding,
} from "./heldSpeech";

const T0 = 1_700_000_000_000;

const base: HoldInput = {
  noiseOk: true, verdict: "WAIT", rawSeg: "我在想要不要",
  carried: null, who: "主人", now: T0, on: true,
};
const act = (over: Partial<HoldInput> = {}) => decideHold({ ...base, ...over });

test("★ 真实场景：想一下再说完的那句，两半能缝上", () => {
  const held = openHold("我在想要不要", "主人", T0);
  assert.equal(stitchSpeech(held, "换个方案"), "我在想要不要换个方案");
});

test("★ 三段也缝得上（人真会停两次）", () => {
  let held = openHold("那个", "主人", T0);
  held = appendHold(held, "我是说", T0 + 2000);
  assert.equal(stitchSpeech(held, "要不算了"), "那个我是说要不算了");
});

test("识别器在停顿处点的逗号要去掉，别缝出「要不要，换个方案」", () => {
  assert.equal(stitchSpeech(openHold("我在想要不要，", "主人", T0), "换个方案"), "我在想要不要换个方案");
  assert.equal(stitchSpeech(openHold("那个…", "主人", T0), "算了"), "那个算了");
  assert.equal(stitchSpeech(openHold("就是、", "主人", T0), "这个"), "就是这个");
});

test("两边都是英文/数字才加空格，中文之间不加", () => {
  assert.equal(stitchSpeech(openHold("我要装", "主人", T0), "node"), "我要装node");
  assert.equal(stitchSpeech(openHold("装个 node", "主人", T0), "18"), "装个 node 18");
  assert.equal(stitchSpeech(openHold("帮我看看", "主人", T0), "这个"), "帮我看看这个");
});

test("★★★ 换人绝不许缝 —— 两个人各说半句缝成一句是灾难", () => {
  const held = openHold("我在想要不要", "主人", T0);
  assert.equal(canStitch(held, "某人1", T0 + 100), false);
  assert.equal(canStitch(held, "访客", T0 + 100), false);
  assert.equal(canStitch(held, "主人", T0 + 100), true);
});

test("★★ 过了窗口就不缝了 —— 没有兜底时限的「等一下」等于悄悄吞掉", () => {
  const held = openHold("我在想要不要", "主人", T0);
  assert.equal(holdAlive(held, T0 + HOLD_WINDOW_MS - 1), true);
  assert.equal(holdAlive(held, T0 + HOLD_WINDOW_MS), false, "到点就死，不许多等一毫秒");
  assert.equal(canStitch(held, "主人", T0 + HOLD_WINDOW_MS), false);
  assert.equal(holdAlive(null, T0), false);
});

test("接上一段会【续命】：说话断断续续也不会被中途掐掉", () => {
  let held = openHold("那个", "主人", T0);
  const late = T0 + HOLD_WINDOW_MS - 500;
  held = appendHold(held, "我是说", late);
  assert.equal(holdAlive(held, late + HOLD_WINDOW_MS - 1), true, "第二段之后应该重新开始计时");
});

test("★ 攒满就必须当场表态，不许无限等下去", () => {
  let held = openHold("a", "主人", T0);
  held = appendHold(held, "b", T0 + 100);
  assert.equal(held.parts.length, 2);
  assert.equal(canStitch(held, "主人", T0 + 200), true, `还没到 ${MAX_PARTS} 段`);
  held = appendHold(held, "c", T0 + 200);
  assert.equal(canStitch(held, "主人", T0 + 300), false, "攒满了就不再接");
  assert.equal(canHoldMore(held, T0 + 300), false);
});

test("没有 hold 时 canHoldMore 为真（第一段随时可以开始攒）", () => {
  assert.equal(canHoldMore(null, T0), true);
});

test("★★ 零模型守卫：模型说 WAIT 也不能等的几种", () => {
  assert.equal(worthHolding("我在想要不要"), true);
  assert.equal(worthHolding("那个，就是"), true);
  assert.equal(worthHolding("帮我看看这个。"), false, "有句号 = 说完了");
  assert.equal(worthHolding("你在吗？"), false);
  assert.equal(worthHolding("太好了！"), false);
  assert.equal(worthHolding("ok."), false);
  assert.equal(worthHolding("  "), false, "空白不值得攒");
  assert.equal(worthHolding(""), false);
  assert.equal(worthHolding("啊".repeat(FRAGMENT_MAX_CHARS + 1)), false, "太长了就不像半句");
  assert.equal(worthHolding("啊".repeat(FRAGMENT_MAX_CHARS)), true, "正好卡在上限上还算");
});

test("stitchSpeech(held, \"\") = 只把攒着的几段拼起来（用来找回上一次推上屏的那句）", () => {
  let held = openHold("那个", "主人", T0);
  assert.equal(stitchSpeech(held, ""), "那个");
  held = appendHold(held, "我是说", T0 + 100);
  assert.equal(stitchSpeech(held, "") , "那个我是说");
});

test("★ 三档各自的下场", () => {
  assert.deepEqual(act({ verdict: "YES" }), { act: "reply" });
  assert.equal(act({ verdict: "NO" }).act, "drop");
  assert.equal(act({ verdict: "WAIT" }).act, "hold");
});

test("★★★ 噪音闸没放行 → 绝不攒（攒一段乱码，后半句来了缝出更长的乱码）", () => {
  for (const verdict of ["YES", "NO", "WAIT"] as const) {
    const a = act({ noiseOk: false, verdict });
    assert.equal(a.act, "drop", `噪音闸拦下时 ${verdict} 也只能 drop`);
  }
});

test("★★★ 关掉开关 = 回到 2026-09-19 之前，WAIT 和 NO 一个下场", () => {
  const off = act({ on: false });
  assert.equal(off.act, "drop");
  for (const verdict of ["YES", "NO", "WAIT"] as const) {
    assert.notEqual(act({ on: false, verdict }).act, "hold");
  }
});

test("★★ 结构上不像半句就不攒 —— 别静默吞掉主人一句说完的话", () => {
  assert.equal(act({ rawSeg: "帮我看看这个。" }).act, "drop", "有句号");
  assert.equal(act({ rawSeg: "你在吗？" }).act, "drop");
  assert.equal(act({ rawSeg: "啊".repeat(FRAGMENT_MAX_CHARS + 1) }).act, "drop", "太长");
  assert.equal(act({ rawSeg: "   " }).act, "drop", "空白");
});

test("★★★ 攒下来的是【原始那一段】，不是缝过的整句（否则 parts 会自乘）", () => {
  const carried = openHold("我在想", "主人", T0);
  const a = act({ carried, rawSeg: "要不要", now: T0 + 1000 });
  assert.equal(a.act, "hold");
  if (a.act !== "hold") return;
  assert.deepEqual(a.next.parts, ["我在想", "要不要"]);
  assert.equal(stitchSpeech(a.next, ""), "我在想要不要");
});

test("★★ 攒满之后必须当场表态，不许无限等下去", () => {
  let held = openHold("a", "主人", T0);
  held = appendHold(held, "b", T0 + 100);
  held = appendHold(held, "c", T0 + 200);
  assert.equal(act({ carried: held, now: T0 + 300, rawSeg: "d" }).act, "drop", `到 ${MAX_PARTS} 段就不许再攒`);
});

test("★★ 攒下来的每一条都带【到期时刻】—— 没有兜底时限的『等一下』等于悄悄吞掉", () => {
  const a = act();
  assert.equal(a.act, "hold");
  if (a.act !== "hold") return;
  const next = a.next;
  assert.equal(next.expiresAt, T0 + HOLD_WINDOW_MS);
  assert.equal(next.heldAt, T0);
  assert.equal(next.who, "主人", "谁说的也得记着，否则会把两个人的半句缝一起");
});

test("★ drop 一律带一句【为什么】—— 静默拦截必须留得下痕迹", () => {
  for (const over of [
    { noiseOk: false }, { verdict: "NO" as const }, { on: false },
    { rawSeg: "说完了。" }, { carried: appendHold(appendHold(openHold("a", "主人", T0), "b", T0), "c", T0) },
  ]) {
    const a = act(over);
    assert.equal(a.act, "drop");
    if (a.act !== "drop") return;
    assert.ok(a.why.length > 0, `${JSON.stringify(over)} 这一路也要有理由`);
  }
});
