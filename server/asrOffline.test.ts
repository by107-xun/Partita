import assert from "node:assert/strict";
import { test } from "node:test";
import { textAgreement } from "./asr-offline";

test("★ 一致性：一模一样的两份 = 1，毫不相干 = 0", () => {
  assert.equal(textAgreement("开放时间早上九点至下午五点", "开放时间早上九点至下午五点"), 1);
  assert.equal(textAgreement("开放时间早上九点", "今天天气真不错啊"), 0);
});

test("★★ 只差一两个字的两份，仍然算【很像】—— 识别本身就会抖（开放/开饭）", () => {
  const a = "开放时间早上九点至下午五点";
  const b = "开饭时间早上九点至下午五点";
  assert.ok(textAgreement(a, b) > 0.6, `只差一个字应该还很像，实际 ${textAgreement(a, b)}`);
});

test("★★★ 远场那种「都出字了但说的不是一回事」要能判出来", () => {
  const stream = "对呀都一边儿楼下";
  const offline = "然后这他啊对呀就我们两个";
  assert.ok(textAgreement(stream, offline) < 0.3,
    `这种该判成不确定，实际 ${textAgreement(stream, offline)}`);
});

test("★ 空字符串不许炸，也不许算成「很像」", () => {
  assert.equal(textAgreement("", "开放时间"), 0);
  assert.equal(textAgreement("开放时间", ""), 0);
  assert.equal(textAgreement("", ""), 0);
});

test("★ 太短的句子（不够 3 个字）算 0，不是算 1", () => {
  assert.equal(textAgreement("不要", "不要"), 0);
});
