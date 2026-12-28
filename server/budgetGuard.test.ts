import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowsCloudCall,
  budgetLevelOf,
  budgetModuleOfCaller,
  DEFAULT_BUDGET_MODULES,
  estimateCostCny,
  mergeStreamUsage,
  type BudgetGuardConfig,
} from "./budgetGuard";

test("💰 每日与月度预算护栏：交互对话永不拦截、月度超限熔断非豁免后台模块、流式 SSE usage 去重", () => {
  const cfg: BudgetGuardConfig = {
    enabled: true,
    softCapCny: 1.5,
    hardCapCny: 3.0,
    monthlyHardCapCny: 50,
    modules: { ...DEFAULT_BUDGET_MODULES },
  };

  assert.equal(budgetLevelOf(0.5, cfg, 10), "ok");
  assert.equal(budgetLevelOf(1.6, cfg, 10), "soft");
  assert.equal(budgetLevelOf(3.2, cfg, 10), "hard");
  assert.equal(budgetLevelOf(0.2, cfg, 55), "hard", "当日花费虽低但月度已超硬上限时必须熔断");

  assert.equal(allowsCloudCall("interactive", 10, cfg, "chat", 99), true);
  assert.equal(allowsCloudCall("background_low", 1.8, cfg, "pet_life", 12), false);
  assert.equal(allowsCloudCall("background_core", 1.8, cfg, "event_cards", 12), true);
  assert.equal(allowsCloudCall("background_core", 0.3, cfg, "event_cards", 52), false);
  assert.equal(allowsCloudCall("background_core", 0.3, cfg, "chat_todo", 52), true);
  assert.equal(budgetModuleOfCaller("screen_vision"), "vision_ambient");

  assert.equal(estimateCostCny(1_000_000, 100_000, 0, "Qwen/Qwen3.5-4B-siliconflow"), 0);
  const acc1 = mergeStreamUsage(null, { prompt_tokens: 1000, completion_tokens: 20, prompt_cache_hit_tokens: 800 }, "deepseek-chat");
  const acc2 = mergeStreamUsage(acc1, { prompt_tokens: 1000, completion_tokens: 65, prompt_cache_hit_tokens: 800 }, "deepseek-chat");
  assert.deepEqual(acc2, { promptTokens: 1000, completionTokens: 65, cachedTokens: 800, model: "deepseek-chat" });
});
