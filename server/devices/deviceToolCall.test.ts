import assert from "node:assert/strict";
import test from "node:test";
import {
  mightNeedDeviceToolCall,
  planDeviceToolCall,
  validateDeviceToolCall,
  type DeviceToolCallContext,
} from "./deviceToolCall";

test("🚦 设备 Tool-Call 轻量触发闸：普通闲聊 0 误触发，口语设备/扫码/副屏/活跃流精准放行", () => {
  const idle = { activeFlow: null, hasPendingDiscovery: false, recentContext: "" };
  assert.equal(mightNeedDeviceToolCall("今天中午吃什么呀", idle), false);
  assert.equal(mightNeedDeviceToolCall("刚才那集新三国真搞笑", idle), false);

  assert.equal(mightNeedDeviceToolCall("再推一下ha的码我来扫", idle), true);
  assert.equal(mightNeedDeviceToolCall("把桌边刚买的红外感应器弄进系统", idle), true);
  assert.equal(mightNeedDeviceToolCall("平板有点晃眼帮我弄暗点", idle), true);
  assert.equal(
    mightNeedDeviceToolCall("好了你看看行不行", {
      activeFlow: null,
      hasPendingDiscovery: false,
      recentContext: "用户：连接涂鸦 PIR\n回复：请扫副屏上的二维码",
    }),
    true,
  );
});

test("🛡️ Tool-Call 白名单校验：中文品牌归一化、拒绝幻觉工具名与非法副屏模式", () => {
  assert.deepEqual(
    validateDeviceToolCall({ tool: "start_ecosystem_onboarding", handler: "涂鸦", reason: "接入涂鸦" }),
    { tool: "start_ecosystem_onboarding", handler: "tuya", reuseCachedInput: true, reason: "接入涂鸦" },
  );
  assert.deepEqual(
    validateDeviceToolCall({ tool: "start_ecosystem_onboarding", handler: "胡编的品牌" }, ["tuya", "xiaomi_home"]),
    { tool: "ask_ecosystem_brand", reason: "unrecognized_handler" },
  );
  assert.deepEqual(
    validateDeviceToolCall({ tool: "control_desk_screen", mode: "dim", reason: "护眼" }),
    { tool: "control_desk_screen", mode: "dim", reason: "护眼" },
  );
  assert.deepEqual(
    validateDeviceToolCall({ tool: "control_desk_screen", mode: "explode_screen" }),
    { tool: "none", reason: "empty_desk_cmd" },
  );
  assert.deepEqual(
    validateDeviceToolCall({ tool: "rm_rf_everything" }),
    { tool: "none", reason: "unknown_tool" },
  );
});

test("🧠 Tool-Call 端到端路由：口语重推涂鸦码与夹杂口语的用户代码均能精准结构化提取", async () => {
  const baseCtx: DeviceToolCallContext = {
    activeFlow: null,
    cachedHandler: "tuya",
    hasCachedInputForHandler: true,
    hasPendingDiscovery: false,
    deskLive: true,
    deskMode: "normal",
    configuredDomains: ["xiaomi_home"],
    availableHandlers: ["tuya", "xiaomi_home", "yeelight"],
    recentContext: "用户：连接旁边的涂鸦 PIR",
  };

  const d1 = await planDeviceToolCall(
    async (req) => {
      assert.equal(typeof req.system, "string");
      assert.equal(typeof req.user, "string");
      assert.equal(req.json, true);
      return '{"tool":"start_ecosystem_onboarding","handler":"tuya","reuseCachedInput":true,"reason":"重推涂鸦扫码"}';
    },
    "刚才那个码过期了重新给我弄一个扫一下",
    baseCtx,
  );
  assert.deepEqual(d1, {
    tool: "start_ecosystem_onboarding",
    handler: "tuya",
    reuseCachedInput: true,
    reason: "重推涂鸦扫码",
  });

  const d2 = await planDeviceToolCall(
    async (req) => {
      assert.equal(typeof req.user, "string");
      return '{"tool":"submit_onboarding_step","fieldValue":"FAKECODE9","reason":"提取涂鸦用户代码"}';
    },
    "我刚打开手机看了一眼，用户代码好像是 FAKECODE9 你帮我填进去试试",
    {
      ...baseCtx,
      activeFlow: {
        flowId: "f-1",
        handler: "tuya",
        integrationName: "涂鸦智能 / Smart Life",
        stepId: "user",
        stepKind: "form",
        title: "接入 涂鸦智能 / Smart Life",
        helpTip: "",
        fields: [{ name: "user_code", label: "涂鸦 App 用户代码", inputType: "text", required: true }],
        createdAt: Date.now(),
      },
    },
  );
  assert.deepEqual(d2, {
    tool: "submit_onboarding_step",
    fieldValue: "FAKECODE9",
    reason: "提取涂鸦用户代码",
  });
});
