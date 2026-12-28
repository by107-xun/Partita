import assert from "node:assert/strict";
import { test } from "node:test";
import { cardSystem, chatLines, chatRhythm, draftCard, extractFrequentTopics, LENS_SECTIONS, lensOf, mergeTopics, ownerSays, ownerStyleSamples, parseCard, parseCardTopics, parseRelGuess, rhythmLines, toneFollowup } from "./chatCard";
import { WX_TYPE, type WxMessage } from "./wechat/pullClient";

const H = 3600;
const T0 = 1_790_000_000;
let n = 0;
const m = (self: boolean, ts: number, content: string, type: number = WX_TYPE.TEXT): WxMessage =>
  ({ id: `x:${++n}`, sender: self ? "me" : "wxid_a", name: self ? "我" : "小周", ts, type, content, self });

test("💬 不同关系换不同栏目：客户看进展和推进、朋友看喜好和共同爱好、暧昧看态度和别碰的", () => {
  assert.equal(lensOf("客户"), "work");
  assert.equal(lensOf("朋友"), "friend");
  assert.equal(lensOf("暧昧"), "crush");
  const keys = (l: keyof typeof LENS_SECTIONS) => LENS_SECTIONS[l].map((s) => s.key);
  assert.deepEqual(keys("work").slice(0, 5), ["progress", "theyWait", "youWait", "prefs", "push"]);
  assert.ok(keys("friend").includes("common") && keys("friend").includes("likes"));
  assert.ok(keys("crush").includes("signals") && keys("crush").includes("avoid"));
  assert.ok(Object.values(LENS_SECTIONS).every((ss) => ss.some((s) => s.key === "tone")), "每种都有措辞");
  assert.match(cardSystem("暧昧", "小周"), /冷淡、回避就如实说/);
  assert.doesNotMatch(cardSystem("客户", "老王"), /冷淡、回避/);
});

test("💬 你们俩：谁起头、谁回得快、他问了你还没回", () => {
  const msgs = [
    m(true, T0, "在吗"), m(false, T0 + 600, "在"),
    m(false, T0 + 10 * H, "周五那个表弄好了吗"), m(true, T0 + 10 * H + 1200, "快了"),
    m(false, T0 + 30 * H, "那明天能发我吗？"),
    m(false, T0 + 30 * H + 5, "撤回了一条消息", WX_TYPE.RECALL),
  ];
  const r = chatRhythm(msgs, T0 + 31 * H)!;
  assert.equal(r.total, 5, "撤回不算");
  assert.equal(r.youStart, 1);
  assert.equal(r.theyStart, 2);
  assert.equal(r.theirReplyMin, 10);
  assert.equal(r.yourReplyMin, 20);
  assert.equal(r.youOwe?.text, "那明天能发我吗？");
  assert.equal(r.theyOwe, null);
  const lines = rhythmLines(r, T0 + 31 * H);
  assert.ok(lines.some((l) => l.includes("你还没回")));
  assert.ok(lines.some((l) => l.includes("多是他先开口")));
  assert.equal(chatRhythm([], T0), null);
});

test("💬 猜关系：原话对得上才收；「其他」不用原话；乱写的关系不收", () => {
  const lines = chatLines([m(false, T0, "师兄帮我看下这个"), m(true, T0 + 60, "好")]);
  assert.deepEqual(parseRelGuess('{"kind":"同学/同门","quote":"师兄帮我看下这个"}', lines), { kind: "同学/同门", quote: "师兄帮我看下这个" });
  assert.equal(parseRelGuess('{"kind":"同学/同门","quote":"我们是同门"}', lines), null, "编的原话");
  assert.deepEqual(parseRelGuess('{"kind":"其他"}', lines), { kind: "其他", quote: "" });
  assert.equal(parseRelGuess('{"kind":"死党","quote":"好"}', lines), null);
});

test("💬 出卡：要原话的栏（对方喜好）原话对不上整条扔；不要原话的栏留下、去掉对不上的原话", () => {
  const lines = chatLines([m(false, T0, "最近迷上了爬山"), m(true, T0 + 60, "我也想去")]);
  const raw = JSON.stringify({ sections: {
    recent: [{ text: "他最近在爬山", quote: "最近迷上了爬山" }],
    likes: [{ text: "喜欢爬山", quote: "最近迷上了爬山" }, { text: "喜欢猫", quote: "我超爱猫" }],
    common: [{ text: "你也想去爬山", quote: "编的" }],
    topics: ["约个周末爬山"],
  } });
  const out = parseCard(raw, "朋友", lines)!;
  const sec = (k: string) => out.find((s) => s.key === k)!.items;
  assert.deepEqual(sec("likes"), [{ text: "喜欢爬山", quote: "最近迷上了爬山" }]);
  assert.deepEqual(sec("common"), [{ text: "你也想去爬山" }]);
  assert.deepEqual(sec("topics"), [{ text: "约个周末爬山" }]);
  assert.deepEqual(sec("plans"), []);
  assert.equal(out.length, LENS_SECTIONS.friend.length);
  assert.equal(parseCard("不是 JSON", "朋友", lines), null);
});

test("✍️ 重出卡代词对齐：toneFollowup 用「你（主人）」绝不再用「他」指代主人；ownerStyleSamples 去重并优先留有句式信息的发言", () => {
  const msgs = [m(true, 100, "出卡之前说的"), m(true, 300, "收到哈"), m(false, 310, "好"), m(true, 320, "明儿见")];
  const f = toneFollowup(["开头先叫一声「老师」再说事"], 200, msgs);
  assert.match(f, /你（主人）之后实际发的/);
  assert.doesNotMatch(f, /他之后实际发的|照他实际/);

  const many: WxMessage[] = [
    m(true, 1, "明天下午两点在东门集合"),
    m(true, 2, "https://example.test/link"),
    m(true, 3, "[图片]"),
    m(true, 4, "你把草稿发我瞄一眼"),
    m(true, 5, "ok"),
    m(true, 6, "ok"),
    m(true, 7, "1"),
    m(true, 8, "行"),
    m(true, 9, "嗯"),
    m(true, 10, "好的"),
    m(true, 11, "等会儿下班顺路买杯冰美式"),
    m(true, 12, "收到"),
  ];
  const picked = ownerStyleSamples(many, 6);
  assert.equal(picked.length, 6);
  assert.ok(picked.includes("明天下午两点在东门集合"), "有信息量的长句优先保留");
  assert.ok(picked.includes("你把草稿发我瞄一眼"));
  assert.ok(picked.includes("等会儿下班顺路买杯冰美式"));
  assert.ok(!picked.some((s) => s.startsWith("http") || s === "[图片]"), "过滤链接和占位");
  assert.equal(picked.filter((s) => s === "ok").length <= 1, true, "重复短应答去重");
});

test("✍️ draftCard 单独列出「仅你（主人）发给对方的原话样本」，且主人 0 发言时措辞栏必清空", async () => {
  let capturedUser = "";
  const fakeChat = async (req: { user: string }) => {
    capturedUser = req.user;
    return JSON.stringify({
      sections: {
        tone: [{ text: "照他实际的短句来" }, { text: "你回得很短，常用「周末看情况」" }],
      },
    });
  };
  const withOwn = [m(false, 1, "周末去打球吗"), m(true, 2, "周末看情况，我先写完作业")];
  const res1 = await draftCard(fakeChat, {
    kind: "朋友",
    label: "小周",
    tags: [],
    rhythm: [],
    ownerLikes: [],
    lines: chatLines(withOwn),
    msgs: withOwn,
  });
  assert.match(capturedUser, /【仅你（主人）发给对方的原话样本/);
  assert.match(capturedUser, /周末看情况，我先写完作业/);
  assert.deepEqual(res1?.sections.find((s) => s.key === "tone")?.items, [{ text: "你回得很短，常用「周末看情况」" }]);

  const peerOnly = [m(false, 1, "周末去打球吗"), m(false, 2, "快回我呀")];
  const res2 = await draftCard(fakeChat, {
    kind: "朋友",
    label: "小周",
    tags: [],
    rhythm: [],
    ownerLikes: [],
    lines: chatLines(peerOnly),
    msgs: peerOnly,
  });
  assert.deepEqual(res2?.sections.find((s) => s.key === "tone")?.items, [], "主人 0 发言时不保留任何措辞条目");
});

test("✍️ 他发的原话：只要他自己发的文字、最后几句、截短", () => {
  const msgs = [m(true, 1, "周三排练我晚点到"), m(false, 2, "行"), m(true, 3, "[图片]", WX_TYPE.IMAGE), m(true, 4, "谱子带了没"), m(true, 5, "好嘞"), m(true, 6, "[语音]", WX_TYPE.VOICE), m(true, 7, "[表情]", WX_TYPE.STICKER)];
  assert.deepEqual(ownerSays(msgs, 2), ["谱子带了没", "好嘞"], "语音、表情不是他打的字");
  assert.deepEqual(ownerSays([m(false, 1, "在吗")]), [], "他没说过就是没有");
});

test("✍️ 重出卡：上张卡的口气 vs 那之后他实际发的；只看出卡之后的；任何一边没有就不带", () => {
  const msgs = [m(true, 100, "出卡之前说的"), m(true, 300, "收到哈"), m(false, 310, "好"), m(true, 320, "明儿见")];
  const f = toneFollowup(["开头先叫一声「老师」再说事"], 200, msgs);
  assert.match(f, /上次建议：「开头先叫一声「老师」再说事」/);
  assert.match(f, /「收到哈」「明儿见」/);
  assert.doesNotMatch(f, /出卡之前说的/);
  assert.equal(toneFollowup([], 200, msgs), "", "上次没有口气那栏");
  assert.equal(toneFollowup(["随意点"], 400, msgs), "", "那之后他没再发过");
});

test("🏷 高频话题词：代码提取（≥2条出现、滤停用词）+ 出卡关键词核对原文 + 去重合并", () => {
  const msgs = [
    m(true, 10, "Steam 秋促买了两个独立游戏"),
    m(false, 20, "Steam 这波折扣还可以，http 链接发我"),
    m(true, 30, "Switch 卡带我也刚入手"),
    m(false, 40, "ok haha 笑死了"),
  ];
  assert.deepEqual(extractFrequentTopics(msgs), ["Steam"], "出现≥2次的保留，只出现1次或停用词过滤");

  const lines = chatLines(msgs);
  const raw = JSON.stringify({ keywords: ["Steam", "独立游戏", "笑死了", "没聊过的词"] });
  assert.deepEqual(parseCardTopics(raw, lines), ["Steam", "独立游戏"], "只留原文出现过且非口头禅的词");
  assert.deepEqual(mergeTopics(["独立游戏", "Steam"], ["steam", "羽毛球", "笑死了"]), ["独立游戏", "Steam", "羽毛球"]);
});
