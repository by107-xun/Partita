import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DSH_AGENT_ID, type TaskAgent } from "./agents";
import { appHm } from "../timezone";
import {
  _resetHandoffTrackerForTest,
  _setCooldownFileForTest,
  activeCooldowns,
  clearAgentCooldown,
  computeUnavailableUntil,
  continuationPrompt,
  cooldownOf,
  detectAgentFailure,
  extractResetTime,
  planAutoFallback,
  recordAgentFailure,
  resolveDeliverAgent,
} from "./fallback";

const NOW = Date.parse("2026-11-20T10:00:00+08:00");
const AGENTS: TaskAgent[] = [
  { id: DSH_AGENT_ID, name: "dsh（默认）" },
  { id: "skill:claude", name: "干活的手", skill: { id: "claude", name: "干活的手", desc: "", kind: "agent", target: "claude -p \"{输入}\"", cwd: "", confirm: false, timeoutSec: 0, updatedAt: "" } },
  { id: "skill:codex", name: "备选助手", skill: { id: "codex", name: "备选助手", desc: "", kind: "agent", target: "codex \"{输入}\"", cwd: "", confirm: false, timeoutSec: 0, updatedAt: "" } },
];

test("🛡️ 失败诊断：区分账号受限 / 额度耗尽 / 限流 / 认证失效，普通脚本错误不误判冷却", () => {
  assert.equal(detectAgentFailure("Your account is on hold and can't use Claude Code. View details: https://claude.ai/restricted")?.kind, "account_restricted");
  assert.equal(detectAgentFailure("Your account can't receive replies from Claude right now")?.kind, "account_restricted");
  const q = detectAgentFailure("Error: You've hit your session limit. Resets at 15:30.");
  assert.equal(q?.kind, "quota_exhausted");
  assert.equal(q?.resetText, "15:30");
  assert.equal(detectAgentFailure("HTTP 429 Too Many Requests. Retry-After: 20 minutes")?.kind, "rate_limited");
  assert.equal(detectAgentFailure("Error: invalid_api_key — this API key has expired")?.kind, "auth_failed");
  assert.equal(detectAgentFailure("RESOURCE_EXHAUSTED: Model quota exhausted")?.kind, "quota_exhausted");
  assert.equal(detectAgentFailure("UNAUTHENTICATED: authentication required")?.kind, "auth_failed");
  assert.equal(detectAgentFailure("SyntaxError: Unexpected token } at line 12\n退出码 1"), null, "普通代码报错不算账号故障");
  assert.equal(detectAgentFailure(""), null);
});

test("🛡️ 冷却时长解析：支持 ISO / 相对时长（中英文）/ 钟点，缺省回退按类型", () => {
  assert.equal(extractResetTime("额度已耗尽，恢复时间：2 小时后"), "2 小时后");
  assert.equal(computeUnavailableUntil("quota_exhausted", "2 小时后", NOW), NOW + 2 * 3_600_000);
  assert.equal(computeUnavailableUntil("rate_limited", "in 20 minutes", NOW), NOW + 20 * 60_000);
  assert.equal(computeUnavailableUntil("quota_exhausted", "2026-11-20T18:00:00+08:00", NOW), Date.parse("2026-11-20T18:00:00+08:00"));
  const clk = computeUnavailableUntil("quota_exhausted", "15:30", NOW);
  assert.equal(appHm(clk), "15:30");
  assert.equal(computeUnavailableUntil("rate_limited", "", NOW), NOW + 15 * 60_000);
  assert.equal(computeUnavailableUntil("account_restricted", "", NOW), NOW + 1440 * 60_000);
});

test("🛡️ 冷却落盘重启仍在、过期自清、成功或手动解除立清；派活自动跳过冷却智能体", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-cd-"));
  const file = path.join(dir, "cooldowns.json");
  _setCooldownFileForTest(file);
  _resetHandoffTrackerForTest();
  t.after(() => {
    _setCooldownFileForTest(null);
    _resetHandoffTrackerForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(resolveDeliverAgent("skill:claude", AGENTS, NOW).agent.id, "skill:claude");

  const rec = recordAgentFailure("skill:claude", "干活的手", "You've hit your usage limit. Try again in 30 minutes", NOW);
  assert.ok(rec);
  _setCooldownFileForTest(file);
  assert.equal(cooldownOf("skill:claude", NOW + 60_000)?.kind, "quota_exhausted");

  const r1 = resolveDeliverAgent("skill:claude", AGENTS, NOW + 60_000);
  assert.equal(r1.agent.id, "skill:codex");
  assert.equal(r1.skipped.length, 1);

  recordAgentFailure("skill:codex", "备选助手", "HTTP 429 Too Many Requests", NOW + 60_000);
  const r2 = resolveDeliverAgent("skill:claude", AGENTS, NOW + 120_000);
  assert.equal(r2.agent.id, DSH_AGENT_ID, "外援都冷却时退回 dsh 地板");
  assert.equal(r2.skipped.length, 2);

  assert.deepEqual(activeCooldowns(NOW + 40 * 60_000), []);
  assert.equal(resolveDeliverAgent("skill:claude", AGENTS, NOW + 40 * 60_000).agent.id, "skill:claude");

  recordAgentFailure("skill:claude", "干活的手", "Your account is on hold", NOW);
  assert.equal(clearAgentCooldown("skill:claude"), true);
  assert.equal(cooldownOf("skill:claude", NOW), null);
});

test("🛡️ 运行中失败自动接力：优先换健康备选，最后落 dsh，同一任务防环不反复来回跳", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-ho-"));
  _setCooldownFileForTest(path.join(dir, "cooldowns.json"));
  _resetHandoffTrackerForTest();
  t.after(() => {
    _setCooldownFileForTest(null);
    _resetHandoffTrackerForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const folder = "C:\\桌宠任务\\1120-星图汇总";
  const exhausted = detectAgentFailure("HTTP 402 Payment Required")!;
  assert.equal(exhausted.kind, "quota_exhausted");
  assert.equal(planAutoFallback("skill:claude", "干活的手", exhausted, folder, "整理星图数据", AGENTS, NOW), null);
  const fail1 = recordAgentFailure("skill:claude", "干活的手", "Your account is on hold", NOW)!.failure;
  const h1 = planAutoFallback("skill:claude", "干活的手", fail1, folder, "整理星图数据", AGENTS, NOW);
  assert.equal(h1?.next.id, "skill:codex");
  assert.match(h1!.instruction, /【自动接力】.*干活的手.*账号受限.*交接\.md/);

  const fail2 = recordAgentFailure("skill:codex", "备选助手", "rate limit exceeded", NOW + 5_000)!.failure;
  const h2 = planAutoFallback("skill:codex", "备选助手", fail2, folder, h1!.instruction, AGENTS, NOW + 5_000);
  assert.equal(h2?.next.id, DSH_AGENT_ID);

  const h3 = planAutoFallback(DSH_AGENT_ID, "dsh", fail2, folder, h2!.instruction, AGENTS, NOW + 10_000);
  assert.equal(h3, null);

  const plain = continuationPrompt("", "干活的手", fail1, h1!.instruction.replace(/任务文件夹.*/, "\n原任务：帮我写个整理脚本"));
  assert.match(plain, /原任务：/);
});
