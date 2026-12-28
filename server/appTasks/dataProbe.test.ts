import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { evaluateMaterialChecklist, probeDataFile } from "./dataProbe";
import { initMemory } from "../memory";
import { addTodo, initTodos, todoById } from "../todos";
import { createTaskFolder } from "./folder";
import {
  acceptQuestEvidence,
  adoptQuestReport,
  confirmQuestMaterials,
  questPanel,
  setMaterialDebounceMsForTest,
  startQuests,
  tickQuests,
  type ResumeAgentJob,
} from "./quests";
import { fileEvidence } from "./questFiles";

test("🧪 结构探针：CSV 列名与行数精准提取，支持累积池联合核验缺列", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-probe-"));
  try {
    const f1 = path.join(dir, "baseline.csv");
    fs.writeFileSync(f1, "patient_id,age,sex,arm\n1,58,M,1\n2,62,F,0\n", "utf8");
    const p1 = await probeDataFile(f1);
    assert.ok(p1);
    assert.equal(p1.rowCount, 2);
    assert.deepEqual(p1.columns, ["patient_id", "age", "sex", "arm"]);

    const checklist = { expectedExts: [".csv", ".xlsx"], requiredColumns: ["age", "arm", "os_time", "event"] };
    const v1 = evaluateMaterialChecklist("IPD 个体数据", [{
      source: p1.fileName,
      kind: "file",
      text: p1.summaryText,
      ext: p1.ext,
      columns: p1.columns,
      rowCount: p1.rowCount,
    }], checklist);
    assert.equal(v1.status, "incomplete");
    assert.match(v1.missing.join("；"), /os_time/);
    assert.match(v1.missing.join("；"), /event/);

    const f2 = path.join(dir, "survival.csv");
    fs.writeFileSync(f2, "patient_id,os_time,event\n1,14.2,1\n2,22.0,0\n", "utf8");
    const p2 = await probeDataFile(f2);
    assert.ok(p2);
    const v2 = evaluateMaterialChecklist("IPD 个体数据", [
      { source: p1.fileName, kind: "file", text: p1.summaryText, ext: p1.ext, columns: p1.columns, rowCount: p1.rowCount },
      { source: p2.fileName, kind: "file", text: p2.summaryText, ext: p2.ext, columns: p2.columns, rowCount: p2.rowCount },
    ], checklist);
    assert.equal(v2.status, "hard_pass");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧪 二进制统计数据集（.rds / .sav）：魔数校验合法后归入 soft_match 走主人确认卡", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-bin-"));
  try {
    const rds = path.join(dir, "ipd_trial.rds");
    fs.writeFileSync(rds, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x03]));
    const pr = await probeDataFile(rds);
    assert.ok(pr);
    assert.equal(pr.validHeader, true);
    assert.equal(pr.opaqueBinary, true);

    const v = evaluateMaterialChecklist("需要 IPD 数据", [{
      source: pr.fileName,
      kind: "file",
      text: pr.summaryText,
      ext: pr.ext,
      columns: [],
      opaqueBinary: true,
    }], { requiredColumns: ["os_time", "event"] });
    assert.equal(v.status, "soft_match");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔁 代码/科研 RPG 完整接力：dsh 报缺 IPD → 缺列拦截 → 补齐防抖 → 自动重拉 dsh 续跑", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rpg-"));
  const oldDb = process.env.MEMORY_DB_PATH;
  process.env.MEMORY_DB_PATH = path.join(dir, "mem.db");
  const resumedJobs: ResumeAgentJob[] = [];
  const bubbles: string[] = [];
  try {
    initMemory();
    initTodos();
    setMaterialDebounceMsForTest(30);
    startQuests(
      () => {},
      (s) => bubbles.push(s),
      (job) => {
        resumedJobs.push(job);
        return true;
      },
    );

    const tid = addTodo({ what: "完成 MAIC 匹配调整间接比较计算", origin: "told", discharge: "on_say_done" });
    assert.ok(tid);
    const folder = createTaskFolder(path.join(dir, "tasks"), {
      appTask: "完成 MAIC 匹配调整间接比较计算",
      userTodo: "完成 MAIC 匹配调整间接比较计算",
      where: "研究群",
      fromMs: Date.now() - 3600_000,
      toMs: Date.now(),
      quote: "先把代码和数据抽取写好，缺 IPD 数据",
      agentName: "dsh",
      approvedAt: Date.now(),
      sources: [],
    });

    adoptQuestReport("todo:" + tid, "完成 MAIC 匹配调整间接比较计算", folder, "研究群", {
      status: "need_input",
      summary: "已完成文献数据抽取与 MAIC 脚本骨架，缺少 IPD 个体数据",
      produced: ["maic.R"],
      ask: {
        text: "请补发目标试验 IPD 个体数据（需含 age、arm、os_time、event）",
        kind: "file",
        who: "协作者",
        checklist: { expectedExts: [".csv", ".xlsx"], requiredColumns: ["age", "arm", "os_time", "event"] },
      },
      agent: "dsh",
      at: Date.now(),
    });

    let jobView = questPanel()!.jobs.find((j) => j.id === "todo:" + tid)!;
    assert.equal(jobView.stage, "waiting");
    assert.equal(jobView.asks.length, 1);
    const askId = jobView.asks[0].id;
    const childTodoId = jobView.asks[0].child;
    assert.equal(todoById(childTodoId)?.state, "open");

    const part1 = path.join(dir, "ipd_baseline.csv");
    fs.writeFileSync(part1, "id,age,arm\n1,55,1\n2,60,0\n", "utf8");
    const ev1 = await fileEvidence(part1);
    assert.ok(ev1);
    await acceptQuestEvidence(askId, ev1);

    jobView = questPanel()!.jobs.find((j) => j.id === "todo:" + tid)!;
    assert.equal(jobView.stage, "waiting");
    assert.match(jobView.reason, /os_time/);
    assert.equal(resumedJobs.length, 0);

    const part2 = path.join(dir, "ipd_survival.csv");
    fs.writeFileSync(part2, "id,os_time,event\n1,12.5,1\n2,18.0,0\n", "utf8");
    const ev2 = await fileEvidence(part2);
    assert.ok(ev2);
    await acceptQuestEvidence(askId, ev2);

    jobView = questPanel()!.jobs.find((j) => j.id === "todo:" + tid)!;
    assert.equal(jobView.stage, "settling");
    assert.equal(todoById(childTodoId)?.state, "done");

    await new Promise((r) => setTimeout(r, 50));
    await tickQuests();

    assert.equal(resumedJobs.length, 1);
    assert.equal(resumedJobs[0].agent, "dsh");
    assert.equal(resumedJobs[0].folder, folder);
    jobView = questPanel()!.jobs.find((j) => j.id === "todo:" + tid)!;
    assert.equal(jobView.stage, "running");
    assert.ok(bubbles.some((b) => b.includes("重新拉起 dsh")));

    const tid2 = addTodo({ what: "跑另一组生存模型", origin: "told", discharge: "on_say_done" });
    assert.ok(tid2);
    const folder2 = createTaskFolder(path.join(dir, "tasks"), {
      appTask: "跑另一组生存模型",
      userTodo: "跑另一组生存模型",
      where: "",
      fromMs: Date.now() - 3600_000,
      toMs: Date.now(),
      quote: "缺 R 对象数据",
      agentName: "dsh",
      approvedAt: Date.now(),
      sources: [],
    });
    adoptQuestReport("todo:" + tid2, "跑另一组生存模型", folder2, "", {
      status: "need_input",
      summary: "缺 .rds 数据",
      produced: [],
      ask: {
        text: "补发生存分析数据集",
        kind: "file",
        checklist: { expectedExts: [".rds"], requiredColumns: ["os_time"] },
      },
      agent: "dsh",
      at: Date.now(),
    });
    const askId2 = questPanel()!.jobs.find((j) => j.id === "todo:" + tid2)!.asks[0].id;
    const rdsFile = path.join(dir, "cohort.rds");
    fs.writeFileSync(rdsFile, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]));
    const evRds = await fileEvidence(rdsFile);
    assert.ok(evRds);
    await acceptQuestEvidence(askId2, evRds);
    await new Promise((r) => setTimeout(r, 50));
    await tickQuests();

    const job2 = questPanel()!.jobs.find((j) => j.id === "todo:" + tid2)!;
    assert.equal(job2.stage, "confirm_materials");
    assert.equal(resumedJobs.length, 1, "二进制未确认前绝不擅自续跑");

    const confirmed = await confirmQuestMaterials("todo:" + tid2);
    assert.equal(confirmed.ok, true);
    assert.equal(resumedJobs.length, 2, "主人确认后立刻重拉 dsh 续跑");
  } finally {
    setMaterialDebounceMsForTest(90_000);
    if (oldDb === undefined) delete process.env.MEMORY_DB_PATH;
    else process.env.MEMORY_DB_PATH = oldDb;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
