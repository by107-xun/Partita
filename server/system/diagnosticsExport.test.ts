import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { buildDesensitizedDiagnosticsZip, sanitizeDiagnosticText } from "./diagnosticsExport";

test("🩺🔒 一键脱敏诊断包：强力擦除密钥/手机号/邮箱/用户路径，仅导出系统健康与卡顿摘要", () => {
  const cleaned = sanitizeDiagnosticText(
    "User C:\\Users\\alice\\secret.txt token sk-1234567890abcdefghijklmnop pk-9876543210abcdefghijklmnop phone 13812345678 mail demo@example.org 验证码 884210",
  );
  assert.ok(!cleaned.includes("alice"));
  assert.ok(!cleaned.includes("sk-1234567890"));
  assert.ok(!cleaned.includes("pk-9876543210"));
  assert.ok(!cleaned.includes("13812345678"));
  assert.ok(!cleaned.includes("demo@example.org"));
  assert.ok(!cleaned.includes("884210"));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-diag-"));
  try {
    fs.mkdirSync(path.join(tmp, "logs"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "logs", "brain-2026-12-26.log"), "INFO C:\\Users\\bob\\app ok sk-abcdefghijklmnopqrstuv\n", "utf8");
    fs.writeFileSync(path.join(tmp, "stall-diagnostics.jsonl"), "{\"ms\":410}\n", "utf8");
    const res = buildDesensitizedDiagnosticsZip({ customDataDir: tmp, nowMs: Date.parse("2026-12-26T10:00:00+08:00") });
    assert.equal(res.fileName, "partita-diagnostics-2026-12-26.zip");
    const entries = unzipSync(new Uint8Array(res.zipBuffer));
    const logOut = Buffer.from(entries["recent-log-sanitized.txt"]).toString("utf8");
    assert.ok(logOut.includes("<USER_HOME>"));
    assert.ok(!logOut.includes("bob"));
    assert.ok(!logOut.includes("sk-abcdefghijklmnopqrstuv"));
    const summary = JSON.parse(Buffer.from(entries["system-summary.json"]).toString("utf8")) as { nodeVersion: string };
    assert.ok(summary.nodeVersion.startsWith("v"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
