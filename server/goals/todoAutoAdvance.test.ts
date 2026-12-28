import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  _resetAutoAdvanceForTest,
  dismissAutoAdvanceRecord,
  getAutoAdvanceConfig,
  runTodoAutoAdvanceCycle,
  scoreTodoImportance,
  updateAutoAdvanceConfig,
  type AutoAdvanceDeps,
  type AutoAdvanceTodoInput,
} from "./todoAutoAdvance";
import { stitchTemplatePacks } from "../appTasks/templateStitch";

const DAYTIME = Date.parse("2026-12-15T14:00:00+08:00");

function withTempStore(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-auto-adv-"));
  const file = path.join(dir, "todo-auto-advance.json");
  _resetAutoAdvanceForTest(file);
  try {
    fn(dir);
  } finally {
    _resetAutoAdvanceForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("scoreTodoImportance 区分高价值交付物与线下体力活/高风险操作", () => {
  const urgentDeck: AutoAdvanceTodoInput = {
    id: 1,
    what: "完成导师组会中期答辩PPT汇报",
    dueAt: new Date(DAYTIME + 20 * 3_600_000).toISOString(),
    state: "open",
    originNote: "必须明早之前准备好",
  };
  const s1 = scoreTodoImportance(urgentDeck, { now: DAYTIME, hasTemplatePack: true, hasLocalFiles: true });
  assert.equal(s1.eligible, true);
  assert.equal(s1.kind, "deliverable");
  assert.equal(s1.tier, "high");
  assert.ok(s1.score >= 85);

  const parcel: AutoAdvanceTodoInput = {
    id: 2,
    what: "去楼下取快递",
    dueAt: new Date(DAYTIME + 3 * 3_600_000).toISOString(),
    state: "open",
  };
  const s2 = scoreTodoImportance(parcel, { now: DAYTIME });
  assert.equal(s2.eligible, false);
  assert.equal(s2.kind, "physical_only");

  const pay: AutoAdvanceTodoInput = {
    id: 3,
    what: "给财务转账付款",
    dueAt: new Date(DAYTIME + 3 * 3_600_000).toISOString(),
    state: "open",
  };
  const s3 = scoreTodoImportance(pay, { now: DAYTIME });
  assert.equal(s3.eligible, false);
  assert.equal(s3.kind, "risky");

  const localPrivate: AutoAdvanceTodoInput = {
    id: 4,
    what: "整理内部实验报告",
    dueAt: "",
    state: "open",
    originNote: "仅本机",
  };
  assert.equal(scoreTodoImportance(localPrivate, { now: DAYTIME }).eligible, false);
});

test("runTodoAutoAdvanceCycle 遵守每日限额、重要度阈值与单条冷却，并附带多页模板拼合", () => {
  withTempStore((dir) => {
    updateAutoAdvanceConfig({ enabled: true, dailyCap: 2, minScore: 55, createPrepFolder: true }, DAYTIME);
    assert.equal(getAutoAdvanceConfig(DAYTIME).dailyCap, 2);

    const packs = stitchTemplatePacks(
      [
        {
          id: 1,
          channel: "phone",
          fromMs: DAYTIME - 600_000,
          statement: "截图：PPT 模板。图上的字：「中期答辩模板.pptx\n1/2\n封面与研究背景」",
        },
        {
          id: 2,
          channel: "phone",
          fromMs: DAYTIME - 540_000,
          statement: "截图：PPT 模板。图上的字：「2/2\n实验结果与后续计划」",
        },
      ],
      { now: DAYTIME },
    );

    const createdFolders: string[] = [];
    const deps: AutoAdvanceDeps = {
      findReadyFiles: () => [
        { path: path.join(dir, "实验数据.xlsx"), name: "实验数据.xlsx", dir, size: 1024, clue: "实验数据", where: "name", final: false, mtime: DAYTIME - 1000 },
      ],
      findTemplateFiles: () => [],
      findTemplatePacks: (q) => (q.includes("答辩") ? packs : []),
      recentClues: () => [{ at: DAYTIME - 3600_000, source: "微信群", text: "答辩要求控制在10分钟以内" }],
      hasTaskFolder: () => false,
      createPrepFolder: (todo) => {
        const p = path.join(dir, `task-${todo.id}`);
        createdFolders.push(p);
        return p;
      },
    };

    const todos: AutoAdvanceTodoInput[] = [
      { id: 101, what: "准备中期答辩PPT汇报", dueAt: new Date(DAYTIME + 18 * 3_600_000).toISOString(), state: "open" },
      { id: 102, what: "调研竞品方案并整理提纲", dueAt: new Date(DAYTIME + 48 * 3_600_000).toISOString(), state: "open" },
      { id: 103, what: "编写结题总结报告", dueAt: new Date(DAYTIME + 36 * 3_600_000).toISOString(), state: "open" },
      { id: 104, what: "拿外卖", dueAt: new Date(DAYTIME + 3_600_000).toISOString(), state: "open" },
    ];

    const r1 = runTodoAutoAdvanceCycle({ now: DAYTIME, todos, deps });
    assert.equal(r1.ran, true);
    assert.equal(r1.advanced?.todoId, 101);
    assert.equal(r1.advanced?.mode, "prep_folder");
    assert.equal(r1.advanced?.templatePages, 2);
    assert.equal(createdFolders.length, 1);

    const r2 = runTodoAutoAdvanceCycle({ now: DAYTIME + 60_000, todos, deps });
    assert.equal(r2.ran, true);
    assert.equal(r2.advanced?.todoId, 103);

    const r3 = runTodoAutoAdvanceCycle({ now: DAYTIME + 120_000, todos, deps });
    assert.equal(r3.ran, false);
    assert.equal(r3.reason, "daily_cap_reached");

    const lateNight = Date.parse("2026-12-16T01:30:00+08:00");
    const rNight = runTodoAutoAdvanceCycle({ now: lateNight, todos, deps });
    assert.equal(rNight.ran, false);
    assert.equal(rNight.reason, "quiet_hours");

    assert.equal(dismissAutoAdvanceRecord(r1.advanced!.id, DAYTIME), true);
  });
});
