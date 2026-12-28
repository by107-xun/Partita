import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { test } from "node:test";
import { ensureMomentSources, saveMomentSources, sourceView, mergeMomentSources, dropMomentComments } from "./momentsSources";
import type { MomentPost } from "./momentsModel";

function db() {
  const d = new Database(":memory:"); d.pragma("foreign_keys=ON");
  d.exec("CREATE TABLE people(id INTEGER PRIMARY KEY, label TEXT); INSERT INTO people VALUES(1,'合成A'),(2,'合成B'); CREATE TABLE identities(person_id INTEGER,kind TEXT,key TEXT);");
  ensureMomentSources(d); return d;
}
const post = (): MomentPost => ({ tid: "9223372036854775809", user: "a", at: 1790000000000, text: "合成短正文", place: "", media: 1,
  likes: [], comments: [], mediaItems: [{ id: "18446744073709551614", slot: 1, type: "2", thumbnail: null,
    original: { url: "https://mmsns.qpic.cn/a?token=secret", key: "secret", token: "secret", encIdx: "1", md5: "" } }] });
test("朋友圈来源：幂等、精确ID、仅索引已有身份，不存鉴权", () => {
  const d = db(); const p = post();
  saveMomentSources(d, "account", [p], new Map([["a", 1]]), 1790000010000);
  saveMomentSources(d, "account", [p, { ...p, tid: "8", user: "unknown" }], new Map([["a", 1]]), 1790000020000);
  assert.equal((d.prepare("SELECT count(*) n FROM moments_posts").get() as { n: number }).n, 1);
  const v = sourceView(d, 1)!;
  assert.equal(v.timeline[0].postId, p.tid); assert.equal(v.coverage.sourcePosts, 1); assert.equal(v.coverage.analyzedImages, 0);
  assert.equal(JSON.stringify(d.prepare("SELECT * FROM moments_posts").all()).includes("secret"), false);
  d.close();
});
test("朋友圈来源：评论归属、纯图保留、更新不另增一条", () => {
  const d = db(); d.prepare("INSERT INTO identities VALUES(2,'wechat','b')").run();
  const p = { ...post(), text: "", comments: [{ user: "b", at: 0, text: "评论者的话", replyTo: "a" }] };
  saveMomentSources(d, "account", [p], new Map([["a", 1]]), 1790000010000);
  const v = sourceView(d, 1)!;
  assert.equal(v.timeline[0].excerpt, ""); assert.equal(v.timeline[0].comments[0].by, "合成B"); assert.equal(v.timeline[0].comments[0].at, null);
  saveMomentSources(d, "account", [{ ...p, comments: [] }], new Map([["a", 1]]), 1790000020000);
  assert.equal(sourceView(d, 1)!.timeline[0].comments.length, 0); d.close();
});
test("朋友圈来源：合并重挂，删人级联清除；源账号不串", () => {
  const d = db(), p = post();
  saveMomentSources(d, "account1", [p], new Map([["a", 1]]), 1790000010000);
  saveMomentSources(d, "account2", [p], new Map([["a", 1]]), 1790000010000);
  mergeMomentSources(d, 2, 1); d.prepare("DELETE FROM people WHERE id=1").run();
  assert.equal(sourceView(d, 2)!.coverage.sourcePosts, 2);
  d.prepare("DELETE FROM people WHERE id=2").run(); assert.equal(sourceView(d, 2), null); d.close();
});

test("朋友圈来源：删除者的评论从别人帖子移除，忽略后不再索引", () => {
  const d = db();
  const p = { ...post(), comments: [{ user: "b", at: 0, text: "合成评论" }] };
  saveMomentSources(d, "account", [p], new Map([["a", 1]]), 1790000010000);
  dropMomentComments(d, ["b"]);
  assert.equal(sourceView(d, 1)!.timeline[0].comments.length, 0);
  d.exec("CREATE TABLE ignored_identities(kind TEXT,key TEXT); INSERT INTO ignored_identities VALUES('wechat','b');");
  saveMomentSources(d, "account", [p], new Map([["a", 1]]), 1790000020000);
  assert.equal(sourceView(d, 1)!.timeline[0].comments.length, 0); d.close();
});
