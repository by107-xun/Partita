import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeFileIndexForTest, initFileIndex } from "./fileIndex";
import { openIndexDb } from "./fileIndexCore";
import {
  bodyTokens, dirTail, findReadyFiles, FRESH_PROBE_BUDGET_MS, FRESH_PROBE_MAX_DIRS, FRESH_PROBE_MAX_ENTRIES,
  looksDone, probeFreshReadyFiles, rankReady, readyBrief, readyLine, sharedClue, type ReadyFile,
} from "./readyFiles";
import type { TimetableEntry } from "./schedule/logic";
import { askAtOfGroup, deliverTopic, readyOfferFor } from "./goals/eventOffers";
import { type EventCard, _setEventCardFile, cardTopic, refreshCardFiles } from "./observed/eventCards";
import { folderForCard } from "./appTasks/fromOffer";

const NOW = Date.parse("2026-10-20T20:00:00+08:00");
const H = 3600_000;

test("📦 对上的那段：连着 3 个汉字以上或 3 个字母以上的英文词；格式词、太短的不算", () => {
  assert.equal(sharedClue("下课后把星图观测数据和脚本发给小林", "观测数据和脚本"), "观测数据和脚本");
  assert.equal(sharedClue("整理 Orion 观测记录", "orion_第二夜"), "orion");
  assert.equal(sharedClue("交一份 PPT 汇报", "汇总.pptx"), "", "ppt 只是格式；「汇报」才两个字");
  assert.equal(sharedClue("把问卷表发给他", "问卷"), "");
  assert.deepEqual(bodyTokens("把星图观测数据和脚本发给 Orion 组"), ["星图观测数据", "orion"], "按「把 / 和 / 发 / 给」切开，太短的段不要");
  assert.equal(dirTail(String.raw`C:\Users\demo\Desktop\天文社\输出\最终版`), String.raw`天文社\输出\最终版`);
});

test("📦 排名次：最终版那种地方的、提起以后才改的、对上得长的在前；做好了 = 提起以后改的，或者在最终版里而这件不是在现成的上改", () => {
  const f = (name: string, over: Partial<ReadyFile> = {}): ReadyFile => ({ path: name, name, dir: "d", mtime: NOW - 2 * H, size: 1, clue: "观测", where: "name", final: false, ...over });
  const askAt = NOW - 3 * H;
  const got = rankReady([f("旧的", { mtime: NOW - 5 * H }), f("新的"), f("最终", { final: true, mtime: NOW - 9 * H }), f("长的", { clue: "观测数据和脚本", mtime: NOW - 5 * H })], askAt);
  assert.deepEqual(got.map((x) => x.name), ["最终", "新的", "长的", "旧的"]);
  assert.equal(looksDone(f("新的"), askAt, "交观测数据"), true, "提起以后才改出来的");
  assert.equal(looksDone(f("最终", { final: true, mtime: NOW - 9 * H }), askAt, "交观测数据"), true);
  assert.equal(looksDone(f("最终", { final: true, mtime: NOW - 9 * H }), askAt, "给观测汇报加一页分工"), false, "在现成的上改：那份在不等于做完了");
  assert.equal(looksDone(f("旧的", { mtime: NOW - 5 * H }), askAt, "交观测数据"), false, "只是沾边的旧文件");
  const editRank = rankReady([
    f("旧最终表.csv", { final: true, mtime: NOW - 9 * H }),
    f("新补充表.csv", { final: false, mtime: NOW - H }),
  ], askAt, "修改观测数据并补充指标");
  assert.deepEqual(editRank.map((x) => x.name), ["新补充表.csv", "旧最终表.csv"], "修改类任务：提起后新改出的文件排第一");
});

test("📦 在文件索引里找：名字 / 文件夹 / 正文对上的都算；软件的、别人发来的、太久以前的、格式不对的不算；同名同大小只留一份；事件卡上挂着、去办先核对", async () => {
  closeFileIndexForTest();
  const tmp = path.join(os.tmpdir(), `sl-ready-test-${process.pid}.db`);
  for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
  const db = openIndexDb(tmp);
  const fo = db.prepare("INSERT INTO folders (path, root, owner, first_seen, last_seen) VALUES (?, ?, ?, 0, 0)");
  const fi = db.prepare("INSERT INTO files (folder_id, name, ext, size, mtime, opened_at, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, NULL, 0, 0)");
  const co = db.prepare("INSERT INTO contents (file_id, kind, read_mtime, read_at, body, note, via) VALUES (?, 'doc', 0, 0, ?, '', '')");
  const dir = (p: string, owner = "mine") => Number(fo.run(p, "桌面", owner).lastInsertRowid);
  const done = dir(String.raw`C:\Users\demo\Desktop\天文社\输出\最终版`);
  const mid = dir(String.raw`C:\Users\demo\Desktop\天文社\输出\中间`);
  const app = dir(String.raw`C:\Users\demo\Desktop\某软件\cache`, "app");
  const chat = dir(String.raw`C:\Users\demo\Documents\xwechat_files\wxid_x\msg\file\2026-10`, "");
  const old = dir(String.raw`C:\Users\demo\Desktop\旧项目`);
  fi.run(done, "观测数据和脚本.zip", "zip", 500, NOW - H);
  fi.run(mid, "观测数据和脚本.zip", "zip", 500, NOW - 2 * H);
  fi.run(mid, "orion_拟合.R", "r", 20, NOW - 4 * H);
  const sum = Number(fi.run(mid, "汇总.xlsx", "xlsx", 30, NOW - 5 * H).lastInsertRowid);
  co.run(sum, "第一页是星图观测数据，第二页是误差");
  fi.run(app, "观测数据和脚本.zip", "zip", 9, NOW - H);
  fi.run(chat, "观测数据和脚本(1).zip", "zip", 7, NOW - H);
  fi.run(old, "观测数据和脚本.zip", "zip", 3, NOW - 30 * 86400_000);
  fi.run(done, "观测数据和脚本.exe", "exe", 4, NOW - H);
  db.close();
  assert.ok(initFileIndex(tmp));
  try {
    const topic = "下课后把星图观测数据和脚本发给 Orion 组";
    const got = findReadyFiles(topic, NOW - 3 * H, NOW, 5);
    assert.deepEqual(got.map((f) => `${dirTail(f.dir, 1)}/${f.name}/${f.where}/${f.clue}`), [
      "最终版/观测数据和脚本.zip/name/观测数据和脚本",
      "中间/汇总.xlsx/body/星图观测数据",
      "中间/orion_拟合.R/name/orion",
    ]);
    assert.equal(got[0].final, true);
    assert.equal(readyLine(got[0], NOW), "「天文社\\输出\\最终版」里的「观测数据和脚本.zip」（今天 19:00改的）");
    assert.match(readyBrief(got, NOW)[1], /正文里有「星图观测数据」/);
    assert.deepEqual(findReadyFiles("给猫买粮", NOW - 3 * H, NOW), []);

    _setEventCardFile(path.join(os.tmpdir(), `sl-ready-cards-${process.pid}.json`));
    const card: EventCard = {
      id: "card:1", title: "交星图观测数据", needsMaterial: true, at: NOW - 3 * H, endAt: NOW - 3 * H, removed: [], createdAt: NOW - 3 * H,
      sources: [{ key: "ask:1", kind: "ask", title: "把观测数据和脚本发给小林-23级-天文", quote: "", where: "微信·小林-23级-天文", atMs: NOW - 3 * H, said: "yes" }],
    };
    assert.equal(cardTopic(card), "交星图观测数据 / 把观测数据和脚本发给 ");
    assert.equal(refreshCardFiles(card, NOW), true);
    assert.equal(card.files?.[0].name, "观测数据和脚本.zip");
    assert.equal(card.filesDone, true);
    assert.equal(refreshCardFiles(card, NOW), false, "没变就不算变");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-ready-out-"));
    const r = await folderForCard(card, NOW, root);
    const brief = fs.readFileSync(path.join(r.folder, "任务书.md"), "utf8");
    assert.match(brief, /# 任务书：核对「交星图观测数据」：电脑里「天文社\\输出\\最终版」的「观测数据和脚本\.zip」像是已经做好了/);
    assert.match(brief, /## 电脑里找到的（先看这里）[\s\S]*观测数据和脚本\.zip[\s\S]*对得上就不要重做/);
    fs.rmSync(root, { recursive: true, force: true });
  } finally {
    _setEventCardFile(null); closeFileIndexForTest(); for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true }); }
});

test("📦 提议那边：提起的时刻从段 id 来；找的时候去掉聊天名字和括号；做好了就问要不要核对", () => {
  assert.equal(askAtOfGroup("wx:wxid_demo:1790000000", NOW), 1790000000_000);
  assert.equal(askAtOfGroup("phone-mic:1790000000123", NOW), 1790000000123);
  assert.equal(askAtOfGroup("wx:wxid_demo:x", NOW), NOW);
  assert.equal(deliverTopic("把观测数据发给小林-23级-天文（要交表格）", "微信·小林-23级-天文"), "把观测数据发给");
  const f: ReadyFile = { path: "p", name: "观测数据.zip", dir: String.raw`C:\a\天文社\输出\最终版`, mtime: NOW, size: 1, clue: "观测数据", where: "name", final: true };
  const o = readyOfferFor("把观测数据发给小林", f);
  assert.equal(o.ask, "「观测数据.zip」像是已经做好了，要我核对一下是不是就交这份吗？");
  assert.match(o.task, /^核对「把观测数据发给小林」：电脑里「天文社\\输出\\最终版」的「观测数据.zip」像是已经做好了/);
});

test("📦 课表课程名进文件线索 + 兼容「与/和」+ 汇报类同档优先 PPT", () => {
  assert.equal(sharedClue("天文与观测", "天文和观测"), "天文和观测");
  const entries: TimetableEntry[] = [{ id: "t1", course: "天文与观测1班", weekday: 2, start: "18:30", end: "20:10", teacher: "林风", source: "截图", createdAt: 1 }];
  const card: EventCard = {
    id: "card:c1", title: "周二晚临风课小组汇报", needsMaterial: true, at: NOW - 3 * H, endAt: NOW - 3 * H, removed: [], createdAt: NOW - 3 * H,
    sources: [{ key: "ask:1", kind: "ask", title: "周二晚临风课小组汇报", quote: "", where: "手机随身听", atMs: NOW - 3 * H, said: "open" }],
  };
  assert.match(cardTopic(card, entries), /天文与观测/, "即使没提过具体题目，按课表也能带出课程名去对文件夹");

  const md: ReadyFile = { path: "C:\\Users\\demo\\Desktop\\天文和观测\\最终版\\说明.md", name: "说明.md", dir: "C:\\Users\\demo\\Desktop\\天文和观测\\最终版", mtime: NOW - H, size: 100, clue: "天文和观测", where: "folder", final: true };
  const ppt: ReadyFile = { path: "C:\\Users\\demo\\Desktop\\天文和观测\\最终版\\最终汇报.pptx", name: "最终汇报.pptx", dir: "C:\\Users\\demo\\Desktop\\天文和观测\\最终版", mtime: NOW - 2 * H, size: 9000, clue: "天文和观测", where: "folder", final: true };
  assert.deepEqual(rankReady([md, ppt], NOW - 3 * H, "周二晚汇报PPT").map((x) => x.name), ["最终汇报.pptx", "说明.md"]);
});

test("⚡ 开工前极克制热点目录热刷：抓到同项目未入索引的新成果与伴生表格、跳过中间产物重目录、严格守住目录/条目硬上限", () => {
  closeFileIndexForTest();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-fresh-probe-"));
  const dbPath = path.join(root, "files.db");
  const proj = path.join(root, "项目A", "1124");
  const gptDir = path.join(proj, "GPT OUTPUT", "提交版本");
  const gemDir = path.join(proj, "gemini output");
  const skipDir = path.join(proj, "中间产物");
  fs.mkdirSync(gptDir, { recursive: true });
  fs.mkdirSync(gemDir, { recursive: true });
  fs.mkdirSync(skipDir, { recursive: true });

  const now = Date.now();
  const askAt = now - 60 * 60_000;
  const gptFile = path.join(gptDir, "强直对照研究_司库与BKZ.xlsx");
  const gemMd = path.join(gemDir, "司库与BKZ三期报告.md");
  const gemXlsx = path.join(gemDir, "强直对照数据_本品vs司库vs比奇珠.xlsx");
  const skipFile = path.join(skipDir, "司库BKZ临时缓存.xlsx");
  fs.writeFileSync(gptFile, "gpt-xlsx");
  fs.writeFileSync(gemMd, "gemini-md");
  fs.writeFileSync(gemXlsx, "gemini-xlsx");
  fs.writeFileSync(skipFile, "skip-xlsx");

  const db = openIndexDb(dbPath);
  const fid = Number(db.prepare("INSERT INTO folders (path, root, owner, first_seen, last_seen) VALUES (?, '桌面', 'mine', 0, 0)").run(gptDir).lastInsertRowid);
  db.prepare("INSERT INTO files (folder_id, name, ext, size, mtime, opened_at, first_seen, last_seen) VALUES (?, ?, 'xlsx', 8, ?, NULL, 0, 0)")
    .run(fid, path.basename(gptFile), now - 30 * 60_000);
  db.close();
  assert.ok(initFileIndex(dbPath));

  try {
    const topic = "提取司库和bkz的三期疗效数据与基线数据";
    const indexedOnly = findReadyFiles(topic, askAt, now, 5, { allowRootForTest: root });
    assert.deepEqual(indexedOnly.map((f) => f.name), ["强直对照研究_司库与BKZ.xlsx"]);

    const withFresh = findReadyFiles(topic, askAt, now, 5, { probeFresh: true, desktopDir: "", syncIndex: false, allowRootForTest: root });
    const names = withFresh.map((f) => f.name);
    assert.ok(names.includes("强直对照研究_司库与BKZ.xlsx"), "原有索引命中保留");
    assert.ok(names.includes("司库与BKZ三期报告.md"), "同级目录刚生成的直接命中应补抓到");
    assert.ok(names.includes("强直对照数据_本品vs司库vs比奇珠.xlsx"), "同目录同批生成且共享主题词的伴生表格应一起抓到");
    assert.ok(!names.includes("司库BKZ临时缓存.xlsx"), "重型中间产物目录必须硬跳过");

    const big = path.join(root, "stress");
    fs.mkdirSync(big, { recursive: true });
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(big, `doc_${i}.txt`), "x");
    for (let i = 0; i < 10; i++) {
      const sub = path.join(big, `sub_${i}`);
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, `item_${i}.txt`), "y");
    }
    const res = probeFreshReadyFiles(topic, askAt, now, [{ dir: big, maxDepth: 2 }], new Set(), { maxDirs: 3, maxEntries: 25, budgetMs: 35, allowRootForTest: root });
    assert.ok(res.stats.dirsVisited <= 3);
    assert.ok(res.stats.entriesChecked <= 26);
    assert.equal(res.stats.capped, true);
    assert.equal(FRESH_PROBE_MAX_DIRS, 16);
    assert.equal(FRESH_PROBE_MAX_ENTRIES, 240);
    assert.equal(FRESH_PROBE_BUDGET_MS, 35);
  } finally {
    closeFileIndexForTest();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
