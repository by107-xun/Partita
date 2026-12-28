import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileRow } from "./fileIndex";
import { detectCreationTask, rankTemplateCandidates, templateReferenceBlock } from "./fileTemplates";

const NOW = Date.parse("2026-12-11T10:30:00+08:00");

function makeRow(over: Partial<FileRow> & { name: string; path: string; ext: string }): FileRow {
  return {
    id: Math.floor(Math.random() * 10000),
    dir: "D:\\Work",
    size: 20480,
    mtime: NOW - 5 * 86_400_000,
    source: "文档",
    openedAt: null,
    content: { kind: "doc", body: "一、背景与目标 二、核心方法 三、结论", note: "", via: "local", readAt: NOW },
    nameHits: 1,
    ...over,
  };
}

test("📑 detectCreationTask：准确识别文档/PPT/表格创作需求与目标后缀，忽略普通查询/开关指令", () => {
  const ppt = detectCreationTask("帮我做一份季度项目汇报PPT，照我上次那个格式");
  assert.equal(ppt.isCreation, true);
  assert.equal(ppt.explicitTemplateHint, true);
  assert.ok(ppt.preferredExts.includes("pptx"));
  assert.ok(ppt.keywords.includes("汇报"));

  const report = detectCreationTask("起草一份实验报告，把今天的数据整理进去");
  assert.equal(report.isCreation, true);
  assert.ok(report.preferredExts.includes("docx"));
  assert.ok(report.keywords.includes("实验报告"));

  const nonCreation = detectCreationTask("帮我查一下今天下午几点下雨");
  assert.equal(nonCreation.isCreation, false);
});

test("📑 rankTemplateCandidates + templateReferenceBlock：优先挑出同后缀+同主题成品，过滤临时与备份文件，严守隐私闸", () => {
  const rows: FileRow[] = [
    makeRow({ name: "~$汇报模板.pptx", path: "D:\\Work\\~$汇报模板.pptx", ext: "pptx" }),
    makeRow({ name: "101200-旧汇报.pptx", path: "C:\\Users\\me\\Documents\\soul-link-备份\\2026-12-01\\101200-旧汇报.pptx", ext: "pptx" }),
    makeRow({ name: "2026上季度项目汇报模板.pptx", path: "D:\\Work\\2026上季度项目汇报模板.pptx", ext: "pptx", mtime: NOW - 10 * 86_400_000 }),
    makeRow({ name: "季度汇报提纲.docx", path: "D:\\Work\\季度汇报提纲.docx", ext: "docx", mtime: NOW - 20 * 86_400_000 }),
    makeRow({ name: "无关电影.mp4", path: "D:\\Videos\\无关电影.mp4", ext: "mp4" }),
  ];

  const spec = detectCreationTask("帮我做一份新季度项目汇报PPT");
  const ranked = rankTemplateCandidates(rows, spec, NOW, 3);
  assert.equal(ranked.length, 2, "临时文件、备份文件、视频文件都必须过滤掉");
  assert.equal(ranked[0].name, "2026上季度项目汇报模板.pptx", "同后缀+命中主题+带模板词排第一");

  const block = templateReferenceBlock("帮我做一份新季度项目汇报PPT", {
    search: () => rows,
    privacy: false,
    ready: true,
    now: NOW,
  });
  assert.match(block, /可供参考的历史同类成品 \/ 模板/);
  assert.match(block, /2026上季度项目汇报模板\.pptx/);
  assert.match(block, /严禁照抄旧文件里的过时信息/);

  assert.equal(
    templateReferenceBlock("帮我做一份新季度项目汇报PPT", { search: () => rows, privacy: true, ready: true, now: NOW }),
    "",
  );
});
