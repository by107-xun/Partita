import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  _setFeedbackEvalFileForTest,
  captureCorrectionSample,
  readCorrectionStats,
  scrubFeedbackText,
} from "./feedbackCapture";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-feedback-"));
const evalFile = path.join(tmpDir, "user-feedback-cases.jsonl");
_setFeedbackEvalFileForTest(evalFile);

after(() => {
  _setFeedbackEvalFileForTest(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("scrubFeedbackText 脱敏邮箱、链接、路径、手机号、长数字与 @提及", () => {
  const raw = "请联系 @Alice 发到 alice@example.com 或打 13812345678，文件在 C:\\Users\\demo\\report.pdf 链接 https://example.org/a/12345678 单号 98765432";
  const cleaned = scrubFeedbackText(raw);
  assert.ok(!cleaned.includes("alice@example.com"));
  assert.ok(!cleaned.includes("13812345678"));
  assert.ok(!cleaned.includes("report.pdf"));
  assert.ok(!cleaned.includes("https://example.org"));
  assert.ok(!cleaned.includes("98765432"));
  assert.ok(cleaned.includes("[EMAIL]"));
  assert.ok(cleaned.includes("[PHONE]"));
  assert.ok(cleaned.includes("[PATH]"));
  assert.ok(cleaned.includes("[URL]"));
  assert.ok(cleaned.includes("@[USER]"));
});

test("captureCorrectionSample 去重写入并汇总统计", () => {
  const added1 = captureCorrectionSample({
    kind: "todo_false_positive",
    text: "明天帮 demo@example.com 核对数据",
    detail: "记错了",
    origin: "ambient",
    confidence: 0.54,
  });
  const dup = captureCorrectionSample({
    kind: "todo_false_positive",
    text: "明天帮 demo@example.com 核对数据",
    detail: "记错了",
    origin: "ambient",
    confidence: 0.54,
  });
  const added2 = captureCorrectionSample({
    kind: "event_card_not_mine",
    text: "部门例会通知",
  });

  assert.equal(added1, true);
  assert.equal(dup, false);
  assert.equal(added2, true);

  const stats = readCorrectionStats(evalFile);
  assert.equal(stats.total, 2);
  assert.equal(stats.byKind.todo_false_positive, 1);
  assert.equal(stats.byKind.event_card_not_mine, 1);
});
