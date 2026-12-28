import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setStateStoreDbForTest,
  deleteStateKey,
  getStateJson,
  listStateNamespace,
  migrateJsonFileToStateStore,
  setStateJson,
  stateStoreStats,
} from "./stateStore";

test("🗄️ stateStore：统一 SQLite KV 读写、命名空间隔离与旧 JSON 幂等懒迁移", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-statestore-"));
  const dbFile = path.join(dir, "state.db");
  const legacyJson = path.join(dir, "nudges-state.json");
  fs.writeFileSync(legacyJson, JSON.stringify({ activeSince: 12345, sent: { "todo:1": 12340 } }), "utf8");

  _setStateStoreDbForTest(dbFile);
  try {
    const m1 = migrateJsonFileToStateStore("nudges", "presence", legacyJson, { activeSince: null, sent: {} });
    assert.equal(m1.migrated, true);
    assert.equal(m1.value.activeSince, 12345);

    setStateJson("nudges", "presence", { activeSince: 99999, sent: { "todo:1": 12340 } });
    const m2 = migrateJsonFileToStateStore("nudges", "presence", legacyJson, { activeSince: null, sent: {} });
    assert.equal(m2.migrated, false);
    assert.equal(m2.value.activeSince, 99999);

    setStateJson("scheduler", "watermarks", { lastOk: 100 });
    const stats = stateStoreStats();
    assert.equal(stats.totalKeys, 2);
    assert.deepEqual(stats.namespaces, ["nudges", "scheduler"]);
    assert.equal(listStateNamespace("nudges").length, 1);

    assert.equal(deleteStateKey("scheduler", "watermarks"), true);
    assert.deepEqual(getStateJson("scheduler", "watermarks", { lastOk: 0 }), { lastOk: 0 });
  } finally {
    _setStateStoreDbForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
