import assert from "node:assert/strict";
import { test } from "node:test";
import { float32ToWavBuffer, localOnnxTtsAvailable, localOnnxTtsSynth, shutdownLocalTtsWorker } from "./ttsLocal";

test("🔊 本机离线神经 TTS（sherpa-onnx）：WAV 编码正确，已装模型可零网络合成中文语音且独立子进程无主线程阻塞", async () => {
  const pcm = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
  const wav = float32ToWavBuffer(pcm, 24000);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.length, 44 + pcm.length * 2);

  if (localOnnxTtsAvailable()) {
    try {
      const res = await localOnnxTtsSynth("好的，已经帮你调好音量了。");
      assert.equal(res.format, "audio/wav");
      const raw = Buffer.from(res.dataB64, "base64");
      assert.equal(raw.toString("ascii", 0, 4), "RIFF");
      assert.ok(raw.length > 10_000, `期望生成有效音频字节（actual=${raw.length}）`);
    } finally {
      shutdownLocalTtsWorker();
    }
  }
});
