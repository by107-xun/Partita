import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

process.env.PARTITA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "wxsticker-"));

import { parseEmojiMessages, sniffImageExt, harvestStickers, backfillStickerMeanings, loadStickers, httpStickers, resetStickerGapForTest, stickerForReply, type StickerClient, type EmojiRef, type StickerDescriber } from "./stickers";

const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);

test("😄 parseEmojiMessages：只挑 msg_type 47，取 xml_parsed.md5 / emoji_url，新的在前", () => {
  const j = { messages: [
    { id: 1, create_time: 100, msg_type: 1, content: "x" },
    { id: 2, create_time: 300, msg_type: 47, xml_parsed: { md5: "A".repeat(32), emoji_url: "http://cdn/a" } },
    { id: 3, create_time: 500, msg_type: 47, xml_parsed: { md5: "B".repeat(32), emoji_url: "" } },
  ] };
  const e = parseEmojiMessages(j);
  assert.equal(e.length, 2);
  assert.equal(e[0].md5, "b".repeat(32));
  assert.equal(e[1].emojiUrl, "http://cdn/a");
});

test("😄 parseEmojiMessages：把表情前后的文字消息拼成一点场景（只挑 msg_type 1）", () => {
  const j = { messages: [
    { id: 1, create_time: 100, msg_type: 1, content: "前一句" },
    { id: 2, create_time: 200, msg_type: 47, xml_parsed: { md5: "C".repeat(32), emoji_url: "" } },
    { id: 3, create_time: 300, msg_type: 1, content: "后一句" },
    { id: 4, create_time: 400, msg_type: 49, content: "不是文字，不该进场景" },
  ] };
  const e = parseEmojiMessages(j);
  assert.equal(e.length, 1);
  assert.equal(e[0].context, "前一句 / 后一句");
  assert.ok(!e[0].context!.includes("不该进场景"));
});

test("😄 sniffImageExt：认 GIF/PNG，认不出返回空", () => {
  assert.equal(sniffImageExt(GIF), "gif");
  assert.equal(sniffImageExt(PNG), "png");
  assert.equal(sniffImageExt(Buffer.from("not an image at all")), "");
});

function fake(byChat: Record<string, EmojiRef[]>, bytes: Record<string, Buffer>): StickerClient {
  return {
    async emojiMessages(cid) { return byChat[cid] ?? []; },
    async fetchEmoji(ref) { return bytes[ref.md5] ?? Buffer.alloc(0); },
  };
}

test("😄 harvestStickers：按频次挑、落盘建索引、认不出的图跳过、已存的不重取", async () => {
  const a = "a".repeat(32), b = "b".repeat(32), c = "c".repeat(32);
  const byChat = {
    g1: [{ md5: a, emojiUrl: "", createTime: 9 }, { md5: a, emojiUrl: "", createTime: 8 }, { md5: b, emojiUrl: "", createTime: 7 }],
    g2: [{ md5: a, emojiUrl: "", createTime: 6 }, { md5: b, emojiUrl: "", createTime: 5 }, { md5: c, emojiUrl: "", createTime: 4 }],
  };
  const bytes = { [a]: GIF, [b]: PNG, [c]: Buffer.from("garbage") };
  const added = await harvestStickers(fake(byChat, bytes), ["g1", "g2"]);
  assert.equal(added, 2);
  const list = loadStickers();
  assert.equal(list.length, 2);
  assert.equal(list[0].md5, a);
  assert.equal(list[0].count, 3);
  assert.ok(fs.existsSync(path.join(process.env.PARTITA_DATA_DIR!, "pet-stickers", `${a}.gif`)));
  const again = await harvestStickers(fake(byChat, bytes), ["g1", "g2"]);
  assert.equal(again, 0);
});

test("😄 stickerForReply：难过时不配、掷骰没过不问、模型说不配就不配、开关关了不配", async () => {
  assert.ok(loadStickers().length > 0);
  let asked = 0;
  const pick1 = async () => { asked++; return '{"n":1}'; };
  const r = { emotion: "happy", reply: "哈哈好呀" };
  resetStickerGapForTest();
  assert.equal(await stickerForReply(pick1, { ...r, emotion: "sad" }, () => 0), null);
  assert.equal(await stickerForReply(pick1, r, () => 0.9), null, "掷骰没过");
  assert.equal(asked, 0, "这两种都不该去问模型");
  assert.equal(await stickerForReply(async () => '{"n":0}', r, () => 0), null, "模型说不配");
  process.env.PARTITA_PET_STICKER = "0";
  assert.equal(await stickerForReply(pick1, r, () => 0), null);
  delete process.env.PARTITA_PET_STICKER;
});

test("😄 harvest 过小模型：带场景、存下意思+情绪，模型说是私人内容的那张直接丢掉", async () => {
  const d = "d".repeat(32), e = "e".repeat(32);
  const byChat = { h1: [
    { md5: d, emojiUrl: "", createTime: 20, context: "这场景给模型" },
    { md5: e, emojiUrl: "", createTime: 19 },
  ] };
  const bytes = { [d]: GIF, [e]: PNG };
  let sawContext = "";
  const describe: StickerDescriber = async (url, context) => {
    assert.ok(url.startsWith("data:image/"));
    if (url.includes(GIF.toString("base64"))) { sawContext = context || ""; return { meaning: "开心地笑", emotion: "happy", sensitive: false }; }
    return { meaning: "私人截图", emotion: "neutral", sensitive: true };
  };
  const added = await harvestStickers(fake(byChat, bytes), ["h1"], { describe });
  assert.equal(added, 1);
  assert.equal(sawContext, "这场景给模型");
  const got = loadStickers().find((s) => s.md5 === d)!;
  assert.equal(got.meaning, "开心地笑");
  assert.equal(got.emotion, "happy");
  assert.ok(!("context" in got));
  assert.ok(!loadStickers().some((s) => s.md5 === e));
});

test("😄 backfill：给采集时漏过模型（meaning 空）的表情补上意思", async () => {
  assert.ok(loadStickers().some((s) => !s.meaning));
  const describe: StickerDescriber = async () => ({ meaning: "哈哈", emotion: "happy", sensitive: false });
  const filled = await backfillStickerMeanings(describe);
  assert.ok(filled >= 2);
  assert.ok(loadStickers().every((s) => s.meaning));
});

test("😄 stickerForReply：模型挑第几张就发第几张；菜单给的是意思；发完三分钟内不再配", async () => {
  const f = "f0f0".repeat(8);
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("SURPRISE-ONLY-ONE")]);
  const describe: StickerDescriber = async () => ({ meaning: "哇哦惊呆了", emotion: "surprised", sensitive: false });
  await harvestStickers(fake({ s1: [{ md5: f, emojiUrl: "", createTime: 99 }] }, { [f]: JPG }), ["s1"], { describe });
  resetStickerGapForTest();
  let menu = "";
  const chooseSurprise = async (o: { user: string }) => {
    menu = o.user;
    const line = o.user.split("\n").find((l) => l.includes("哇哦惊呆了"))!;
    return JSON.stringify({ n: Number(line.split(".")[0]) });
  };
  const now = 1_000_000_000;
  const picked = await stickerForReply(chooseSurprise, { emotion: "surprised", reply: "啊？真的假的", said: "我中奖了" }, () => 0, now);
  assert.ok(picked && picked.dataUrl.startsWith("data:image/jpeg"));
  assert.ok(picked!.dataUrl.includes(JPG.toString("base64")));
  assert.equal(picked!.meaning, "哇哦惊呆了");
  assert.match(menu, /主人说：我中奖了/);
  assert.equal(await stickerForReply(chooseSurprise, { emotion: "happy", reply: "嘿嘿" }, () => 0, now + 60_000), null, "三分钟内不再配");
});

test("😄 HTTP 客户端：按真实接口取表情消息 + /api/emoji 取字节（本机桩）", async () => {
  const md5 = "f".repeat(32);
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://x");
    if (u.pathname === "/api/messages") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ messages: [{ id: 9, create_time: 1, msg_type: 47, xml_parsed: { md5, emoji_url: "http://cdn/x" } }] }));
    } else if (u.pathname === "/api/emoji") {
      assert.equal(u.searchParams.get("md5"), md5);
      res.setHeader("content-type", "image/gif");
      res.end(GIF);
    } else { res.statusCode = 404; res.end("{}"); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  try {
    const client = httpStickers(`http://127.0.0.1:${port}`);
    const refs = await client.emojiMessages("g1");
    assert.equal(refs.length, 1);
    assert.equal(refs[0].md5, md5);
    const buf = await client.fetchEmoji(refs[0]);
    assert.equal(sniffImageExt(buf), "gif");
  } finally { server.close(); }
});
