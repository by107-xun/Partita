import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "wx-test-"));
process.env.PARTITA_DATA_DIR = TMP;
delete process.env.PARTITA_WECHAT;

import { initObserved, countObserved, listObserved } from "../observed/store";
import { chatContextAround, ingestOnce, keepMessage, ownerSpoke, pointOf, PROBES_PER_ROUND, scanPastGroups, wechatConfig, wechatOn, saveWechatConfig, splitByTime } from "./source";
import { parseSessions, parseMessages, httpPullClient, WX_TYPE, type PullClient, type WxMessage } from "./pullClient";

function msg(p: Partial<WxMessage> & { ts: number }): WxMessage {
  return { id: `m${p.ts}`, sender: "wxid_fake", name: "阿强", type: WX_TYPE.TEXT, content: "在吗", self: false, ...p };
}

function fake(sessions: { id: string; name: string; isGroup: boolean }[], bySession: Record<string, WxMessage[]>): PullClient {
  return {
    async health() { return true; },
    async sessions() { return sessions; },
    async messages(id, since) {
      const all = (bySession[id] || []).filter((m) => m.ts > since);
      const nextSince = all.reduce((mx, m) => Math.max(mx, m.ts), since);
      return { messages: all, nextSince, hasMore: false };
    },
  };
}

function clean() { const d = process.env.PARTITA_DATA_DIR || TMP; for (const f of ["wechat-cursors.json", "wechat.json", "wechat-quiet.json", "wechat-probe-backoff.json"]) { try { fs.rmSync(path.join(d, f)); } catch {  } } }

test("💬 过滤：非文字、空内容不进见闻；★ 本人发的进（标「我（主人自己）」—— 他自己约的时间也是待办）", () => {
  assert.equal(keepMessage(msg({ ts: 1, self: true })), true);
  assert.equal(pointOf(msg({ ts: 1, self: true, name: "我", content: "我周六上午去取" })), "我（主人自己）：我周六上午去取");
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.VOICE, content: "[语音]" })), true, "2026-11-29 起语音也收（转成文字）");
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.STICKER, content: "[表情]" })), false);
  assert.equal(keepMessage(msg({ ts: 1, content: "   " })), false);
  assert.equal(keepMessage(msg({ ts: 1, content: "帮我看下这个" })), true);
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.QUOTE, content: "就上面那条" })), true);
});

test("💬 要点格式＝「名字：正文」，正文裁到 600 字（保留长分组通知/作业 ddl）", () => {
  assert.equal(pointOf(msg({ ts: 1, name: "老周", content: "下午的会改到四点" })), "老周：下午的会改到四点");
  assert.equal(pointOf(msg({ ts: 1, name: "老周", content: "x".repeat(700) })).length, "老周：".length + 600);
});

test("💬 文件消息也收：收进来、要点写成「名字 发来文件：xxx」（感知）", () => {
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.FILE, content: "[文件] 季度报表.docx" })), true);
  assert.equal(pointOf(msg({ ts: 1, name: "老王", type: WX_TYPE.FILE, content: "[文件] 季度报表.docx" })), "老王 发来文件：季度报表.docx");
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.IMAGE, content: "[图片]" })), true);
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.FORWARD, content: "[聊天记录] 甲：周五交" })), true);
  assert.equal(keepMessage(msg({ ts: 1, type: WX_TYPE.VOICE, content: "[语音]" })), true);
});

test("🖼 图片要点：结果按 md5 挂回【它自己】那条，两张图不串；没看的、没字的、缩略图各自如实写", () => {
  const img = (md5: string, name: string) => msg({ ts: 1, name, type: WX_TYPE.IMAGE, content: "[图片]", media: { kind: "image", md5, localPath: `p/${md5}.dat`, fileName: "" } });
  const look = (m: { md5: string }) => ({
    a1: { kind: "image" as const, text: "引言不少于300字", desc: "一张通知截图", at: 0 },
    b2: { kind: "image" as const, text: "", desc: "一张风景照", at: 0 },
    c3: { kind: "image" as const, text: "", desc: "", thumbOnly: true, at: 0 },
  } as Record<string, import("./mediaSense").SenseEntry>)[m.md5];
  assert.equal(pointOf(img("a1", "甲"), look), "甲 发了图片：[图片] 图上的字：「引言不少于300字」（画面：一张通知截图）");
  assert.equal(pointOf(img("b2", "乙"), look), "乙 发了图片：[图片] 画面：一张风景照（图上没有字）");
  assert.equal(pointOf(img("c3", "丙"), look), "丙 发了图片：[图片·只有缩略图，字看不清]");
  assert.equal(pointOf(img("zz", "丁"), look), "丁 发了图片：[图片·还没看]");
});

test("🖼 文件要点：读过正文就带「」原文，没读过只报文件名", () => {
  const f = msg({ ts: 1, name: "老王", type: WX_TYPE.FILE, content: "[文件] 要求.docx", media: { kind: "file", md5: "f1", localPath: "x", fileName: "要求.docx" } });
  assert.equal(pointOf(f, () => ({ kind: "file", text: "引言部分写研究背景", desc: "", at: 0 })), "老王 发来文件：要求.docx，正文：「引言部分写研究背景」");
  assert.equal(pointOf(f, () => undefined), "老王 发来文件：要求.docx");
});

test("💬 历史不倒灌：会话第一次见到只把游标设到现在，这轮不进任何东西", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const client = fake([{ id: "s1", name: "阿强", isGroup: false }], { s1: [msg({ ts: 500 }), msg({ ts: 900 })] });
  const r = await ingestOnce({ client, groups: new Set(), now: 1_000_000 });
  assert.equal(r.total, 0);
  assert.equal(countObserved(), 0);
});

test("💬 增量：第一轮之后的新消息才进，且 onHelp 被叫到一次", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const bySession = { s1: [msg({ ts: 1200, name: "阿强", content: "帮我订个会议室" })] };
  const client = fake([{ id: "s1", name: "阿强", isGroup: false }], bySession);
  const helps: { from: string; points: string[] }[] = [];
  const onHelp = (seg: { from: string; points: string[] }) => { helps.push({ from: seg.from, points: seg.points }); };
  await ingestOnce({ client, groups: new Set(), onHelp, now: 1_000_000 });
  const r = await ingestOnce({ client, groups: new Set(), onHelp, now: 1_300_000 });
  assert.equal(r.total, 1);
  assert.equal(countObserved(), 1);
  assert.equal(listObserved({ channel: "chat" }).length, 1);
  assert.equal(helps.length, 1);
  assert.equal(helps[0].points[0], "阿强：帮我订个会议室");
});

test("😀 他只回了个表情：不进见闻，但私聊那条「他回没回」收得到（主人 11-30）", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const bySession = { s1: [msg({ ts: 1200, self: true, name: "我", type: WX_TYPE.STICKER, content: "" })] };
  const client = fake([{ id: "s1", name: "阿强", isGroup: false }], bySession);
  const got: WxMessage[][] = [];
  await ingestOnce({ client, groups: new Set(), now: 1_000_000 });
  await ingestOnce({ client, groups: new Set(), onPrivate: (_id, msgs) => { got.push([...msgs]); }, now: 1_300_000 });
  assert.equal(countObserved(), 0, "表情没字，不进见闻");
  assert.equal(got.length, 1);
  assert.equal(got[0][0].type, WX_TYPE.STICKER);
});

test("😀 对方的话 + 他回的表情同一批：交给回复那条的里面带着表情，按时间排", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const bySession = { s1: [msg({ ts: 1200, content: "周六去吗" }), msg({ ts: 1210, self: true, name: "我", type: WX_TYPE.STICKER, content: "" })] };
  const client = fake([{ id: "s1", name: "阿强", isGroup: false }], bySession);
  const got: WxMessage[][] = [];
  await ingestOnce({ client, groups: new Set(), now: 1_000_000 });
  await ingestOnce({ client, groups: new Set(), onPrivate: (_id, msgs) => { got.push([...msgs]); }, now: 1_300_000 });
  assert.deepEqual(got[0].map((m) => m.ts), [1200, 1210]);
});

test("🖼 判待办前等图看完：看完就回；看不成很快回；一直不回到点也回（11-30）", async () => {
  const { setSenseDeps, _setSenseCache } = await import("./mediaSense");
  const { waitSensed } = await import("./source");
  const pic = (md5: string): WxMessage => msg({ ts: 1, type: WX_TYPE.IMAGE, content: "[图片]", media: { kind: "image", md5, localPath: `p/${md5}.dat`, fileName: "" } });
  _setSenseCache({});
  let seen = 0;
  setSenseDeps({ async fetchBytes() { return Buffer.from([0xff, 0xd8, 1]); }, async seeImage() { seen++; return { text: "值班名单", desc: "表格", w: 1000, h: 1000 }; }, async readFile() { return ""; } });
  await waitSensed([pic("w1"), msg({ ts: 2 })], 5_000);
  assert.equal(seen, 1, "看完才回");
  setSenseDeps({ async fetchBytes() { throw new Error("连不上"); }, async seeImage() { throw new Error("x"); }, async readFile() { return ""; } });
  const t0 = Date.now(); await waitSensed([pic("w2")], 5_000);
  assert.ok(Date.now() - t0 < 2_000, "看不成不会等满");
  setSenseDeps({ fetchBytes: () => new Promise<Buffer>((r) => setTimeout(() => r(Buffer.from([0xff, 0xd8, 1])), 1_500)), async seeImage() { return { text: "", desc: "", w: 0, h: 0 }; }, async readFile() { return ""; } });
  const t1 = Date.now(); await waitSensed([pic("w3")], 300);
  assert.ok(Date.now() - t1 < 1_200, "到点就回，不等它看完");
  const { _drainSense } = await import("./mediaSense");
  await _drainSense();
  setSenseDeps(null); _setSenseCache(null);
});

test("💬 读完一个会话就存游标：一轮读到一半大脑重启，读过的会话不从头再读（不然提议 / 待办又问一遍）", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const sessions = [{ id: "s1", name: "阿强", isGroup: false }, { id: "s2", name: "老周", isGroup: false }];
  const bySession = { s1: [msg({ ts: 1200, content: "周五前把表发我" })], s2: [msg({ ts: 1250, name: "老周", content: "收到" })] };
  const base = fake(sessions, bySession);
  await ingestOnce({ client: base, groups: new Set(), now: 1_000_000 });
  let seenOnDisk: Record<string, number> = {};
  const client: PullClient = {
    ...base,
    async messages(id, since) {
      if (id === "s2") seenOnDisk = JSON.parse(fs.readFileSync(path.join(process.env.PARTITA_DATA_DIR || TMP, "wechat-cursors.json"), "utf8"));
      return base.messages(id, since);
    },
  };
  await ingestOnce({ client, groups: new Set(), now: 1_300_000 });
  assert.equal(seenOnDisk.s1, 1200, "第一个会话读完游标就落盘了");
  assert.equal(seenOnDisk.s2, 1000, "第二个还没读完，游标还在原处");
});

test("💬→✅ 同一句原话问过就不再问（不管当时记没记）：同一批消息被重读一遍、模型换了个标题也认得出", async () => {
  try { fs.rmSync(path.join(process.env.PARTITA_DATA_DIR || TMP, "screenrec-offers.json")); } catch {  }
  const { addChatTodoOffer, pendingOffers } = await import("../screenrec/offers");
  const at = Date.now() - 60_000;
  assert.equal(addChatTodoOffer("微信·阿强", [{ what: "周五前交表", quote: "周五前把表发我", mine: true }], at), 1);
  assert.equal(addChatTodoOffer("微信·阿强", [{ what: "周五把表格发给阿强", quote: "周五前把表 发我", mine: true }], at), 0, "同一句原话、换了标题");
  assert.equal(addChatTodoOffer("微信·阿强", [{ what: "下周五再交一次表", quote: "周五前把表发我", mine: true }], at + 3600_000), 1, "过了一小时又说了一遍＝新的一句");
  assert.equal(pendingOffers().filter((o) => o.source === "微信·阿强").length, 2);
});

test("💬 群聊默认不读；加进白名单才读", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const sessions = [{ id: "g1@chatroom", name: "项目群", isGroup: true }];
  const bySession = { "g1@chatroom": [msg({ ts: 1200, content: "谁跟进一下这个" })] };
  let client = fake(sessions, bySession);
  await ingestOnce({ client, groups: new Set(), now: 1_000_000 });
  const r1 = await ingestOnce({ client, groups: new Set(), now: 1_300_000 });
  assert.equal(r1.total, 0);
  client = fake(sessions, bySession);
  await ingestOnce({ client, groups: new Set(["g1@chatroom"]), now: 1_000_000 });
  const r2 = await ingestOnce({ client, groups: new Set(["g1@chatroom"]), now: 1_300_000 });
  assert.equal(r2.total, 1);
});

test("👥 他说了话才算：自己发的文字 / 引用 / 语音 / 图片 / 文件算；表情、系统消息、别人的话不算", () => {
  assert.equal(ownerSpoke(msg({ ts: 1, self: true, name: "我", content: "我来订" })), true);
  assert.equal(ownerSpoke(msg({ ts: 1, self: true, name: "我", type: WX_TYPE.QUOTE, content: "就这个" })), true);
  assert.equal(ownerSpoke(msg({ ts: 1, self: true, name: "我", type: WX_TYPE.VOICE, content: "[语音]" })), true);
  assert.equal(ownerSpoke(msg({ ts: 1, self: true, name: "我", type: WX_TYPE.STICKER, content: "[表情]" })), false);
  assert.equal(ownerSpoke(msg({ ts: 1, self: true, name: "我", type: WX_TYPE.SYSTEM, content: "你拍了拍某某" })), false);
  assert.equal(ownerSpoke(msg({ ts: 1, content: "@你 来一下" })), false, "别人@他不算");
});

test("👥 说话就自动勾：白名单外的群只看他说没说话；说了 → 勾上、这批照常读进来；没说 → 内容不读", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const sessions = [{ id: "g2@chatroom", name: "羽毛球群", isGroup: true, lastAt: 99_999 }];
  const bySession: Record<string, WxMessage[]> = { "g2@chatroom": [msg({ ts: 1100, name: "小鹿", content: "周六谁打球" })] };
  const client = fake(sessions, bySession);
  const joins: string[] = [];
  const autoGroups = { off: new Set<string>(), onJoin: (s: { id: string }) => { joins.push(s.id); }, everyMs: 0 };
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_000_000 });
  const r1 = await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_200_000 });
  assert.equal(r1.total, 0);
  assert.equal(joins.length, 0);
  assert.equal(countObserved(), 0, "没勾上的群，内容一句不进见闻");
  bySession["g2@chatroom"].push(msg({ ts: 1300, name: "小鹿", content: "场地我来订吗" }), msg({ ts: 1310, self: true, name: "我", content: "我订吧，两点" }));
  const r2 = await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_400_000 });
  assert.deepEqual(joins, ["g2@chatroom"]);
  assert.equal(r2.total, 2, "1100 那句已经看过了，不再读；1300 和 1310 读进来");
});

test("👥 新建群首次见到不吞刚发的文件：大脑已在跑、群在 2 小时内刚活跃且他说过话/发过文件 → 首轮即自动勾上并读入", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const dir = process.env.PARTITA_DATA_DIR || TMP;
  const now = 1_700_000_000_000;
  const nowSec = Math.floor(now / 1000);
  fs.writeFileSync(path.join(dir, "wechat-cursors.json"), JSON.stringify({ old_dm: nowSec - 600 }));
  const sessions = [
    { id: "old_dm", name: "老友", isGroup: false, lastAt: nowSec - 600 },
    { id: "new_active@chatroom", name: "临时审核群", isGroup: true, lastAt: nowSec - 60 },
    { id: "new_silent@chatroom", name: "别人的新群", isGroup: true, lastAt: nowSec - 60 },
  ];
  const bySession: Record<string, WxMessage[]> = {
    old_dm: [],
    "new_active@chatroom": [
      msg({ ts: nowSec - 300, name: "组长", content: "材料都在这儿核一下" }),
      msg({ ts: nowSec - 60, self: true, name: "我", type: WX_TYPE.FILE, content: "[文件] 审核汇总表.xlsx" }),
    ],
    "new_silent@chatroom": [
      msg({ ts: nowSec - 60, name: "路人", content: "大家好" }),
    ],
  };
  const client = fake(sessions, bySession);
  const joins: string[] = [];
  const autoGroups = { off: new Set<string>(), onJoin: (s: { id: string }) => { joins.push(s.id); }, everyMs: 0 };
  const r = await ingestOnce({ client, groups: new Set(), autoGroups, now });
  assert.deepEqual(joins, ["new_active@chatroom"], "新建群里发过文件，首轮就自动勾上");
  assert.equal(r.bySession["new_active@chatroom"], 2, "新建群里的讨论和发出的文件首轮即读入，不被游标吞掉");
  assert.equal(r.bySession["new_silent@chatroom"], undefined, "他没说话的新群仍不读内容");
});

test("👥 他亲手取消过的群：他再说话也不自动勾", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const sessions = [{ id: "g3@chatroom", name: "旧班群", isGroup: true, lastAt: 99_999 }];
  const bySession: Record<string, WxMessage[]> = { "g3@chatroom": [] };
  const client = fake(sessions, bySession);
  const joins: string[] = [];
  const autoGroups = { off: new Set(["g3@chatroom"]), onJoin: (s: { id: string }) => { joins.push(s.id); }, everyMs: 0 };
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_000_000 });
  bySession["g3@chatroom"].push(msg({ ts: 1200, self: true, name: "我", content: "收到" }));
  const r = await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_300_000 });
  assert.equal(r.total, 0);
  assert.equal(joins.length, 0);
});

test("👥 不倒灌：勾过又取消的群留着旧游标 —— 自动看的时候不拿它用，自动勾上后从勾上那一刻读", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const dir = process.env.PARTITA_DATA_DIR || TMP;
  fs.writeFileSync(path.join(dir, "wechat-cursors.json"), JSON.stringify({ "g4@chatroom": 100 }));
  const sessions = [{ id: "g4@chatroom", name: "社团群", isGroup: true, lastAt: 99_999 }];
  const bySession: Record<string, WxMessage[]> = { "g4@chatroom": [msg({ ts: 500, name: "阿杰", content: "很久以前的话" })] };
  const client = fake(sessions, bySession);
  const autoGroups = { off: new Set<string>(), onJoin: () => {  }, everyMs: 0 };
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_000_000 });
  bySession["g4@chatroom"].push(msg({ ts: 1200, self: true, name: "我", content: "我也去" }));
  const r = await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_300_000 });
  assert.equal(r.total, 1, "500 那句不倒灌，只读 1200");
  fs.writeFileSync(path.join(dir, "wechat-cursors.json"), JSON.stringify({ "g4@chatroom": 100 }));
  bySession["g4@chatroom"].push(msg({ ts: 1900, name: "阿杰", content: "勾上之前的话" }), msg({ ts: 2100, name: "阿杰", content: "勾上之后的话" }));
  const r2 = await ingestOnce({ client, groups: new Set(["g4@chatroom"]), joinedAt: { "g4@chatroom": 2_000_000 }, now: 2_200_000 });
  assert.equal(r2.total, 1, "只读勾上之后的 2100");
});

test("👥 省着看：没有最后时间的群不问（这阵子没新消息）；同一个群半小时内不重复看；勾上的群先读", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const asked: string[] = [];
  const sessions = [
    { id: "g9@chatroom", name: "没动静的群", isGroup: true },
    { id: "g10@chatroom", name: "热闹的群", isGroup: true, lastAt: 99_999 },
    { id: "s9", name: "阿强", isGroup: false, lastAt: 99_999 },
  ];
  const base = fake(sessions, { "g10@chatroom": [], s9: [] });
  const client: PullClient = { ...base, async messages(id, since) { asked.push(id); return base.messages(id, since); } };
  const autoGroups = { off: new Set<string>(), onJoin: () => {  } };
  const T = 1_000_000, MIN = 60_000;
  await ingestOnce({ client, groups: new Set(), autoGroups, now: T });
  await ingestOnce({ client, groups: new Set(), autoGroups, now: T + MIN });
  await ingestOnce({ client, groups: new Set(), autoGroups, now: T + 11 * MIN });
  assert.deepEqual(asked, ["s9", "g10@chatroom", "s9"], "没时间的 g9 从不问；g10 半小时内不再看");
  await ingestOnce({ client, groups: new Set(), autoGroups, now: T + 32 * MIN });
  assert.deepEqual(asked.slice(3), ["s9", "g10@chatroom"], "过了半小时再看 g10");
});

test("👥 一轮最多真去取 6 个没勾的群，剩下的下一轮先看", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const ids = Array.from({ length: 8 }, (_, i) => `h${i}@chatroom`);
  const sessions = ids.map((id, i) => ({ id, name: `兴趣群${i}`, isGroup: true, lastAt: 99_999 }));
  const base = fake(sessions, Object.fromEntries(ids.map((id) => [id, []])));
  const asked: string[] = [];
  const client: PullClient = { ...base, async messages(id, since) { asked.push(id); return base.messages(id, since); } };
  const autoGroups = { off: new Set<string>(), onJoin: () => {  } };
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 5_000_000 });
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 5_060_000 });
  assert.equal(asked.length, PROBES_PER_ROUND);
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 5_120_000 });
  assert.deepEqual(new Set(asked), new Set(ids), "第二轮把剩下的 2 个看了（看过的半小时内不再看）");
  assert.equal(asked.length, 8);
});

test("💤 安静的私聊（没有最后时间）到点那轮才问；带时间的（最近一天来过消息）每轮都问", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const asked: string[] = [];
  const sessions = [
    { id: "q1", name: "老同学", isGroup: false },
    { id: "a1", name: "室友", isGroup: false, lastAt: 99_999 },
  ];
  const base = fake(sessions, { q1: [], a1: [] });
  const client: PullClient = { ...base, async messages(id, since) { asked.push(id); return base.messages(id, since); } };
  const T = 1_000_000, MIN = 60_000, quietEveryMs = 3 * 60 * MIN;
  await ingestOnce({ client, groups: new Set(), quietEveryMs, now: T });
  await ingestOnce({ client, groups: new Set(), quietEveryMs, now: T + 10 * MIN });
  assert.deepEqual(asked, ["a1"]);
  await ingestOnce({ client, groups: new Set(), quietEveryMs, now: T + 181 * MIN });
  assert.deepEqual(asked, ["a1", "q1", "a1"]);
  await ingestOnce({ client, groups: new Set(), quietEveryMs: 1, now: T + 182 * MIN });
  assert.deepEqual(asked.slice(3), ["q1", "a1"]);
  await ingestOnce({ client, groups: new Set(), quietEveryMs, now: T + 190 * MIN });
  assert.deepEqual(asked.slice(5), ["a1"]);
});

test("💤 没时间的私聊里：我们读到的最后一条在最近 N 天的（常聊的）每轮都问，更久没聊的才等 3 小时", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const DAY = 86400, nowSec = 100 * DAY;
  fs.writeFileSync(path.join(process.env.PARTITA_DATA_DIR || TMP, "wechat-cursors.json"),
    JSON.stringify({ chatty: nowSec - 5 * DAY, quiet: nowSec - 40 * DAY }));
  fs.writeFileSync(path.join(process.env.PARTITA_DATA_DIR || TMP, "wechat-quiet.json"), JSON.stringify({ at: nowSec * 1000 - 60_000 }));
  const asked: string[] = [];
  const base = fake([{ id: "chatty", name: "常聊的", isGroup: false }, { id: "quiet", name: "久没聊的", isGroup: false }], { chatty: [], quiet: [] });
  const client: PullClient = { ...base, async messages(id, since) { asked.push(id); return base.messages(id, since); } };
  await ingestOnce({ client, groups: new Set(), quietEveryMs: 3 * 3600_000, activeDays: 14, now: nowSec * 1000 });
  assert.deepEqual(asked, ["chatty"]);
});

test("👥 回头找近两周：他说过话、没勾、没取消过的群勾上；只有别人说话的、取消过的、两周没动静的不勾", async () => {
  clean();
  saveWechatConfig({ enabled: true, groupsOff: ["g7@chatroom"] });
  const now = 30 * 86400_000;
  const day = 86400;
  const nowSec = now / 1000;
  const sessions = [
    { id: "g5@chatroom", name: "新建的小组群", isGroup: true, lastAt: nowSec - day },
    { id: "g6@chatroom", name: "只看不说的群", isGroup: true, lastAt: nowSec - day },
    { id: "g7@chatroom", name: "取消过的群", isGroup: true, lastAt: nowSec - day },
    { id: "g8@chatroom", name: "早就不动的群", isGroup: true, lastAt: nowSec - 20 * day },
  ];
  const client = fake(sessions, {
    "g5@chatroom": [msg({ ts: nowSec - 3 * day, self: true, name: "我", content: "我负责第二部分" })],
    "g6@chatroom": [msg({ ts: nowSec - 2 * day, name: "阿杰", content: "通知一下" })],
    "g7@chatroom": [msg({ ts: nowSec - 2 * day, self: true, name: "我", content: "好" })],
    "g8@chatroom": [msg({ ts: nowSec - 20 * day, self: true, name: "我", content: "好" })],
  });
  const joined = await scanPastGroups(now, client);
  assert.deepEqual(joined, ["新建的小组群"]);
  const cfg = wechatConfig();
  assert.deepEqual(cfg.groups, ["g5@chatroom"]);
  assert.equal(cfg.groupsAuto["g5@chatroom"], now, "记的是勾上的时刻，读从这一刻起");
  clean();
});

test("💬 游标前进：同一条不会被读第二遍", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const client = fake([{ id: "s1", name: "阿强", isGroup: false }], { s1: [msg({ ts: 1200 })] });
  await ingestOnce({ client, groups: new Set(), now: 1_000_000 });
  const a = await ingestOnce({ client, groups: new Set(), now: 1_300_000 });
  const b = await ingestOnce({ client, groups: new Set(), now: 1_600_000 });
  assert.equal(a.total, 1);
  assert.equal(b.total, 0);
});

test("💬 开关：默认关；配置 enabled 或 env=1 才开，env=0 一票否决", () => {
  clean();
  assert.equal(wechatOn(), false);
  saveWechatConfig({ enabled: true });
  assert.equal(wechatOn(), true);
  process.env.PARTITA_WECHAT = "0";
  assert.equal(wechatOn(), false);
  delete process.env.PARTITA_WECHAT;
  clean();
});

test("💬 防御式解析：字段缺了/类型不对不抛、尽量多救", () => {
  assert.deepEqual(parseSessions(null), []);
  assert.deepEqual(parseSessions({ sessions: "x" }), []);
  const ss = parseSessions({ sessions: [{ id: "a", name: "甲" }, { id: "g@chatroom" }, { name: "没id" }, 42] });
  assert.equal(ss.length, 2);
  assert.equal(ss[0].isGroup, false);
  assert.equal(ss[1].isGroup, true);
  assert.equal(ss[1].name, "g@chatroom");

  const mm = parseMessages({ messages: [
    { platformMessageId: "0:7", sender: "wxid_a", accountName: "甲", timestamp: 1200, type: 0, content: "你好" },
    { accountName: "我", timestamp: 1300, type: 0, content: "嗯" },
    "坏的",
  ], sync: { hasMore: false, nextSince: 1300 } }, 1000);
  assert.equal(mm.messages.length, 2);
  assert.equal(mm.messages[0].self, false);
  assert.equal(mm.messages[1].self, true);
  assert.equal(mm.nextSince, 1300);
});

test("💬 HTTP 客户端：按协议路径请求，解析真 JSON 结构（跑个本机桩服务）", async () => {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname.endsWith("/sessions")) {
      res.end(JSON.stringify({ sessions: [{ id: "s1", name: "阿强", type: "private", messageCount: 3 }] }));
    } else if (/\/sessions\/.+\/messages$/.test(u.pathname)) {
      assert.equal(u.searchParams.get("format"), "chatlab");
      assert.equal(u.searchParams.get("since"), "1000");
      res.end(JSON.stringify({ messages: [{ platformMessageId: "0:9", sender: "wxid_a", accountName: "阿强", timestamp: 1200, type: 0, content: "在吗" }], sync: { hasMore: false, nextSince: 1200 } }));
    } else { res.statusCode = 404; res.end(JSON.stringify({ error: "not found" })); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  try {
    const client = httpPullClient(`http://127.0.0.1:${port}/api/v1`);
    const ss = await client.sessions();
    assert.equal(ss.length, 1);
    assert.equal(ss[0].name, "阿强");
    const b = await client.messages("s1", 1000);
    assert.equal(b.messages.length, 1);
    assert.equal(b.messages[0].content, "在吗");
    assert.equal(b.nextSince, 1200);
  } finally { server.close(); }
});

test("💬 describeDbDir：统计目录下文件总大小、取最新的改动时间（认账号用）", async () => {
  const { describeDbDir } = await import("./source");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wxdb-"));
  fs.mkdirSync(path.join(root, "message"));
  fs.writeFileSync(path.join(root, "message", "a.db"), Buffer.alloc(100));
  fs.writeFileSync(path.join(root, "b.db"), Buffer.alloc(50));
  const old = new Date("2025-01-01T00:00:00Z");
  fs.utimesSync(path.join(root, "b.db"), old, old);
  const info = describeDbDir(root);
  assert.equal(info.bytes, 150);
  assert.ok(info.lastAt && info.lastAt > old.getTime(), "最新时间来自 message/a.db，不是旧的 b.db");
  assert.deepEqual(describeDbDir(path.join(root, "不存在")), { path: path.join(root, "不存在"), lastAt: null, bytes: 0 });
});

test("💬 会话带了最后消息时间、又不比游标新 → 不去问（以前 4800 个挨个问，一遍 7 分钟）", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  let asked = 0;
  const sessions = [
    { id: "quiet", name: "安静的", isGroup: false, lastAt: 900 },
    { id: "busy", name: "有新消息的", isGroup: false, lastAt: 1200 },
  ];
  const client: PullClient = {
    async health() { return true; },
    async sessions() { return sessions; },
    async messages(id, since) {
      asked++;
      const all = id === "busy" ? [msg({ ts: 1200, name: "乙", content: "明天开会" })].filter((m) => m.ts > since) : [];
      return { messages: all, nextSince: all.reduce((mx, m) => Math.max(mx, m.ts), since), hasMore: false };
    },
  };
  await ingestOnce({ client, groups: new Set(), now: 1_000_000 });
  assert.equal(asked, 0);
  const r = await ingestOnce({ client, groups: new Set(), now: 1_300_000 });
  assert.equal(asked, 1, "只问了有新消息的那一个");
  assert.equal(r.total, 1);
});

test("💬 splitByTime：隔超过 10 分钟另起一段；一段拉过 30 分钟也另起", () => {
  const ts = (xs: number[]) => xs.map((t) => ({ ts: t }));
  assert.deepEqual(splitByTime(ts([0, 60, 120])).map((s) => s.length), [3]);
  assert.deepEqual(splitByTime(ts([0, 60, 60 + 11 * 60])).map((s) => s.length), [2, 1]);
  const chain = Array.from({ length: 8 }, (_, i) => i * 9 * 60);
  assert.ok(splitByTime(ts(chain)).every((seg) => seg[seg.length - 1].ts - seg[0].ts <= 30 * 60));
  assert.deepEqual(splitByTime([]), []);
});

test("💬 一批消息跨好几小时：见闻按段记，每段是自己的时间；提议帮忙只想一次（2026-10-09 真机：今天中午的话被记成昨晚）", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const day = 1_000;
  const bySession = { s1: [
    msg({ ts: day + 100, name: "丙", content: "晚上开会吗" }),
    msg({ ts: day + 160, name: "丙", content: "八点" }),
    msg({ ts: day + 14 * 3600, name: "丙", content: "第二天中午这句" }),
  ] };
  const client = fake([{ id: "s1", name: "丙", isGroup: false }], bySession);
  let helps = 0;
  await ingestOnce({ client, groups: new Set(), now: day * 1000 });
  const r = await ingestOnce({ client, groups: new Set(), now: (day + 15 * 3600) * 1000, onHelp: () => { helps++; } });
  assert.equal(r.total, 3);
  assert.equal(helps, 1, "一个会话只提议一次");
  const items = listObserved({ channel: "chat" });
  const noon = items.find((it) => it.statement.includes("第二天中午这句"))!;
  const eve = items.find((it) => it.statement.includes("八点"))!;
  assert.equal(noon.fromMs, (day + 14 * 3600) * 1000, "中午那句记的是它自己的时间");
  assert.equal(eve.fromMs, (day + 100) * 1000);
  assert.notEqual(noon.groupId, eve.groupId, "不是同一段");
});

test("💬 开机第一次自动读：过期了就两分钟后补读，没过期就等到满一个周期", async () => {
  const { firstWechatPollDelay } = await import("./source");
  const H = 60 * 60_000, P = 6 * H, now = 100 * H;
  assert.equal(firstWechatPollDelay(null, now, P), 2 * 60_000, "从没读过");
  assert.equal(firstWechatPollDelay(now - 20 * H, now, P), 2 * 60_000, "昨天读的，早过期了");
  assert.equal(firstWechatPollDelay(now - 1 * H, now, P), 5 * H, "一小时前刚读，等剩下的五小时");
  assert.equal(firstWechatPollDelay(now - P + 30_000, now, P), 2 * 60_000, "快到点了也至少等两分钟（等工具拉起来）");
});

test("💬 下一批带上前面几句当上下文（他说「我周六去取」是取什么，得看前面）", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const bySession: Record<string, ReturnType<typeof msg>[]> = { s9: [msg({ ts: 1200, name: "阿珍", content: "快递到驿站了" })] };
  const client = fake([{ id: "s9", name: "阿珍", isGroup: false }], bySession);
  const befores: (string[] | undefined)[] = [];
  const onHelp = (seg: { before?: string[] }) => { befores.push(seg.before); };
  await ingestOnce({ client, groups: new Set(), onHelp, now: 1_000_000 });
  await ingestOnce({ client, groups: new Set(), onHelp, now: 1_300_000 });
  bySession.s9 = [msg({ ts: 1400, self: true, name: "我", content: "我周六上午去取" })];
  await ingestOnce({ client, groups: new Set(), onHelp, now: 1_500_000 });
  assert.deepEqual(befores[0], []);
  assert.deepEqual(befores[1], ["阿珍：快递到驿站了"]);
});

test("🖼 一张图的上下文 = 前后各几句（不含它自己），之后的标出来", () => {
  const list = [
    msg({ ts: 1, name: "阿珍", content: "明天去哪吃" }),
    msg({ ts: 2, name: "阿强", content: "这家怎么样" }),
    msg({ ts: 3, name: "阿强", type: WX_TYPE.IMAGE, content: "" }),
    msg({ ts: 4, name: "阿珍", content: "看着不错，几点" }),
  ];
  assert.equal(chatContextAround(list, 2), "阿珍：明天去哪吃 / 阿强：这家怎么样 / （图之后） / 阿珍：看着不错，几点");
  assert.equal(chatContextAround(list, 0, 1), "（图之后） / 阿强：这家怎么样");
  assert.equal(chatContextAround([list[2]], 0), "");
});

test("👥 自动勾群回捞前文：通知先发被探测跳过、主人后回「1」触发加群时，before 仍带上通知正文且不倒灌见闻库", async () => {
  clean(); assert.ok(initObserved(":memory:"));
  const sessions = [{ id: "cls@chatroom", name: "选修班群", isGroup: true, lastAt: 99_999 }];
  const bySession: Record<string, WxMessage[]> = {
    "cls@chatroom": [msg({ ts: 1100, name: "班委小周", content: "投票改方案了，可以自己提前去投，投完回1" })],
  };
  const client = fake(sessions, bySession);
  const joins: string[] = [];
  const helped: { points: string[]; before?: string[] }[] = [];
  const autoGroups = { off: new Set<string>(), onJoin: (s: { id: string }) => { joins.push(s.id); }, everyMs: 0 };
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_000_000 });
  const r1 = await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_200_000 });
  assert.equal(r1.total, 0);
  assert.equal(joins.length, 0);

  bySession["cls@chatroom"].push(msg({ ts: 1500, self: true, name: "我", content: "1" }));
  const r2 = await ingestOnce({
    client, groups: new Set(), autoGroups, now: 1_600_000,
    onHelp: (seg) => { helped.push({ points: seg.points, before: seg.before }); },
  });
  assert.deepEqual(joins, ["cls@chatroom"]);
  assert.equal(r2.total, 1, "只把新回复入见闻库，不把旧消息倒灌进去");
  assert.equal(helped.length, 1);
  assert.deepEqual(helped[0].points, ["我（主人自己）：1"]);
  assert.deepEqual(helped[0].before, ["班委小周：投票改方案了，可以自己提前去投，投完回1"], "before 捞回了被探测游标跳过的群通知");
});

test("⏱ 未勾冷门大群探测超时自动指数退避且单轮封顶，不拖垮私聊读取（2026-12-11）", async () => {
  const { _resetProbeBackoffForTest, PROBE_FAIL_BASE_MS } = await import("./source");
  clean(); assert.ok(initObserved(":memory:"));
  _resetProbeBackoffForTest();
  const calls: string[] = [];
  const sessions = [
    { id: "dm_friend", name: "好友甲", isGroup: false, lastAt: 2000 },
    { id: "g1@chatroom", name: "超大群1", isGroup: true, lastAt: 2000 },
    { id: "g2@chatroom", name: "超大群2", isGroup: true, lastAt: 2000 },
    { id: "g3@chatroom", name: "超大群3", isGroup: true, lastAt: 2000 },
  ];
  const client: PullClient = {
    async health() { return true; },
    async sessions() { return sessions; },
    async messages(id) {
      calls.push(id);
      if (id === "dm_friend") return { messages: [msg({ ts: 1500, name: "好友甲", content: "明天见" })], nextSince: 1500, hasMore: false };
      throw new Error("The operation was aborted due to timeout");
    },
  };
  const autoGroups = { off: new Set<string>(), onJoin: () => {}, everyMs: 0 };
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_000_000 });
  calls.length = 0;

  const r1 = await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_600_000 });
  assert.equal(r1.total, 1, "私聊消息不受未勾大群超时影响");
  assert.equal(calls.includes("dm_friend"), true);
  assert.equal(calls.filter((x) => x.endsWith("@chatroom")).length, 2, "单轮最多容忍 2 次未勾群超时");

  _resetProbeBackoffForTest(true);
  calls.length = 0;
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_600_000 + 10 * 60_000 });
  assert.equal(calls.includes("g1@chatroom"), false, "g1 重启后仍应在 2h 退避期内跳过");
  assert.equal(calls.includes("g2@chatroom"), false, "g2 重启后仍应在 2h 退避期内跳过");
  assert.equal(calls.includes("g3@chatroom"), true, "未超时过的 g3 正常轮到探测");

  calls.length = 0;
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_600_000 + PROBE_FAIL_BASE_MS + 60_000 });
  assert.equal(calls.includes("g1@chatroom"), true, "退避期满后应恢复探测");
  _resetProbeBackoffForTest();
});

test("🖼 主人自己发的图片也走看图感知：等图看完再交给 onHelp，不再永久卡在「[图片·还没看]」（2026-12-15）", async () => {
  const { setSenseDeps, _setSenseCache, _drainSense } = await import("./mediaSense");
  const { ensureSenseDeps } = await import("./source");
  clean(); assert.ok(initObserved(":memory:"));
  ensureSenseDeps();
  _setSenseCache({});
  let seen = 0;
  setSenseDeps({
    async fetchBytes() { return Buffer.from([0xff, 0xd8, 1]); },
    async seeImage() { seen++; return { text: "考场座位表 12号 林某 C201", desc: "考试座位截图", w: 800, h: 400 }; },
    async readFile() { return ""; },
  });
  const bySession = {
    s1: [
      msg({ ts: 1200, self: true, name: "我", content: "1.8上午9点C201考试" }),
      msg({ ts: 1210, self: true, name: "我", type: WX_TYPE.IMAGE, content: "[图片]", media: { kind: "image", md5: "self_img_1", localPath: "p/self_img_1.dat", fileName: "" } }),
    ],
  };
  const client = fake([{ id: "s1", name: "课程群", isGroup: true }], bySession);
  const helps: string[][] = [];
  await ingestOnce({ client, groups: new Set(["s1"]), now: 1_000_000 });
  await new Promise<void>((resolve) => {
    void ingestOnce({
      client, groups: new Set(["s1"]), now: 1_300_000,
      onHelp: (seg) => { helps.push(seg.points); resolve(); },
    });
  });
  await _drainSense();
  setSenseDeps(null); _setSenseCache(null);
  assert.equal(seen, 1, "主人自己发的图也排队看图");
  assert.equal(helps.length, 1);
  assert.ok(helps[0].some((p) => p.includes("考场座位表 12号 林某 C201")), "onHelp 拿到的是看懂后的图片文字，而非「还没看」");
});

test("📢 未勾项目/课程群出现 @所有人 交办任务时自动勾群不漏抽；推广/粉丝福利群 @所有人 严格拦截", async () => {
  const { urgentAllTaskInGroup } = await import("./source");
  clean(); assert.ok(initObserved(":memory:"));

  assert.ok(urgentAllTaskInGroup(
    { isGroup: true, name: "课程项目协作群" },
    [msg({ ts: 1200, name: "组长甲", content: "麻烦大家把上次的任务完成后发在群里 @所有人" })],
  ));
  assert.equal(urgentAllTaskInGroup(
    { isGroup: true, name: "品牌粉丝福利44群" },
    [msg({ ts: 1200, name: "客服", content: "@所有人 领券下单任务福利秒杀" })],
  ), undefined, "粉丝福利群绝不自动勾上");
  assert.equal(urgentAllTaskInGroup(
    { isGroup: true, name: "某主播水友2群" },
    [msg({ ts: 1200, name: "房管", content: "@全体成员 今晚开播直播间见" })],
  ), undefined, "主播水友群开播通知绝不自动勾上");

  const sessions = [
    { id: "proj1@chatroom", name: "课题小组群", isGroup: true, lastAt: 2000 },
    { id: "promo1@chatroom", name: "团购优惠福利群", isGroup: true, lastAt: 2000 },
    { id: "muted1@chatroom", name: "已取消项目群", isGroup: true, lastAt: 2000 },
  ];
  const bySession: Record<string, WxMessage[]> = {
    "proj1@chatroom": [msg({ ts: 1200, name: "组长甲", content: "麻烦大家把上次的任务完成后发在群里 @所有人" })],
    "promo1@chatroom": [msg({ ts: 1200, name: "店长", content: "@所有人 满减领券任务发在群里" })],
    "muted1@chatroom": [msg({ ts: 1200, name: "组长乙", content: "麻烦大家把上次的任务完成后发在群里 @所有人" })],
  };
  const joins: string[] = [];
  const helps: string[] = [];
  const autoGroups = { off: new Set(["muted1@chatroom"]), onJoin: (s: { id: string }) => { joins.push(s.id); }, everyMs: 0 };
  const client = fake(sessions, bySession);
  await ingestOnce({ client, groups: new Set(), autoGroups, now: 1_000_000 });
  const r = await ingestOnce({
    client, groups: new Set(), autoGroups, now: 1_300_000,
    onHelp: (seg) => { helps.push(`${seg.from}:${seg.points.join("|")}`); },
  });
  assert.deepEqual(joins, ["proj1@chatroom"], "只有非推广且未手动取消的项目群自动勾上");
  assert.equal(r.total, 1);
  assert.ok(helps[0]?.includes("麻烦大家把上次的任务完成后发在群里"), "首轮 @所有人 交办消息不再被探针游标吞掉");
});

test("📢 课程群 @所有人 携带电脑/随堂作业触发自动勾群，回头找群也自动勾上在修课表课程群", async () => {
  const { urgentAllTaskInGroup } = await import("./source");
  clean();
  saveWechatConfig({ enabled: true, groupsOff: ["off_course@chatroom"] });

  assert.ok(
    urgentAllTaskInGroup(
      { isGroup: true, name: "企业经营实务" },
      [msg({ ts: 1200, name: "赵助教", content: "@所有人 各位同学，本课程考核将以随堂作业的形式进行。请大家在后面的课程中均携带电脑。" })],
      [],
      ["企业经营实务1班"],
    ),
    "课程群携带电脑/随堂作业通知应触发自动勾群",
  );

  const now = 30 * 86400_000;
  const day = 86400;
  const nowSec = now / 1000;
  const sessions = [
    { id: "course1@chatroom", name: "企业经营实务", isGroup: true, lastAt: nowSec - day },
    { id: "off_course@chatroom", name: "技术评估方法", isGroup: true, lastAt: nowSec - day },
    { id: "silent_other@chatroom", name: "只看不说的闲聊群", isGroup: true, lastAt: nowSec - day },
  ];
  const client = fake(sessions, {
    "course1@chatroom": [msg({ ts: nowSec - 2 * day, name: "赵助教", content: "@所有人 各位同学，下次课请大家携带电脑" })],
    "off_course@chatroom": [msg({ ts: nowSec - 2 * day, name: "吴老师", content: "@所有人 下周交报告" })],
    "silent_other@chatroom": [msg({ ts: nowSec - 2 * day, name: "路人", content: "大家好" })],
  });
  const joined = await scanPastGroups(now, client, ["企业经营实务1班", "技术评估方法1班"]);
  assert.deepEqual(joined, ["企业经营实务"], "在修课表课程群即使主人未发言也会被勾上，但手动取消的群与无关群不勾");
  clean();
});
