import assert from "node:assert/strict";
import test from "node:test";
import { receiptDischargeBubble, serviceReceiptVerdict } from "./receiptDischarge";

test("🧾 客观服务回执销账：物流签收通知 + 驿站取件播报自动核销，不误伤待取提醒与代人转交任务", () => {
  const createdAt = "2026-12-14T16:00:00.000Z";
  const dueAt = "2026-12-15T01:00:00.000Z";
  const now = Date.parse("2026-12-15T03:08:00.000Z");

  const pendingOnly = serviceReceiptVerdict(
    { id: 1, what: "去拿自己的快递", createdAt, dueAt },
    now,
    [
      { atMs: Date.parse("2026-12-14T17:12:00+08:00"), sourceLabel: "菜鸟", statement: "菜鸟的通知：包裹待取通知：您今日还有5个包裹待取" },
      { atMs: Date.parse("2026-12-14T16:36:00+08:00"), sourceLabel: "小V建议", statement: "小V建议的通知：您的快递已滞留超过24小时，请尽快取件" },
    ],
    [],
  );
  assert.equal(pendingOnly, null, "待取和滞留提醒绝不能当成已取件");

  const both = serviceReceiptVerdict(
    { id: 2, what: "去拿自己的快递", createdAt, dueAt },
    now,
    [
      { atMs: Date.parse("2026-12-15T11:01:00+08:00"), sourceLabel: "菜鸟", statement: "菜鸟的通知：📦签收通知：您签收了3个包裹对吗？" },
    ],
    [
      { atMs: Date.parse("2026-12-15T10:58:30+08:00"), text: "取件成功剩余两个包裹请放置包裹" },
    ],
  );
  assert.ok(both);
  assert.equal(both!.category, "parcel_pickup");
  assert.match(both!.why, /手机通知/);
  assert.match(both!.why, /随身听播报/);
  assert.match(receiptDischargeBubble("去拿自己的快递", both!.summary), /一天内能恢复/);

  const handoff = serviceReceiptVerdict(
    { id: 3, what: "帮小周取快递并送到办公室", createdAt, dueAt },
    now,
    [{ atMs: Date.parse("2026-12-15T11:01:00+08:00"), sourceLabel: "菜鸟", statement: "菜鸟的通知：签收通知：您签收了1个包裹" }],
    [{ atMs: Date.parse("2026-12-15T10:58:30+08:00"), text: "取件成功" }],
  );
  assert.equal(handoff, null, "帮别人取且需送达的多步任务不得仅凭取件回执提前销账");

  const stale = serviceReceiptVerdict(
    { id: 4, what: "去拿自己的快递", createdAt: "2026-12-15T03:05:00.000Z", dueAt },
    now,
    [{ atMs: Date.parse("2026-12-15T10:50:00+08:00"), sourceLabel: "菜鸟", statement: "菜鸟的通知：签收通知：您签收了3个包裹" }],
    [],
  );
  assert.equal(stale, null, "建单时间早于通知才算数，建单前 5 分钟以外的旧通知不误消");

  const util = serviceReceiptVerdict(
    { id: 5, what: "记得充话费", createdAt },
    now,
    [{ atMs: now - 10 * 60_000, sourceLabel: "信息", statement: "信息的通知：您的话费充值成功，已到账100元" }],
  );
  assert.ok(util && util.category === "utility_pay");

  const send = serviceReceiptVerdict(
    { id: 6, what: "下午去寄快递", createdAt },
    now,
    [{ atMs: now - 10 * 60_000, sourceLabel: "顺丰", statement: "顺丰的通知：您的快件已揽收，正在发往分拨中心" }],
  );
  assert.ok(send && send.category === "parcel_send");
});
