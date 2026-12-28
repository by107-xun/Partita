import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { buildCorePersonalBackupZip, restoreCorePersonalBackupZip } from "./coreBackup";

test("📦 #10: 一键打包核心个人数据为标准 ZIP，含清单并跳过无关大文件", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-baktest-"));
  try {
    fs.writeFileSync(path.join(tmp, "memory.db"), "FAKE_SQLITE_MEM", "utf8");
    fs.writeFileSync(path.join(tmp, "people.db"), "FAKE_SQLITE_PEOPLE", "utf8");
    fs.writeFileSync(path.join(tmp, "entity-graph.db"), "FAKE_SQLITE_GRAPH", "utf8");
    fs.writeFileSync(path.join(tmp, "smart-watchers.json"), '{"watchers":[]}', "utf8");
    fs.writeFileSync(path.join(tmp, "life-goal-plans.json"), '{"plans":[]}', "utf8");
    fs.writeFileSync(path.join(tmp, "pet-life.json"), '{"collectibles":[]}', "utf8");
    fs.writeFileSync(path.join(tmp, "model-provider-keys.json"), '{"secret":"sk-leak"}', "utf8");
    fs.writeFileSync(path.join(tmp, "avatar-settings.json"), '{"current":"/models/sample/sample.model3.json"}', "utf8");
    fs.writeFileSync(path.join(tmp, "timetable.json"), '{"entries":[]}', "utf8");
    fs.writeFileSync(path.join(tmp, "huge-recording.m4a"), "SHOULD_NOT_INCLUDE", "utf8");
    fs.mkdirSync(path.join(tmp, "motion-library", "live2d"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "motion-library", "live2d", "test.motion3.json"), '{"Version":3}', "utf8");

    const res = buildCorePersonalBackupZip({ customDataDir: tmp, now: new Date("2026-12-21T12:00:00Z") });
    assert.equal(res.fileName, "partita-core-backup-2026-12-21.zip");
    assert.ok(res.zipBuffer.length > 50);

    const unzipped = unzipSync(new Uint8Array(res.zipBuffer));
    const names = Object.keys(unzipped).sort();
    assert.ok(names.includes("backup-manifest.json"));
    assert.ok(names.includes("db/memory.db"));
    assert.ok(names.includes("db/people.db"), "必须包含人物库");
    assert.ok(names.includes("db/entity-graph.db"), "必须包含知识图谱库");
    assert.ok(names.includes("config/smart-watchers.json"), "必须包含智能盯守");
    assert.ok(names.includes("config/life-goal-plans.json"), "必须包含多步生活目标");
    assert.ok(names.includes("config/pet-life.json"), "必须包含共同纪念物");
    assert.ok(names.includes("config/avatar-settings.json"));
    assert.ok(names.includes("config/timetable.json"));
    assert.ok(names.includes("motion-library/live2d/test.motion3.json"));
    assert.ok(!names.some((n) => n.includes("model-provider-keys.json")), "严禁打包任何 API 密钥文件");
    assert.ok(!names.some((n) => n.includes("huge-recording.m4a")), "绝不打包大体积原始录音");
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {  }
  }
});

test("🔄🛡️ 一键换机恢复 ZIP：白名单恢复 + 恢复前自动拍保护快照 + 严拦路径穿越与 .env 注入", () => {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-baksrc-"));
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-bakdst-"));
  try {
    fs.writeFileSync(path.join(srcDir, "memory.db"), "RESTORED_MEM_DB", "utf8");
    fs.writeFileSync(path.join(srcDir, "companion-style.json"), '{"sceneMode":"deep_focus"}', "utf8");
    const snap = buildCorePersonalBackupZip({ customDataDir: srcDir, now: new Date("2026-12-26T12:00:00Z") });

    fs.writeFileSync(path.join(dstDir, "timetable.json"), '{"old":true}', "utf8");

    const unpacked = unzipSync(new Uint8Array(snap.zipBuffer));
    unpacked["../evil.txt"] = new Uint8Array(Buffer.from("PWN", "utf8"));
    unpacked["config/.env"] = new Uint8Array(Buffer.from("API_KEY=bad", "utf8"));
    const tampered = Buffer.from(zipSync(unpacked));

    const res = restoreCorePersonalBackupZip(tampered, { customDataDir: dstDir, now: new Date("2026-12-26T13:00:00Z") });
    assert.equal(res.ok, true);
    assert.equal(res.restartRequired, true);
    assert.ok(res.restoredFiles.includes("db/memory.db"));
    assert.ok(res.restoredFiles.includes("config/companion-style.json"));
    assert.ok(res.skippedFiles.includes("../evil.txt"));
    assert.ok(res.skippedFiles.includes("config/.env"));
    assert.equal(fs.readFileSync(path.join(dstDir, "memory.db"), "utf8"), "RESTORED_MEM_DB");
    assert.ok(!fs.existsSync(path.join(dstDir, ".env")));
    assert.ok(res.safetyBackupPath && fs.existsSync(res.safetyBackupPath), "恢复前必须自动生成保护快照");
  } finally {
    try { fs.rmSync(srcDir, { recursive: true, force: true }); } catch {  }
    try { fs.rmSync(dstDir, { recursive: true, force: true }); } catch {  }
  }
});
