import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "node:test";
import Database from "better-sqlite3";
import { setPrivacy } from "../privacy";
import { recallShared, sharedLine, type SharedMemory } from "../sharedMemories";
import { decodeContent, recallLocal, searchTable, strongAnchors } from "./localRecall";
import { recallLines, replyPrompt } from "./replySuggest";

const PEER = "wxid_fake_lin";
const ME = "wxid_fake_me";
const TABLE = `Msg_${crypto.createHash("md5").update(PEER).digest("hex")}`;
const DAY = 86_400;
const T_OLD = 1_760_000_000;
const T_WINDOW = T_OLD + 200 * DAY;

function makeDecrypted(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-wxrecall-"));
  fs.mkdirSync(path.join(root, "message"));
  const d = new Database(path.join(root, "message", "message_0.db"));
  d.exec("CREATE TABLE Name2Id (user_name TEXT)");
  d.prepare("INSERT INTO Name2Id (rowid, user_name) VALUES (1, ?), (2, ?)").run(ME, PEER);
  d.exec(`CREATE TABLE [${TABLE}] (local_id INTEGER, server_id INTEGER, local_type INTEGER, sort_seq INTEGER, real_sender_id INTEGER, create_time INTEGER,
    status INTEGER, upload_status INTEGER, download_status INTEGER, server_seq INTEGER, origin_source INTEGER, source TEXT, message_content TEXT,
    compress_content TEXT, packed_info_data BLOB, WCDB_CT_message_content INTEGER, WCDB_CT_source INTEGER)`);
  const ins = d.prepare(`INSERT INTO [${TABLE}] (local_type, sort_seq, real_sender_id, create_time, message_content, WCDB_CT_message_content) VALUES (?, ?, ?, ?, ?, ?)`);
  let seq = 0;
  const say = (me: boolean, ts: number, text: string, compressed = false) =>
    ins.run(1, ++seq, me ? 1 : 2, ts, compressed ? zlib.zstdCompressSync(Buffer.from(text, "utf8")) : text, compressed ? 4 : 0);
  say(false, T_OLD, "周末要不要一起玩那个双人解谜");
  say(true, T_OLD + 60, "好啊 Steam 上打折我已经买了");
  say(false, T_OLD + 120, "那晚上八点开黑");
  say(false, T_OLD + 30 * DAY, "上次那个关卡 steam 成就我拿到了哈哈", true);
  say(true, T_OLD + 30 * DAY + 60, "牛啊");
  for (let i = 0; i < 400; i++) say(i % 2 === 0, T_OLD + 40 * DAY + i * 60, `日常闲聊第${i}句今天吃什么`, i % 3 === 0);
  say(false, T_WINDOW, "Steam 冬促什么时候开始来着");
  ins.run(3, ++seq, 2, T_OLD + 61, "<img Steam/>", 0);
  d.close();
  return root;
}

test("🔍 strongAnchors：英文专名 + 已知话题 / 共同记忆锚点里被提到的；不切中文两字词", () => {
  assert.deepEqual(strongAnchors(["今天上了Steam看到的那个"], ["月台回声", "steam"]), ["steam"]);
  assert.deepEqual(strongAnchors(["你还玩月台回声吗 the"], ["月台回声"]), ["月台回声"], "已知锚点照收，停用词 the 不收");
  assert.deepEqual(strongAnchors(["今天那个怎么样"], []), [], "纯中文泛词不当锚点");
});

test("🔍 decodeContent：明文原样、zstd 解开、坏的当空", () => {
  assert.equal(decodeContent("你好", 0), "你好");
  assert.equal(decodeContent(zlib.zstdCompressSync(Buffer.from("压缩的话")), 4), "压缩的话");
  assert.equal(decodeContent(Buffer.from("坏的"), 4), "");
});

test("🔍 本地单表反查：明文 + 压缩的都找得到；只找拟稿窗口之前的；各带前后一句；只读、< 20ms", () => {
  const root = makeDecrypted();
  try {
    const deps = { decrypted: root, ownerWxids: new Set([ME]) };
    assert.ok(recallLocal(PEER, ["Steam"], T_WINDOW, deps).lines.some((l) => l.hit), "冷启动也找得到");
    const t = performance.now();
    const r = recallLocal(PEER, ["Steam"], T_WINDOW, deps);
    const ms = performance.now() - t;
    const hits = r.lines.filter((l) => l.hit).map((l) => l.text);
    assert.ok(hits.includes("好啊 Steam 上打折我已经买了"), "明文那句（LIKE 不分大小写）");
    assert.ok(hits.includes("上次那个关卡 steam 成就我拿到了哈哈"), "压缩存的那句也解出来了");
    assert.ok(!r.lines.some((l) => l.text.includes("冬促")), "拟稿窗口里的不再给");
    assert.ok(!r.lines.some((l) => l.text.includes("<img")), "不是文字的不要");
    assert.ok(r.lines.some((l) => !l.hit && l.text === "周末要不要一起玩那个双人解谜"), "带上前一句");
    assert.equal(r.lines.find((l) => l.text.startsWith("好啊"))!.self, true, "认得出哪句是主人说的");
    assert.ok(ms < 20, `本地召回 ${ms.toFixed(1)}ms 应 < 20ms`);
    const lines = recallLines(r.lines, "老林");
    assert.ok(lines.some((l) => /^★ 我 \[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]：好啊 Steam/.test(l)));
    const w = new Database(path.join(root, "message", "message_0.db"));
    w.prepare(`INSERT INTO [${TABLE}] (local_type, sort_seq, real_sender_id, create_time, message_content, WCDB_CT_message_content) VALUES (1, 99999, 2, 1, 'x', 0)`).run();
    w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("🔍 不该读的时候一律不读：隐私模式 / 开关关了 / 群 / 没锚点 / 没解密库", () => {
  const root = makeDecrypted();
  const deps = { decrypted: root, ownerWxids: new Set([ME]) };
  try {
    setPrivacy(true);
    try { assert.deepEqual(recallLocal(PEER, ["Steam"], T_WINDOW, deps).lines, []); } finally { setPrivacy(false); }
    process.env.PARTITA_REPLY_LOCAL_RECALL = "0";
    try { assert.deepEqual(recallLocal(PEER, ["Steam"], T_WINDOW, deps).lines, []); } finally { delete process.env.PARTITA_REPLY_LOCAL_RECALL; }
    assert.deepEqual(recallLocal("123@chatroom", ["Steam"], T_WINDOW, deps).lines, []);
    assert.deepEqual(recallLocal(PEER, [], T_WINDOW, deps).lines, []);
    assert.deepEqual(recallLocal(PEER, ["Steam"], T_WINDOW, { ...deps, decrypted: null }).lines, []);
    assert.deepEqual(recallLocal("wxid_nobody", ["Steam"], T_WINDOW, deps).lines, [], "这人没有私聊表");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("🔍 大表也封顶：6 万句、要找的词不存在，预算 8ms → 整体远小于全表扫（真库 47 万句 LIKE 曾要 670ms）", () => {
  const d = new Database(":memory:");
  d.exec(`CREATE TABLE [${TABLE}] (local_type INTEGER, sort_seq INTEGER, real_sender_id INTEGER, create_time INTEGER, message_content TEXT, WCDB_CT_message_content INTEGER)`);
  d.exec(`CREATE INDEX ix ON [${TABLE}] (local_type, sort_seq)`);
  const ins = d.prepare(`INSERT INTO [${TABLE}] VALUES (1, ?, 2, ?, ?, 0)`);
  d.transaction(() => { for (let i = 0; i < 60_000; i++) ins.run(i, T_OLD + i, `第${i}句没什么特别的闲聊内容`); })();
  searchTable(d, TABLE, new Set(), ["不存在的词"], T_WINDOW, { budgetMs: 8 });
  const t = performance.now();
  assert.deepEqual(searchTable(d, TABLE, new Set(), ["不存在的词"], T_WINDOW, { budgetMs: 8 }), []);
  assert.ok(performance.now() - t < 30, `${(performance.now() - t).toFixed(1)}ms`);
  d.close();
});

test("🔍 searchTable：锚点里的 % _ 不当通配符", () => {
  const root = makeDecrypted();
  const d = new Database(path.join(root, "message", "message_0.db"), { readonly: true });
  try { assert.deepEqual(searchTable(d, TABLE, new Set([1]), ["%"], T_WINDOW).filter((l) => l.hit), []); }
  finally { d.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("🤝🔍 熟人分享型端到端（编造）：对方说「今天上了 Steam 看到的」→ 想起 60 天前一起玩过的 → 进提示词、引导第二种带一句共同记忆", () => {
  const longAgo = (T_OLD + 60) * 1000;
  const items: SharedMemory[] = [
    { id: 1, category: "game_played", summary: "一起在 Steam 上玩过双人解谜《月台回声》", anchors: ["月台回声", "双人解谜"], evidenceAt: longAgo, updatedAt: longAgo },
    { id: 2, category: "shared_place", summary: "一起去过湖边露营", anchors: ["湖边露营"], evidenceAt: longAgo, updatedAt: longAgo },
  ];
  const t = performance.now();
  const hits = recallShared(items, ["今天上了Steam看到的"]);
  assert.ok(performance.now() - t < 20);
  assert.equal(hits.length, 1);
  const p = replyPrompt({
    who: "老林", relation: "朋友", recent: ["老林 [11-28 20:00]：今天上了Steam看到的"], mine: ["哈哈行"], tone: [],
    sharedMemories: hits.map(sharedLine),
    oldRecall: ["★ 我 [2025-10-09 16:54]：好啊 Steam 上打折我已经买了"],
  });
  assert.match(p, /你们俩的长期共同记忆（核对过原话的事实/);
  assert.match(p, /一起玩过 \/ 买过的游戏：一起在 Steam 上玩过双人解谜《月台回声》/);
  assert.match(p, /从更早的私聊里联想到的旧话/);
  assert.match(p, /例外：对方是熟人.*对得上的分享 → 算需要/);
  assert.match(p, /挑【1 条】最贴的共同记忆自然带一句/);
  assert.match(p, /不编上面没有的经历/);
});
