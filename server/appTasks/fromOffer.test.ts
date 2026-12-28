import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { READY_STAGE_DIR, askSecOfOffer, chatIdOfOffer, folderForDeliverOffer, offerSentFiles, ownFilesSince, readyForOffer, stageReadyFiles } from "./fromOffer";

test("📁 会话 id 从提议 id 里还原；不是微信来的就空", () => {
  assert.equal(chatIdOfOffer("event:wx:12345@chatroom:1790000000"), "12345@chatroom");
  assert.equal(chatIdOfOffer("event:phone-mic:1790000000"), "");
});

test("📁 要交文件的提议点了去办 → 任务文件夹：任务书写明要交什么、聊天原文进 素材/、他点头时说的进清单", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-offer-"));
  const at = Date.parse("2026-11-02T10:00:00+08:00");
  const r = await folderForDeliverOffer({
    id: "event:phone-mic:1", from: "微信群「读书会」", at, ask: "要我先帮你起草「海报版面」吗？", why: "他要交的：海报版面（PPT）",
    task: "起草「画读书会海报的版面和配图」，要交的是PPT", deliver: { files: "PPT", todo: "画读书会海报的版面和配图" },
    material: ["小周：海报分三份 ①写文案 ②画版面和配图 ③印刷对接", "我（主人自己）：2"],
  }, "好，先弄个初稿", at, root);
  assert.ok(r.folder.startsWith(root));
  const brief = fs.readFileSync(path.join(r.folder, "任务书.md"), "utf8");
  assert.match(brief, /要交的文件：PPT/);
  const src = path.join(r.folder, "素材");
  const raw = fs.readdirSync(src).find((n) => n.startsWith("聊天原文_"));
  assert.ok(raw, "聊天原文进了 素材/");
  assert.match(fs.readFileSync(path.join(src, raw!), "utf8"), /②画版面和配图/);
  assert.match(fs.readFileSync(path.join(src, "素材清单.md"), "utf8"), /主人点头时说的：「好，先弄个初稿」/);
  assert.match(r.instruction, /任务书\.md/);
  assert.deepEqual(r.files, [], "不是微信会话（或微信没开）就不取文件");
  fs.rmSync(root, { recursive: true, force: true });
});

test("📎 点去办前：提起这件以后他自己在那个聊天发过文件 → 找得到；对方发的、提起之前的不算", async () => {
  const f = (name: string, createTime: number, self: boolean) => ({ localId: createTime, name, md5: "x", localPath: "p", mediaType: 6, createTime, self });
  const offer = {
    id: "event:wx:wxid_demo01:1790000600", from: "微信·小林", at: 1790000900_000, ask: "要我先帮你整理「问卷数据」吗？", why: "",
    task: "起草「把问卷数据整理好发给小林」，要交的是表格", deliver: { files: "表格", todo: "把问卷数据整理好发给小林" },
  };
  assert.equal(askSecOfOffer(offer), 1790000600, "取聊天里提起的时刻，比提议早");
  assert.equal(askSecOfOffer({ id: "event:phone-mic:1", at: 1790000900_000 }), 1790000900);
  const files = [f("问卷汇总.xlsx", 1790003000, true), f("模板.xlsx", 1790002000, false), f("旧表.xlsx", 1790000100, true)];
  assert.deepEqual(ownFilesSince(files, askSecOfOffer(offer)).map((x) => x.name), ["问卷汇总.xlsx"]);
  const client = { async fileMessages() { return files; }, async fetchBytes() { return Buffer.from(""); } };
  assert.deepEqual((await offerSentFiles(offer, client)).map((x) => x.name), ["问卷汇总.xlsx"]);
  assert.deepEqual(await offerSentFiles({ ...offer, deliver: undefined }, client), [], "不是要交文件的不查");
  assert.deepEqual(await offerSentFiles({ ...offer, id: "event:phone-mic:1" }, client), [], "不是微信来的不查");
  const broken = { async fileMessages(): Promise<never> { throw new Error("连不上"); }, async fetchBytes() { return Buffer.from(""); } };
  assert.deepEqual(await offerSentFiles(offer, broken), [], "取不到当没有，照常办");
});

test("📦 点去办时：提议上记着的文件带过去；不是要交文件的不管", () => {
  const f = { path: String.raw`C:\demo\最终版\观测数据.zip`, name: "观测数据.zip", dir: String.raw`C:\demo\最终版`, mtime: 1790001000_000, size: 1, clue: "观测数据", where: "name" as const, final: true };
  const offer = {
    id: "event:wx:wxid_demo01:1790000600", from: "微信·小林", at: 1790000900_000, ask: "「观测数据.zip」像是已经做好了，要我核对一下是不是就交这份吗？", why: "",
    task: "核对「把观测数据发给小林」", deliver: { files: "表格", todo: "把观测数据发给小林" }, ready: { files: [f], done: true },
  };
  assert.deepEqual(readyForOffer(offer, 1790002000_000), { files: [f], done: true }, "文件索引没开：只用提议上记着的");
  assert.equal(readyForOffer({ ...offer, ready: undefined }, 1790002000_000), null);
  assert.equal(readyForOffer({ ...offer, deliver: undefined }, 1790002000_000), null);
});

test("📦 电脑里已有的成品自动只读复制进 素材/电脑里找到的/ 并登记清单，跳过可执行文件且不碰原件", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-stage-ready-"));
  const srcDir = path.join(root, "src");
  const folder = path.join(root, "task");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(path.join(folder, "素材"), { recursive: true });
  fs.writeFileSync(path.join(folder, "素材", "素材清单.md"), "# 素材清单\n\n## 文件\n\n（还没有）\n", "utf8");
  const csvPath = path.join(srcDir, "星图观测_补充.csv");
  const exePath = path.join(srcDir, "tool.exe");
  fs.writeFileSync(csvPath, "id,val\n1,42\n", "utf8");
  fs.writeFileSync(exePath, "binary", "utf8");
  try {
    const staged = stageReadyFiles([
      { path: csvPath, name: "星图观测_补充.csv", dir: srcDir, mtime: 1, size: 12, clue: "星图观测", where: "name", final: false },
      { path: exePath, name: "tool.exe", dir: srcDir, mtime: 1, size: 6, clue: "tool", where: "name", final: false },
    ], folder);
    assert.equal(staged.length, 1);
    assert.equal(staged[0].relPath, `${READY_STAGE_DIR}/星图观测_补充.csv`);
    assert.equal(fs.readFileSync(path.join(folder, "素材", READY_STAGE_DIR, "星图观测_补充.csv"), "utf8"), "id,val\n1,42\n");
    assert.match(fs.readFileSync(path.join(folder, "素材", "素材清单.md"), "utf8"), /原文件在「.*星图观测_补充\.csv」/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
