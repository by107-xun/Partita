import fs from "node:fs";
import { dataPath } from "../paths";
import { lastLine } from "../work";
import { DSH_AGENT_ID, type TaskAgent, pickAgent, taskAgents } from "./agents";
import { appDayDiff, appHm, appMd, appTimeAt } from "../timezone";

export type AgentFailureKind = "quota_exhausted" | "rate_limited" | "account_restricted" | "auth_failed";

export interface AgentFailure {
  kind: AgentFailureKind;
  label: string;
  resetText: string;
  detail: string;
}

export interface AgentCooldown {
  agentId: string;
  agentName: string;
  kind: AgentFailureKind;
  reason: string;
  resetText: string;
  observedAt: number;
  until: number;
  lastLine: string;
}

export const FAILURE_LABEL: Record<AgentFailureKind, string> = {
  quota_exhausted: "额度耗尽",
  rate_limited: "请求限流",
  account_restricted: "账号受限",
  auth_failed: "认证失效",
};

export const DEFAULT_COOLDOWN_MIN: Record<AgentFailureKind, number> = {
  quota_exhausted: 300,
  rate_limited: 15,
  account_restricted: 1440,
  auth_failed: 30,
};

const MAX_COOLDOWN_MS = 7 * 86_400_000;
const MIN_COOLDOWN_MS = 60_000;

const ACCOUNT_RESTRICTED_PATTERNS: readonly RegExp[] = [
  /\byour account\s+(?:is\s+on\s+hold|can'?t\s+receive\s+replies|has\s+been\s+(?:suspended|disabled|banned|restricted)|is\s+(?:suspended|restricted|disabled))\b/i,
  /\bclaude\.ai\/restricted\b/i,
  /\baccount\s+(?:is\s+)?(?:on\s+hold|suspended|restricted|banned|disabled)\b/i,
  /账号(?:受限|已停用|被限制|暂时无法|冻结)/,
];

const QUOTA_PATTERNS: readonly RegExp[] = [
  /\byou(?:'|’)?ve hit your (?:session|usage|weekly|monthly|daily|token) limit\b/i,
  /\busageLimitExceeded\b/i,
  /\binsufficient[_ -]?(?:quota|balance|credits?)\b/i,
  /\b402\s+payment required\b/i,
  /\bquota (?:has been |is )?(?:exceeded|exhausted|depleted)\b/i,
  /\b(?:credits?|balance) (?:is |are )?(?:exhausted|depleted|insufficient)\b/i,
  /\b(?:exhausted|depleted|insufficient) (?:credits?|balance)\b/i,
  /\busage[_ -]limit[_ -]reached\b/i,
  /\bRESOURCE_EXHAUSTED\b/i,
  /\b(?:out of|hit (?:your |the )?)quota\b/i,
  /(?:额度|配额|余额)(?:不足|已用尽|耗尽|已耗尽|已达上限)/,
  /(?:已达到|超过)(?:当前)?(?:使用|会话|每日|每周|每月)?(?:额度|配额|限制)/,
];

const RATE_LIMIT_PATTERNS: readonly RegExp[] = [
  /\brate[_ -]?limit(?:ed|[_ -]?exceeded)?\b/i,
  /\btoo many requests\b/i,
  /\b(?:http|status|error)\s*[:=]?\s*429\b/i,
  /(?:请求|速率|频率)(?:限制|已达上限|过于频繁)/,
];

const AUTH_PATTERNS: readonly RegExp[] = [
  /\bthis API key has expired\b/i,
  /\binvalid[_ -]api[_ -]key\b/i,
  /\bAPI key (?:is |has )?(?:expired|invalid|revoked)\b/i,
  /\bauthentication[_ -]?failed\b/i,
  /\bauthentication\s+required\b/i,
  /\bUNAUTHENTICATED\b/i,
  /\bnot logged in\b/i,
  /\bplease\s+(?:run|log\s*in)\b.*\blogin\b/i,
  /(?:密钥|令牌|登录)(?:已过期|无效|失效)/,
];

const RESET_PATTERNS: readonly RegExp[] = [
  /\bresets?\s+(?:at\s+|on\s+|in\s+)?([^\r\n"'}{]{1,100})/i,
  /\btry again (?:at|in|after)\s+([^\r\n"'}{]{1,100})/i,
  /\bavailable again (?:at|in)\s+([^\r\n"'}{]{1,100})/i,
  /\bretry(?:[-_ ]after| after)\s*[:=]?\s*([^\r\n"'}{]{1,100})/i,
  /(?:恢复|重置)(?:时间)?\s*(?:为|在|[:：])\s*([^，。；;\r\n"'}{]{1,100})/,
];

function cleanResetText(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").split(/\s+[|·]\s+/)[0].replace(/[ .。；;,，:：]+$/, "").slice(0, 120);
}

export function extractResetTime(text: string): string {
  for (const re of RESET_PATTERNS) {
    const m = re.exec(text);
    if (m?.[1]) {
      const v = cleanResetText(m[1]);
      if (v) return v;
    }
  }
  return "";
}

export function detectAgentFailure(output: string): AgentFailure | null {
  const text = String(output || "").replace(/\0/g, "").slice(-40_000).trim();
  if (!text) return null;
  let kind: AgentFailureKind | null = null;
  if (ACCOUNT_RESTRICTED_PATTERNS.some((re) => re.test(text))) kind = "account_restricted";
  else if (QUOTA_PATTERNS.some((re) => re.test(text))) kind = "quota_exhausted";
  else if (RATE_LIMIT_PATTERNS.some((re) => re.test(text))) kind = "rate_limited";
  else if (AUTH_PATTERNS.some((re) => re.test(text))) kind = "auth_failed";
  if (!kind) return null;
  return {
    kind,
    label: FAILURE_LABEL[kind],
    resetText: extractResetTime(text),
    detail: lastLine(text),
  };
}

export function computeUnavailableUntil(kind: AgentFailureKind, resetText: string, now = Date.now()): number {
  const clamp = (ms: number) => Math.max(now + MIN_COOLDOWN_MS, Math.min(now + MAX_COOLDOWN_MS, ms));
  const text = resetText.trim();
  if (text) {
    const iso = /\b(20\d{2}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)\b/i.exec(text);
    if (iso) {
      const normalized = iso[1].replace(" ", "T");
      const parsed = Date.parse(normalized);
      if (Number.isFinite(parsed) && parsed > now) return clamp(parsed);
    }
    const rel = /(?:\bin\s+|\bafter\s+)?(\d{1,4})\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|秒|分钟|小时|天)(?:\s+later|后)?/i.exec(text);
    if (rel) {
      const n = Number(rel[1]);
      const u = rel[2].toLowerCase();
      if (Number.isFinite(n) && n > 0) {
        const mult = u.startsWith("day") || u === "天" ? 86_400_000
          : u.startsWith("hour") || u.startsWith("hr") || u === "小时" ? 3_600_000
          : u.startsWith("min") || u === "分钟" ? 60_000
          : 1_000;
        return clamp(now + n * mult);
      }
    }
    const clk = /\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i.exec(text);
    if (clk) {
      let h = Number(clk[1]);
      const min = Number(clk[2]);
      const mer = (clk[3] || "").toLowerCase();
      if (min <= 59 && (mer ? h >= 1 && h <= 12 : h >= 0 && h <= 23)) {
        if (mer) { h %= 12; if (mer === "pm") h += 12; }
        let cand = appTimeAt(now, h, min);
        if (cand <= now) cand = appTimeAt(now, h + 24, min);
        return clamp(cand);
      }
    }
  }
  return clamp(now + DEFAULT_COOLDOWN_MIN[kind] * 60_000);
}

export function formatCooldownUntil(until: number, now = Date.now()): string {
  const hm = appHm(until);
  const diff = appDayDiff(until, now);
  return diff <= 0 ? hm : diff === 1 ? `明天 ${hm}` : `${appMd(until)} ${hm}`;
}

let cooldownFileOverride: string | null = null;
let cache: Record<string, AgentCooldown> | null = null;
export function _setCooldownFileForTest(p: string | null): void { cooldownFileOverride = p; cache = null; }
const cooldownFile = () => cooldownFileOverride ?? dataPath("agent-cooldowns.json");

function loadCooldowns(): Record<string, AgentCooldown> {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(cooldownFile(), "utf8"));
    cache = j && typeof j === "object" && !Array.isArray(j) ? j as Record<string, AgentCooldown> : {};
  } catch { cache = {}; }
  return cache;
}

function saveCooldowns(map: Record<string, AgentCooldown>): void {
  cache = map;
  const p = cooldownFile();
  try {
    if (!Object.keys(map).length) { fs.rmSync(p, { force: true }); return; }
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) { console.warn("[路由兜底] 冷却状态没存上（不影响执行）：", e instanceof Error ? e.message : e); }
}

export function activeCooldowns(now = Date.now()): AgentCooldown[] {
  const map = loadCooldowns();
  let dirty = false;
  for (const [k, v] of Object.entries(map)) {
    if (!v || !Number.isFinite(v.until) || v.until <= now) { delete map[k]; dirty = true; }
  }
  if (dirty) saveCooldowns(map);
  return Object.values(map).sort((a, b) => a.until - b.until);
}

export function cooldownOf(agentId: string, now = Date.now()): AgentCooldown | null {
  return activeCooldowns(now).find((c) => c.agentId === agentId) ?? null;
}

export function recordAgentFailure(agentId: string, agentName: string, output: string, now = Date.now()): { failure: AgentFailure; cooldown: AgentCooldown } | null {
  const failure = detectAgentFailure(output);
  if (!failure) return null;
  const until = computeUnavailableUntil(failure.kind, failure.resetText, now);
  const cooldown: AgentCooldown = {
    agentId,
    agentName: agentName.replace(/（默认）$/, ""),
    kind: failure.kind,
    reason: failure.label,
    resetText: failure.resetText,
    observedAt: now,
    until,
    lastLine: failure.detail,
  };
  const map = { ...loadCooldowns(), [agentId]: cooldown };
  saveCooldowns(map);
  console.log(`[路由兜底] 「${cooldown.agentName}」进入冷却（${cooldown.reason}，至 ${formatCooldownUntil(until, now)}）`);
  return { failure, cooldown };
}

export function clearAgentCooldown(agentId: string): boolean {
  const map = loadCooldowns();
  if (!map[agentId]) return false;
  const next = { ...map };
  delete next[agentId];
  saveCooldowns(next);
  return true;
}

export function markAgentCooldownManual(
  agentId: string,
  agentName: string,
  reason = "手动标为无额度",
  durationMin = DEFAULT_COOLDOWN_MIN.quota_exhausted,
  now = Date.now(),
): AgentCooldown {
  const safeMin = Math.max(5, Math.min(7 * 1440, Math.round(durationMin || DEFAULT_COOLDOWN_MIN.quota_exhausted)));
  const cooldown: AgentCooldown = {
    agentId,
    agentName: agentName.replace(/（默认）$/, ""),
    kind: "quota_exhausted",
    reason: reason.trim().slice(0, 60) || "手动标为无额度",
    resetText: "",
    observedAt: now,
    until: now + safeMin * 60_000,
    lastLine: "控制台手动标记冷却",
  };
  const map = { ...loadCooldowns(), [agentId]: cooldown };
  saveCooldowns(map);
  console.log(`[路由兜底] 主人手动将「${cooldown.agentName}」标为冷却（${cooldown.reason}，至 ${formatCooldownUntil(cooldown.until, now)}）`);
  return cooldown;
}

export function fallbackEnabled(): boolean {
  return process.env.PARTITA_AGENT_FALLBACK !== "0";
}

function fallbackOrder(excludeIds: ReadonlySet<string>, agents: readonly TaskAgent[]): TaskAgent[] {
  const others = agents.filter((a) => !excludeIds.has(a.id) && a.id !== DSH_AGENT_ID);
  const dsh = agents.find((a) => a.id === DSH_AGENT_ID && !excludeIds.has(a.id));
  return dsh ? [...others, dsh] : others;
}

export function resolveDeliverAgent(
  preferredId: string | undefined,
  agents: readonly TaskAgent[] = taskAgents(),
  now = Date.now(),
): { agent: TaskAgent; skipped: { agent: TaskAgent; cooldown: AgentCooldown }[] } {
  const preferred = pickAgent(preferredId, agents);
  if (!fallbackEnabled()) return { agent: preferred, skipped: [] };
  const skipped: { agent: TaskAgent; cooldown: AgentCooldown }[] = [];
  const cd0 = cooldownOf(preferred.id, now);
  if (!cd0) return { agent: preferred, skipped };
  skipped.push({ agent: preferred, cooldown: cd0 });
  for (const cand of fallbackOrder(new Set([preferred.id]), agents)) {
    const cd = cooldownOf(cand.id, now);
    if (!cd) return { agent: cand, skipped };
    skipped.push({ agent: cand, cooldown: cd });
  }
  return { agent: preferred, skipped: [] };
}

export function nextFallbackAgent(
  failedAgentId: string,
  triedIds: ReadonlySet<string>,
  agents: readonly TaskAgent[] = taskAgents(),
  now = Date.now(),
  maxHops = 2,
): TaskAgent | null {
  if (!fallbackEnabled()) return null;
  const tried = new Set([...triedIds, failedAgentId]);
  if (tried.size > maxHops) return null;
  for (const cand of fallbackOrder(tried, agents)) {
    if (!cooldownOf(cand.id, now)) return cand;
  }
  return null;
}

export function continuationPrompt(folder: string, fromName: string, failure: AgentFailure, originalInput: string): string {
  const who = fromName.replace(/（默认）$/, "");
  const reset = failure.resetText ? `（预计恢复：${failure.resetText}）` : "";
  if (folder) {
    return `【自动接力】上一棒「${who}」因${failure.label}${reset}中止（最后一句：${failure.detail || "无"}）。请接着办任务文件夹「${folder}」：先读 任务书.md 和 交接.md 检查已有进展和半成品，核实后再继续，不要重复已完成的动作；照任务书做完并把成果放进「产出」，在 交接.md 记清本次接力做了什么。`;
  }
  const cleanOrig = originalInput.replace(/^【自动接力】[\s\S]*?原任务：/, "").trim();
  return `【自动接力】上一棒「${who}」因${failure.label}${reset}中止，现改由你继续完成。请先检查工作目录现状，勿盲信半成品或重复不可逆操作。\n原任务：${cleanOrig}`;
}

const TRACK_TTL_MS = 2 * 3_600_000;
const handoffTried = new Map<string, { tried: Set<string>; at: number }>();

export function _resetHandoffTrackerForTest(): void { handoffTried.clear(); }

export function handoffKeyOf(folder: string, input: string): string {
  if (folder.trim()) return `dir:${folder.trim().toLowerCase()}`;
  const clean = input.replace(/^【自动接力】[\s\S]*?原任务：/, "").trim().slice(0, 120);
  return clean ? `in:${clean}` : "";
}

export function planAutoFallback(
  failedAgentId: string,
  failedAgentName: string,
  failure: AgentFailure,
  folder: string,
  originalInput: string,
  agents: readonly TaskAgent[] = taskAgents(),
  now = Date.now(),
): { next: TaskAgent; instruction: string } | null {
  if (failure.kind === "quota_exhausted") return null;
  for (const [k, v] of handoffTried) if (now - v.at > TRACK_TTL_MS) handoffTried.delete(k);
  const key = handoffKeyOf(folder, originalInput);
  if (!key) return null;
  const entry = handoffTried.get(key) ?? { tried: new Set<string>(), at: now };
  entry.tried.add(failedAgentId);
  entry.at = now;
  handoffTried.set(key, entry);
  const next = nextFallbackAgent(failedAgentId, entry.tried, agents, now);
  if (!next) return null;
  entry.tried.add(next.id);
  return {
    next,
    instruction: continuationPrompt(folder, failedAgentName, failure, originalInput),
  };
}
