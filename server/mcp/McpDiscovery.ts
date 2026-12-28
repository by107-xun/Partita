import { mcpTransportOf, sanitizeMcpUrl, validateRemoteMcpUrl, type McpTransport } from "./McpClient";
import { MCP_PRESETS } from "./McpRegistry";

export type CandidateSource = "npm" | "command" | "url" | "registry" | "preset";

export interface McpEvidence {
  packageName?: string;
  description?: string;
  version?: string;
  maintainers?: string[];
  firstPublished?: string;
  lastPublished?: string;
  weeklyDownloads?: number;
  repo?: string;
  warnings: string[];
}

export interface McpCandidate {
  id: string;
  source: CandidateSource;
  transport?: McpTransport;
  command: string;
  args: string[];
  url?: string;
  presetId?: string;
  evidence: McpEvidence;
}

export type ParsedInput =
  | { kind: "npm"; pkg: string }
  | { kind: "github"; owner: string; repo: string }
  | { kind: "url"; url: string }
  | { kind: "command"; command: string; args: string[] }
  | { kind: "name"; text: string };

export function parseInstallInput(raw: string): ParsedInput {
  const s = (raw || "").trim();
  if (!s) return { kind: "name", text: "" };

  const gh = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i);
  if (gh) return { kind: "github", owner: gh[1], repo: gh[2] };

  if (/^https?:\/\/\S+$/i.test(s) && !/\s/.test(s)) {
    return { kind: "url", url: s };
  }

  if (/^(npx|node|uvx|uv|python|python3|deno|bun)\s+\S/i.test(s)) {
    const parts = splitCommand(s);
    return { kind: "command", command: parts[0], args: parts.slice(1) };
  }

  if (/^@?[a-z0-9][\w.-]*(\/[a-z0-9][\w.-]*)?$/i.test(s) && !/\s/.test(s)) {
    return { kind: "npm", pkg: s };
  }
  return { kind: "name", text: s };
}

export function splitCommand(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2]);
  return out;
}

export function suggestId(pkg: string): string {
  const tail = pkg.split("/").pop() ?? pkg;
  return tail.replace(/^(mcp-)?server-/, "").replace(/-mcp$|^mcp-/, "") || tail;
}

async function getJson(url: string, timeoutMs = 12000): Promise<unknown | null> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
      if (!r.ok) return null;
      return await r.json();
    } finally { clearTimeout(t); }
  } catch { return null; }
}

export function assessRisk(e: McpEvidence): string[] {
  const w: string[] = [];
  const days = e.firstPublished ? (Date.now() - Date.parse(e.firstPublished)) / 86400000 : NaN;
  if (Number.isFinite(days) && days < 90) w.push(`这个包才发布 ${Math.max(1, Math.round(days))} 天`);
  if (typeof e.weeklyDownloads === "number" && e.weeklyDownloads < 100) w.push(`周下载量只有 ${e.weeklyDownloads}`);
  if (e.maintainers && e.maintainers.length === 1) w.push(`只有一个人维护（${e.maintainers[0]}）`);
  const stale = e.lastPublished ? (Date.now() - Date.parse(e.lastPublished)) / 86400000 : NaN;
  if (Number.isFinite(stale) && stale > 540) w.push(`一年半没更新了（上次 ${e.lastPublished?.slice(0, 10)}）`);
  if (!e.description) w.push("包里没写说明");
  return w;
}

export async function resolveNpmCandidate(pkg: string): Promise<McpCandidate | null> {
  const meta = await getJson(`https://registry.npmjs.org/${pkg.replace("/", "%2f")}`) as {
    name?: string; description?: string;
    "dist-tags"?: { latest?: string };
    versions?: Record<string, { bin?: unknown; repository?: { url?: string } }>;
    time?: { created?: string; modified?: string };
    maintainers?: { name?: string }[];
    error?: string;
  } | null;
  if (!meta || meta.error || !meta.name) return null;

  const latest = meta["dist-tags"]?.latest ?? "";
  const v = latest ? meta.versions?.[latest] : undefined;
  const dl = await getJson(`https://api.npmjs.org/downloads/point/last-week/${pkg.replace("/", "%2f")}`) as { downloads?: number } | null;

  const evidence: McpEvidence = {
    packageName: meta.name,
    description: (meta.description || "").trim(),
    version: latest,
    maintainers: (meta.maintainers ?? []).map((m) => m.name || "").filter(Boolean),
    firstPublished: meta.time?.created,
    lastPublished: meta.time?.modified,
    weeklyDownloads: typeof dl?.downloads === "number" ? dl.downloads : undefined,
    repo: (v?.repository?.url || "").replace(/^git\+/, "").replace(/\.git$/, ""),
    warnings: [],
  };
  evidence.warnings = assessRisk(evidence);
  if (v && !v.bin) evidence.warnings.push("这个包没声明可执行入口，可能不是能直接跑的 MCP 服务器");

  return {
    id: suggestId(meta.name),
    source: "npm",
    command: "npx",
    args: ["-y", latest ? `${meta.name}@${latest}` : meta.name],
    evidence,
  };
}

export async function resolveGithubCandidate(owner: string, repo: string): Promise<{ candidate: McpCandidate | null; note: string }> {
  for (const branch of ["HEAD", "main", "master"]) {
    const pkgJson = await getJson(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/package.json`) as
      { name?: string; workspaces?: unknown } | null;
    if (!pkgJson?.name) continue;

    const c = await resolveNpmCandidate(pkgJson.name);
    if (c) {
      c.evidence.repo = c.evidence.repo || `https://github.com/${owner}/${repo}`;
      return { candidate: c, note: `这个仓库发布在 npm 上，叫 ${pkgJson.name}` };
    }
    const ws = Array.isArray(pkgJson.workspaces) ? (pkgJson.workspaces as string[]).join("、") : "";
    if (ws) {
      return {
        candidate: null,
        note: `这是个 monorepo（一个仓库里装着好几台服务器，在 ${ws} 下），根包 ${pkgJson.name} 本身没发布到 npm。` +
          `告诉我你要哪一台，或者直接把那台的 npm 包名给我。`,
      };
    }
    return { candidate: null, note: `仓库里写着包名 ${pkgJson.name}，但 npm 上查不到——没法自动装，你得自己装好再把启动命令贴给我` };
  }
  return {
    candidate: null,
    note: "这个仓库根目录没有 package.json（多半不是 npm 包）。我不会去 clone 一个仓库然后跑里面的代码——你自己装好，再把启动命令贴给我就行",
  };
}

export function commandCandidate(command: string, args: string[], id?: string): McpCandidate {
  return {
    id: id || suggestId(args.find((a) => !a.startsWith("-")) || command),
    source: "command",
    transport: "stdio",
    command,
    args,
    evidence: { warnings: ["这是你自己给的命令，我没法替你核实它是什么——跑之前自己心里有数"] },
  };
}

export function suggestIdFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const parts = u.hostname.toLowerCase().split(".").filter(Boolean);
    const filtered = parts.filter((p) => !["www", "mcp", "api", "open", "cn", "com", "io", "net", "org", "app", "dev", "ai"].includes(p));
    if (filtered.length) return filtered[0].replace(/[^a-z0-9_-]/g, "") || "remote";
    const seg = u.pathname.split("/").filter(Boolean).find((s) => !["mcp", "sse", "v1", "v0"].includes(s.toLowerCase()));
    if (seg) return seg.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "remote";
    return u.hostname.replace(/[^a-z0-9_-]/gi, "-").toLowerCase() || "remote";
  } catch {
    return "remote";
  }
}

export function resolveRemoteUrlCandidate(rawUrl: string, id?: string): { candidate: McpCandidate | null; note: string } {
  const checked = validateRemoteMcpUrl(rawUrl);
  if (!checked.ok) return { candidate: null, note: checked.reason };
  const warnings: string[] = [];
  if (checked.url.startsWith("http://") && !checked.loopback) {
    warnings.push("这是局域网明文 HTTP 端点，请确认仅在可信内网使用");
  }
  if (!checked.loopback) {
    warnings.push("远程 MCP 会把调用参数发往该端点；开启隐私模式或遇到 localOnly 内容时会自动拦截");
  }
  const cleanUrl = sanitizeMcpUrl(checked.url);
  if (cleanUrl !== checked.url) {
    warnings.push("地址里带有查询参数，建议改用 Authorization 请求头传令牌更安全");
  }
  return {
    candidate: {
      id: (id || suggestIdFromUrl(checked.url)).trim() || "remote",
      source: "url",
      transport: "http",
      command: "",
      args: [],
      url: checked.url,
      evidence: {
        description: `远程 Streamable HTTP / SSE MCP 端点（${cleanUrl || checked.url}）`,
        warnings,
      },
    },
    note: "这是远程 MCP 地址，如服务端要求鉴权请在确认安装前填入 Authorization 请求头。",
  };
}

export function matchMcpPresetCandidates(query: string): McpCandidate[] {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const hits = MCP_PRESETS.filter((p) => {
    const hay = [p.id, p.name, p.summary, p.suggestedId, ...p.tags].join(" ").toLowerCase();
    return hay.includes(q) || p.tags.some((t) => q.includes(t.toLowerCase()));
  });
  return hits.map((p) => ({
    id: p.suggestedId,
    source: "preset",
    transport: p.transport,
    command: p.command ?? "",
    args: p.args ? [...p.args] : [],
    url: p.url,
    presetId: p.id,
    evidence: {
      packageName: p.transport === "stdio" ? (p.args?.find((a) => a.startsWith("@") || a.includes("mcp")) ?? p.command) : undefined,
      description: p.summary,
      repo: p.docsUrl,
      warnings: p.secretFields.length
        ? [`使用前需填入：${p.secretFields.map((f) => f.label).join("、")}（仅保存在本机）`]
        : [],
    },
  }));
}

interface OfficialRegistryEntry {
  server?: {
    name?: string;
    description?: string;
    version?: string;
    repository?: { url?: string };
    remotes?: Array<{ type?: string; url?: string }>;
    packages?: Array<{ registryType?: string; identifier?: string; version?: string; transport?: { type?: string } }>;
  };
  name?: string;
  description?: string;
  version?: string;
  repository?: { url?: string };
  remotes?: Array<{ type?: string; url?: string }>;
  packages?: Array<{ registryType?: string; identifier?: string; version?: string; transport?: { type?: string } }>;
}

export async function searchOfficialMcpRegistry(
  query: string,
  fetchJson: (url: string) => Promise<unknown | null> = getJson,
): Promise<McpCandidate[]> {
  const q = String(query || "").trim();
  if (!q) return [];
  const raw = await fetchJson(`https://registry.modelcontextprotocol.io/v0/servers?search=${encodeURIComponent(q)}&limit=8`) as {
    servers?: OfficialRegistryEntry[];
  } | null;
  if (!Array.isArray(raw?.servers)) return [];
  const out: McpCandidate[] = [];
  const seen = new Set<string>();
  for (const row of raw.servers) {
    const s = row?.server ?? row;
    if (!s || typeof s !== "object") continue;
    const desc = String(s.description || "").trim();
    const repo = typeof s.repository?.url === "string" ? s.repository.url : undefined;
    const remote = (s.remotes ?? []).find((r) => {
      const t = String(r?.type || "").toLowerCase();
      return (t === "streamable-http" || t === "http" || t === "sse") && typeof r?.url === "string" && validateRemoteMcpUrl(r.url).ok;
    });
    if (remote?.url) {
      const id = suggestId(String(s.name || "")) || suggestIdFromUrl(remote.url);
      const key = `http:${remote.url}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          id,
          source: "registry",
          transport: "http",
          command: "",
          args: [],
          url: remote.url,
          evidence: {
            packageName: s.name,
            description: desc || `来自官方 MCP Registry 的远程服务（${sanitizeMcpUrl(remote.url)}）`,
            version: s.version,
            repo,
            warnings: ["来自官方 MCP Registry 远程端点；若服务端要求认证，安装前请补填请求头"],
          },
        });
      }
      continue;
    }
    const npmPkg = (s.packages ?? []).find((p) => String(p?.registryType || "").toLowerCase() === "npm" && typeof p?.identifier === "string" && p.identifier.trim());
    if (npmPkg?.identifier) {
      const pkg = npmPkg.identifier.trim();
      const ver = npmPkg.version || s.version;
      const key = `npm:${pkg}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          id: suggestId(pkg),
          source: "registry",
          transport: mcpTransportOf({ command: "npx" }),
          command: "npx",
          args: ["-y", ver ? `${pkg}@${ver}` : pkg],
          evidence: {
            packageName: pkg,
            description: desc,
            version: ver,
            repo,
            warnings: [],
          },
        });
      }
    }
  }
  return out;
}
