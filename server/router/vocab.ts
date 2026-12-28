export const ROUTE_DECISIONS = ["none", "use", "ask", "lack"] as const;
export type RouteDecision = typeof ROUTE_DECISIONS[number];

export const READ_CAPS = ["search", "wechat_read", "look", "observed_read", "worklog_read", "people_card", "files_read", "rana_read"] as const;
export const ACT_CAPS = ["skill", "open", "skydive", "self_control", "mcp", "dsh", "subagent", "game_teammate", "confirm", "deny", "cancel"] as const;
export type ReadCap = typeof READ_CAPS[number];
export type ActCap = typeof ACT_CAPS[number];

export interface RouteLabel {
  decision: RouteDecision;
  reads: ReadCap[];
  act: ActCap | null;
  actUnsure?: boolean;
}

export function isReadCap(x: unknown): x is ReadCap { return typeof x === "string" && (READ_CAPS as readonly string[]).includes(x); }
export function isActCap(x: unknown): x is ActCap { return typeof x === "string" && (ACT_CAPS as readonly string[]).includes(x); }

export function labelKey(l: RouteLabel): string {
  return `${l.decision}|${[...l.reads].sort().join("+") || "-"}|${l.act ?? "-"}${l.actUnsure ? "?" : ""}`;
}
