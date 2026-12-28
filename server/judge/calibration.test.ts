import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { _setStateStoreDbForTest, closeStateStore } from "../storage/stateStore";
import {
  _resetJudgeCalibrationCacheForTest,
  listJudgeConfidenceSamples,
  recordJudgeConfidenceSample,
  shouldHesitateFromLogprobs,
  summarizeJudgeCalibration,
} from "./calibration";
import { textOnly } from "./pick";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-calib-"));
_setStateStoreDbForTest(path.join(tmpDir, "state.db"));

after(() => {
  closeStateStore();
  _setStateStoreDbForTest(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("shouldHesitateFromLogprobs: 分歧或低置信度触发迟疑，无分布单独标注", () => {
  const low = { best: "YES", p: { YES: 0.52, NO: 0.48 }, confidence: 0.52, from: "logprobs" as const, mass: 0.99 };
  assert.deepEqual(shouldHesitateFromLogprobs(low, 0.56, "YES"), { hesitate: true, reason: "low_confidence" });

  const disagree = { best: "NO", p: { YES: 0.2, NO: 0.8 }, confidence: 0.8, from: "logprobs" as const, mass: 0.98 };
  assert.deepEqual(shouldHesitateFromLogprobs(disagree, 0.56, "YES"), { hesitate: true, reason: "distribution_disagree" });

  const ok = { best: "YES", p: { YES: 0.88, NO: 0.12 }, confidence: 0.88, from: "logprobs" as const, mass: 0.98 };
  assert.deepEqual(shouldHesitateFromLogprobs(ok, 0.56, "YES"), { hesitate: false, reason: "aligned" });

  assert.deepEqual(shouldHesitateFromLogprobs(textOnly("YES"), 0.56, "YES"), { hesitate: false, reason: "no_distribution" });
});

test("recordJudgeConfidenceSample 持久化到 stateStore 并生成分项汇总", () => {
  _resetJudgeCalibrationCacheForTest();
  recordJudgeConfidenceSample({ tag: "noise", textVerdict: "OK", distBest: "OK", agree: true, confidence: 0.95, mass: 0.99, from: "logprobs", at: 1 });
  recordJudgeConfidenceSample({ tag: "noise", textVerdict: "OK", distBest: "SKIP", agree: false, confidence: 0.53, mass: 0.96, from: "logprobs", at: 2 });
  recordJudgeConfidenceSample({ tag: "addressed", textVerdict: "YES", distBest: "YES", agree: true, confidence: null, mass: 0, from: "text", at: 3 });

  _resetJudgeCalibrationCacheForTest();
  const reloaded = listJudgeConfidenceSamples();
  assert.equal(reloaded.length, 3);

  const summary = summarizeJudgeCalibration(reloaded);
  assert.equal(summary.totalSamples, 3);
  assert.equal(summary.thresholds.todoExtractMinConfidence, 0.56);
  assert.equal(summary.thresholds.intentMaxEvidenceChars, 48);
  assert.equal(summary.thresholds.residueMinConfidence, 0.9);
  const noise = summary.byTag.find((t) => t.tag === "noise");
  assert.ok(noise);
  assert.equal(noise.total, 2);
  assert.equal(noise.agreeRate, 0.5);
  assert.equal(noise.lowConfidenceCount, 1);
});
