import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createTaskFolder, SOURCES_DIR_NAME, SOURCES_INDEX_NAME } from "./appTasks/folder";
import {
  buildKnowledgeBriefLines,
  collectWorkKnowledge,
  extractWorkKeywords,
  formatWorkKnowledgeForDsh,
  stageWorkKnowledgeIntoFolder,
  WORK_KNOWLEDGE_FILE,
} from "./workKnowledge";

test("🧠📁 帮办知识闭环：关键词提炼、Rana + 本地文件去重过滤、dsh 块格式化与任务文件夹落盘", () => {
  const kws = extractWorkKeywords("帮我整理一份本地 RAG 混合检索与 BM25 重排方案 PPT");
  assert.ok(kws.includes("RAG"));
  assert.ok(kws.includes("BM25"));
  assert.ok(kws.some((k) => k.includes("混合检索")));
  assert.ok(!kws.includes("帮我"));
  assert.ok(!kws.includes("PPT"));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-work-kb-"));
  try {
    const existingReadyPath = path.join(tmp, "已有底稿.docx");
    const refNotePath = path.join(tmp, "RAG实验笔记.md");
    const badExePath = path.join(tmp, "tool.exe");
    const nodeModPath = path.join(tmp, "node_modules", "rag", "readme.md");

    const bundle = collectWorkKnowledge("帮我整理一份 RAG 混合检索调研报告", {
      excludePaths: [existingReadyPath],
      ranaSearch: () => [
        {
          score: 0.88,
          record: {
            itemKey: "v1",
            kind: "video",
            platform: "bilibili",
            title: "本地 RAG 与 BM25 混合检索实战指南",
            author: "工程UP甲",
            url: "https://example.invalid/rag-video",
            summary: "介绍如何用 BM25 召回再配合向量重排提升准确率",
            takeaways: ["先做 BM25 保证专有名词命中", "向量重排阈值设在 0.58 左右减少噪声"],
            topics: ["RAG", "BM25"],
            rawSnippet: "",
            sourceTs: 1798200000000,
            syncedAt: 1798200000000,
            memeScanned: true,
            hits: 1,
            vec: null,
          },
        },
      ],
      fileSearch: () => [
        { path: existingReadyPath, name: "已有底稿.docx", dir: tmp, ext: "docx", mtime: 100, content: { body: "应被 excludePaths 排除" } },
        { path: badExePath, name: "tool.exe", dir: tmp, ext: "exe", mtime: 100, content: null },
        { path: nodeModPath, name: "readme.md", dir: path.dirname(nodeModPath), ext: "md", mtime: 100, content: null },
        { path: refNotePath, name: "RAG实验笔记.md", dir: tmp, ext: "md", mtime: 200, content: { body: "上周测试混合检索参数对比记录" } },
      ],
    });

    assert.equal(bundle.rana.length, 1);
    assert.equal(bundle.files.length, 1, "应排除已放进 ready 的文件、exe 与 node_modules");
    assert.equal(bundle.files[0].name, "RAG实验笔记.md");

    const dshBlock = formatWorkKnowledgeForDsh(bundle);
    assert.match(dshBlock, /Rana 收藏库/);
    assert.match(dshBlock, /本地 RAG 与 BM25 混合检索实战指南/);
    assert.match(dshBlock, /RAG实验笔记\.md/);

    const knowledgeLines = buildKnowledgeBriefLines(bundle);
    const folder = createTaskFolder(tmp, {
      userTodo: "整理 RAG 混合检索调研报告",
      appTask: "整理 RAG 混合检索调研报告",
      where: "微信·技术交流群",
      fromMs: 1798280000000,
      toMs: 1798280000000,
      sources: [{ at: 1798280000000, where: "微信·技术交流群", text: "周五前给一版混合检索调研" }],
      quote: null,
      agentName: "测试助手",
      approvedAt: 1798280000000,
      knowledgeLines,
    });

    const staged = stageWorkKnowledgeIntoFolder(folder, "整理 RAG 混合检索调研报告", bundle);
    assert.ok(staged && fs.existsSync(staged));
    assert.equal(path.basename(staged!), WORK_KNOWLEDGE_FILE);

    const brief = fs.readFileSync(path.join(folder, "任务书.md"), "utf8");
    assert.match(brief, /收藏库与相关参考线索/);
    assert.match(brief, /Rana视频/);

    const idx = fs.readFileSync(path.join(folder, SOURCES_DIR_NAME, SOURCES_INDEX_NAME), "utf8");
    assert.match(idx, /收藏与参考知识\.md/);

    const md = fs.readFileSync(staged!, "utf8");
    assert.match(md, /先做 BM25 保证专有名词命中/);
    assert.match(md, /上周测试混合检索参数对比记录/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
