import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { test, type TestContext } from "node:test";
import type { GoogleInboxItem } from "../../shared/protocol";
import { setPrivacy } from "../privacy";
import { MailProgressStore } from "./progress";

const now = Date.now();
const message = (id: string, overrides: Partial<GoogleInboxItem> = {}): GoogleInboxItem => ({
  id, threadId: "aaa", at: now - 1000, subject: "表格汇总", from: "test@example.com", preview: "材料已收到，还需补一页", unread: true, ...overrides,
});
function setup(t: TestContext) {
  const db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  db.exec("CREATE TABLE todos(id INTEGER PRIMARY KEY, what TEXT, state TEXT, due_at TEXT); INSERT INTO todos VALUES(1,'提交统计表','open','2026-12-01'),(2,'另一件事','open',''),(3,'办完的事','done','')");
  const store = new MailProgressStore(db);
  setPrivacy(false);
  t.after(() => { setPrivacy(false); db.close(); });
  return { db, store };
}

test("只有已确认且仍开着的待办能关联邮件；同主题不同会话不误挂", (t) => {
  const { store } = setup(t);
  assert.equal(store.link(99, { messageId: "abc", threadId: "aaa", at: now - 10_000 }), false);
  assert.equal(store.link(3, { messageId: "abc", threadId: "aaa", at: now - 10_000 }), false);
  assert.ok(store.link(1, { messageId: "abc", threadId: "aaa", at: now - 10_000 }));
  assert.equal(store.observe([message("def", { threadId: "bbb" })], now), 0);
  assert.equal(store.observe([message("abc", { at: now - 10_000 }), message("def")], now), 1);
  assert.equal(store.updates(1)[0].messageId, "def");
  assert.deepEqual(store.updates(2), []);
});

test("原邮件/旧来信不算后续；迟确认和旧候选缺会话号可在下次同步补上", (t) => {
  const { store } = setup(t);
  assert.ok(store.link(1, { messageId: "abc", at: now - 10_000 }));
  assert.equal(store.observe([message("abc", { at: now - 10_000 }), message("ddd", { at: now - 20_000 }), message("def")], now), 1);
  assert.equal(store.updates(1).length, 1);
  assert.equal(store.observe([message("def")], now), 0, "同一封后续不重复记");
});

test("会话关联和看过标记持久；看过不会销账或改期，新来信仍提示", (t) => {
  const { db, store } = setup(t);
  store.link(1, { messageId: "abc", threadId: "aaa", at: now - 10_000 });
  store.observe([message("def", { preview: "取消提交安排" })], now);
  assert.deepEqual(store.briefTitles(now), ["提交统计表"]);
  assert.equal(store.review(2, "def"), false, "不能把别的待办的来信标掉");
  assert.equal(store.review(1, "def", now), true);
  const reopened = new MailProgressStore(db);
  assert.equal(reopened.updates(1)[0].reviewed, true);
  assert.deepEqual(reopened.briefTitles(now), []);
  assert.deepEqual(db.prepare("SELECT state,due_at FROM todos WHERE id=1").get(), { state: "open", due_at: "2026-12-01" });
  assert.equal(reopened.observe([message("eee", { at: now })], now), 1);
  assert.deepEqual(reopened.briefTitles(now), ["提交统计表"]);
});

test("待办结了停止收后续；重开后原会话仍在；源行和更新随待办删除", (t) => {
  const { db, store } = setup(t);
  store.link(1, { messageId: "abc", threadId: "aaa", at: now - 10_000 });
  db.prepare("UPDATE todos SET state='done' WHERE id=1").run();
  assert.equal(store.observe([message("def")], now), 0);
  assert.deepEqual(store.briefTitles(now), []);
  db.prepare("UPDATE todos SET state='open' WHERE id=1").run();
  assert.equal(store.observe([message("def")], now), 1);
  db.prepare("DELETE FROM todos WHERE id=1").run();
  assert.equal((db.prepare("SELECT count(*) n FROM todo_mail_sources").get() as { n: number }).n, 0);
  assert.deepEqual(store.updates(1), []);
});

test("重复待办合并后，邮件关联和看过标记跟到保留的那条", (t) => {
  const { db, store } = setup(t);
  store.link(2, { messageId: "abc", threadId: "aaa", at: now - 10_000 });
  store.observe([message("def")], now);
  store.review(2, "def", now);
  assert.ok(store.transfer(2, 1));
  db.prepare("UPDATE todos SET state='dropped' WHERE id=2").run();
  assert.equal(store.updates(1)[0].reviewed, true);
  assert.equal(store.observe([message("eee", { at: now })], now), 1);
  assert.deepEqual(store.briefTitles(now), ["提交统计表"]);
  assert.equal(store.updates(2).length, 1, "旧待办只留历史，不继续收信");
  assert.equal(store.transfer(1, 3), false, "不能转进已经办完的待办");
});

test("隐私模式不保存/不输出后续；内容过滤验证码，未来/无会话号不误挂", (t) => {
  const { store } = setup(t);
  store.link(1, { messageId: "abc", threadId: "aaa", at: now - 10_000 });
  setPrivacy(true);
  assert.equal(store.observe([message("def")], now), 0);
  assert.deepEqual(store.updates(1), []);
  assert.deepEqual(store.briefTitles(now), []);
  setPrivacy(false);
  assert.equal(store.observe([message("def", { preview: "登录验证码 123456" }), message("eee", { threadId: undefined }), message("fff", { at: now + 60_000 })], now), 1);
  assert.ok(!store.updates(1)[0].preview.includes("123456"));
  setPrivacy(true); assert.deepEqual(store.updates(1), []);
});

test("五条显示上限优先没看过的；小结按待办合一条，三天前的更新不反复提示", (t) => {
  const { store } = setup(t);
  store.link(1, { messageId: "abc", threadId: "aaa", at: now - 10_000 });
  store.observe(Array.from({ length: 8 }, (_, i) => message(`a${i}`, { at: now - 100 + i })), now);
  for (let i = 3; i < 8; i++) store.review(1, `a${i}`, now);
  assert.equal(store.updates(1).filter((m) => !m.reviewed).length, 3);
  assert.deepEqual(store.briefTitles(now), ["提交统计表"]);
  assert.deepEqual(store.briefTitles(now + 4 * 86_400_000), []);
});

test("通用关键词跟进排除邮件；大量同词邮件不会挤掉普通聊天的新消息", async () => {
  const { initObserved, closeObservedForTest, recordObserved } = await import("../observed/store");
  const { localLinesFromObserved } = await import("../goals/watchRun");
  assert.ok(initObserved(":memory:"));
  try {
    for (let i = 0; i < 6; i++) recordObserved({ channel: "email", points: ["读书会改到周四"], sourceLabel: "Gmail", fromMs: now - 10_000 + i, toMs: now - 10_000 + i, groupId: `gmail:a${i}` });
    recordObserved({ channel: "chat", points: ["阿木：读书会定在周三"], sourceLabel: "微信·阿木", fromMs: now - 1000, toMs: now - 1000, groupId: "chat:abc" });
    const lines = localLinesFromObserved(now - 20_000, ["读书会"], 1);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].source, "微信·阿木");
  } finally { closeObservedForTest(); }
});
