import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BIG_CHANGE, FATIGUE_MS, RESTLESS_HITS, RESTLESS_TIMER_MS,
  ScreenWatchState, decideWatch,
} from "./screenWatch";
import { PEEK_CELL_DELTA, frameDelta } from "./vision";

const T = 1_700_000_000_000;
const big = BIG_CHANGE + 0.05;

function makeRestless(st: ScreenWatchState, at = T): number {
  let t = at;
  for (let i = 0; i < RESTLESS_HITS; i++) { st.noteLook(t, true); t += FATIGUE_MS + 1000; }
  return t;
}

test("★ 主人在说话／有判断在跑时一律不看——这条压过所有触发", () => {
  const st = new ScreenWatchState();
  const v = decideWatch({ now: T, delta: 1, busy: true }, st);
  assert.equal(v.look, false,
    "实测过：识图在跑时门卫被拖到 2327ms > 1500ms 超时线，会静默退回云端。" +
    "那种失效功能不缺、钱照花、还看不出来，所以这是硬闸不是策略");
});

test("画面真换了就看一眼", () => {
  const st = new ScreenWatchState();
  const v = decideWatch({ now: T, delta: big, busy: false }, st);
  assert.equal(v.look && v.reason, "change");
});

test("小动静不看——鼠标划过、光标闪、角落进度条都不算画面换了", () => {
  const st = new ScreenWatchState();
  assert.equal(decideWatch({ now: T, delta: BIG_CHANGE - 0.05, busy: false }, st).look, false);
});

test("★ 疲劳期内画面怎么变都不看——这是省电的主要来源", () => {
  const st = new ScreenWatchState();
  st.noteLook(T);
  assert.equal(decideWatch({ now: T + FATIGUE_MS - 1000, delta: 1, busy: false }, st).look, false);
  assert.equal(decideWatch({ now: T + FATIGUE_MS + 1000, delta: big, busy: false }, st).look, true, "歇够了就该能看了");
});

test("★ 手动指令看完也要重置疲劳——否则他刚让你看过，你转头又自己看一次", () => {
  const st = new ScreenWatchState();
  st.noteLook(T, false);
  assert.equal(decideWatch({ now: T + 5000, delta: 1, busy: false }, st).look, false);
});

test("从没看过就不受疲劳期限制", () => {
  assert.equal(decideWatch({ now: T, delta: big, busy: false }, new ScreenWatchState()).look, true);
});

test("★ 画面一直在动时，变化触发要让位给定时——不然视频每一帧都算「变了」", () => {
  const st = new ScreenWatchState();
  const t = makeRestless(st);
  assert.equal(st.isRestless(t), true);
  const soon = decideWatch({ now: t + FATIGUE_MS + 1000, delta: 1, busy: false }, st);
  assert.equal(soon.look, false, "躁动态里变化触发必须失效，否则就是一直在看");
  const later = decideWatch({ now: t + RESTLESS_TIMER_MS + 1000, delta: 0, busy: false }, st);
  assert.equal(later.look && later.reason, "timer", "画面没变也该到点看一眼——视频内容变了但像素差可能刚好很小");
});

test("躁动态里门卫依然优先", () => {
  const st = new ScreenWatchState();
  const t = makeRestless(st);
  assert.equal(decideWatch({ now: t + RESTLESS_TIMER_MS + 1000, delta: 1, busy: true }, st).look, false);
});

test("零星的几次变化不该被当成「一直在动」", () => {
  const st = new ScreenWatchState();
  st.noteLook(T, true);
  st.noteLook(T + FATIGUE_MS + 1000, true);
  assert.equal(st.isRestless(T + FATIGUE_MS + 2000), false, "正常换个应用而已，别一惊一乍就降级");
});

test("躁动会过期，画面安静下来就回到正常态", () => {
  const st = new ScreenWatchState();
  const t = makeRestless(st);
  assert.equal(st.isRestless(t + 31 * 60_000), false);
});

test("重置之后一切归零", () => {
  const st = new ScreenWatchState();
  makeRestless(st);
  st.reset();
  assert.equal(st.isRestless(T), false);
  assert.equal(decideWatch({ now: T, delta: big, busy: false }, st).look, true);
});

test("★ 算的是「多少格子明显变了」，不是平均亮度——不然整屏渐变会骗过它", () => {
  const a = new Uint8Array(100).fill(100);
  const dim = new Uint8Array(100).fill(100 + PEEK_CELL_DELTA - 2);
  assert.equal(frameDelta(a, dim), 0, "整屏轻微变亮不是「画面换了」");
  const half = Uint8Array.from(a); for (let i = 0; i < 30; i++) half[i] = 255;
  assert.ok(Math.abs(frameDelta(a, half) - 0.3) < 0.001);
});

test("没得比就当全变了——宁可多看一眼，也别因为取不到指纹就永远不看", () => {
  assert.equal(frameDelta(null, new Uint8Array(4)), 1);
  assert.equal(frameDelta(new Uint8Array(4), new Uint8Array(8)), 1, "尺寸对不上也当全变");
  assert.equal(frameDelta(new Uint8Array(0), new Uint8Array(0)), 1);
});
