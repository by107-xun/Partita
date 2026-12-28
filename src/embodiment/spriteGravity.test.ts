import assert from "node:assert/strict";
import test from "node:test";
import { SpriteGravityDrop } from "./spriteGravity";

test("🪂 2D 重力落底物理：高处松手加速下落、触底轻弹并最终稳稳停在任务栏顶边", () => {
  const g = new SpriteGravityDrop();
  assert.equal(g.start(698, 700), false, "已在底边附近时不重复触发下落");

  assert.equal(g.start(100, 700), true);
  let bounces = 0;
  let maxY = 100;
  let settled = false;
  for (let i = 0; i < 240; i++) {
    const r = g.step(1 / 60);
    if (r.bounced) bounces++;
    if (r.y > maxY) maxY = r.y;
    assert.ok(r.y <= 700.001, "绝不穿透任务栏地面");
    if (r.settled) {
      settled = true;
      assert.equal(r.y, 700);
      assert.equal(r.fallIntensity, 0);
      break;
    }
  }
  assert.equal(settled, true, "应在 4 秒内完成下落并彻底停稳");
  assert.ok(bounces >= 1, "触底应触发至少一次轻弹或着陆冲击");
  assert.equal(maxY, 700);
});
