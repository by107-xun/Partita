import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { GoogleInboxItem } from "../../shared/protocol";
import { closeObservedForTest, initObserved, listObserved } from "../observed/store";
import { askedAboutObserved, pickObserved, type RecallItem } from "../observed/recall";
import { setPrivacy } from "../privacy";
import { answerOffer, pendingOffers } from "../screenrec/offers";
import { emailRequest, gmailBriefTitles, ingestGmail, syncGmail } from "./inbox";
import { GOOGLE_SCOPES, saveGrant } from "./oauth";

const now = Date.now();
const mail = (id = "abc", overrides: Partial<GoogleInboxItem> = {}): GoogleInboxItem => ({
  id, at: now - 60_000, unread: true, subject: "表格汇总", from: "test@example.com", preview: "请于周五前提交统计表。谢谢", ...overrides,
});
function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gmail-test-"));
  const old = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  setPrivacy(false);
  assert.ok(initObserved(path.join(dir, "observed.db")));
  t.after(() => {
    setPrivacy(false); closeObservedForTest();
    if (old === undefined) delete process.env.PARTITA_DATA_DIR; else process.env.PARTITA_DATA_DIR = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("邮件请求只摘原文；验证和营销不产生候选，未表达请求不猜", () => {
  assert.equal(emailRequest(mail()), "请于周五前提交统计表");
  assert.equal(emailRequest(mail("abc", { preview: "Please reply with the updated table." })), "Please reply with the updated table.");
  assert.equal(emailRequest(mail("abc", { preview: "请确认身份，验证码 123456" })), null);
  assert.equal(emailRequest(mail("abc", { preview: "限时优惠，请确认订单" })), null);
  assert.equal(emailRequest(mail("abc", { preview: "这是本周表格，供参考" })), null);
  assert.equal(emailRequest(mail("abc", { preview: "请勿回复此邮件" })), null);
  assert.equal(emailRequest(mail("abc", { preview: "Please do not reply to this message." })), null);
});

test("邮件跨同步和重启去重；不同邮件相同原话仍保留独立来源；忽略后不再问", (t) => {
  const dir = setup(t);
  const first = mail();
  assert.deepEqual(ingestGmail([first], now), { ingested: 1, offered: 1 });
  const items = listObserved({ channel: "email" });
  assert.equal(items.length, 1);
  assert.equal(items[0].groupId, "gmail:abc");
  assert.match(items[0].sourceLabel, /test@example.com.*#all\/abc/);
  assert.equal(items[0].episodeId, null);
  const offer = pendingOffers()[0];
  assert.equal(offer.items[0].title, "请于周五前提交统计表");
  assert.deepEqual(ingestGmail([{ ...first, unread: false }], now), { ingested: 0, offered: 0 });
  assert.equal(pendingOffers().length, 1, "读过邮件不代表做完");
  answerOffer(offer.id, []);
  closeObservedForTest(); assert.ok(initObserved(path.join(dir, "observed.db")));
  assert.deepEqual(ingestGmail([first], now), { ingested: 0, offered: 0 });
  assert.equal(pendingOffers().length, 0);
  assert.deepEqual(ingestGmail([mail("def", { from: "other@example.com" })], now), { ingested: 1, offered: 1 });
  assert.equal(listObserved({ channel: "email" }).length, 2);
});

test("已读、旧信、未来时刻不提议待办，验证码不进见闻原文；隐私模式不写入", (t) => {
  setup(t);
  assert.deepEqual(ingestGmail([
    mail("abc", { unread: false }), mail("def", { at: now - 4 * 86_400_000 }),
    mail("aaa", { preview: "登录验证码 123456" }), mail("bbb", { at: now + 1 }),
    mail("ccc", { at: now - 15 * 86_400_000 }),
  ], now), { ingested: 3, offered: 0 });
  assert.ok(listObserved({ channel: "email" }).every((x) => !x.statement.includes("123456")));
  setPrivacy(true);
  assert.throws(() => ingestGmail([mail("ddd")], now), /隐私/);
  assert.equal(listObserved({ channel: "email" }).length, 3);
});

test("并行同步共用一次请求；快照供小结使用，忽略/撤授权不再报，网络失败保留旧快照", async (t) => {
  const dir = setup(t);
  saveGrant("gmail", { client_id: "test.apps.googleusercontent.com", client_secret: "example", refresh_token: "example" });
  let reads = 0;
  let fail = false;
  t.mock.method(globalThis, "fetch", async (input: URL | string) => {
    const url = new URL(input);
    if (fail) throw new Error("offline");
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "example", scope: GOOGLE_SCOPES.gmail });
    if (url.pathname.endsWith("/messages")) { reads++; return Response.json({ messages: [{ id: "abc" }] }); }
    return Response.json({ internalDate: String(now - 60_000), labelIds: ["UNREAD"], snippet: "请于周五前提交统计表", payload: { headers: [{ name: "Subject", value: "表格汇总" }] } });
  });
  const a = syncGmail(), b = syncGmail();
  assert.equal(a, b);
  assert.equal((await a)?.offered, 1);
  assert.equal(reads, 1);
  assert.deepEqual(gmailBriefTitles(now + 1000), ["请于周五前提交统计表"]);
  const snapshot = fs.readFileSync(path.join(dir, "google/inbox.json"), "utf8");
  fail = true;
  await assert.rejects(syncGmail(), /连不上/);
  assert.equal(fs.readFileSync(path.join(dir, "google/inbox.json"), "utf8"), snapshot);
  assert.deepEqual(gmailBriefTitles(now + 2 * 86_400_000), []);
  setPrivacy(true); assert.deepEqual(gmailBriefTitles(now), []); setPrivacy(false);
  fs.rmSync(path.join(dir, "google/gmail.json"));
  assert.deepEqual(gmailBriefTitles(now), [], "断开授权后，不再引用还挂着的旧邮件候选");
  assert.equal(pendingOffers().length, 1);
  saveGrant("gmail", { client_id: "test.apps.googleusercontent.com", client_secret: "example", refresh_token: "example" });
  assert.equal(gmailBriefTitles(now).length, 1);
  answerOffer(pendingOffers()[0].id, []);
  assert.deepEqual(gmailBriefTitles(now), []);
});

test("读取中途开启隐私模式，该批邮件不保存", async (t) => {
  const dir = setup(t);
  saveGrant("gmail", { client_id: "test.apps.googleusercontent.com", client_secret: "example", refresh_token: "example" });
  t.mock.method(globalThis, "fetch", async (input: URL | string) => {
    if (new URL(input).host === "oauth2.googleapis.com") return Response.json({ access_token: "example", scope: GOOGLE_SCOPES.gmail });
    setPrivacy(true);
    return Response.json({ messages: [] });
  });
  await assert.rejects(syncGmail(), /隐私/);
  assert.equal(fs.existsSync(path.join(dir, "google/inbox.json")), false);
  assert.equal(listObserved({ channel: "email" }).length, 0);
});

test("邮件见闻只有问邮件时召回，普通对话不顺带发送", () => {
  const it: RecallItem = { id: "mail", channel: "email", statement: "表格汇总", sourceLabel: "Gmail", doing: "", confidence: 0.7, fromMs: now, groupId: "gmail:abc", vec: null, lastRecalledAt: null };
  const q = { bigrams: ["表格", "汇总"], vec: null, now, proactive: false };
  assert.deepEqual(pickObserved([it], { ...q, asked: askedAboutObserved("表格汇总是什么") }), []);
  assert.equal(pickObserved([it], { ...q, asked: askedAboutObserved("邮件里表格汇总说了什么") }).length, 1);
});

test("✉️ 邮件抽取自动补全 dueAt 且 reconcilePendingMailOffers 能跨渠道合并进已有待办", async (t) => {
  setup(t);
  const { initMemory } = await import("../memory");
  const { addTodo, closeTodo, initTodos, todoById } = await import("../todos");
  const { reconcilePendingMailOffers } = await import("../todoMerge");
  initMemory();
  initTodos();
  const item = mail("due1", {
    subject: "实验报告提交提醒",
    preview: "请于明天下午3点前提交统计实验报告",
    at: now - 60_000,
    unread: true,
  });
  assert.deepEqual(ingestGmail([item], now), { ingested: 1, offered: 1 });
  const off = pendingOffers().find((o) => o.source.includes("due1"));
  assert.ok(off?.items[0]?.dueAt, "邮件待确认项应自动解析并附带 dueAt");

  const existingId = addTodo({
    what: "提交统计实验报告",
    origin: "extracted",
    discharge: "on_say_done",
    confidence: null,
    originNote: "微信群里提到要交统计实验报告",
  });
  assert.ok(existingId > 0);
  try {
    const rec = await reconcilePendingMailOffers("Gmail · ", async (_fresh, pool) =>
      pool.findIndex((p) => p.what.includes("统计实验报告")),
    );
    assert.equal(rec.mergedToTodo, 1, "跨渠道同主题邮件应合并进已有待办");
    assert.equal(pendingOffers().some((o) => o.source.includes("due1")), false, "合并后重复邮件待确认卡片应自动划掉");
    assert.match(todoById(existingId)?.originNote ?? "", /邮件原话/);
  } finally {
    closeTodo(existingId, "dropped", "测试清理");
  }
});
