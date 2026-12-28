import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePullLine } from "./localInstall";

test("📦 拉模型的进度：百分比、成功、出错；认不出的行不炸", () => {
  assert.deepEqual(parsePullLine('{"status":"pulling abc","digest":"abc","total":2097152,"completed":1048576}'), { pct: 50, detail: "拉模型 1 / 2 MB" });
  assert.deepEqual(parsePullLine('{"status":"success"}'), { done: true, pct: 100, detail: "模型拉好了" });
  assert.deepEqual(parsePullLine('{"error":"pull model manifest: file does not exist"}'), { error: "pull model manifest: file does not exist" });
  assert.deepEqual(parsePullLine('{"status":"verifying sha256 digest"}'), { detail: "拉模型：verifying sha256 digest" });
  assert.deepEqual(parsePullLine("不是 JSON"), {});
});
