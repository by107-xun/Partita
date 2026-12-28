import assert from "node:assert/strict";
import { test } from "node:test";
import { findMaterial, findSession, sessionBriefText, sessionContextText, timeWindow, todoLinkLine, todoMatch } from "./link";
import { autoCourse, courseFromTodo, maybeCourse, sameSlot } from "./course";
import type { SessionRecord } from "./store";

const NOW = Date.parse("2026-10-30T20:00:00+08:00");
const H = 3600_000, D = 86_400_000;
const astro: SessionRecord = {
  id: "202610281400-class", kind: "上课", fromMs: NOW - 2 * D - 6 * H, toMs: NOW - 2 * D - 4.5 * H, chars: 9000, status: "好了", createdAt: 0,
  summary: {
    topic: "恒星的演化和赫罗图", outline: ["恒星按质量走不同的演化路线", "赫罗图横轴是温度纵轴是光度", "主序星占了恒星的大部分"],
    maybe: [{ what: "每单元结束各组上台展示", quote: "每学完一个单元各组都要上来展示一下", atMs: NOW - 2 * D - 5 * H }], dropped: [],
  },
};
const club: SessionRecord = {
  id: "202610291000-meeting", kind: "开会", fromMs: NOW - D - 10 * H, toMs: NOW - D - 9 * H, chars: 4000, status: "好了", createdAt: 0,
  summary: { topic: "社团迎新活动分工", outline: ["迎新摊位定在周六上午", "海报下周一前做好"], maybe: [{ what: "海报下周一前做好", quote: "海报的话下周一之前要做好交上来", atMs: NOW - D - 9.5 * H }], dropped: [] },
};
const all = [astro, club];

test("📚🔗 时间说法 → 哪段时间结束的场次", () => {
  assert.deepEqual(timeWindow("刚才那节课讲了啥", NOW), { from: NOW - 3 * H, to: NOW });
  const y = timeWindow("昨天的会", NOW)!;
  assert.ok(club.toMs >= y.from && club.toMs < y.to);
  assert.equal(timeWindow("帮我做个PPT", NOW), null);
});

test("📚🔗 他说要做汇报 PPT（没说哪场）→ 一周内有「强的可能的事」的那一场", () => {
  assert.equal(findSession("帮我做个上台展示用的PPT", all, NOW)?.id, astro.id);
  assert.equal(findSession("昨天开会说了什么", all, NOW)?.id, club.id);
  assert.equal(findSession("前天那节课讲的赫罗图再给我说说", all, NOW)?.id, astro.id);
  assert.equal(findSession("今天天气怎么样", all, NOW), null, "没提到课 / 会 / 汇报，不翻");
  assert.equal(findSession("今天那节课讲了啥", all, NOW), null, "今天没有课：说了时间对不上就不要");
  assert.equal(findSession("帮我做个PPT", [{ ...astro, blocked: true }], NOW), null, "隐私闸拦下的不出这台机器");
});

test("📚🔗 对话那块 / 任务书那段：带提纲、可能的事（原话）、全文在哪；说明是别人讲的", () => {
  const c = sessionContextText({ sessions: [astro], course: "", heard: [] });
  assert.match(c, /是别人讲的，不是他说的/);
  assert.match(c, /讲的是「恒星的演化和赫罗图」/);
  assert.match(c, /「每单元结束各组上台展示」（原话：「每学完一个单元各组都要上来展示一下」/);
  const b = sessionBriefText({ sessions: [astro], course: "", heard: [] }, (id) => `D:/x/session-texts/${id}.txt`);
  assert.ok(b.includes("全文（") && b.includes("- 10/28 课：D:/x/session-texts/202610281400-class.txt"), b);
  assert.match(b, /没讲到的别编进去/);
  assert.equal(sessionContextText(null), "");
});

test("📚🔗 新待办跟某一场的可能的事对得上 → 那一句；对不上不说", () => {
  const hit = todoMatch("周五轮到我们组上台展示", all, NOW);
  assert.equal(hit?.s.id, astro.id);
  assert.equal(todoLinkLine(hit!), "这件事跟 10/28 那节课上提到的「每单元结束各组上台展示」对得上 —— 那节课的总结和全文都留着，要做稿子 / PPT 跟我说一声。");
  assert.equal(todoMatch("周一前把海报交上来", all, NOW)?.s.id, club.id);
  assert.equal(todoMatch("明天去取快递", all, NOW), null);
});

const tue = Date.parse("2026-10-27T14:00:00+08:00"), thu = Date.parse("2026-10-29T09:00:00+08:00");
const sess = (id: string, fromMs: number, o: Partial<SessionRecord> = {}): SessionRecord => ({ id, kind: "上课", fromMs, toMs: fromMs + 90 * 60_000, chars: 5000, status: "好了", createdAt: 0, summary: { topic: "", outline: [], maybe: [], dropped: [] }, ...o });

test("🏷 同一时段（同一种、同星期几、开始差不到 40 分钟）沿用他起的名；课表待办在点上就拿它的说法", () => {
  assert.equal(sameSlot({ kind: "上课", fromMs: tue }, { kind: "上课", fromMs: tue + 7 * D + 25 * 60_000 }), true);
  assert.equal(sameSlot({ kind: "上课", fromMs: tue }, { kind: "上课", fromMs: tue + 7 * D + 60 * 60_000 }), false, "差一小时：另一节");
  assert.equal(sameSlot({ kind: "上课", fromMs: tue }, { kind: "开会", fromMs: tue + 7 * D }), false, "课和会不混");
  const named = sess("a", tue, { course: "天文", courseFrom: "他起的" });
  assert.deepEqual(autoCourse({ kind: "上课", fromMs: tue + 7 * D + 10 * 60_000 }, [named], []), { course: "天文", from: "同一时段" });
  assert.deepEqual(autoCourse({ kind: "上课", fromMs: thu }, [named], [{ what: "周四上午第一节上数据库", dueAt: new Date(thu + 5 * 60_000).toISOString() }]), { course: "数据库", from: "课表" });
  assert.equal(autoCourse({ kind: "上课", fromMs: thu }, [named], []), null, "都没有：等他起名");
  assert.equal(courseFromTodo("明天下午2点去上数据结构课"), "数据结构");
});

test("🏷 主人问的那个场景：天文课上同学说「数据库那门课要汇报」→ 记在天文课下面，但算数据库的；问数据库的汇报时两边都拿到", () => {
  const astroClass = sess("202610271400-class", tue, { course: "天文", courseFrom: "他起的", summary: { topic: "恒星演化", outline: ["恒星按质量演化"], dropped: [],
    maybe: [{ what: "数据库课下周分组汇报", quote: "听说数据库那门课下周也要分组上去汇报", atMs: tue + 30 * 60_000 }] } });
  const db1 = sess("202610291000-class", thu, { course: "数据库", courseFrom: "他起的", summary: { topic: "关系模型", outline: ["关系就是一张二维表", "主键唯一标识一行"], maybe: [], dropped: [] } });
  const db0 = sess("202610221000-class", thu - 7 * D, { course: "数据库", courseFrom: "同一时段", summary: { topic: "数据库概论", outline: ["数据库系统由数据库和管理系统组成"], maybe: [], dropped: [] } });
  const all = [astroClass, db1, db0];
  const NOW2 = thu + 10 * H;
  assert.equal(maybeCourse(astroClass.summary!.maybe[0], astroClass, ["天文", "数据库"]), "数据库");
  const f = findMaterial("帮我准备数据库的汇报", all, NOW2)!;
  assert.equal(f.course, "数据库");
  assert.deepEqual(f.sessions.map((x) => x.id), [db1.id, db0.id], "数据库那门课最近几场，新的在前");
  assert.deepEqual(f.heard.map((h) => h.s.id), [astroClass.id], "在天文课上听到的那件也带上");
  const c = sessionContextText(f, ["天文", "数据库"]);
  assert.match(c, /「数据库」最近 2 场/);
  assert.ok(c.includes("在别的课 / 会上听到的、说的是「数据库」的事：\n- 10/27 「天文」课上：「数据库课下周分组汇报」"), c);
  const b = sessionBriefText(f, (id) => `X/${id}.txt`, ["天文", "数据库"]);
  assert.ok(b.includes("X/202610271400-class.txt"), "听到那件事的那节课的全文也给（要看前后怎么说的）");
  const hit = todoMatch("下周数据库分组汇报", all, NOW2)!;
  assert.match(todoLinkLine(hit, ["天文", "数据库"]), /天文」课上听到的「数据库课下周分组汇报」对得上（说的是「数据库」那门课）/);
});
