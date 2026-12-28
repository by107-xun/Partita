import test from "node:test";
import assert from "node:assert/strict";
import { classifyTouchRegion, pickTouchBubbleLine, touchVisualProfile } from "./touchRegion";

test("classifyTouchRegion maps full-body regions accurately", () => {
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.12, cropLevel: "full" }), "head");
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.28, cropLevel: "full" }), "cheek");
  assert.equal(classifyTouchRegion({ rx: 0.15, ry: 0.52, cropLevel: "full" }), "hand");
  assert.equal(classifyTouchRegion({ rx: 0.85, ry: 0.55, cropLevel: "full" }), "hand");
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.55, cropLevel: "full" }), "body");
});

test("classifyTouchRegion adapts to half and head/docked framing", () => {
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.2, cropLevel: "half" }), "head");
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.38, cropLevel: "half" }), "cheek");
  assert.equal(classifyTouchRegion({ rx: 0.18, ry: 0.65, cropLevel: "half" }), "hand");
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.65, cropLevel: "half" }), "body");

  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.25, cropLevel: "full", docked: true }), "head");
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.60, cropLevel: "full", docked: true }), "cheek");
  assert.equal(classifyTouchRegion({ rx: 0.5, ry: 0.90, cropLevel: "head" }), "body");
});

test("classifyTouchRegion clamps non-finite or out-of-range coordinates safely", () => {
  assert.equal(classifyTouchRegion({ rx: Number.NaN, ry: -0.5, cropLevel: "full" }), "head");
  assert.equal(classifyTouchRegion({ rx: 2.0, ry: 1.5, cropLevel: "full" }), "body");
});

test("each region has distinct visual profile and non-empty bubble lines", () => {
  const regions = ["head", "cheek", "hand", "body"] as const;
  const cssSet = new Set(regions.map((r) => touchVisualProfile(r).cssClass));
  assert.equal(cssSet.size, 4);
  for (const r of regions) {
    const line = pickTouchBubbleLine(r, () => 0.2);
    assert.ok(line.length >= 2);
  }
  assert.ok(touchVisualProfile("cheek").live2dOverlay.cheek > touchVisualProfile("head").live2dOverlay.cheek);
});
