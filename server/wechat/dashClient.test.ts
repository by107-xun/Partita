import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import { mapDashMsg, parseContacts, parseForward, httpDashClient, DASH_MAX_PER_PAGE, resetContactsCache } from "./dashClient";
import { WX_TYPE } from "./pullClient";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FWD = `<msg><appmsg><title>群聊的聊天记录</title><type>19</type><recorditem>${esc(
  `<recordinfo><datalist count="3">`
  + `<dataitem datatype="1"><sourcename>甲</sourcename><datadesc>引言 &lt;= 500 字</datadesc></dataitem>`
  + `<dataitem datatype="2"><sourcename>乙</sourcename><datadesc>[图片]</datadesc></dataitem>`
  + `<dataitem datatype="8"><sourcename>丙</sourcename><datatitle>模板.docx</datatitle></dataitem>`
  + `</datalist></recordinfo>`)}</recorditem></appmsg></msg>`;

test("📦 合并转发：拆成「谁：说了啥」，图片 / 文件项标出来，两层转义都还原", () => {
  const r = parseForward(FWD);
  assert.equal(r?.title, "群聊的聊天记录");
  assert.deepEqual(r?.lines, ["甲：引言 <= 500 字", "乙：[图片]", "丙：[文件] 模板.docx"]);
  const w = mapDashMsg({ create_time: 100, msg_type: 49, sender_name: "丁", content_raw: FWD, xml_parsed: { type: 19, title: "群聊的聊天记录" } });
  assert.equal(w?.type, WX_TYPE.FORWARD);
  assert.match(w?.content ?? "", /^\[聊天记录「群聊的聊天记录」\] 甲：引言 <= 500 字；乙：\[图片\]；丙：\[文件\] 模板\.docx$/);
  assert.equal(parseForward("<msg>普通消息</msg>"), null);
});

test("📎 文件：media_type 是 49、子类型 6 在 <type> 里也认得（真机的文件消息就长这样）；带上取文件用的定位", () => {
  const w = mapDashMsg({ create_time: 100, msg_type: 49, sender_name: "丁", content_raw: "<msg><appmsg><title>要求.docx</title><type>6</type></appmsg></msg>",
    media_info: { media_type: 49, file_name: "要求.docx", md5: "abc", local_path: "msg/file/要求.docx" } });
  assert.equal(w?.type, WX_TYPE.FILE);
  assert.equal(w?.content, "[文件] 要求.docx");
  assert.deepEqual(w?.media, { kind: "file", md5: "abc", localPath: "msg/file/要求.docx", fileName: "要求.docx" });
});

test("🖼 图片：带上 md5 定位（看图结果按它挂回这一条）", () => {
  const w = mapDashMsg({ create_time: 100, msg_type: 3, sender_name: "丁", media_info: { md5: "m5", local_path: "Img/m5.dat" } });
  assert.equal(w?.type, WX_TYPE.IMAGE);
  assert.equal(w?.media?.md5, "m5");
  assert.equal(mapDashMsg({ create_time: 100, msg_type: 3, sender_name: "丁" })?.media, undefined, "没定位就没有 media");
});

test("📟 mapDashMsg：原生码→ChatLab 码，文字/自己/引用/文件/链接/图片/系统各自成形", () => {
  const t = mapDashMsg({ id: 7, create_time: 100, is_sender: false, sender_name: "甲", sender_wxid: "wxid_a", msg_type: 1, content: " 在吗 " })!;
  assert.deepEqual([t.type, t.content, t.name, t.self, t.ts, t.id], [WX_TYPE.TEXT, "在吗", "甲", false, 100, "7"]);
  assert.equal(mapDashMsg({ create_time: 1, is_sender: true, msg_type: 1, content: "好" })!.name, "我");
  const q = mapDashMsg({ create_time: 1, msg_type: 49, content_raw: "<refermsg><displayname>乙</displayname><content>周五交</content></refermsg>", xml_parsed: { text: "收到" } })!;
  assert.equal(q.type, WX_TYPE.QUOTE); assert.match(q.content, /回复 乙「周五交」）收到/);
  const f = mapDashMsg({ create_time: 1, msg_type: 49, media_info: { media_type: 6, file_name: "表.xlsx" } })!;
  assert.equal(f.type, WX_TYPE.FILE); assert.equal(f.content, "[文件] 表.xlsx");
  assert.equal(mapDashMsg({ create_time: 1, msg_type: 49, xml_parsed: { title: "一篇文章" } })!.type, WX_TYPE.LINK);
  assert.equal(mapDashMsg({ create_time: 1, msg_type: 3, content: "<xml/>" })!.type, WX_TYPE.IMAGE);
  assert.equal(mapDashMsg({ create_time: 1, msg_type: 10000, content: "x 加入了群聊" })!.type, WX_TYPE.SYSTEM);
  assert.equal(mapDashMsg(null), null);
});

test("📟 parseContacts：群/私聊分开、带最后消息时间，缺 id 的丢掉", () => {
  const s = parseContacts({ contacts: [
    { id: "123@chatroom", name: "某群", type: "group", last_msg_time: 500 },
    { id: "wxid_x", name: "", type: "user", last_msg_time: 0 },
    { name: "没 id" },
  ] });
  assert.equal(s.length, 2);
  assert.deepEqual(s[0], { id: "123@chatroom", name: "某群", isGroup: true, lastAt: 500 });
  assert.deepEqual(s[1], { id: "wxid_x", name: "wxid_x", isGroup: false });
});

test("📟 httpDashClient.messages：按「新的在前」往回翻，翻到比 since 早就停；per_page 不超过 200；会话列表有缓存", async () => {
  resetContactsCache();
  const all = Array.from({ length: 250 }, (_, i) => ({ id: i + 1, create_time: i + 1, msg_type: 1, content: `m${i + 1}`, is_sender: false, sender_name: "甲" }));
  const seenPerPage: number[] = [];
  let pagesAsked = 0, contactsAsked = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/api/contacts") { contactsAsked++; res.end(JSON.stringify({ contacts: [{ id: "g@chatroom", name: "群", type: "group", last_msg_time: 250 }] })); return; }
    if (u.pathname === "/api/messages") {
      pagesAsked++;
      const pp = Number(u.searchParams.get("per_page")); seenPerPage.push(pp);
      if (pp > DASH_MAX_PER_PAGE) { res.end(JSON.stringify({ messages: [] })); return; }
      const page = Number(u.searchParams.get("page"));
      const end = all.length - (page - 1) * pp, start = Math.max(0, end - pp);
      res.end(JSON.stringify({ messages: end > 0 ? all.slice(start, end) : [] }));
      return;
    }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  try {
    const c = httpDashClient(`http://127.0.0.1:${port}`);
    const r1 = await c.messages("g@chatroom", 240);
    assert.deepEqual(r1.messages.map((m) => m.ts), [241, 242, 243, 244, 245, 246, 247, 248, 249, 250]);
    assert.equal(r1.nextSince, 250);
    assert.equal(pagesAsked, 1);
    const r2 = await c.messages("g@chatroom", 10);
    assert.equal(r2.messages.length, 240);
    assert.equal(r2.messages[0].ts, 11);
    assert.ok(seenPerPage.every((p) => p <= DASH_MAX_PER_PAGE));
    await c.sessions(); await c.sessions();
    assert.equal(contactsAsked, 1);
  } finally { server.close(); }
});

import { linkSource, linkText } from "./dashClient";
import { keepMessage as keepMsg, pointOf as pointOfMsg } from "./source";

test("🔗 分享的链接 / 小程序 / 视频号：写成标题 + 来源，进见闻（以前链接不存）（内容编的）", () => {
  assert.equal(linkSource("https://docs.qq.com/sheet/abc"), "腾讯文档");
  assert.equal(linkSource("https://mp.weixin.qq.com/s?x=1"), "公众号文章");
  assert.equal(linkSource("https://example.org/a"), "example.org");
  assert.equal(linkSource("不是网址"), "");
  assert.equal(linkText(5, { title: "周三组会报名表", des: "截止周二晚上", url: "https://docs.qq.com/form/x" }), "[链接·腾讯文档] 周三组会报名表（截止周二晚上）");
  assert.equal(linkText(33, { title: "周一提货 两斤橙子", appname: "某团购" }), "[小程序·某团购] 周一提货 两斤橙子");
  assert.equal(linkText(51, { title: "视频号内容" }), "[视频号] 视频号内容");
  const w = mapDashMsg({ create_time: 1, msg_type: 49, sender_name: "丁", xml_parsed: { app_type: 5, title: "读书会签到", url: "https://wj.qq.com/s/1" } })!;
  assert.equal(w.type, WX_TYPE.LINK);
  assert.equal(keepMsg(w), true);
  assert.equal(pointOfMsg(w), "丁 分享了：[链接·问卷] 读书会签到");
});
