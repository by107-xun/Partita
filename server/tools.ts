import { searchEnabled } from "./search";
import { canSeeScreenCached } from "./capabilityView";
import { AGENT_HUB_WORK_DESCRIPTION, agentHubWorkSkill, listWorkSkills, scanInstalledApps } from "./work";
import { AGENT_HUB_CAPABILITY_ID } from "./agenthub/AgentHubWorkProvider";
import { listOpenSites } from "./openTarget";
import { mcpCapabilities, type McpCapability } from "./mcp/McpRegistry";
import { routeCapabilityByCap } from "./router/capabilities";
import { logToolRun, toolStats, type ToolRunInput } from "./worklog";

export type ToolRisk = "read" | "act";

export type ToolTransport = "local" | "registered" | "mcp" | "agenthub";

export interface ToolSpec {
  id: string;
  name: string;
  risk: ToolRisk;
  transport: ToolTransport;
  when: string;
  available(): boolean;
  detail?(): string;
}

const TOOLS: readonly ToolSpec[] = [
  {
    id: "search", name: "联网搜索", risk: "read", transport: "local",
    when: routeCapabilityByCap("search")!.when,
    available: () => searchEnabled(),
  },
  {
    id: "screen", name: "看屏幕", risk: "read", transport: "local",
    when: routeCapabilityByCap("look")!.when,
    available: () => canSeeScreenCached(),
  },
  {
    id: "open", name: "打开应用或网站", risk: "act", transport: "local",
    when: routeCapabilityByCap("open")!.when,
    available: () => true,
    detail: () => `${scanInstalledApps().length} 个应用 + ${listOpenSites().length} 个常用站点`,
  },
  {
    id: "work", name: "干活技能", risk: "act", transport: "registered",
    when: routeCapabilityByCap("skill")!.when,
    available: () => listWorkSkills().length > 0,
    detail: () => `${listWorkSkills().length} 条`,
  },
  {
    id: AGENT_HUB_CAPABILITY_ID, name: "AgentHub 长任务", risk: "act", transport: "agenthub",
    when: AGENT_HUB_WORK_DESCRIPTION,
    available: () => !!agentHubWorkSkill(),
    detail: () => "持久后台任务",
  },
];

function mcpRow(c: McpCapability): ToolSpec {
  return {
    id: c.id, name: c.name, risk: c.risk, transport: "mcp",
    when: c.description || `（这个工具没写说明，只有名字：${c.toolName}）`,
    available: () => true,
  };
}

export function listTools(): readonly ToolSpec[] {
  return [...TOOLS, ...mcpCapabilities().map(mcpRow)];
}
export function availableTools(): ToolSpec[] { return listTools().filter((t) => t.available()); }
export function findTool(id: string): ToolSpec | undefined { return listTools().find((t) => t.id === id); }

export function toolsBanner(): string {
  const on = TOOLS.filter((t) => t.available()).map((t) => `${t.name}${t.detail ? `(${t.detail()})` : ""}`);
  const off = TOOLS.filter((t) => !t.available()).map((t) => t.name);
  const mcp = mcpCapabilities().length;
  return `[工具] 能用的：${on.join("、") || "（暂无）"}${mcp ? `；MCP 带来 ${mcp} 个` : ""}${off.length ? `；没开的：${off.join("、")}` : ""}`;
}

export interface RunToolOptions<T> {
  source?: string;
  taskId?: string;
  summarize?: (value: T) => string;
}

export async function runTool<T>(
  id: string,
  arg: string,
  fn: () => Promise<T>,
  opts: RunToolOptions<T> = {},
): Promise<T> {
  const startedAt = Date.now();
  try {
    const value = await fn();
    recordToolRun(id, {
      arg, ok: true, ms: Date.now() - startedAt,
      result: opts.summarize?.(value) ?? "",
      source: opts.source, taskId: opts.taskId,
    });
    return value;
  } catch (e) {
    recordToolRun(id, {
      arg, ok: false, ms: Date.now() - startedAt,
      note: e instanceof Error ? e.message : String(e),
      source: opts.source, taskId: opts.taskId,
    });
    throw e;
  }
}

export function recordToolRun(id: string, input: Omit<ToolRunInput, "tool">): number {
  return logToolRun({ ...input, tool: id });
}

export function toolHistoryLine(id: string, days = 30, arg = ""): string {
  const s = toolStats(id, days, arg);
  if (!s.runs) return "";
  const bits = [`跑过 ${s.runs} 次成了 ${s.ok} 次`];
  if (s.bad) bits.push(`主人说过 ${s.bad} 次不对`);
  if (s.lastFailNote) bits.push(`上次失败：${s.lastFailNote.slice(0, 60)}`);
  return bits.join("；");
}
