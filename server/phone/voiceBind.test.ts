import assert from "node:assert/strict";
import { test } from "node:test";
import { notAPerson, orderBindClusters, orderForPick, summarizeUnlabeledStrangers } from "./voiceBind";

test("🪪 「这是谁」下拉：没起名的某人N、系统号、带长串号码的广告号不列", () => {
  assert.equal(notAPerson("某人3"), true);
  assert.equal(notAPerson("微信团队"), true);
  assert.equal(notAPerson("某某车险12345678901"), true);
  assert.equal(notAPerson("阿木"), false);
  assert.equal(notAPerson("小周5.16"), false, "备注里的生日不算号码");
});

test("🪪 「这是谁」下拉：有声纹的 → 同群的 → 私聊多的", () => {
  const list = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  const got = orderForPick(list, new Set([4]), new Set([2]), new Map([[5, 30], [1, 3]])).map((p) => p.id);
  assert.deepEqual(got, [4, 2, 5, 1, 3]);
});

test("🪪 陌生高频说话人提醒：只统计 ≥50 句、未认出、且音频还在的簇", () => {
  const mk = (n: number) => ({ members: Array.from({ length: n }, (_, i) => i) });
  const got = summarizeUnlabeledStrangers(
    [mk(85), mk(60), mk(30), mk(70), mk(55)],
    [null, { label: "阿木" }, null, null, null],
    [true, true, true, false, true],
  );
  assert.deepEqual(got, { count: 2, totalUtts: 140, topSize: 85 });
});

test("🪪 「这些声音是谁」先列像某个人的、再列集中在一段时间里的，拖一整天的混合声放最后", () => {
  const h = (n: number) => n * 3600_000;
  const list = [
    { id: "整天混合大簇", size: 240, fromMs: h(10), toMs: h(23), top: 0.18 },
    { id: "下午一段", size: 160, fromMs: h(13), toMs: h(17), top: 0.17 },
    { id: "像某人的小簇", size: 50, fromMs: h(13), toMs: h(16), top: 0.5 },
    { id: "整天混合小簇", size: 60, fromMs: h(1), toMs: h(22), top: 0.1 },
    { id: "像某人但拖得长", size: 30, fromMs: h(9), toMs: h(21), top: 0.31 },
  ];
  assert.deepEqual(orderBindClusters(list).map((x) => x.id), ["像某人的小簇", "像某人但拖得长", "下午一段", "整天混合大簇", "整天混合小簇"]);
});
