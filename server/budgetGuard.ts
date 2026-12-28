import fs from "node:fs";
import type { BudgetModuleKey, BudgetModulePolicies, BudgetModulePolicy } from "../shared/protocol";
import { dataPath } from "./paths";

export type CallPriority = "interactive" | "background_core" | "background_low" | "background";

export interface BudgetGuardConfig {
  enabled: boolean;
  softCapCny: number;
  hardCapCny: number;
  monthlyHardCapCny?: number;
  modules?: BudgetModulePolicies;
}

export interface BudgetStatusView extends BudgetGuardConfig {
  todayCostCny: number;
  level: "ok" | "soft" | "hard";
  blockedToday: number;
}

export const DEFAULT_BUDGET_MODULES: BudgetModulePolicies = {
  todo_extract: "always",
  event_timeline: "hard",
  ambient_life: "soft",
  people_and_reply: "soft",
  vision_ambient: "hard",
};

const DEFAULT_CFG: BudgetGuardConfig = {
  enabled: true,
  softCapCny: 1.5,
  hardCapCny: 3.0,
  monthlyHardCapCny: 60,
  modules: { ...DEFAULT_BUDGET_MODULES },
};

const VALID_POLICIES = new Set<BudgetModulePolicy>(["always", "hard", "soft"]);
const MODULE_KEYS: readonly BudgetModuleKey[] = [
  "todo_extract",
  "event_timeline",
  "ambient_life",
  "people_and_reply",
  "vision_ambient",
];

function sanitizeModules(
  raw?: Partial<Record<string, unknown>>,
  base: BudgetModulePolicies = DEFAULT_BUDGET_MODULES,
): BudgetModulePolicies {
  const out: BudgetModulePolicies = { ...base };
  if (!raw || typeof raw !== "object") return out;
  for (const k of MODULE_KEYS) {
    const v = raw[k];
    if (typeof v === "string" && VALID_POLICIES.has(v as BudgetModulePolicy)) {
      out[k] = v as BudgetModulePolicy;
    }
  }
  return out;
}

export function budgetModuleOfCaller(caller?: string): BudgetModuleKey | null {
  const c = String(caller || "").trim().toLowerCase();
  if (!c) return null;
  if (/^(?:event_offers|social_todo|followup_referee|todo_worth|todo_dedup|chat_todo|recording_completion|parcel)/.test(c)) {
    return "todo_extract";
  }
  if (/^(?:event_todos|event_cards|extract|session|screenrec|arrival|summary)/.test(c)) {
    return "event_timeline";
  }
  if (/^(?:idle_thought|pet_life|proactive_chat|banter|diary|self_talk)/.test(c)) {
    return "ambient_life";
  }
  if (/^(?:people_guess|reply_suggest|meme|people_card|chat_card)/.test(c)) {
    return "people_and_reply";
  }
  if (/^(?:camera_ambient|screen_vision|vision|glance|desktop_guide)/.test(c)) {
    return "vision_ambient";
  }
  return null;
}

const FILE = () => dataPath("budget-guard.json");
let cachedCfg: BudgetGuardConfig | null = null;
let blockedDay = "";
let blockedCount = 0;

export interface ModelRatePerM {
  inputMiss: number;
  inputHit: number;
  output: number;
}

export function rateForModel(model: string): ModelRatePerM {
  const m = (model || "").toLowerCase();
  if (/qwen3\.5-4b/.test(m) && (m.includes("siliconflow") || m.startsWith("qwen/"))) {
    return { inputMiss: 0, inputHit: 0, output: 0 };
  }
  if (/glm-4-flash(?!x)/i.test(m)) return { inputMiss: 0, inputHit: 0, output: 0 };
  if (/glm-5\.3-flash|glm-4\.5-air|glm-4-flashx/i.test(m)) {
    return { inputMiss: 0.8, inputHit: 0.23, output: 2.8 };
  }
  if (/qwen3(?:\.[56])?-(?:30b|35b)-a3b|qwen-turbo|qwen-flash/i.test(m)) {
    return { inputMiss: 0.4, inputHit: 0.12, output: 1.6 };
  }
  if (/qwen.*-(?:7b|8b|9b|14b)/i.test(m)) {
    return { inputMiss: 0.35, inputHit: 0.12, output: 1.0 };
  }
  if (/reasoner|v4-pro/i.test(m)) {
    return { inputMiss: 4.0, inputHit: 0.5, output: 16.0 };
  }
  return { inputMiss: 2.0, inputHit: 0.04, output: 8.0 };
}

export function estimateCostCny(
  promptTokens: number,
  completionTokens: number,
  cachedTokens = 0,
  model = "deepseek-chat",
): number {
  const rate = rateForModel(model);
  const hit = Math.max(0, Math.min(promptTokens, cachedTokens));
  const miss = Math.max(0, promptTokens - hit);
  return (miss / 1e6) * rate.inputMiss + (hit / 1e6) * rate.inputHit + (Math.max(0, completionTokens) / 1e6) * rate.output;
}

export function getBudgetGuardConfig(): BudgetGuardConfig {
  if (cachedCfg) return { ...cachedCfg, modules: { ...(cachedCfg.modules ?? DEFAULT_BUDGET_MODULES) } };
  try {
    const raw = JSON.parse(fs.readFileSync(FILE(), "utf8")) as Partial<BudgetGuardConfig>;
    const soft = Number.isFinite(raw.softCapCny) ? Math.max(0.2, Math.min(200, Number(raw.softCapCny))) : DEFAULT_CFG.softCapCny;
    const hard = Number.isFinite(raw.hardCapCny) ? Math.max(soft + 0.2, Math.min(500, Number(raw.hardCapCny))) : Math.max(soft + 0.5, DEFAULT_CFG.hardCapCny);
    const monthly = Number.isFinite(raw.monthlyHardCapCny)
      ? Math.max(0, Math.min(5000, Number(raw.monthlyHardCapCny)))
      : DEFAULT_CFG.monthlyHardCapCny;
    cachedCfg = {
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_CFG.enabled,
      softCapCny: Number(soft.toFixed(2)),
      hardCapCny: Number(hard.toFixed(2)),
      monthlyHardCapCny: Number((monthly ?? 60).toFixed(2)),
      modules: sanitizeModules(raw.modules as Partial<Record<string, unknown>>),
    };
  } catch {
    cachedCfg = { ...DEFAULT_CFG, modules: { ...DEFAULT_BUDGET_MODULES } };
  }
  return { ...cachedCfg, modules: { ...(cachedCfg.modules ?? DEFAULT_BUDGET_MODULES) } };
}

export function saveBudgetGuardConfig(
  patch: Partial<Omit<BudgetGuardConfig, "modules">> & { modules?: Partial<BudgetModulePolicies> },
): BudgetGuardConfig {
  const cur = getBudgetGuardConfig();
  const enabled = typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled;
  const soft = Number.isFinite(patch.softCapCny) ? Math.max(0.2, Math.min(200, Number(patch.softCapCny))) : cur.softCapCny;
  const hard = Number.isFinite(patch.hardCapCny)
    ? Math.max(soft + 0.2, Math.min(500, Number(patch.hardCapCny)))
    : Math.max(soft + 0.2, cur.hardCapCny);
  const monthly = Number.isFinite(patch.monthlyHardCapCny)
    ? Math.max(0, Math.min(5000, Number(patch.monthlyHardCapCny)))
    : (cur.monthlyHardCapCny ?? DEFAULT_CFG.monthlyHardCapCny ?? 60);
  const modules = sanitizeModules(patch.modules as Partial<Record<string, unknown>>, cur.modules ?? DEFAULT_BUDGET_MODULES);
  cachedCfg = {
    enabled,
    softCapCny: Number(soft.toFixed(2)),
    hardCapCny: Number(hard.toFixed(2)),
    monthlyHardCapCny: Number(monthly.toFixed(2)),
    modules,
  };
  try {
    fs.writeFileSync(FILE(), JSON.stringify(cachedCfg, null, 2), "utf8");
  } catch {  }
  return { ...cachedCfg, modules: { ...modules } };
}

export function budgetLevelOf(
  todayCostCny: number,
  cfg = getBudgetGuardConfig(),
  monthCostCny?: number,
): "ok" | "soft" | "hard" {
  if (!cfg.enabled) return "ok";
  if (
    typeof cfg.monthlyHardCapCny === "number"
    && cfg.monthlyHardCapCny > 0
    && typeof monthCostCny === "number"
    && monthCostCny >= cfg.monthlyHardCapCny
  ) {
    return "hard";
  }
  if (todayCostCny >= cfg.hardCapCny) return "hard";
  if (todayCostCny >= cfg.softCapCny) return "soft";
  return "ok";
}

export function noteBudgetBlocked(day: string): void {
  if (blockedDay !== day) {
    blockedDay = day;
    blockedCount = 0;
  }
  blockedCount++;
}

export function budgetBlockedCount(day: string): number {
  return blockedDay === day ? blockedCount : 0;
}

export interface StreamUsageAcc {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  model?: string;
}

export function mergeStreamUsage(
  prev: StreamUsageAcc | null,
  usage: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    prompt_cache_hit_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown } | null;
  } | null | undefined,
  model?: string,
): StreamUsageAcc | null {
  if (!usage || typeof usage !== "object") return prev;
  const pt = Math.max(0, Number(usage.prompt_tokens ?? 0) || 0);
  const ct = Math.max(0, Number(usage.completion_tokens ?? 0) || 0);
  const cached = Math.max(
    0,
    Number(usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0) || 0,
  );
  if (pt === 0 && ct === 0 && cached === 0 && !prev) return null;
  return {
    promptTokens: Math.max(prev?.promptTokens ?? 0, pt),
    completionTokens: Math.max(prev?.completionTokens ?? 0, ct),
    cachedTokens: Math.max(prev?.cachedTokens ?? 0, cached),
    model: model || prev?.model,
  };
}

export function allowsCloudCall(
  priority: CallPriority,
  todayCostCny: number,
  cfg = getBudgetGuardConfig(),
  caller?: string,
  monthCostCny?: number,
): boolean {
  if (!cfg.enabled || priority === "interactive") return true;
  const level = budgetLevelOf(todayCostCny, cfg, monthCostCny);
  if (level === "ok") return true;
  const mod = budgetModuleOfCaller(caller);
  const policy = mod ? (cfg.modules?.[mod] ?? DEFAULT_BUDGET_MODULES[mod]) : null;
  if (policy === "always") return true;
  if (policy === "hard") return level !== "hard";
  if (policy === "soft") return false;
  if (level === "soft") {
    return priority === "background_core";
  }
  return false;
}
