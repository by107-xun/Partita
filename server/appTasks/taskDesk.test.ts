import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import {
  extractReferencePathsFromInstruction,
  readDeskReferenceFile,
  loadDeskRevisionReferences,
  classifyDeskRevisionMode,
  buildDeskReworkGoal,
} from "./taskDesk";

test("extractReferencePathsFromInstruction parses quoted and unquoted Windows/POSIX paths", () => {
  const winQuoted = '"C:\\Users\\demo\\Desktop\\模板精简版\\示例汇报.pptx" 用这个做模板和案例优化一下';
  assert.deepEqual(extractReferencePathsFromInstruction(winQuoted), [
    "C:\\Users\\demo\\Desktop\\模板精简版\\示例汇报.pptx",
  ]);

  const winUnquoted = "请参考 D:\\docs\\sample_outline.docx 调整章节节奏";
  assert.deepEqual(extractReferencePathsFromInstruction(winUnquoted), [
    "D:\\docs\\sample_outline.docx",
  ]);

  const posix = "照着 /tmp/example-guide.md 的结构优化";
  assert.deepEqual(extractReferencePathsFromInstruction(posix), ["/tmp/example-guide.md"]);

  assert.deepEqual(extractReferencePathsFromInstruction("把第二段写得更精炼一点"), []);
});

test("readDeskReferenceFile parses local .pptx and .md templates and blocks sensitive paths", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-desk-ref-"));
  try {
    const slideXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>一、背景与问题定义</a:t></a:r></a:p><a:p><a:r><a:t>二、核心案例拆解</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>";
    const pptxBytes = zipSync({ "ppt/slides/slide1.xml": strToU8(slideXml) });
    const pptxPath = path.join(dir, "demo_template.pptx");
    fs.writeFileSync(pptxPath, Buffer.from(pptxBytes));

    const pptxMat = readDeskReferenceFile(pptxPath);
    assert.equal(pptxMat.source, "user_path");
    assert.equal(pptxMat.name, "demo_template.pptx");
    assert.ok(pptxMat.content?.includes("背景与问题定义"));
    assert.ok(pptxMat.content?.includes("核心案例拆解"));
    assert.equal(pptxMat.note, undefined);

    const loaded = loadDeskRevisionReferences(`"${pptxPath}" 用这个做模板和案例优化`, "讲稿优化");
    assert.equal(loaded.length, 1);
    assert.ok(loaded[0].content?.includes("核心案例拆解"));

    const missing = readDeskReferenceFile(path.join(dir, "not_found.pptx"));
    assert.equal(missing.content, undefined);
    assert.ok(missing.note?.includes("找不到"));

    const blocked = readDeskReferenceFile(path.join(dir, ".env"));
    assert.equal(blocked.content, undefined);
    assert.ok(blocked.note?.includes("安全跳过"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("classifyDeskRevisionMode routes template/layout/multi-file reworks to heavy_dsh and keeps minor text edits on light_patch", () => {
  assert.deepEqual(
    classifyDeskRevisionMode("把第三段改得更精炼一点，顺便把 2025 改成 2026", "项目讲稿.docx", ["项目汇报.pptx"]),
    { mode: "light_patch" },
  );

  const tpl = classifyDeskRevisionMode(
    '"C:\\Users\\demo\\Desktop\\模板\\汇报模板.pptx" 用这个做模板和案例优化一下',
    "项目讲稿.docx",
    ["项目汇报.pptx"],
  );
  assert.equal(tpl.mode, "heavy_dsh");
  if (tpl.mode === "heavy_dsh") {
    assert.deepEqual(tpl.refPaths, ["C:\\Users\\demo\\Desktop\\模板\\汇报模板.pptx"]);
  }

  assert.equal(
    classifyDeskRevisionMode("新增 3 页案例对比并换一套蓝白商务配色", "项目汇报.pptx", []).mode,
    "heavy_dsh",
  );

  assert.equal(
    classifyDeskRevisionMode("把 PPT 和讲稿一起按五段结构同步调整一下", "项目讲稿.docx", ["项目汇报.pptx"]).mode,
    "heavy_dsh",
  );

  assert.equal(
    classifyDeskRevisionMode("把封面日期改一下", "终稿.pdf", []).mode,
    "heavy_dsh",
  );
});

test("buildDeskReworkGoal generates safe versioned rework instructions with read-only template refs", () => {
  const goal = buildDeskReworkGoal({
    title: "年度项目汇报",
    folder: "C:\\Tasks\\demo-report",
    baseFile: "项目讲稿.docx",
    siblingFiles: ["项目汇报.pptx"],
    instruction: '"D:\\Templates\\showcase.pptx" 用这个做模板和案例优化',
    refPaths: ["D:\\Templates\\showcase.pptx"],
    sequence: 3,
  });
  assert.match(goal, /项目讲稿·修订-3\.docx/);
  assert.match(goal, /项目汇报\.pptx/);
  assert.match(goal, /D:\\Templates\\showcase\.pptx/);
  assert.match(goal, /严禁修改、移动或删除原文件/);
  assert.match(goal, /严禁篡改主题或编造事实/);
});
