import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { _resetDeviceResilienceForTest, getDeviceResilience } from "./deviceResilience";
import { _resetDeviceManifestsForTest, getFreshDeviceTelemetry } from "./manifest";
import { evaluateSceneCondition, diagnoseSceneConditions, parseCompiledScenes } from "./smartScenes";
import { getEnvironmentState } from "./envState";
import {
  _resetProtocolBridgesForTest,
  executeBridgeAction,
  extractJsonPath,
  extractReadingsFromPayload,
  isSafeLocalNetworkUrl,
  pollProtocolBridge,
  upsertProtocolBridge,
} from "./protocolBridge";

const T0 = Date.parse("2026-12-15T15:30:00+08:00");

function withTempBridge(fn: () => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-bridge-"));
  _resetDeviceResilienceForTest();
  _resetDeviceManifestsForTest(path.join(dir, "manifests.json"));
  _resetProtocolBridgesForTest(path.join(dir, "bridges.json"));
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      _resetProtocolBridgesForTest(null);
      _resetDeviceManifestsForTest(null);
      _resetDeviceResilienceForTest();
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("isSafeLocalNetworkUrl 严格放行局域网/回环，拦截公网与云元数据 SSRF", () => {
  assert.equal(isSafeLocalNetworkUrl("http://192.168.1.55/rpc/Switch.GetStatus?id=0"), true);
  assert.equal(isSafeLocalNetworkUrl("http://10.0.0.12:8080/status"), true);
  assert.equal(isSafeLocalNetworkUrl("http://172.16.4.20/json/state"), true);
  assert.equal(isSafeLocalNetworkUrl("http://127.0.0.1:9000/hook"), true);
  assert.equal(isSafeLocalNetworkUrl("http://shelly-desk.local/rpc/Switch.GetStatus"), true);

  assert.equal(isSafeLocalNetworkUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isSafeLocalNetworkUrl("https://example.com/api"), false);
  assert.equal(isSafeLocalNetworkUrl("http://8.8.8.8/test"), false);
  assert.equal(isSafeLocalNetworkUrl("file:///etc/passwd"), false);
});

test("extractJsonPath 与 extractReadingsFromPayload 兼容嵌套路径与数组索引", () => {
  const payload = {
    output: true,
    apower: 42.6,
    temperature: { tC: 31.2 },
    sensors: [{ val: 650 }],
  };
  assert.equal(extractJsonPath(payload, "temperature.tC"), 31.2);
  assert.equal(extractJsonPath(payload, "sensors[0].val"), 650);
  const readings = extractReadingsFromPayload(payload, {
    on: "output",
    powerW: "apower",
    tempC: "temperature.tC",
  });
  assert.deepEqual(readings, { on: true, powerW: 42.6, tempC: 31.2 });
});

test("Shelly 预设一键登记、轮询写入 Manifest 遥测、执行动作与离线退避闭环", async () => {
  await withTempBridge(async () => {
    const created = upsertProtocolBridge(
      {
        name: "书桌计量插座",
        preset: "shelly_gen2",
        baseUrl: "192.168.1.88",
        location: "书房",
      },
      T0,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.bridge.pollUrl, "http://192.168.1.88/rpc/Switch.GetStatus?id=0");
    assert.equal(created.bridge.actions.length, 2);

    const mockOkFetch = (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ output: true, apower: 12.5, voltage: 221, temperature: { tC: 33.4 } }),
      }) as unknown as Response) as typeof fetch;

    const polled = await pollProtocolBridge(created.bridge, { now: T0, fetcher: mockOkFetch });
    assert.equal(polled.ok, true);
    const telem = getFreshDeviceTelemetry(created.bridge.id, T0 + 1000);
    assert.equal(telem?.readings.powerW, 12.5);
    assert.equal(telem?.readings.on, true);

    const actOk = await executeBridgeAction(created.bridge.id, "turn_off", {}, { now: T0 + 2000, fetcher: mockOkFetch });
    assert.equal(actOk.ok, true);

    const mockFailFetch = (async () => {
      throw new Error("EHOSTUNREACH");
    }) as unknown as typeof fetch;
    const actFail = await executeBridgeAction(created.bridge.id, "turn_on", {}, {
      now: T0 + 5000,
      fromAutoScene: true,
      fetcher: mockFailFetch,
    });
    assert.equal(actFail.ok, false);
    assert.equal(actFail.skippedOffline, true);
    assert.equal(getDeviceResilience(created.bridge.id)?.state, "offline");

    const actSuppressed = await executeBridgeAction(created.bridge.id, "turn_on", {}, {
      now: T0 + 30_000,
      fromAutoScene: true,
      fetcher: mockOkFetch,
    });
    assert.equal(actSuppressed.ok, false);
    assert.equal(actSuppressed.skippedOffline, true);
  });
});

test("动态能力场景规则：device_reading 读取通用协议遥测、支持诊断与过期安全拦截", async () => {
  await withTempBridge(async () => {
    const created = upsertProtocolBridge(
      {
        name: "书桌计量插座",
        preset: "shelly_gen2",
        baseUrl: "192.168.1.88",
      },
      T0,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const mockFetch = (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ output: true, apower: 3.2, voltage: 220, temperature: { tC: 30 } }),
      }) as unknown as Response) as typeof fetch;
    await pollProtocolBridge(created.bridge, { now: T0, fetcher: mockFetch });

    const cond = {
      type: "device_reading" as const,
      deviceId: created.bridge.id,
      readingKey: "powerW",
      op: "<" as const,
      value: 5,
    };
    const env = getEnvironmentState(T0 + 5_000);
    assert.equal(evaluateSceneCondition(cond, env, new Map()), true);

    const staleEnv = getEnvironmentState(T0 + 20 * 60_000);
    assert.equal(evaluateSceneCondition(cond, staleEnv, new Map()), false);

    const compiled = parseCompiledScenes(
      JSON.stringify({
        ok: true,
        scenes: [
          {
            name: "低功率关插座",
            triggerMode: "auto",
            conditions: [cond],
            actions: [
              {
                deviceKey: created.bridge.id,
                alias: "书桌计量插座",
                entityId: `select.bridge_${created.bridge.id.replace(/[^a-zA-Z0-9_]+/g, "_")}`,
                domain: "select",
                service: "select_option",
                paramMode: "custom",
                customParams: { option: "turn_off" },
              },
            ],
          },
        ],
      }),
      [
        {
          deviceKey: created.bridge.id,
          alias: "书桌计量插座",
          riskTier: "normal",
          entities: [
            {
              entityId: `select.bridge_${created.bridge.id.replace(/[^a-zA-Z0-9_]+/g, "_")}`,
              domain: "select",
              friendlyName: "书桌计量插座 动作",
              state: "true",
              options: ["turn_on", "turn_off"],
            },
          ],
        },
      ],
      "当书桌计量插座功率低于5W时关闭插座",
      T0,
    );
    assert.equal(compiled.length, 1);
    assert.equal(compiled[0].conditions[0].type, "device_reading");
    const diags = diagnoseSceneConditions(compiled[0], env, new Map());
    assert.equal(diags[0].met, true);
    assert.match(diags[0].label, /书桌计量插座/);
    assert.match(diags[0].label, /3\.2W/);
  });
});
