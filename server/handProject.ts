import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";
import { mcpTransportOf, validateRemoteMcpUrl, type McpServerConfig } from "./mcp/McpClient";
import { KNOWN_HANDS, type KnownHand } from "./hands";

export const PROJECT_DIR = dataPath(".hand-mcp");

export type ProjectedMcpEntry =
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { type: "http"; url: string; headers?: Record<string, string> };

export interface McpConfigFile {
  mcpServers: Record<string, ProjectedMcpEntry>;
}

export function toMcpConfigFile(servers: readonly McpServerConfig[]): McpConfigFile {
  const mcpServers: McpConfigFile["mcpServers"] = {};
  for (const s of servers) {
    if (!s?.id) continue;
    if (mcpTransportOf(s) === "http") {
      const checked = validateRemoteMcpUrl(s.url ?? "");
      if (!checked.ok) continue;
      mcpServers[s.id] = {
        type: "http",
        url: checked.url,
        ...(s.headers && Object.keys(s.headers).length ? { headers: s.headers } : {}),
      };
      continue;
    }
    if (!s.command) continue;
    mcpServers[s.id] = {
      command: s.command,
      ...(s.args?.length ? { args: s.args } : {}),
      ...(s.env && Object.keys(s.env).length ? { env: s.env } : {}),
      ...(s.cwd ? { cwd: s.cwd } : {}),
    };
  }
  return { mcpServers };
}

export function matchHand(command: string, hands: readonly KnownHand[] = KNOWN_HANDS): KnownHand | undefined {
  const first = String(command || "").trim().split(/\s+/)[0] ?? "";
  const base = path.basename(first.replace(/^["']|["']$/g, "")).replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
  return hands.find((h) => h.bin.toLowerCase() === base);
}

function hasFlag(command: string, flag: string): boolean {
  return new RegExp(`(^|\\s)${flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|=|$)`).test(command);
}

export interface ProjectResult {
  command: string;
  count: number;
  strict?: boolean;
  why: string;
}

export function projectInto(
  command: string, servers: readonly McpServerConfig[], dir = PROJECT_DIR,
  own: readonly McpServerConfig[] = [],
): ProjectResult {
  const cfg = toMcpConfigFile([...own, ...servers]);
  const count = Object.keys(cfg.mcpServers).length;
  if (!count) return { command, count: 0, why: "桌宠自己一台 MCP 服务器都没登记，没什么可投的" };

  const hand = matchHand(command);
  if (!hand) return { command, count: 0, why: "认不出这条命令是哪只手在跑" };
  if (!hand.projection) return { command, count: 0, why: `「${hand.name}」怎么接收投影还没在这台机器上验过` };
  if (hasFlag(command, hand.projection.flag)) return { command, count: 0, why: "主人自己写了配置开关，不插手" };

  let file: string;
  try {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `${hand.id}.json`);
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2), "utf8");
  } catch (e) {
    return { command, count: 0, why: `配置写不出去：${e instanceof Error ? e.message : String(e)}` };
  }

  const strict = servers.length && hand.projection.strictFlag && !hasFlag(command, hand.projection.strictFlag)
    ? ` ${hand.projection.strictFlag}` : "";
  return { command: `${command} ${hand.projection.flag} "${file}"${strict}`, count, strict: !!strict, why: "" };
}
