import { reviewSpokenPoints } from "./spokenPoints";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AudioSegmenter, DEFAULT_SENSITIVE, KEEP_MS, SEG, expiredFiles, fileEndMs, isSensitiveWindow,
  closedWindows, groundPoint, pointOwnerFix, segmentReady, whenNote, windowScene, recordDecision, shouldSaveFrame, splitPoints, transcriptName, wavBytes,
} from "./logic";

const CH = 480;
const loud = () => Int16Array.from({ length: CH }, (_, i) => (i % 2 ? 3000 : -3000));
const quiet = () => new Int16Array(CH);

function feed(s: AudioSegmenter, t0: number, kinds: ("L" | "Q" | "S")[]) {
  const out = [];
  let t = t0;
  for (const k of kinds) { t += 30; out.push(...s.push(k === "Q" ? quiet() : loud(), t, k === "S")); }
  return { out, t };
}
const times = (k: "L" | "Q" | "S", n: number) => Array<"L" | "Q" | "S">(n).fill(k);

test("★★ 该不该录：还不知道隐私模式 → 不录；隐私开 → 不录", () => {
  const base = { enabled: true, petConnected: true, privacyReported: true, privacyOn: false };
  assert.equal(recordDecision(base).on, true);
  assert.equal(recordDecision({ ...base, privacyReported: false }).on, false);
  assert.equal(recordDecision({ ...base, privacyOn: true }).on, false);
  assert.equal(recordDecision({ ...base, enabled: false }).on, false);
  assert.equal(recordDecision({ ...base, petConnected: false }).on, false);
  assert.match(recordDecision({ ...base, privacyOn: true }).why, /隐私/);
});

test("切段：有声开段，静下来两秒收段，时间按墙钟", () => {
  const s = new AudioSegmenter();
  const { out, t } = feed(s, 1_000_000, [...times("L", 100), ...times("Q", 70)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].startMs, 1_000_000);
  assert.equal(out[0].samples.length, 100 * CH);
  assert.equal(out[0].soundMs, 3000);
  assert.ok(!s.open && t > out[0].endMs);
});

test("★★ 静音时系统不给数据：靠「多久没来」收段，不能等音量", () => {
  const s = new AudioSegmenter();
  const { t } = feed(s, 0, times("L", 50));
  assert.equal(s.tick(t + SEG.GAP_MS - 1).length, 0);
  const closed = s.tick(t + SEG.GAP_MS);
  assert.equal(closed.length, 1);
  const again = feed(s, t + 60_000, times("L", 50));
  assert.equal(again.out.length, 0);
  assert.equal(s.tick(again.t + SEG.GAP_MS)[0].startMs, t + 60_000);
});

test("★★★ 它自己在说话的那几秒整块丢掉，并且在那儿断开", () => {
  const s = new AudioSegmenter();
  const a = feed(s, 0, [...times("L", 50), ...times("S", 20)]);
  assert.equal(a.out.length, 1, "自己一开口，前面那段先收掉");
  assert.equal(a.out[0].samples.length, 50 * CH, "自己的声音一块都不能混进去");
  const b = feed(s, a.t, times("L", 20));
  assert.equal(b.out.length, 0);
  assert.ok(!s.open, "尾巴期间不开新段");
  const c = feed(s, b.t + 1000, times("L", 50));
  assert.ok(s.open);
  assert.equal(s.tick(c.t + SEG.GAP_MS)[0].startMs, b.t + 1000);
});

test("太短的（提示音）不存；开头的轻声不开段", () => {
  const s = new AudioSegmenter();
  feed(s, 0, times("Q", 100));
  assert.ok(!s.open);
  const { t } = feed(s, 10_000, times("L", 20));
  assert.equal(s.tick(t + SEG.GAP_MS).length, 0);
});

test("一段最长 5 分钟", () => {
  const s = new AudioSegmenter();
  const n = Math.ceil(SEG.MAX_MS / 30) + 5;
  const { out } = feed(s, 0, times("L", n));
  assert.equal(out.length, 1);
  assert.ok(out[0].endMs - out[0].startMs <= SEG.MAX_MS + 30);
});

test("drop：隐私模式一开，手上这段不存", () => {
  const s = new AudioSegmenter();
  const { t } = feed(s, 0, times("L", 100));
  s.drop();
  assert.equal(s.tick(t + SEG.GAP_MS).length, 0);
});

test("敏感窗口：程序名或标题里含名单上的字（不分大小写）", () => {
  assert.ok(isSensitiveWindow("KeePassXC.exe", "数据库", DEFAULT_SENSITIVE));
  assert.ok(isSensitiveWindow("msedge.exe", "新建标签页 - [InPrivate] - Microsoft Edge", DEFAULT_SENSITIVE));
  assert.ok(isSensitiveWindow("chrome.exe", "新的无痕式窗口", DEFAULT_SENSITIVE));
  assert.ok(!isSensitiveWindow("code.exe", "logic.ts - partita", DEFAULT_SENSITIVE));
  assert.ok(!isSensitiveWindow("code.exe", "x", ["", "  "]), "空词不能匹配一切");
});

test("关键帧：变得够多、隔得够久才存", () => {
  assert.ok(shouldSaveFrame(0.5, 100_000, 0));
  assert.ok(!shouldSaveFrame(0.05, 100_000, 0));
  assert.ok(!shouldSaveFrame(0.5, 100_000, 90_000));
});

test("★★ 滚动删：只挑我们自己起名的、过了 6 小时的", () => {
  const now = 1_790_000_000_000;
  const old = now - KEEP_MS - 1, fresh = now - 1000;
  const names = [
    `${old - 5000}-${old}.wav`, `${fresh - 5000}-${fresh}.wav`, `${old}.jpg`, `${fresh}.jpg`,
    "主人自己放的.wav", "123.jpg", "notes.txt",
  ];
  assert.deepEqual(expiredFiles(names, now), [`${old - 5000}-${old}.wav`, `${old}.jpg`]);
  assert.deepEqual(expiredFiles([`${old - 5000}-${fresh}.wav`], now), []);
  assert.equal(fileEndMs("x.wav"), null);
});

test("WAV 头：16k 单声道 16 位，长度对得上", () => {
  const b = wavBytes(new Int16Array([1, -1, 2]));
  assert.equal(b.length, 44 + 6);
  assert.equal(b.toString("ascii", 0, 4), "RIFF");
  assert.equal(b.readUInt32LE(24), 16000);
  assert.equal(b.readUInt32LE(40), 6);
  assert.equal(b.readInt16LE(46), -1);
});

test("切小块：不超过 20 秒不切；长的每刀落在 8~20 秒里最安静的地方", () => {
  const R = 16000;
  assert.deepEqual(splitPoints(new Int16Array(20 * R).fill(1000)), []);
  const pcm = new Int16Array(60 * R).fill(1000);
  pcm.fill(0, 12 * R, 12 * R + 3200);
  pcm.fill(0, 27 * R, 27 * R + 3200);
  const cuts = splitPoints(pcm);
  assert.ok(Math.abs(cuts[0] - 12 * R) < 3200, `第一刀 ${cuts[0] / R}s`);
  assert.ok(Math.abs(cuts[1] - 27 * R) < 3200, `第二刀 ${cuts[1] / R}s`);
  let prev = 0;
  for (const c of [...cuts, pcm.length]) { assert.ok(c - prev <= 20 * R, "每块不超过 20 秒"); prev = c; }
});

test("转写文件跟声音段同名，滚动删也认它", () => {
  assert.equal(transcriptName("1790000000000-1790000005000.wav"), "1790000000000-1790000005000.json");
  assert.equal(fileEndMs("1790000000000-1790000005000.json"), 1790000005000);
});

const SRC = "下周一之前把演示稿发给我然后小周负责整理客户名单周三下午两点我们再对一次进度另外报销单用新的模板";

test("★★★ 核对：编出来的英文词、数字、整句都挡住；换个说法的照收", () => {
  const n = (s: string) => ({ 一: 1, 二: 2, 三: 3, 十: 10, 二十: 20 } as Record<string, number>)[s] ?? Number.NaN;
  assert.ok(groundPoint("小周负责整理客户名单", SRC, n).ok);
  assert.ok(groundPoint("周三下午 2 点再对一次进度", SRC, n).ok, "「两点」→ 2");
  assert.match(groundPoint("演示稿要先交给 AI 润色", SRC, n).why, /AI/);
  assert.match(groundPoint("周三下午 4 点对进度", SRC, n).why, /数字 4/);
  assert.ok(!groundPoint("严禁把合同扫描件发到外网邮箱", SRC, n).ok, "整句八竿子打不着");
});

test("抽取窗口：一窗最多 4 分钟、静够 1 分钟才抽最后一窗；太短的不抽但算过了", () => {
  const P = (min: number, text: string, event = "<|Speech|>") => ({ atMs: min * 60_000, text, event });
  const long = "这是一段足够长的会议内容用来凑够字数".repeat(3);
  const pieces = [P(0, long), P(1, long), P(5, long), P(6, "嗯"), P(6.2, "", "<|BGM|>")];
  let r = closedWindows(pieces, -1, 6.5 * 60_000);
  assert.equal(r.windows.length, 1);
  assert.equal(r.windows[0].length, 2);
  assert.equal(r.doneUntilMs, 60_000);
  r = closedWindows(pieces, r.doneUntilMs, 7.5 * 60_000);
  assert.equal(r.windows.length, 1);
  assert.equal(r.doneUntilMs, 6 * 60_000);
  r = closedWindows([P(30, "嗯")], 20 * 60_000, 40 * 60_000);
  assert.deepEqual([r.windows.length, r.doneUntilMs], [0, 30 * 60_000]);
});

test("「在干什么」是概括：只查英文词和数字，不查覆盖率", () => {
  const n = () => Number.NaN;
  assert.ok(groundPoint("开线上组会排分工", SRC, n, 0).ok);
  assert.ok(!groundPoint("开线上组会排分工", SRC, n).ok, "按要点的标准会被挡");
  assert.ok(!groundPoint("跟 AI 开会", SRC, n, 0).ok, "英文词照样要查");
});

test("笔记时间说明：按真实时刻算时段", () => {
  assert.equal(whenNote(new Date(2026, 8, 24, 15, 31).getTime()), "9月24日下午（15:31 起）");
  assert.equal(whenNote(new Date(2026, 8, 24, 9, 5).getTime()), "9月24日上午（09:05 起）");
  assert.equal(whenNote(new Date(2026, 8, 24, 20, 0).getTime()), "9月24日晚上（20:00 起）");
});

test("★★ 来源一换就另起一窗：会议之后接着看视频，不混成一段", () => {
  const long = "这是一段足够长的内容用来凑够字数".repeat(3);
  const meet = { app: "wemeetapp.exe", title: "腾讯会议", kind: "meeting" };
  const vid = { app: "chrome.exe", title: "某视频_哔哩哔哩", kind: "video" };
  const pieces = [
    { atMs: 0, text: long, event: "<|Speech|>", source: meet },
    { atMs: 60_000, text: long, event: "<|Speech|>", source: meet },
    { atMs: 120_000, text: long, event: "<|Speech|>", source: vid },
  ];
  const r = closedWindows(pieces, -1, 10 * 60_000);
  assert.equal(r.windows.length, 2);
  assert.deepEqual(r.windows.map((w) => w.length), [2, 1]);
  assert.equal(r.windows[1][0].source?.kind, "video");
});

test("★★★ 转写把英文缩写拆成「字母 空格 字母」：核对要跳过空格（真会议上误杀过一条真要点）", () => {
  const n = () => Number.NaN;
  const src = "大家都不要往 a b 上发数据，用 excel 做表";
  assert.ok(groundPoint("不要往 AB 上发数据", src, n).ok, "「a b」就是 AB");
  assert.ok(groundPoint("用 Excel 做表", src, n).ok);
  assert.match(groundPoint("用 PPT 做表", src, n).why, /PPT/, "真没有的照样挡");
});

test("★★ 一场会整理完了没：看每句话有没有被抽走，不看散会时刻（后半场没人说话时进度追不到散会）", () => {
  assert.ok(segmentReady({ pendingAudio: 0, spokenAt: [100, 200], doneUntilMs: 200 }), "话都抽走了，哪怕散会还晚得多");
  assert.ok(!segmentReady({ pendingAudio: 0, spokenAt: [100, 300], doneUntilMs: 200 }), "还有一句没抽");
  assert.ok(!segmentReady({ pendingAudio: 1, spokenAt: [100], doneUntilMs: 200 }), "还有声音没转写");
  assert.ok(segmentReady({ pendingAudio: 0, spokenAt: [], doneUntilMs: 0 }), "一句话都没有：算整理完了");
});

test("★ 他自己在会上说的话（self）夹在中间，不把一场会切成好几窗", () => {
  const long = "这是一段足够长的内容用来凑够字数".repeat(3);
  const meet = { app: "wemeetapp.exe", title: "腾讯会议", kind: "meeting" };
  const mic = { app: "mic", title: "腾讯会议", kind: "meeting" };
  const pieces = [
    { atMs: 0, text: long, event: "<|Speech|>", source: meet },
    { atMs: 30_000, text: "好的我来", event: "<|Speech|>", source: mic, self: true },
    { atMs: 60_000, text: long, event: "<|Speech|>", source: meet },
  ];
  const r = closedWindows(pieces, -1, 10 * 60_000);
  assert.equal(r.windows.length, 1);
  assert.equal(r.windows[0].length, 3);
});

test("转写文字留 90 天、声音 / 截图还是 6 小时（主人 2026-10-05：转写可以多留久一些）", async () => {
  const { KEEP_MS, TRANSCRIPT_KEEP_MS, expiredFiles } = await import("./logic");
  const now = 1_800_000_000_000;
  const weekOld = `${now - 7 * 86_400_000 - 60_000}-${now - 7 * 86_400_000}.json`;
  const yearOld = `${now - 365 * 86_400_000 - 60_000}-${now - 365 * 86_400_000}.json`;
  assert.deepEqual(expiredFiles([weekOld, yearOld], now, TRANSCRIPT_KEEP_MS), [yearOld]);
  assert.deepEqual(expiredFiles([weekOld], now, KEEP_MS), [weekOld], "按 6 小时算一周前的早该删了");
});

test("现场要点只接受对应原文的证据，广播和错配索引不能借别的句子入库", async () => {
  const points = ["现场讨论了傍晚的潮汐观测", "会上要求明天交一份预算"];
  const source = "傍晚的潮汐观测要避开风暴。";
  const result = await reviewSpokenPoints(async () => JSON.stringify({ kept: [
    { index: 0, quote: "傍晚的潮汐观测" }, { index: 1, quote: "傍晚的潮汐观测" },
    { index: 1, quote: "明天交一份预算" }, { index: 10, quote: source },
  ] }), points, source);
  assert.deepEqual(result, [{ point: points[0], quote: "傍晚的潮汐观测" }]);
});

test("📱 这一窗算不算在场合里：判场合要回看十分钟，往前放宽；更早的、没场合的不算", () => {
  const since = 100 * 60_000, look = 10 * 60_000;
  assert.equal(windowScene({ scene: "上课", since }, since + 1, look), "上课");
  assert.equal(windowScene({ scene: "上课", since }, since - look, look), "上课", "第一段比判出来早");
  assert.equal(windowScene({ scene: "上课", since }, since - look - 1, look), null, "上课之前的");
  assert.equal(windowScene(null, since, look), null);
  assert.equal(windowScene({ scene: null, since }, since, look), null);
});

test("📱 一窗里没有一句单句认出是他：要点不许写「主人说」（2026-11-05 老师布置作业被写成主人说）", () => {
  const none = [{}, {}];
  assert.equal(pointOwnerFix("主人说：各组把海报发到群里", none, "上课"), "课上：各组把海报发到群里");
  assert.equal(pointOwnerFix("主人问：几点开始", none, null), "旁边有人说：几点开始");
  assert.equal(pointOwnerFix("主人说：周三交", [{ likeSelf: true }], null), "像是主人说：周三交");
  assert.equal(pointOwnerFix("主人说：周三交", [{ self: true }, {}], null), "主人说：周三交");
  assert.equal(pointOwnerFix("旁边有人说：周三交", none, null), "旁边有人说：周三交");
});

import { pcWorkTalk } from "./logic";

test("🎮→🏠 打游戏时电脑里的话像不像在说正事：要一个正事词 + 再一个正事或日程/人词", () => {
  assert.equal(pcWorkTalk("那个方案明天下午要提交给老师看一下"), true);
  assert.equal(pcWorkTalk("周三组会你把材料准备一下"), true);
  assert.equal(pcWorkTalk("这个项目的文档谁来写"), true, "两个正事词");
  assert.equal(pcWorkTalk("帮我加一下血包八块钱买个枪"), false, "游戏里的「帮我 / 块钱」不算");
  assert.equal(pcWorkTalk("这太难崩了老师你过来帮我"), false, "光有「老师」不算");
  assert.equal(pcWorkTalk("开会"), false, "光一个词不算");
  assert.equal(pcWorkTalk(""), false);
});
