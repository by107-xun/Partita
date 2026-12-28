import assert from "node:assert/strict";
import { guideFromSaid } from "../goals/workOffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { WorkSkill } from "../../shared/protocol";
import { pickAgent, taskAgents } from "./agents";
import { agentInstruction, briefMd, createTaskFolder, folderName, sourcesIndexPath, type TaskInput } from "./folder";

const T = Date.parse("2026-10-29T10:00:00+08:00");
const input: TaskInput = {
  userTodo: "周六去山顶看流星雨", appTask: "查周六晚上天气和日落时间", where: "微信·天文社群", fromMs: T, toMs: T + 3600_000,
  sources: [{ at: T, where: "微信·天文社群", text: "小林：周六晚上去山顶看流星雨 / 小林：六点山脚集合" }],
  quote: "周六晚上去山顶看流星雨", agentName: "dsh（默认）", approvedAt: T + 7200_000,
};

test("📁 任务文件夹：任务书 / 交接 + 素材文件夹（清单 + 原话文件 + 下载/）+ 产出/；同名加 -2；任务书写着要交的文件、模拟数据要标明", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apptask-"));
  try {
    const raws = [{ name: "录音原话_手机随身听.txt", text: "19:02:11 旁边：周六晚上山顶见\n" }];
    const a = createTaskFolder(root, { ...input, raws, files: "文档、表格" });
    const b = createTaskFolder(root, input);
    assert.equal(path.basename(a), "1029-查周六晚上天气和日落时间");
    assert.equal(b, `${a}-2`);
    for (const f of ["任务书.md", "交接.md", path.join("素材", "素材清单.md"), path.join("素材", "录音原话_手机随身听.txt")]) assert.ok(fs.existsSync(path.join(a, f)), f);
    assert.ok(!fs.existsSync(path.join(a, "素材.md")), "新文件夹不再有根目录那份 素材.md");
    for (const d of ["产出", "素材", path.join("素材", "下载")]) assert.ok(fs.statSync(path.join(a, d)).isDirectory(), d);
    assert.equal(sourcesIndexPath(a), path.join(a, "素材", "素材清单.md"));
    const brief = fs.readFileSync(path.join(a, "任务书.md"), "utf8");
    assert.match(brief, /【待确认】/);
    assert.match(brief, /要交的文件：文档、表格（/);
    assert.match(brief, /\.docx/);
    assert.match(brief, /模拟/);
    assert.match(brief, /复制一份/);
    assert.ok(brief.includes(path.join(a, "产出")));
    const src = fs.readFileSync(path.join(a, "素材", "素材清单.md"), "utf8");
    assert.match(src, /录音原话_手机随身听\.txt —— 桌宠录到的原话/);
    assert.match(src, /10月29日 10:00 微信·天文社群/);
    assert.match(src, /六点山脚集合/);
    assert.match(src, /主人在控制台认了「周六去山顶看流星雨」/);
    assert.match(fs.readFileSync(path.join(a, "交接.md"), "utf8"), /踩的坑/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("📁 老文件夹（根目录有 素材.md）：清单还认那份；核对也把 素材/ 里复制进来的文件算出处", async () => {
  const { checkFolder } = await import("./check");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apptask-"));
  try {
    const old = path.join(root, "老的");
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, "素材.md"), "# 素材\n", "utf8");
    assert.equal(sourcesIndexPath(old), path.join(old, "素材.md"));
    const dir = createTaskFolder(root, input);
    fs.writeFileSync(path.join(dir, "素材", "下载", "票价.csv"), "项目,价格\n缆车,42\n", "utf8");
    fs.writeFileSync(path.join(dir, "产出", "清单.md"), "缆车 42 元，夜里 23 点下山", "utf8");
    assert.deepEqual(checkFolder(dir)!.numbers.missing, ["23"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("📁 文件夹名去掉不能用的字；交给智能体的那句点名文件夹", () => {
  assert.equal(folderName('整理 "报告" a/b:c', T), "1029-整理 报告 a b c");
  const say = agentInstruction("查天气", "C:\\x\\桌宠任务\\1029-查天气");
  assert.ok(say.startsWith("按任务文件夹「C:\\x\\桌宠任务\\1029-查天气」办：查天气"));
});

test("🤖 能选的智能体：dsh 第一个（默认）+ 登记过的 CLI 智能体；找不到退回 dsh", () => {
  const skills = [
    { id: "a1", name: "Claude Code", kind: "agent", target: "claude -p {input}" },
    { id: "c1", name: "打开记事本", kind: "app", target: "notepad" },
  ] as unknown as WorkSkill[];
  const list = taskAgents(skills);
  assert.deepEqual(list.map((a) => a.id), ["dsh", "skill:a1"]);
  assert.equal(pickAgent("skill:a1", list).name, "Claude Code");
  assert.equal(pickAgent("skill:gone", list).id, "dsh");
});

test("🔍 产出核对：引号里的话 / 数字在素材里找不到就列出来；html 去掉样式再对；序号和「待确认」标签不算", async () => {
  const { checkFolder, checkText, numbersIn } = await import("./check");
  const src = "小林：周六晚上去山顶看流星雨，六点山脚集合 / 门票 35 元，学生 8.5 折";
  const r = checkText("- 厚衣服 —— 小林：「周六晚上去山顶看流星雨，六点山脚集合」\n- 门票 35 元，① 第 1 条\n- 小林说「带两个睡袋就够」\n- 人数 12 人【待确认】「待确认」", src);
  assert.deepEqual(r.quotes, { total: 2, missing: ["带两个睡袋就够"] });
  assert.deepEqual(r.numbers, { total: 2, missing: ["12"] });
  assert.deepEqual(numbersIn("29,7.0,5.0,0,1,0,1,234.5"), ["29", "7.0", "5.0", "1,234.5"]);
  assert.deepEqual(numbersIn("010002,125.0,44.3,14.4,4,0"), ["010002", "125.0", "44.3", "14.4"]);
  const csvCheck = checkText("样本编号 010002，数值 125.0，总计 1,234.5", "010002,125.0,44.3,1234.5");
  assert.deepEqual(csvCheck.numbers.missing, []);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apptask-"));
  try {
    const dir = createTaskFolder(root, input);
    assert.equal(checkFolder(dir), null, "还没产出");
    fs.writeFileSync(path.join(dir, "产出", "清单.html"), "<style>.a{margin:12mm}</style><p>小林：「记得带厚衣服」</p>", "utf8");
    const c = checkFolder(dir)!;
    assert.equal(c.files, 1);
    assert.deepEqual(c.numbers, { total: 0, missing: [] }, "样式里的 12 不算");
    assert.deepEqual(c.quotes.missing, ["记得带厚衣服"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("🔁 交接.md 缺的东西 → 要他补的：两种写法都认；只是提到「缺的东西」的状态行不算；要找谁拆出来", async () => {
  const { parseMissing } = await import("./asks");
  const a = parseMissing([
    "# 交接", "- 状态：做完了；要补的列在下面「缺的东西」", "- 缺的东西（要主人补的）：",
    "  1. 怎么上山？要找：小林（微信·天文社群）", "  2. 几点下山", "  （以上请主人转问小林）", "- 下一步：等回话",
  ].join("\n"));
  assert.deepEqual(a, [{ text: "怎么上山？", who: "小林" }, { text: "几点下山" }]);
  const b = parseMissing("## 缺的东西\n- 门票多少钱 —— 找老周\n- 无\n## 记录\n- 不算这条");
  assert.deepEqual(b, [{ text: "门票多少钱", who: "老周" }]);
  assert.deepEqual(parseMissing("- 缺的东西（要主人补的）：无\n- 下一步：交稿"), []);
});

test("🔁 他补一句：写进素材清单「主人补的」（带时间）、交接.md 记一笔；合并时他处理过的留着、新冒出来的加进来", async () => {
  const { mergeAsks, writeAnswer, continueInstruction } = await import("./asks");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apptask-"));
  try {
    const dir = createTaskFolder(root, input);
    writeAnswer(dir, { text: "怎么上山" }, "坐社团的车", T + 3 * 3600_000);
    writeAnswer(dir, { text: "几点下山" }, "十点", T + 3 * 3600_000);
    const src = fs.readFileSync(path.join(dir, "素材", "素材清单.md"), "utf8");
    assert.equal(src.match(/## 主人补的/g)?.length, 1);
    assert.match(src, /10月29日 13:00 关于「怎么上山」：坐社团的车/);
    assert.match(fs.readFileSync(path.join(dir, "交接.md"), "utf8"), /主人补了「几点下山」/);
    const old = [{ text: "怎么上山？", status: "answered" as const, answer: "坐社团的车", at: 1 }];
    const m = mergeAsks(old, [{ text: "怎么上山" }, { text: "带不带垫子", who: "小林" }], 2);
    assert.deepEqual(m.map((x) => [x.text, x.status]), [["怎么上山？", "answered"], ["带不带垫子", "open"]]);
    assert.match(continueInstruction("整理清单", dir, old), /补了 1 条（「怎么上山？」）/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("🔁 智能体接着做以后改写了缺的东西：现在那份说了算 —— 改了措辞的不重复、它不缺了的撤掉、他处理过 / 记进待办的留着", async () => {
  const { mergeAsks } = await import("./asks");
  const old = [
    { text: "怎么上山？", status: "answered" as const, answer: "坐大巴", at: 1 },
    { text: "晚饭在哪吃、要不要自己带吃的（除了保温杯）", status: "open" as const, todoId: 7, at: 1 },
    { text: "手电和充电宝要不要带", status: "open" as const, at: 1 },
    { text: "门票要不要提前买", status: "open" as const, at: 1 },
  ];
  const now = [{ text: "晚饭在哪吃、要不要自己带吃的（保温杯之外）" }, { text: "手电和充电宝要不要自己带" }, { text: "到家大概几点" }];
  const m = mergeAsks(old, now, 2);
  assert.deepEqual(m.map((a) => [a.text, a.status, a.todoId ?? 0]), [
    ["怎么上山？", "answered", 0],
    ["晚饭在哪吃、要不要自己带吃的（除了保温杯）", "open", 7],
    ["手电和充电宝要不要自己带", "open", 0],
    ["到家大概几点", "open", 0],
  ]);
});

test("📝 他交代的做法写在任务书最前面，最优先；没交代就没有这一段（2026-11-05）", () => {
  const base = { userTodo: "做星图海报", appTask: "起草海报", where: "微信·小周", fromMs: 1, toMs: 1, sources: [], quote: null, agentName: "某智能体", approvedAt: 1 };
  const withGuide = briefMd({ ...base, guide: "先列提纲给我看，别直接做成品" }, "/x");
  assert.match(withGuide, /主人交代的做法（最优先）\s+先列提纲给我看/);
  assert.ok(withGuide.indexOf("主人交代的做法") < withGuide.indexOf("- 这件事："), "排在最前面");
  assert.match(withGuide, /不许编/);
  assert.doesNotMatch(briefMd(base, "/x"), /主人交代的做法/);
  assert.doesNotMatch(briefMd({ ...base, guide: "  " }, "/x"), /主人交代的做法/);
});

test("📝 口头点头时顺带说的做法：光点头不算，太短不算", () => {
  assert.equal(guideFromSaid("好"), "");
  assert.equal(guideFromSaid("好的，去吧"), "");
  assert.equal(guideFromSaid("行吧谢谢"), "");
  assert.equal(guideFromSaid("好，先列提纲再写，别做PPT"), "先列提纲再写，别做PPT");
  assert.equal(guideFromSaid("可以，去吧，按上次那个格式来"), "按上次那个格式来");
});

test("📦 电脑里找到的写进任务书、排在最前：像是做好了 = 先核对、对得上不重做；只是相关 = 当底稿改；没有就不写这一段", () => {
  const lines = ["- C:\\demo\\天文社\\输出\\最终版\\观测数据.zip\n  今天 19:00改的，在「最终 / 终稿」那种地方；名字里有「观测数据」"];
  const done = briefMd({ ...input, ready: { lines, done: true } }, "C:\\x");
  assert.ok(done.indexOf("## 电脑里找到的（先看这里）") < done.indexOf("## 先弄清被交代了什么"));
  assert.match(done, /观测数据\.zip/);
  assert.match(done, /\*\*对得上就不要重做\*\*/);
  const maybe = briefMd({ ...input, ready: { lines, done: false } }, "C:\\x");
  assert.match(maybe, /能当底稿就在它上面改/);
  assert.doesNotMatch(maybe, /对得上就不要重做/);
  assert.doesNotMatch(briefMd(input, "C:\\x"), /电脑里找到的/);
});
