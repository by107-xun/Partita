import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeSenseVoiceText } from "./asr-offline";
import { resolveStreamEngineChoice } from "./asr-stream";

test("👂 sanitizeSenseVoiceText：保留中英混说与数字标点，剥离事件标签并过滤极短纯日韩假名幻觉", () => {
  assert.equal(sanitizeSenseVoiceText("<|zh|><|NEUTRAL|><|Speech|>帮我打开 Playwright 看一下课表"), "帮我打开 Playwright 看一下课表");
  assert.equal(sanitizeSenseVoiceText("  DeepSeek V4.1 Flash 延迟 320ms  "), "DeepSeek V4.1 Flash 延迟 320ms");
  assert.equal(sanitizeSenseVoiceText("うん"), "");
  assert.equal(sanitizeSenseVoiceText("ああ。"), "");
  assert.equal(sanitizeSenseVoiceText("응"), "");
  assert.equal(sanitizeSenseVoiceText("嗯"), "嗯");
  assert.equal(sanitizeSenseVoiceText("OK"), "OK");
});

test("👂 resolveStreamEngineChoice：默认优先 Silero VAD + SenseVoice，缺文件自动回退 Zipformer，支持环境变量显式切换", () => {
  assert.equal(
    resolveStreamEngineChoice({ hasSileroVad: true, hasSenseVoice: true, hasZipformer: true }),
    "sensevoice_vad",
  );
  assert.equal(
    resolveStreamEngineChoice({ hasSileroVad: false, hasSenseVoice: true, hasZipformer: true }),
    "zipformer",
  );
  assert.equal(
    resolveStreamEngineChoice({ envEngine: "zipformer", hasSileroVad: true, hasSenseVoice: true, hasZipformer: true }),
    "zipformer",
  );
  assert.equal(
    resolveStreamEngineChoice({ envEngine: "sensevoice", hasSileroVad: false, hasSenseVoice: true, hasZipformer: true }),
    "none",
  );
});
