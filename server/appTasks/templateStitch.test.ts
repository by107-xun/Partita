import assert from "node:assert/strict";
import test from "node:test";
import {
  extractPageMarker,
  matchTemplatePacksForTask,
  parseTemplatePageShot,
  stitchTemplatePacks,
  type TemplateShotInput,
} from "./templateStitch";
import { todoTaskInput } from "./todoTasks";

const BASE = Date.parse("2026-12-15T14:00:00+08:00");

test("extractPageMarker 兼容多种页码格式并拦截日期与分数", () => {
  assert.deepEqual(extractPageMarker("第 3 页 / 共 12 页"), { num: 3, total: 12 });
  assert.deepEqual(extractPageMarker("年度汇报模板.pptx\nP2/8\n一、研究背景"), { num: 2, total: 8 });
  assert.deepEqual(extractPageMarker("中期答辩PPT  Page 5 of 10"), { num: 5, total: 10 });
  assert.deepEqual(extractPageMarker("正文摘要\n4/12"), { num: 4, total: 12 });
  assert.deepEqual(extractPageMarker("第 6 页"), { num: 6, total: null });
  assert.equal(extractPageMarker("2026年12/15 截止提交"), null);
  assert.equal(extractPageMarker("本次实验得分 9/10 非常优秀"), null);
  assert.equal(extractPageMarker("12/31 放假通知"), null);
});

test("parseTemplatePageShot 严格拦截私密截图、微信聊天截图与快递回执", () => {
  const localOnlyShot: TemplateShotInput = {
    channel: "phone",
    fromMs: BASE,
    localOnly: true,
    statement: "截图：内部PPT模板。图上的字：「项目模板.pptx\n1/6\n一、总体方案」",
  };
  assert.equal(parseTemplatePageShot(localOnlyShot), null);

  const sensitiveShot: TemplateShotInput = {
    channel: "phone",
    fromMs: BASE,
    statement: "截图：证件照片（像是私密内容，图上的字没存）",
  };
  assert.equal(parseTemplatePageShot(sensitiveShot), null);

  const chatShot: TemplateShotInput = {
    channel: "phone",
    fromMs: BASE,
    statement: "截图：微信群聊界面。图上的字：「组会群(12)\n1/5\n明天交PPT模板」",
  };
  assert.equal(parseTemplatePageShot(chatShot), null);

  const receiptShot: TemplateShotInput = {
    channel: "phone",
    fromMs: BASE,
    statement: "截图：快递单详情。图上的字：「取件码 3-2-104\n1/2\n已送达驿站」",
  };
  assert.equal(parseTemplatePageShot(receiptShot), null);
});

test("stitchTemplatePacks 支持跨页乱序、首页带标题内页无标题、重复页去重与缺页透明提示", () => {
  const shots: TemplateShotInput[] = [
    {
      id: 1,
      channel: "phone",
      fromMs: BASE,
      statement: "截图：PPT 封面页。图上的字：「开题答辩汇报模板.pptx\n1/5\n封面：题目 / 汇报人 / 日期」",
    },
    {
      id: 2,
      channel: "phone",
      fromMs: BASE + 30_000,
      statement: "截图：幻灯片目录页。图上的字：「2/5\n目录\n一、研究背景\n二、实验设计\n三、进度计划」",
    },
    {
      id: 3,
      channel: "phone",
      fromMs: BASE + 40_000,
      statement: "截图：幻灯片目录页。图上的字：「2/5\n目录」",
    },
    {
      id: 4,
      channel: "phone",
      fromMs: BASE + 90_000,
      statement: "截图：PPT 致谢页。图上的字：「5/5\n致谢与参考文献\n敬请各位专家指正」",
    },
    {
      id: 5,
      channel: "phone",
      fromMs: BASE + 150_000,
      statement: "截图：PPT 正文页。图上的字：「3/5\n一、研究背景与核心问题\n1. 行业现状\n2. 关键瓶颈」",
    },
  ];

  const packs = stitchTemplatePacks(shots, { now: BASE + 300_000 });
  assert.equal(packs.length, 1);
  const pack = packs[0];
  assert.equal(pack.title, "开题答辩汇报模板");
  assert.equal(pack.pageCount, 4);
  assert.equal(pack.expectedTotal, 5);
  assert.deepEqual(pack.missingPages, [4]);
  assert.deepEqual(pack.pages.map((p) => p.pageNum), [1, 2, 3, 5]);
  assert.match(pack.pages[1].body, /实验设计/);
  assert.match(pack.markdown, /缺失页码：第 4 页/);
  assert.match(pack.markdown, /## 第 1 页[\s\S]*## 第 2 页[\s\S]*## 第 3 页[\s\S]*## 第 5 页/);
});

test("stitchTemplatePacks 同文档标题隔数小时分批截屏仍能归入同一套模板包", () => {
  const shots: TemplateShotInput[] = [
    {
      id: 10,
      channel: "phone",
      fromMs: BASE,
      statement: "截图：Word 文档模板。图上的字：「结题验收报告模板.docx\n第 1 页 共 3 页\n一、项目概况与目标」",
    },
    {
      id: 11,
      channel: "phone",
      fromMs: BASE + 4 * 3_600_000,
      statement: "截图：Word 文档模板。图上的字：「结题验收报告模板.docx\n第 2 页 共 3 页\n二、关键指标完成情况」",
    },
    {
      id: 12,
      channel: "phone",
      fromMs: BASE + 4 * 3_600_000 + 60_000,
      statement: "截图：Word 文档模板。图上的字：「结题验收报告模板.docx\n第 3 页 共 3 页\n三、经费使用与签字栏」",
    },
  ];
  const packs = stitchTemplatePacks(shots, { now: BASE + 5 * 3_600_000 });
  assert.equal(packs.length, 1);
  assert.equal(packs[0].pageCount, 3);
  assert.deepEqual(packs[0].missingPages, []);
});

test("matchTemplatePacksForTask 与 todoTaskInput 自动将多页模板拼合注入任务素材", () => {
  const shots: TemplateShotInput[] = [
    {
      id: 21,
      channel: "phone",
      fromMs: BASE,
      statement: "截图：PPT 模板。图上的字：「课程期末汇报模板.pptx\n1/2\n封面：课题名称与小组成员」",
    },
    {
      id: 22,
      channel: "phone",
      fromMs: BASE + 20_000,
      statement: "截图：PPT 模板。图上的字：「2/2\n一、文献综述\n二、方法与结果」",
    },
  ];
  const packs = stitchTemplatePacks(shots, { now: BASE + 120_000 });
  const matched = matchTemplatePacksForTask("准备下周三课程期末汇报PPT", packs, { now: BASE + 120_000 });
  assert.equal(matched.length, 1);

  const unrelated = matchTemplatePacksForTask("去楼下取快递", packs, { now: BASE + 120_000 });
  assert.equal(unrelated.length, 0);

  const input = todoTaskInput(
    { id: 88, what: "准备下周三课程期末汇报PPT", dueAt: "", state: "open" },
    "主动筹备",
    BASE + 120_000,
    { templatePacks: matched },
  );
  assert.ok(input.raws?.some((r) => r.name === "多页模板拼合.md" && r.text.includes("课程期末汇报模板")));
  assert.match(input.guide ?? "", /多页模板截图/);
});
