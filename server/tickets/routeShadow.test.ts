import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ROUTE_CONFIDENCE_BAR,
  _setRouteShadowFileForTest,
  classifyIncoming,
  readShadowDecisions,
  recordIncomingShadow,
  routeIncomingToTickets,
  type OpenTicketSummary,
} from "./routeShadow";
import { _setLongrunFileForTest, getTicketLongrun } from "./longrun";
import { _setPropellerLogFileForTest, readPropellerLog } from "./propeller";

const NOW = Date.parse("2026-11-21T11:00:00+08:00");
const OPEN: OpenTicketSummary[] = [
  {
    ticketId: "card-astro",
    title: "天文社观测报告",
    requester: { name: "小林", wechatId: "wxid_lin_001", chatId: "grp_astro", channel: "wechat" },
    waitingReason: "等小林补观测台经纬度",
    keywords: ["观测报告", "星图", "经纬度"],
  },
  {
    ticketId: "card-book",
    title: "读书会海报",
    requester: { name: "小周", wechatId: "wxid_zhou_002", chatId: "grp_book", channel: "wechat" },
    keywords: ["海报", "书单"],
  },
];

test("🕵️ 归单影子跑：准确识别新材料 / 回答等待 / 改要求 / 取消 / 无关；把握低标 lowConfidence 且仅落影子日志", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sh-"));
  _setRouteShadowFileForTest(path.join(dir, "shadow.jsonl"));
  t.after(() => { _setRouteShadowFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  const d1 = recordIncomingShadow({
    sourceId: "m1", channel: "wechat", chatId: "grp_astro", senderWechatId: "wxid_lin_001",
    text: "观测报告的原始数据表发群里了", hasAttachment: true, at: NOW,
  }, OPEN);
  assert.equal(d1.ticketId, "card-astro");
  assert.equal(d1.kind, "new_material");
  assert.equal(d1.shadow, true);
  assert.equal(d1.lowConfidence, false);
  assert.ok(d1.confidence >= ROUTE_CONFIDENCE_BAR);

  const d2 = recordIncomingShadow({
    sourceId: "m2", channel: "wechat", chatId: "grp_astro", senderWechatId: "wxid_lin_001",
    text: "观测报告麻烦改成带误差分析的版本", at: NOW + 1_000,
  }, OPEN);
  assert.equal(d2.ticketId, "card-astro");
  assert.equal(d2.kind, "revise_criteria");
  assert.equal(d2.lowConfidence, false);

  const d3 = recordIncomingShadow({
    sourceId: "m3", channel: "wechat", chatId: "grp_book", senderWechatId: "wxid_zhou_002",
    text: "读书会海报这次取消了，不用做了", at: NOW + 2_000,
  }, OPEN);
  assert.equal(d3.ticketId, "card-book");
  assert.equal(d3.kind, "cancel");

  const d4 = classifyIncoming({
    sourceId: "m4", channel: "wechat", chatId: "grp_astro", senderWechatId: "wxid_lin_001",
    text: "经纬度是北纬31度东经121度", at: NOW + 3_000,
  }, OPEN);
  assert.equal(d4.ticketId, "card-astro");
  assert.equal(d4.kind, "answer_waiting");

  const d5 = classifyIncoming({
    sourceId: "m5", channel: "wechat", chatId: "grp_other", senderWechatId: "wxid_stranger",
    text: "听说星图挺好看的，资料呢", at: NOW + 4_000,
  }, OPEN);
  assert.equal(d5.lowConfidence, true);

  const d6 = classifyIncoming({
    sourceId: "m6", channel: "wechat", chatId: "grp_other", text: "中午吃面条还是盖浇饭", at: NOW + 5_000,
  }, OPEN);
  assert.equal(d6.ticketId, null);
  assert.equal(d6.kind, "unrelated");
  const d7 = classifyIncoming({
    sourceId: "m7", channel: "wechat", chatId: "grp_other", text: "我（主人自己） 发来文件：聊天记录.txt", at: NOW + 6_000,
  }, [{ ticketId: "card-generic", title: "报销盖章", keywords: ["聊天记录.txt", "微信文件"] }]);
  assert.equal(d7.ticketId, null, "通用聊天/文件停用词不应误归旧单");

  const logged = readShadowDecisions(10);
  assert.equal(logged.length, 3);
  assert.deepEqual(logged.map((x) => x.sourceId), ["m1", "m2", "m3"]);
});

test("🚀 归单转正：高把握消息驱动推进器更新 waitingFor 与日志，低把握或影子开关不误改单", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-active-"));
  _setRouteShadowFileForTest(path.join(dir, "shadow.jsonl"));
  _setLongrunFileForTest(path.join(dir, "longrun.json"));
  _setPropellerLogFileForTest(path.join(dir, "propeller.jsonl"));
  const prevShadowOnly = process.env.PARTITA_TICKET_ROUTE_SHADOW_ONLY;
  delete process.env.PARTITA_TICKET_ROUTE_SHADOW_ONLY;
  t.after(() => {
    if (prevShadowOnly === undefined) delete process.env.PARTITA_TICKET_ROUTE_SHADOW_ONLY;
    else process.env.PARTITA_TICKET_ROUTE_SHADOW_ONLY = prevShadowOnly;
    _setRouteShadowFileForTest(null);
    _setLongrunFileForTest(null);
    _setPropellerLogFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rCancel = routeIncomingToTickets({
    sourceId: "a1", channel: "wechat", chatId: "grp_book", senderWechatId: "wxid_zhou_002",
    text: "读书会海报这次取消了，不用做了", at: NOW + 10_000,
  }, OPEN);
  assert.equal(rCancel.mode, "active");
  assert.equal(rCancel.applied, true);
  assert.equal(rCancel.decision.shadow, false);
  assert.equal(rCancel.propeller?.action, "stop_cancelled");
  assert.equal(getTicketLongrun("card-book")?.waitingFor?.who, "我");
  assert.equal(readPropellerLog(10).length, 1);

  const rRevise = routeIncomingToTickets({
    sourceId: "a2", channel: "wechat", chatId: "grp_astro", senderWechatId: "wxid_lin_001",
    text: "观测报告麻烦改成带误差分析的版本", at: NOW + 12_000,
  }, OPEN);
  assert.equal(rRevise.applied, true);
  assert.equal(rRevise.propeller?.action, "ask_owner");
  assert.match(getTicketLongrun("card-astro")?.waitingFor?.reason ?? "", /安全校验/);

  const rLow = routeIncomingToTickets({
    sourceId: "a3", channel: "wechat", chatId: "grp_other", senderWechatId: "wxid_stranger",
    text: "听说星图挺好看的，资料呢", at: NOW + 14_000,
  }, OPEN);
  assert.equal(rLow.applied, false);
  assert.equal(rLow.propeller, undefined);
  assert.equal(readPropellerLog(10).length, 2);

  process.env.PARTITA_TICKET_ROUTE_SHADOW_ONLY = "1";
  const rShadow = routeIncomingToTickets({
    sourceId: "a4", channel: "wechat", chatId: "grp_astro", senderWechatId: "wxid_lin_001",
    text: "观测报告的原始数据表发群里了", hasAttachment: true, at: NOW + 16_000,
  }, OPEN);
  assert.equal(rShadow.mode, "shadow");
  assert.equal(rShadow.applied, false);
  assert.equal(rShadow.decision.shadow, true);
});
