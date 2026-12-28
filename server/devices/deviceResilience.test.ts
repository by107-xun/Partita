import assert from "node:assert/strict";
import test from "node:test";
import {
  _resetDeviceResilienceForTest,
  getDeviceResilience,
  listDeviceResilienceSnapshot,
  recordDeviceFailure,
  recordDeviceOffline,
  recordDeviceSuccess,
  shouldSuppressAutoAction,
} from "./deviceResilience";

const T0 = Date.parse("2026-12-15T15:00:00+08:00");

test("deviceResilience 连续失败按指数退避，成功心跳即刻清零恢复", () => {
  _resetDeviceResilienceForTest();
  const key = "bridge:shelly_plug_1";

  assert.equal(shouldSuppressAutoAction(key, T0).suppress, false);

  const f1 = recordDeviceFailure(key, "ECONNREFUSED", T0);
  assert.equal(f1.state, "degraded");
  assert.equal(f1.backoffUntil, T0 + 60_000);
  assert.equal(shouldSuppressAutoAction(key, T0 + 30_000).suppress, true);
  assert.equal(shouldSuppressAutoAction(key, T0 + 61_000).suppress, false);

  recordDeviceFailure(key, "timeout", T0 + 65_000);
  const f3 = recordDeviceFailure(key, "timeout", T0 + 250_000);
  assert.equal(f3.state, "offline");
  assert.equal(f3.backoffUntil, T0 + 250_000 + 10 * 60_000);
  assert.equal(shouldSuppressAutoAction(key, T0 + 300_000).suppress, true);

  const ok = recordDeviceSuccess(key, T0 + 310_000);
  assert.equal(ok.state, "online");
  assert.equal(ok.consecutiveFails, 0);
  assert.equal(shouldSuppressAutoAction(key, T0 + 311_000).suppress, false);
});

test("deviceResilience 明确离线静默抑制自动场景并计入诊断快照", () => {
  _resetDeviceResilienceForTest();
  const key = "builtin:desk_screen";
  recordDeviceOffline(key, "副屏已断开", T0, 5 * 60_000);
  const g = shouldSuppressAutoAction(key, T0 + 60_000);
  assert.equal(g.suppress, true);
  assert.equal(g.state, "offline");
  assert.equal(getDeviceResilience(key)?.suppressedCount, 1);
  assert.equal(listDeviceResilienceSnapshot(T0 + 60_000)[0]?.inBackoff, true);
});
