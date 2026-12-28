import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { personaConversationKey, saveConvoTo, loadConvoFrom } from "./memory";
import { parseSenseVoiceEmotion } from "./asr-offline";
import { evaluateEmpathyC, maybeBuildEmpathyCue, resetEmpathyCCooldown } from "./goals/empathyC";
import { inspectVoiceModelsReadiness, downloadSingleFileVoiceModel } from "./modelSetup/voiceModels";
import { DragPendulum } from "../src/embodiment/dragPendulum";

test("personaConversationKey isolates non-default personas while preserving default key", () => {
  assert.equal(personaConversationKey("conv-1"), "conv-1");
  assert.equal(personaConversationKey("conv-1", ""), "conv-1");
  assert.equal(personaConversationKey("conv-1", "default"), "conv-1");
  assert.equal(personaConversationKey("conv-1", "card-silver"), "conv-1::persona:card-silver");
});

test("saveConvoTo / loadConvoFrom keeps independent threads per persona key", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE convo_state (
      id TEXT PRIMARY KEY,
      turns TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      updated_ms INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT ''
    );
  `);
  const kDefault = personaConversationKey("main", "default");
  const kCardA = personaConversationKey("main", "card-a");
  saveConvoTo(db, [{ role: "user", content: "默认线聊天" }], "默认摘要", kDefault);
  saveConvoTo(db, [{ role: "user", content: "角色卡A线聊天" }], "角色卡A摘要", kCardA);

  const a = loadConvoFrom(db, kDefault);
  const b = loadConvoFrom(db, kCardA);
  assert.equal(a?.turns[0]?.content, "默认线聊天");
  assert.equal(a?.summary, "默认摘要");
  assert.equal(b?.turns[0]?.content, "角色卡A线聊天");
  assert.equal(b?.summary, "角色卡A摘要");
  db.close();
});

test("parseSenseVoiceEmotion extracts canonical emotion tags and rejects unknowns", () => {
  assert.deepEqual(parseSenseVoiceEmotion("<|SAD|>"), { code: "sad", label: "低落/难过", raw: "<|SAD|>" });
  assert.deepEqual(parseSenseVoiceEmotion("<|HAPPY|>"), { code: "happy", label: "开心/轻快", raw: "<|HAPPY|>" });
  assert.deepEqual(parseSenseVoiceEmotion("angry"), { code: "angry", label: "生气/烦躁", raw: "angry" });
  assert.equal(parseSenseVoiceEmotion("<|EMO_UNKNOWN|>"), null);
  assert.equal(parseSenseVoiceEmotion(""), null);
});

test("Empathy C fuses voice SER, unspoken cues, and late-night context while blocking commands and respecting cooldown", () => {
  resetEmpathyCCooldown();

  const cmd = evaluateEmpathyC({
    userText: "帮我查一下明天天气",
    voiceEmotion: { code: "sad", label: "低落/难过", ageMs: 5000 },
    hourOfDay: 23,
  });
  assert.equal(cmd.triggered, false);

  const voiceOnly = evaluateEmpathyC({
    userText: "中午吃面条",
    voiceEmotion: { code: "sad", label: "低落/难过", ageMs: 4000 },
    hourOfDay: 12,
  });
  assert.equal(voiceOnly.triggered, false);

  const fused = maybeBuildEmpathyCue({
    userText: "唉，今天有点累，算了吧",
    voiceEmotion: { code: "sad", label: "低落/难过", ageMs: 3000 },
    hourOfDay: 18,
  }, 1_000_000);
  assert.equal(fused.triggered, true);
  assert.ok(fused.promptHint.includes("惊喜C"));

  const cooled = maybeBuildEmpathyCue({
    userText: "感觉撑不住了",
    voiceEmotion: { code: "sad", label: "低落/难过", ageMs: 1000 },
    hourOfDay: 23,
  }, 1_000_000 + 60_000);
  assert.equal(cooled.triggered, false);
  assert.deepEqual(cooled.reasons, ["cooldown"]);

  const lateNight = maybeBuildEmpathyCue({
    userText: "说不上来，提不起劲",
    voiceEmotion: null,
    hourOfDay: 1,
    healthLine: "昨晚睡眠偏短，压力偏高",
  }, 1_000_000 + 5 * 3600_000);
  assert.equal(lateNight.triggered, true);
});

test("DragPendulum lags opposite to horizontal drag direction and settles smoothly to 0", () => {
  const p = new DragPendulum();
  for (let i = 0; i < 12; i++) p.step(1 / 60, 900);
  assert.ok(p.getAngle() < -2, `expected negative lag angle when dragging right, got ${p.getAngle()}`);
  assert.ok(Math.abs(p.getAngle()) <= 16.01, "must stay within maxAngleDeg");

  for (let i = 0; i < 240; i++) p.step(1 / 60, 0);
  assert.equal(p.isSettled(), true);
  assert.equal(p.getAngle(), 0);
});

test("inspectVoiceModelsReadiness reports real workspace models and downloadSingleFileVoiceModel writes atomically", async () => {
  const realReadiness = inspectVoiceModelsReadiness();
  assert.equal(realReadiness.totalCore, 3);
  assert.equal(realReadiness.totalAll, 6);
  assert.equal(realReadiness.allCoreReady, true, `missing core models: ${realReadiness.missingCoreIds.join(",")}`);
  assert.equal(realReadiness.readyAll, 6, `missing optional models: ${realReadiness.missingOptionalIds.join(",")}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-voice-models-"));
  try {
    const empty = inspectVoiceModelsReadiness(tmpDir);
    assert.equal(empty.readyAll, 0);
    assert.equal(empty.allCoreReady, false);

    const fakePayload = new Uint8Array(2048).fill(7);
    const dl = await downloadSingleFileVoiceModel("silero_vad", {
      modelsRoot: tmpDir,
      fetchImpl: (async () => new Response(fakePayload, { status: 200 })) as typeof fetch,
    });
    assert.equal(dl.ok, true);
    const after = inspectVoiceModelsReadiness(tmpDir);
    assert.equal(after.readyCore, 1);
    assert.equal(after.models.find((m) => m.id === "silero_vad")?.installed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
