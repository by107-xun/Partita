import assert from "node:assert/strict";
import { test } from "node:test";
import { MERGE_AT, MIN_CLUSTER_SEC, agglomerate, alternation, recluster } from "./recluster";

const person = (dir: number, jitter: number) => {
  const v = new Array(16).fill(0);
  v[dir] = 1;
  v[(dir + 1) % 16] = jitter;
  return v;
};
const seg = (from: number, to: number, vp: number[] | null) => ({ from, to, voiceprint: vp });

test("★ 两个人 → 两簇", () => {
  const vs = [person(0, .1), person(0, .2), person(8, .1), person(8, .15)];
  assert.equal(new Set(agglomerate(vs, 0.5)).size, 2);
});

test("★★ 平均连接，不是单连接 —— 单连接会顺着链把不相干的并起来", () => {
  const a = person(0, 0), b = person(0, .9), c = person(1, 0);
  const lab = agglomerate([a, b, c], 0.75);
  assert.ok(new Set(lab).size >= 2, "不许串成一个");
});

test("★★★ 太短的段不参与聚类，也【不硬塞】——标不知道", () => {
  const r = recluster([
    seg(0, 5, person(0, .1)), seg(5, 10, person(0, .2)),
    seg(10, 10.5, person(8, .1)),
    seg(11, 16, person(8, .1)),
  ]);
  assert.equal(r.speakers[2], "", "★ 拿不准就说不知道 —— 硬分等于拿噪声当答案");
  assert.equal(r.used, 3);
  assert.equal(r.total, 4);
});

test("没有声纹的段同样标不知道", () => {
  const r = recluster([seg(0, 5, null), seg(5, 10, person(0, .1)), seg(10, 15, person(0, .2))]);
  assert.equal(r.speakers[0], "");
});

test("★ 两个数都是从「信号稳不稳」来的，不是从「我知道有几个人」来的", () => {
  assert.equal(MIN_CLUSTER_SEC, 2.0);
  assert.equal(MERGE_AT, 0.30);
});

test("★★ 交替次数：分开了 vs 全并成一坨，簇数一样但不是一回事", () => {
  const talk = alternation(["spk0", "spk1", "spk0", "spk1", "spk0", "spk1"]);
  assert.equal(talk.flips, 5);
  assert.equal(talk.longestRun, 1);
  const blob = alternation(["spk0", "spk0", "spk0", "spk0", "spk0", "spk1"]);
  assert.equal(blob.flips, 1);
  assert.equal(blob.longestRun, 5);
});

test("不知道的那些不参与交替统计 —— 否则会伪造出一堆切换", () => {
  assert.equal(alternation(["spk0", "", "spk0", "", "spk0"]).flips, 0);
});
