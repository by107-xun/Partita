import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_IMPORTANCE, REFLECT_WEIGHT, eventWeight, shouldReflect } from "./reflectTrigger";

test("分量夹在 1~5：模型给脏数据也不会把节奏搞坏", () => {
  assert.equal(eventWeight(3), 3);
  assert.equal(eventWeight(1), 1);
  assert.equal(eventWeight(5), 5);
  assert.equal(eventWeight(0), 1);
  assert.equal(eventWeight(-4), 1);
  assert.equal(eventWeight(100), 5);
  assert.equal(eventWeight(3.6), 4);
});

test("没给 importance / 给了个非数字 → 按默认 3 分算", () => {
  assert.equal(eventWeight(undefined), DEFAULT_IMPORTANCE);
  assert.equal(eventWeight(null), DEFAULT_IMPORTANCE);
  assert.equal(eventWeight("很重要"), DEFAULT_IMPORTANCE);
  assert.equal(eventWeight(Number.NaN), DEFAULT_IMPORTANCE);
});

test("★ 平均分量的事件，节奏跟旧行为(8 条)一模一样", () => {
  let acc = 0;
  let fired = 0;
  for (let i = 0; i < 8; i++) {
    acc += eventWeight(DEFAULT_IMPORTANCE);
    if (shouldReflect(acc)) { fired++; acc = 0; }
  }
  assert.equal(fired, 1, "8 条 3 分的事件应当正好触发一次，和改之前一致");
});

test("★ 全是大事 → 攒得快；全是闲话 → 攒得慢", () => {
  const countTo = (importance: number): number => {
    let acc = 0;
    for (let n = 1; n <= 100; n++) {
      acc += eventWeight(importance);
      if (shouldReflect(acc)) return n;
    }
    return -1;
  };
  assert.equal(countTo(5), 5, "五分的大事，5 条就该反思");
  assert.equal(countTo(3), 8, "三分的常事，维持旧节奏");
  assert.equal(countTo(1), 24, "一分的闲话，攒到 24 条才反思");
});

test("阈值就是旧的 8 条 × 默认 3 分", () => {
  assert.equal(REFLECT_WEIGHT, 8 * DEFAULT_IMPORTANCE);
  assert.equal(shouldReflect(REFLECT_WEIGHT - 1), false);
  assert.equal(shouldReflect(REFLECT_WEIGHT), true);
});
