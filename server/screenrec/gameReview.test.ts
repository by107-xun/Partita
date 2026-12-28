import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewGamePoints } from "./extract";

const POINTS = ["下周要去外地参加培训", "说某人是活体计算器", "这把输了"];

test("🎮→🏠 开黑语音复核：只留判断器说是认真讲的真事那几条", async () => {
  const judge = async () => JSON.stringify({ kept: [0] });
  assert.deepEqual(await reviewGamePoints(judge, POINTS, "原文"), ["下周要去外地参加培训"]);
});

test("🎮→🏠 开黑语音复核：编号乱给的不收、出错或坏 JSON 宁可不记、没东西不问", async () => {
  assert.deepEqual(await reviewGamePoints(async () => JSON.stringify({ kept: [7, -1, "x", 2] }), POINTS, "原文"), ["这把输了"]);
  assert.deepEqual(await reviewGamePoints(async () => "不是 JSON", POINTS, "原文"), []);
  assert.deepEqual(await reviewGamePoints(async () => { throw new Error("断网"); }, POINTS, "原文"), []);
  let asked = false;
  assert.deepEqual(await reviewGamePoints(async () => { asked = true; return "{}"; }, [], "原文"), []);
  assert.equal(asked, false);
});
