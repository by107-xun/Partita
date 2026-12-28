import path from "node:path";
import { OFF_LIMITS } from "./dshBrief";
import { EXECUTABLE_EXT, FORBIDDEN_DIRS, WORKSPACE_SOURCE_EXT, isExecutable, type AutoLevel } from "./filePolicy";
import type { PermitFacts } from "./dshAcpDecide";
import { OUTBOUND_RULES, REMOTE_RULES, outboundHost, outboundWhy, remoteHost, remoteWhy } from "./outboundRules";
import { canWriteActionAuto } from "./workGrants";
import { isShowOnlyOverlayAction } from "./work/guiRouter";

export type { AutoLevel };

export const DSH_TOOLS_SERVER = "partita";

const OUTBOUND_PREFIX = "外发";
const OUTBOUND_UNKNOWN = "外面";
const REMOTE_PREFIX = "别的机器";
const REMOTE_UNKNOWN = "看不出是哪台";

export type PermitPlan = "auto" | "ask" | "floor";

export interface PolicyInput {
  facts: PermitFacts;
  level: AutoLevel;
  workspace: string;
  granted: readonly string[];
  askedThisRun: boolean;
  outboundAsk?: boolean;
  privacyOn?: boolean;
  writeAction?: string;
}

export interface PolicyVerdict {
  plan: PermitPlan;
  why: string;
  grantOnYes: string | null;
}

const INSTALL_RE = /(^|\s)(winget|choco|scoop\s+install|npm\s+i(nstall)?\s|pip\d?\s+install|apt(-get)?\s+install|dotnet\s+tool\s+install|cargo\s+install)\b/i;
const INSTALLER_FILE_RE = /\b\w*(install|setup)\w*\.(exe|msi)\b/i;

const ELEVATE_RE = /(^|\s)(sudo|runas)\b|-Verb\s+RunAs|Start-Process[^\n]*-Verb\s+RunAs/i;

const WIPE_RE = /(^|\s)(rm\s+-[a-z]*[rf]|rmdir\s+\/s|del\s+\/[sq]|format\s+[a-z]:)|Remove-Item[^\n]*-Recurse/i;

const PROTECTED_TASK_SUBDIRS = new Set(["素材", "产出"]);

function splitSimpleArgs(cmd: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | "" = "";
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ""; }
    } else {
      cur += ch;
    }
  }
  if (quote) return null;
  if (cur) out.push(cur);
  return out;
}

export function isSafeTaskScratchWipe(command: string, workspace: string): boolean {
  const w = norm(workspace).replace(/\//g, "\\");
  const wParts = w.split("\\").filter(Boolean);
  if (wParts.length < 2 || wParts[wParts.length - 2] !== "桌宠任务") return false;
  const c = String(command || "").trim();
  if (!c || /[;\r\n|&`$<>?*]|(?:^|[\s"'\\/])\.\.(?:[\s"'\\/]|$)/.test(c)) return false;
  const tokens = splitSimpleArgs(c);
  if (!tokens || tokens.length < 2) return false;
  const head = tokens[0].toLowerCase();
  const targets: string[] = [];
  if (head === "remove-item" || head === "ri" || head === "rm") {
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      const tl = t.toLowerCase();
      if (tl === "-recurse" || tl === "-r" || tl === "-rf" || tl === "-fr" || tl === "-force" || tl === "-f") continue;
      if (tl === "-erroraction" || tl === "-ea") {
        const next = (tokens[i + 1] || "").toLowerCase();
        if (next === "silentlycontinue" || next === "ignore") { i++; continue; }
        return false;
      }
      if (tl === "-path" || tl === "-literalpath") {
        const next = tokens[i + 1];
        if (!next || next.startsWith("-")) return false;
        targets.push(next); i++; continue;
      }
      if (t.startsWith("-")) return false;
      targets.push(t);
    }
  } else if (head === "rmdir" || head === "rd") {
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      const tl = t.toLowerCase();
      if (tl === "/s" || tl === "/q" || tl === "/s/q" || tl === "/q/s") continue;
      if (t.startsWith("/")) return false;
      targets.push(t);
    }
  } else {
    return false;
  }
  if (targets.length !== 1) return false;
  const raw = targets[0].trim().replace(/^[.][\\/]+/, "");
  if (!raw || raw === "." || /^[\\/]+$/.test(raw)) return false;
  if (raw.split(/[\\/]+/).some((seg) => seg === "." || seg === "..")) return false;
  const abs = /^[a-z]:[\\/]/i.test(raw) ? norm(raw).replace(/\//g, "\\") : norm(path.join(w, raw)).replace(/\//g, "\\");
  if (!abs.startsWith(`${w}\\`)) return false;
  const top = abs.slice(w.length + 1).split("\\")[0];
  return Boolean(top && top !== "." && !PROTECTED_TASK_SUBDIRS.has(top));
}

const SYSTEM_CHANGE_RE = /(^|\s)(reg\s+(add|delete|import)|sc\s+(create|delete|config)|schtasks\s+\/create|bcdedit|netsh\s+advfirewall|Set-ExecutionPolicy|New-Service|Set-Service)\b/i;

function norm(p: string): string {
  const s = String(p || "").trim().replace(/^["']|["']$/g, "");
  if (!s) return "";
  return path.resolve(s).replace(/[\\/]+$/, "").toLowerCase();
}

export function under(child: string, parent: string): boolean {
  const c = norm(child);
  const p = norm(parent);
  if (!c || !p) return false;
  if (c === p) return true;
  return c.startsWith(p.endsWith("\\") || p.endsWith("/") ? p : `${p}${path.sep}`.toLowerCase());
}

export function targetOf(f: PermitFacts): string {
  return targetsOf(f)[0] ?? "";
}

export function targetsOf(f: PermitFacts): string[] {
  const p = String(f.path || "").trim();
  if (p) return [p];
  const c = String(f.command || "");
  return [...c.matchAll(/"([A-Za-z]:[\\/][^"]*)"|'([A-Za-z]:[\\/][^']*)'|(?<![A-Za-z0-9])([A-Za-z]:[\\/][^"'\s;|&]*)/g)]
    .filter((m) => !(/\.exe$/i.test(m[1] ?? m[2] ?? m[3] ?? "") && /(^|[;\n|(])\s*&\s*$/.test(c.slice(0, m.index))))
    .map((m) => m[1] ?? m[2] ?? m[3]).filter(Boolean);
}

export function grantScopeOf(target: string): string {
  const t = String(target || "").trim();
  if (!t) return "";
  if (hasFileExt(t)) {
    const dir = path.dirname(t);
    if (dir && dir !== t && !isDriveRoot(dir)) return dir;
  }
  return t;
}

function hasFileExt(p: string): boolean {
  const base = path.basename(String(p || ""));
  return /\.[A-Za-z0-9]{1,8}$/.test(base) && !base.startsWith(".");
}

function isDriveRoot(d: string): boolean {
  return /^[A-Za-z]:[\\/]?$/.test(d);
}

export function workspaceOf(named: string, kindOf: (p: string) => "dir" | "file" | "none"): string {
  const t = String(named || "").trim();
  if (!t) return "";
  const kind = kindOf(t);
  if (kind === "dir") return t;
  if (kind === "file" || hasFileExt(t)) {
    const dir = path.dirname(t);
    return dir && dir !== t && !isDriveRoot(dir) ? dir : "";
  }
  return t;
}

const COMMAND_FLOORS: readonly { why: string; re: RegExp }[] = [
  { why: "要提权（提权之后沙箱就不作数了）", re: ELEVATE_RE },
  { why: "改这台机器（注册表/服务/计划任务/防火墙）", re: SYSTEM_CHANGE_RE },
  { why: "整片删除", re: WIPE_RE },
];
const INSTALL_FLOORS: readonly { why: string; re: RegExp }[] = [
  { why: "装东西", re: INSTALL_RE },
  { why: "装东西", re: INSTALLER_FILE_RE },
];

export function floorHit(f: PermitFacts, workspace = ""): string {
  const p = String(f.path || "");
  const c = String(f.command || "");
  const ts = targetsOf(f);

  if (OFF_LIMITS.some((off) => ts.some((t) => under(t, off)) || (c && c.toLowerCase().includes(off.toLowerCase())))) {
    return "碰了不许动的地方（AgentHub 那几个目录）";
  }
  if (ts.some((t) => FORBIDDEN_DIRS().some((d) => under(t, d)))) return "动系统目录";
  for (const r of COMMAND_FLOORS) {
    if (!r.re.test(c)) continue;
    if (r.why === "整片删除" && workspace && isSafeTaskScratchWipe(c, workspace)) continue;
    return r.why;
  }
  if (p && isExecutable(p)) return "写一个能被执行的文件";
  for (const r of INSTALL_FLOORS) if (r.re.test(c)) return r.why;
  return "";
}

export function spokenFloor(why: string): string {
  const w = String(why || "").replace(/^硬地板：/, "").trim();
  if (w.includes("能被执行")) return "这是个能直接运行的文件";
  if (w.includes("整片删除")) return "会整片删除";
  if (w.includes("装东西")) return "要装东西";
  if (w.includes("提权")) return "要管理员权限";
  if (w.includes("改这台机器")) return "会改这台电脑的设置";
  if (w.includes("不许动")) return "碰到了不许动的 AgentHub 目录";
  if (w.includes("系统目录")) return "在动系统目录";
  return w;
}

function spokenPlace(p: string): string {
  const parts = String(p || "").split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? "";
  const dir = parts[parts.length - 2];
  const last = parts[parts.length - 1];
  return /^[A-Za-z]:$/.test(dir) ? `${dir[0].toUpperCase()} 盘的 ${last}` : `${dir} 里的 ${last}`;
}

export function askLine(spoken: string, v: PolicyVerdict): string {
  if (v.plan === "floor") return `我得${spoken}——${spokenFloor(v.why)}，行吗？`;
  if (v.why.startsWith(REMOTE_PREFIX)) {
    const host = (v.grantOnYes ?? "").slice(REMOTE_PREFIX.length + 1);
    return `我得${spoken}——这要动别的机器${host && host !== REMOTE_UNKNOWN ? `（${host}）` : ""}，行吗？`;
  }
  if (v.why.startsWith(OUTBOUND_PREFIX)) {
    const to = (v.grantOnYes ?? "").slice(OUTBOUND_PREFIX.length + 1);
    return `我得${spoken}——这会把东西发到外面${to && to !== OUTBOUND_UNKNOWN ? `（${to}）` : ""}，行吗？`;
  }
  const where = v.grantOnYes ? spokenPlace(v.grantOnYes) : "";
  return where ? `我得${spoken}——要动工作目录外面的「${where}」，行吗？` : `我得${spoken}，行吗？`;
}

export interface GateRules {
  offLimits: string[];
  executableExt: string[];
  workspaceSourceExt: string[];
  commandRules: { why: string; re: string; flags: string }[];
  installRules: { why: string; re: string; flags: string }[];
  outboundRules: { why: string; re: string; flags: string }[];
}

export function gateRules(): GateRules {
  const serialize = (list: readonly { why: string; re: RegExp }[]) =>
    list.map((r) => ({ why: r.why, re: r.re.source, flags: r.re.flags }));
  return {
    offLimits: [...OFF_LIMITS],
    executableExt: [...EXECUTABLE_EXT],
    workspaceSourceExt: [...WORKSPACE_SOURCE_EXT],
    commandRules: serialize(COMMAND_FLOORS),
    installRules: serialize(INSTALL_FLOORS),
    outboundRules: serialize([...REMOTE_RULES, ...OUTBOUND_RULES]),
  };
}

export interface DshExtraMcpServer {
  id: string;
  serverName: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  toolCallTimeoutMs?: number;
}

export function gatePatchYaml(
  pluginUrl: string,
  rules: GateRules,
  tools?: { command: string; args: string[]; env: Record<string, string> },
  extraMcpServers: readonly DshExtraMcpServer[] = [],
): string {
  return [
    "# 由 Partita 生成（server/dshAcp.ts 的 writeDshGate），每次起 dsh 时按需重写。别手改。",
    "# 往 dsh 的工具执行前插一道闸：工作目录【里面】的硬地板也回来问 Partita。",
    "# 规则真源：server/workPolicy.ts 的 gateRules()。",
    "- insert:",
    "    - id: partita-gate",
    `      name: ${JSON.stringify(pluginUrl)}`,
    `      config: ${JSON.stringify(rules)}`,
    ...(tools ? [
      "    - id: partita-tools",
      "      name: '@deepseek-ai/dsh-mcp-client'",
      `      config: ${JSON.stringify({ serverName: DSH_TOOLS_SERVER, transport: "stdio", command: tools.command, args: tools.args, env: tools.env, toolCallTimeoutMs: 15 * 60_000 })}`,
    ] : []),
    ...extraMcpServers.flatMap((srv) => [
      `    - id: ${srv.id}`,
      "      name: '@deepseek-ai/dsh-mcp-client'",
      `      config: ${JSON.stringify({
        serverName: srv.serverName,
        transport: "stdio",
        command: srv.command,
        args: srv.args,
        ...(srv.env && Object.keys(srv.env).length ? { env: srv.env } : {}),
        toolCallTimeoutMs: srv.toolCallTimeoutMs ?? 5 * 60_000,
      })}`,
    ]),
    "",
  ].join("\n");
}

export function decidePermit(input: PolicyInput): PolicyVerdict {
  const { facts, level, workspace, granted, askedThisRun } = input;

  if (String(facts.tool || "").startsWith(`mcp__${DSH_TOOLS_SERVER}__`)) return { plan: "auto", why: "桌宠自己给的工具", grantOnYes: null };

  if (String(facts.tool || "").startsWith("mcp__skydive__")) {
    if (input.privacyOn) return { plan: "floor", why: "硬地板：隐私模式已开启，禁止截屏或操控桌面界面", grantOnYes: null };
    if (String(facts.tool) === "mcp__skydive__computer_screenshot") {
      return { plan: "auto", why: "MiniSkydive 只读截屏定位", grantOnYes: null };
    }
    if (String(facts.tool) === "mcp__skydive__computer_action" && isShowOnlyOverlayAction(facts.command)) {
      return { plan: "auto", why: "MiniSkydive 透明画布指引标注（零鼠标/键盘操作）", grantOnYes: null };
    }
    if (level === "hands_off" || granted.includes("skydive:gui")) {
      return { plan: "auto", why: "已放行 MiniSkydive 界面操控", grantOnYes: null };
    }
    return { plan: "ask", why: "MiniSkydive 将在屏幕上执行点击/输入/打开应用操作", grantOnYes: "skydive:gui" };
  }

  const hit = floorHit(facts, workspace);
  if (hit) return { plan: "floor", why: `硬地板：${hit}`, grantOnYes: null };
  if (input.writeAction) {
    const rb = canWriteActionAuto(input.writeAction);
    if (!rb.allowed) return { plan: "ask", why: rb.reason, grantOnYes: null };
  }
  if (isSafeTaskScratchWipe(String(facts.command || ""), workspace)) {
    return { plan: "auto", why: "任务文件夹内清理临时子目录", grantOnYes: null };
  }

  const ts = targetsOf(facts);

  const remote = remoteWhy(String(facts.command || ""));
  if (remote) {
    if (input.privacyOn) return { plan: "floor", why: `硬地板：隐私模式已开启，禁止自动连接别的机器（${remote}）`, grantOnYes: null };
    const key = `${REMOTE_PREFIX}:${remoteHost(String(facts.command || "")) || REMOTE_UNKNOWN}`;
    if (!granted.includes(key)) return { plan: "ask", why: `${REMOTE_PREFIX}：${remote}`, grantOnYes: key };
    if (!ts.length) return { plan: "auto", why: "这台机器这趟点过头了", grantOnYes: null };
  }

  const sending = outboundWhy(String(facts.command || ""));
  if (sending) {
    if (input.privacyOn) return { plan: "floor", why: `硬地板：隐私模式已开启，禁止自动往外发（${sending}）`, grantOnYes: null };
    const key = `${OUTBOUND_PREFIX}:${outboundHost(String(facts.command || "")) || OUTBOUND_UNKNOWN}`;
    if (input.outboundAsk && !granted.includes(key)) return { plan: "ask", why: `${OUTBOUND_PREFIX}：${sending}`, grantOnYes: key };
    if (!ts.length) return { plan: "auto", why: input.outboundAsk ? "这个去处这趟点过头了" : "外发询问没开", grantOnYes: null };
  }

  if (!ts.length) return { plan: "ask", why: "看不出要动哪儿", grantOnYes: null };

  const outside = ts.filter((x) => !under(x, workspace) && !granted.some((g) => under(x, g)));
  if (!outside.length) {
    const viaGrant = ts.filter((x) => !under(x, workspace)).map((x) => granted.find((g) => under(x, g))).find(Boolean);
    return { plan: "auto", why: viaGrant ? `这趟已经为「${viaGrant}」点过头` : "就在工作目录里", grantOnYes: null };
  }

  const t = outside[0];
  if (level === "per_job" && askedThisRun) {
    return { plan: "auto", why: "per_job 档，这趟已经问过一次了", grantOnYes: grantScopeOf(t) };
  }
  return { plan: "ask", why: `越界到没授权过的地方：${t}`, grantOnYes: grantScopeOf(t) };
}

export function seedGrants(...places: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const p of places) {
    const s = String(p || "").trim();
    if (s && !out.some((x) => norm(x) === norm(s))) out.push(s);
  }
  return out;
}
