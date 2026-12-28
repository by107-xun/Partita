import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkRules, habitCard, habitsBlock, habitsFor, inCodeProject, namingTraits, pickHabitSamples, refreshHabits } from "./fileHabits";
import { openIndexDb } from "./fileIndexCore";

test("🗂 命名规律：代码数（日期写法 / 版本 / 分隔 / 中英文），不交给模型", () => {
  const t = namingTraits(["开题报告_v2_20261012.docx", "开题报告_终版_20261019.docx", "参考文献.xlsx"]);
  assert.match(t, /2\/3 个带日期（最多的写法像「20261021」）/);
  assert.match(t, /2\/3 个标了版本（v2、终版）/);
  assert.match(t, /分隔多用「_」/);
  assert.match(t, /全是中文名/);
  assert.match(namingTraits(["a.txt", "b.txt"]), /都不带日期/);
});

const SAMPLES = [
  { folder: "E:\\研究生\\开题", traits: "", files: [{ name: "开题报告_终版_20261019.docx", at: "", head: "" }] },
  { folder: "E:\\研究生\\组会", traits: "", files: [{ name: "组会1015.pptx", at: "", head: "" }] },
];

test("🗂 模型写的习惯只留站得住的：举的文件样本里真有、放哪是样本里的文件夹或它们的上一层", () => {
  const rules = checkRules({ rules: [
    { scene: "交给导师的开题材料", where: "E:\\研究生\\开题", naming: "开题报告_终版_日期", why: "改了好几轮，标版本和日期", evidence: ["开题报告_终版_20261019.docx"] },
    { scene: "研究生的东西", where: "E:\\研究生\\", naming: "x", why: "y", evidence: ["组会1015.pptx", "编的文件.docx"] },
    { scene: "编出来的", where: "E:\\研究生\\开题", naming: "x", why: "y", evidence: ["不存在.docx"] },
    { scene: "放错地方", where: "D:\\别处", naming: "x", why: "y", evidence: ["组会1015.pptx"] },
  ] }, SAMPLES);
  assert.deepEqual(rules.map((r) => r.scene), ["交给导师的开题材料", "研究生的东西"]);
  assert.deepEqual(rules[1].evidence, ["组会1015.pptx"], "编的文件名剔掉");
  assert.deepEqual(checkRules("不是 JSON", SAMPLES), []);
});

test("🗂 派活时只带对得上的几条；一条都对不上就带最前面两条", () => {
  const rules = [
    { scene: "组会汇报的幻灯片", where: "E:\\研究生\\组会", naming: "组会1015", why: "按开会日期找", evidence: ["组会1015.pptx"] },
    { scene: "开题材料", where: "E:\\研究生\\开题", naming: "开题报告_终版_日期", why: "改了好几轮", evidence: ["开题报告_终版_20261019.docx"] },
    { scene: "下载的安装包", where: "C:\\Users\\me\\Downloads", naming: "原名", why: "不改名", evidence: ["x.exe"] },
  ];
  assert.deepEqual(habitsFor("帮我做下周组会的幻灯片", rules).map((r) => r.scene), ["组会汇报的幻灯片"]);
  assert.equal(habitsFor("随便整理一下", rules).length, 2);
});

test("🗂 习惯卡：从他的文件夹抽样（只看常用的地方）→ 模型写 → 核对 → 存；派活那块带出处", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-habits-"));
  const oldData = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  try {
    const db = openIndexDb(path.join(dir, "files.db"));
    db.prepare("INSERT INTO roots (path, label, role, decision, reason) VALUES ('E:\\', 'E 盘', 'active', 'in', ''), ('D:\\', 'D 盘', 'storage', 'in', '')").run();
    const fo = db.prepare("INSERT INTO folders (path, root, first_seen, last_seen, owner, owner_by) VALUES (?, ?, 0, 0, ?, 'guess')");
    const fi = db.prepare("INSERT INTO files (folder_id, name, ext, size, mtime, first_seen, last_seen) VALUES (?, ?, ?, 1, ?, 0, 0)");
    const a = Number(fo.run("E:\\研究生\\开题", "E 盘", "likely").lastInsertRowid);
    const b = Number(fo.run("E:\\研究生\\组会", "E 盘", "mine").lastInsertRowid);
    const c = Number(fo.run("D:\\旧资料", "D 盘", "mine").lastInsertRowid);
    const app = Number(fo.run("E:\\WeChat Files\\x", "E 盘", "app").lastInsertRowid);
    fi.run(a, "开题报告_v2_20261012.docx", "docx", 1); fi.run(a, "开题报告_终版_20261019.docx", "docx", 2);
    fi.run(b, "组会1015.pptx", "pptx", 3); fi.run(b, "组会1008.pptx", "pptx", 4);
    fi.run(c, "存档1.docx", "docx", 5); fi.run(c, "存档2.docx", "docx", 6);
    fi.run(app, "聊天图片1.jpg", "jpg", 7); fi.run(app, "聊天图片2.jpg", "jpg", 8);
    const picked = pickHabitSamples(db).map((s) => s.folder);
    assert.deepEqual(picked, ["E:\\研究生\\组会", "E:\\研究生\\开题"], "你的在前；存放盘和软件的不算");
    let asked = "";
    const card = await refreshHabits(db, true, async (req) => {
      asked = req.user;
      return JSON.stringify({ rules: [{ scene: "组会汇报的幻灯片", where: "E:\\研究生\\组会", naming: "组会1015", why: "按开会日期找", evidence: ["组会1015.pptx"] }] });
    });
    assert.match(asked, /命名规律（代码数的）：2\/2 个带日期/);
    assert.equal(card?.rules.length, 1);
    assert.equal(habitCard()?.rules[0].scene, "组会汇报的幻灯片", "存下来了");
    const block = habitsBlock("帮我做组会的幻灯片");
    assert.match(block, /出处：文件索引从他自己的文件夹里看出来的/);
    assert.match(block, /组会汇报的幻灯片 → 放在 E:\\研究生\\组会/);
    assert.match(block, /他说了的就听他的/);
    db.close();
  } finally {
    if (oldData === undefined) delete process.env.PARTITA_DATA_DIR; else process.env.PARTITA_DATA_DIR = oldData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🗂 代码项目里的文件夹不算习惯；dsh 碰过的文件不进样本", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-proj-"));
  fs.mkdirSync(path.join(dir, "app", "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "app", "package.json"), "{}");
  fs.mkdirSync(path.join(dir, "笔记"));
  assert.equal(inCodeProject(path.join(dir, "app", "docs")), true);
  assert.equal(inCodeProject(path.join(dir, "笔记")), false);
  const db = openIndexDb(path.join(dir, "files.db"));
  db.prepare("INSERT INTO roots (path, label, role, decision, reason) VALUES ('X', '桌面', 'active', 'in', '')").run();
  const id = Number(db.prepare("INSERT INTO folders (path, root, first_seen, last_seen, owner, owner_by) VALUES (?, '桌面', 0, 0, 'mine', 'new')").run(path.join(dir, "笔记")).lastInsertRowid);
  const fi = db.prepare("INSERT INTO files (folder_id, name, ext, size, mtime, first_seen, last_seen) VALUES (?, ?, 'md', 1, ?, 0, 0)");
  fi.run(id, "周计划.md", 1); fi.run(id, "月计划.md", 2); fi.run(id, "整理结果.md", 3);
  const names = (trailPaths: string[]) => pickHabitSamples(db, [{ start: 0, end: 1, cwd: dir, paths: trailPaths }])[0]?.files.map((f) => f.name).sort() ?? [];
  assert.deepEqual(names([]), ["周计划.md", "整理结果.md", "月计划.md"]);
  assert.deepEqual(names([path.join(dir, "笔记", "整理结果.md")]), ["周计划.md", "月计划.md"], "dsh 做出来的那份不算他起的名");
  assert.deepEqual(names([path.join(dir, "笔记", "整理结果.md"), path.join(dir, "笔记", "月计划.md")]), [], "只剩一份，看不出规律，整个文件夹不要");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
