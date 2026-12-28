#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const BRAIN_ENTRY = path.join(ROOT, "src-tauri", "brain", "brain.mjs");

if (!fs.existsSync(BRAIN_ENTRY)) {
  console.error(`[packaged-smoke] ❌ 未找到 ${BRAIN_ENTRY}，请先运行 npm run build:packaged`);
  process.exit(1);
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const brainPort = await pickFreePort();
const avatarPort = await pickFreePort();
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "partita-pkg-smoke-"));
const tmpCache = path.join(tmpData, "cache");
const tmpAppData = path.join(tmpData, "appdata");
fs.mkdirSync(tmpCache, { recursive: true });
fs.mkdirSync(tmpAppData, { recursive: true });
const logs = [];

const child = spawn(process.execPath, [BRAIN_ENTRY], {
  cwd: path.dirname(BRAIN_ENTRY),
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    PARTITA_PACKAGED: "1",
    SOUL_LINK_DATA_DIR: tmpData,
    PARTITA_DATA_DIR: tmpData,
    PARTITA_CACHE_DIR: tmpCache,
    PARTITA_APP_DATA: tmpAppData,
    PARTITA_RES_DIR: path.join(path.dirname(BRAIN_ENTRY), "res"),
    PARTITA_BRAIN_PORT: String(brainPort),
    PARTITA_AVATAR_PORT: String(avatarPort),
    PARTITA_PHONE: "0",
    PARTITA_REMOTE: "0",
    PARTITA_PC_LOCATION: "0",
    DEEPSEEK_API_KEY: "",
    SILICONFLOW_API_KEY: "",
    BOCHA_API_KEY: "",
  },
});

child.stdout.on("data", (d) => {
  const s = String(d);
  logs.push(s);
  if (logs.length > 120) logs.shift();
});
child.stderr.on("data", (d) => {
  const s = String(d);
  logs.push(s);
  if (logs.length > 120) logs.shift();
});

let exited = false;
let exitCode = null;
child.on("exit", (code) => {
  exited = true;
  exitCode = code;
});

async function waitForReady(timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  const base = `http://127.0.0.1:${brainPort}`;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`brain.mjs 提前退出（exitCode=${exitCode}）\n${logs.slice(-25).join("")}`);
    }
    try {
      const r = await fetch(`${base}/api/system/health-check`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return base;
    } catch {  }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`brain.mjs 在 ${timeoutMs}ms 内未就绪\n${logs.slice(-25).join("")}`);
}

try {
  const t0 = Date.now();
  const base = await waitForReady(25_000);
  const bootMs = Date.now() - t0;

  const endpoints = [
    "/api/system/health-check",
    "/api/modules",
    "/api/system/db-storage",
    "/api/wellness-guardrail",
    "/api/setup/quick-key",
    "/api/smart-watchers",
    "/api/life-goals",
    "/api/memory/sleep-reflection",
  ];

  for (const ep of endpoints) {
    const r = await fetch(`${base}${ep}`, { signal: AbortSignal.timeout(4000) });
    assert.equal(r.status, 200, `${ep} 应返回 200，实际 ${r.status}`);
    const body = await r.json();
    assert.equal(typeof body, "object", `${ep} 应返回 JSON 对象`);
  }

  console.log(`[packaged-smoke] ✅ brain.mjs 零 Key 冷启动就绪（${bootMs}ms），全部 ${endpoints.length} 个核心接口 200 OK`);
} finally {
  if (!exited) {
    try { child.kill("SIGTERM"); } catch {  }
    for (let i = 0; i < 20 && !exited; i++) {
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!exited) {
      try { child.kill("SIGKILL"); } catch {  }
    }
  }
  try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch {  }
}
