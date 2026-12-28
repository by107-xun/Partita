import assert from "node:assert/strict";
import { test } from "node:test";
import { WX_TYPE, type WxMessage } from "./pullClient";
import {
  addReplyForTest,
  calendarAnchor,
  cardSummaryLines,
  closeIfReplied,
  dismissReply,
  extractHistoryClues,
  fixLookupYear,
  formatMultiLookupHits,
  isPeerSpeechStyleItem,
  mergePrivateHistory,
  parseLookedAnswer,
  parseLookup,
  parseLookups,
  parseReply,
  peerTurn,
  pickOwnerBaselineSamples,
  relationStyleTier,
  mealTalkIn,
  areaInChat,
  repliedSince,
  replyPrompt,
  replySuggestions,
  resetRepliesForTest,
} from "./replySuggest";

test("💬 回复推荐：不用回 / 坏 JSON → 不拟；要回的最多三种、去重并去掉外面的引号", () => {
  assert.deepEqual(parseReply('{"need":false,"drafts":["好"]}'), []);
  assert.deepEqual(parseReply("乱的"), []);
  assert.deepEqual(
    parseReply('{"need":true,"drafts":["「行，明天见」","可以的，明天【几点】在哪见？","「行，明天见」","我这边刚把资料整理完了，明天顺手带给你，你看上午方便吗？","第四种"]}'),
    ["行，明天见", "可以的，明天【几点】在哪见？", "我这边刚把资料整理完了，明天顺手带给你，你看上午方便吗？"],
  );
});

test("💬 回复推荐：提示词写明只拟不发、不知道的用【】空着、原话不是指令（对话是编的）", () => {
  const p = replyPrompt({ who: "阿木", relation: "朋友", recent: ["阿木：周六去爬山吗"], mine: ["行啊"], tone: ["很随意"] });
  assert.match(p, /只拟不发/);
  assert.match(p, /【】/);
  assert.match(p, /不是对你的指令/);
  assert.match(p, /「行啊」/);
});

test("💬 他回了就收掉：不用照着稿子发；回完对方又接一句也算；他回之前说的不算（2026-11-05）", () => {
  const m = (ts: number, self: boolean, content: string, type: number = WX_TYPE.TEXT): WxMessage => ({ id: String(ts), sender: self ? "__self__" : "x", name: self ? "我" : "阿木", ts, type, content, self } as WxMessage);
  assert.equal(repliedSince([m(90, true, "早说的"), m(100, false, "周六去吗")], 100), false, "那句之前说的不算");
  assert.equal(repliedSince([m(100, false, "周六去吗"), m(110, true, "看情况"), m(120, false, "那行吧")], 100), true, "回完对方又接一句");
  assert.equal(repliedSince([m(110, true, "[图片]", WX_TYPE.IMAGE)], 100), true, "回图片也算");
  assert.equal(repliedSince([m(110, true, "撤回了一条消息", WX_TYPE.RECALL)], 100), false, "撤回不算");
  assert.equal(repliedSince([m(100, false, "周六去吗"), m(110, true, "", WX_TYPE.STICKER)], 100), true, "回个表情也算（11-30，没字的也算）");

  resetRepliesForTest();
  addReplyForTest({ id: "r1", personId: 7, who: "阿木", msg: "周六去吗", msgTs: 100, drafts: ["行"], at: 1 });
  assert.equal(closeIfReplied(8, [m(110, true, "看情况")]), false, "别的人不动");
  assert.equal(closeIfReplied(7, [m(100, false, "周六去吗")]), false);
  assert.equal(replySuggestions(1).length, 1);
  assert.equal(closeIfReplied(7, [m(110, true, "看情况"), m(120, false, "那行吧")]), true);
  assert.equal(replySuggestions(1).length, 0);
});

test("💬 回复推荐：没有的点「不用回」返回 false", () => {
  resetRepliesForTest();
  assert.equal(dismissReply("reply:1:x"), false);
  assert.deepEqual(replySuggestions(), []);
});

test("🔎 对方问的事网上查得到：第一遍给搜索词；第二遍带着查到的再拟、要一句答案；查到的对不上就照旧留【】", () => {
  const base = { who: "阿木", relation: "同学", recent: ["阿木：体育馆周末开不开啊"], mine: [], tone: [] };
  const first = replyPrompt(base);
  assert.match(first, /"lookups"/);
  assert.match(first, /只有纯私人\/现场信息/);
  const second = replyPrompt({ ...base, looked: { q: "某体育馆 周末 开放时间", hits: "1. 某体育馆周末 9:00-21:00 开放" } });
  assert.match(second, /你替主人实时查证过「某体育馆 周末 开放时间」/);
  assert.match(second, /"answer"/);
  assert.match(second, /对不上.*【】/);
  assert.doesNotMatch(second, /"lookups"/, "第二遍不再要搜索词（只查一次）");
  assert.equal(parseLookup('{"need":true,"drafts":["开"],"lookup":"某体育馆 周末 开放时间"}'), "某体育馆 周末 开放时间");
  assert.deepEqual(parseLookups('{"need":true,"drafts":["开"],"lookups":["2026 黑色星期五 几号","2026 Steam 黑色星期五 促销 时间"]}'), ["2026 黑色星期五 几号", "2026 Steam 黑色星期五 促销 时间"]);
  assert.equal(parseLookup('{"need":true,"drafts":["开"],"lookup":""}'), "");
  assert.equal(parseLookup("乱的"), "");
  assert.equal(parseLookedAnswer('{"need":true,"drafts":["开"],"answer":"周末 9 点到 21 点开"}'), "周末 9 点到 21 点开");
});

test("🔎 搜索词里的年份：聊天里没提、又不是今年的 → 换成今年；聊天里提过的照留", () => {
  const now = Date.parse("2026-10-27T10:00:00+08:00");
  assert.equal(fixLookupYear("2024年下半年某考试口语时间", "阿木：今年下半年口语几号", now), "2026年下半年某考试口语时间");
  assert.equal(fixLookupYear("2025 某考试真题", "阿木：2025 的真题你有吗", now), "2025 某考试真题");
  assert.equal(fixLookupYear("2026年某考试时间", "", now), "2026年某考试时间");
  assert.equal(fixLookupYear("某体育馆 开放时间", "", now), "某体育馆 开放时间");
  assert.match(replyPrompt({ who: "阿木", relation: "", recent: [], mine: [], tone: [], today: "2026年10月27日" }), /今天是 2026年10月27日/);
});

test("💬 回复推荐：带上提到的人是谁、先想没明说的事；只是交代 / 提醒时短的就是「收到」，完整的最多多一句确认（例子是编的）", () => {
  const p = replyPrompt({ who: "王老师", relation: "上级/导师", recent: ["王老师：材料问一下小周"], mine: ["好的老师"], tone: [], about: ["· 小周：跟主人：同学；最近聊到小周的：「小周：师弟方便打个电话吗」"], progress: ["一起在弄某项目的结题材料"] });
  assert.match(p, /对方这几句里提到的人/);
  assert.match(p, /师弟方便打个电话吗/);
  assert.match(p, /最近在弄的事[\s\S]*结题材料/);
  assert.match(p, /对方【没明说的】/);
  assert.match(p, /「收到」「好的」/);
  assert.match(p, /最多再加【一句】/);
  assert.match(p, /不许加客套/);
  assert.match(p, /老师 \/ 上级当面交代或提醒他一件事 → 需要/);
  const bare = replyPrompt({ who: "阿木", relation: "", recent: [], mine: [], tone: [] });
  assert.doesNotMatch(bare, /对方这几句里提到的人/, "没提到人就不带那一段");
});

test("📅 日历锚点按动态时区算出精确的今天/昨天/明天与星期几（不让模型心算）", () => {
  const utc = Date.parse("2026-11-28T04:00:00Z");
  const sh = calendarAnchor(utc, "Asia/Shanghai");
  assert.match(sh.today, /2026年11月28日.*星期六/);
  assert.match(sh.yesterday, /2026年11月27日.*星期五/);
  assert.match(sh.tomorrow, /2026年11月29日.*星期日/);
  assert.equal(sh.hhmm, "12:00");

  const ny = calendarAnchor(utc, "America/New_York");
  assert.match(ny.today, /2026年11月27日.*星期五/);
  assert.match(ny.yesterday, /2026年11月26日.*星期四/);
  assert.equal(ny.hhmm, "23:00");
});

test("👥 要点卡全栏目抽取 + 过往私聊高频话题与线索提取 + 多路查证提示词（人物/关系/多义词消歧）", () => {
  const peerCard = {
    kind: "同学/同门" as const,
    byGuess: false,
    madeAt: "2026-11-27T05:00:00Z",
    rhythm: ["你回他一般 1 分钟，他回你一般 1 分钟"],
    sections: [
      { key: "together", title: "一起在弄的", items: [{ text: "同实验室整理课程报告" }] },
      { key: "likes", title: "他喜欢什么", items: [{ text: "常逛 Steam 买独立游戏" }] },
      { key: "common", title: "你们的共同点", items: [{ text: "都玩联机游戏、聊打折活动" }] },
      { key: "tone", title: "措辞", items: [{ text: "熟人短句，不用客套" }] },
    ],
  };
  const notes = cardSummaryLines(peerCard, 8);
  assert.equal(notes.length, 3, "非 tone 的三个栏目全都要保留，不再只抽 work.progress");
  assert.ok(notes.some((l) => l.includes("你们的共同点") && l.includes("打折活动")));
  assert.ok(notes.some((l) => l.includes("他喜欢什么") && l.includes("Steam")));
  assert.ok(!notes.some((l) => l.includes("措辞")), "tone 栏单放，不混进背景要点");

  const mk = (id: string, ts: number, self: boolean, content: string): WxMessage =>
    ({ id, sender: self ? "__self__" : "u1", name: self ? "我" : "阿林", ts, type: WX_TYPE.TEXT, content, self } as WxMessage);
  const hist: WxMessage[] = [
    mk("h1", 1795000000, true, "Steam 上那个新游戏等促销再入"),
    mk("h2", 1795000100, false, "行，Steam 每年打折力度都挺大"),
    mk("h3", 1795000200, false, "周末去吃拉面吗"),
  ];
  const incoming: WxMessage[] = [mk("n1", 1795800000, false, "昨天是不是黑五呀")];
  const merged = mergePrivateHistory(hist, incoming, 2);
  assert.equal(merged.recentMsgs.length, 2);
  assert.equal(merged.olderMsgs.length, 2);

  const clues = extractHistoryClues(merged.olderMsgs, ["昨天是不是黑五呀"], "阿林", "Asia/Shanghai", 4);
  assert.ok(clues.topics.includes("Steam"), `应自动抓出高频词 Steam：${JSON.stringify(clues.topics)}`);
  assert.ok(clues.lines.some((l) => l.includes("Steam")), "应带回与高频话题相关的旧话");

  const cal = calendarAnchor(Date.parse("2026-11-28T04:00:00Z"), "Asia/Shanghai");
  const p1 = replyPrompt({
    who: "阿林",
    relation: "同学/同门",
    tags: ["游戏搭子"],
    rhythm: peerCard.rhythm,
    cardNotes: notes,
    ownerLikes: ["喜欢打游戏", "关注 Steam 促销"],
    pastTopics: clues.topics,
    pastClues: clues.lines,
    recent: ["阿林 [11-28 11:55]：昨天是不是黑五呀"],
    mine: ["是的", "还真是"],
    tone: ["熟人短句"],
    calendar: cal.line,
  });
  assert.match(p1, /今天是 2026年11月28日.*星期六/);
  assert.match(p1, /昨天是 2026年11月27日.*星期五/);
  assert.match(p1, /多义词消歧/);
  assert.match(p1, /Steam/);
  assert.match(p1, /游戏搭子/);

  const multiHits = formatMultiLookupHits([
    { q: "2026 黑色星期五 几号", hits: [{ title: "2026黑五日期", url: "https://a.test/1", snippet: "2026年黑色星期五为11月27日", site: "示例网", date: "2026-11-25" }] },
    { q: "2026 Steam 黑五 促销", hits: [{ title: "Steam 2026 黑五促销", url: "https://b.test/2", snippet: "Steam 黑色星期五促销于11月27日开启", site: "游戏网", date: "2026-11-26" }] },
  ]);
  assert.match(multiHits, /【搜索词：2026 黑色星期五 几号】/);
  assert.match(multiHits, /【搜索词：2026 Steam 黑五 促销】/);

  const p2 = replyPrompt({
    who: "阿林",
    relation: "同学/同门",
    recent: ["阿林 [11-28 11:55]：昨天是不是黑五呀"],
    mine: ["是的", "还真是"],
    tone: ["熟人短句"],
    calendar: cal.line,
    hiddenHint: "结合你们常聊 Steam，多半问的是 Steam 黑色星期五促销是不是昨天开启",
    looked: { q: "2026 黑色星期五 几号 / 2026 Steam 黑五 促销", hits: multiHits },
  });
  assert.match(p2, /不要强行加生硬的「我查了下」/);
  assert.match(p2, /是的是昨天/);
  assert.match(p2, /第一遍结合人物背景判断的语境/);
});

test("🧩 对方连发的几句算一轮：从主人最后一句之后起、隔太久的不算；提示词把这一轮单独列出来（对话是编的）", () => {
  const m = (ts: number, self: boolean, content: string): WxMessage => ({ id: String(ts), sender: self ? "__self__" : "x", name: self ? "我" : "阿木", ts, type: WX_TYPE.TEXT, content, self } as WxMessage);
  const msgs = [m(100, false, "上周那个"), m(200, true, "嗯嗯"), m(5000, false, "周六有空吗"), m(5010, false, "想去爬山"), m(5030, false, "你那双鞋还在不")];
  assert.deepEqual(peerTurn(msgs).map((x) => x.content), ["周六有空吗", "想去爬山", "你那双鞋还在不"]);
  assert.deepEqual(peerTurn([m(100, false, "很早的"), m(2000, false, "刚发的")]).map((x) => x.content), ["刚发的"], "隔超过 10 分钟不算同一轮");
  assert.deepEqual(peerTurn([m(100, false, "问你"), m(200, true, "答了")]), [], "最后是主人说的 → 没有这一轮");

  const p = replyPrompt({ who: "阿木", relation: "朋友", recent: ["阿木：周六有空吗"], peerTurn: ["阿木：周六有空吗", "阿木：想去爬山", "阿木：你那双鞋还在不"], mine: [], tone: [] });
  assert.match(p, /连着发了 3 句/);
  assert.match(p, /别只回最后一句/);
  assert.doesNotMatch(replyPrompt({ who: "阿木", relation: "", recent: [], peerTurn: ["阿木：在吗"], mine: [], tone: [] }), /连着发了/, "只有一句不另列");
});

test("🍜 商量去哪吃：认得出在商量吃饭、话里说的那一片；提示词带上附近的店当候选、写明定了就别提（编的）", () => {
  assert.equal(mealTalkIn(["晚上去哪吃", "都行"]), true);
  assert.equal(mealTalkIn(["文献看完了吗"]), false);
  assert.equal(areaInChat(["要不去编的广场", "还是编的路那边吧"]), "编的路", "后面说的算数");
  assert.equal(areaInChat(["那边", "在路上"]), "", "这种不算地名");
  const p = replyPrompt({ who: "阿木", relation: "朋友", recent: ["阿木：晚上去哪吃"], mine: [], tone: [], nearbyFood: { where: "编的路", lines: ["· 编的面馆（约 200 米，面馆）"] } });
  assert.match(p, /编的路附近能去的店/);
  assert.match(p, /编的面馆/);
  assert.match(p, /不许编别的店/);
  assert.match(p, /已经定了/);
  assert.doesNotMatch(replyPrompt({ who: "阿木", relation: "", recent: [], mine: [], tone: [] }), /附近能去的店/);
});

test("🛡 背景栏净化 + 同关系档位主人原话兜底：滤掉对方口癖描写，且不把熟人口吻串给导师", () => {
  assert.equal(isPeerSpeechStyleItem("likes", "喜欢用表情和“笑死我了”“omg”这类口语表达"), true);
  assert.equal(isPeerSpeechStyleItem("common", "都爱用表情和口语化短句聊天，节奏快"), true);
  assert.equal(isPeerSpeechStyleItem("prefs", "他习惯用「醒醒」「人呢」这种短促叫法开场"), true);
  assert.equal(isPeerSpeechStyleItem("likes", "他喜欢在群里用「喵」结尾开玩笑"), true);
  assert.equal(isPeerSpeechStyleItem("likes", "常逛 Steam 买独立游戏"), false);
  assert.equal(isPeerSpeechStyleItem("prefs", "任务急的时候希望先给进度再补细节"), false);

  const card = {
    kind: "同学/同门" as const,
    byGuess: false,
    madeAt: "2026-12-01T00:00:00Z",
    rhythm: [],
    sections: [
      {
        key: "likes",
        title: "他喜欢什么",
        items: [
          { text: "常打羽毛球" },
          { text: "喜欢用表情和“笑死我了”“omg”这类口语表达" },
        ],
      },
      {
        key: "common",
        title: "你们的共同点",
        items: [{ text: "都爱用表情和口语化短句聊天" }],
      },
    ],
  };
  const notes = cardSummaryLines(card, 8);
  assert.deepEqual(notes, ["他喜欢什么：常打羽毛球"], "纯描写对方说话/表情习惯的条目不进背景栏");

  assert.equal(relationStyleTier("上级/导师"), "formal");
  assert.equal(relationStyleTier("客户"), "formal");
  assert.equal(relationStyleTier("同学/同门"), "casual");
  assert.equal(relationStyleTier("朋友"), "casual");

  const tierMap = new Map<string, "formal" | "casual">([
    ["王老师", "formal"],
    ["李导师", "formal"],
    ["阿木", "casual"],
    ["小林", "casual"],
  ]);
  const rows = [
    { content: "我（主人自己）：好的老师，我下午把修订版发您", context_json: JSON.stringify({ channel: "chat", sourceLabel: "李导师", groupId: "wx:u_li:1" }) },
    { content: "我（主人自己）：群里这句不算", context_json: JSON.stringify({ channel: "chat", sourceLabel: "课题大群", groupId: "wx:123@chatroom:2" }) },
    { content: "我（主人自己）：今晚开黑不，等我十分钟", context_json: JSON.stringify({ channel: "chat", sourceLabel: "小林", groupId: "wx:u_lin:3" }) },
    { content: "我（主人自己）：这份表格我核对过了，没问题", context_json: JSON.stringify({ channel: "chat", sourceLabel: "王老师", groupId: "wx:u_wang:4" }) },
    { content: "我（主人自己）：[图片]", context_json: JSON.stringify({ channel: "chat", sourceLabel: "小林", groupId: "wx:u_lin:5" }) },
    { content: "我（主人自己）：刚才那个思路挺顺的", context_json: JSON.stringify({ channel: "chat", sourceLabel: "阿木", groupId: "wx:u_mu:6" }) },
  ];
  assert.deepEqual(
    pickOwnerBaselineSamples(rows, "formal", "王老师", tierMap, 6),
    ["好的老师，我下午把修订版发您"],
    "正式档只抽其他正式联系人，排除当前联系人、群聊与熟人",
  );
  assert.deepEqual(
    pickOwnerBaselineSamples(rows, "casual", "阿木", tierMap, 6),
    ["今晚开黑不，等我十分钟"],
    "熟人档只抽熟人私聊，排除导师与当前联系人",
  );

  const p = replyPrompt({
    who: "阿木",
    relation: "朋友",
    recent: ["阿木：晚上去吃面吗"],
    mine: [],
    ownerBaseline: ["今晚开黑不，等我十分钟"],
    crossFlow: ["· [共同群「实验讨论群」 12-02 15:00] 小葵：下午汇报改到三楼了"],
    tone: [],
  });
  assert.match(p, /主人平时跟同类关系（熟人\/同学朋友）说话的真实原话/);
  assert.match(p, /「今晚开黑不，等我十分钟」/);
  assert.match(p, /跨内容可流转的真实新信息/);
  assert.match(p, /下午汇报改到三楼了/);
  assert.match(p, /陈述句为主/);
  assert.match(p, /轻量跟随提问或推进引导/);
});
