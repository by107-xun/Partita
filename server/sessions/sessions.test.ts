import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cnToNum } from "../judge/todoJudge";
import { groundPoint, spokenNumber } from "../screenrec/logic";
import { dropPcEcho } from "../phone/mic";
import { CLASS_TODO_SYSTEM, GROUP_NOTE, MEETING_TODO_SYSTEM, TOPIC_MAX, clipTopic, cueLines, actionable, isSettled, whatFits, afterLine, assemble, buildMeetingTodoInput, chunksOf, dedupeMaybe, findQuote, groundChunk, groundCues, joinSpacedAscii, parseChunk, parseMeetingTodos, parseMerge, quoteIn, quoteTime, sessionRange } from "./logic";
import { extractMeetingSessionTodos, linesFromText, redoSession, retrySessionReview, summarize, unfinishedSessions } from "./run";
import { MAX_PROJECT_BLOCK_CHARS, formatProjectContextBlock, rankProjectFolders } from "./projectContext";
import { sessionBriefText } from "./link";
import { type SessionRecord, _setSessionDir, listSessions, newSessionId, pruneSessions, readSessionText, upsertSession, writeSessionText } from "./store";

const T = Date.parse("2026-10-28T14:00:00+08:00");
const M = 60_000;
const lecture = [
  { atMs: T, text: "今天我们讲光合作用的暗反应 先回顾一下上节课的光反应", self: false },
  { atMs: T + 5 * M, text: "暗反应发生在叶绿体基质里 需要光反应提供的能量", self: false },
  { atMs: T + 20 * M, text: "下周可能会随机抽两个小组上台汇报这一章的内容 大家提前准备一下", self: false },
  { atMs: T + 21 * M, text: "老师是按学号抽吗", self: true },
  { atMs: T + 40 * M, text: "期中考试的范围到第五章为止", self: false },
];

test("📚 场次范围往前多拿一段（场合要攒够十分钟才认得出）；全文按时间排、只标「我」", () => {
  assert.deepEqual(sessionRange(T + 10 * M, T + 90 * M, 10 * M), { fromMs: T, toMs: T + 90 * M });
  const { lines, text } = assemble(lecture, [], dropPcEcho);
  assert.equal(lines.length, 5);
  assert.match(text, /^\[14:00\] 今天我们讲光合作用/);
  assert.match(text, /\[14:21\] 我：老师是按学号抽吗/);
});

test("📚 电脑那路也录到的（外放被手机听到）不算两遍", () => {
  const pc = [{ atMs: T + 5 * M + 2000, text: "暗反应发生在叶绿体基质里 需要光反应提供的能量", self: false }];
  const { lines } = assemble(lecture, pc, dropPcEcho);
  assert.equal(lines.filter((l) => l.text.includes("叶绿体基质")).length, 1);
});

test("📚 多麦场次去重：手机+手表同时录一节课不复读；电脑会议 noteOwnerLine 与随身听主人发言不双录", () => {
  const dual = [
    { atMs: T + 1_000, text: "今天我们讲光合作用的暗反应过程", self: false, device: "phone" as const },
    { atMs: T + 2_000, text: "今天我们讲光合作用的暗反应过程", self: false, device: "watch" as const },
    { atMs: T + 60_000, text: "好的这部分实验数据由我来整理提交", self: true, device: "watch" as const },
    { atMs: T + 61_000, text: "好的这部分实验数据由我来整理提交", self: true, device: "phone" as const },
  ];
  const pc = [
    { atMs: T + 60_500, text: "好的这部分实验数据由我来整理提交", self: true },
  ];
  const { lines, text } = assemble(dual, pc, dropPcEcho);
  assert.equal(lines.filter((l) => l.text.includes("光合作用")).length, 1, "手机+手表双录的讲课只留一份");
  assert.equal(lines.filter((l) => l.text.includes("实验数据由我来整理")).length, 1, "电脑 noteOwnerLine 与随身听主人发言不双录");
  assert.match(text, /\[14:01\] 我：好的这部分实验数据由我来整理提交/);
});

test("📚 切段按行、不切断一句", () => {
  const text = Array.from({ length: 30 }, (_, i) => `[14:${String(i).padStart(2, "0")}] ${"讲".repeat(200)}`).join("\n");
  const cs = chunksOf(text, 1000);
  assert.ok(cs.length > 1);
  assert.ok(cs.every((c) => c.split("\n").every((l) => /^\[14:\d\d\] 讲+$/.test(l))));
  assert.equal(cs.join("\n"), text);
});

test("📚 可能的事要带原话、原话真在原文里（去掉空白标点比）；太短的「原话」不算", () => {
  const { text } = assemble(lecture, [], dropPcEcho);
  assert.equal(quoteIn("下周可能会随机抽两个小组上台汇报", text), true);
  assert.equal(quoteIn("下周可能会，随机抽两个小组！", text), true, "标点不同照认");
  assert.equal(quoteIn("下周一定会抽三个小组", text), false, "改写过的不认");
  assert.equal(quoteIn("下周", text), false, "两个字等于没给");
  assert.equal(quoteTime("随机抽两个小组上台汇报", lecture), T + 20 * M);
});

test("📚 一段的结果回原文核对：编出来的要点 / 原话对不上的可能的事丢掉，并说为什么", () => {
  const { text } = assemble(lecture, [], dropPcEcho);
  const raw = JSON.stringify({
    points: ["暗反应发生在叶绿体基质", "暗反应需要光反应提供能量", "细胞分裂分为四个时期"],
    maybe: [{ what: "可能抽小组上台汇报这一章", quote: "下周可能会随机抽两个小组上台汇报这一章的内容" }, { what: "可能要交实验报告", quote: "下周要交实验报告" }],
  });
  const g = groundChunk(parseChunk(raw), text, cnToNum);
  assert.deepEqual(g.points, ["暗反应发生在叶绿体基质", "暗反应需要光反应提供能量"]);
  assert.deepEqual(g.maybe.map((m) => m.what), ["可能抽小组上台汇报这一章"]);
  assert.equal(g.dropped.length, 2);
  assert.deepEqual(parseChunk("不是 JSON"), { points: [], maybe: [] });
});

test("📚 合起来那步：提纲只能用各段要点里有的，不许合并时编新东西", () => {
  const pts = ["暗反应发生在叶绿体基质", "暗反应需要光反应提供能量", "期中考试范围到第五章"];
  const m = parseMerge(JSON.stringify({ topic: "光合作用的暗反应", outline: ["暗反应发生在叶绿体基质，需要光反应的能量", "期中考试范围到第五章", "线粒体是细胞的动力工厂"] }), pts, cnToNum, "今天我们讲光合作用的暗反应");
  assert.equal(m.topic, "光合作用的暗反应");
  assert.deepEqual(m.outline, ["暗反应发生在叶绿体基质，需要光反应的能量", "期中考试范围到第五章"]);
  assert.equal(m.dropped.length, 1);
});

test("📚 整条：分段抽 → 核对 → 合成（假模型）；同一件可能的事两段都抽到只留一件", async () => {
  const { lines, text } = assemble(lecture, [], dropPcEcho);
  const calls: string[] = [];
  const judge = async (req: { system: string; user: string }) => {
    calls.push(req.system.slice(0, 6));
    if (req.system.includes("现场听写校对员") && JSON.parse(req.user).purpose === "可能的事") return JSON.stringify({ kept: [{ index: 0, object: "汇报", quote: "随机抽两个小组上台汇报" }] });
    if (req.system.includes("现场听写校对员")) return JSON.stringify({ kept: [{ index: 0, quote: "暗反应发生在叶绿体基质里" }, { index: 1, quote: "期中考试的范围到第五章为止" }] });
    if (req.system.includes("分段整理出来的要点")) return JSON.stringify({ topic: "光合作用的暗反应", outline: ["暗反应发生在叶绿体基质", "期中考试范围到第五章为止"] });
    return JSON.stringify({ points: ["暗反应发生在叶绿体基质", "期中考试的范围到第五章为止"], maybe: [{ what: "可能抽小组汇报", quote: "随机抽两个小组上台汇报这一章" }, { what: "可能抽小组汇报这章", quote: "随机抽两个小组上台汇报" }] });
  };
  const s = await summarize(lines, text, judge);
  assert.equal(s?.topic, "光合作用的暗反应");
  assert.equal(s?.outline.length, 2);
  assert.equal(s?.maybe.length, 1);
  assert.equal(s?.maybe[0].atMs, T + 20 * M);
  assert.equal(calls.length, 6, "分段、候选和合并后都须经过原话核对");
  assert.equal(dedupeMaybe([{ what: "a", quote: "随机抽两个小组上台汇报这" }, { what: "b", quote: "随机抽两个小组上台汇报这一章" }]).length, 1);
});

test("📚 下课那句：只在有可能的事时说；没有就不出声（每节课都说一遍会烦）", () => {
  const maybe = [{ what: "可能抽小组上台汇报这一章", quote: "下周可能会随机抽两个小组上台汇报这一章的内容" }];
  assert.equal(afterLine("上课", T, T + 90 * M, { topic: "光合作用的暗反应", maybe }),
    "刚才那节课（14:00–15:30）记下来了，讲的是「光合作用的暗反应」。里面提到「可能抽小组上台汇报这一章」，还没定，先记着，没当成待办。");
  assert.equal(afterLine("开会", T, T + 60 * M, { topic: "x", maybe: [] }), "");
  assert.equal(afterLine("上课", T, T + 90 * M, { topic: "x", maybe: [{ what: "期中考试到第五章", quote: "期中考试的范围到第五章为止" }] }), "", "弱的（没要他拿出东西来）只记着不出声");
});

test("📚 存：全文单独一份文件，记录和全文过了 90 天一起删", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sessions-"));
  try {
    _setSessionDir(dir);
    const id = newSessionId("上课", T);
    assert.equal(id, "202610281400-class");
    writeSessionText(id, "[14:00] 编的全文");
    upsertSession({ id, kind: "上课", fromMs: T, toMs: T + 90 * M, chars: 10, status: "好了", createdAt: T });
    assert.equal(readSessionText(id), "[14:00] 编的全文");
    assert.equal(listSessions().length, 1);
    pruneSessions(T + 91 * 86_400_000);
    assert.equal(listSessions().length, 0);
    assert.equal(readSessionText(id), "", "全文也删了");
  } finally { _setSessionDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("📚 转写太碎、模型照抄不出原话：跟某一行两字词重合够高就认，存的是原文那一截（不是模型的改写）", () => {
  const chunk = [
    "[14:10] 呃我们今天先把这个呃数据的整理讲完然后呢",
    "[14:11] 嗯那个每学完一个单元呢各组呃都要上来上来展示一下差不多二十分钟然后下一个单元也一样轮着来",
    "[14:12] 好那我们看下面这张表",
  ].join("\n");
  const real = findQuote("每学完一个单元各组都要上来展示一下", chunk);
  assert.ok(real && real.includes("展示"), String(real));
  assert.ok(real!.length <= 70, "长行裁成跟原话最贴的那一截");
  assert.equal(findQuote("下周要交一份实验报告", chunk), null, "原文没说过的：找不到");
  assert.equal(actionable({ what: "每单元各组上来展示", quote: real! }), true);
  assert.equal(actionable({ what: "下半学期换老师", quote: "下半学期换另一位老师来给大家上" }), false, "课程安排不算要他做的事");
});

test("📚 模型照抄类别、随便挂一句原文：说法跟原文对不上就丢；「要他做」只看原文不看说法", () => {
  assert.equal(whatFits("可能抽人上台讲", "窗边那排同学"), false);
  assert.equal(whatFits("每单元各组上来展示", "每学完一个单元呢各组都要上来展示一下"), true);
  assert.equal(actionable({ what: "可能抽人上台讲", quote: "这张表我们再看一眼" }), false, "说法里有「抽」不算，原文里得有");
  const chunk = "[10:00] 这台望远镜呢镜筒上有刻度我们看一眼怎么对焦";
  const g = groundChunk({ points: [], maybe: [{ what: "可能抽人上台讲", quote: "镜筒上有刻度我们看一眼怎么对焦" }] }, chunk, cnToNum);
  assert.deepEqual(g.maybe, []);
  assert.equal(g.dropped[0].why, "说法跟原文对不上");
});

test("📚 前后一分半以内的两件算同一件（强的优先）；说法太长 = 照抄原话，丢", () => {
  const d = dedupeMaybe([
    { what: "各组上台展示", quote: "每个单元结束各组上台展示一次", atMs: T },
    { what: "到时候轮流讲", quote: "到时候大家轮流上来讲", atMs: T + 14_000 },
    { what: "期中考试范围", quote: "期中考试的范围到第五章为止", atMs: T + 20 * M },
  ]);
  assert.deepEqual(d.map((m) => m.what), ["各组上台展示", "期中考试范围"]);
  const chunk = "[10:44] 看星图的时候要注意有可能北在上面有可能南在上面你先看看图例是不是北朝上";
  const long = groundChunk({ points: [], maybe: [{ what: "看星图的时候要注意有可能北在上面有可能南在上面要看图例", quote: "看星图的时候要注意有可能北在上面" }] }, chunk, cnToNum);
  assert.equal(long.dropped[0]?.why, "说法太长，像是把原话抄了一遍");
});

test("🏷 起名：这一场记成他起的；同一时段、没被他起过名的跟着改；他起过的不动；起空名 = 去掉", async () => {
  const { setSessionCourse, sessionsView } = await import("./run");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sessions-name-"));
  try {
    _setSessionDir(dir);
    const W = 7 * 86_400_000;
    const rec = (id: string, fromMs: number, o: object = {}) => upsertSession({ id, kind: "上课", fromMs, toMs: fromMs + 90 * M, chars: 1, status: "好了", createdAt: 0, ...o });
    rec("a", T); rec("b", T + W + 10 * M); rec("c", T + 2 * W, { course: "别的", courseFrom: "他起的" }); rec("d", T + 3 * 60 * M);
    assert.equal(setSessionCourse("a", "天文"), 2, "a 自己 + 同一时段的 b");
    const by = Object.fromEntries(sessionsView().items.map((s) => [s.id, `${s.course}|${s.courseFrom}`]));
    assert.deepEqual(by, { a: "天文|他起的", b: "天文|同一时段", c: "别的|他起的", d: "|" });
    setSessionCourse("a", "");
    assert.equal(sessionsView().items.find((s) => s.id === "a")?.course, "");
  } finally { _setSessionDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("📚 定下来的作业（有截止 + 要交 + 没说「可能」）不算可能的事，走待办那条；没定的照旧留着", () => {
  assert.equal(isSettled("周五之前交望远镜日志"), true);
  assert.equal(isSettled("11号把星图练习册上传到网盘"), true);
  assert.equal(isSettled("流星雨那阵也许组织夜观测，到时候交记录"), false, "说了也许 / 到时候");
  assert.equal(isSettled("每章结束轮流讲讲各自拍到的星云"), false, "没截止");
  const chunk = "[14:30] 周五之前交望远镜日志哈\n[14:40] 流星雨那阵也许组织夜观测然后各组上去展示拍到的星云";
  const g = groundChunk({ points: [], maybe: [
    { what: "周五前交望远镜日志", quote: "周五之前交望远镜日志" },
    { what: "也许夜观测后各组展示星云", quote: "流星雨那阵也许组织夜观测然后各组上去展示拍到的星云" },
  ] }, chunk, cnToNum);
  assert.deepEqual(g.maybe.map((m) => m.what), ["也许夜观测后各组展示星云"]);
  assert.equal(g.dropped[0].why, "定下来的（有截止），走待办那条");
});

test("📚 大脑重启后接着做的：只有等转写和总结到一半的", () => {
  const rec = (id: string, status: SessionRecord["status"]): SessionRecord => ({ id, kind: "上课", fromMs: T, toMs: T + M, chars: 0, status, createdAt: T });
  const all = [rec("a", "等转写"), rec("b", "总结中"), rec("c", "好了"), rec("d", "没听到多少"), rec("e", "本机模型没开"), rec("f", "出错")];
  assert.deepEqual(unfinishedSessions(all).map((s) => s.id), ["a", "b"]);
});

test("📚 中文念的数和总结里的阿拉伯数字对得上（逐位念、带单位、小数）", () => {
  const ok = (p: string, src: string) => groundPoint(p, src, cnToNum).ok;
  assert.equal(ok("综述发表于2019年", "这篇综述是二零一九年发表的"), true);
  assert.equal(ok("风险比为0.76", "风险比是零点七六"), true);
  assert.equal(ok("纳入305名患者", "一共纳入三百零五名患者"), true);
  assert.equal(ok("共12480人", "总共一万两千四百八十人"), true);
  assert.equal(ok("目标是150", "目标一百五"), true, "口语省掉末尾单位");
  assert.equal(ok("共有305名", "一共纳入三百名患者"), false, "念的不是这个数照样挡");
  assert.equal(spokenNumber("二零一九"), "2019");
  assert.equal(spokenNumber("三百零五"), "305");
  assert.equal(spokenNumber("一万两千"), "12000");
});

test("📚 只差英文词的要点留下并写明；数字对不上的照旧丢", () => {
  const chunk = "[14:00] 这次一共看了八篇随机对照试验的论文结果都差不多";
  const g = groundChunk({ points: ["一共看了八篇随机对照试验的论文 RCT", "一共看了9篇随机对照试验的论文"], maybe: [] }, chunk, cnToNum);
  assert.deepEqual(g.points, ["一共看了八篇随机对照试验的论文 RCT（转写里没对上：RCT）"]);
  assert.equal(g.dropped.length, 1);
});

test("📚 老师布置要发要交的算要做的事；台上讲展望、现场规矩不算", () => {
  assert.equal(actionable({ what: "把幻灯片传到群里", quote: "今天的幻灯片都传到群里去" }), true);
  assert.equal(actionable({ what: "把稿子给我", quote: "下周之前把稿子都给我" }), true);
  assert.equal(actionable({ what: "展望", quote: "我们汇报的结论是今后的研究还要进一步验证" }), false);
  assert.equal(actionable({ what: "规矩", quote: "第三组开始汇报每组八分钟到点就停" }), false);
});

test("📚 布置给各组、有截止的留在可能的事并写明白；只给他一个人的照旧走待办", () => {
  const chunk = "[15:00] 各组下次上课之前把幻灯片都发到群里面标清楚分工\n[15:01] 你下次上课之前把幻灯片交给我";
  const g = groundChunk({ points: [], maybe: [
    { what: "幻灯片发到群里标分工", quote: "各组下次上课之前把幻灯片都发到群里面标清楚分工" },
    { what: "幻灯片交给老师", quote: "你下次上课之前把幻灯片交给我" },
  ] }, chunk, cnToNum);
  assert.equal(g.maybe.length, 1);
  assert.ok(g.maybe[0].what.endsWith(GROUP_NOTE));
  assert.ok(g.dropped.some((d) => d.why.includes("走待办")));
});

test("📚 主题太长在停顿处收住，不切在半截", () => {
  const long = "本次课程由几个小组汇报，涵盖甲方案、乙方案、丙方案、丁方案以及后续的戊方案和己方案的比较分析结果";
  const c = clipTopic(long);
  assert.ok(c.length <= TOPIC_MAX && c.endsWith("等"));
  assert.equal(clipTopic("短主题"), "短主题");
});

test("📚 候选句太多时，先留真在布置事情的：满堂汇报挤不掉最后那句作业", () => {
  const lines = Array.from({ length: 30 }, (_, i) => ({ atMs: i, text: `第${i}组上台汇报他们的研究`, self: false }));
  lines.push({ atMs: 99, text: "今天的幻灯片都传到群里去", self: false });
  const c = cueLines(lines, [], 12);
  assert.equal(c.length, 12);
  assert.ok(c.at(-1)!.text.includes("传到群里"));
  assert.deepEqual(c.map((x) => x.n), Array.from({ length: 12 }, (_, i) => i + 1));
});

test("📋 会议纪要英文拆字核对 + 会议任务动词 + 整场上下文待办抽取", async () => {
  assert.equal(joinSpacedAscii("我负责做 b i a 和 d d l 两周"), "我负责做 bia 和 ddl 两周");
  assert.equal(actionable({ what: "整理成 Excel 分 sheet", quote: "把数据整理成 excel 分 sheet 标明清楚" }), true);
  assert.equal(actionable({ what: "找文献搭模型", quote: "先去找相关文献，后面再各自搭模型" }), true);
  assert.equal(whatFits("做一个Excel分sheet标明", "做一个 excel 分 sheet 标明清楚"), true);

  const pts = ["先把卫星遥感数据按季节整理成表格", "对比两组反演模型的误差分布"];
  const merged = parseMerge(
    JSON.stringify({
      topic: "卫星遥感数据整理与 NDVI 模型对比",
      outline: ["先把卫星遥感数据按季节整理成表格", "对比两组 NDVI 反演模型的误差分布"],
    }),
    pts,
    cnToNum,
    "今天开会先把卫星遥感数据按季节整理成表格再对比两组反演模型的误差分布",
  );
  assert.equal(merged.topic, "卫星遥感数据整理与 NDVI 模型对比");
  assert.equal(merged.outline.length, 2);

  const mtg = [
    { atMs: T, text: "今天开会先把卫星遥感相关的公开文献找齐，按年份整理成表格", self: false },
    { atMs: T + 10 * M, text: "表格里要提取传感器的分辨率和覆盖周期两个字段", self: false },
    { atMs: T + 45 * M, text: "那分工就是我负责找近五年的光学影像数据，截止时间两周", self: true },
    { atMs: T + 46 * M, text: "行，队友那边去整理雷达影像的综述文档", self: false },
  ];
  const { lines, text } = assemble(mtg, [], dropPcEcho);
  const input = buildMeetingTodoInput(["整理卫星遥感公开文献并按分工提取数据"], lines);
  assert.ok(input.includes("【整场会议提纲"));
  assert.ok(input.includes("我：那分工就是我负责找近五年的光学影像数据"));

  const fakeRaw = JSON.stringify({
    todos: [
      { what: "整理公开文献成表格", quote: "先把卫星遥感相关的公开文献找齐，按年份整理成表格", when: "", mine: false },
      { what: "找近五年光学影像数据", quote: "那分工就是我负责找近五年的光学影像数据，截止时间两周", when: "两周", mine: true },
      { what: "编造的假待办", quote: "明天去买五十箱矿泉水送到操场", when: "明天", mine: true },
    ],
  });
  const parsed = parseMeetingTodos(fakeRaw, text, lines);
  assert.equal(parsed.length, 2, "编造的原话会被原文核对丢掉");
  assert.equal(parsed[0].mine, true, "主人本人的待办排在前面");
  assert.equal(parsed[0].when, "两周");
  assert.equal(parsed[0].atMs, T + 45 * M);

  const viaRun = await extractMeetingSessionTodos(lines, text, ["整理卫星遥感公开文献"], async () => fakeRaw);
  assert.equal(viaRun.length, 2);
});

test("📁 轻量项目目录匹配 + 术语纠偏放行 + 说话人标签 + 干活任务书第 2 层挂载", () => {
  const ranked = rankProjectFolders([
    {
      dir: "C:\\Users\\demo\\Desktop\\遥感项目\\11.24\\材料",
      mtime: T - 600_000,
      fileCount: 3,
      files: [
        { name: "高分二号光学影像反演模型.xlsx", mtime: T - 600_000 },
        { name: "NDVI植被指数指标说明.pdf", mtime: T - 3600_000 },
      ],
    },
    {
      dir: "C:\\Users\\demo\\Desktop\\导出文本\\分页",
      mtime: T - 60_000,
      fileCount: 150,
      files: Array.from({ length: 10 }, (_, i) => ({ name: `${i + 1}.txt`, mtime: T - 60_000 })),
    },
    {
      dir: "C:\\Users\\demo\\Desktop\\无关旅游照片",
      mtime: T - 300_000,
      fileCount: 2,
      files: [{ name: "海边日落.jpg", mtime: T - 300_000 }],
    },
  ], "今天讨论光学影像反演模型和植被指数NDVI的参数整理", T);
  assert.equal(ranked.length, 1, "只命中语义相关的项目目录，忽略海量纯数字导出目录与无关目录");
  assert.ok(ranked[0].tail.includes("遥感项目"));
  const block = formatProjectContextBlock(ranked);
  assert.ok(block.length <= MAX_PROJECT_BLOCK_CHARS, "严格限长不拖慢推理");
  assert.ok(block.includes("高分二号光学影像反演模型.xlsx"));

  const merged = parseMerge(
    JSON.stringify({ topic: "高分二号光学影像反演模型讨论", outline: ["基于高分二号光学影像反演模型整理植被指数参数"] }),
    ["基于高分二耗光学影像反演模型整理植被指数参数"],
    cnToNum,
    "今天聊高分二耗光学影像反演模型整理植被指数参数",
    block,
  );
  assert.equal(merged.topic, "高分二号光学影像反演模型讨论");
  assert.equal(merged.outline.length, 1);

  const withSpk = [
    { atMs: T, text: "这块数据你负责整理成表格", self: false, speaker: "spk1" },
    { atMs: T + 60_000, text: "好的我这周整理完", self: true },
  ];
  const { text } = assemble(withSpk, [], dropPcEcho);
  assert.ok(text.includes("[spk1] 这块数据你负责整理成表格"));
  assert.equal(findQuote("这块数据你负责整理成表格", text), "这块数据你负责整理成表格");
  const parsedLines = linesFromText(text, T);
  assert.equal(parsedLines[0].speaker, "spk1");
  assert.equal(parsedLines[1].self, true);

  const parsedTodo = parseMeetingTodos(
    JSON.stringify({
      todos: [{
        what: "整理高分二号光学影像参数",
        details: "整理成Excel不填模型，提取分辨率与覆盖周期",
        quote: "这块数据你负责整理成表格",
        when: "两周",
        mine: true,
      }],
    }),
    text,
    withSpk,
  );
  assert.equal(parsedTodo.length, 1);
  assert.equal(parsedTodo[0].details, "整理成Excel不填模型，提取分辨率与覆盖周期");

  const brief = sessionBriefText(
    {
      sessions: [{
        id: "202610281400-meeting",
        kind: "开会",
        fromMs: T,
        toMs: T + 60 * M,
        chars: 100,
        status: "好了",
        createdAt: T,
        summary: { topic: "光学影像模型", outline: ["提取分辨率参数"], maybe: [], dropped: [] },
        projectDirs: [{ dir: ranked[0].dir, files: ranked[0].files }],
      }],
      course: "",
      heard: [],
    },
    (id) => `C:\\tmp\\${id}.txt`,
  );
  assert.ok(brief.includes("【电脑里相关的项目资料目录"));
  assert.ok(brief.includes("高分二号光学影像反演模型.xlsx"));
});

test("会议制度按主题收成一句，证据保留原文及时间；拼接引文不会进入纪要", async () => {
  const lines = [{ atMs: T, text: "同一件藏品借出以前，要先登记编号。", self: false }];
  const judge = async (req: { system: string }) => {
    if (req.system.includes('{"notes":')) assert.match(req.system, /json/i);
    if (req.system.includes('{"notes":')) return JSON.stringify({ notes: [
      { topic: "藏品登记", summary: "藏品借出以前先登记编号", quote: "藏品借出以前要先登记编号" },
      { topic: "登记流程", summary: "先归库再借出", quote: "归库再借出" },
    ] });
    if (req.system.includes("现场听写校对员")) return '{"kept":[{"index":0,"quote":"藏品借出以前，要先登记编号"}]}';
    return '{"points":[],"maybe":[]}';
  };
  const summary = await summarize(lines, "[14:00] " + lines[0].text, judge, [], "开会");
  assert.deepEqual(summary?.outline, ["藏品借出以前先登记编号"]);
  assert.equal(summary?.outlineEvidence?.[0].quote, "藏品借出以前，要先登记编号");
  assert.equal(summary?.outlineEvidence?.[0].atMs, T);
  assert.deepEqual(summary?.maybe, []);
});

test("会后核对中途掉线可先给出确定的交代，恢复时同一句不会生成第二份清单", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-offer-retry-"));
  _setSessionDir(dir);
  const { pendingOffers } = await import("../screenrec/offers");
  const fromMs = Math.floor(Date.now() / M) * M;
  const id = newSessionId("开会", fromMs);
  const what = "预约望远镜检修", quote = "我来预约望远镜检修";
  try {
    const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }).format(fromMs);
    const text = `[${time}] 我：${quote}`;
    writeSessionText(id, text);
    upsertSession({ id, kind: "开会", fromMs, toMs: fromMs + M, chars: text.length, status: "好了", createdAt: fromMs });
    let disconnected = true;
    const judge = async (req: { system: string }) => {
      if (req.system === MEETING_TODO_SYSTEM) return JSON.stringify({ todos: [{ what, quote, mine: true }] });
      if (req.system.includes('{"notes":')) return '{"notes":[]}';
      if (req.system.includes("个人待办")) {
        if (disconnected) throw new Error("fetch failed");
        return JSON.stringify({ items: [{ id: 0, state: "pending", title: what, evidence: quote }] });
      }
      return '{"points":[],"maybe":[]}';
    };
    const failed = await redoSession(id, judge);
    const count = () => pendingOffers().flatMap(o => o.items).filter(i => i.title === what && Math.abs(i.atMs - fromMs) < M).length;
    assert.ok(failed?.reviewRetryAt);
    assert.equal(count(), 1);
    disconnected = false;
    const restored = await retrySessionReview(failed!.reviewRetryAt!, judge);
    assert.equal(restored?.reviewRetryAt, undefined);
    assert.equal(count(), 1);
  } finally { _setSessionDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("场次掉线时原纪要和原文可读，恢复后重试一次，正常空清单不会重新排队", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-retry-"));
  _setSessionDir(dir);
  try {
    const text = "[14:00] 日食观测的器材清单已经归档。";
    const id = newSessionId("开会", T);
    const previous = { topic: "日食观测", outline: ["保留之前的纪要"], maybe: [], dropped: [] };
    writeSessionText(id, text);
    upsertSession({ id, kind: "开会", fromMs: T, toMs: T + M, chars: text.length, status: "好了", createdAt: T, summary: previous });
    const lost = await redoSession(id, async () => { throw new Error("fetch failed"); });
    assert.deepEqual(lost?.summary, previous);
    assert.ok(lost?.reviewRetryAt);
    assert.equal(readSessionText(id), text);
    _setSessionDir(dir);
    const stable = async (req: { system: string }) => {
      if (req.system === MEETING_TODO_SYSTEM) return '{"todos":[]}';
      if (req.system.includes('{"notes":')) return '{"notes":[]}';
      return '{"points":[],"maybe":[]}';
    };
    const result = await retrySessionReview(lost!.reviewRetryAt!, stable);
    assert.equal(result?.status, "好了");
    assert.equal(result?.reviewRetryAt, undefined);
    assert.equal(await retrySessionReview(Date.now() + 3_600_000, stable), null);
  } finally { _setSessionDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🛡 散会出纪要前整场内容复核门禁：拦住假会议（开黑/闲聊），手动标记与真会议照常放行", async () => {
  const { sessionContentGate } = await import("./logic");
  const { verifySessionContent } = await import("./run");

  const gameTranscript = "[20:01] 快开大对面残血了别放跑\n[20:05] 我：拉我一下我倒地了先封烟打药\n[20:10] 中路打野来抓人了快推塔";
  assert.equal(sessionContentGate("开会", gameTranscript).ok, false, "游戏开黑直接被规则门禁拦下");
  assert.equal(sessionContentGate("上课", gameTranscript).ok, false, "游戏语音也不当上课");

  const casualTranscript = "[20:01] 哈哈笑死我了晚上吃啥呀\n[20:05] 要不点杯奶茶顺便聊聊天好爽\n[20:10] 哈哈吃啥火锅还是烧烤啊闲聊真开心哈哈牛逼";
  assert.equal(sessionContentGate("开会", casualTranscript).ok, false, "重度日常闲聊被规则门禁拦下");

  const realMeeting = "[14:01] 今天同步一下这周的项目进度和分工排期\n[14:05] 我：前端接口方案文档周五截止前发群里评审\n[14:10] 好，测试联调和上线里程碑下周例会再复盘";
  const realGate = sessionContentGate("开会", realMeeting);
  assert.equal(realGate.ok, true);
  assert.equal(realGate.ambiguous, false, "强会议特征不需要额外调复核模型");

  let modelCalled = 0;
  const mockJudge = async () => { modelCalled++; return "CASUAL"; };
  assert.equal((await verifySessionContent("开会", realMeeting, { judge: mockJudge })).ok, true);
  assert.equal(modelCalled, 0, "明确真会议零额外模型开销");

  const ambiguousChat = "[15:01] 你昨天看的那本书感觉怎么样啊\n[15:05] 还行就是节奏有点慢我还没看完\n[15:10] 嗯周末有空再去书店转转看看有没有别的";
  const ambCheck = await verifySessionContent("开会", ambiguousChat, { judge: mockJudge });
  assert.equal(ambCheck.ok, false, "弱特征场次经复核模型判为闲聊时拦截");
  assert.equal(modelCalled, 1);

  assert.equal((await verifySessionContent("开会", gameTranscript, { manual: true, judge: mockJudge })).ok, true, "手表手动标记永远尊重主人");
});

test("🎓 课后待办抽取：三句连讲的小组作业不被截断；长课尾段作业优先保底并生成课堂纪要待办清单", async () => {
  const multiLines = [
    { atMs: T, text: "接下来布置一下本学期的小组作业", self: false },
    { atMs: T + 18_000, text: "任选一颗近地小行星分析轨道演化规律", self: false },
    { atMs: T + 36_000, text: "最后一次课第十八周上台做展示汇报", self: false },
  ];
  const cands = cueLines(multiLines, [], 12);
  assert.ok(cands[0].text.includes("小组作业") && cands[0].text.includes("轨道演化规律") && cands[0].text.includes("第十八周"));
  const g = groundCues(JSON.stringify({ items: [{ n: 1, what: "小组任选小行星分析轨道并第18周汇报" }] }), cands);
  assert.equal(g.maybe.length, 1, "三句拼接后说法能对上原文，不再被误判丢掉");

  const filler = Array.from({ length: 120 }, (_, i) => ({
    atMs: T + i * 40_000,
    text: `第${i + 1}段讲解某篇经典天体物理论文和历史观测报告里的光谱参数要求与数据推演过程`,
    self: false,
  }));
  const tailHw = [
    { atMs: T + 121 * 40_000, text: "下课之前把今天的随堂实践作业提交到系统里", self: false },
    { atMs: T + 122 * 40_000, text: "另外布置一个小组作业，任选一颗近地小行星分析轨道演化，第十八周汇报", self: false },
    { atMs: T + 123 * 40_000, text: "本门课用期末论文替代考试，具体写作要求下周公布", self: false },
  ];
  const classInput = buildMeetingTodoInput(["近地小行星轨道演化讲授"], [...filler, ...tailHw], 2400, "", "上课");
  assert.ok(classInput.includes("【整堂课提纲"), "课堂使用专属提纲标题");
  assert.ok(classInput.includes("随堂实践作业提交到系统"), "尾段课堂作业不被前段讲课挤掉");
  assert.ok(classInput.includes("布置一个小组作业"), "尾段小组作业完整保留");
  assert.ok(classInput.includes("期末论文替代考试"), "尾段期末论文完整保留");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "class-session-todo-"));
  const prevData = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  _setSessionDir(dir);
  const { pendingOffers } = await import("../screenrec/offers");
  const fromMs = Math.floor(Date.now() / M) * M - 120 * M;
  const id = newSessionId("上课", fromMs);
  const quoteGroup = "另外布置一个小组作业，任选一颗近地小行星分析轨道演化，第十八周汇报";
  const quotePaper = "本门课用期末论文替代考试，具体写作要求下周公布";
  try {
    const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }).format(fromMs);
    const text = `[${time}] ${quoteGroup}\n[${time}] ${quotePaper}`;
    writeSessionText(id, text);
    upsertSession({ id, kind: "上课", course: "天体力学", fromMs, toMs: fromMs + 90 * M, chars: text.length, status: "好了", createdAt: fromMs });
    let sawClassPrompt = false;
    const judge = async (req: { system: string }) => {
      if (req.system === CLASS_TODO_SYSTEM) {
        sawClassPrompt = true;
        return JSON.stringify({
          todos: [
            { what: "完成小组作业并第18周汇报", details: "任选一颗近地小行星分析轨道演化", quote: quoteGroup, when: "第十八周", mine: false },
            { what: "准备天体力学期末论文", details: "替代考试，具体写作要求下周公布", quote: quotePaper, when: "下周", mine: false },
          ],
        });
      }
      if (req.system.includes("个人待办")) {
        return JSON.stringify({
          items: [
            { id: 0, state: "pending", title: "完成小组作业第18周汇报", evidence: quoteGroup },
            { id: 1, state: "pending", title: "准备期末论文", evidence: quotePaper },
          ],
        });
      }
      return '{"points":[],"maybe":[]}';
    };
    const res = await redoSession(id, judge);
    assert.equal(res?.status, "好了");
    assert.equal(sawClassPrompt, true, "上课场次必须走 CLASS_TODO_SYSTEM 抽取课后待办");
    const classOffer = pendingOffers().find((o) => o.source === "课堂纪要·天体力学");
    assert.ok(classOffer, "生成了课堂纪要待办清单");
    assert.equal(classOffer!.items.length, 2);
    assert.equal(classOffer!.items[0].details, "任选一颗近地小行星分析轨道演化");
  } finally {
    _setSessionDir(null);
    if (prevData === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔁 课后复用统一待办回头看：下节课补充论文要求/定时间或改期，直接原地更新已有待办不重造", async () => {
  const { isSessionSummarySource, parseFollowups } = await import("../goals/chatFollowup");
  assert.equal(isSessionSummarySource("课堂纪要·天体力学"), true);
  assert.equal(isSessionSummarySource("会议纪要·上下文"), true);
  assert.equal(isSessionSummarySource("微信·小林"), false);

  const now = Date.parse("2026-12-08T15:30:00+08:00");
  const pts = ["现场：天体力学小组汇报改到12月22号下午两点"];
  const timedItem = {
    ref: 1,
    kind: "todo" as const,
    id: 88,
    what: "天体力学小组汇报",
    quote: "第十八周上台做小组汇报",
    hasDue: true,
    dueAt: new Date(Date.parse("2026-12-18T14:00:00+08:00")).toISOString(),
    createdAt: now - 10 * 86_400_000,
    crossChat: true,
  };
  const rescheduled = parseFollowups(
    JSON.stringify({ followups: [{ ref: 1, state: "time", when: "12月22号下午两点", quote: pts[0] }] }),
    pts,
    [timedItem],
    now,
    now,
    "课堂纪要·天体力学",
    [],
    [now],
  );
  assert.equal(rescheduled.length, 1, "课后纪要明确改期允许更新已有待办");
  assert.equal(rescheduled[0].dueAt, new Date(Date.parse("2026-12-22T14:00:00+08:00")).toISOString());

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "class-followup-e2e-"));
  const prevData = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  _setSessionDir(dir);
  const { initMemory, memoryDb } = await import("../memory");
  const { addTodo, initTodos, openTodos } = await import("../todos");
  const { pendingOffers } = await import("../screenrec/offers");
  if (!memoryDb()) initMemory();
  initTodos();
  const curNow = Math.floor(Date.now() / M) * M;
  const tenDaysAgoIso = new Date(curNow - 10 * 86_400_000).toISOString();
  const tid = addTodo({
    what: "准备天体力学期末论文",
    origin: "extracted",
    discharge: "on_say_done",
    confidence: null,
    originNote: "课堂原话（课堂纪要·天体力学）：期末论文替代考试，具体写作要求下周公布",
  });
  assert.ok(tid > 0);
  memoryDb()!.prepare("update todos set created_at=? where id=?").run(tenDaysAgoIso, tid);

  const fromMs = curNow - 60 * M;
  const id = newSessionId("上课", fromMs);
  const updateQuote = "天体力学期末论文选题确定为双星轨道演化分析，下周三前提交";
  try {
    const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }).format(curNow - 5 * M);
    const text = `[${time}] ${updateQuote}`;
    writeSessionText(id, text);
    upsertSession({ id, kind: "上课", course: "天体力学", fromMs, toMs: curNow, chars: text.length, status: "好了", createdAt: fromMs });
    let refereeCalled = false;
    const judge = async (req: { system: string }) => {
      if (req.system.includes("待办消账与进度裁判")) {
        refereeCalled = true;
        return JSON.stringify({
          followups: [{
            ref: 1,
            state: "detail",
            what: "写双星轨道演化分析期末论文",
            when: "",
            quote: `现场：${updateQuote}`,
          }],
        });
      }
      if (req.system === CLASS_TODO_SYSTEM) {
        return JSON.stringify({
          todos: [{ what: "写双星轨道演化分析期末论文", details: "下周三前提交", quote: updateQuote, when: "下周三", mine: false }],
        });
      }
      if (req.system.includes("个人待办")) {
        return JSON.stringify({
          items: [{ id: 0, state: "pending", title: "写双星轨道演化分析期末论文", evidence: updateQuote }],
        });
      }
      return '{"points":[],"maybe":[]}';
    };
    const res = await redoSession(id, judge);
    assert.equal(res?.status, "好了");
    assert.equal(refereeCalled, true, "下课总结必须调用统一待办状态裁判检查旧待办更新");
    const updated = openTodos(20).find((t) => t.id === tid);
    assert.equal(updated?.what, "写双星轨道演化分析期末论文", "旧待办标题被原地补全");
    assert.ok(updated?.dueAt, "原话带截止时间时一并补上 dueAt");
    const dupOffer = pendingOffers().find((o) => o.source === "课堂纪要·天体力学");
    assert.equal(dupOffer, undefined, "已原地更新的待办不重复生成新待确认项");
  } finally {
    memoryDb()?.prepare("delete from todos where id=?").run(tid);
    _setSessionDir(null);
    if (prevData === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
