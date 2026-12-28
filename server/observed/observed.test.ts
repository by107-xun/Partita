import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateFreshness } from "../world/state/Freshness";
import { ownerRelatedPoints } from "./bridge";
import { CHANNELS, OBSERVED_CHANNELS, channelOfSound } from "./channels";
import { clearSurfaced, closeObservedForTest, correctObserved, countObserved, deleteObservedGroup, getObserved, initObserved, linkEpisode, listObserved, noteSurfaced, observedHistory, observedIdOfEpisode, recentlySurfaced, recordObserved, unlinkOwnerEpisode } from "./store";

const OWNER = ["志远", "陈志远"];

test("渠道表：每种渠道的时效都排得开（新鲜 ≤ 变旧 ≤ 过期），可信度在 0~1", () => {
  for (const c of OBSERVED_CHANNELS) {
    const s = CHANNELS[c];
    assert.doesNotThrow(() => evaluateFreshness({ observedAt: 0, now: 1, policy: s.freshness }), c);
    assert.ok(s.confidence > 0 && s.confidence <= 1, c);
  }
});

test("★ 视频、旁人交谈不主动提，可信度低于会议（主人 2026-10-01 定的起步）", () => {
  assert.equal(CHANNELS.media.proactive, false);
  assert.equal(CHANNELS.ambient.proactive, false);
  assert.ok(CHANNELS.media.confidence < CHANNELS.meeting.confidence);
});

test("声音来源 → 渠道：认不出的按视频算（宁可低估）", () => {
  assert.equal(channelOfSound("meeting"), "meeting");
  assert.equal(channelOfSound("call"), "ambient");
  assert.equal(channelOfSound("call","meeting"), "meeting");
  assert.equal(channelOfSound("video"), "media");
  assert.equal(channelOfSound("browser"), "media");
  assert.equal(channelOfSound(undefined), "media");
});

test("存：每条要点一笔证据 + 一条见闻，带渠道的可信度；整组删干净并交回过了桥的经历", () => {
  assert.ok(initObserved(":memory:"));
  try {
    const ids = recordObserved({
      channel: "meeting", points: ["表格汇总周五前交给老师", "附件二十号之前填好"], sourceLabel: "某会议软件",
      doing: "布置表格汇总", fromMs: 1000, toMs: 2000, groupId: "g1",
    });
    assert.equal(ids.length, 2);
    assert.equal(countObserved(), 2);
    const it = getObserved(ids[0])!;
    assert.equal(it.channel, "meeting");
    assert.equal(it.confidence, CHANNELS.meeting.confidence);
    assert.equal(it.statement, "表格汇总周五前交给老师");
    assert.equal(it.status, "active");
    recordObserved({ channel: "media", points: ["散热主要看热管数量"], fromMs: 3000, toMs: 4000, groupId: "g2" });
    assert.deepEqual(listObserved({ channel: "media" }).map((x) => x.statement), ["散热主要看热管数量"]);
    assert.equal(listObserved()[0].groupId, "g2", "新的在前");

    linkEpisode(ids[1], 42);
    assert.deepEqual(deleteObservedGroup("g1"), [42]);
    assert.equal(countObserved(), 1);
    assert.equal(getObserved(ids[0]), null);
  } finally { closeObservedForTest(); }
});

test("库没开：存不进去也不炸", () => {
  assert.deepEqual(recordObserved({ channel: "meeting", points: ["随便"], fromMs: 0, toMs: 0, groupId: "x" }), []);
  assert.deepEqual(deleteObservedGroup("x"), []);
});

test("🌉 要点里直接出现他的称呼 → 跟他有关", () => {
  const r = ownerRelatedPoints(["志远负责问卷统计", "晓楠整理访谈录音"], [], OWNER);
  assert.deepEqual(r, [{ point: "志远负责问卷统计", why: "named" }]);
});

test("🌉 没出现名字、但对得上会上跟他有关的原话（他自己答应的）→ 跟他有关；别人之间的分工 → 不相关", () => {
  const pieces = [
    { atMs: 1, text: "访谈录音这块晓楠来整理，下周一给我" },
    { atMs: 2, text: "表格汇总这块谁有空接一下，周五要交给老师" },
    { atMs: 3, text: "好的这个我来吧周五前我整理好发群里", self: true },
  ];
  const r = ownerRelatedPoints(["表格汇总周五要交给老师", "访谈录音由晓楠整理"], pieces, OWNER);
  assert.deepEqual(r.map((x) => x.point), ["表格汇总周五要交给老师"]);
  assert.equal(r[0].why, "quoted");
});

test("🌉 视频里讲的知识，跟他无关", () => {
  const pieces = [{ atMs: 1, text: "很多人以为风扇转得越快越好，其实散热主要看热管数量" }];
  assert.deepEqual(ownerRelatedPoints(["散热主要看热管数量"], pieces, OWNER), []);
});

test("★ 过了桥的「他的事」提起时要说清：跟他有关、但不是他跟你说的，可能听错", async () => {
  const { episodeSourceMark } = await import("../memory");
  const mark = episodeSourceMark({ kind: "他的事", type: "会议", basis: "said", self_gist: "" });
  assert.match(mark, /不是他跟你说的/);
  assert.match(mark, /会议/);
  assert.match(mark, /可能听错/);
});

test("老笔记猜渠道：带「会」→ 会议；紧挨着会议的后半场 → 会议；其余按视频", async () => {
  const { guessLegacyChannel } = await import("../screenrec/extract");
  const MIN = 60_000;
  assert.equal(guessLegacyChannel({ doing: "开会布置分工" }, "", null, 0), "meeting");
  assert.equal(guessLegacyChannel({ doing: "整理表格和图表" }, "", { channel: "meeting", toMs: 0 }, 10 * MIN), "meeting");
  assert.equal(guessLegacyChannel({ doing: "整理表格和图表" }, "", { channel: "meeting", toMs: 0 }, 40 * MIN), "media");
  assert.equal(guessLegacyChannel({ doing: "讲散热" }, "", null, 0), "media");
  assert.equal(guessLegacyChannel({ kind: "meeting", doing: "讲散热" }, "", null, 0), "meeting");
});

test("★ 找人名只看会议 / 通话（和他自己在会上说的）—— 视频、直播里的角色名不算（主人 2026-10-01 真机）", async () => {
  const { isMeetingPiece } = await import("../screenrec/logic");
  assert.ok(isMeetingPiece({ source: { app: "某会议.exe", title: "", kind: "meeting" } }));
  assert.ok(!isMeetingPiece({ source: { app: "某通话.exe", title: "", kind: "call" } }));
  assert.ok(isMeetingPiece({ source: { app: "某通话.exe", title: "", kind: "call", callPurpose: "meeting" } }));
  assert.ok(isMeetingPiece({ self: true }));
  assert.ok(!isMeetingPiece({ source: { app: "某视频.exe", title: "", kind: "video" } }));
  assert.ok(!isMeetingPiece({ source: { app: "chrome.exe", title: "", kind: "browser" } }));
  assert.ok(!isMeetingPiece({}), "没记来源的老转写不算");
});

const DAY = 86_400_000;
const NOW = 100 * DAY;
function item(o: Partial<import("./recall").RecallItem> & { id: string }): import("./recall").RecallItem {
  return { channel: "meeting", statement: "", doing: "", sourceLabel: "", confidence: 0.6, fromMs: NOW - 60_000,
    groupId: o.id, vec: null, lastRecalledAt: null, ...o };
}

test("S2 认得出「在问见闻」：渠道 + 问句；「派给我的」单独认", async () => {
  const { askedAboutObserved } = await import("./recall");
  assert.deepEqual(askedAboutObserved("刚才那个视频讲了啥"), { asked: true, channel: "media", mine: false });
  assert.deepEqual(askedAboutObserved("上次开会说了什么"), { asked: true, channel: "meeting", mine: false });
  assert.equal(askedAboutObserved("开会给我派了什么活").mine, true);
  assert.equal(askedAboutObserved("会上我负责什么").mine, true);
  assert.equal(askedAboutObserved("我在看视频").asked, false, "没在问");
  assert.equal(askedAboutObserved("今天好累").asked, false);
});

test("S2 明问：只在那个渠道找；句子里没实词就给那个渠道最近一段（最多 3 条）", async () => {
  const { pickObserved, askedAboutObserved } = await import("./recall");
  const items = [
    item({ id: "m1", channel: "meeting", statement: "周五前交表格", groupId: "g-m" }),
    item({ id: "v1", channel: "media", statement: "散热主要看热管", groupId: "g-v1", fromMs: NOW - 2 * 3_600_000 }),
    item({ id: "v2", channel: "media", statement: "风扇不是越快越好", groupId: "g-v2", fromMs: NOW - 60_000 }),
    item({ id: "v3", channel: "media", statement: "两年换一次硅脂", groupId: "g-v2", fromMs: NOW - 50_000 }),
  ];
  const asked = askedAboutObserved("刚才那个视频讲了啥");
  const r = pickObserved(items, { bigrams: [], vec: null, asked, now: NOW, proactive: false });
  assert.deepEqual(r.map((p) => p.item.id).sort(), ["v2", "v3"], "最近那一段（同一组）");
  const r2 = pickObserved(items, { bigrams: ["热管"], vec: null, asked, now: NOW, proactive: false });
  assert.deepEqual(r2.map((p) => p.item.id), ["v1"], "有实词就按实词找");
});

test("S2 顺带：没问时要关键词 ≥2 且语义够高，最多 1 条；刚提过的半小时内不再提", async () => {
  const { pickObserved, askedAboutObserved } = await import("./recall");
  const v = new Float32Array([1, 0]);
  const items = [
    item({ id: "a", statement: "问卷统计周五前交", vec: v }),
    item({ id: "b", statement: "问卷统计也要汇总", vec: v }),
    item({ id: "c", statement: "问卷统计刚提过", vec: v, lastRecalledAt: NOW - 60_000 }),
  ];
  const q = { bigrams: ["问卷", "统计"], vec: v, asked: askedAboutObserved("问卷统计弄完了"), now: NOW, proactive: false };
  const r = pickObserved(items, q);
  assert.equal(r.length, 1);
  assert.notEqual(r[0].item.id, "c");
  assert.deepEqual(pickObserved(items, { ...q, bigrams: ["问卷"] }), [], "只命中一个词不给");
  assert.deepEqual(pickObserved(items, { ...q, vec: new Float32Array([0, 1]) }), [], "语义不够不给");
});

test("S2 时效：视频过了两周就当没有；会议过期了不顺带提、明问还给；它自己主动开口一概不给", async () => {
  const { pickObserved, askedAboutObserved } = await import("./recall");
  const v = new Float32Array([1, 0]);
  const oldVideo = item({ id: "v", channel: "media", statement: "散热主要看热管数量", vec: v, fromMs: NOW - 20 * DAY });
  const oldMeeting = item({ id: "m", channel: "meeting", statement: "问卷统计周五前交", vec: v, fromMs: NOW - 40 * DAY });
  const side = { bigrams: ["散热", "热管", "问卷", "统计"], vec: v, asked: askedAboutObserved("散热热管和问卷统计"), now: NOW, proactive: false };
  assert.deepEqual(pickObserved([oldVideo, oldMeeting], side), []);
  assert.deepEqual(pickObserved([oldVideo], { ...side, asked: askedAboutObserved("之前那个视频讲了啥") }), [], "不留历史的，明问也不给");
  assert.deepEqual(pickObserved([oldMeeting], { ...side, asked: askedAboutObserved("上次开会说了什么") }).map((p) => p.item.id), ["m"]);
  assert.deepEqual(pickObserved([oldMeeting], { ...side, asked: askedAboutObserved("上次开会说了什么"), proactive: true }), []);
});

test("S2 进上下文的样子：出处 · 时间 · 可信度在前；块头说清不是他说的", async () => {
  const { formatObserved, observedBlockHead, askedAboutObserved } = await import("./recall");
  const line = formatObserved({ item: item({ id: "v", channel: "media", sourceLabel: "某视频站", doing: "讲电脑散热", statement: "散热主要看热管", confidence: 0.4 }), freshness: "fresh", hit: 0, sem: 0 }, "今天");
  assert.equal(line, "【见闻·视频·某视频站·今天·可信度低】讲电脑散热：散热主要看热管");
  assert.match(observedBlockHead(askedAboutObserved("今天好累")), /不是他跟你说的/);
  assert.match(observedBlockHead(askedAboutObserved("刚才视频讲了啥")), /别编/);
});

test("过了桥的「他的事」开头点明为什么算他的（只有名字时，它认不出那就是主人）", async () => {
  const { ownerMatterText } = await import("./bridge");
  assert.equal(ownerMatterText("会议·某会议软件", "布置分工", { point: "志远负责问卷统计", why: "named" }), "[会议·某会议软件]（会上点到你）布置分工：志远负责问卷统计");
  assert.match(ownerMatterText("会议", "", { point: "表格汇总周五交", why: "quoted" }), /你答应的/);
});

test("S3 认得出在纠正：不对 / 听错了 / 不是X是Y；反问不算；「不是我的」单独认", async () => {
  const { looksLikeCorrection } = await import("./revise");
  assert.deepEqual(looksLikeCorrection("不对，不是周三，是周五"), { wrong: true, notMine: false, givesFix: true });
  assert.deepEqual(looksLikeCorrection("你听错了"), { wrong: true, notMine: false, givesFix: false });
  assert.deepEqual(looksLikeCorrection("那个不是我的活"), { wrong: true, notMine: true, givesFix: false });
  assert.equal(looksLikeCorrection("是不是不对啊").wrong, false, "反问");
  assert.equal(looksLikeCorrection("好的知道了").wrong, false);
});

test("S3 纠正的是哪条：一条就是它；多条按字面对上唯一最高的；对不上就不猜", async () => {
  const { pickCorrectionTarget } = await import("./revise");
  assert.deepEqual(pickCorrectionTarget("不对", [{ id: "a", statement: "周三交表格" }]), ["a"]);
  const two = [{ id: "a", statement: "问卷统计周三交" }, { id: "b", statement: "访谈录音下周一整理" }];
  assert.deepEqual(pickCorrectionTarget("不对，问卷统计是周五交", two), ["a"]);
  assert.deepEqual(pickCorrectionTarget("不对", two), [], "听不出指哪条就不猜");
});

test("S3 同一件事：字面重合够高才算；数字一样→归并，数字变了→取代", async () => {
  const { relateObserved } = await import("./revise");
  assert.equal(relateObserved("问卷统计这块周三之前交给老师", "问卷统计周三之前交给老师"), "merge");
  assert.equal(relateObserved("问卷统计这块周三之前交给老师", "问卷统计这块周五之前交给老师"), "supersede");
  assert.equal(relateObserved("问卷统计周三交", "散热主要看热管数量"), "separate");
});

test("S3 存的时候：又听到一次→归进原来那条、可信度上调；数字变了→新说法取代、旧的留历史", () => {
  const T0 = Date.now() - 60_000;
  assert.ok(initObserved(":memory:"));
  try {
    const [a] = recordObserved({ channel: "meeting", points: ["问卷统计这块周三之前交给老师"], fromMs: T0 + 1000, toMs: T0 + 2000, groupId: "g1" });
    const [b] = recordObserved({ channel: "meeting", points: ["问卷统计周三之前交给老师"], fromMs: T0 + 3000, toMs: T0 + 4000, groupId: "g2" });
    assert.equal(b, a, "归进了原来那条");
    assert.equal(countObserved(), 1);
    assert.ok(Math.abs(getObserved(a)!.confidence - (CHANNELS.meeting.confidence + 0.1)) < 1e-9);
    const [c] = recordObserved({ channel: "meeting", points: ["问卷统计这块周五之前交给老师"], fromMs: T0 + 5000, toMs: T0 + 6000, groupId: "g3" });
    assert.equal(c, a);
    assert.equal(getObserved(a)!.statement, "问卷统计这块周五之前交给老师");
    assert.deepEqual(observedHistory(a).map((v) => v.statement), ["问卷统计这块周三之前交给老师", "问卷统计这块周三之前交给老师", "问卷统计这块周五之前交给老师"]);
    const [d] = recordObserved({ channel: "media", points: ["问卷统计这块周五之前交给老师"], fromMs: T0 + 7000, toMs: T0 + 8000, groupId: "g4" });
    assert.notEqual(d, a, "别的渠道不归并");
  } finally { closeObservedForTest(); }
});

test("S3 主人说不对：原来那条作废（内容留着）；给了正确说法→照原话另记一条，可信度 1，机器听来的不再动它", () => {
  const T0 = Date.now() - 60_000;
  assert.ok(initObserved(":memory:"));
  try {
    const [a] = recordObserved({ channel: "meeting", points: ["问卷统计周三之前交"], fromMs: T0 + 1000, toMs: T0 + 2000, groupId: "g1" });
    linkEpisode(a, 9);
    const res = correctObserved(a, "不对，不是周三，是周五", true)!;
    const fixed = res.newId!;
    assert.equal(res.episodeId, 9, "过了桥的经历交回去删");
    assert.equal(getObserved(a)!.episodeId, null);
    assert.equal(getObserved(a)!.status, "invalid");
    assert.equal(getObserved(a)!.statement, "问卷统计周三之前交", "作废只改状态");
    assert.equal(getObserved(fixed)!.statement, "主人更正：不对，不是周三，是周五");
    assert.equal(getObserved(fixed)!.confidence, 1);
    assert.equal(correctObserved(a, "再说一次不对", false), null, "已经作废的不再改");
    const [b] = recordObserved({ channel: "meeting", points: ["主人更正：不对，不是周三，是周五"], fromMs: T0 + 3000, toMs: T0 + 4000, groupId: "g2" });
    assert.notEqual(b, fixed, "主人亲口改过的，机器听来的不去归并它");
  } finally { closeObservedForTest(); }
});

test("S3 「那不是我的活」：断开过了桥的经历，见闻留着；刚提过的 10 分钟后就不算", () => {
  assert.ok(initObserved(":memory:"));
  try {
    const [a] = recordObserved({ channel: "meeting", points: ["志远负责问卷统计"], fromMs: 1000, toMs: 2000, groupId: "g1" });
    linkEpisode(a, 7);
    assert.equal(observedIdOfEpisode(7), a);
    assert.equal(unlinkOwnerEpisode(a, "那不是我的活"), 7);
    assert.equal(getObserved(a)!.episodeId, null);
    assert.equal(getObserved(a)!.status, "active", "见闻本身没错，只是不归他");
    noteSurfaced([{ id: a, statement: "x" }], [], 0);
    assert.ok(recentlySurfaced(5 * 60_000));
    assert.equal(recentlySurfaced(11 * 60_000), null);
  } finally { closeObservedForTest(); clearSurfaced(); }
});

test("★ S3 他的话带了内容，就得跟那条见闻本身对得上 —— 只提过一条也不能直接认定是它（2026-10-02 真机把对的作废过）", async () => {
  const { pickCorrectionTarget } = await import("./revise");
  const one = [{ id: "a", statement: "周五前完成问卷统计任务，由小南和志远负责" }];
  assert.deepEqual(pickCorrectionTarget("不对，样本展示不是援负责的", one), [], "说的是别的事，只共用一个「负责」不算");
  assert.deepEqual(pickCorrectionTarget("不对，问卷统计是周四交", one), ["a"]);
  assert.deepEqual(pickCorrectionTarget("你听错了", one), ["a"], "没带内容：只提过一条就是它");
  assert.deepEqual(pickCorrectionTarget("不对，不是周三，是周五", [{ id: "b", statement: "问卷统计周三之前交" }]), ["b"]);
});

test("S3 带内容的纠正也在同一段的其他条目里找；只说「不对」不往外找", async () => {
  const { pickCorrectionTarget } = await import("./revise");
  const shown = [{ id: "a", statement: "周五前交齐问卷统计结果" }];
  const nearby = [{ id: "b", statement: "援、师姐需核对样本展示的具体要求" }];
  assert.deepEqual(pickCorrectionTarget("不对，样本展示不是那么分的", shown, nearby), ["b"]);
  assert.deepEqual(pickCorrectionTarget("你听错了", shown, nearby), ["a"]);
});

test("S2 明问「都说了什么」：实词一个都没对上 → 给那一整段，别靠语义只挑一条", async () => {
  const { pickObserved, askedAboutObserved } = await import("./recall");
  const v = new Float32Array([1, 0]);
  const items = [
    item({ id: "x", statement: "周五前交问卷统计", groupId: "g", vec: v }),
    item({ id: "y", statement: "核对样本展示要求", groupId: "g", vec: new Float32Array([0, 1]) }),
  ];
  const r = pickObserved(items, { bigrams: ["说了"], vec: v, asked: askedAboutObserved("刚才开会都说了什么"), now: NOW, proactive: false });
  assert.deepEqual(r.map((p) => p.item.id).sort(), ["x", "y"]);
});

test("S4 只看文档 / 图片，持续一会儿以后才看；同一窗口两次至少隔 2 分钟；一小时最多 20 张", async () => {
  const { shouldLook } = await import("./screenSeen");
  const NOW2 = 10_000_000;
  const job = { file: "x.jpg", atMs: NOW2, app: "wps", title: "某试卷.pdf", category: "看文档/办公", categorySince: NOW2 - 5 * 60_000 };
  assert.ok(shouldLook(job, new Map(), [], NOW2));
  assert.ok(!shouldLook({ ...job, category: "看视频" }, new Map(), [], NOW2), "看视频不看画面");
  assert.ok(!shouldLook({ ...job, categorySince: NOW2 - 10_000 }, new Map(), [], NOW2), "刚切过去不看");
  assert.ok(!shouldLook(job, new Map([["某试卷.pdf", NOW2 - 60_000]]), [], NOW2), "同一窗口一分钟前看过");
  assert.ok(shouldLook(job, new Map([["某试卷.pdf", NOW2 - 3 * 60_000]]), [], NOW2));
  assert.ok(!shouldLook(job, new Map(), Array.from({ length: 20 }, (_, i) => NOW2 - i * 1000), NOW2), "一小时到顶");
  assert.ok(!shouldLook({ ...job, title: " " }, new Map(), [], NOW2), "没标题不看");
});

test("S4 「看见的」要对得上画面上抄下来的字或窗口标题 —— 治看图编故事", async () => {
  const { groundedFacts } = await import("./screenSeen");
  const text = "判断 1. Substitution and ellipsis could be employed as cohesion devices in paragraph writing";
  const r = groundedFacts([
    "页面是学术英语与写作试卷的判断题",
    "第一题讲 cohesion devices",
    "试卷总分一百分，考试时间两小时",
    "短",
  ], text, "学术英语与写作试卷.pdf");
  assert.deepEqual(r, ["页面是学术英语与写作试卷的判断题", "第一题讲 cohesion devices"]);
});

test("★ 麦克风听写也统一名字：三处出最终文字的地方都走 polishHeard（主人 2026-10-02）", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const vin = fs.readFileSync(path.join(here, "../conn/voiceIn.ts"), "utf8");
  const vmsg = fs.readFileSync(path.join(here, "../conn/voiceMsgs.ts"), "utf8");
  assert.equal((vin.match(/polishHeard\(/g) ?? []).length, 3, "一直听 + 整段识别 + SenseVoice 定稿（2026-10-07）三处");
  assert.equal((vmsg.match(/polishHeard\(/g) ?? []).length, 1, "按住说话");
  assert.doesNotMatch(vin + vmsg, /\bcorrect\(/, "别再留只换词、不统一名字的老写法");
});

test("🌐 浏览器（「上网」）也看；资料语言由代码判 —— 中文教程夹几个英文命令仍是中文（2026-10-02）", async () => {
  const { shouldLook, docLanguage, BROWSER_CONTENT_ACTIVITIES } = await import("./screenSeen");
  const NOW3 = 10_000_000;
  assert.ok(shouldLook({ file: "x", atMs: NOW3, app: "chrome", title: "某教程 - Chrome", category: "上网", categorySince: NOW3 - 5 * 60_000 }, new Map(), [], NOW3));
  assert.equal(docLanguage("分支让你在不影响主线的情况下开发新功能。用 git branch feature 创建分支，用 git switch feature 切换"), "中文");
  assert.equal(docLanguage("第三章 摘要的写法 1. An abstract usually contains four parts: background, methods, results and conclusion."), "英文");
  assert.ok(BROWSER_CONTENT_ACTIVITIES.has("看文档/办公"));
  assert.ok(!BROWSER_CONTENT_ACTIVITIES.has("看视频"), "看视频 / 购物 / 聊天的网页：只记类别，内容一个字不留");
  assert.ok(!BROWSER_CONTENT_ACTIVITIES.has("聊天"));
});

test("💬 聊天见闻去重按会话来源隔离，不同私聊/群聊的短句绝不跨会话误合并或倒盖时间戳（2026-12-07 回归）", () => {
  const now = Date.now();
  const morning = now - 30 * 60_000;
  const lastNight = now - 12 * 3600_000;
  assert.ok(initObserved(":memory:"));
  try {
    const [dmId] = recordObserved({
      channel: "chat",
      points: ["我（主人自己）：考完了，过去了"],
      sourceLabel: "小林",
      doing: "微信·小林",
      fromMs: morning,
      toMs: morning,
      groupId: "wx:dm_lin:1",
    });
    const [grpId] = recordObserved({
      channel: "chat",
      points: ["我（主人自己）：OK的话我就发过去了"],
      sourceLabel: "项目群",
      doing: "微信群聊·项目群",
      fromMs: lastNight,
      toMs: lastNight,
      groupId: "wx:grp_proj:1",
    });
    assert.notEqual(grpId, dmId, "不同会话绝不合并成同一条见闻");
    assert.equal(getObserved(dmId)!.doing, "微信·小林", "原私聊 doing 不被别的群覆写");
    assert.equal(getObserved(dmId)!.fromMs, morning, "原私聊时间戳不被昨夜群消息倒盖");

    const [olderSame] = recordObserved({
      channel: "chat",
      points: ["我（主人自己）：考完了，过去了"],
      sourceLabel: "小林",
      doing: "微信·小林",
      fromMs: lastNight,
      toMs: lastNight,
      groupId: "wx:dm_lin:old",
    });
    assert.equal(olderSame, dmId);
    assert.equal(getObserved(dmId)!.fromMs, morning, "同会话旧补录不倒盖较新时间戳");
  } finally {
    closeObservedForTest();
  }
});

test("👥 跨全渠道人物见闻召回：没提「微信/群里」也能自动捞出该人在群聊(含图)/随身听/近场会议/其他聊天里的线索，且严守 localOnly", async () => {
  const { pickObserved, observedBlockHead } = await import("./recall");
  const { observedForPeople } = await import("./store");
  const now = NOW;
  const pool = [
    item({ id: "g-txt", channel: "chat", sourceLabel: "宿舍大群", groupId: "grp:1", fromMs: now - 10 * 60_000, statement: "林思远：无线网卡可以用了，30块但有点卡" }),
    item({ id: "g-img", channel: "chat", sourceLabel: "宿舍大群", groupId: "grp:1", fromMs: now - 8 * 60_000, statement: "林思远 发了图片：[图片] WLAN 5 GHz 无 Internet / WLAN 2 2.4 GHz 已连接" }),
    item({ id: "rec-1", channel: "recording", sourceLabel: "手机随身听", groupId: "rec:1", fromMs: now - 2 * 3600_000, statement: "林思远提到他买的是双频USB无线网卡" }),
    item({ id: "mtg-1", channel: "meeting", sourceLabel: "周会录音", groupId: "mtg:1", fromMs: now - 5 * 3600_000, statement: "林思远负责本周硬件测试" }),
    item({ id: "loc-1", channel: "chat", sourceLabel: "企微·内部群", groupId: "wk:1", fromMs: now - 5 * 60_000, statement: "林思远：内网网卡型号是内部机密", localOnly: true }),
    item({ id: "med-1", channel: "media", sourceLabel: "某直播间", groupId: "med:1", fromMs: now - 2 * 60_000, statement: "直播里提到无线网卡测速" }),
  ];

  const picked = pickObserved(pool, {
    bigrams: ["林思", "思远", "无线", "线网", "网卡", "速度"],
    vec: null,
    asked: { asked: false, mine: false },
    now,
    proactive: false,
    targetModel: "cloud",
    mentionedPeople: ["林思远"],
  });
  const ids = picked.map((p) => p.item.id);
  assert.ok(ids.includes("g-txt"), "应自动捞出群聊里提到无线网卡的见闻");
  assert.ok(ids.includes("g-img"), "应顺带捞出同片段内该人发的图片 OCR 见闻");
  assert.ok(ids.includes("rec-1"), "应跨渠道同时捞出随身听录音里该人提到无线网卡的见闻");
  assert.ok(!ids.includes("loc-1"), "localOnly 条目在云端必须继续硬拦");
  assert.ok(!ids.includes("med-1"), "视频/直播渠道不应污染人物见闻召回");
  assert.match(observedBlockHead({ asked: false, mine: false }, true), /跨渠道见闻/);

  assert.ok(initObserved(":memory:"));
  try {
    recordObserved({
      channel: "recording",
      points: ["林思远说网卡连在 2.4GHz 上有点慢", "大伙建议换到 5GHz 试试"],
      sourceLabel: "手机随身听",
      doing: "宿舍聊天",
      fromMs: now - 60_000,
      toMs: now - 30_000,
      groupId: "rec:grp1",
    });
    const rows = observedForPeople(["林思远"]);
    assert.equal(rows.length, 2, "应同时捞出直接提及该人的行和同片段上下文行");
  } finally {
    closeObservedForTest();
  }
});
