import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { TtsConfig } from "../../shared/protocol";
import {
  DEFAULT_FILLER_PHRASES,
  _setFillerCacheDirForTest,
  fillerVoiceCacheKey,
  pickCachedVoiceFiller,
  scheduleThinkingVoiceFiller,
  warmVoiceFillerCache,
} from "./fillers";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-fillers-"));
const mockCfg: TtsConfig = {
  engine: "msedge",
  voice: "zh-CN-XiaoyiNeural",
  sovits: { baseUrl: "http://127.0.0.1:9880", textLang: "zh", speed: 1, refs: {}, streamingMode: 1 },
  cloud: { provider: "mimo", timeoutSec: 5 },
};

beforeEach(() => {
  _setFillerCacheDirForTest(path.join(tmpDir, `run-${Math.random().toString(36).slice(2)}`));
});

after(() => {
  _setFillerCacheDirForTest(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("warmVoiceFillerCache 落盘缓存 3 条短语气词，pickCachedVoiceFiller 零延迟轮询命中且换音色不串台", async () => {
  let calls = 0;
  const created = await warmVoiceFillerCache({
    cfg: mockCfg,
    synth: async (text) => {
      calls++;
      return { dataB64: Buffer.from(`audio:${text}`).toString("base64"), format: "mp3" };
    },
  });
  assert.equal(created, DEFAULT_FILLER_PHRASES.length);
  assert.equal(calls, DEFAULT_FILLER_PHRASES.length);

  const createdAgain = await warmVoiceFillerCache({
    cfg: mockCfg,
    synth: async () => {
      calls++;
      return { dataB64: "should-not-run", format: "mp3" };
    },
  });
  assert.equal(createdAgain, 0);
  assert.equal(calls, DEFAULT_FILLER_PHRASES.length);

  const c1 = pickCachedVoiceFiller({ cfg: mockCfg, triggerWarmOnMiss: false });
  const c2 = pickCachedVoiceFiller({ cfg: mockCfg, triggerWarmOnMiss: false });
  assert.ok(c1 && c2);
  assert.notEqual(c1.phrase, c2.phrase, "应轮流抽取避免机械重复");

  const otherCfg: TtsConfig = { ...mockCfg, voice: "zh-CN-YunxiNeural" };
  assert.notEqual(fillerVoiceCacheKey(mockCfg), fillerVoiceCacheKey(otherCfg));
  assert.equal(pickCachedVoiceFiller({ cfg: otherCfg, triggerWarmOnMiss: false }), null);
});

test("scheduleThinkingVoiceFiller: 超时未吐首句时发出缓冲音，首句先到或被打断则立即取消", async () => {
  await warmVoiceFillerCache({
    cfg: mockCfg,
    synth: async (text) => ({ dataB64: Buffer.from(`wav:${text}`).toString("base64"), format: "wav" }),
  });

  const emitted: string[] = [];
  const h1 = scheduleThinkingVoiceFiller({
    gen: 1,
    getCurrentGen: () => 1,
    isMuted: () => false,
    hasSpoken: () => false,
    onEmit: (clip) => emitted.push(clip.phrase),
    delayMs: 25,
    cooldownMs: 0,
    cfg: mockCfg,
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h1.fired(), true);
  assert.equal(emitted.length, 1);

  const h2 = scheduleThinkingVoiceFiller({
    gen: 2,
    getCurrentGen: () => 2,
    isMuted: () => false,
    hasSpoken: () => false,
    onEmit: (clip) => emitted.push(clip.phrase),
    delayMs: 40,
    cooldownMs: 0,
    cfg: mockCfg,
  });
  h2.cancel();
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(h2.fired(), false);
  assert.equal(emitted.length, 1);
});
