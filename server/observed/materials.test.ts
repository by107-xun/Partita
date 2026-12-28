import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimetableEntry } from "../schedule/logic";
import { type Anchor, rareTextHits, fixTeacherName, type MaterialCard, cardOf, courseHints, courseNamesOf, coursesConflict, findMaterials, judgeMaterial, parseMaterial, pickCandidates } from "./materials";
import type { Segment } from "./segments";

const T = Date.parse("2026-10-20T10:00:00+08:00");
const DAY = 86400_000;
const COURSE: TimetableEntry = { id: "x", course: "天文学导论2班", weekday: 2, start: "18:30", end: "20:10", teacher: "林风", source: "手打", createdAt: 0 };
const seg = (over: Partial<Segment>): Segment => ({ id: "s1", at: T, endAt: T, channel: "chat", label: "小周", doing: "", gist: "小周：发你一份星图资料", people: [{ who: "小周", role: "说话", sure: "确定" }], ref: "r", ...over });
const card = (over: Partial<MaterialCard>): MaterialCard => ({ segId: "s", at: T, channel: "chat", label: "小周", people: [], text: "内容：这份星图资料之前做过", ...over });
const anchor: Anchor = { id: "a", title: "准备天文课汇报", detail: "周二晚上要讲半小时", atMs: T };

test("★★ 录音把老师名字听成同音字，也认得出是哪门课（2026-11-05）", () => {
  assert.deepEqual(courseHints("周二晚上那个临风的课要汇报", [COURSE]), ["「临风」可能是林风老师，天文学导论课"]);
  assert.deepEqual(courseHints("林风今天点名了", [COURSE]), ["林风老师的天文学导论课"]);
  assert.deepEqual(courseHints("天文学导论的作业", [COURSE]), ["天文学导论课"], "课程名去掉班号");
  assert.deepEqual(courseHints("今天吃什么", [COURSE]), []);
});

test("材料卡：原文、前后的话、对上的课都带上；前后的话不重复", () => {
  const lines = ["小周 发来文件：星图资料.xlsx", "小周：之前给天文社做的"];
  const c = cardOf(seg({}), lines, ["我（主人自己）：选的哪个题目", ...lines], [COURSE]);
  assert.match(c.text, /来自微信「小周」/);
  assert.match(c.text, /星图资料\.xlsx/);
  assert.match(c.text, /前后在说：我（主人自己）：选的哪个题目$/m);
  assert.equal(c.text.match(/之前给天文社做的/g)?.length, 1);
  assert.deepEqual(c.people, ["小周"]);
  assert.match(cardOf(seg({ gist: "林风的课" }), [], [], [COURSE]).text, /可能相关的课：林风老师的天文学导论课/);
});

test("★★ 挑候选：人对不上也能进，只是少加点分；太远的不要", () => {
  const close = card({ segId: "near" }), far = card({ segId: "far", at: T + 20 * DAY });
  const noPerson = card({ segId: "noPerson", people: ["别人"] });
  const sim = (c: MaterialCard) => (c.segId === "noPerson" ? 0.6 : 0.5);
  const got = pickCandidates({ ...anchor, people: ["小周"] }, [close, far, noPerson], sim).map((c) => c.segId);
  assert.deepEqual(got, ["noPerson", "near"], "向量够像，人对不上照样排前面");
  const a = { ...anchor, people: ["小周"], atMs: T + 4 * DAY };
  const bonus = pickCandidates(a, [card({ segId: "他", people: ["小周"] }), card({ segId: "别人", people: ["老王"] })], () => 0.5).map((c) => c.segId);
  assert.deepEqual(bonus, ["他", "别人"], "人对得上加分");
  assert.equal(pickCandidates(anchor, [close, noPerson], () => null, 1).length, 1, "最多留几段");
});

test("★★ 模型说有关要抄得出原话；说没关系、坏回答都不算", () => {
  const c = card({});
  const raw = (o: unknown) => JSON.stringify(o);
  assert.deepEqual(parseMaterial(raw({ role: "direct", use: "当底稿", quote: "这份星图资料之前做过" }), c), { segId: "s", role: "direct", use: "当底稿", quote: "这份星图资料之前做过" });
  assert.equal(parseMaterial(raw({ role: "direct", use: "当底稿", quote: "编出来的一句话" }), c), null);
  assert.equal(parseMaterial(raw({ role: "no", use: "", quote: "" }), c), null);
  assert.equal(parseMaterial("不是 JSON", c), null);
});

test("一段一段问：出错的单独记，不算没关系", async () => {
  const cards = [card({ segId: "a" }), card({ segId: "b" }), card({ segId: "c" })];
  let n = 0;
  const { attached, failed } = await judgeMaterial(anchor, cards, async () => {
    n++;
    if (n === 2) throw new Error("连不上");
    return JSON.stringify({ role: "background", use: "", quote: "星图资料" });
  });
  assert.equal(attached.length, 2);
  assert.equal(failed, 1);
});

test("★★ 候选按来源分名额：录音再多，文件和截图也进得来（2026-11-05）", () => {
  const recs = Array.from({ length: 20 }, (_, i) => card({ segId: `r${i}`, channel: "recording" }));
  const shot = card({ segId: "shot", channel: "phone" }), file = card({ segId: "file", channel: "chat" });
  const got = pickCandidates(anchor, [...recs, shot, file], (c) => (c.channel === "recording" ? 0.9 : 0.1)).map((c) => c.segId);
  assert.ok(got.includes("shot") && got.includes("file"), "分数低也有位置");
  assert.equal(got.length, 15, "名额没用完的让给别的");
});

test("★★ 找几轮：隔一层才连得上的，靠上一轮的线索找到（2026-11-05）", async () => {
  const shot = card({ segId: "shot", channel: "phone", text: "内容：汇报题目是星图的历史" });
  const file = card({ segId: "file", channel: "chat", text: "内容：星图资料汇总.xlsx" });
  const noise = card({ segId: "noise", channel: "chat", text: "内容：今天吃什么" });
  const seenDetails: string[] = [];
  const vecs: Record<string, number[]> = { shot: [1, 0], file: [0, 1], noise: [0, 0] };
  const { attached, asked } = await findMaterials({ ...anchor, title: "林风的课要汇报" }, [shot, file, noise], {
    embed: async (t) => new Float32Array(t.includes("星图") ? [0, 1] : [1, 0]),
    vecOf: (id) => new Float32Array(vecs[id] ?? [0, 0]),
    dot: (a, b) => a[0] * b[0] + a[1] * b[1],
    entries: [COURSE],
    judge: async (req) => {
      seenDetails.push(req.user);
      if (req.user.includes("今天吃什么")) return JSON.stringify({ role: "no", use: "", quote: "" });
      const quote = req.user.includes("星图的历史") ? "汇报题目是星图的历史" : "星图资料汇总.xlsx";
      return JSON.stringify({ role: "direct", use: "当材料", quote });
    },
  });
  assert.deepEqual(attached.map((x) => x.segId).sort(), ["file", "shot"]);
  assert.equal(asked, 3);
  assert.match(seenDetails[0], /可能相关的课：林风老师的天文学导论课/, "这件事自己提到的老师也认");
});

test("字面路线：只认少见的说法，到处都有的词不算；同题目的文件一定送去判（2026-11-05）", () => {
  const c = (segId: string, text: string): MaterialCard => ({ segId, at: 1, channel: "chat", label: "", people: [], text });
  const noise = Array.from({ length: 40 }, (_, i) => c(`n${i}`, `大家这周都在准备小组汇报，第${i}个`));
  const file = c("file", "小周 发来文件：银河系恒星演化的观测综述.xlsx");
  const hit = rareTextHits("汇报题目：银河系恒星演化的观测综述。小组汇报", [...noise, file]);
  assert.deepEqual(hit.map((x) => x.segId), ["file"]);
  assert.deepEqual(rareTextHits("小组汇报", noise), [], "人人都说的词对不出什么");
  assert.deepEqual(rareTextHits("abc", [file]), []);
});

test("标题里听错的老师名按读音换回课表上的，只换「某某课」", () => {
  const entries = [{ id: "1", course: "天文1班", weekday: 2, start: "18:30", end: "20:10", teacher: "张华", source: "截图", createdAt: 1 }] as never;
  assert.equal(fixTeacherName("周二晚章花课小组汇报", entries), "周二晚张华课小组汇报");
  assert.equal(fixTeacherName("找章花借书", entries), "找章花借书");
  assert.equal(fixTeacherName("周二晚张华课小组汇报", entries), "周二晚张华课小组汇报");
});

test("★★ 课表按星期时段认课、兼容「与/和」、群名参与识课，并硬拦截串课材料", async () => {
  const courseA: TimetableEntry = { id: "a", course: "天文与观测1班", weekday: 2, start: "18:30", end: "20:10", teacher: "林风", source: "截图", createdAt: 0 };
  const courseB: TimetableEntry = { id: "b", course: "行星地质评估1班", weekday: 4, start: "13:30", end: "15:10", teacher: "周明", source: "截图", createdAt: 0 };
  const entries = [courseA, courseB];

  assert.deepEqual(courseNamesOf("周二晚的课要做小组汇报", entries), ["天文与观测"]);
  assert.deepEqual(courseNamesOf("天文和观测的终稿文件", entries), ["天文与观测"], "「和/与」连接词兼容");
  assert.equal(coursesConflict(["天文与观测"], ["行星地质评估"]), true);
  assert.equal(coursesConflict(["天文与观测"], ["天文与观测"]), false);
  assert.equal(coursesConflict(["天文与观测"], []), false);

  const otherCourseCard = cardOf(seg({ id: "other", label: "行星地质评估小组作业", gist: "发来文件：汇报分工PPT.pptx" }), ["发来文件：汇报分工PPT.pptx"], [], entries);
  assert.match(otherCourseCard.text, /行星地质评估课/);
  const sameCourseCard = cardOf(seg({ id: "same", label: "天文小组", gist: "发来文件：天文和观测汇报.pptx" }), ["发来文件：天文和观测汇报.pptx"], [], entries);
  const neutralCard = cardOf(seg({ id: "neutral", label: "小周", gist: "发来文件：星图数据.xlsx" }), ["发来文件：星图数据.xlsx"], [], entries);

  const judgedIds: string[] = [];
  const r = await findMaterials({ id: "a", title: "周二晚临风课小组汇报", detail: "周二晚要汇报半小时", atMs: T }, [otherCourseCard, sameCourseCard, neutralCard], {
    embed: async () => new Float32Array([1, 0]),
    vecOf: () => new Float32Array([1, 0]),
    dot: (x, y) => x[0] * y[0] + x[1] * y[1],
    entries,
    rounds: 1,
    judge: async (req) => {
      if (req.user.includes("行星地质评估")) judgedIds.push("other");
      if (req.user.includes("天文和观测汇报")) judgedIds.push("same");
      if (req.user.includes("星图数据")) judgedIds.push("neutral");
      return JSON.stringify({ role: "no", use: "", quote: "" });
    },
  });
  assert.equal(r.asked, 2);
  assert.equal(judgedIds.includes("other"), false, "另一门课的群聊材料绝不送模型也不被误挂");
  assert.ok(judgedIds.includes("same") && judgedIds.includes("neutral"));
});
