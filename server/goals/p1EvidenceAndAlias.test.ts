import assert from "node:assert/strict";
import { test } from "node:test";
import { _setPersonAliasClustersForTest, aliasesForPerson, isSamePersonByAlias } from "../personAliasGraph";
import { namesChatPerson } from "./chatFollowup";
import { evaluateCrossSourceEvidence } from "./evidenceAccumulator";
import { serviceReceiptVerdict } from "./receiptDischarge";

test("🔗 统一人物别名图谱：微信备注 ↔ 群昵称(含emoji) ↔ 别名打通跨会话待办指代", () => {
  _setPersonAliasClustersForTest([
    { label: "林同学-26级", aliases: ["林同学", "🌰", "小林"] },
    { label: "陈工", aliases: ["老陈", "ChenDev"] },
  ]);
  try {
    assert.equal(isSamePersonByAlias("林同学-26级", "🌰"), true);
    assert.equal(isSamePersonByAlias("小林", "林同学"), true);
    assert.ok(aliasesForPerson("林同学").includes("🌰"));

    assert.equal(
      namesChatPerson("微信·林同学-26级", "🌰要求：拍学习照片私发给班委"),
      true,
      "群昵称与私聊备注通过统一别名图谱打通",
    );
    assert.equal(
      namesChatPerson("微信·陈工", "提醒 ChenDev 下午核对接口"),
      true,
    );
    assert.equal(
      namesChatPerson("微信·陈工", "明天去超市买水果"),
      false,
    );
  } finally {
    _setPersonAliasClustersForTest(null);
  }
});

test("🧩 跨渠道待办证据累积器：单弱线索不误消，通知+随身听 2 小时内交叉印证即自动销账", () => {
  const now = Date.parse("2026-12-15T18:00:00+08:00");
  const createdAt = new Date(now - 3 * 3_600_000).toISOString();

  const onlyNotify = serviceReceiptVerdict(
    { id: 1, what: "去驿站取快递", createdAt },
    now,
    [{ atMs: now - 40 * 60_000, sourceLabel: "菜鸟", statement: "您的包裹已到达驿站，取件码 3-2-1048" }],
    [],
  );
  assert.equal(onlyNotify, null, "仅有待取件通知绝不误消");

  const corroborated = serviceReceiptVerdict(
    { id: 1, what: "去驿站取快递", createdAt },
    now,
    [{ atMs: now - 40 * 60_000, sourceLabel: "菜鸟", statement: "您的包裹已到达驿站，取件码 3-2-1048" }],
    [{ atMs: now - 10 * 60_000, text: "行，刚从驿站把快递拿完了，回宿舍吧" }],
  );
  assert.ok(corroborated, "通知+随身听跨渠道交叉印证应自动销账");
  assert.equal(corroborated?.category, "parcel_pickup");
  assert.match(corroborated!.why, /跨渠道交叉印证/);

  const handoff = serviceReceiptVerdict(
    { id: 2, what: "帮室友取快递并送到实验室", createdAt },
    now,
    [{ atMs: now - 40 * 60_000, sourceLabel: "菜鸟", statement: "您的包裹已到达驿站，取件码 3-2-1048" }],
    [{ atMs: now - 10 * 60_000, text: "快递拿完了" }],
  );
  assert.equal(handoff, null, "多步转交任务绝不能因取件提前销账");

  const submitVerdict = evaluateCrossSourceEvidence(
    { id: 3, what: "雨课堂提交课程作业", createdAt },
    now,
    {
      notify: [{ atMs: now - 15 * 60_000, sourceLabel: "微信", statement: "雨课堂：作业提交成功" }],
      audio: [{ atMs: now - 12 * 60_000, text: "总算把雨课堂作业交完了" }],
    },
  );
  assert.ok(submitVerdict);
  assert.equal(submitVerdict?.category, "online_submit");
  assert.ok(submitVerdict!.score >= 1.0);
});
