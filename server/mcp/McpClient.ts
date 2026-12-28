import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function fileAt(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function whichOnPath(cmd: string, env: NodeJS.ProcessEnv): string {
  const exts = process.platform === "win32"
    ? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase())
    : [""];
  for (const dir of (env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      if (fileAt(p)) return p;
    }
  }
  return "";
}

export function resolveExecutable(
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
  const plain = [...args];
  if (process.platform !== "win32") return { command: cmd, args: plain };

  const bare = path.basename(cmd).replace(/\.(cmd|bat|exe)$/i, "").toLowerCase();
  if (bare === "npx" || bare === "npm") {
    const shim = path.isAbsolute(cmd) ? cmd : whichOnPath(bare, env);
    const dirs = [shim ? path.dirname(shim) : "", path.dirname(process.execPath)].filter(Boolean);
    for (const d of dirs) {
      const cli = path.join(d, "node_modules", "npm", "bin", `${bare}-cli.js`);
      if (fileAt(cli)) return { command: process.execPath, args: [cli, ...plain] };
    }
  }
  const found = whichOnPath(bare, env);
  if (found && !/\.(cmd|bat)$/i.test(found)) return { command: found, args: plain };
  return { command: cmd, args: plain };
}

export interface McpToolSpec {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export type McpTransport = "stdio" | "http";

export interface McpServerConfig {
  id: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  presetId?: string;
  trustedTools?: string[];
}

export function mcpTransportOf(cfg: Pick<McpServerConfig, "transport" | "command" | "url">): McpTransport {
  if (cfg.transport === "http") return "http";
  if (cfg.transport === "stdio") return "stdio";
  return cfg.url?.trim() && !cfg.command?.trim() ? "http" : "stdio";
}

function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.startsWith("127.");
}

function isPrivateLanHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLoopbackHost(h)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(h)) return true;
  const m172 = /^172\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m172) {
    const n = Number(m172[1]);
    if (n >= 16 && n <= 31) return true;
  }
  return h.endsWith(".local");
}

export function validateRemoteMcpUrl(rawUrl: string):
  | { ok: true; url: string; loopback: boolean; lan: boolean }
  | { ok: false; reason: string } {
  const s = String(rawUrl || "").trim();
  if (!s) return { ok: false, reason: "远程 MCP 地址不能为空" };
  let u: URL;
  try { u = new URL(s); } catch { return { ok: false, reason: "远程 MCP 地址格式不对" }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return { ok: false, reason: `不支持的协议「${u.protocol}」，只认 https:// 或局域网 http://` };
  }
  const loopback = isLoopbackHost(u.hostname);
  const lan = isPrivateLanHost(u.hostname);
  if (u.protocol === "http:" && !lan) {
    return { ok: false, reason: "公网远程 MCP 必须使用 https://（明文 http 仅允许本机或局域网地址）" };
  }
  return { ok: true, url: u.toString(), loopback, lan };
}

export function sanitizeMcpUrl(rawUrl?: string): string {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return "";
  }
}

export function parseSseJsonRpc(body: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const blocks = body.replace(/\r\n/g, "\n").split(/\n\n+/);
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {  }
  }
  return out;
}

export interface McpCallResult {
  text: string;
  isError: boolean;
}

const CLIENT_INFO = { name: "partita", version: "0.1.0" };
const PROTOCOL_VERSION = "2025-11-25";

export function isRemoteMcpConfig(cfg: Pick<McpServerConfig, "transport" | "command" | "url">): boolean {
  if (mcpTransportOf(cfg) !== "http") return false;
  const v = validateRemoteMcpUrl(cfg.url ?? "");
  return v.ok ? !v.loopback : true;
}

export class McpClient {
  private proc: ChildProcess | null = null;
  private httpUrl = "";
  private sessionId = "";
  private httpConnected = false;
  private readonly activeAborts = new Set<AbortController>();
  private buf = "";
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private closed = false;
  serverName = "";

  constructor(private readonly cfg: McpServerConfig, private readonly timeoutMs = 20000) {}

  get id(): string { return this.cfg.id; }
  get transport(): McpTransport { return mcpTransportOf(this.cfg); }
  get remote(): boolean { return isRemoteMcpConfig(this.cfg); }
  get alive(): boolean {
    if (this.closed) return false;
    return this.transport === "http" ? this.httpConnected : !!this.proc;
  }

  async connect(): Promise<void> {
    if (this.transport === "http") {
      await this.connectHttp();
      return;
    }
    if (this.proc) throw new Error("这条连接已经开过了");
    const cmd = (this.cfg.command || "").trim();
    if (!cmd) throw new Error("本地 stdio MCP 缺少启动命令");
    const env = { ...process.env, ...(this.cfg.env ?? {}) };
    const run = resolveExecutable(cmd, this.cfg.args ?? [], env);
    this.proc = spawn(run.command, run.args, {
      cwd: this.cfg.cwd || undefined,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc.stdout?.on("data", (b: Buffer) => this.onStdout(b));
    this.proc.stderr?.on("data", (b: Buffer) => {
      const s = b.toString("utf8").trim();
      if (s) console.log(`[MCP:${this.cfg.id}] ${s.slice(0, 400)}`);
    });
    this.proc.on("exit", (code) => this.teardown(new Error(`服务器退出了（码 ${code}）`)));
    this.proc.on("error", (e) => this.teardown(e instanceof Error ? e : new Error(String(e))));

    try {
      const init = await this.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      }) as { serverInfo?: { name?: string } };
      this.serverName = init?.serverInfo?.name || this.cfg.id;
      await this.notify("notifications/initialized");
    } catch (e) {
      await this.close();
      throw e;
    }
  }

  private async connectHttp(): Promise<void> {
    if (this.httpConnected) throw new Error("这条连接已经开过了");
    const checked = validateRemoteMcpUrl(this.cfg.url ?? "");
    if (!checked.ok) throw new Error(checked.reason);
    this.httpUrl = checked.url;
    this.closed = false;
    this.httpConnected = true;
    try {
      const init = await this.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      }) as { serverInfo?: { name?: string } };
      this.serverName = init?.serverInfo?.name || this.cfg.id;
      await this.notify("notifications/initialized");
    } catch (e) {
      await this.close();
      throw e;
    }
  }

  async listTools(): Promise<McpToolSpec[]> {
    const out: McpToolSpec[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await this.request("tools/list", cursor ? { cursor } : {}) as { tools?: McpToolSpec[]; nextCursor?: string };
      for (const t of r?.tools ?? []) if (t?.name) out.push(t);
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpCallResult> {
    const r = await this.request("tools/call", { name, arguments: args }) as {
      content?: { type?: string; text?: string }[];
      isError?: boolean;
    };
    const text = (r?.content ?? [])
      .map((c) => (c?.type === "text" ? (c.text ?? "") : `（${c?.type || "非文本"}内容）`))
      .join("\n").trim();
    return { text, isError: !!r?.isError };
  }

  async close(): Promise<void> {
    if (this.transport === "http") {
      const url = this.httpUrl;
      const sid = this.sessionId;
      const wasConnected = this.httpConnected;
      this.httpConnected = false;
      this.sessionId = "";
      this.teardown(new Error("连接关了"));
      for (const ctrl of this.activeAborts) {
        try { ctrl.abort(new Error("连接关了")); } catch {  }
      }
      this.activeAborts.clear();
      if (wasConnected && url && sid) {
        try {
          await fetch(url, {
            method: "DELETE",
            headers: this.httpHeaders({ "Mcp-Session-Id": sid }),
            signal: AbortSignal.timeout(2000),
          });
        } catch {  }
      }
      return;
    }
    this.teardown(new Error("连接关了"));
    const p = this.proc;
    this.proc = null;
    if (!p || p.exitCode !== null) return;
    const pid = p.pid;
    try { p.kill(); } catch {  }
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try { p.kill("SIGKILL"); } catch {  }
        if (process.platform === "win32" && pid) {
          try {
            const tk = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
            tk.unref();
          } catch {  }
        }
        resolve();
      }, 2000);
      p.once("exit", () => { clearTimeout(t); resolve(); });
    });
  }

  private httpHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const out: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
    };
    for (const [k, v] of Object.entries(this.cfg.headers ?? {})) {
      const key = k.trim();
      if (key && typeof v === "string") out[key] = v;
    }
    if (this.sessionId) out["Mcp-Session-Id"] = this.sessionId;
    return { ...out, ...extra };
  }

  private async httpPost(body: Record<string, unknown>, expectId?: number): Promise<unknown> {
    if (!this.httpConnected || this.closed) throw new Error("连接已经断了");
    const ctrl = new AbortController();
    this.activeAborts.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(new Error(`${String(body.method ?? "http")} 超时（${this.timeoutMs}ms）`)), this.timeoutMs);
    try {
      const res = await fetch(this.httpUrl, {
        method: "POST",
        headers: this.httpHeaders(),
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid && sid.trim()) this.sessionId = sid.trim();
      if (expectId === undefined) {
        if (!res.ok && res.status !== 202 && res.status !== 204) {
          throw new Error(`远程 MCP 拒绝通知（HTTP ${res.status}）`);
        }
        return undefined;
      }
      if (!res.ok) {
        const snippet = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 180);
        throw new Error(`远程 MCP 请求失败（HTTP ${res.status}${snippet ? `：${snippet}` : ""}）`);
      }
      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      const raw = await res.text();
      if (ctype.includes("text/event-stream")) {
        const frames = parseSseJsonRpc(raw);
        const hit = frames.find((f) => f.id === expectId) ?? frames.find((f) => "result" in f || "error" in f);
        if (!hit) throw new Error("远程 MCP SSE 响应里没有 JSON-RPC 结果");
        const err = hit.error as { message?: string; code?: number } | undefined;
        if (err) throw new Error(`${err.message || "服务器报错"}${err.code ? `（${err.code}）` : ""}`);
        return hit.result;
      }
      let msg: { id?: number; result?: unknown; error?: { message?: string; code?: number } };
      try { msg = JSON.parse(raw); } catch {
        throw new Error(`远程 MCP 返回了无法解析的响应：${raw.slice(0, 120)}`);
      }
      if (msg.error) throw new Error(`${msg.error.message || "服务器报错"}${msg.error.code ? `（${msg.error.code}）` : ""}`);
      return msg.result;
    } catch (e) {
      if (ctrl.signal.aborted) {
        const reason = ctrl.signal.reason;
        throw reason instanceof Error ? reason : new Error(`${String(body.method ?? "请求")} 超时（${this.timeoutMs}ms）`);
      }
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      clearTimeout(timer);
      this.activeAborts.delete(ctrl);
    }
  }

  private onStdout(b: Buffer): void {
    this.buf += b.toString("utf8");
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { message?: string; code?: number } };
      try { msg = JSON.parse(line); } catch { console.log(`[MCP:${this.cfg.id}] 看不懂的一行：${line.slice(0, 160)}`); continue; }
      if (typeof msg.id !== "number") continue;
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`${msg.error.message || "服务器报错"}${msg.error.code ? `（${msg.error.code}）` : ""}`));
      else p.resolve(msg.result);
    }
  }

  private send(obj: Record<string, unknown>): void {
    if (!this.proc?.stdin?.writable) throw new Error("连接已经断了");
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
  }

  private async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    const payload = { jsonrpc: "2.0", method, ...(params ? { params } : {}) };
    if (this.transport === "http") {
      await this.httpPost(payload);
      return;
    }
    this.send(payload);
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    if (this.transport === "http") {
      return this.httpPost({ jsonrpc: "2.0", id, method, params }, id);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时（${this.timeoutMs}ms）`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: "2.0", id, method, params }); }
      catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  private teardown(reason: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(reason); }
    this.pending.clear();
  }
}

export function mcpToolRisk(t: McpToolSpec): "read" | "act" {
  return t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true ? "read" : "act";
}
