import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { madeByDsh } from "./dshTrail";
import { appSegment, guessOwner, openIndexDb } from "./fileIndexCore";
import { markOwners } from "./fileIndexWorker";

test("📁 以前就在的文件夹：软件底下的算软件的、打开过的 / 中文名放文档的算多半是你的", () => {
  assert.equal(guessOwner({ path: "D:\\Documents\\WeChat Files\\wxid_x\\FileStorage", docs: 9, opened: true }).owner, "app", "软件文件夹底下的子文件夹也算软件的");
  assert.equal(appSegment("D:\\Documents\\WeChat Files\\wxid_x"), "WeChat Files");
  assert.equal(guessOwner({ path: "E:\\pics", docs: 0, opened: true }).owner, "likely");
  assert.match(guessOwner({ path: "E:\\课程资料", docs: 12, opened: false }).reason, /中文名，里面放着 12 份文档/);
  assert.equal(guessOwner({ path: "E:\\课程资料", docs: 0, opened: false }).owner, "", "中文名但没文档：不猜");
  assert.equal(guessOwner({ path: "E:\\misc", docs: 5, opened: false }).owner, "");
});

test("👣 dsh 建的：创建时刻落在某趟活里，并且在它的工作目录里或它碰过", () => {
  const trails = [{ start: 1000_000, end: 1060_000, cwd: "C:\\Users\\me\\Desktop", paths: ["E:\\报告\\初稿.docx"] }];
  assert.ok(madeByDsh("C:\\Users\\me\\Desktop\\整理好的", 1030_000, trails), "工作目录里、时间对得上");
  assert.ok(madeByDsh("E:\\报告", 1010_000, trails), "它碰过这个文件夹里的东西");
  assert.equal(madeByDsh("C:\\Users\\me\\Desktop\\整理好的", 2000_000, trails), null, "时间对不上：不是那趟活建的");
  assert.equal(madeByDsh("D:\\别处", 1030_000, trails), null, "不在它的地盘上");
});

test("📁 一趟清点后：新冒出来的分 dsh / 软件 / 你；以前就在的猜；你说过的不动；第一次扫的根不算「新」", () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".sl-owner-test-"));
  const mk = (rel: string) => { const p = path.join(dir, rel); fs.mkdirSync(p, { recursive: true }); return p; };
  const mine = mk("读书会资料"), app = mk(path.join("WeChat Files", "2026-10")), byDsh = mk("dsh整理的"), old = mk("旧课程"), told = mk("我说过的"), firstRoot = mk("新盘里的");
  const db = openIndexDb(path.join(dir, "files.db"));
  const now = Date.now();
  const fo = db.prepare("INSERT INTO folders (path, root, batch_exts, first_seen, last_seen, owner, owner_by, owner_reason) VALUES (?, ?, '', ?, ?, ?, ?, ?)");
  const ids: Record<string, number> = {};
  for (const [k, p, root, first, owner, by] of [
    ["mine", mine, "桌面", now, "", ""], ["app", app, "桌面", now, "", ""], ["dsh", byDsh, "桌面", now, "", ""],
    ["old", old, "桌面", now - 86_400_000, "", ""], ["told", told, "桌面", now, "not", "owner"], ["first", firstRoot, "E 盘", now, "", ""],
  ] as const) ids[k] = Number(fo.run(p, root, first, now, owner, by, by === "owner" ? "你说不是你的" : "").lastInsertRowid);
  db.prepare("INSERT INTO files (folder_id, name, ext, size, mtime, first_seen, last_seen) VALUES (?, '选题.docx', 'docx', 1, 1, 0, 0)").run(ids.old);
  markOwners(db, now, new Set(), new Set(["桌面"]), [{ start: now - 60_000, end: now + 60_000, cwd: byDsh, paths: [] }]);
  const get = (k: string) => db.prepare("SELECT owner, owner_by by, owner_reason reason FROM folders WHERE id = ?").get(ids[k]) as { owner: string; by: string; reason: string };
  assert.deepEqual([get("mine").owner, get("mine").by], ["mine", "new"]);
  assert.match(get("mine").reason, /那会儿桌宠没在干活/);
  assert.equal(get("app").owner, "app");
  assert.equal(get("dsh").owner, "dsh");
  assert.deepEqual([get("old").owner, get("old").by], ["likely", "guess"]);
  assert.deepEqual([get("told").owner, get("told").by], ["not", "owner"], "你说过的不动");
  assert.equal(get("first").by, "", "这个根第一次扫：分不出新旧，不算你建的");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("📁 结构一样的算一组：路径里的数字都当同一个；列表里合成一行，「在你标过的里面」的不单列", async () => {
  const { folderShapeKey } = await import("./fileIndexCore");
  const { groupFolders } = await import("./fileIndex");
  assert.equal(folderShapeKey("E:\\存放\\10.13\\整理15配套材料\\图表"), folderShapeKey("E:\\存放\\10.19\\整理34配套材料\\图表"));
  assert.notEqual(folderShapeKey("E:\\存放\\整理15配套材料\\图表"), folderShapeKey("E:\\存放\\整理15配套材料\\说明"));
  const rows = [
    ...[15, 16, 17].map((n) => ({ path: `E:\\存放\\整理${n}配套材料\\图表`, owner: "likely" as const, by: "guess", reason: "中文名", docs: n })),
    { path: "E:\\笔记", owner: "mine" as const, by: "owner", reason: "你说是你的", docs: 3 },
    { path: "E:\\笔记\\旧", owner: "likely" as const, by: "guess", reason: "在你说是你的「笔记」里面", docs: 9 },
    { path: "E:\\下载的课件", owner: "not" as const, by: "owner", reason: "你说不是你的", docs: 99 },
  ];
  const g = groupFolders(rows);
  assert.deepEqual(g.map((x) => [x.path, x.similar, x.inside, x.docs]), [["E:\\笔记", 0, 1, 12], ["E:\\存放\\整理17配套材料\\图表", 2, 0, 48], ["E:\\下载的课件", 0, 0, 99]],
    "你的在前、你说不是的最后；子文件夹并进最上层；同构三个合一行，代表是文档最多的");
  const tree = groupFolders([{ path: "E:\\存放", owner: "likely", by: "guess", reason: "打开过", docs: 1 }, ...rows.slice(0, 3)]);
  assert.deepEqual(tree.map((x) => [x.path, x.inside, x.docs]), [["E:\\存放", 3, 49]]);
});

test("📁 你标过的文件夹，底下没单独标过的跟着算（一趟清点后）", () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".sl-owner-test-"));
  const db = openIndexDb(path.join(dir, "files.db"));
  const fo = db.prepare("INSERT INTO folders (path, root, batch_exts, first_seen, last_seen, owner, owner_by, owner_reason) VALUES (?, '桌面', '', 0, 0, ?, ?, '')");
  const top = path.join(dir, "课件下载"), kid = path.join(top, "第三周"), mine = path.join(dir, "我的笔记"), mkid = path.join(mine, "草稿");
  fo.run(top, "not", "owner"); fo.run(kid, "likely", "guess"); fo.run(mine, "mine", "owner"); fo.run(mkid, "", "");
  markOwners(db, Date.now(), new Set(), new Set(), []);
  const get = (p: string) => db.prepare("SELECT owner, owner_reason r FROM folders WHERE path = ?").get(p) as { owner: string; r: string };
  assert.equal(get(kid).owner, "not");
  assert.match(get(kid).r, /在你说不是你的「课件下载」里面/);
  assert.equal(get(mkid).owner, "likely");
  assert.match(get(mkid).r, /在你说是你的「我的笔记」里面/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("📁 命名样式：中文 / 数字 / 编码 / 短英文各归一类；同一个上层里样式一样的兄弟合一行；你标过的不并进没标过的上层", async () => {
  const { nameStyle } = await import("./fileIndexCore");
  const { groupFolders } = await import("./fileIndex");
  assert.equal(nameStyle("读书会资料_3f9a2c7d1e"), nameStyle("班会记录_8c21b0aa94f"));
  assert.equal(nameStyle("读书会资料_3f9a2c7d1e"), "字_h");
  assert.notEqual(nameStyle("10.13迁移"), nameStyle("笔记"));
  const g = groupFolders([
    { path: "E:\\导出\\读书会资料_3f9a2c7d1e", owner: "likely", by: "guess", reason: "中文名", docs: 2 },
    { path: "E:\\导出\\班会记录_8c21b0aa94f", owner: "likely", by: "guess", reason: "中文名", docs: 5 },
    { path: "E:\\存放", owner: "likely", by: "guess", reason: "打开过", docs: 1 },
    { path: "E:\\存放\\10.19", owner: "mine", by: "owner", reason: "你说是你的", docs: 4 },
    { path: "E:\\存放\\别人的", owner: "not", by: "owner", reason: "你说不是你的", docs: 7 },
  ]);
  assert.deepEqual(g.map((x) => [x.path, x.similar, x.inside]), [["E:\\存放\\10.19", 0, 0], ["E:\\导出\\班会记录_8c21b0aa94f", 1, 0], ["E:\\存放", 0, 0], ["E:\\存放\\别人的", 0, 0]],
    "两个「中文_编码」合一行；上层还没标过 → 你标过的都单列（2026-10-23：并进去就从「你标过的」里消失了）");
  const m = groupFolders([
    { path: "E:\\存放", owner: "mine", by: "owner", reason: "你说是你的", docs: 1 },
    { path: "E:\\存放\\10.19", owner: "mine", by: "owner", reason: "你说是你的", docs: 4 },
    { path: "E:\\导出\\读书会资料_3f9a2c7d1e", owner: "mine", by: "owner", reason: "你说是你的", docs: 2 },
    { path: "E:\\导出\\班会记录_8c21b0aa94f", owner: "likely", by: "guess", reason: "中文名", docs: 5 },
  ]);
  assert.deepEqual(m.map((x) => [x.path, x.by, x.inside, x.similar]), [["E:\\存放", "owner", 1, 0], ["E:\\导出\\读书会资料_3f9a2c7d1e", "owner", 0, 0], ["E:\\导出\\班会记录_8c21b0aa94f", "guess", 0, 0]]);
});

test("📁 列表上一行并了几个同样式的兄弟，点一次全改；没在这一行里的（你标过别的 / 软件的 / 粘贴进来的）不跟着", async () => {
  const fi = await import("./fileIndex");
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".sl-owner-test-"));
  fi.initFileIndex(path.join(dir, "files.db"));
  const db = fi.fileIndexDb()!;
  const fo = db.prepare("INSERT INTO folders (path, root, batch_exts, first_seen, last_seen, owner, owner_by, owner_reason) VALUES (?, '桌面', '', 0, 0, ?, ?, '')");
  const p = (n: string) => path.join(dir, "导出", n);
  fo.run(p("读书会资料_3f9a2c7d1e"), "likely", "guess");
  fo.run(p("班会记录_8c21b0aa94f"), "likely", "guess");
  fo.run(p("社团名单_77ab03cd5e"), "likely", "guess");
  fo.run(p("旧照片_1a2b3c4d5e6f"), "not", "owner");
  fo.run(p("缓存目录_9f8e7d6c5b"), "app", "guess");
  const rows = () => db.prepare("SELECT path, owner, owner_by by, owner_reason reason, 0 docs FROM folders WHERE owner IN ('mine','likely') OR (owner = 'not' AND owner_by = 'owner')").all() as Parameters<typeof fi.groupFolders>[0];
  assert.equal(fi.groupFolders(rows()).filter((f) => f.by !== "owner").length, 1, "三个同样式的在列表上是一行");
  fi.markFolderOwner(p("班会记录_8c21b0aa94f"), "mine");
  const get = (n: string) => db.prepare("SELECT owner, owner_by by FROM folders WHERE path = ?").get(p(n)) as { owner: string; by: string };
  for (const n of ["读书会资料_3f9a2c7d1e", "班会记录_8c21b0aa94f", "社团名单_77ab03cd5e"]) assert.deepEqual(get(n), { owner: "mine", by: "owner" }, n);
  assert.deepEqual(get("旧照片_1a2b3c4d5e6f"), { owner: "not", by: "owner" });
  assert.equal(get("缓存目录_9f8e7d6c5b").owner, "app");
  assert.equal(fi.groupFolders(rows()).filter((f) => f.by !== "owner").length, 0, "点一次，这一行就没了，不会再冒出来");
  fi.markFolderOwner(p("读书会资料_3f9a2c7d1e"), null);
  assert.equal(get("社团名单_77ab03cd5e").by, "");
  assert.deepEqual(get("旧照片_1a2b3c4d5e6f"), { owner: "not", by: "owner" }, "方向不一样的标记不动");
  fo.run(p("新建的_aa11bb22cc"), "likely", "guess");
  fi.markFolderOwner(p("另一个_dd33ee44ff"), "mine");
  assert.equal(get("新建的_aa11bb22cc").by, "guess");
  fi.closeFileIndexForTest();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("📁 后面扫出来的：跟你标过的同一种结构就照你那次的答案、不再问；你答过相反的说不准照常问；软件的不改；你撤了它跟着撤", async () => {
  const { answered, groupFolders } = await import("./fileIndex");
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".sl-owner-test-"));
  const db = openIndexDb(path.join(dir, "files.db"));
  const fo = db.prepare("INSERT INTO folders (path, root, batch_exts, first_seen, last_seen, owner, owner_by, owner_reason) VALUES (?, '桌面', '', 0, 0, ?, ?, '')");
  const p = (...n: string[]) => path.join(dir, ...n);
  fo.run(p("整理15配套材料"), "mine", "owner");
  fo.run(p("整理35配套材料"), "likely", "guess");
  fo.run(p("导出", "读书会资料_3f9a2c7d1e"), "not", "owner");
  fo.run(p("导出", "班会记录_8c21b0aa94f"), "likely", "guess");
  fo.run(p("杂项", "甲_aa11bb22cc33"), "mine", "owner");
  fo.run(p("杂项", "乙_dd44ee55ff66"), "not", "owner");
  fo.run(p("杂项", "丙_778899aabbcc"), "likely", "guess");
  fo.run(p("WeChat Files", "整理35配套材料"), "app", "guess");
  markOwners(db, Date.now(), new Set(), new Set(), []);
  const get = (...n: string[]) => db.prepare("SELECT owner, owner_by by, owner_reason r FROM folders WHERE path = ?").get(p(...n)) as { owner: string; by: string; r: string };
  assert.deepEqual([get("整理35配套材料").owner, get("整理35配套材料").by], ["mine", "same"]);
  assert.match(get("整理35配套材料").r, /跟你标过的「整理15配套材料」是同一种结构/);
  assert.deepEqual([get("导出", "班会记录_8c21b0aa94f").owner, get("导出", "班会记录_8c21b0aa94f").by], ["not", "same"]);
  assert.notEqual(get("杂项", "丙_778899aabbcc").by, "same");
  assert.equal(get("WeChat Files", "整理35配套材料").owner, "app");
  const rows = db.prepare("SELECT path, owner, owner_by by, owner_reason reason, 0 docs FROM folders WHERE owner IN ('mine','likely') OR (owner = 'not' AND owner_by IN ('owner','same'))").all() as Parameters<typeof groupFolders>[0];
  const g = groupFolders(rows);
  const names = (list: typeof g) => list.flatMap((f) => [path.basename(f.path)]);
  assert.ok(!names(g.filter((f) => !answered(f.by))).some((n) => n === "整理35配套材料" || n === "班会记录_8c21b0aa94f"), "照结构判的不在要问的里头");
  assert.equal(g.find((f) => answered(f.by) && /^整理\d+配套材料$/.test(path.basename(f.path)))?.similar, 1, "跟你标的「整理15」并在「你标过的」同一行");
  db.prepare("UPDATE folders SET owner = '', owner_by = '' WHERE path = ?").run(p("整理15配套材料"));
  markOwners(db, Date.now(), new Set(), new Set(), []);
  assert.notEqual(get("整理35配套材料").by, "same");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
