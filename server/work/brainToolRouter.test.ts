import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeviceCapabilityProfile } from "../devices/capabilityProfiler";
import { _setExecutorDir } from "./supervisedExecutor";
import { mightNeedBrainTool, tryBrainToolOrchestrator } from "./brainToolRouter";

const MOCK_PROFILES: DeviceCapabilityProfile[] = [
  {
    deviceKey: "lamp_1",
    alias: "书房灯",
    source: "ai_profiled",
    profiledAt: 1,
    summary: "护眼台灯",
    primitivesPresent: ["power", "level"],
    entities: [
      { entityId: "light.study_lamp", domain: "light", primitive: "power", label: "主灯亮度", writable: true, min: 0, max: 100, unit: "%" },
      { entityId: "sensor.charger_w", domain: "sensor", primitive: "metric", label: "总功率", writable: false, unit: "W" },
    ],
  },
];

test("🧠🧰 主对话原生 Tool Calling 编排：闲聊零开销跳过、设备调光直控、越界拦截与受控预案触发", async () => {
  assert.equal(mightNeedBrainTool("今天天气真不错啊"), false, "纯闲聊必须毫秒跳过");
  assert.equal(mightNeedBrainTool("把书房灯调成看电影氛围"), true);

  const callsSent: Array<{ d: string; s: string; data: Record<string, unknown> }> = [];
  const note = await tryBrainToolOrchestrator("把书房灯调成看电影氛围", {
    profiles: MOCK_PROFILES,
    judge: async () => JSON.stringify({
      calls: [{ name: "control_smart_device", arguments: { entityId: "light.study_lamp", action: "set_level", value: 20, reason: "看电影调暗" } }],
    }),
    executeDeviceService: async (d, s, data) => { callsSent.push({ d, s, data }); return true; },
  });
  assert.ok(note && note.includes("智能硬件工具已执行"));
  assert.equal(callsSent.length, 1);
  assert.equal(callsSent[0].data.brightness_pct, 20);

  const badNote = await tryBrainToolOrchestrator("把书房灯调亮到最大", {
    profiles: MOCK_PROFILES,
    judge: async () => JSON.stringify({
      calls: [{ name: "control_smart_device", arguments: { entityId: "light.study_lamp", action: "set_level", value: 250 } }],
    }),
    executeDeviceService: async () => { throw new Error("绝不应该执行"); },
  });
  assert.ok(badNote && badNote.includes("工具校验拦截"));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-bt-"));
  _setExecutorDir(tmp);
  try {
    const execNote = await tryBrainToolOrchestrator("帮我准备好本周作业提交预案", {
      profiles: MOCK_PROFILES,
      dryRun: true,
      judge: async () => JSON.stringify({
        calls: [{ name: "start_supervised_run", arguments: { goal: "本周作业提交" } }],
      }),
    });
    assert.ok(execNote && execNote.includes("受控代办预案已生成") && execNote.includes("批复"));
  } finally {
    _setExecutorDir(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🧠🔄 多步 ReAct 闭环：查明早课表与天气 → 见下雨自动调提前量并生成受控预案（3 步收敛）", async () => {
  const promptText = "看下明早课表和天气，如果下雨就把早八提前15分钟并准备预案";
  assert.equal(mightNeedBrainTool(promptText), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-react-"));
  _setExecutorDir(tmp);
  try {
    let stepCalls = 0;
    const leadEdits: Array<{ id: number; lead: number; reason: string }> = [];
    const fixedNow = Date.parse("2026-12-16T12:00:00+08:00");

    const note = await tryBrainToolOrchestrator(promptText, {
      profiles: MOCK_PROFILES,
      now: fixedNow,
      dryRun: true,
      getTimetable: () => [{ id: "c1", weekday: 4, start: "08:00", end: "09:40", course: "统计分析实务", place: "A201", source: "手打", createdAt: fixedNow }],
      getOpenTodos: () => [{
        id: 201,
        what: "早八统计分析实务上课",
        dueAt: "2026-12-17T08:00:00+08:00",
        leadMin: 20,
        state: "open",
        discharge: "at_time",
        createdAt: "2026-12-16T10:00:00+08:00",
      } as never],
      getWeather: async () => ({
        tempC: 9,
        lowC: 6,
        highC: 11,
        code: "rain",
        label: "小雨",
        updatedAt: fixedNow,
      }),
      updateTodoLead: (id, lead, reason) => {
        leadEdits.push({ id, lead, reason });
        return true;
      },
      judge: async ({ user }) => {
        stepCalls++;
        if (stepCalls === 1) {
          return JSON.stringify({
            done: false,
            calls: [
              { name: "query_timetable_and_todos", arguments: { dayOffset: 1 } },
              { name: "query_weather_snapshot", arguments: {} },
            ],
          });
        }
        if (stepCalls === 2) {
          assert.ok(user.includes("小雨") && user.includes("#201"), "第二步应携带真实观察结果");
          return JSON.stringify({
            done: true,
            calls: [
              { name: "update_todo_lead", arguments: { todoId: 201, deltaMin: 15, reason: "明早有雨多留出门时间" } },
              { name: "start_supervised_run", arguments: { todoId: 201, goal: "明早统计分析实务带伞与资料预案" } },
            ],
          });
        }
        return JSON.stringify({ done: true, calls: [] });
      },
    });

    assert.equal(stepCalls, 2, "查询+联动执行两轮内应精准收敛");
    assert.equal(leadEdits.length, 1);
    assert.equal(leadEdits[0].id, 201);
    assert.equal(leadEdits[0].lead, 35, "原 20 分钟 + 15 分钟 = 35 分钟");
    assert.ok(note && note.includes("天气查询") && note.includes("待办提前量已调节") && note.includes("受控代办预案已生成"));

    const approved = await tryBrainToolOrchestrator("批复放行", {
      profiles: MOCK_PROFILES,
      dryRun: true,
      judge: async () => { throw new Error("零延迟快车道绝不应调模型"); },
    });
    assert.ok(approved && approved.includes("跨端远程批复已完成"));

    const brief = await tryBrainToolOrchestrator("来一份早间简报", {
      profiles: MOCK_PROFILES,
      now: fixedNow,
      getTimetable: () => [{ id: "c2", weekday: 3, start: "09:55", end: "11:35", course: "统计分析实务", place: "A201", source: "手打", createdAt: fixedNow }],
      getOpenTodos: () => [],
      getWeather: async () => ({ tempC: 12, code: "clear", label: "晴", updatedAt: fixedNow }),
      judge: async () => { throw new Error("简报快车道绝不应调模型"); },
    });
    assert.ok(brief && brief.includes("今日出发简报") && brief.includes("统计分析实务"));
  } finally {
    _setExecutorDir(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
