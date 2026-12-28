import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { resolveSpeakerModelPath, speakerModelStatus } from "./speaker";

test("🎙️ CAM++ int8 模型路由与状态诊断：支持 PARTITA_SPEAKER_MODEL / PARTITA_SPEAKER_INT8 切换并正确上报", () => {
  const prevModel = process.env.PARTITA_SPEAKER_MODEL;
  const prevInt8 = process.env.PARTITA_SPEAKER_INT8;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-spk-"));
  try {
    const fakeInt8 = path.join(tmp, "speaker-campplus-int8.onnx");
    fs.writeFileSync(fakeInt8, "stub");
    process.env.PARTITA_SPEAKER_MODEL = fakeInt8;
    const r = resolveSpeakerModelPath();
    assert.equal(r.path, fakeInt8);
    assert.equal(r.quantizedInt8, true);

    const st = speakerModelStatus();
    assert.equal(st.modelName, "speaker-campplus-int8.onnx");
    assert.equal(st.quantizedInt8, true);
  } finally {
    if (prevModel === undefined) delete process.env.PARTITA_SPEAKER_MODEL;
    else process.env.PARTITA_SPEAKER_MODEL = prevModel;
    if (prevInt8 === undefined) delete process.env.PARTITA_SPEAKER_INT8;
    else process.env.PARTITA_SPEAKER_INT8 = prevInt8;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
