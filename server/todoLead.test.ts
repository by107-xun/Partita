import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chooseLead, commonLead, explicitLead, habitLead, noteLeadHabit, resetLeadHabitsForTest } from "./todoLead";
import { DEFAULT_LEAD_MIN } from "./todoLogic";

const fresh = () => resetLeadHabitsForTest(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-lead-")), "h.json"));

test("⏳ 他亲口说的：各种说法；「提前半小时到」不算", () => {
  assert.equal(explicitLead("三点开会，提前半小时提醒我"), 30);
  assert.equal(explicitLead("提前十分钟叫我"), 10);
  assert.equal(explicitLead("提前 20 分钟提醒"), 20);
  assert.equal(explicitLead("提前两个小时告诉我"), 120);
  assert.equal(explicitLead("提前一个半小时提醒我"), 90);
  assert.equal(explicitLead("提前一刻钟喊我"), 15);
  assert.equal(explicitLead("提醒我提前四十五分钟"), 45);
  assert.equal(explicitLead("到点再提醒我"), 0);
  assert.equal(explicitLead("提前半小时到会场"), null);
  assert.equal(explicitLead("明天开会"), null);
});

test("⏳ 常规：不同的事不一样；认不出就是不知道", () => {
  assert.equal(commonLead("赶飞机"), 180);
  assert.equal(commonLead("去会议室开会"), 25);
  assert.equal(commonLead("吃药"), 10);
  assert.equal(commonLead("给老周打电话"), 5);
  assert.equal(commonLead("交报告"), 60);
  assert.equal(commonLead("看交通路线"), null);
  assert.equal(commonLead("整理桌面"), null);
});

test("⏳ 先后顺序：他说的 > 习惯 > 模型 > 常规 > 固定值", () => {
  fresh();
  assert.deepEqual(chooseLead({ what: "整理桌面" }), { lead: DEFAULT_LEAD_MIN, from: "固定值" });
  assert.deepEqual(chooseLead({ what: "开周会" }), { lead: 25, from: "常规" });
  assert.deepEqual(chooseLead({ what: "开周会", given: 40 }), { lead: 40, from: "模型" });
  noteLeadHabit("开组会", 10);
  assert.deepEqual(chooseLead({ what: "开周会", given: 40 }), { lead: 10, from: "习惯" });
  assert.deepEqual(chooseLead({ what: "开周会，提前一小时提醒我", given: 40 }), { lead: 60, from: "他说的" });
  assert.deepEqual(chooseLead({ what: "开周会", given: 45, byOwner: true }), { lead: 45, from: "他说的" });
  assert.deepEqual(chooseLead({ what: "开周会", note: "提前五分钟叫我" }), { lead: 5, from: "他说的" });
});

test("⏳ 习惯：取最近几次的中位数，只留最近 5 次；认不出类的只认同一件事；重启还在", () => {
  fresh();
  assert.equal(habitLead("开会"), null);
  for (const n of [10, 10, 20]) noteLeadHabit("开会", n);
  assert.equal(habitLead("开组会"), 10);
  for (const n of [40, 40, 40, 40]) noteLeadHabit("开会", n);
  assert.equal(habitLead("开会"), 40);
  noteLeadHabit("整理桌面", 3);
  assert.equal(habitLead("整理桌面"), 3);
  assert.equal(habitLead("整理书架"), null);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-lead-")), "h.json");
  resetLeadHabitsForTest(file);
  noteLeadHabit("吃药", 7);
  resetLeadHabitsForTest(file);
  assert.equal(habitLead("吃药"), 7);
  fresh();
});
