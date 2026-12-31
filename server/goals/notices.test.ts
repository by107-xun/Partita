import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { extractNoticeAttachments, extractNoticeDetailNote, formatAttachmentHits, guessedPlace, isChildSchool, isOwnSite, aboutOwnerLine, freshNotices, looksLikeNotice, looksLikeNoticePage, matchTimetableInAttachmentText, mustPickSchoolNotice, noticeSayLine, noticeSections, noticesTick, noticesView, parseNotices, parsePicks, parseThemes, parseTopics, sampleChatLines, stageTopics, themeLine, THEME_SYSTEM, resetNoticesForTest, safeSchoolUrl, schoolFromFacts, stopNoticeSource, stopNoticeTopic, TOPIC_PLAN_SYSTEM, type NoticeDeps } from "./notices";

const NOW = Date.parse("2026-05-10T02:00:00.000Z");
const HOUR = 3600_000;
const row = (t: string, d: string, i: number) => `<li><a href="/info/${i}.htm" title="${t}">${t}</a><span>${d}</span></li>`;
const page = (extra: string[] = []) => `<html><title>青山大学研究生院</title><body>
  <a href="/about.htm">关于我们研究生院的基本情况介绍</a>
  <script>var x = '<a href="/x">脚本里的假链接标题很长很长</a> 2026-05-01';</script>
  <ul>${[...extra, "关于开展研究生学业奖学金评审工作的通知", "2026年研究生暑期学校报名通知", "关于研究生选课退补选的安排通知", "研究生教学楼停水停电的安排通知", "研究生院办公地点调整的相关说明"].map((t, i) => row(t, `2026-05-0${(i % 8) + 1}`, i)).join("")}</ul></body></html>`;

function fresh(): void { resetNoticesForTest(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-notices-")), "notices.json")); }

function deps(over: Partial<NoticeDeps> = {}) {
  const said: string[] = [], recorded: string[] = [];
  let html = page(), searches = 0, judged = 0;
  const d: NoticeDeps = {
    judge: async () => { judged++; return JSON.stringify({ picks: [1] }); },
    facts: () => ["在杭州读青山大学（2026年9月起读研）"],
    aboutOwner: () => "青山大学研究生",
    interests: () => [],
    personNames: () => [],
    groupLines: () => [],
    search: async () => { searches++; return [{ title: "通知公告", url: "https://gs.example.edu.cn/tzgg.htm", snippet: "", site: "青山大学研究生院", date: "" }, { title: "假的", url: "https://evil.example.com/tzgg", snippet: "", site: "假站", date: "" }]; },
    fetchPage: async () => html,
    record: (n) => recorded.push(n.title),
    notify: (t) => { said.push(t); return true; },
    ...over,
  };
  return { d, said, recorded, setHtml: (h: string) => { html = h; }, counts: () => ({ searches, judged }) };
}

test("🔭 他是谁：上班的人也不能筛成空；身份排前面，私事不带", () => {
  assert.equal(aboutOwnerLine(["爱吃面", "在互联网公司上班，负责表情绑定", "最近胃不太好，在看生病的事"]), "在互联网公司上班，负责表情绑定；爱吃面");
  assert.equal(aboutOwnerLine(["爱吃面"]), "爱吃面");
  assert.equal(aboutOwnerLine([]), "");
});

test("🔭 孩子班里的事不上网搜；城市的入学政策可以", () => {
  const raw = JSON.stringify({ topics: [
    { topic: "秋游通知", query: "小学 一年级 秋游 通知", why: "看", evidence: "孩子上小学" },
    { topic: "入学政策", query: "青山市 小学 入学 政策", why: "看", evidence: "孩子上小学" },
  ] });
  assert.deepEqual(parseTopics(raw, ["孩子上小学", "住在青山市"]).map((t) => t.topic), ["入学政策"]);
});

test("🏫 从画像认学校：要说他在那读；只是提到的学校不算", () => {
  assert.equal(schoolFromFacts(["喜欢吃火锅", "在杭州读青山大学（本科已毕业）", "已从青山大学本科毕业，即将读研"]), "青山大学");
  assert.equal(schoolFromFacts(["喜欢看白云大学的篮球赛"]), "");
  assert.equal(schoolFromFacts([]), "");
});

test("🏫 只去公开的学校网站：本机、内网、别的网站都不去", () => {
  assert.equal(safeSchoolUrl("https://gs.example.edu.cn/a"), true);
  assert.equal(safeSchoolUrl("http://127.0.0.1:18765/x"), false);
  assert.equal(safeSchoolUrl("http://192.168.1.2/x.edu.cn"), false);
  assert.equal(safeSchoolUrl("https://example.com/tzgg"), false);
  assert.equal(safeSchoolUrl("https://a:b@gs.example.edu.cn/"), false);
  assert.equal(safeSchoolUrl("file:///C:/x.edu.cn"), false);
});

test("🏫 解析通知页：只要带日期的；导航和脚本里的不算；相对地址补全", () => {
  const items = parseNotices(page(), "https://gs.example.edu.cn/tzgg.htm");
  assert.equal(items.length, 5);
  assert.equal(items[0].title, "关于开展研究生学业奖学金评审工作的通知");
  assert.equal(items[0].url, "https://gs.example.edu.cn/info/0.htm");
  assert.equal(items[0].date, "2026-05-01");
  assert.ok(!items.some((i) => /基本情况|假链接/.test(i.title)));
  assert.equal(parseNotices("<a href='/1'>没有日期的一条很长的标题</a>", "https://a.edu.cn/").length, 0);
});

test("🏫 算不算这所学校的通知页：要有校名、要列得出够多通知", () => {
  const items = parseNotices(page(), "https://x.edu.cn/");
  assert.equal(looksLikeNoticePage(page(), "青山大学", items), true);
  assert.equal(looksLikeNoticePage(page(), "白云大学", items), false);
  assert.equal(looksLikeNoticePage(page(), "青山大学", items.slice(0, 2)), false);
});

test("🏫 搜到的是某篇通知也认得出网站；首页列不出就找通知公告栏目", async () => {
  fresh();
  const home = '<title>青山大学学工处</title><a href="/about.htm">学校概况</a><a href="/tz/list.htm">通知公告</a><a href="https://x.edu.cn/a">公告</a>';
  assert.deepEqual(noticeSections(home, "https://xg.example.edu.cn/"), ["https://xg.example.edu.cn/tz/list.htm"]);
  const asked: string[] = [];
  const { d } = deps({
    search: async () => [{ title: "某通知", url: "https://xg.example.edu.cn/c5/a1/page.htm", snippet: "", site: "学工处", date: "" }],
    fetchPage: async (u) => { asked.push(u); return u.endsWith("/tz/list.htm") ? page() : home; },
  });
  await noticesTick(d, NOW);
  assert.deepEqual(noticesView().sources.map((s) => s.url), ["https://xg.example.edu.cn/tz/list.htm"]);
  assert.ok(!asked.some((u) => u.includes("page.htm")), "不用去开那篇通知本身");
});

test("🏫 新闻报道不算通知：不问模型", async () => {
  for (const t of ["我校举行学生社区展评会", "某某活动顺利开展", "我院老师接受专访", "实验室设备采购公告"]) assert.equal(looksLikeNotice(t), false, t);
  for (const t of ["关于开展研究生奖学金评审工作的通知", "2026年选课安排", "名单公示"]) assert.equal(looksLikeNotice(t), true, t);
  fresh();
  const t = deps();
  await noticesTick(t.d, NOW);
  t.setHtml(page(["我校举行研究生学术年会开幕式活动"]));
  await noticesTick(t.d, NOW + 13 * HOUR);
  assert.equal(t.counts().judged, 0);
  assert.equal(t.said.length, 0);
});

test("🏫 新标题：见过的、太旧的都不算", () => {
  const items = [{ title: "新的", url: "", date: "2026-05-09" }, { title: "见过的", url: "", date: "2026-05-09" }, { title: "翻出来的旧通知", url: "", date: "2025-01-01" }];
  assert.deepEqual(freshNotices(items, ["见过的"], NOW).map((n) => n.title), ["新的"]);
});

test("🏫 模型挑编号：挑不对的扔，标题照抄原文", () => {
  const items = [{ title: "甲通知", url: "u1", date: "" }, { title: "乙通知", url: "u2", date: "" }];
  assert.deepEqual(parsePicks('{"picks":[2,9,"x"]}', items).map((n) => n.title), ["乙通知"]);
  assert.deepEqual(parsePicks("不是 JSON", items), []);
});

test("🏫 无感：自己认学校、找到通知页；第一次一条不说、不调模型", async () => {
  fresh();
  const { d, said, counts } = deps();
  await noticesTick(d, NOW);
  const v = noticesView();
  assert.equal(v.school, "青山大学");
  assert.deepEqual(v.sources.map((s) => s.url), ["https://gs.example.edu.cn/"], "取学校网站的首页；别的网站不要");
  assert.equal(said.length, 0);
  assert.equal(counts().judged, 0);
});

test("🏫 没新标题不调模型；有跟他有关的才说，只说一次；判完不重复判", async () => {
  fresh();
  const t = deps();
  await noticesTick(t.d, NOW);
  await noticesTick(t.d, NOW + 13 * HOUR);
  assert.equal(t.counts().judged, 0, "标题没变");
  t.setHtml(page(["关于2026级研究生学位论文开题的通知"]));
  await noticesTick(t.d, NOW + 26 * HOUR);
  assert.equal(t.counts().judged, 1);
  assert.deepEqual(t.recorded, ["关于2026级研究生学位论文开题的通知"]);
  assert.match(t.said[0], /：关于2026级研究生学位论文开题的通知/);
  await noticesTick(t.d, NOW + 39 * HOUR);
  assert.equal(t.counts().judged, 1);
  assert.equal(t.said.length, 1);
});

test("🏫 模型判不出 / 出错：不说，也不丢（出错的下趟再判）", async () => {
  fresh();
  const none = deps({ judge: async () => '{"picks":[]}' });
  await noticesTick(none.d, NOW);
  none.setHtml(page(["给本科生的体育课通知安排说明"]));
  await noticesTick(none.d, NOW + 13 * HOUR);
  assert.equal(none.said.length, 0);

  fresh();
  let fail = true, calls = 0;
  const t = deps({ judge: async () => { calls++; if (fail) throw new Error("断网"); return '{"picks":[1]}'; } });
  await noticesTick(t.d, NOW);
  t.setHtml(page(["关于研究生奖学金公示的重要通知"]));
  await noticesTick(t.d, NOW + 13 * HOUR);
  assert.equal(t.said.length, 0);
  fail = false;
  await noticesTick(t.d, NOW + 26 * HOUR);
  assert.equal(calls, 2);
  assert.equal(t.said.length, 1);
});

test("🏫 这会儿不方便说就攒着；点了不用看就不再看；画像里没学校什么都不做", async () => {
  fresh();
  const t = deps();
  await noticesTick(t.d, NOW);
  t.setHtml(page(["关于研究生奖学金公示的重要通知"]));
  await noticesTick({ ...t.d, notify: () => false }, NOW + 13 * HOUR);
  assert.equal(t.said.length, 0);
  await noticesTick(t.d, NOW + 13 * HOUR + 60_000);
  assert.equal(t.said.length, 1);

  assert.equal(stopNoticeSource("https://gs.example.edu.cn/"), true);
  t.setHtml(page(["又一条研究生奖学金公示的重要通知"]));
  await noticesTick(t.d, NOW + 40 * HOUR);
  assert.equal(t.said.length, 1);

  fresh();
  const n = deps({ facts: () => ["喜欢吃火锅"] });
  await noticesTick(n.d, NOW);
  assert.equal(n.counts().searches, 0);
  assert.equal(noticesView().school, "");
});

const LINES = ["喜欢下围棋，每年看围棋联赛", "研究方向是应用统计学", "最近胃不舒服"];
const topicJson = (o: object = {}) => JSON.stringify({ topics: [{ topic: "围棋联赛", query: "围棋联赛 赛程公布", why: "他每年都看", evidence: "每年看围棋联赛", ...o }] });

test("🔭 关注点：依据要真在画像里；搜索词不带人名；私事不查", () => {
  assert.equal(parseTopics(topicJson(), LINES)[0].topic, "围棋联赛");
  assert.deepEqual(parseTopics(topicJson({ evidence: "编出来的依据" }), LINES), []);
  assert.deepEqual(parseTopics(topicJson({ query: "阿木 围棋联赛赛程" }), LINES, ["阿木"]), []);
  assert.deepEqual(parseTopics(topicJson({ topic: "胃病健康", query: "胃不舒服 健康 指南", evidence: "最近胃不舒服" }), LINES), []);
  assert.deepEqual(parseTopics("不是 JSON", LINES), []);
});

function topicDeps(over: Partial<NoticeDeps> = {}) {
  let hits = [{ title: "早就有的介绍", url: "https://a.example.com/1", snippet: "介绍", site: "甲站", date: "" }];
  let judged = 0;
  const t = deps({
    facts: () => [],
    interests: () => LINES,
    judge: async (r) => { judged++; return r.system === TOPIC_PLAN_SYSTEM ? topicJson() : JSON.stringify({ picks: [1] }); },
    search: async () => hits,
    ...over,
  });
  return { ...t, setHits: (h: typeof hits) => { hits = h; }, planned: () => judged };
}

test("🔭 关注点无感：自己想、第一次只记底不说；新出现的才问模型，挑中才说", async () => {
  fresh();
  const t = topicDeps();
  await noticesTick(t.d, NOW);
  assert.deepEqual(noticesView().topics.map((x) => x.topic), ["围棋联赛"]);
  assert.equal(t.said.length, 0, "第一次只记底");
  assert.equal(t.planned(), 1, "只想了一次关注点，没问挑选");
  await noticesTick(t.d, NOW + 25 * HOUR);
  assert.equal(t.planned(), 1, "搜到的都见过，不调模型");
  t.setHits([{ title: "2026 围棋联赛赛程公布", url: "https://a.example.com/2", snippet: "赛程", site: "甲站", date: "2026-05-10" }]);
  await noticesTick(t.d, NOW + 50 * HOUR);
  assert.match(t.said[0], /围棋联赛：2026 围棋联赛赛程公布/);
  assert.equal(noticesView().found[0].url, "https://a.example.com/2");
});

test("🔭 旧闻不问模型；一天最多飘几个气泡，多的只进控制台", async () => {
  fresh();
  const t = topicDeps();
  await noticesTick(t.d, NOW);
  const before = t.planned();
  t.setHits([{ title: "2023 围棋联赛回顾", url: "https://a.example.com/old", snippet: "", site: "乙站", date: "" }]);
  await noticesTick(t.d, NOW + 25 * HOUR);
  assert.equal(t.planned(), before);

  fresh();
  let hitSeq = 0;
  const many = topicDeps({
    judge: async (r) => (r.system === TOPIC_PLAN_SYSTEM ? JSON.stringify({ topics: [1, 2, 3, 4].map((i) => ({ topic: `话题${i}`, query: `围棋联赛 消息${i}`, why: "看", evidence: ["喜欢下围棋", "每年看围棋联赛", "研究方向是应用统计学", "最近胃"][i - 1] })) }) : JSON.stringify({ picks: [1, 2] })),
    search: async (q) => {
      hitSeq++;
      return [1, 2].map((i) => ({ title: `${q} 新进展${hitSeq}-${i}`, url: `https://a.example.com/q${hitSeq}-n${i}`, snippet: "", site: "甲站", date: "" }));
    },
  });
  await noticesTick(many.d, NOW);
  for (let i = 1; i < 4; i++) await noticesTick(many.d, NOW + i * 60_000);
  for (let i = 0; i < 4; i++) await noticesTick(many.d, NOW + 25 * HOUR + i * 60_000);
  assert.equal(many.said.length, 3);
  assert.ok(noticesView().found.length > 3, "控制台比气泡多");
});

test("🔭 口头和控制台：说了哪个停哪个；问在留意什么只照实说；不沾边不动", async () => {
  fresh();
  const t = topicDeps();
  await noticesTick(t.d, NOW);
  assert.equal(noticeSayLine("今天吃什么"), "");
  assert.equal(noticeSayLine("别看电影了"), "", "说的不是关注点");
  assert.match(noticeSayLine("你在留意什么"), /围棋联赛/);
  assert.match(noticeSayLine("围棋联赛不用看了"), /不再留意「围棋联赛」/);
  assert.match(noticeSayLine("你在留意什么"), /没有在留意/);
  await noticesTick(t.d, NOW + 25 * HOUR);
  assert.equal(noticesView().topics[0].stopped, true);
  assert.equal(stopNoticeTopic("没有这个"), false);
});

test("🔭 没有画像就什么都不查；模型出错下趟再想", async () => {
  fresh();
  const none = topicDeps({ interests: () => [] });
  await noticesTick(none.d, NOW);
  assert.equal(none.counts().searches, 0);

  fresh();
  let fail = true;
  const t = topicDeps({ judge: async () => { if (fail) throw new Error("断网"); return topicJson(); } });
  await noticesTick(t.d, NOW);
  assert.equal(noticesView().topics.length, 0);
  fail = false;
  await noticesTick(t.d, NOW + 60_000);
  assert.equal(noticesView().topics.length, 1);
});

test("🔭 阶段过了自己停：依据从画像里没了；画像变了不用等一周就重想", async () => {
  fresh();
  let lines = ["正在找应用统计学方向的工作，想去上海"];
  const plan = (topic: string, evidence: string) => JSON.stringify({ topics: [{ topic, query: `${topic} 校招岗位`, why: "在找", evidence }] });
  let next = plan("行业校招", "正在找应用统计学方向的工作");
  let plans = 0;
  const t = topicDeps({ interests: () => lines, judge: async (r) => { if (r.system === TOPIC_PLAN_SYSTEM) { plans++; return next; } return JSON.stringify({ picks: [] }); } });
  await noticesTick(t.d, NOW);
  assert.deepEqual(noticesView().topics.map((x) => x.stopped), [false]);
  lines = ["已经入职，做应用统计学研究"];
  next = JSON.stringify({ topics: [] });
  await noticesTick(t.d, NOW + HOUR);
  assert.equal(plans, 1, "不到一天不重想");
  await noticesTick(t.d, NOW + 25 * HOUR);
  assert.equal(plans, 2);
  assert.deepEqual(noticesView().topics, [], "找工作那句没了，自己停，控制台也不挂");
});

test("🔭 招聘要他真在找才查：依据里没有找工作的意思就扔", () => {
  const job = (evidence: string) => JSON.stringify({ topics: [{ topic: "药企实习招聘", query: "药企 实习 招聘", why: "可以留意", evidence }] });
  const lines = ["今年刚读研一，应用统计学专业", "正在找实习，想做产品分析"];
  assert.deepEqual(parseTopics(job("今年刚读研一"), lines), []);
  assert.equal(parseTopics(job("正在找实习"), lines).length, 1);
});

test("🔭 一件事不拆成好几个；技巧攻略不算；年份去掉", () => {
  const one = (topic: string, query: string) => ({ topic, query, why: "看", evidence: "每年看围棋联赛" });
  const got = parseTopics(JSON.stringify({ topics: [one("围棋联赛", "2025年围棋联赛 赛程"), one("联赛门票", "围棋联赛 门票开售"), one("下棋技巧", "围棋 进阶 技巧")] }), LINES);
  assert.deepEqual(got.map((t) => t.topic), ["围棋联赛"]);
  assert.equal(got[0].query, "围棋联赛 赛程");
});

const senior = (evidence: string, more: string[] = []) => ({ lines: ["现在研三，工商管理专业", "今年刚读研一", ...more], raw: JSON.stringify({ topics: [{ topic: "工管校招", query: "工商管理 校园招聘 岗位", why: "快毕业了", evidence }] }) });

test("🔭 毕业年级算在找工作：研三可以，研一不行；已经有去处就不算", () => {
  const a = senior("现在研三");
  assert.equal(parseTopics(a.raw, a.lines).length, 1);
  const b = senior("今年刚读研一");
  assert.equal(parseTopics(b.raw, b.lines).length, 0);
  const c = senior("现在研三", ["已经签约了一家公司"]);
  assert.equal(parseTopics(c.raw, c.lines).length, 0);
  const d = senior("现在研三", ["准备继续读博"]);
  assert.equal(parseTopics(d.raw, d.lines).length, 0);
  const e = { lines: ["已从白云理工本科毕业，即将读研"], raw: JSON.stringify({ topics: [{ topic: "校招", query: "工商管理 校园招聘", why: "看", evidence: "即将读研" }] }) };
  assert.equal(parseTopics(e.raw, e.lines).length, 0, "本科刚毕业要读研的不算");
});

test("🔭 毕业年级代码直接给毕业论文这条，不等模型想到；不知道学校或不是毕业年级就没有", async () => {
  assert.equal(stageTopics(["现在研三"], "白云理工大学")[0].query, "白云理工大学 学位论文 答辩 盲审 通知");
  assert.deepEqual(stageTopics(["现在研三"], ""), []);
  assert.deepEqual(stageTopics(["今年刚读研一", "已从白云理工大学本科毕业，即将读研"], "白云理工大学"), []);
  fresh();
  const t = deps({ facts: () => ["在读白云理工大学研究生，现在研三"], interests: () => ["在读白云理工大学研究生，现在研三"], fetchPage: async () => "", search: async () => [], judge: async () => JSON.stringify({ topics: [] }) });
  await noticesTick(t.d, NOW);
  assert.deepEqual(noticesView().topics.map((x) => x.topic), ["毕业论文安排"]);
});

test("🔭 福利活动、别的学校的就业网不问模型", async () => {
  fresh();
  let judged = 0;
  const hit = (title: string, n: number) => ({ title, url: `https://x.example.com/${n}`, snippet: "", site: "甲", date: "" });
  let hits = [hit("早就有的", 0)];
  const t = deps({ facts: () => [], interests: () => LINES, search: async () => hits, judge: async (r) => { if (r.system === TOPIC_PLAN_SYSTEM) return topicJson(); judged++; return '{"picks":[]}'; } });
  await noticesTick(t.d, NOW);
  hits = [hit("围棋联赛周年庆领福利", 1), hit("某大学就业指导中心", 2)];
  await noticesTick(t.d, NOW + 25 * HOUR);
  assert.equal(judged, 0);
  hits = [hit("围棋联赛赛程公布", 3)];
  await noticesTick(t.d, NOW + 50 * HOUR);
  assert.equal(judged, 1);
});

test("🔭 研三这一句能同时撑校招和答辩，别互相挤掉；同类的还是只算一个", () => {
  const raw = JSON.stringify({ topics: [
    { topic: "工管校招", query: "工商管理 校招 岗位", why: "看", evidence: "现在研三" },
    { topic: "工管春招", query: "工商管理 春招 岗位", why: "看", evidence: "现在研三" },
    { topic: "答辩安排", query: "硕士 答辩 安排", why: "看", evidence: "现在研三" },
  ] });
  assert.deepEqual(parseTopics(raw, ["现在研三"], [], "白云理工大学").map((t) => t.topic), ["工管校招", "答辩安排"]);
});

test("🔭 学校才有的事绑校名：不知道学校就不查；太泛的游戏不查", () => {
  const raw = JSON.stringify({ topics: [{ topic: "答辩安排", query: "硕士 毕业论文 答辩 通知", why: "在写论文", evidence: "在忙毕业论文" }] });
  const got = parseTopics(raw, ["在忙毕业论文"], [], "白云理工大学");
  assert.equal(got[0].query, "白云理工大学 硕士 毕业论文 答辩 通知");
  assert.equal(got[0].mustHave, "白云理工大学");
  assert.deepEqual(parseTopics(raw, ["在忙毕业论文"], [], ""), []);
  const vague = JSON.stringify({ topics: [{ topic: "游戏新作发售", query: "游戏 新作 发售 上线", why: "看", evidence: "喜欢打游戏" }] });
  assert.deepEqual(parseTopics(vague, ["喜欢打游戏"]), []);
  const ad = JSON.stringify({ topics: [{ topic: "论文查重降重", query: "论文查重 降重 规则", why: "看", evidence: "最近群聊常聊：论文查重" }] });
  assert.deepEqual(parseTopics(ad, ["最近群聊常聊：论文查重"]), [], "一搜全是广告");
  const named = JSON.stringify({ topics: [{ topic: "星海对决", query: "星海对决 新版本 更新", why: "看", evidence: "最近群聊常聊：星海对决" }] });
  assert.equal(parseTopics(named, ["最近群聊常聊：星海对决"]).length, 1);
});

const DAY = 86_400_000;
const chat = (n: number, days: number, text: string, group = "读书会") => Array.from({ length: n }, (_, i) => ({ at: NOW - (i % days) * DAY, text: `阿木：${text}${i}`, group }));

test("🔭 群聊话题：够多句、够多天才算反复聊；人名、私事不收", () => {
  const lines = [...chat(12, 4, "今晚星海对决排位"), ...chat(9, 1, "毕业论文好难"), ...chat(3, 3, "考研加油")];
  const raw = (theme: string, kw: string[]) => JSON.stringify({ themes: [{ theme, keywords: kw }] });
  assert.equal(parseThemes(raw("星海对决", ["星海对决"]), lines)[0].days, 4);
  assert.deepEqual(parseThemes(raw("毕业论文", ["毕业论文"]), lines), [], "都挤在一天，不算反复");
  assert.deepEqual(parseThemes(raw("考研", ["考研"]), lines), [], "句数不够");
  assert.deepEqual(parseThemes(raw("阿木", ["星海对决"]), lines, ["阿木"]), [], "人名不收");
  assert.deepEqual(parseThemes(raw("感情问题", ["星海对决"]), lines), [], "私事不收");
  assert.deepEqual(parseThemes("不是 JSON", lines), []);
});

test("🔭 发给模型的片段：去掉说话人、每个群都有份；图片占位不要", () => {
  const got = sampleChatLines([...chat(100, 5, "星海对决排位", "大群"), ...chat(2, 2, "周末论文开题", "小群"), { at: NOW, text: "阿木：[图片]", group: "小群" }]);
  assert.ok(!got.some((l) => l.includes("阿木")), "不带说话人");
  assert.ok(got.some((l) => l.includes("论文开题")), "小群也有份");
  assert.ok(got.length <= 45);
  assert.ok(!got.some((l) => l.includes("[图片]")));
});

test("🔭 群里反复聊的进关注点；不再聊了自己停，又聊起来接着看；他说不用看的不捡回来；原话不落盘", async () => {
  fresh();
  let lines = chat(12, 4, "今晚星海对决排位");
  let themes: object[] = [{ theme: "星海对决", keywords: ["星海对决"] }];
  const asked: string[] = [];
  const judge = async (r: { system: string; user: string }) => {
    asked.push(r.system === THEME_SYSTEM ? "话题" : r.system === TOPIC_PLAN_SYSTEM ? "想" : "挑");
    if (r.system === THEME_SYSTEM) return JSON.stringify({ themes });
    if (r.system === TOPIC_PLAN_SYSTEM) return r.user.includes(themeLine({ theme: "星海对决" })) ? JSON.stringify({ topics: [{ topic: "星海对决", query: "星海对决 新版本", why: "群里常聊", evidence: themeLine({ theme: "星海对决" }) }] }) : JSON.stringify({ topics: [] });
    return '{"picks":[]}';
  };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-theme-")), "n.json");
  resetNoticesForTest(file);
  const { d } = deps({ facts: () => [], interests: () => ["喜欢下棋"], personNames: () => ["阿木"], groupLines: () => lines, judge });
  await noticesTick(d, NOW);
  assert.deepEqual(noticesView().topics.map((t) => t.topic), ["星海对决"]);
  const saved = fs.readFileSync(file, "utf8");
  assert.ok(saved.includes("星海对决") && !saved.includes("排位") && !saved.includes("阿木"), "只存话题，不存原话和人名");

  lines = []; themes = [];
  await noticesTick(d, NOW + 4 * DAY);
  assert.deepEqual(noticesView().topics, [], "不聊了：自己停，控制台也不挂");

  lines = chat(12, 4, "今晚星海对决排位").map((l) => ({ ...l, at: l.at + 9 * DAY }));
  themes = [{ theme: "星海对决", keywords: ["星海对决"] }];
  await noticesTick(d, NOW + 9 * DAY);
  assert.deepEqual(noticesView().topics.map((t) => t.stopped), [false], "又聊起来接着看");

  stopNoticeTopic("星海对决");
  lines = []; themes = [];
  await noticesTick(d, NOW + 14 * DAY);
  lines = chat(12, 4, "今晚星海对决排位").map((l) => ({ ...l, at: l.at + 19 * DAY }));
  themes = [{ theme: "星海对决", keywords: ["星海对决"] }];
  await noticesTick(d, NOW + 19 * DAY);
  assert.equal(noticesView().topics[0].stopped, true, "他说过不用看的不捡回来");
});

test("🔭 绑了校名的关注点：别的学校的不问模型", async () => {
  fresh();
  let judged = 0;
  const t = deps({
    facts: () => ["在读白云理工大学研究生，现在研三"],
    interests: () => ["在忙毕业论文"],
    fetchPage: async () => "",
    judge: async (r) => { if (r.system === TOPIC_PLAN_SYSTEM) return JSON.stringify({ topics: [{ topic: "答辩安排", query: "硕士 答辩 通知", why: "看", evidence: "在忙毕业论文" }] }); judged++; return '{"picks":[1]}'; },
    search: async () => [],
  });
  await noticesTick(t.d, NOW);
  await noticesTick({ ...t.d, search: async () => [{ title: "青山大学硕士答辩通知", url: "https://x.example.com/1", snippet: "", site: "甲", date: "" }] }, NOW + 25 * HOUR);
  assert.equal(judged, 0);
  await noticesTick({ ...t.d, search: async () => [{ title: "白云理工大学硕士答辩通知", url: "https://x.example.com/2", snippet: "", site: "甲", date: "" }] }, NOW + 50 * HOUR);
  assert.equal(judged, 1);
});

test("🏫 普适性：孩子的学校说得出名字才算；只说进了小学不算", () => {
  assert.equal(schoolFromFacts(["孩子在白云第二小学上学"]), "白云第二小学");
  assert.equal(schoolFromFacts(["女儿今年读青山路幼儿园"]), "青山路幼儿园");
  assert.equal(schoolFromFacts(["孩子三个月前进了小学"]), "");
  assert.equal(schoolFromFacts(["有个女儿在上幼儿园"]), "");
  assert.equal(schoolFromFacts(["在白云理工大学读工商管理"]), "白云理工大学");
});

test("🏫 普适性：孩子的学校放宽到公开网站，内网和本机照样不去；大学还是只认 .edu.cn", () => {
  assert.equal(safeSchoolUrl("https://example.com/tzgg"), false, "默认不放宽");
  assert.equal(safeSchoolUrl("https://byxx.example.com/tzgg", true), true);
  for (const bad of ["http://127.0.0.1:18765/x", "http://192.168.1.2/x", "http://localhost/x", "http://nas.local/x", "http://intranet/x", "https://a:b@byxx.example.com/", "file:///C:/x", "http://[::1]/x"]) {
    assert.equal(safeSchoolUrl(bad, true), false, bad);
  }
  assert.equal(isChildSchool("白云第二小学"), true);
  assert.equal(isChildSchool("白云理工大学"), false);
  assert.equal(isOwnSite("<title>白云第二小学 - 首页</title><body>x</body>", "白云第二小学"), true);
  assert.equal(isOwnSite("<title>本地教育资讯</title><body>白云第二小学开学了</body>", "白云第二小学"), false, "转载的不算");
});

test("🏫 普适性：家长要看的通知也算通知；新闻照旧不算", () => {
  assert.equal(looksLikeNotice("关于2026年秋季一年级招生工作的说明"), true);
  assert.equal(looksLikeNotice("国庆节放假时间调整"), true);
  assert.equal(looksLikeNotice("我校举行秋季运动会"), false);
});

test("🏫 普适性：备考不分身份都有关注点；考完的不算；孩子的学校不当毕业论文", () => {
  assert.equal(stageTopics(["在上班，今年在准备考公"], "")[0].topic, "考公安排");
  assert.equal(stageTopics(["去年已经考研上岸"], "").length, 0);
  assert.equal(stageTopics(["喜欢看别人考研的段子"], "").length, 0);
  assert.equal(stageTopics(["今年应届毕业", "孩子在白云第二小学上学"], "白云第二小学").length, 0);
  assert.equal(stageTopics(["现在研三"], "白云理工大学")[0].topic, "毕业论文安排");
});

test("🔭 关注点不许写材料里没有的地方：编的校名不等于知道他在哪", () => {
  const facts = ["儿子在青山第二小学上学"];
  const raw = (query: string) => JSON.stringify({ topics: [{ topic: "入学政策", query, why: "孩子上学", evidence: "儿子在青山第二小学上学" }] });
  assert.equal(parseTopics(raw("南州市小学入学政策"), facts).length, 0, "猜的城市");
  assert.equal(parseTopics(raw("广州小学入学政策"), facts).length, 0, "猜的大城市");
  assert.equal(parseTopics(raw("小学入学政策调整"), facts).length, 1);
  assert.equal(parseTopics(raw("南州市小学入学政策"), ["住在南州市", ...facts]).length, 1, "材料里有就可以");
  assert.equal(guessedPlace("学区划分政策", ""), "", "学区不是地方");
  assert.equal(guessedPlace("一线城市招聘", ""), "");
});

test("🔖 反复收藏的话题当关注点材料：3 条、跨 2 天就算；三天看一次；没接收藏库不看", async () => {
  fresh();
  const day = 86_400_000;
  const favs = [0, 1, 2, 5].map((d, i) => ({ at: NOW - d * day, text: `围棋定式讲解 第${i + 1}集`, group: "B站" }));
  let favAsked = 0, planUser = "";
  const t = deps({
    facts: () => [],
    favLines: async () => { favAsked++; return favs; },
    judge: async (q) => {
      if (q.system.includes("可能关心哪些")) { planUser = q.user; return JSON.stringify({ topics: [{ topic: "围棋比赛", query: "围棋职业联赛 赛程", why: "他反复收藏围棋", evidence: "最近常收藏：围棋" }] }); }
      if (q.system.includes("反复收藏")) return JSON.stringify({ themes: [{ theme: "围棋", keywords: ["围棋"] }, { theme: "做饭", keywords: ["菜谱"] }] });
      return JSON.stringify({ picks: [] });
    },
  });
  await noticesTick(t.d, NOW);
  assert.equal(favAsked, 1);
  assert.match(planUser, /最近常收藏：围棋/);
  assert.doesNotMatch(planUser, /做饭/, "只有关键词数够了的才算");
  assert.deepEqual(noticesView().topics.map((x) => x.topic), ["围棋比赛"]);
  await noticesTick(t.d, NOW + day);
  assert.equal(favAsked, 1, "三天才看一次");
  fresh();
  let asked = 0;
  await noticesTick(deps({ judge: async () => { asked++; return "{}"; } }).d, NOW);
  assert.equal(noticesView().topics.length, 0);
  void asked;
});

test("🏫 高优教务兜底 + 课表正文摘要 + 学校独立气泡池（不被泛话题抢光）", async () => {
  assert.equal(mustPickSchoolNotice("关于2026-2027学年第一学期研究生期末考试工作的通知", "2026年9月起读研"), true);
  assert.equal(mustPickSchoolNotice("关于2026年本科生期末考试安排的通知", "2026年9月起读研"), false);
  assert.equal(
    extractNoticeDetailNote("<html><body><p>请修读学术英语写作与翻译的同学于1月8日参加考试，详见<a href='a.xlsx'>附件1：考场表.xlsx</a>。</p></body></html>", ["学术英语写作与翻译7班", "统计学"]),
    "涉及课表课程：学术英语写作与翻译；关键日期：1月8日；含附件（考场/名单等请点原文查看）",
  );

  fresh();
  let seenPrompt = "";
  const t = deps({
    courses: () => ["学术英语写作与翻译7班", "统计学"],
    judge: async (r) => {
      if (r.system.includes("学校网站")) seenPrompt = r.user;
      return '{"picks":[]}';
    },
    fetchPage: async (u) => {
      if (u.includes("/info/0.htm")) return "<html><body><p>研究生期末考试安排：学术英语写作与翻译将于1月8日开考，见附件考场表.xlsx。</p></body></html>";
      return page(["关于2026-2027学年第一学期研究生期末考试工作的通知"]);
    },
  });
  const baseDeps: NoticeDeps = { ...t.d, fetchPage: async () => page() };
  await noticesTick(baseDeps, NOW);
  await noticesTick(t.d, NOW + 13 * HOUR);
  assert.match(seenPrompt, /今天：2026-05-10/);
  assert.match(seenPrompt, /当前在修课程：学术英语写作与翻译7班、统计学/);
  assert.equal(t.recorded.length, 1);
  assert.equal(t.recorded[0], "关于2026-2027学年第一学期研究生期末考试工作的通知");
  assert.match(t.said[0], /学术英语写作与翻译/);
});

test("📎 学校公告附件自动解析 + 精准课表交叉匹配（不串班、跳过巡考表单）", async () => {
  const detailHtml = `<html><body>
    <a href="/files/exam_schedule.xlsx">附件1 2026年秋学期研究生期末考试日程.xlsx</a>
    <a href="/files/patrol_form.docx">附件2 研究生巡考记录表.docx</a>
    <a href="https://evil.example.com/a.xlsx">外站链接.xlsx</a>
  </body></html>`;
  const atts = extractNoticeAttachments(detailHtml, "https://gs.example.edu.cn/info/1.htm");
  assert.deepEqual(atts.map((a) => a.name), ["附件1 2026年秋学期研究生期末考试日程.xlsx"]);

  const xlsxText = [
    "【Sheet1】",
    "序号\t学院\t班级名称\t课程名称\t任课教师\t上课地点\t考试时间\t考试地点",
    "1\t外语院\t学术英语写作与翻译1班\t学术英语写作与翻译\t林老师\tB204\t1月8日上午9-11点\tA507",
    "2\t外语院\t学术英语写作与翻译7班\t学术英语写作与翻译\t林老师\tB405\t1月8日上午9-11点\tB304",
    "3\t外语院\t学术英语写作与翻译17班\t学术英语写作与翻译\t周老师\tB104\t1月8日上午9-11点\tA504",
    "4\t外语院\t博士研究生国际学术英语A班\t博士研究生国际学术英语\t陈老师\tD111\t1月6日下午2-4点\tA502",
  ].join("\n");
  const hits = matchTimetableInAttachmentText(xlsxText, [
    { course: "学术英语写作与翻译7班", teacher: "林老师", place: "B405" },
    { course: "统计学", teacher: "赵老师" },
  ]);
  assert.equal(hits.length, 1, "只精准命中7班，不串1班/17班/博士班");
  assert.equal(hits[0].when, "1月8日上午9-11点");
  assert.equal(hits[0].place, "B304");
  assert.equal(formatAttachmentHits(hits), "附件命中课表：学术英语写作与翻译7班（1月8日上午9-11点 · B304）");

  fresh();
  const base = deps({ fetchPage: async () => page() });
  await noticesTick(base.d, NOW);
  const t2 = deps({
    timetableEntries: () => [{ course: "学术英语写作与翻译7班", teacher: "林老师", place: "B405" }],
    judge: async () => '{"picks":[]}',
    fetchPage: async (u) => (u.includes("/info/0.htm") ? detailHtml : page(["关于2026-2027学年第一学期研究生期末考试工作的通知"])),
    fetchAttachment: async () => xlsxText,
  });
  await noticesTick(t2.d, NOW + 13 * HOUR);
  assert.match(t2.said[0], /附件命中课表：学术英语写作与翻译7班（1月8日上午9-11点 · B304）/);
});

test("🧹 校名解析去前缀、URL 归一化防变体刷屏、垃圾标题过滤与相似主题去重", async () => {
  const { canonicalNoticeUrl, isLowSignalNoticeHit, sameNoticeTopic } = await import("./notices");

  assert.equal(schoolFromFacts(["2026年9月起在南京中国地质大学读研"]), "中国地质大学");
  assert.equal(schoolFromFacts(["在南京大学读计算机"]), "南京大学");
  assert.equal(schoolFromFacts(["在南京医科大学读临床医学"]), "南京医科大学");

  assert.equal(
    canonicalNoticeUrl("https://bbs.example.com/thread/123?rand=262&utm_source=x#1"),
    canonicalNoticeUrl("https://bbs.example.com:8443/thread/123?rand=777&wpmobileexternal=true#14"),
  );
  assert.equal(
    canonicalNoticeUrl("https://github.com/org/claude-code/blob/eef0ea1234567890/feed.xml"),
    canonicalNoticeUrl("https://github.com/org/claude-code/blob/abcd1234567890ab/feed.xml"),
  );

  assert.equal(isLowSignalNoticeHit({ title: "Changelog", url: "https://example.com/changelog" }), true);
  assert.equal(isLowSignalNoticeHit({ title: "Perplexity", url: "https://example.com/p" }), true);
  assert.equal(isLowSignalNoticeHit({ title: "claude-code/feed.xml at eef0ea123 - <", url: "https://github.com/a/b/blob/eef0ea123456/feed.xml" }), true);
  assert.equal(isLowSignalNoticeHit({ title: "Claude Code 2.1 发布：支持多线程任务编排", url: "https://docs.anthropic.com/changelog/2-1" }), false);

  assert.equal(
    sameNoticeTopic(
      { topic: "Claude Code", query: "Claude Code 新版本更新" },
      { topic: "Claude 更新", query: "Claude Code 新版本" },
    ),
    true,
  );
  assert.equal(
    sameNoticeTopic(
      { topic: "无畏契约赛事", query: "无畏契约 最新赛事 赛程" },
      { topic: "星露谷物语", query: "星露谷物语 新版本更新" },
    ),
    false,
  );
});
