import assert from "node:assert/strict";
import test from "node:test";
import {
  _resetUniversalFlowsForTest,
  getActiveUniversalFlow,
  getUniversalFlowQrPng,
  matchIntegrationFromText,
  startUniversalIntegrationFlow,
  submitUniversalIntegrationStep,
  type HaHttpAdapter,
} from "./haIntegrationFlow";

test("🌐 通用生态别名匹配：覆盖涂鸦、米家、HomeKit/Aqara、Matter、易来及 HA 内置 800+ handler", () => {
  assert.equal(matchIntegrationFromText("连接旁边的涂鸦 PIR")?.handler, "tuya");
  assert.equal(matchIntegrationFromText("接一个 Smart Life 传感器")?.handler, "tuya");
  assert.equal(matchIntegrationFromText("接入小米米家台灯")?.handler, "xiaomi_home");
  assert.equal(matchIntegrationFromText("连上 Aqara 网关")?.handler, "homekit_controller");
  assert.equal(matchIntegrationFromText("配对 Matter 插座")?.handler, "matter");
  assert.equal(matchIntegrationFromText("连接易来屏幕挂灯")?.handler, "yeelight");
  assert.equal(matchIntegrationFromText("接入 sonos 音箱", ["sonos", "tuya"])?.handler, "sonos");
  assert.equal(matchIntegrationFromText("连接旁边的 pir 设备", ["tuya", "xiaomi_home"]), null);
});

test("📱 涂鸦二维码全流程：填 User Code → HA 返回 QR 文本自动渲染 PNG → 扫完确认 → create_entry 完成", async () => {
  _resetUniversalFlowsForTest();
  let stepCount = 0;
  const adapter: HaHttpAdapter = {
    async request(method, apiPath, body) {
      if (method === "POST" && apiPath === "/api/config/config_entries/flow") {
        assert.deepEqual(body, { handler: "tuya" });
        return {
          status: 200,
          text: "",
          json: {
            type: "form",
            flow_id: "flow-tuya-1",
            handler: "tuya",
            step_id: "user",
            data_schema: [{ type: "string", name: "user_code", required: true, default: "" }],
            errors: {},
            description_placeholders: {},
          },
        };
      }
      if (method === "POST" && apiPath === "/api/config/config_entries/flow/flow-tuya-1") {
        stepCount++;
        if (stepCount === 1) {
          assert.deepEqual(body, { user_code: "TESTCODE99" });
          return {
            status: 200,
            text: "",
            json: {
              type: "form",
              flow_id: "flow-tuya-1",
              handler: "tuya",
              step_id: "scan",
              data_schema: [
                {
                  name: "QR",
                  required: false,
                  optional: true,
                  selector: {
                    qr_code: {
                      data: "tuyaSmart--qrLogin?token=EU_FAKE_TOKEN_12345",
                      scale: 5,
                      error_correction_level: "quartile",
                    },
                  },
                },
              ],
              errors: null,
              description_placeholders: null,
            },
          };
        }
        return {
          status: 200,
          text: "",
          json: {
            type: "create_entry",
            flow_id: "flow-tuya-1",
            handler: "tuya",
            title: "Tuya Smart",
          },
        };
      }
      return { status: 404, text: "not found", json: null };
    },
  };

  const s1 = await startUniversalIntegrationFlow(adapter, "tuya", 1000);
  assert.equal(s1.ok, true);
  assert.equal(s1.flow?.stepKind, "form");
  assert.equal(s1.flow?.fields[0]?.name, "user_code");
  assert.match(s1.flow?.helpTip || "", /用户代码/);

  const s2 = await submitUniversalIntegrationStep(adapter, "flow-tuya-1", { input: { user_code: "TESTCODE99" } }, 2000);
  assert.equal(s2.ok, true);
  assert.equal(s2.flow?.stepKind, "qr_scan");
  assert.ok(s2.flow?.qrDataUrl?.startsWith("data:image/png;base64,"));
  assert.ok(getUniversalFlowQrPng("flow-tuya-1")!.length > 100, "应缓存真实 PNG 二维码字节供接口直出");

  const s3 = await submitUniversalIntegrationStep(adapter, "flow-tuya-1", { input: {} }, 3000);
  assert.equal(s3.ok, true);
  assert.equal(s3.flow?.stepKind, "done");
  assert.equal(getActiveUniversalFlow(4000), null, "完成后应自动清理活跃流");
});

test("🔗 米家网页 OAuth 流程：自动跳过 EULA 与选区，明确提示米家走浏览器授权而非扫 HA 二维码", async () => {
  _resetUniversalFlowsForTest();
  let stage = 0;
  const adapter: HaHttpAdapter = {
    async request(method, apiPath) {
      if (method === "POST" && apiPath === "/api/config/config_entries/flow") {
        return {
          status: 200,
          text: "",
          json: { type: "form", flow_id: "flow-xm-1", handler: "xiaomi_home", step_id: "eula", data_schema: [] },
        };
      }
      if (method === "POST" && apiPath === "/api/config/config_entries/flow/flow-xm-1") {
        stage++;
        if (stage === 1) {
          return {
            status: 200,
            text: "",
            json: { type: "form", flow_id: "flow-xm-1", handler: "xiaomi_home", step_id: "auth_config", data_schema: [] },
          };
        }
        return {
          status: 200,
          text: "",
          json: {
            type: "form",
            flow_id: "flow-xm-1",
            handler: "xiaomi_home",
            step_id: "oauth",
            data_schema: [],
            description_placeholders: {
              link_left: '<a href="https://account.xiaomi.com/oauth2/authorize?client_id=test">login</a>',
            },
          },
        };
      }
      return { status: 404, text: "", json: null };
    },
  };

  const r = await startUniversalIntegrationFlow(adapter, "xiaomi_home", 1000);
  assert.equal(r.ok, true);
  assert.equal(r.flow?.stepKind, "oauth_link");
  assert.equal(r.flow?.needsCallbackUrl, true);
  assert.match(r.flow?.authUrl || "", /account\.xiaomi\.com/);
  assert.match(r.flow?.helpTip || "", /浏览器登录/);
  _resetUniversalFlowsForTest();
});
