import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setContinuityFileForTest,
  addContinuityRevisionNote,
  formatContinuityMobilePush,
  listContinuityCards,
  parseMobileRevisionCommand,
  registerContinuityCard,
  resolveContinuityCard,
} from "./workContinuity";

test("🔄📱 跨端任务接力：登记草稿 → 手机语音改稿批注持久化 → 归档收口", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cont-"));
  const file = path.join(dir, "work-continuity.json");
  _setContinuityFileForTest(file);
  try {
    const parsed = parseMobileRevisionCommand("继续改稿：把第三段数据结论改精简一点");
    assert.ok(parsed);
    assert.equal(parsed.instruction, "把第三段数据结论改精简一点");
    assert.equal(parseMobileRevisionCommand("今天吃啥"), null);

    const card = registerContinuityCard({
      title: "应用统计课程汇报大纲",
      stageLabel: "初稿已生成",
      draftSnippet: "包含引言、回归结果与灵敏度分析三部分",
      workspace: "D:\\Study\\Stat",
    });
    assert.match(formatContinuityMobilePush(card), /继续改稿/);

    const rev = addContinuityRevisionNote({
      instruction: parsed.instruction,
      fromDevice: "phone",
      supervisedRuns: [],
    });
    assert.equal(rev.ok, true);
    assert.equal(rev.card?.notes.length, 1);
    assert.equal(rev.card?.status, "revised");

    _setContinuityFileForTest(file);
    const loaded = listContinuityCards({ privacy: false, supervisedRuns: [] });
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].notes[0].instruction, "把第三段数据结论改精简一点");

    assert.equal(resolveContinuityCard(card.id), true);
    assert.equal(listContinuityCards({ privacy: false, supervisedRuns: [] }).length, 0);
  } finally {
    _setContinuityFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
