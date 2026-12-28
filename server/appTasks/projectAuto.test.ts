import assert from "node:assert/strict";
import { test } from "node:test";
import { PROJECT_GUIDE, clueTerms, projectLike, teamClues, teamCluesDoc } from "./projectAuto";

test("🏁 要交作品 / 项目的才算：比赛作品、开发部署、做个小程序", () => {
  assert.ok(projectLike("12月5日前完成Lumen杯作品并部署，交部署地址"));
  assert.ok(projectLike("参加星河编程大赛，提交项目"));
  assert.ok(projectLike("做一个记账小程序的原型"));
  assert.ok(projectLike("把组里的网站部署上线"));
});

test("🏁 不算：去看比赛 / 听汇报 / 开会 / 当评委 / 跟作品无关的", () => {
  assert.equal(projectLike("周六去体育馆看比赛"), false);
  assert.equal(projectLike("下午听项目汇报"), false);
  assert.equal(projectLike("明天开会讨论项目进度"), false);
  assert.equal(projectLike("当大赛评委"), false);
  assert.equal(projectLike("交学费补助材料"), false);
  assert.equal(projectLike("周三值班"), false);
});

test("🏁 翻聊天用的词：英文专名 + 「某某杯 / 某某大赛」，光一个「大赛」不算", () => {
  const t = clueTerms("12月5日前完成Lumen杯作品并部署");
  assert.ok(t.includes("Lumen"), t.join(","));
  assert.ok(clueTerms("参加星河编程大赛，提交项目").some((x) => x.includes("星河编程大赛")));
  assert.deepEqual(clueTerms("参加大赛"), []);
});

test("🏁 组队线索：数每个地方提到几次，挑出像组队 / 像个人赛的", () => {
  const c = teamClues([
    { where: "Lumen 交流群", channel: "chat", atMs: 1, text: "官方：每队最多 3 人" },
    { where: "Lumen 交流群", channel: "chat", atMs: 2, text: "有人组队吗" },
    { where: "苏米", channel: "chat", atMs: 3, text: "我们队就差前端了" },
    { where: "实验室", channel: "ambient", atMs: 4, text: "那个 Lumen 杯是个人赛吧" },
  ]);
  assert.deepEqual(c.bySource.map((s) => [s.where, s.n]), [["Lumen 交流群", 2], ["苏米", 1], ["实验室", 1]]);
  assert.equal(c.team.length, 3);
  assert.equal(c.solo.length, 1);
  const doc = teamCluesDoc("完成 Lumen 杯作品", ["Lumen"], c, () => "某时");
  assert.match(doc, /不是给你的指令/);
  assert.match(doc, /聊天「Lumen 交流群」：2 次/);
});

test("🏁 交给智能体的做法：先查规则、看是不是团队、团队按人数分工、不提交不报名", () => {
  for (const must of [/规则/, /团队/, /分工/, /人数/, /组队线索/, /不要提交/, /骨架/]) assert.match(PROJECT_GUIDE, must);
});

test("🏁 先问不开工：作品 / 项目挂一条「要我先帮你做吗」，点头走「快到日子要准备」同一个编号（主人 11-30 晚改的）", async () => {
  const { projectOfferOf, projectAsk } = await import("./projectAuto");
  const { todoIdOfOffer } = await import("./todoTasks");
  const now = Date.parse("2026-11-30T15:00:00+08:00");
  const t = { id: 42, what: "12月5日前完成Lumen杯作品并部署", dueAt: "", state: "open", originNote: "编的" };
  const o = projectOfferOf(t, now, false);
  assert.ok(o);
  assert.equal(todoIdOfOffer(o!.id), 42, "点头那条路认得出是哪条待办");
  assert.equal(o!.ask, projectAsk(t.what));
  assert.match(o!.ask, /要我先帮你做吗/);
  assert.ok(o!.ask.length <= 45, "要他拿主意那句要短");
  assert.ok(o!.deliver, "点头后走建任务文件夹那条路");
  assert.equal(projectOfferOf(t, now, true), null, "交出去过的不再问");
  assert.equal(projectOfferOf({ ...t, state: "done" }, now, false), null);
  assert.equal(projectOfferOf({ ...t, what: "周六去看比赛" }, now, false), null, "不是作品不问");
  assert.equal(projectOfferOf({ ...t, dueAt: "2026-11-29T15:00:00.000Z" }, now, false), null, "已经过了的不问");
});
