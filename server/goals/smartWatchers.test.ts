import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  _setSmartWatchersFileForTest,
  activeSmartWatchers,
  addSmartWatcher,
  compute12306SaleOpenMs,
  discoverProactiveTicketCues,
  evaluateStockCondition,
  extractPriceFromHtml,
  extractPriceFromSearchHits,
  isMarketOpenNow,
  isSafePublicProductUrl,
  listSmartWatchers,
  matchTicketFulfillmentEvidence,
  parsePriceDropWatchRequest,
  parseStockWatchRequest,
  parseTicketSaleWatchRequest,
  smartWatchersTick,
  tryHandleSmartWatcherChat,
} from "./smartWatchers";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-smart-watch-test-"));
  _setSmartWatchersFileForTest(path.join(tmpDir, "smart-watchers.json"));
});

afterEach(() => {
  _setSmartWatchersFileForTest(null);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
});

test("parseStockWatchRequest: 解析 A股/港股/美股涨跌幅与价格阈值，并校验触发逻辑", () => {
  const s1 = parseStockWatchRequest("帮我盯一下茅台涨超3.5%");
  assert.ok(s1);
  assert.equal(s1.rule.symbol, "sh600519");
  assert.equal(s1.rule.metric, "change_pct");
  assert.equal(s1.rule.comparator, "gte");
  assert.equal(s1.rule.threshold, 3.5);
  assert.equal(evaluateStockCondition(s1.rule, { symbol: "sh600519", name: "贵州茅台", price: 1620, prevClose: 1560, changePct: 3.85 }).triggered, true);
  assert.equal(evaluateStockCondition(s1.rule, { symbol: "sh600519", name: "贵州茅台", price: 1580, prevClose: 1560, changePct: 1.28 }).triggered, false);

  const s2 = parseStockWatchRequest("盯一下腾讯跌破380元");
  assert.ok(s2);
  assert.equal(s2.rule.symbol, "hk00700");
  assert.equal(s2.rule.metric, "price");
  assert.equal(s2.rule.comparator, "lte");
  assert.equal(s2.rule.threshold, 380);

  const s3 = parseStockWatchRequest("帮我盯一下 NVDA 股票涨幅");
  assert.ok(s3);
  assert.equal(s3.rule.symbol, "usNVDA");
  assert.equal(s3.rule.metric, "change_pct");
  assert.equal(s3.rule.threshold, 3);

  assert.equal(isMarketOpenNow("cn", Date.parse("2026-01-12T10:30:00+08:00")), true);
  assert.equal(isMarketOpenNow("cn", Date.parse("2026-01-11T10:30:00+08:00")), false);
  assert.equal(isMarketOpenNow("hk", Date.parse("2026-01-12T15:30:00+08:00")), true);
  assert.equal(isMarketOpenNow("us", Date.parse("2026-01-12T22:30:00+08:00")), true);
  assert.equal(isMarketOpenNow("us", Date.parse("2026-01-11T22:30:00+08:00")), false);
});

test("parseTicketSaleWatchRequest & 12306 预售规则: 24号放假回家自动倒推 15 天放票日", () => {
  const now = Date.parse("2026-01-05T10:00:00+08:00");
  const parsed = parseTicketSaleWatchRequest("帮我盯一下24号及以后回家的车票", now);
  assert.ok(parsed);
  assert.equal(parsed.rule.category, "train_12306");
  assert.equal(parsed.rule.travelDateIso, "2026-01-24");
  assert.equal(parsed.rule.flexibleAfter, true);
  const pre = compute12306SaleOpenMs(parsed.rule.travelDateMs!);
  assert.match(pre.saleOpenLabel, /1月10日 08:00/);
});

test("放假无感自动预推车票盯守 → 开售提醒 → 买到票/日历出现车次后自动取消购票盯守", async () => {
  const jan09Night = Date.parse("2026-01-09T20:00:00+08:00");
  const notified: string[] = [];

  const r1 = await smartWatchersTick({
    now: jan09Night,
    facts: ["学校 1月24日放假回家"],
    notify: (msg) => { notified.push(msg); return true; },
  });
  assert.equal(r1.autoCreated, 1);
  assert.equal(activeSmartWatchers().length, 1);
  assert.equal(activeSmartWatchers()[0].ticket?.autoCreated, true);
  assert.ok(notified.some((m) => m.includes("明天放票提醒")));

  const jan10Morning = Date.parse("2026-01-10T08:05:00+08:00");
  const r2 = await smartWatchersTick({
    now: jan10Morning,
    observedLines: [
      { at: jan10Morning - 1000, text: "【铁路12306】购票成功，订单号E123456789，1月25日 G1234次 05车08A", source: "手机短信" },
    ],
    notify: (msg) => { notified.push(msg); return true; },
  });
  assert.equal(r2.autoFulfilled, 1);
  assert.equal(activeSmartWatchers().length, 0);
  const all = listSmartWatchers();
  assert.equal(all[0].state, "fulfilled");
  assert.equal(all[0].ticket?.confirmedTrip?.carrierCode, "G1234");
  assert.ok(notified.some((m) => m.includes("已自动取消") && m.includes("G1234")));
});

test("日历已有返乡车次也能自动销盯，且普通口头买好票对话也可直接销盯", () => {
  const now = Date.parse("2026-01-10T09:00:00+08:00");
  const parsed = parseTicketSaleWatchRequest("帮我盯一下1月24日及以后回家的车票", now)!;
  const { watcher } = addSmartWatcher({ kind: "ticket_sale", title: parsed.title, rawText: "盯车票", ticket: parsed.rule, now });

  const calHit = matchTicketFulfillmentEvidence(
    watcher,
    [],
    [{ title: "G2026 返乡高铁", start: Date.parse("2026-01-25T10:30:00+08:00") }],
  );
  assert.ok(calHit);
  assert.equal(calHit.carrierCode, "G2026");

  const chatLine = tryHandleSmartWatcherChat("我24号回家的车票买好了", now + 60_000);
  assert.ok(chatLine && chatLine.includes("自动取消了购票盯守"));
  assert.equal(activeSmartWatchers().length, 0);
});

test("股票行情 Tick 真实解析腾讯行情格式并按阈值触发提醒", async () => {
  const now = Date.parse("2026-01-12T10:15:00+08:00");
  const s = parseStockWatchRequest("帮我盯一下茅台涨超3%")!;
  addSmartWatcher({ kind: "stock", title: s.title, rawText: "盯茅台", stock: s.rule, now });

  const fields = new Array(40).fill("0");
  fields[1] = "贵州茅台";
  fields[3] = "1620.00";
  fields[4] = "1560.00";
  fields[32] = "3.85";
  const fakePayload = `v_sh600519="${fields.join("~")}";`;
  const mockFetch = (async () => new Response(Buffer.from(fakePayload, "utf8"), { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } })) as unknown as typeof fetch;

  const alerts: string[] = [];
  const res = await smartWatchersTick({
    now,
    fetchImpl: mockFetch,
    notify: (m) => { alerts.push(m); return true; },
  });
  assert.equal(res.alertsFired, 1);
  assert.ok(alerts[0].includes("贵州茅台") && alerts[0].includes("3.85%"));

  assert.equal(discoverProactiveTicketCues(["1月1日放假已经回来了"], now).length, 0);
});

test("price_drop: 商品降价解析、SSRF防私网、HTML结构化价格提取（遇验证码不绕过）、比价滤配件与买后自动销盯", async () => {
  const now = Date.parse("2026-01-12T12:00:00+08:00");
  assert.equal(isSafePublicProductUrl("https://shop.example.com/item/123"), true);
  assert.equal(isSafePublicProductUrl("http://127.0.0.1:8080/admin"), false);
  assert.equal(isSafePublicProductUrl("http://192.168.1.1/"), false);

  const p1 = parsePriceDropWatchRequest("帮我盯一下降噪耳机降到1800以下");
  assert.ok(p1);
  assert.equal(p1.rule.productName, "降噪耳机");
  assert.equal(p1.rule.targetPrice, 1800);
  assert.equal(parsePriceDropWatchRequest("帮我盯一下茅台跌破1500"), null);

  assert.equal(extractPriceFromHtml('<script type="application/ld+json">{"@type":"Offer","price":"1699.00"}</script>', 1800), 1699);
  assert.equal(extractPriceFromHtml("<div>请完成人机验证 / captcha</div><span class='price'>1500</span>", 1800), null);

  const hit = extractPriceFromSearchHits(
    [
      { title: "降噪耳机 保护壳钢化膜", snippet: "保护壳到手价 29 元", site: "某站" },
      { title: "降噪耳机 降噪耳机大促", snippet: "百亿补贴到手价 1699 元", site: "好价榜" },
    ],
    "降噪耳机",
    1800,
  );
  assert.ok(hit);
  assert.equal(hit.price, 1699);

  addSmartWatcher({ kind: "price_drop", title: p1.title, rawText: "盯降噪耳机", priceDrop: p1.rule, now });
  const notices: string[] = [];
  const r1 = await smartWatchersTick({
    now,
    forcePriceCheck: true,
    search: async () => [{ title: "降噪耳机 降噪耳机", snippet: "限时到手价 1699 元", site: "比价网" }],
    notify: (m) => { notices.push(m); return true; },
  });
  assert.equal(r1.alertsFired, 1);
  assert.ok(notices.some((n) => n.includes("降噪耳机") && n.includes("1699")));

  const r2 = await smartWatchersTick({
    now: now + 3_600_000,
    parcelSummaries: ["顺丰速运 降噪耳机降噪耳机 已揽收"],
    notify: (m) => { notices.push(m); return true; },
  });
  assert.equal(r2.autoFulfilled, 1);
  assert.equal(activeSmartWatchers().length, 0);
  assert.ok(notices.some((n) => n.includes("自动取消降价盯守")));
});
