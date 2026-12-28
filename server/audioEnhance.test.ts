import assert from "node:assert/strict";
import { test } from "node:test";
import { denoiseForAsr, estimateAudioSnr, initAudioEnhance } from "./audioEnhance";

test("🔇 GTCRN 神经降噪：精准估算信噪比、干净近场自动直通、高底噪语音真实降噪", () => {
  const sr = 16000;
  const clean = new Float32Array(sr);
  for (let i = sr / 2; i < sr; i++) clean[i] = 0.2 * Math.sin((2 * Math.PI * 300 * i) / sr);
  const stClean = estimateAudioSnr(clean, sr);
  assert.equal(stClean.noisy, false);
  assert.ok(stClean.snrDb > 20);
  const resClean = denoiseForAsr(clean, { sampleRate: sr });
  assert.equal(resClean.applied, false);

  const noisy = new Float32Array(sr);
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let i = 0; i < sr; i++) {
    const voice = i >= sr / 2 ? 0.04 * Math.sin((2 * Math.PI * 320 * i) / sr) : 0;
    noisy[i] = voice + 0.025 * rand();
  }
  const stNoisy = estimateAudioSnr(noisy, sr);
  assert.equal(stNoisy.noisy, true);

  if (initAudioEnhance()) {
    const resNoisy = denoiseForAsr(noisy, { sampleRate: sr });
    assert.equal(resNoisy.applied, true);
    assert.ok(resNoisy.samples.length > sr * 0.8);
    const rmsBefore = Math.sqrt(noisy.slice(0, sr / 3).reduce((a, v) => a + v * v, 0) / (sr / 3));
    const rmsAfter = Math.sqrt(resNoisy.samples.slice(0, sr / 3).reduce((a, v) => a + v * v, 0) / (sr / 3));
    assert.ok(rmsAfter < rmsBefore * 0.7, `期望降噪后前段噪声明显下降（before=${rmsBefore.toFixed(4)}, after=${rmsAfter.toFixed(4)}）`);
  }
});
