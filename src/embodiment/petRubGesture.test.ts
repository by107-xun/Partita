import assert from "node:assert/strict";
import { test } from "node:test";
import { HeadRubDetector } from "./petRubGesture";
import { pickHeadRubBubbleLine } from "./touchRegion";

test("🫳 头顶顺毛揉头手势：来回划动触发、冷却防刷屏、移出头顶或纯抖动不误触发", () => {
  const det = new HeadRubDetector({ minLegPx: 16, minTravelPx: 72, minReversals: 2, windowMs: 1500, cooldownMs: 2000 });
  let t = 1000;

  assert.equal(det.feed(100, "head", t), false);
  assert.equal(det.feed(130, "head", (t += 60)), false);
  assert.equal(det.feed(160, "head", (t += 60)), false);

  assert.equal(det.feed(135, "head", (t += 80)), false);

  assert.equal(det.feed(165, "head", (t += 80)), true);

  assert.equal(det.feed(120, "head", (t += 100)), false);
  assert.equal(det.feed(170, "head", (t += 100)), false);
  assert.equal(det.feed(120, "head", (t += 100)), false);

  t += 2200;
  assert.equal(det.feed(100, "body", t), false);
  assert.equal(det.feed(140, "body", (t += 60)), false);
  assert.equal(det.feed(100, "body", (t += 60)), false);
  assert.equal(det.feed(140, "body", (t += 60)), false);

  assert.equal(det.feed(100, "head", (t += 100)), false);
  assert.equal(det.feed(135, "head", (t += 80)), false);
  assert.equal(det.feed(100, "head", (t += 80)), false);
  assert.equal(det.feed(140, "head", (t += 80)), true);

  assert.ok(pickHeadRubBubbleLine().length >= 4);
});
