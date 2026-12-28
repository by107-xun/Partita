import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  _setRecurringTodosDir,
  deleteRecurringRule,
  extractRecurringFromLines,
  extractRecurringFromTodoHistory,
  initRecurringTodoHooks,
  listRecurringRules,
  nextRecurringDueAt,
  spawnDueRecurringTodos,
  toggleRecurringRule,
  upsertRecurringRule,
} from "./recurringTodos";
import { closeTodo, initTodos, listTodos, type TodoRow } from "../todos";
import { initMemory } from "../memory";

test("📆 每周例行汇报自动整理：从聊天线索与跨周历史待办准确抽出周期待办规则", () => {
  const fromLines = extractRecurringFromLines([
    { text: "导师：以后每周三下午三点组会轮流汇报进度", source: "微信群「课题组」", at: Date.now() },
    { text: "组长：每周五下午5点前在群里提交周报", source: "微信群「项目组」", at: Date.now() },
    { text: "同学：每周五要交周报吗？", source: "微信群「项目组」", at: Date.now() },
  ]);
  assert.equal(fromLines.length, 2);
  assert.deepEqual(fromLines[0].weekdays, [3]);
  assert.equal(fromLines[0].time, "15:00");
  assert.equal(fromLines[0].active, false, "单句对话自动抽取的规则默认待确认启用，不静默直写待办");
  assert.deepEqual(fromLines[1].weekdays, [5]);
  assert.equal(fromLines[1].time, "17:00");
  assert.equal(fromLines[1].active, false);

  const noiseLines = extractRecurringFromLines([
    { text: "同学：应该是下周吧 他每周好像汇报十组", source: "聊天记录", at: Date.now() },
    { text: "同学：他每周都汇报十组", source: "聊天记录", at: Date.now() },
    { text: "同学：可能每周交一次总结吧", source: "聊天记录", at: Date.now() },
    { text: "同学：听说隔壁组每周开一次例会", source: "聊天记录", at: Date.now() },
    { text: "同学：每周汇报一次进度", source: "聊天记录", at: Date.now() },
  ]);
  assert.equal(noiseLines.length, 0, "猜测/第三人称/无锚点闲聊不得抽为周期待办");

  const histRows: TodoRow[] = [
    {
      id: 1, what: "12.04 组会进度汇报", dueAt: "2026-12-04T07:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z",
      origin: "extracted", originNote: "", confidence: null, discharge: "at_time", state: "done",
      askedAt: "", leadMin: 45, remindedAt: "", closedAt: "2026-12-04T09:00:00.000Z", closedWhy: "done",
    },
    {
      id: 2, what: "12.11 组会进度汇报", dueAt: "2026-12-11T07:00:00.000Z", createdAt: "2026-12-08T00:00:00.000Z",
      origin: "extracted", originNote: "", confidence: null, discharge: "at_time", state: "done",
      askedAt: "", leadMin: 45, remindedAt: "", closedAt: "2026-12-11T09:00:00.000Z", closedWhy: "done",
    },
  ];
  const fromHist = extractRecurringFromTodoHistory(histRows);
  assert.equal(fromHist.length, 1);
  assert.equal(fromHist[0].title, "组会进度汇报");
  assert.deepEqual(fromHist[0].weekdays, [5]);
  assert.equal(fromHist[0].time, "15:00");
});

test("📆 下期时间计算（含节假日跳过与双周间隔）+ 规则 CRUD", () => {
  const next = nextRecurringDueAt(
    { cadence: "weekly", weekdays: [4], time: "15:00", skipHolidays: true },
    Date.parse("2025-12-25T10:00:00.000Z"),
    "2025-12-25",
  );
  assert.equal(next.dayKey, "2026-01-08");

  const bi = nextRecurringDueAt(
    { cadence: "biweekly", weekdays: [3], time: "10:00", skipHolidays: false },
    Date.parse("2026-12-16T05:00:00.000Z"),
    "2026-12-16",
  );
  assert.equal(bi.dayKey, "2026-12-30");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rec-"));
  _setRecurringTodosDir(tmp);
  try {
    const saved = upsertRecurringRule({
      title: "每周组会汇报进度",
      cadence: "weekly",
      weekdays: [3],
      time: "14:30",
      leadMin: 30,
    });
    assert.ok(saved?.id);
    assert.equal(listRecurringRules().length, 1);
    assert.equal(toggleRecurringRule(saved!.id, false), true);
    assert.equal(listRecurringRules()[0].active, false);
    assert.equal(deleteRecurringRule(saved!.id), true);
    assert.equal(listRecurringRules().length, 0);
  } finally {
    _setRecurringTodosDir(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("📆 续期防死灰复燃：正确记录 numeric todoId 与 lastSpawnedDay；主人取消自动规则立即退役、取消手动规则跳过本期", () => {
  initMemory();
  initTodos();
  initRecurringTodoHooks();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rec-spawn-"));
  _setRecurringTodosDir(tmp);
  const createdIds: number[] = [];
  try {
    const now = Date.now();
    const manual = upsertRecurringRule({
      title: `每周测试例会_${now}`,
      cadence: "weekly",
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      time: "23:55",
      leadMin: 30,
      skipHolidays: false,
      active: true,
    });
    assert.ok(manual?.id);
    const rulesAfterUpsert = listRecurringRules(now);
    const openManualId = rulesAfterUpsert[0]?.openTodoId;
    assert.ok(openManualId && openManualId > 0, "upsert 应成功续入 1 条正式待办并记录 lastTodoId");
    createdIds.push(openManualId!);

    const secondRun = spawnDueRecurringTodos(now);
    assert.equal(secondRun.length, 0, "已有 open 实例时不得重复续期");

    const storeFile = path.join(tmp, "recurring-todos.json");
    const raw = JSON.parse(fs.readFileSync(storeFile, "utf8")) as {
      rules: Array<Record<string, unknown>>;
      dismissedKeys: string[];
      lastScanAt: number;
    };
    const autoTitle = `自动测试汇报_${now}`;
    raw.rules.push({
      id: "rec_auto_test",
      title: autoTitle,
      cadence: "weekly",
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      time: "23:50",
      leadMin: 45,
      skipHolidays: false,
      active: true,
      autoDetected: true,
      source: "历史重复待办",
      quote: "测试自动规则",
      createdAt: now,
    });
    fs.writeFileSync(storeFile, JSON.stringify(raw, null, 2), "utf8");
    _setRecurringTodosDir(tmp);

    const spawned = spawnDueRecurringTodos(now, "rec_auto_test");
    assert.equal(spawned.length, 1, "addTodo 返回数字 ID 时应正确收集 spawnedIds");
    const autoTodoId = spawned[0];
    createdIds.push(autoTodoId);

    closeTodo(autoTodoId, "dropped", "测试取消自动周期待办");
    assert.equal(
      listRecurringRules(now).some((r) => r.id === "rec_auto_test"),
      false,
      "自动整理的周期待办被取消后必须自动退役",
    );
    const persisted = JSON.parse(fs.readFileSync(storeFile, "utf8")) as { dismissedKeys: string[] };
    assert.ok(persisted.dismissedKeys.length >= 1, "退役后应记入 dismissedKeys");
    assert.equal(spawnDueRecurringTodos(now).length, 0, "退役后再跑续期不得死灰复燃");

    const beforeCount = listTodos(200).filter((t) => t.what === manual!.title).length;
    closeTodo(openManualId!, "dropped", "测试跳过本期手动周期");
    const afterRespawn = spawnDueRecurringTodos(now, manual!.id);
    for (const nid of afterRespawn) {
      createdIds.push(nid);
      assert.notEqual(
        listTodos(200).find((t) => t.id === nid)?.dueAt,
        listTodos(200).find((t) => t.id === openManualId)?.dueAt,
        "跳过本期后不得重新生成同一天的实例",
      );
    }
    assert.ok(beforeCount >= 1);
  } finally {
    for (const id of createdIds) {
      try { closeTodo(id, "dropped", "测试清理"); } catch {  }
    }
    _setRecurringTodosDir(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
