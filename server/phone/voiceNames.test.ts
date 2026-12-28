import assert from "node:assert/strict";
import { test } from "node:test";
import type { Piece } from "../screenrec/logic";
import { type Candidate, clusterVoices, labelPieces, nameClusters, namesSummary } from "./voiceNames";

const around = (k: number, jitter: number, d = 8): number[] => Array.from({ length: d }, (_, i) => (i === k ? 1 : 0) + ((i * 7 + Math.round(jitter * 100)) % 5) * 0.02);

test("🪪 攒簇：同一个声音进同一簇、不像的另开一簇", () => {
  const vecs = [around(0, 1), around(1, 1), around(0, 2), around(1, 3), around(0, 4)];
  const cl = clusterVoices(vecs);
  assert.equal(cl.length, 2);
  assert.deepEqual(cl.map((c) => c.members.length).sort(), [2, 3]);
});

const cand = (id: number, label: string, k: number, groups: string[] = [], owner = false): Candidate =>
  ({ id, label, vecs: [Array.from({ length: 8 }, (_, i) => (i === k ? 1 : 0))], groups, ...(owner ? { owner } : {}) });
const cluster = (n: number, k: number, s: number, d = 8) => {
  const c = new Array<number>(d).fill(0);
  c[k] = s; c[d - 1] = Math.sqrt(1 - s * s);
  return { members: Array.from({ length: n }, (_, i) => i), centroid: c };
};

test("🪪 起名：够像且甩开第二名才认；太小的簇不认", () => {
  const cands = [cand(0, "主人", 0, [], true), cand(1, "阿木", 1, ["群甲"]), cand(2, "小周", 2, ["群甲"]), cand(3, "老王", 3, ["群乙"])];
  const names = nameClusters([cluster(40, 1, 0.3), cluster(40, 2, 0.12), cluster(10, 3, 0.5), cluster(40, 0, 0.3)], cands);
  assert.equal(names[0]?.label, "阿木");
  assert.equal(names[0]?.how, "all");
  assert.equal(names[1]?.label, undefined, "0.12 不够（跟所有人比要 0.2；同群要 0.15）");
  assert.equal(names[2], null, "不到 30 句的簇不认");
  assert.equal(names[3]?.owner, true, "像他自己的簇算他");
});

test("🪪 起名：认下一个人以后，剩下的簇只跟他那个群里的人比（门槛低一点），群外的人抢不走", () => {
  const cands = [cand(0, "主人", 0, [], true), cand(1, "阿木", 1, ["群甲"]), cand(2, "小周", 2, ["群甲"]), cand(3, "老王", 3, ["群乙"])];
  const names = nameClusters([cluster(40, 1, 0.3), cluster(40, 2, 0.17), cluster(40, 3, 0.17)], cands);
  assert.equal(names[1]?.label, "小周");
  assert.equal(names[1]?.how, "group");
  assert.equal(names[2], null, "老王不在阿木的群里，0.17 不够跟所有人比的门槛");
  assert.deepEqual(nameClusters([cluster(40, 2, 0.17)], cands), [null]);
});

test("🪪 标句子：认出是他 → 当他说的；认出别人 → 声音像谁；认不出的原样", () => {
  const w: Piece[] = [{ atMs: 1, text: "a", event: "" }, { atMs: 2, text: "b", event: "" }, { atMs: 3, text: "c", event: "" }];
  const names = new Map([[1, { label: "主人", owner: true, score: 1, how: "all" as const, single: true }], [2, { label: "阿木", owner: false, score: 0.3, how: "group" as const }]]);
  const got = labelPieces(w, names);
  assert.equal(got[0].self, true);
  assert.equal(got[1].who, "阿木");
  assert.equal(got[1].self, undefined);
  assert.deepEqual(got[2], w[2]);
  assert.equal(namesSummary(names), "主人 1 句、阿木 1 句");
});

test("🪪 他点过名的手机声纹先比、门槛高；只有一个人点过名也能认", async () => {
  const { PHONE_TOP } = await import("./voiceNames");
  const me = { ...cand(0, "主人", 0, [], true), phone: [Array.from({ length: 8 }, (_, i) => (i === 4 ? 1 : 0))] };
  const cands = [me, cand(1, "阿木", 1, ["群甲"]), cand(2, "小周", 2, ["群甲"])];
  const withC = (c: ReturnType<typeof cluster>) => ({ ...c, centered: c.centroid });
  const names = nameClusters([withC(cluster(40, 4, PHONE_TOP + 0.05)), withC(cluster(40, 4, PHONE_TOP - 0.1)), cluster(40, 4, 0.99)], cands);
  assert.equal(names[0]?.how, "phone");
  assert.equal(names[0]?.owner, true);
  assert.equal(names[1], null, "不够像就不认（同一台手机录的声音跟谁都有点像）");
  assert.equal(names[2]?.how === "phone", false, "没减过背景的簇心不拿来跟手机声纹比");
});

test("🪪 靠微信语音条认的一个人只认一簇：留大的那簇", () => {
  const cands = [cand(0, "主人", 0, [], true), cand(1, "阿木", 1, ["群甲"]), cand(2, "小周", 2, ["群甲"])];
  const names = nameClusters([cluster(40, 1, 0.3), cluster(200, 1, 0.25)], cands);
  assert.equal(names[0], null, "小的那簇让出来（多半是在场、没发过语音条的人）");
  assert.equal(names[1]?.label, "阿木");
});

test("🪪 他点过「杂音」的那种簇：认成杂音，不起名", () => {
  const noise: Candidate = { id: -1, label: "杂音", vecs: [], phone: [Array.from({ length: 8 }, (_, i) => (i === 5 ? 1 : 0))], groups: [], noise: true };
  const cands = [cand(0, "主人", 0, [], true), cand(1, "阿木", 1, ["群甲"]), noise];
  const c = cluster(40, 5, 0.9);
  const names = nameClusters([{ ...c, centered: c.centroid }], cands);
  assert.equal(names[0]?.noise, true);
  assert.equal(labelPieces([{ atMs: 1, text: "嗡", event: "" }], new Map()).length, 1);
});

test("🪪 整簇像他、单句认不出的：只标「像他」，不算他说的（2026-11-09 混了同学的一大簇被当成他）", () => {
  const w: Piece[] = [{ atMs: 1, text: "周三把数据弄好", event: "" }, { atMs: 2, text: "嗯", event: "" }];
  const names = new Map([[1, { label: "主人", owner: true, score: 0.74, how: "phone" as const }], [2, { label: "主人", owner: true, score: 1, how: "all" as const, single: true }]]);
  const got = labelPieces(w, names);
  assert.equal(got[0].self, undefined);
  assert.equal(got[0].likeSelf, true);
  assert.equal(got[1].self, true);
  assert.equal(namesSummary(names), "整簇像主人（不算他说的） 1 句、主人 1 句");
});

test("🪪 手机簇防误认：近场声纹明显偏向另一位（或杂音分紧咬第一名）时，缺席者的手机簇不抢名", () => {
  const me: Candidate = { ...cand(0, "主人", 0, [], true), phone: [Array.from({ length: 8 }, (_, i) => (i === 4 ? 1 : 0))] };
  const absentA: Candidate = { ...cand(1, "阿木", 1, ["群甲"]), phone: [Array.from({ length: 8 }, (_, i) => (i === 5 ? 1 : 0))] };
  const absentB: Candidate = { ...cand(2, "小周", 2, ["群甲"]), phone: [Array.from({ length: 8 }, (_, i) => (i === 6 ? 1 : 0))] };
  const noise: Candidate = { id: -1, label: "杂音", vecs: [], phone: [Array.from({ length: 8 }, (_, i) => (i === 7 ? 1 : 0))], groups: [], noise: true };
  const cands = [me, absentA, absentB, noise];

  const c1 = {
    members: Array.from({ length: 50 }, (_, i) => i),
    centroid: [0.30, 0.10, 0, 0, 0, 0, 0, Math.sqrt(1 - 0.09 - 0.01)],
    centered: [0, 0, 0, 0, 0, 0.75, 0, Math.sqrt(1 - 0.75 * 0.75)],
  };
  const c2 = {
    members: Array.from({ length: 40 }, (_, i) => i),
    centroid: [0.05, 0, 0, 0, 0, 0, 0, Math.sqrt(1 - 0.05 * 0.05)],
    centered: [0, 0, 0, 0, 0, 0, 0.75, 0.62],
  };
  const c3 = {
    members: Array.from({ length: 42 }, (_, i) => i),
    centroid: [0.06, 0, -0.01, Math.sqrt(1 - 0.06 * 0.06 - 0.01 * 0.01), 0, 0, 0, 0],
    centered: [0, 0, 0, Math.sqrt(1 - 0.55 * 0.55), 0, 0, 0.55, 0],
  };
  const names = nameClusters([c1, c2, c3], cands);
  assert.equal(names[0]?.label, "主人", "不被缺席者的手机簇抢名，近场声纹占优的人胜出");
  assert.equal(names[0]?.how, "all");
  assert.equal(names[1], null, "杂音高分紧咬时不硬套真人名字");
  assert.equal(names[2], null, "有近场声纹的人自身近场分接近0或为负时，不许手机簇硬认");
});

test("🪪 微信中样本（8~14 段 lowClips）分级启用：全名单要 0.26、同群要 0.20，避免虚声纹乱抢名", () => {
  const me = cand(0, "主人", 0, [], true);
  const strong = cand(1, "阿木", 1, ["群甲"]);
  const mid: Candidate = { ...cand(2, "小林", 2, ["群甲"]), lowClips: true };
  const cands = [me, strong, mid];

  assert.deepEqual(nameClusters([cluster(40, 2, 0.22)], cands), [null]);
  const hitAll = nameClusters([cluster(40, 2, 0.28)], cands);
  assert.equal(hitAll[0]?.label, "小林");
  assert.equal(hitAll[0]?.how, "all");
  const grpMiss = nameClusters([cluster(40, 1, 0.30), cluster(40, 2, 0.18)], cands);
  assert.equal(grpMiss[1], null);
  const grpHit = nameClusters([cluster(40, 1, 0.30), cluster(40, 2, 0.21)], cands);
  assert.equal(grpHit[1]?.label, "小林");
  assert.equal(grpHit[1]?.how, "group");
});

test("🪪 手机簇纯点名熟人（无近场声纹）不被 0.15 弱偶然分误杀；有近场声纹者领先差 0.04 仍被拦截", () => {
  const me = cand(0, "主人", 0, [], true);
  const weakOther = cand(1, "阿木", 1, ["群甲"]);
  const phoneOnly: Candidate = { id: 2, label: "小周", vecs: [], phone: [Array.from({ length: 8 }, (_, i) => (i === 5 ? 1 : 0))], groups: [] };
  const hasVec: Candidate = { ...cand(3, "老陈", 3, []), phone: [Array.from({ length: 8 }, (_, i) => (i === 6 ? 1 : 0))] };
  const cands = [me, weakOther, phoneOnly, hasVec];

  const cPhoneOnly = {
    members: Array.from({ length: 45 }, (_, i) => i),
    centroid: [0.05, 0.15, 0, 0, 0, 0, 0, Math.sqrt(1 - 0.05 ** 2 - 0.15 ** 2)],
    centered: [0, 0, 0, 0, 0, 0.65, 0, Math.sqrt(1 - 0.65 ** 2)],
  };
  const cConflict = {
    members: Array.from({ length: 45 }, (_, i) => i),
    centroid: [0.20, 0, 0, 0.16, 0, 0, 0, Math.sqrt(1 - 0.20 ** 2 - 0.16 ** 2)],
    centered: [0, 0, 0, 0, 0, 0, 0.72, Math.sqrt(1 - 0.72 ** 2)],
  };
  const names = nameClusters([cPhoneOnly, cConflict], cands);
  assert.equal(names[0]?.label, "小周", "无近场声纹的纯手机点名熟人不被弱偶然近场分误杀");
  assert.equal(names[0]?.how, "phone");
  assert.notEqual(names[1]?.label, "老陈", "有近场声纹者被近场第一名领先 ≥0.03 时不许手机簇强认");
});
