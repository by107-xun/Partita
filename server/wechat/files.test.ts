import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

process.env.PARTITA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "wxfile-"));

import { parseFileMessages, safeFileName, stageChatFile, httpDashboard, mentionsChatFile, recentChatFileRef, type DashboardClient } from "./files";
import { initObserved, recordObserved } from "../observed/store";

test("📎 parseFileMessages：只挑文件(media_type=6)，按真实 media_info 形状取定位，新的在前", () => {
  const j = { messages: [
    { id: 11, create_time: 100, msg_type: 1, content: "x", media_info: { media_type: 1 } },
    { id: 12, create_time: 300, msg_type: 6, media_info: { media_type: 6, md5: "aa", local_path: "msg/file/2026-10/报表.xlsx", file_name: "报表.xlsx", file_size: 9 } },
    { id: 13, create_time: 200, msg_type: 3, media_info: { media_type: 3, md5: "bb", local_path: "p", file_name: "图.png" } },
    { id: 14, create_time: 500, msg_type: 6, media_info: { media_type: 6, md5: "cc", local_path: "msg/file/2026-10/合同.pdf", file_name: "合同.pdf" } },
  ] };
  const files = parseFileMessages(j);
  assert.equal(files.length, 2);
  assert.equal(files[0].name, "合同.pdf");
  assert.equal(files[1].name, "报表.xlsx");
  assert.equal(files[0].md5, "cc");
  assert.equal(files[0].self, false, "没带 is_sender 就不当他发的");
  const mine = parseFileMessages({ messages: [{ id: 1, create_time: 1, is_sender: true, media_info: { media_type: 49, md5: "dd", local_path: "p", file_name: "初稿.docx" } }] });
  assert.equal(mine[0].self, true, "is_sender = 他自己发的");
});

test("📎 safeFileName：去掉路径分隔和盘符，不让写到暂存区外", () => {
  assert.equal(safeFileName("../../etc/x.txt"), ".._.._etc_x.txt".replace(/^\.+/, ""));
  assert.equal(safeFileName("C:\\Windows\\a.dll"), "C__Windows_a.dll");
  assert.equal(safeFileName(""), "文件");
});

function fakeClient(files: ReturnType<typeof parseFileMessages>, bytes: Record<string, Buffer>): DashboardClient {
  return {
    async fileMessages() { return files; },
    async fetchBytes(ref) { return bytes[ref.md5] ?? Buffer.alloc(0); },
  };
}

test("📎 stageChatFile：没 hint 取最近一个；落盘字节一致；返回路径在 wechat-files/ 下", async () => {
  const files = parseFileMessages({ messages: [
    { id: 14, create_time: 500, msg_type: 6, media_info: { media_type: 6, md5: "cc", local_path: "p", file_name: "合同.pdf" } },
  ] });
  const payload = Buffer.from("FAKE-PDF-BYTES");
  const r = await stageChatFile(fakeClient(files, { cc: payload }), "wxid_x");
  assert.ok(r);
  assert.equal(r!.name, "合同.pdf");
  assert.equal(r!.bytes, payload.length);
  assert.ok(r!.path.includes("wechat-files"));
  assert.deepEqual(fs.readFileSync(r!.path), payload);
});

test("📎 stageChatFile：给了 nameHint 挑文件名含它的那个", async () => {
  const files = parseFileMessages({ messages: [
    { id: 1, create_time: 500, msg_type: 6, media_info: { media_type: 6, md5: "aa", local_path: "p", file_name: "周报.docx" } },
    { id: 2, create_time: 400, msg_type: 6, media_info: { media_type: 6, md5: "bb", local_path: "p", file_name: "季度报表.xlsx" } },
  ] });
  const r = await stageChatFile(fakeClient(files, { aa: Buffer.from("A"), bb: Buffer.from("B") }), "wxid_x", "报表");
  assert.equal(r!.name, "季度报表.xlsx");
});

test("📎 没文件 / 取字节为空 → 返回 null，不抛", async () => {
  assert.equal(await stageChatFile(fakeClient([], {}), "wxid_x"), null);
  const files = parseFileMessages({ messages: [{ id: 1, create_time: 1, msg_type: 6, media_info: { media_type: 6, md5: "zz", local_path: "p", file_name: "空.bin" } }] });
  assert.equal(await stageChatFile(fakeClient(files, {}), "wxid_x"), null);
});

test("📎 mentionsChatFile：像在说文件才触发 B（直接点名）", () => {
  assert.equal(mentionsChatFile("帮我看看老王发的那份表"), true);
  assert.equal(mentionsChatFile("刚才那个文件整理一下"), true);
  assert.equal(mentionsChatFile("今天天气真好"), false);
});

test("📎 recentChatFileRef：从最近「聊天」见闻里还原 chatId + 文件名（B 的定位）", () => {
  assert.ok(initObserved(":memory:"));
  recordObserved({ channel: "chat", points: ["老王 发来文件：季度报表.xlsx"], sourceLabel: "老王", doing: "微信·老王", fromMs: 2000, toMs: 2000, groupId: "wx:wxid_laowang:2" });
  recordObserved({ channel: "chat", points: ["小李 发来文件：合同草稿.docx"], sourceLabel: "小李", doing: "微信·小李", fromMs: 5000, toMs: 5000, groupId: "wx:wxid_xiaoli:5" });
  const latest = recentChatFileRef();
  assert.equal(latest!.chatId, "wxid_xiaoli");
  assert.equal(latest!.name, "合同草稿.docx");
  const byHint = recentChatFileRef("报表");
  assert.equal(byHint!.chatId, "wxid_laowang");
  assert.equal(recentChatFileRef("并不存在的名字"), null);
});

test("📎 HTTP 客户端：按真实接口路径请求仪表盘，解析 media_info + 取字节（本机桩）", async () => {
  const payload = Buffer.from("REAL-FILE-BODY");
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://x");
    if (u.pathname === "/api/messages") {
      assert.ok(u.searchParams.get("chat_id"));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ messages: [
        { id: 77, create_time: 999, msg_type: 6, media_info: { media_type: 6, md5: "m5", local_path: "msg/file/2026-10/说明.txt", file_name: "说明.txt", file_size: payload.length } },
      ], pagination: { page: 1, per_page: 80, total: 1, total_pages: 1 } }));
    } else if (u.pathname === "/api/hardlink-media") {
      assert.equal(u.searchParams.get("md5"), "m5");
      assert.equal(u.searchParams.get("type"), "6");
      assert.equal(u.searchParams.get("local_id"), "77");
      res.setHeader("content-type", "application/octet-stream");
      res.end(payload);
    } else { res.statusCode = 404; res.end("{}"); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  try {
    const client = httpDashboard(`http://127.0.0.1:${port}`);
    const files = await client.fileMessages("wxid_x");
    assert.equal(files.length, 1);
    assert.equal(files[0].name, "说明.txt");
    const r = await stageChatFile(client, "wxid_x");
    assert.equal(r!.bytes, payload.length);
    assert.deepEqual(fs.readFileSync(r!.path), payload);
  } finally { server.close(); }
});

test("📎 stageRecentChatFiles：最近几天的都取进目标文件夹、同名只要最新、太早的不要（文件名是编的）", async () => {
  const { stageRecentChatFiles } = await import("./files");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-stage-"));
  const files = [
    { localId: 3, name: "大纲.docx", md5: "a3", localPath: "p3", mediaType: 6, createTime: 900, self: false },
    { localId: 2, name: "模板.pptx", md5: "a2", localPath: "p2", mediaType: 6, createTime: 800, self: false },
    { localId: 1, name: "大纲.docx", md5: "a1", localPath: "p1", mediaType: 6, createTime: 700, self: false },
    { localId: 0, name: "去年的.xlsx", md5: "a0", localPath: "p0", mediaType: 6, createTime: 100, self: false },
  ];
  const got = await stageRecentChatFiles(fakeClient(files, { a3: Buffer.from("新"), a2: Buffer.from("模"), a1: Buffer.from("旧"), a0: Buffer.from("x") }), "c", dir, 500);
  assert.deepEqual(got.map((g) => g.name), ["大纲.docx", "模板.pptx"]);
  assert.equal(fs.readFileSync(path.join(dir, "大纲.docx"), "utf8"), "新");
  assert.ok(!fs.existsSync(path.join(dir, "去年的.xlsx")));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("📎 parseFileMessages：现在的工具里文件是 media_type 49 带 file_name；49 里没有文件名的（小程序 / 链接）不要（文件名是编的）", () => {
  const files = parseFileMessages({ messages: [
    { id: 21, create_time: 100, media_info: { media_type: 49, md5: "m1", local_path: "msg/file/2026-11/提纲.docx", file_name: "提纲.docx" } },
    { id: 22, create_time: 200, media_info: { media_type: 49 } },
  ] });
  assert.deepEqual(files.map((f) => [f.name, f.mediaType]), [["提纲.docx", 6]]);
});
