import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initMemory } from "../memory";
import { initTodos, todoById } from "../todos";
import {
  extractDeviceHandoffTarget,
  registerDeviceHandoffTodo,
  resolveDeviceHandoffTodos,
} from "./deviceHandoff";

test("🔌 设备接入人机交接待办：提取目标设备 → 挂去重待办 → HA 发现新实体自动销账", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-devhandoff-"));
  const oldDb = process.env.MEMORY_DB_PATH;
  process.env.MEMORY_DB_PATH = path.join(dir, "mem.db");
  try {
    initMemory();
    initTodos();

    const spec = extractDeviceHandoffTarget("我要接入一个小米音响");
    assert.ok(spec);
    assert.equal(spec.handler, "xiaomi_home");
    assert.equal(spec.appName, "米家 App");
    assert.equal(spec.deviceLabel, "音响");

    const first = registerDeviceHandoffTodo(spec);
    assert.ok(first && first.created);
    assert.equal(todoById(first.todoId)?.state, "open");
    assert.match(first.what, /米家 App.*音响/);

    const dup = registerDeviceHandoffTodo(spec);
    assert.ok(dup && !dup.created && dup.todoId === first.todoId);

    const resolved = resolveDeviceHandoffTodos([
      {
        deviceKey: "xiaomi_home:speaker_01",
        suggestedName: "小爱音箱 Pro",
        domains: ["media_player"],
        capabilitiesSummary: "播放/暂停/音量控制",
      },
    ]);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].todoId, first.todoId);
    assert.equal(todoById(first.todoId)?.state, "done");
  } finally {
    if (oldDb === undefined) delete process.env.MEMORY_DB_PATH;
    else process.env.MEMORY_DB_PATH = oldDb;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
