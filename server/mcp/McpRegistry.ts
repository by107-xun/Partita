import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import {
  isRemoteMcpConfig, McpClient, mcpToolRisk, mcpTransportOf, sanitizeMcpUrl, validateRemoteMcpUrl,
  type McpCallResult, type McpServerConfig, type McpToolSpec, type McpTransport,
} from "./McpClient";

export const MCP_CONFIG_PATH = dataPath("mcp-servers.json");

export interface McpCapability {
  id: string;
  serverId: string;
  toolName: string;
  name: string;
  description: string;
  risk: "read" | "act";
  destructive: boolean;
  trusted: boolean;
  remote?: boolean;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerState {
  id: string;
  connected: boolean;
  serverName: string;
  toolCount: number;
  note: string;
  transport?: McpTransport;
  url?: string;
  remote?: boolean;
  presetId?: string;
}

export interface McpPresetSpec {
  id: string;
  name: string;
  summary: string;
  transport: McpTransport;
  suggestedId: string;
  url?: string;
  command?: string;
  args?: string[];
  secretFields: Array<{ target: "header" | "env"; key: string; label: string; placeholder: string; optional?: boolean }>;
  docsUrl: string;
  tags: string[];
}

function defaultMiniSkydiveMcpCommand(): string {
  if (process.platform === "win32") {
    const localAppData = (process.env.LOCALAPPDATA || "").trim() || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "Programs", "MiniSkydive", ".venv", "Scripts", "skydive-agent-mcp.exe");
  }
  return "skydive-agent-mcp";
}

export function defaultUvxCommand(env: NodeJS.ProcessEnv = process.env): string {
  const dirs = (env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, `uvx${e}`);
      try { if (fs.statSync(p).isFile()) return "uvx"; } catch {  }
    }
  }
  if (process.platform === "win32") {
    const home = os.homedir();
    const appData = (env.APPDATA || "").trim() || path.join(home, "AppData", "Roaming");
    const localAppData = (env.LOCALAPPDATA || "").trim() || path.join(home, "AppData", "Local");
    const candidates: string[] = [
      path.join(home, ".local", "bin", "uvx.exe"),
      path.join(home, ".cargo", "bin", "uvx.exe"),
    ];
    for (const pyRoot of [path.join(appData, "Python"), path.join(localAppData, "Programs", "Python")]) {
      try {
        for (const ent of fs.readdirSync(pyRoot, { withFileTypes: true })) {
          if (ent.isDirectory() && /^Python\d+/i.test(ent.name)) {
            candidates.push(path.join(pyRoot, ent.name, "Scripts", "uvx.exe"));
          }
        }
      } catch {  }
    }
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) return c; } catch {  }
    }
  }
  return "uvx";
}

export const MCP_PRESETS: readonly McpPresetSpec[] = [
  {
    id: "feishu-http",
    name: "飞书 MCP（远程 HTTP）",
    summary: "直连飞书开放平台 / 自建租户的 Streamable HTTP MCP 端点，读文档、查多维表格、管理日程与发消息（写操作默认逐条确认）。",
    transport: "http",
    suggestedId: "feishu",
    url: "https://mcp.feishu.cn/mcp",
    secretFields: [
      { target: "header", key: "Authorization", label: "访问令牌（Authorization Header）", placeholder: "Bearer <tenant_access_token 或 user_access_token>" },
    ],
    docsUrl: "https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/mcp_integration/mcp_introduction",
    tags: ["飞书", "远程", "办公", "文档", "日程"],
  },
  {
    id: "feishu-stdio",
    name: "飞书官方 MCP（本机 npx）",
    summary: "通过官方 @larksuiteoapi/lark-mcp 在本机以 stdio 启动并连接飞书开放平台（密钥仅放本机环境变量）。",
    transport: "stdio",
    suggestedId: "feishu-local",
    command: "npx",
    args: ["-y", "@larksuiteoapi/lark-mcp", "mcp"],
    secretFields: [
      { target: "env", key: "LARK_APP_ID", label: "飞书 App ID", placeholder: "cli_xxxxxxxx" },
      { target: "env", key: "LARK_APP_SECRET", label: "飞书 App Secret", placeholder: "应用密钥（只存本机）" },
    ],
    docsUrl: "https://github.com/larksuite/lark-openapi-mcp",
    tags: ["飞书", "npx", "办公", "文档"],
  },
  {
    id: "home-assistant-http",
    name: "Home Assistant（局域网智能家居）",
    summary: "连接家中 Home Assistant MCP 端点，控制灯光/空调与回读房间传感器状态（第 7 步标准入口）。",
    transport: "http",
    suggestedId: "homeassistant",
    url: "http://192.168.1.2:8123/mcp_server/sse",
    secretFields: [
      { target: "header", key: "Authorization", label: "长效访问令牌", placeholder: "Bearer <Home Assistant 长期访问令牌>" },
    ],
    docsUrl: "https://www.home-assistant.io/integrations/mcp_server/",
    tags: ["家居", "远程", "设备", "HomeAssistant"],
  },
  {
    id: "playwright-stdio",
    name: "Playwright 浏览器自动化",
    summary: "社区标准浏览器操控 MCP：打开网页、表单交互、截图核验与资料抓取。",
    transport: "stdio",
    suggestedId: "playwright",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    secretFields: [],
    docsUrl: "https://github.com/microsoft/playwright-mcp",
    tags: ["浏览器", "网页", "自动化", "Playwright"],
  },
  {
    id: "browser-use-mcp",
    name: "Browser-Use 自主浏览器操控（CDP 自愈）",
    summary: "高赞开源自主浏览器 MCP（已自动定位本机 uvx）：比纯截图更省 Token，自动附着当前 Chrome 或独立 Chromium，擅长教务系统、多步表单与登录态复杂网页。",
    transport: "stdio",
    suggestedId: "browser-use",
    command: defaultUvxCommand(),
    args: ["browser-use", "--mcp"],
    secretFields: [
      { target: "env", key: "OPENAI_API_KEY", label: "模型 API Key（可选，留空复用环境变量）", placeholder: "sk-...", optional: true },
    ],
    docsUrl: "https://github.com/browser-use/browser-use",
    tags: ["浏览器", "网页", "CDP", "教务", "自动化", "Browser-Use"],
  },
  {
    id: "miniskydive-stdio",
    name: "MiniSkydive 实时桌面 / 手机视觉操控",
    summary: "南京大学 MiG-NJU 开源 Skydive 桌面与安卓(ADB)操控 MCP（可配 DeepSeek-V4.1-Flash）：截图定位、点击输入、透明标注与委派自主多步任务。需先安装 MiniSkydive Windows 安装包。",
    transport: "stdio",
    suggestedId: "skydive-computer-use",
    command: defaultMiniSkydiveMcpCommand(),
    args: [],
    secretFields: [
      { target: "env", key: "SKYDIVE_TARGET", label: "默认目标（可选，留空为本机桌面，填 phone 控制安卓）", placeholder: "auto 或 phone", optional: true },
    ],
    docsUrl: "https://github.com/MiG-NJU/MiniSkydive/tree/main/plugin/skydive-computer-use",
    tags: ["桌面操控", "GUI", "视觉", "MiniSkydive", "ADB", "DeepSeek"],
  },
  {
    id: "openalex-research-mcp",
    name: "OpenAlex 学术文献检索（npx 开箱即用）",
    summary: "开源学术文献 MCP（覆盖 2.4 亿篇论文/作者/机构/引文），基于 npx 零 Python 依赖直连 OpenAlex 官方 API。",
    transport: "stdio",
    suggestedId: "openalex",
    command: "npx",
    args: ["-y", "openalex-research-mcp"],
    secretFields: [
      { target: "env", key: "OPENALEX_EMAIL", label: "联系邮箱（可选，填入可享更高频礼貌池速率）", placeholder: "you@example.com", optional: true },
    ],
    docsUrl: "https://docs.openalex.org/",
    tags: ["文献", "学术", "论文", "OpenAlex", "科研"],
  },
  {
    id: "paper-search-mcp",
    name: "Paper Search 多库文献检索（OpenAGS）",
    summary: "开源多源学术检索 MCP（已自动定位本机 uvx）：统一搜索 PubMed / arXiv / OpenAlex / Semantic Scholar / Crossref / Unpaywall。",
    transport: "stdio",
    suggestedId: "paper-search",
    command: defaultUvxCommand(),
    args: ["paper-search-mcp"],
    secretFields: [
      { target: "env", key: "PAPER_SEARCH_MCP_SEMANTIC_SCHOLAR_API_KEY", label: "Semantic Scholar Key（可选）", placeholder: "留空也可查公开接口", optional: true },
      { target: "env", key: "PAPER_SEARCH_MCP_UNPAYWALL_EMAIL", label: "Unpaywall 邮箱（可选，查开放获取全文）", placeholder: "you@example.com", optional: true },
    ],
    docsUrl: "https://github.com/openags/paper-search-mcp",
    tags: ["文献", "学术", "PubMed", "arXiv", "SemanticScholar", "科研"],
  },
];

export function listMcpPresets(): McpPresetSpec[] {
  return MCP_PRESETS.map((p) => ({
    ...p,
    args: p.args ? [...p.args] : undefined,
    secretFields: p.secretFields.map((f) => ({ ...f })),
    tags: [...p.tags],
  }));
}

interface Entry { cfg: McpServerConfig; client: McpClient | null; tools: McpCapability[]; note: string }

const entries = new Map<string, Entry>();

function isValidMcpServerConfig(s: unknown): s is McpServerConfig {
  if (!s || typeof s !== "object") return false;
  const c = s as Partial<McpServerConfig>;
  if (typeof c.id !== "string" || !c.id.trim()) return false;
  const tr = mcpTransportOf(c as McpServerConfig);
  if (tr === "http") {
    return typeof c.url === "string" && validateRemoteMcpUrl(c.url).ok;
  }
  return typeof c.command === "string" && Boolean(c.command.trim());
}

export function readMcpConfig(file = MCP_CONFIG_PATH): McpServerConfig[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as { servers?: unknown[] };
    return (j.servers ?? []).filter(isValidMcpServerConfig);
  } catch { return []; }
}

export function writeMcpConfig(servers: readonly McpServerConfig[], file = MCP_CONFIG_PATH): void {
  fs.writeFileSync(file, JSON.stringify({ servers }, null, 2), "utf8");
}

async function connectOne(cfg: McpServerConfig): Promise<Entry> {
  const entry: Entry = { cfg, client: null, tools: [], note: "" };
  const client = new McpClient(cfg);
  try {
    await client.connect();
    const tools = await client.listTools();
    entry.client = client;
    const remote = isRemoteMcpConfig(cfg);
    entry.tools = tools.map((t) => toCapability(cfg.id, t, cfg.trustedTools ?? [], remote));
    entry.note = `${entry.tools.length} 个工具`;
    console.log(`[MCP] 连上「${cfg.id}」（${client.serverName}，${client.transport}），带来 ${entry.tools.length} 个能力`);
  } catch (e) {
    entry.note = e instanceof Error ? e.message : String(e);
    console.warn(`[MCP] 「${cfg.id}」没连上：${entry.note}——它那几个能力这次就先没有`);
    await client.close();
  }
  return entry;
}

export function toCapability(
  serverId: string,
  t: McpToolSpec,
  trustedTools: readonly string[] = [],
  remote = false,
): McpCapability {
  return {
    id: `mcp:${serverId}:${t.name}`,
    serverId,
    toolName: t.name,
    name: t.title || t.annotations?.title || t.name,
    description: (t.description || "").trim().slice(0, 300),
    risk: mcpToolRisk(t),
    destructive: t.annotations?.destructiveHint === true,
    trusted: trustedTools.includes(t.name),
    remote,
    inputSchema: t.inputSchema,
  };
}

export async function reloadMcpServers(cfgs = readMcpConfig()): Promise<McpServerState[]> {
  await closeMcpServers();
  const list = await Promise.all(cfgs.map((c) => connectOne(c)));
  for (const e of list) entries.set(e.cfg.id, e);
  const on = list.filter((e) => e.client).length;
  if (cfgs.length) console.log(`[MCP] 登记 ${cfgs.length} 台，连上 ${on} 台，共 ${mcpCapabilities().length} 个能力`);
  return mcpServerStates();
}

export async function reconnectMcpServer(id: string, file = MCP_CONFIG_PATH): Promise<{ ok: boolean; note: string; state?: McpServerState }> {
  const cleanId = String(id || "").trim();
  const cfg = entries.get(cleanId)?.cfg ?? readMcpConfig(file).find((s) => s.id === cleanId);
  if (!cfg) return { ok: false, note: `名册里没有「${cleanId}」` };
  const prev = entries.get(cleanId);
  if (prev?.client) await prev.client.close();
  const next = await connectOne(cfg);
  entries.set(cleanId, next);
  const state = mcpServerStates().find((s) => s.id === cleanId);
  return {
    ok: !!next.client,
    note: next.client ? `已重连「${cleanId}」（${next.tools.length} 个工具）` : `重连「${cleanId}」失败：${next.note}`,
    state,
  };
}

export async function closeMcpServers(): Promise<void> {
  for (const [, e] of entries) if (e.client) await e.client.close();
  entries.clear();
}

export function mcpCapabilities(): McpCapability[] {
  const out: McpCapability[] = [];
  for (const [, e] of entries) if (e.client) out.push(...e.tools);
  return out;
}

export function findMcpCapability(id: string): McpCapability | undefined {
  return mcpCapabilities().find((c) => c.id === id);
}

export function mcpServerStates(): McpServerState[] {
  const out: McpServerState[] = [];
  for (const [, e] of entries) {
    const transport = mcpTransportOf(e.cfg);
    out.push({
      id: e.cfg.id,
      connected: !!e.client,
      serverName: e.client?.serverName ?? "",
      toolCount: e.tools.length,
      note: e.note,
      transport,
      ...(transport === "http" ? { url: sanitizeMcpUrl(e.cfg.url) } : {}),
      remote: isRemoteMcpConfig(e.cfg),
      ...(e.cfg.presetId ? { presetId: e.cfg.presetId } : {}),
    });
  }
  return out;
}

export async function installMcpServer(
  cfg: McpServerConfig,
  file = MCP_CONFIG_PATH,
): Promise<{ ok: boolean; note: string; tools: string[] }> {
  const id = (cfg.id || "").trim();
  if (!id) return { ok: false, note: "得给它起个名字", tools: [] };
  const transport = mcpTransportOf(cfg);
  if (transport === "http") {
    const v = validateRemoteMcpUrl(cfg.url ?? "");
    if (!v.ok) return { ok: false, note: v.reason, tools: [] };
  } else if (!cfg.command?.trim()) {
    return { ok: false, note: "本地 MCP 需要提供启动命令", tools: [] };
  }
  if (readMcpConfig(file).some((s) => s.id === id)) {
    return { ok: false, note: `已经有一台叫「${id}」的了，换个名字或先撤掉那台`, tools: [] };
  }

  const normalized: McpServerConfig = transport === "http"
    ? {
      id,
      transport: "http",
      url: (cfg.url || "").trim(),
      ...(cfg.headers && Object.keys(cfg.headers).length ? { headers: cfg.headers } : {}),
      ...(cfg.presetId ? { presetId: cfg.presetId } : {}),
    }
    : {
      id,
      transport: "stdio",
      command: (cfg.command || "").trim(),
      ...(cfg.args?.length ? { args: cfg.args } : {}),
      ...(cfg.env && Object.keys(cfg.env).length ? { env: cfg.env } : {}),
      ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
      ...(cfg.presetId ? { presetId: cfg.presetId } : {}),
    };

  const probe = await connectOne(normalized);
  if (!probe.client) return { ok: false, note: `连不上，没给你登记：${probe.note}`, tools: [] };
  const tools = probe.tools.map((t) => t.toolName);
  await probe.client.close();

  writeMcpConfig([...readMcpConfig(file), normalized], file);
  await reloadMcpServers(readMcpConfig(file));
  console.log(`[MCP] 登记了「${id}」（${transport}），带来 ${tools.length} 个能力`);
  return { ok: true, note: `连通了，带来 ${tools.length} 个能力`, tools };
}

export async function setMcpToolTrust(capId: string, trusted: boolean): Promise<{ ok: boolean; note: string }> {
  const cap = findMcpCapability(capId);
  if (!cap) return { ok: false, note: `没有这个能力：${capId}` };
  const cfgs = readMcpConfig();
  const i = cfgs.findIndex((c) => c.id === cap.serverId);
  if (i < 0) return { ok: false, note: `名册里没有「${cap.serverId}」` };

  const list = new Set(cfgs[i].trustedTools ?? []);
  if (trusted) list.add(cap.toolName); else list.delete(cap.toolName);
  cfgs[i] = { ...cfgs[i], trustedTools: [...list] };
  writeMcpConfig(cfgs);
  await reloadMcpServers();
  console.log(`[MCP] 「${cap.name}」${trusted ? "以后不再问了" : "恢复成每次都问"}`);
  return { ok: true, note: `「${cap.name}」${trusted ? "以后直接做，不再问你" : "恢复成每次都先问你"}` };
}

export async function uninstallMcpServer(id: string, file = MCP_CONFIG_PATH): Promise<{ ok: boolean; note: string }> {
  const before = readMcpConfig(file);
  const after = before.filter((s) => s.id !== id);
  if (after.length === before.length) return { ok: false, note: `名册里没有「${id}」` };
  writeMcpConfig(after, file);
  await reloadMcpServers(readMcpConfig(file));
  console.log(`[MCP] 撤掉了「${id}」`);
  return { ok: true, note: `「${id}」已经撤掉了（它带来的能力跟着没了）` };
}

export function checkMcpPrivacyGate(cap: Pick<McpCapability, "remote" | "name">, opts: { privacy?: boolean; localOnly?: boolean } = {}): string | null {
  const privacy = opts.privacy ?? privacyOn();
  if (cap.remote && privacy) {
    return `隐私模式已开启，已阻止调用远程 MCP 能力「${cap.name}」`;
  }
  if (cap.remote && opts.localOnly) {
    return `当前内容标记为仅本机保留（localOnly），已阻止外发至远程 MCP「${cap.name}」`;
  }
  return null;
}

export async function callMcpCapability(
  id: string,
  args: Record<string, unknown> = {},
  opts: { localOnly?: boolean } = {},
): Promise<McpCallResult> {
  const cap = findMcpCapability(id);
  if (!cap) throw new Error(`没有这个 MCP 能力：${id}`);
  const blocked = checkMcpPrivacyGate(cap, { localOnly: opts.localOnly });
  if (blocked) throw new Error(blocked);
  const e = entries.get(cap.serverId);
  if (!e?.client) throw new Error(`「${cap.serverId}」这会儿没连上`);
  return e.client.callTool(cap.toolName, args);
}
