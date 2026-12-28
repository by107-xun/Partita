import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
  _setSafetyNetFileForTest,
  decideNightlySafetyNetItem,
  getNightlySafetyNetView,
  recordBorderlineTodoCandidate,
} from "./nightlySafetyNet";

let tmpDir = "";

describe("🌙 #6: 每日睡前 30 秒待办兜底对账卡", () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sn-"));
    _setSafetyNetFileForTest(path.join(tmpDir, "safetynet.json"));
  });

  afterEach(() => {
    _setSafetyNetFileForTest(null);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
  });

  test("记录去重、最多展示 5 条、一键补进待办与一键跳过", () => {
    const now = Date.parse("2026-12-21T20:00:00+08:00");
    for (let i = 1; i <= 7; i++) {
      recordBorderlineTodoCandidate({
        what: `测试边界事项${i}`,
        quote: `原句${i}`,
        source: "群聊测试",
        dueHint: i === 1 ? "2026-12-22 10:00" : "",
        dropReason: "对方发出邀请但你尚未回复确认",
      }, now + i * 1000);
    }
    const dup = recordBorderlineTodoCandidate({
      what: "测试边界事项1",
      quote: "重复原句",
      source: "群聊测试",
      dropReason: "重复",
    }, now + 9000);
    assert.equal(dup, null);

    const view = getNightlySafetyNetView(now + 10_000);
    assert.equal(view.pendingCount, 7);
    assert.equal(view.items.length, 5);

    const addedCalls: string[] = [];
    const rAdd = decideNightlySafetyNetItem(view.items[0].id, "add", {
      now: now + 11_000,
      addTodoFn: (what) => { addedCalls.push(what); return true; },
    });
    assert.equal(rAdd.ok, true);
    assert.equal(addedCalls.length, 1);

    const rDis = decideNightlySafetyNetItem(view.items[1].id, "dismiss", { now: now + 12_000 });
    assert.equal(rDis.ok, true);

    const after = getNightlySafetyNetView(now + 13_000);
    assert.equal(after.pendingCount, 5);
  });

  test("跨天自动清零，不堆积陈年旧候选项", () => {
    const day1 = Date.parse("2026-12-21T22:00:00+08:00");
    const day2 = Date.parse("2026-12-22T09:00:00+08:00");
    recordBorderlineTodoCandidate({ what: "昨天遗留边界项", quote: "测试", source: "测试", dropReason: "边界" }, day1);
    assert.equal(getNightlySafetyNetView(day1).pendingCount, 1);
    assert.equal(getNightlySafetyNetView(day2).pendingCount, 0);
  });
});
