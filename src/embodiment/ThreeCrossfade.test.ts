import assert from "node:assert/strict";
import { test } from "node:test";
import { crossfadeAt, smoothstep, ThreeCrossfade, type CrossfadeTarget } from "./ThreeCrossfade";

function target(): CrossfadeTarget & { weight: number } {
  return { weight: Number.NaN, setEffectiveWeight(weight: number) { this.weight = weight; } };
}

test("the easing starts and ends at zero speed, unlike a linear ramp", () => {
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(1), 1);
  assert.equal(smoothstep(0.5), 0.5);
  const speedAtStart = smoothstep(0.02) / 0.02;
  const speedAtMiddle = (smoothstep(0.52) - smoothstep(0.48)) / 0.04;
  assert.ok(speedAtStart < speedAtMiddle * 0.25, "开头必须明显比中段慢");
  const speedAtEnd = (1 - smoothstep(0.98)) / 0.02;
  assert.ok(speedAtEnd < speedAtMiddle * 0.25, "结尾必须明显比中段慢");
});

test("the two sides always sum to one, whatever the moment", () => {
  const incoming = target();
  const outgoing = target();
  const fade = new ThreeCrossfade(incoming, outgoing, 0.5);
  for (let t = 0; t <= 0.6; t += 1 / 120) {
    fade.tick(t);
    assert.ok(Math.abs(incoming.weight + outgoing.weight - 1) < 1e-9, `t=${t} 权重和不是 1`);
  }
});

test("a crossfade reports completion once and lands exactly on the endpoints", () => {
  const incoming = target();
  const outgoing = target();
  const fade = new ThreeCrossfade(incoming, outgoing, 0.4);
  assert.equal(fade.tick(0), true);
  assert.equal(incoming.weight, 0, "第一拍淡入侧应该从 0 开始，不能先闪一下满权重");
  assert.equal(fade.tick(0.2), true);
  assert.equal(fade.tick(0.4), false, "到点就该收尾");
  assert.equal(incoming.weight, 1);
  assert.equal(outgoing.weight, 0);
});

test("a zero-length crossfade completes immediately instead of dividing by zero", () => {
  assert.deepEqual(crossfadeAt(0, 0), { incoming: 1, done: true });
  const incoming = target();
  const fade = new ThreeCrossfade(incoming, undefined, 0);
  assert.equal(fade.tick(5), false);
  assert.equal(incoming.weight, 1);
});

test("finish() leaves no half weight behind", () => {
  const incoming = target();
  const outgoing = target();
  const fade = new ThreeCrossfade(incoming, outgoing, 10);
  fade.tick(0);
  fade.tick(1);
  fade.finish();
  assert.equal(incoming.weight, 1);
  assert.equal(outgoing.weight, 0);
});

test("an absent outgoing action is fine — fading in over nothing still works", () => {
  const incoming = target();
  const fade = new ThreeCrossfade(incoming, undefined, 0.3);
  fade.tick(0);
  fade.tick(0.15);
  assert.ok(incoming.weight > 0 && incoming.weight < 1);
});
