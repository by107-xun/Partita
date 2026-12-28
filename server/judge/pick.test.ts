import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_MASS, type TokenProb, isConfident, pickFrom, tally, textOnly } from "./pick";

const T = (token: string, p: number): TokenProb => ({ token, p });

test("★★★ 同一选项的多个 token 变体要【相加】，不是覆盖", () => {
  const real: TokenProb[] = [
    T("SKIP", 0.4864), T("OK", 0.4746), T("SK", 0.0068),
    T("嗯", 0.0058), T("<think>", 0.0028), T(" SKIP", 0.0023),
  ];
  const t = tally(real, ["OK", "SKIP"] as const);
  assert.ok(Math.abs(t.get("SKIP")! - 0.4887) < 1e-4, `SKIP 应当是 0.4864+0.0023，实际 ${t.get("SKIP")}`);
  assert.ok(Math.abs(t.get("OK")! - 0.4746) < 1e-4);
  const pick = pickFrom(real, ["OK", "SKIP"] as const, "OK");
  assert.equal(pick.best, "SKIP", "真实答案是 SKIP，别再反过来");
  assert.ok(pick.confidence! > 0.5 && pick.confidence! < 0.52, `真边界就该是勉强过半，实际 ${pick.confidence}`);
});

test("大小写和空白都归一，不认识的 token 直接忽略", () => {
  const t = tally([T(" yes ", 0.6), T("YES", 0.1), T("这个", 0.3)], ["YES", "NO"] as const);
  assert.ok(Math.abs(t.get("YES")! - 0.7) < 1e-9);
  assert.equal(t.get("NO"), 0);
});

test("★ 明显的那些：把握接近 1", () => {
  const p = pickFrom([T("OK", 0.99), T("SKIP", 0.002)], ["OK", "SKIP"] as const, "OK");
  assert.equal(p.best, "OK");
  assert.ok(p.confidence! > 0.99);
  assert.equal(p.from, "logprobs");
});

test("★★★ 候选词没占住 → 不许硬凑概率，confidence 必须是 null", () => {
  const p = pickFrom([T("OK", 0.02), T("因为", 0.8), T("这", 0.15)], ["OK", "SKIP"] as const, "SKIP");
  assert.equal(p.best, "SKIP", "退回失效方向");
  assert.equal(p.confidence, null, "★ 不知道就说不知道，绝不用 1.0 顶替");
  assert.equal(p.p, null);
  assert.equal(p.from, "text");
  assert.ok(p.mass < MIN_MASS);
});

test("★★ 只有文字、没有分布 → 同样是 null，不是 1.0", () => {
  const p = textOnly("YES");
  assert.equal(p.best, "YES");
  assert.equal(p.confidence, null, "编一个置信度比没有置信度更糟：下游会拿它当真");
  assert.equal(p.from, "text");
});

test("★★★ 不知道 ≠ 有把握", () => {
  assert.equal(isConfident(textOnly("YES"), 0.8), false);
  assert.equal(isConfident(textOnly("YES"), 0), false, "门槛降到 0 也不算 —— null 就是 null");
});

test("isConfident 只在到门槛时为真", () => {
  const p = pickFrom([T("YES", 0.9), T("NO", 0.1)], ["YES", "NO"] as const, "YES");
  assert.equal(isConfident(p, 0.8), true);
  assert.equal(isConfident(p, 0.95), false);
});

test("三选一：归一化之后加起来是 1", () => {
  const p = pickFrom([T("YES", 0.2), T("NO", 0.5), T("WAIT", 0.28)], ["YES", "NO", "WAIT"] as const, "YES");
  assert.equal(p.best, "NO");
  const sum = Object.values(p.p!).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `实际 ${sum}`);
});

test("★ from 这一栏必须能分辨真概率和只有一个词 —— 那就是出身", () => {
  assert.equal(pickFrom([T("OK", 0.99)], ["OK", "SKIP"] as const, "OK").from, "logprobs");
  assert.equal(textOnly("OK").from, "text");
});
