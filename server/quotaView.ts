import { mcpCapabilities } from "./mcp/McpRegistry";
import { actRunsToday, DAY_ACT_CAP, quotaView, type QuotaView } from "./quota";
import { EXTERNAL_WRITE_TOOL_IDS } from "./writeActions";
export const AGENT_HUB_DISPATCH_TOOL_ID = "agenthub:dispatch";

function actCapIds(): string[] {
  return [
    ...mcpCapabilities().filter((c) => c.risk === "act").map((c) => c.id),
    AGENT_HUB_DISPATCH_TOOL_ID,
    ...EXTERNAL_WRITE_TOOL_IDS,
  ];
}
export function quotaNow(now = Date.now()): QuotaView {
  return quotaView(actRunsToday(actCapIds(), now), DAY_ACT_CAP);
}
