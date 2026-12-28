import assert from "node:assert/strict";
import { test } from "node:test";
import { BLINK_INTERVAL_BASE, BLINK_INTERVAL_SPREAD, BlinkReflex } from "./faceBlink";

function blinkTimes(reflex: BlinkReflex, seconds: number, energy: number, dt = 1 / 60): number[] {
  const times: number[] = [];
  let closed = false;
  for (let t = 0; t < seconds; t += dt) {
    const { closure } = reflex.update(dt, energy);
    if (closure > 0 && !closed) { times.push(t); closed = true; }
    if (closure === 0) closed = false;
  }
  return times;
}

test("★间隔是随机的——等间隔一眼就看得出是机器", () => {
  const times = blinkTimes(new BlinkReflex(), 90, 0.8);
  assert.ok(times.length >= 8, `90 秒里该眨十几次，实际 ${times.length}`);
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  const spread = Math.max(...gaps) - Math.min(...gaps);
  assert.ok(spread > 0.8, `间隔该有明显抖动，实际只差 ${spread.toFixed(2)}s`);
});

test("间隔落在设计区间里，不会眨得像抽搐或半天不眨", () => {
  const times = blinkTimes(new BlinkReflex(), 120, 0.8);
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  for (const g of gaps) {
    assert.ok(g >= BLINK_INTERVAL_BASE * 0.9, `间隔 ${g.toFixed(2)}s 太短`);
    assert.ok(g <= (BLINK_INTERVAL_BASE + BLINK_INTERVAL_SPREAD) * 1.6, `间隔 ${g.toFixed(2)}s 太长`);
  }
});

test("★没精神的时候眨得更慢更沉，还带常驻半闭眼", () => {
  const seed = () => 0.5;
  const awake = blinkTimes(new BlinkReflex(seed), 60, 0.9);
  const tired = blinkTimes(new BlinkReflex(seed), 60, 0.05);
  assert.ok(tired.length < awake.length, `困的时候该眨得少：清醒 ${awake.length} 次 vs 困 ${tired.length} 次`);

  const awakeDrowsy = new BlinkReflex(seed).update(1 / 60, 0.9).drowsy;
  const tiredDrowsy = new BlinkReflex(seed).update(1 / 60, 0.05).drowsy;
  assert.ok(tiredDrowsy > awakeDrowsy + 0.1, "低精力该有常驻半闭合");
  assert.ok(awakeDrowsy < 0.05, "精神好的时候眼皮不该压着");
});

test("一次眨眼是完整的闭→开，不会卡在半闭", () => {
  const reflex = new BlinkReflex(() => 0);
  let peak = 0, sawOpen = false, sawClosed = false;
  for (let i = 0; i < 60 * 8; i++) {
    const { closure } = reflex.update(1 / 60, 0.8);
    peak = Math.max(peak, closure);
    if (closure > 0.8) sawClosed = true;
    if (sawClosed && closure === 0) sawOpen = true;
  }
  assert.ok(peak > 0.8, `该真的闭上，峰值只有 ${peak.toFixed(2)}`);
  assert.ok(sawOpen, "闭上之后要睁回来");
  assert.ok(peak <= 1.0001, "不能超过全闭");
});

test("换模型清干净，不把眨到一半的状态带过去", () => {
  const reflex = new BlinkReflex(() => 0);
  for (let i = 0; i < 60 * 3; i++) reflex.update(1 / 60, 0.8);
  reflex.reset();
  assert.equal(reflex.update(0, 0.8).closure, 0, "reset 之后该从睁眼开始");
});

test("退化输入：负帧间隔和缺省精力都不炸", () => {
  const reflex = new BlinkReflex();
  assert.doesNotThrow(() => reflex.update(-1, undefined));
  const f = reflex.update(1 / 60, undefined);
  assert.ok(f.closure >= 0 && f.closure <= 1);
  assert.ok(f.drowsy >= 0 && f.drowsy <= 1);
});
