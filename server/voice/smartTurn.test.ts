import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { modelPath } from "../paths";
import { predictSmartTurn, shutdownEmbedWorker } from "../embed";
import { extractWhisperMel80 } from "./whisperMel.mjs";

test("🧠🎙 Smart Turn v3 语义回合检测：Whisper 80-Mel 提取与隔离 ONNX 推理", async () => {
  const sr = 16000;
  const samples = new Float32Array(sr * 2);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.15 * Math.sin((2 * Math.PI * 240 * i) / sr);
  }
  const mel = extractWhisperMel80(samples);
  assert.equal(mel.length, 80 * 800);
  let finiteCount = 0;
  for (let i = 0; i < mel.length; i++) {
    if (Number.isFinite(mel[i])) finiteCount++;
  }
  assert.equal(finiteCount, mel.length);

  if (fs.existsSync(modelPath("smart-turn-v3.2-cpu.onnx"))) {
    const t0 = Date.now();
    const res = await predictSmartTurn(samples);
    const ms = Date.now() - t0;
    assert.ok(res, "应返回 Smart Turn v3 推理结果");
    assert.ok(res.prob >= 0 && res.prob <= 1, `prob 应在 [0, 1] 内（actual=${res.prob}）`);
    assert.equal(typeof res.complete, "boolean");
    assert.ok(ms < 5000, `推理时间过长（${ms}ms）`);
    shutdownEmbedWorker();
  }
});
