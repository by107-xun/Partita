import assert from "node:assert/strict";
import { test } from "node:test";
import { _resetShutdownForTest, registerShutdownHook, runGracefulShutdown } from "./shutdown";

test("🛑 优雅停机注册表：按 LIFO 顺序执行、隔离单点异常、且保证幂等防重入", () => {
  _resetShutdownForTest();
  try {
    const order: string[] = [];
    registerShutdownHook("sqlite_wal", () => { order.push("sqlite_wal"); });
    registerShutdownHook("broken_hook", () => {
      order.push("broken_hook");
      throw new Error("simulated close failure");
    });
    const unsub = registerShutdownHook("temp_hook", () => { order.push("temp_hook"); });
    unsub();
    registerShutdownHook("dsh_child", () => { order.push("dsh_child"); });

    const r1 = runGracefulShutdown("SIGTERM");
    assert.equal(r1.ran, true);
    assert.deepEqual(order, ["dsh_child", "broken_hook", "sqlite_wal"]);
    assert.deepEqual(r1.okHooks, ["dsh_child", "sqlite_wal"]);
    assert.equal(r1.failedHooks.length, 1);
    assert.equal(r1.failedHooks[0].name, "broken_hook");

    const r2 = runGracefulShutdown("exit");
    assert.equal(r2.ran, false);
    assert.equal(order.length, 3);
  } finally {
    _resetShutdownForTest();
  }
});
