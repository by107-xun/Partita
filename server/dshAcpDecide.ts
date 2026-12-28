export interface PermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export type OwnerAnswer = "allow" | "reject";

export function pickPermissionOption(options: readonly PermissionOption[], answer: OwnerAnswer): string | null {
  const want = answer === "allow" ? "allow_once" : "reject_once";
  const byKind = options.find((o) => o.kind === want);
  if (byKind) return byKind.optionId;
  const idRe = answer === "allow" ? /^allow[-_]?once$/i : /^reject[-_]?once$/i;
  const byId = options.find((o) => idRe.test(o.optionId));
  if (byId) return byId.optionId;
  return null;
}

export function spokenPermit(what: string): string {
  const t = String(what || "").trim();
  if (!t) return "动个东西";
  const verb = t.slice(0, 1);
  const rest = t.slice(1).trim();
  if ("写改读动".includes(verb)) {
    const parts = rest.split(/[\\/]+/).filter(Boolean);
    const file = parts[parts.length - 1] ?? rest;
    const dir = parts.length >= 2 ? parts[parts.length - 2] : "";
    return dir ? `${verb} ${dir} 里的 ${file}` : `${verb} ${file}`;
  }
  if (verb === "跑") {
    const head = rest.split(/\s+/)[0]?.replace(/\.exe$/i, "") ?? "";
    return head ? `跑一条 ${head} 命令` : "跑条命令";
  }
  return t.length <= 18 ? t : `${t.slice(0, 18)}…`;
}

const QUIET_COMMANDS = new Set([
  "write-output", "write-host", "echo", "get-date", "test-path", "join-path", "split-path", "resolve-path",
  "select-object", "format-list", "format-table", "out-string", "out-null", "where-object", "foreach-object",
  "sort-object", "measure-object", "get-item", "get-childitem", "get-content", "if", "else", "elseif",
  "try", "catch", "finally",
]);
const LOUD_COMMANDS = [
  "remove-item", "rm", "del", "rmdir", "rd", "move-item", "rename-item", "copy-item",
  "set-content", "add-content", "out-file", "new-item", "start-process",
  "invoke-webrequest", "invoke-restmethod", "curl", "wget", "winget", "pip", "npm",
  "reg", "sc", "schtasks", "netsh",
];

export function spokenCommand(command: string): string {
  const c = String(command || "").trim();
  if (!c) return "跑条命令";
  const isAssignment = (s: string) => /^\$[\w:]+\s*=/.test(s);
  const heads = c.split(/[;\n\r|{}]+/)
    .map((s) => s.trim())
    .filter((s) => s && !isAssignment(s) && !/^["'#]/.test(s))
    .map((s) => (s.replace(/^[&(\s]+/, "").split(/\s+/)[0] ?? "").replace(/\.exe$/i, ""))
    .filter(Boolean);
  const loud = LOUD_COMMANDS.map((k) => heads.find((h) => h.toLowerCase() === k)).find(Boolean);
  const best = loud
    ?? heads.find((h) => !QUIET_COMMANDS.has(h.toLowerCase()))
    ?? heads[0]
    ?? (c.split(/\s+/)[0] ?? "").replace(/\.exe$/i, "");
  const statements = c.split(/[;\n\r]+/).map((s) => s.trim()).filter((s) => s && !isAssignment(s));
  return statements.length > 1 ? `跑一段命令（里面有 ${best}）` : `跑一条 ${best} 命令`;
}

export function spokenAsk(title: string, facts: PermitFacts): string {
  const cmd = String(facts.command || "").trim();
  if (cmd && !String(facts.path || "").trim()) return spokenCommand(cmd);
  return spokenPermit(title);
}

export interface StepUpdate {
  sessionUpdate?: string;
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: Record<string, unknown>;
  content?: unknown;
}

export function describeToolCall(u: StepUpdate): string {
  const tool = String(u.title || "").trim();
  const a = u.rawInput ?? {};
  const path = String(a.file_path ?? a.path ?? a.abs_path ?? "").trim();
  const cmd = String(a.command ?? a.script ?? "").trim().replace(/\s+/g, " ");
  if (path) {
    if (/write|create/i.test(tool)) return `写 ${path}`;
    if (/edit|replace/i.test(tool)) return `改 ${path}`;
    if (/read|view|cat/i.test(tool)) return `读 ${path}`;
    return `动 ${path}`;
  }
  if (cmd) return `跑 ${cmd.slice(0, 60)}`;
  const url = String(a.url ?? a.query ?? "").trim();
  if (url) return `查 ${url.slice(0, 50)}`;
  return tool ? `用 ${tool}` : "";
}

export function describeStep(u: StepUpdate): string {
  const kind = String(u.sessionUpdate || "");
  const what = describeToolCall(u);
  if (!what) return "";
  if (kind === "tool_call") return `在${what}`;
  if (kind === "tool_call_update" && u.status === "completed") return `${what}——好了`;
  if (kind === "tool_call_update" && u.status === "failed") return `${what}——没成`;
  return "";
}

export function stepForPet(line: string): string {
  const s = (line || "").trim();
  if (!s.startsWith("在") || /——(好了|没成)$/.test(s)) return "";
  const body = s.slice(1);
  if (body.startsWith("跑 ")) return "在跑一条命令";
  const m = /^(写|读|改|动) (.+)$/.exec(body);
  if (m) return `在${m[1]} ${m[2].split(/[\\/]/).filter(Boolean).pop() ?? m[2]}`;
  const q = /^查 (.+)$/.exec(body);
  if (q) {
    try { return `在查网页 ${new URL(q[1]).hostname}`; } catch { return `在查 ${q[1].slice(0, 20)}`; }
  }
  if (/^用 web_search$/i.test(body)) return "在网上搜";
  return s.slice(0, 24);
}

export interface PermitFacts {
  tool: string;
  path: string;
  command: string;
}

export type ResultSpeaker = "reply" | "report" | "nobody";

export function resultSpeaker(stop: "finished" | "crashed" | "cancelled", beforeReply: boolean): ResultSpeaker {
  if (stop === "cancelled") return "nobody";
  if (stop === "finished") return "report";
  return beforeReply ? "reply" : "report";
}
