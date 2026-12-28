import assert from "node:assert/strict";
import { test } from "node:test";
import { IMAGE_REST_DEFAULT_SEC, clampRest, localImageTurn, waitMs } from "./localImage";

test("🖼 间隔夹在 0~300 秒，乱填的回默认", () => {
  assert.equal(clampRest(45), 45);
  assert.equal(clampRest(-3), 0);
  assert.equal(clampRest(999), 300);
  assert.equal(clampRest("abc"), IMAGE_REST_DEFAULT_SEC);
  assert.equal(clampRest(12.6), 13);
});

test("🖼 下一张最早什么时候开始：上一张看完 + 间隔；从没看过不用等", () => {
  assert.equal(waitMs(0, 20, 5_000), 0);
  assert.equal(waitMs(10_000, 20, 15_000), 15_000);
  assert.equal(waitMs(10_000, 20, 40_000), 0, "已经歇够了");
  assert.equal(waitMs(10_000, 0, 10_001), 0, "间隔调成 0 = 不歇");
});

test("🖼 闸：一次只看一张，第二张等第一张看完再歇够间隔；一张出错不挡后面", async () => {
  const sleeps: number[] = [];
  const order: string[] = [];
  const fakeSleep = async (ms: number) => { sleeps.push(ms); };
  let release!: () => void;
  const first = localImageTurn(async () => { order.push("一开始"); await new Promise<void>((r) => { release = r; }); order.push("一看完"); return 1; }, fakeSleep);
  const second = localImageTurn(async () => { order.push("二开始"); throw new Error("看坏了"); }, fakeSleep);
  const third = localImageTurn(async () => { order.push("三开始"); return 3; }, fakeSleep);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(order, ["一开始"], "第一张没看完，后面的都在排队");
  release();
  assert.equal(await first, 1);
  await assert.rejects(second, /看坏了/);
  assert.equal(await third, 3, "前一张出错，后面照样看");
  assert.deepEqual(order, ["一开始", "一看完", "二开始", "三开始"]);
  assert.ok(sleeps.filter((ms) => ms > (IMAGE_REST_DEFAULT_SEC - 1) * 1000).length >= 2, "第二、第三张开始前各歇了一个间隔");
});
