import assert from "node:assert/strict";
import { test } from "node:test";
import { expandGroupMorphs, MmdMorphWriter, readRuntimeMorphs, type MmdRuntimeMorph } from "./MmdMorphProbe";

const YANG: MmdRuntimeMorph[] = [
  { name: "joy_mouth_1", type: "vertex" },
  { name: "joy_brow1", type: "vertex" },
  { name: "ex_StarEye", type: "vertex" },
  { name: "Joy_A", type: "group", groupOffsets: [{ morphIndex: 0, weight: 1 }, { morphIndex: 1, weight: 1 }, { morphIndex: 2, weight: 1 }] },
  { name: "笑い", type: "vertex" },
  { name: "寄り目", type: "bone" },
  { name: "半笑い", type: "group", groupOffsets: [{ morphIndex: 4, weight: 0.5 }, { morphIndex: 5, weight: 1 }] },
];

function meshRoot(names: string[]) {
  const influences = new Array(names.length).fill(0);
  const dict = Object.fromEntries(names.map((n, i) => [n, i]));
  return {
    influences, dict,
    root: { traverse(fn: (node: unknown) => void) { fn({ morphTargetDictionary: dict, morphTargetInfluences: influences }); } },
  };
}

test("组表情展开成真正会改网格的叶子", () => {
  const expansion = expandGroupMorphs(YANG);
  assert.deepEqual(expansion.get("Joy_A"),
    [{ name: "joy_mouth_1", factor: 1 }, { name: "joy_brow1", factor: 1 }, { name: "ex_StarEye", factor: 1 }]);
  assert.deepEqual(expansion.get("半笑い"), [{ name: "笑い", factor: 0.5 }]);
  assert.equal(expansion.has("笑い"), false, "顶点 morph 不需要展开");
});

test("组套组会连乘系数，成环也不许把自己转死", () => {
  const nested: MmdRuntimeMorph[] = [
    { name: "leaf", type: "vertex" },
    { name: "inner", type: "group", groupOffsets: [{ morphIndex: 0, weight: 0.5 }] },
    { name: "outer", type: "group", groupOffsets: [{ morphIndex: 1, weight: 0.4 }] },
    { name: "loopA", type: "group", groupOffsets: [{ morphIndex: 4, weight: 1 }, { morphIndex: 0, weight: 1 }] },
    { name: "loopB", type: "group", groupOffsets: [{ morphIndex: 3, weight: 1 }] },
  ];
  const expansion = expandGroupMorphs(nested);
  assert.deepEqual(expansion.get("outer"), [{ name: "leaf", factor: 0.2 }]);
  assert.deepEqual(expansion.get("loopA"), [{ name: "leaf", factor: 1 }], "成环时要停下并保住已走到的叶子");
});

test("写组表情等于写它的所有叶子", () => {
  const { root, influences, dict } = meshRoot(["joy_mouth_1", "joy_brow1", "ex_StarEye", "Joy_A", "笑い", "寄り目", "半笑い"]);
  const writer = new MmdMorphWriter(root, expandGroupMorphs(YANG));
  writer.add("Joy_A", 0.8);
  writer.flush();
  assert.equal(influences[dict["joy_mouth_1"]!], 0.8);
  assert.equal(influences[dict["joy_brow1"]!], 0.8);
  assert.equal(influences[dict["Joy_A"]!], 0, "组自己不该被写——loader 早就展开完了，写它没用");
});

test("同一个叶子被两路写到要累加，不是后写的赢", () => {
  const { root, influences, dict } = meshRoot(["笑い", "半笑い", "joy_mouth_1", "joy_brow1", "ex_StarEye", "Joy_A", "寄り目"]);
  const writer = new MmdMorphWriter(root, expandGroupMorphs(YANG));
  writer.add("笑い", 0.3);
  writer.add("半笑い", 0.4);
  writer.flush();
  assert.ok(Math.abs(influences[dict["笑い"]!]! - 0.5) < 1e-6, `累加后应为 0.5，实为 ${influences[dict["笑い"]!]}`);
});

test("上一帧写过、这一帧不再需要的会自动归零", () => {
  const { root, influences, dict } = meshRoot(["笑い", "怒り"]);
  const writer = new MmdMorphWriter(root);
  writer.add("笑い", 1); writer.flush();
  assert.equal(influences[dict["笑い"]!], 1);
  writer.add("怒り", 1); writer.flush();
  assert.equal(influences[dict["笑い"]!], 0, "换情绪时上一张脸必须自己退干净");
  writer.clear();
  assert.equal(influences[dict["怒り"]!], 0);
});

test("写值永远夹在 0~1，累加溢出也不例外", () => {
  const { root, influences, dict } = meshRoot(["笑い"]);
  const writer = new MmdMorphWriter(root);
  writer.add("笑い", 0.9); writer.add("笑い", 0.9); writer.flush();
  assert.equal(influences[dict["笑い"]!], 1);
});

test("模型没挂 mmdMorphs 时按无组表情处理，不抛错", () => {
  const root = { traverse(fn: (node: unknown) => void) { fn({ userData: {} }); } };
  assert.deepEqual(readRuntimeMorphs(root), []);
  assert.equal(expandGroupMorphs([]).size, 0);
});

function uvRoot() {
  const names = ["出2", "star", "heart", "笑い"];
  const dict = Object.fromEntries(names.map((n, i) => [n, i]));
  const influences = [0, 0, 0, 0];
  const uv = new Float32Array([0, 0, 0.1, 0, 0, 0.1, 0.1, 0.1]);
  const zero = () => ({ array: new Float32Array(8), count: 4 });
  const starOff = { array: new Float32Array([0.5, 0, 0.5, 0, 0.5, 0, 0.5, 0]), count: 4 };
  const heartOff = { array: new Float32Array([0, 0.5, 0, 0.5, 0, 0.5, 0, 0.5]), count: 4 };
  const geometry = {
    attributes: { uv: { array: uv, count: 4, needsUpdate: false } },
    morphAttributes: { uv: [zero(), starOff, heartOff, zero()] },
  };
  const node = { morphTargetDictionary: dict, morphTargetInfluences: influences, geometry };
  return { node, uv, influences, root: { traverse(fn: (n: unknown) => void) { fn(node); } } };
}

test("UV morph 会被真的画上去——three 自己不管这个通道", () => {
  const { uv, root } = uvRoot();
  const writer = new MmdMorphWriter(root);
  assert.equal(writer.uvTargets, 2, "带偏移的 UV morph 没认出来");

  writer.add("star", 1); writer.flush();
  assert.deepEqual([...uv.slice(0, 2)], [0.5, 0], "star 没有把 uv 滑过去");

  writer.add("heart", 1); writer.flush();
  assert.deepEqual([...uv.slice(0, 2)], [0, 0.5], "换成 heart 之后还停在 star 的位置");

  writer.flush();
  assert.deepEqual([...uv.slice(0, 2)], [0, 0], "撤掉之后 uv 没回到原位");
});

test("同一片 quad 的两个符号必须能分开——这正是团子的病灶", () => {
  const a = uvRoot(), b = uvRoot();
  new MmdMorphWriter(a.root).add("star", 1);
  const wa = new MmdMorphWriter(a.root); wa.add("star", 1); wa.flush();
  const wb = new MmdMorphWriter(b.root); wb.add("heart", 1); wb.flush();
  assert.notDeepEqual([...a.uv], [...b.uv], "星目和はぁと渲染成了同一个东西");
});

test("UV morph 是全有或全无：滑到一半采样到的是两格图案中间的垃圾", () => {
  const { uv, root } = uvRoot();
  const writer = new MmdMorphWriter(root);
  writer.add("star", 0.3); writer.flush();
  assert.deepEqual([...uv.slice(0, 2)], [0, 0], "0.3 的权重把 uv 滑到了两格中间");
  writer.add("star", 0.8); writer.flush();
  assert.deepEqual([...uv.slice(0, 2)], [0.5, 0], "过了门限就该整格滑过去");
});

test("没有 UV morph 的模型完全不受影响", () => {
  const { influences, dict, root } = meshRoot(["まばたき", "笑い"]);
  const writer = new MmdMorphWriter(root);
  assert.equal(writer.uvTargets, 0);
  writer.add("笑い", 0.6); writer.flush();
  assert.equal(influences[dict["笑い"]!], 0.6, "顶点 morph 这条路被 UV 逻辑影响了");
});
