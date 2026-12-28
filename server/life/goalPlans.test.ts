import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  _setSmartWatchersFileForTest,
  activeSmartWatchers,
  fulfillSmartWatcher,
  listSmartWatchers,
} from "../goals/smartWatchers";
import {
  _setGoalPlansFileForTest,
  activeLifeGoalPlans,
  createLifeGoalPlan,
  extractGoalPlanNextStepHints,
  reconcileGoalPlansWithSignals,
  setGoalPlanStepStatus,
  tryHandleGoalPlanChat,
} from "./goalPlans";
import { DEFAULT_LIFE_AUTONOMY_PREFS, emptyLifeRuntimeState, evaluateLifeAutonomy, type LifeAutonomySignals } from "./lifeAutonomy";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-goal-plans-test-"));
  _setGoalPlansFileForTest(path.join(tmpDir, "life-goal-plans.json"));
  _setSmartWatchersFileForTest(path.join(tmpDir, "smart-watchers.json"));
});

afterEach(() => {
  _setGoalPlansFileForTest(null);
  _setSmartWatchersFileForTest(null);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
});

test("Goal-to-Plan: 旅行目标自动拆 4 步并联动预挂 12306 车票盯守；车票履约后自动勾掉第 1 步并推进第 2 步", () => {
  const now = Date.parse("2026-01-05T10:00:00+08:00");
  const { plan, linkedTicketWatchId } = createLifeGoalPlan({
    rawGoal: "帮我规划一个1月24日去杭州短途旅行的计划",
    nowMs: now,
  });

  assert.equal(plan.category, "travel");
  assert.equal(plan.targetDateIso, "2026-01-24");
  assert.equal(plan.steps.length, 4);
  assert.equal(plan.steps[0].status, "active");
  assert.ok(linkedTicketWatchId, "出行目标含未来明确日期应自动挂起车票预售盯守");
  assert.equal(activeSmartWatchers().length, 1);

  fulfillSmartWatcher(linkedTicketWatchId!, {
    at: now + 86_400_000,
    summary: "1月24日 G7381 购票成功",
    carrierCode: "G7381",
    source: "手机短信",
  }, now + 86_400_000);

  const moves = reconcileGoalPlansWithSignals({
    smartWatchers: listSmartWatchers(),
    now: now + 86_400_000,
  });
  assert.equal(moves.length, 1);
  assert.equal(moves[0].planCompleted, false);

  const refreshed = activeLifeGoalPlans()[0];
  assert.equal(refreshed.steps[0].status, "done");
  assert.equal(refreshed.steps[1].status, "active");
  assert.match(refreshed.steps[1].title, /住宿/);
});

test("Goal-to-Plan: 自然语言建健身计划、查进度、口头确认完成一步并透传到 LifeAutonomy 卡", () => {
  const now = Date.parse("2026-01-05T18:00:00+08:00");
  const createdMsg = tryHandleGoalPlanChat("帮我安排一个4周跑步减脂健身计划", now);
  assert.ok(createdMsg && createdMsg.includes("已为主人创建多步生活目标"));

  const statusMsg = tryHandleGoalPlanChat("我的生活计划进度怎么样", now + 1000);
  assert.ok(statusMsg && statusMsg.includes("0/4"));

  const hints = extractGoalPlanNextStepHints(activeLifeGoalPlans(), now + 2000);
  assert.equal(hints.length, 1);

  const signals: LifeAutonomySignals = {
    now: now + 2000,
    tz: "Asia/Shanghai",
    privacyOn: false,
    busyOrQuiet: false,
    sleeping: false,
    homeState: "at_home",
    awayMinutes: 0,
    weather: null,
    readyParcelsCount: 0,
    readyParcelsPreview: [],
    activeHomeDevices: [],
    lastSleepMin: 460,
    stressLevel: "normal",
    hrAbovePersonalHigh: false,
    wristTempElevated: false,
    phoneBatteryPct: 80,
    watchBatteryPct: 80,
    chargingAtDesk: true,
    wishes: [],
    recurring: [],
    socialMilestones: [],
    goalPlanSteps: hints,
  };
  const evalRes = evaluateLifeAutonomy(signals, DEFAULT_LIFE_AUTONOMY_PREFS, emptyLifeRuntimeState(now + 2000));
  const card = evalRes.cards.find((c) => c.domain === "goalPlans");
  assert.ok(card);
  assert.equal(card.action?.kind, "complete_goal_step");
  assert.ok(card.action?.targetId?.includes(":"));

  const doneMsg = tryHandleGoalPlanChat("每周训练计划和课表时段已经安排好了", now + 60_000);
  assert.ok(doneMsg && doneMsg.includes("标为完成"));

  const p = activeLifeGoalPlans()[0];
  for (const s of p.steps) {
    if (s.status !== "done") setGoalPlanStepStatus(p.id, s.id, "done", "测试收尾", now + 120_000);
  }
  assert.equal(activeLifeGoalPlans().length, 0);
});
