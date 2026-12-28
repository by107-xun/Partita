import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { shouldAcceptBargeInFrame } from "../conn/voiceIn";
import { extractMeaningfulOcrText, ocrDataUrlLocal } from "../ocrLocal";
import { clearAgentCooldown, cooldownOf } from "../appTasks/fallback";
import { getCliHandsHealth, setCliHandCooldown } from "../hands";
import { defaultUvxCommand } from "../mcp/McpRegistry";

test("shouldAcceptBargeInFrame blocks cough/keyboard/page-flip via Silero VAD + ZCR while allowing speech", () => {
  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.032, thr: 0.015, zcr: 0.14, thinkingOnly: false, elapsedSincePlayMs: 1200, vadSpeech: true,
  }), true);

  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.065, thr: 0.015, zcr: 0.18, thinkingOnly: false, elapsedSincePlayMs: 1500, vadSpeech: false,
  }), false);

  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.05, thr: 0.015, zcr: 0.56, thinkingOnly: false, elapsedSincePlayMs: 1500, vadSpeech: true,
  }), false);

  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.08, thr: 0.015, zcr: 0.12, thinkingOnly: false, elapsedSincePlayMs: 500, vadSpeech: true,
  }), false);

  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.028, thr: 0.011, zcr: 0.12, thinkingOnly: true, elapsedSincePlayMs: 1500, vadSpeech: true,
  }), false);

  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.19, thr: 0.02, zcr: 0.21, thinkingOnly: false, elapsedSincePlayMs: 1500, vadSpeech: false,
  }), true);

  assert.equal(shouldAcceptBargeInFrame({
    rms: 0.035, thr: 0.015, zcr: 0.16, thinkingOnly: false, elapsedSincePlayMs: 1500, vadSpeech: null,
  }), true);
});

test("extractMeaningfulOcrText and ocrDataUrlLocal handle invalid/short inputs safely", async () => {
  const cleaned = extractMeaningfulOcrText("  第一行   测试 \r\n\r\n  Hello World  ");
  assert.equal(cleaned.lines.length, 2);
  assert.equal(cleaned.text, "第一行 测试\nHello World");
  assert.equal(cleaned.charCount, "第一行测试HelloWorld".length);

  const bad = await ocrDataUrlLocal("data:image/jpeg;base64,AA==");
  assert.equal(bad.ok, false);
  assert.equal(bad.text, "");
});

test("setCliHandCooldown syncs cooldown state with getCliHandsHealth and clears cleanly", async () => {
  setCliHandCooldown("claude", { cooldown: true, reason: "测试无额度" });
  try {
    const cd = cooldownOf("hand:claude");
    assert.ok(cd, "hand:claude should enter active cooldown");
    assert.equal(cd.reason, "测试无额度");

    const health = await getCliHandsHealth({ force: true, env: { PATH: "" } });
    assert.ok(health.probedAt > 0);
    assert.ok(health.items.some((x) => x.id === "dsh"));
  } finally {
    setCliHandCooldown("claude", { cooldown: false });
    clearAgentCooldown("hand:claude");
    assert.equal(cooldownOf("hand:claude"), null);
  }
});

test("defaultUvxCommand resolves valid uvx command or executable path", () => {
  const cmd = defaultUvxCommand();
  assert.ok(cmd.length > 0);
  if (cmd !== "uvx") {
    assert.equal(fs.existsSync(cmd), true);
  }
});
