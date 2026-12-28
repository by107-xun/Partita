import assert from "node:assert/strict";
import { test } from "node:test";
import { WORK_TRANSCRIPT_MAX_CHARS, briefHead, carryPlaceOver, namedPlaceIn, observedBlockForWork, situationBlock, transcriptForWork } from "./workBrief";

test("★★★ 原话在最上面，判断器的理解降一级", () => {
  const head = briefHead("再下一边", "在 E:\\agent_test 文件夹里下载并安装 workbuddy 安装包");
  const lines = head.trimEnd().split("\n");
  assert.ok(lines[0].includes("再下一边"), `第一行必须是原话，实际：${lines[0]}`);
  assert.ok(lines[0].startsWith("主人原话"), "得标明这是原话，不是又一句理解");
  assert.ok(head.includes("以原话为准"), "两边打架时的裁决必须写死在任务书里");
  assert.ok(head.includes("workbuddy"), "理解得留着当上下文提示");
  assert.ok(head.indexOf("再下一边") < head.indexOf("workbuddy"), "原话必须在理解前面");
});

test("★ 没拿到原话、或者原话跟理解一样 —— 就别白占两行", () => {
  assert.equal(briefHead("", "装个 zcode"), "装个 zcode\n");
  assert.equal(briefHead("装个 zcode", "装个 zcode"), "装个 zcode\n");
  assert.equal(briefHead("  装个 zcode  ", "装个 zcode"), "装个 zcode\n", "前后空白不算不一样");
  assert.equal(briefHead("", ""), "");
});

test("★ 原话里的换行压平 —— 任务书的第一行就该是一行", () => {
  const head = briefHead("再下\n一边", "下载 workbuddy");
  assert.ok(head.split("\n")[0].includes("再下 一边"));
});

test("★★ 三种真机写法，都得揪得出那个地方", () => {
  assert.equal(namedPlaceIn('"E:\\agent_test"在这里下载一个workbuddy的安装包'), "E:\\agent_test");
  assert.equal(namedPlaceIn("在 E:\\agent_test 文件夹里下载并安装 workbuddy 安装包"), "E:\\agent_test");
  assert.equal(namedPlaceIn("在E:\\agent_test文件夹里下载workbuddy的安装包"), "E:\\agent_test");
});

test("★★ 正斜杠也算点名 —— 打包验收当场撞到的真 bug", () => {
  assert.equal(namedPlaceIn("帮我在 E:/agent_test 里建一个 pack_probe.txt"), "E:\\agent_test");
  assert.equal(namedPlaceIn("放 E:/a/b/c 里"), "E:\\a\\b\\c");
  assert.equal(namedPlaceIn("放到 E:/ 就行"), "", "光一个盘符照样不算点名");
  assert.equal(namedPlaceIn("下到 D:/下载 里"), "");
});

test("★ 没点名地方、或者截完只剩个盘符 —— 就当没点名", () => {
  assert.equal(namedPlaceIn("帮我装个 zcode"), "");
  assert.equal(namedPlaceIn("放到 E:\ 就行"), "", "光一个盘符不算点名");
  assert.equal(namedPlaceIn("下到 E:\我的文件夹"), "");
});

const LAST_GOAL = "去查清楚并把它装上：在 E:\\agent_test 文件夹里下载并安装 workbuddy 安装包";

test("★★★ 这次没说放哪、上一件活说了 → 接上（真机 18:35 那一格）", () => {
  const out = carryPlaceOver("去下载并安装 workbuddy 安装包", "再试试workbuddy的安装包下载呢", LAST_GOAL, true);
  assert.ok(out.includes("E:\\agent_test"), `地方得接上，实际：${out}`);
  assert.ok(out.startsWith("去下载并安装 workbuddy 安装包"), "原来那句要留在前面，接的是补充");
});

test("★★★ 他这次说了放哪 —— 就以他说的为准，绝不拿旧地方盖", () => {
  const w = "把 workbuddy 安装包下到 D:\\新地方";
  assert.equal(carryPlaceOver(w, "下到 D 盘新地方", LAST_GOAL, true), w);
  const w2 = "下载 workbuddy 安装包";
  assert.equal(carryPlaceOver(w2, "这次下到 D:\\新地方", LAST_GOAL, true), w2);
  const w3 = "下载 workbuddy 安装包";
  assert.equal(carryPlaceOver(w3, "下到桌面就行", LAST_GOAL, true), w3);
});

test("★★★ 不是同一件事 —— 一个字都不许接", () => {
  const w = "下载 chrome 安装包";
  assert.equal(carryPlaceOver(w, "帮我下个 chrome 安装包", LAST_GOAL, false), w);
});

test("★ 上一件活自己也没点名地方 → 没得接", () => {
  const w = "下载 workbuddy 安装包";
  assert.equal(carryPlaceOver(w, "再试试", "去查清楚并把它装上：workbuddy", true), w);
});

test("★★★ 网址里的 s:// 不是 s 盘 —— 下载那趟工作目录落到了桌面", () => {
  assert.equal(namedPlaceIn("把 https://www.example.com 的首页下载到 E:\\agent_test\\dlA 里，存成 example.html"), "E:\\agent_test\\dlA");
  assert.equal(namedPlaceIn("下载 https://www.example.com/a.exe"), "", "光一个网址不算点名了地方");
  const w = "再下一遍 https://www.example.com/a.exe";
  assert.ok(carryPlaceOver(w, w, LAST_GOAL, true).includes("E:\\agent_test"), "网址不是地方，上一件的地方该接上");
});

const B = (s: string) => s.replace(/\//g, String.fromCharCode(92));
const DISK = new Set(["E:/work", "E:/work/years plan", "E:/work/years plan/录屏测试", "E:/work/years plan/录屏测试/run-1", "E:/agent"].map(B));
const has = (p: string) => DISK.has(p);

test("★★★ 盘上真有的段：空格、中文都认得过去", () => {
  assert.equal(namedPlaceIn(B("好，放到 E:/work/years plan/录屏测试/run-1 里"), has), B("E:/work/years plan/录屏测试/run-1"));
  assert.equal(namedPlaceIn(B("在E:/work/years plan/录屏测试里下载个东西"), has), B("E:/work/years plan/录屏测试"));
  assert.equal(namedPlaceIn("下到 E:/work/years plan/录屏测试/run-1，谢谢", has), B("E:/work/years plan/录屏测试/run-1"));
});

test("★★★ 盘上有的走完、后面是他要新建的 → 新的那段照老规矩（遇空格 / 中文停）", () => {
  assert.equal(namedPlaceIn(B("放到 E:/work/years plan/new_dir 里"), has), B("E:/work/years plan/new_dir"));
  assert.equal(namedPlaceIn(B("放到 E:/work/years plan/新目录 里"), has), B("E:/work/years plan"), "新的中文名认不准，退到盘上有的那一层");
});

test("★ 词边界：盘上有 E:/agent，不许把「agent_test」切成「agent」", () => {
  assert.equal(namedPlaceIn(B("在 E:/agent_test 里建个文件"), has), B("E:/agent_test"));
  assert.equal(namedPlaceIn(B("在E:/agent_test文件夹里下载"), has), B("E:/agent_test"));
});

test("★★ 引号 / 书名号括着的：整段就是，盘上没有也认（他明说了边界）", () => {
  assert.equal(namedPlaceIn(B("放到「E:/新的 文件夹/子目录」里"), has), B("E:/新的 文件夹/子目录"));
  assert.equal(namedPlaceIn(B('放到 "D:/my files/笔记" 里'), has), B("D:/my files/笔记"));
  assert.equal(namedPlaceIn("放到“E:/”里", has), "", "引号里光一个盘符照样不算");
});

test("盘上什么都没有时，跟老规矩逐字一样", () => {
  const none = () => false;
  assert.equal(namedPlaceIn("放 E:/a/b/c 里", none), B("E:/a/b/c"));
  assert.equal(namedPlaceIn(B("在E:/agent_test文件夹里下载workbuddy的安装包"), none), B("E:/agent_test"));
  assert.equal(namedPlaceIn(B("下到 E:/我的文件夹"), none), "");
  assert.equal(namedPlaceIn(B("把 https://www.example.com 的首页下载到 E:/agent_test/dlA 里，存成 example.html").replace(B("https://"), "https://"), none), B("E:/agent_test/dlA"));
  assert.equal(namedPlaceIn(B("下到 E:/demo-workspace/my plan/x 里"), none), B("E:/demo-workspace/my"));
});

test("🧭 任务书里「他眼下的情况」：在做什么 + 这阵子在忙的（最多 3 件）；标明只用来懂指代；啥都没有就不加", () => {
  const s = situationBlock("看视频（某站 里的「秋季邀请赛 红队 vs 蓝队」）", ["在追「秋季邀请赛」", "在推进「小鱼塘」", "想把吉他练熟", "第四件"]);
  assert.match(s, /^【他眼下的情况/);
  assert.match(s, /只用来弄懂他话里的「那个 \/ 这事」/);
  assert.match(s, /他没提的别顺手去办/);
  assert.match(s, /· 他此刻在：看视频/);
  assert.match(s, /在追「秋季邀请赛」；在推进「小鱼塘」；想把吉他练熟\n/);
  assert.doesNotMatch(s, /第四件/);
  assert.equal(situationBlock("", []), "");
  assert.doesNotMatch(situationBlock("", ["在推进「小鱼塘」"]), /此刻在/, "不知道他在做什么就不写那行");
});

test("👂 任务书里「可能相关的见闻」：最多 3 条 + 他的事；标明可能听错、只当线索；啥都没有就不加", () => {
  const s = observedBlockForWork(["【见闻·会议·昨天】周五前交初稿", "b", "c", "d"], ["周五前交初稿"]);
  assert.match(s, /^【可能相关的见闻/);
  assert.match(s, /可能听错/);
  assert.match(s, /只当线索/);
  assert.match(s, /· 【见闻·会议·昨天】周五前交初稿\n/);
  assert.doesNotMatch(s, /· d\n/);
  assert.match(s, /记下的「他的事」：周五前交初稿/);
  assert.equal(observedBlockForWork([], []), "");
});

test("📼 那一段的原始转写：按时间、标出他自己的话、空句不要；放不下的说清还剩多少（截断必须出声）", () => {
  const hm = (ms: number) => `T${ms}`;
  const s = transcriptForWork([{ atMs: 1, text: "初稿下周三前交" }, { atMs: 2, text: "好的我来", self: true }, { atMs: 3, text: "  " }], "某周会", hm);
  assert.match(s, /^【那一段的原始转写：某周会/);
  assert.match(s, /\[T1\] 初稿下周三前交\n\[T2\] 他：好的我来\n/);
  assert.doesNotMatch(s, /\[T3\]/);
  assert.doesNotMatch(s, /没放进来/);
  const long = Array.from({ length: 50 }, (_, i) => ({ atMs: i, text: "很长的一句话".repeat(10) }));
  const cut = transcriptForWork(long, "长会", hm, 500);
  assert.match(cut, /后面还有约 \d+ 字没放进来 —— 这不是整场的全部/);
  assert.ok(cut.length < 800);
  assert.equal(transcriptForWork([], "x", hm), "");
  assert.ok(WORK_TRANSCRIPT_MAX_CHARS >= 4000);
});
