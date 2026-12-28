import assert from "node:assert/strict";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import {
  collectFinanceLogisticsDigest,
  queryFinanceLogisticsContext,
  renderFinanceLogisticsMarkdown,
} from "./financeLogisticsDigest";

test("💳📦 邮件×微信×快递月度财务与物流收口：分类归集、脱敏、Markdown 导出、对话召回与隐私保护", () => {
  setPrivacy(false);
  const startMs = Date.parse("2026-12-01T00:00:00+08:00");
  const endMs = Date.parse("2026-12-26T23:59:59+08:00");
  const t1 = Date.parse("2026-12-10T10:00:00+08:00");
  const t2 = Date.parse("2026-12-18T14:20:00+08:00");
  const t3 = Date.parse("2026-12-22T09:00:00+08:00");

  const deps = {
    mailItems: [
      {
        from: "课题组秘书 <lab@example.edu>",
        subject: "11月科研项目劳务补贴发放明细",
        preview: "本月通过学校发放科研劳务补贴 800元，请核对银行卡 6222021234567890123",
        at: t1,
      },
      {
        from: "游戏商店 <receipt@store.example>",
        subject: "您的消费收据 #9981",
        preview: "感谢购买，本次订单支付成功 ¥128.00",
        at: t2,
      },
      {
        from: "某平台官方 <notice@platform.example>",
        subject: "服务协议更新通知",
        preview: "我们正在更新服务协议与仲裁争议条款",
        at: t3,
      },
    ],
    emailObserved: [],
    chatObserved: [
      {
        fromMs: t2 + 3600_000,
        sourceLabel: "微信·课题组群",
        statement: "大家把本月差旅报销发票周五前发给财务助理，下周统一打款",
      },
    ],
    parcels: [
      {
        id: "p1",
        carrier: "顺丰",
        itemSummary: "机械键盘键帽",
        pickupCode: "3-2-1048",
        station: "南门驿站",
        status: "ready_for_pickup" as const,
        origins: ["notify" as const],
        lastNote: "已到站",
        createdAt: t2,
        updatedAt: t3,
        arrivedAt: t3,
      },
      {
        id: "p2",
        carrier: "京东物流",
        itemSummary: "数据线",
        status: "picked_up" as const,
        origins: ["notify" as const],
        lastNote: "已签收",
        createdAt: t1,
        updatedAt: t2,
        pickedUpAt: t2,
      },
    ],
  };

  const digest = collectFinanceLogisticsDigest(startMs, endMs, deps);
  assert.equal(digest.hasAny, true);
  assert.equal(digest.stipends.length, 2);
  assert.equal(digest.stipends.find((x) => x.title.includes("劳务补贴"))?.amount, "800元");
  assert.equal(digest.receipts.length, 1);
  assert.equal(digest.receipts[0].amount, "¥128.00");
  assert.equal(digest.notices.length, 1);
  assert.equal(digest.parcels.ready, 1);
  assert.equal(digest.parcels.pickedUp, 1);
  assert.match(digest.summaryLine, /补贴\/报销线索 2 条/);
  assert.match(digest.summaryLine, /消费收据\/账单 1 笔/);
  assert.match(digest.summaryLine, /快递 待取 1\/已签收 1/);

  const md = renderFinanceLogisticsMarkdown(digest).join("\n");
  assert.match(md, /## 财务、补贴与物流收口/);
  assert.match(md, /11月科研项目劳务补贴发放明细/);
  assert.match(md, /机械键盘键帽/);
  assert.doesNotMatch(md, /6222021234567890123/);

  const ctx = queryFinanceLogisticsContext("帮我汇总一下这个月的补贴、账单和快递", endMs, deps);
  assert.match(ctx, /跨源账单 \/ 补贴 \/ 物流收口/);
  assert.match(ctx, /800元/);
  assert.match(ctx, /¥128\.00/);
  assert.match(ctx, /3-2-1048/);

  assert.equal(queryFinanceLogisticsContext("今天晚饭吃什么好", endMs, deps), "");

  const privDigest = collectFinanceLogisticsDigest(startMs, endMs, { ...deps, privacy: true });
  assert.equal(privDigest.hasAny, false);
  assert.equal(queryFinanceLogisticsContext("这个月补贴汇总", endMs, { ...deps, privacy: true }), "");
});
