import type { McpCandidateView, McpPresetView, McpServerView, StyleSamplesMsg, ToolRunView } from "../shared/protocol";
import { installPlan } from "./handInstall";
import { detectHands } from "./hands";
import type { McpCandidate } from "./mcp/McpDiscovery";
import { listMcpPresets, mcpCapabilities, mcpServerStates, readMcpConfig } from "./mcp/McpRegistry";
import { countStyleAnchors, listStyleSamples } from "./memory";
import { readSoul, SOUL_STYLE_HEADING } from "./persona";
import { recentToolRuns } from "./worklog";
export function handsView() {
  const n = readMcpConfig().length;
  return detectHands().map((h) => {
    const plan = installPlan(h.id);
    return {
      ...h,
      projectCount: h.canProject ? n : 0,
      installCmd: plan?.command ?? "",
      undoCmd: plan?.undo ?? "",
    };
  });
}
export function toolRunViews(limit = 60): ToolRunView[] {
  return recentToolRuns(Math.max(1, Math.min(200, Math.round(limit || 60)))).map((r) => ({
    id: r.id, tool: r.tool, arg: r.arg, ok: r.ok, ms: r.ms,
    summary: (r.ok ? r.result : r.note) || "",
    source: r.source, feedback: r.feedback, at: r.at,
  }));
}

export function mcpServerViews(): McpServerView[] {
  const caps = mcpCapabilities();
  return mcpServerStates().map((s) => ({
    ...s,
    transport: s.transport ?? "stdio",
    tools: caps.filter((c) => c.serverId === s.id).map((c) => ({
      id: c.id, name: c.name, description: c.description, risk: c.risk, trusted: c.trusted,
    })),
  }));
}

export function mcpPresetViews(): McpPresetView[] {
  return listMcpPresets();
}

export function candidateView(c: McpCandidate): McpCandidateView {
  return {
    id: c.id,
    transport: c.transport,
    command: c.command,
    args: c.args,
    ...(c.url ? { url: c.url } : {}),
    ...(c.presetId ? { presetId: c.presetId } : {}),
    source: c.source,
    ...c.evidence,
  };
}

export function styleView(): StyleSamplesMsg["payload"] {
  const soul = readSoul();
  const i = soul.indexOf(SOUL_STYLE_HEADING);
  const styleLine = i < 0 ? "" : (() => {
    const rest = soul.slice(i + SOUL_STYLE_HEADING.length);
    const j = rest.search(/\n##\s/);
    return (j < 0 ? rest : rest.slice(0, j)).trim();
  })();
  return { samples: listStyleSamples(), anchors: countStyleAnchors(), styleLine };
}
