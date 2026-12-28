import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { measureHeadWidth } from "./modelBounds";

function meshOf(points: [number, number, number][]): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
}

test("★★★ 只算头骨高度【以上】的顶点 —— 底下的身子/张开的手臂不许算进来", () => {
  const root = new THREE.Group();
  root.add(meshOf([
    [-0.1, 1.8, 0], [0.1, 1.8, 0],
    [-1.2, 1.0, 0], [1.2, 1.0, 0],
  ]));
  const m = measureHeadWidth(root, 1.5);
  assert.equal(m.sampled, 2, "只有头那两个点该入选");
  assert.ok(Math.abs(m.width - 0.2) < 1e-6, `头宽该是 0.2，实际 ${m.width}`);
});

test("★★★ 团子那类：头骨在半身高处 → 量出来自然就宽，不用为 Q 版单写规则", () => {
  const root = new THREE.Group();
  root.add(meshOf([
    [-0.9, 0.6, 0], [0.9, 0.6, 0],
    [-0.2, 0.95, 0], [0.2, 0.95, 0],
    [-0.5, 0.2, 0], [0.5, 0.2, 0],
  ]));
  const m = measureHeadWidth(root, 0.365);
  assert.equal(m.sampled, 4);
  assert.ok(Math.abs(m.width - 1.8) < 1e-6, `该量到赤道那 1.8，实际 ${m.width}`);
});

test("★★★ 一个顶点都没入选时 sampled=0 —— 别把 width=0 当成「这个头宽是 0」", () => {
  const root = new THREE.Group();
  root.add(meshOf([[-0.3, 0.1, 0], [0.3, 0.2, 0]]));
  const m = measureHeadWidth(root, 5);
  assert.equal(m.sampled, 0);
  assert.equal(m.width, 0);
});

test("★★ 世界矩阵要算进去 —— 模型被缩放/平移过，量出来得跟着变", () => {
  const root = new THREE.Group();
  const mesh = meshOf([[-0.1, 1.8, 0], [0.1, 1.8, 0]]);
  root.add(mesh);
  root.scale.set(3, 1, 1);
  const m = measureHeadWidth(root, 1.5);
  assert.ok(Math.abs(m.width - 0.6) < 1e-6, `缩放后该是 0.6，实际 ${m.width}`);
});

test("★★ 门槛非有限值 → 直接判没量到，别拿 NaN 去比大小", () => {
  const root = new THREE.Group();
  root.add(meshOf([[-0.1, 1.8, 0], [0.1, 1.8, 0]]));
  for (const bad of [NaN, Infinity, -Infinity]) {
    const m = measureHeadWidth(root, bad);
    assert.equal(m.sampled, 0, String(bad));
  }
});

test("★ 隐藏的网格不算 —— 换装模型常挂着一堆 visible=false 的备用件", () => {
  const root = new THREE.Group();
  const hidden = meshOf([[-2, 1.8, 0], [2, 1.8, 0]]);
  hidden.visible = false;
  root.add(hidden);
  root.add(meshOf([[-0.1, 1.8, 0], [0.1, 1.8, 0]]));
  const m = measureHeadWidth(root, 1.5);
  assert.ok(Math.abs(m.width - 0.2) < 1e-6, `隐藏那件不该算进来，实际 ${m.width}`);
});

test("★ 没有网格的骨架不崩，报没量到", () => {
  const root = new THREE.Group();
  root.add(new THREE.Bone());
  const m = measureHeadWidth(root, 1);
  assert.equal(m.sampled, 0);
});

test("★★ 顶点很多时会抽样，但跨度仍要量准 —— 包围盒隔几个取一个不影响", () => {
  const pts: [number, number, number][] = [];
  for (let i = 0; i < 20000; i++) pts.push([-1 + (2 * i) / 19999, 2, 0]);
  const root = new THREE.Group();
  root.add(meshOf(pts));
  const m = measureHeadWidth(root, 1);
  assert.ok(m.sampled < 20000, "该抽样，不是全扫");
  assert.ok(m.width > 1.99, `跨度仍要接近 2，实际 ${m.width}`);
});
