import assert from "node:assert/strict";
import test from "node:test";
import { buildMotionClearanceAdvice, probeMotionExtractionHardware } from "./motionLearn/videoToMotion";
import { probeLocalOpenAiTtsHealth } from "./ttsLocal";
import { formatLogArg } from "./logTee";

test("buildMotionClearanceAdvice recommends CPU when no GPU or GVHMR missing, and warns on tight VRAM / Ollama loaded", () => {
  const noGpu = buildMotionClearanceAdvice({
    gpuName: "", vramTotalMb: 0, vramFreeMb: 0, ollamaLoadedModels: [], gvhmrInstalled: true,
  });
  assert.equal(noGpu.recommendedBackend, "mediapipe");
  assert.equal(noGpu.severity, "info");

  const tightWithOllama = buildMotionClearanceAdvice({
    gpuName: "RTX 3070 Laptop GPU",
    vramTotalMb: 8192,
    vramFreeMb: 3800,
    ollamaLoadedModels: [{ name: "qwen3.5:4b", vramMb: 3600 }],
    gvhmrInstalled: true,
  });
  assert.equal(tightWithOllama.recommendedBackend, "mediapipe");
  assert.equal(tightWithOllama.severity, "warn");
  assert.match(tightWithOllama.clearanceHint, /Ollama/);
  assert.match(tightWithOllama.clearanceHint, /让路/);

  const plenty = buildMotionClearanceAdvice({
    gpuName: "RTX 3070 Laptop GPU",
    vramTotalMb: 8192,
    vramFreeMb: 6800,
    ollamaLoadedModels: [],
    gvhmrInstalled: true,
  });
  assert.equal(plenty.recommendedBackend, "gvhmr");
  assert.equal(plenty.severity, "ok");
});

test("probeMotionExtractionHardware runs cleanly on this host and reports structured GPU info", async () => {
  const hw = await probeMotionExtractionHardware();
  assert.ok(typeof hw.clearanceHint === "string" && hw.clearanceHint.length > 10);
  assert.ok(hw.estimatedGvhmrVramMb >= 4000);
  assert.ok(hw.recommendedBackend === "mediapipe" || hw.recommendedBackend === "gvhmr");
});

test("probeLocalOpenAiTtsHealth handles empty or offline endpoints gracefully", async () => {
  const empty = await probeLocalOpenAiTtsHealth("");
  assert.equal(empty.ok, false);
  const offline = await probeLocalOpenAiTtsHealth("http://127.0.0.1:19997");
  assert.equal(offline.ok, false);
  assert.match(offline.detail, /MeloTTS/);
});

test("formatLogArg preserves Error stack instead of serializing empty object", () => {
  const err = new Error("test boom");
  const out = formatLogArg(err);
  assert.match(out, /Error: test boom/);
  assert.equal(formatLogArg({ ok: true }), '{"ok":true}');
});
