import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSystemToolIntent, SYSTEM_TOOLS, TOOL_CHOICE_TTL_MS } from "./systemToolIntent";

test("🧭 智能系统工具意图：直接开 / 问在哪直接标注 / 我想开触发二选一确认与续答", () => {
  const cp = SYSTEM_TOOLS.find((s) => s.id === "control_panel")!;

  const ask = parseSystemToolIntent("我想开控制面板", null, 10_000);
  assert.deepEqual(ask, { kind: "ask_choice", tool: cp });

  const openFollow = parseSystemToolIntent("直接打开吧", { tool: cp, askedAt: 10_000 }, 20_000);
  assert.deepEqual(openFollow, { kind: "open_now", tool: cp });

  const guideFollow = parseSystemToolIntent("标注带我找吧", { tool: cp, askedAt: 10_000 }, 20_000);
  assert.equal(guideFollow?.kind, "guide_now");
  assert.equal(guideFollow?.tool.id, "control_panel");

  assert.equal(parseSystemToolIntent("直接打开吧", { tool: cp, askedAt: 10_000 }, 10_000 + TOOL_CHOICE_TTL_MS + 1000), null);

  const whereAsk = parseSystemToolIntent("控制面板在哪啊", null, 10_000);
  assert.equal(whereAsk?.kind, "guide_now");

  const direct = parseSystemToolIntent("帮我打开任务管理器", null, 10_000);
  assert.equal(direct?.kind, "open_now");
  assert.equal(direct?.tool.id, "task_manager");

  const reg = parseSystemToolIntent("直接打开注册表", null, 10_000);
  assert.equal(reg?.kind, "ask_choice");

  const bt = parseSystemToolIntent("我想看看现在我电脑都连了什么蓝牙设备", null, 10_000);
  assert.equal(bt?.kind, "ask_choice");
  assert.equal(bt?.tool.id, "bluetooth");

  assert.equal(parseSystemToolIntent("如果我打开了控制面板就熄屏", null, 10_000), null);
  assert.equal(parseSystemToolIntent("昨天室友把控制面板删了", null, 10_000), null);
});
