export const name = "partita-gate";

const WRITE_TOOLS = /^(write|edit|multi_?edit|apply_?patch|create|delete|move|copy|rename)$/i;
const EDITOR_WRITES = new Set(["create", "str_replace", "insert", "undo_edit"]);

function normPath(p) {
  return String(p || "").trim().replace(/^["']|["']$/g, "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function isAbsolute(p) {
  return /^[a-z]:\\/i.test(p) || p.startsWith("\\\\") || p.startsWith("/");
}

export function under(child, parent) {
  const c = normPath(child);
  const p = normPath(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}\\`);
}

function extOf(p) {
  const m = /\.[^.\\/]+$/.exec(String(p || ""));
  return m ? m[0].toLowerCase() : "";
}

function allAbsolutePaths(command) {
  return [...String(command || "").matchAll(/"([A-Za-z]:[\\/][^"]*)"|'([A-Za-z]:[\\/][^']*)'|(?<![A-Za-z0-9])([A-Za-z]:[\\/][^"'\s;|&]*)/g)].map((m) => m[1] ?? m[2] ?? m[3]).filter(Boolean);
}

export function compileGateRules(config) {
  const c = config && typeof config === "object" ? config : {};
  const strings = (v) => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : []);
  const regexes = (v) => (Array.isArray(v) ? v : []).flatMap((r) => {
    try {
      return [{ why: String(r.why || "硬地板"), re: new RegExp(String(r.re), String(r.flags || "").replace(/g/g, "")) }];
    } catch {
      return [];
    }
  });
  return {
    offLimits: strings(c.offLimits),
    executableExt: new Set(strings(c.executableExt).map((e) => e.toLowerCase())),
    workspaceSourceExt: new Set(strings(c.workspaceSourceExt).map((e) => e.toLowerCase())),
    commandRules: regexes(c.commandRules),
    installRules: regexes(c.installRules),
    outboundRules: regexes(c.outboundRules),
  };
}

const PROTECTED_TASK_SUBDIRS = new Set(["素材", "产出"]);

function splitSimpleArgs(cmd) {
  const out = [];
  let cur = "";
  let quote = "";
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

function isSafeTaskScratchWipe(command, cwd) {
  const w = normPath(cwd);
  const wParts = w.split("\\").filter(Boolean);
  if (wParts.length < 2 || wParts[wParts.length - 2] !== "桌宠任务") return false;
  const c = String(command || "").trim();
  if (!c || /[;\r\n|&`$<>?*]|(?:^|[\s"'\\/])\.\.(?:[\s"'\\/]|$)/.test(c)) return false;
  const tokens = splitSimpleArgs(c);
  if (!tokens || tokens.length < 2) return false;
  const head = tokens[0].toLowerCase();
  const targets = [];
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
  const raw = targets[0].trim().replace(/^[.][\\/]+/, "").replace(/\//g, "\\").replace(/\\+/g, "\\").replace(/\\+$/, "");
  if (!raw || raw === "." || raw.startsWith("\\")) return false;
  if (raw.split("\\").some((seg) => seg === "." || seg === "..")) return false;
  const abs = /^[a-z]:\\/i.test(raw) ? normPath(raw) : normPath(`${w}\\${raw}`);
  if (!abs.startsWith(`${w}\\`)) return false;
  const top = abs.slice(w.length + 1).split("\\")[0];
  return Boolean(top && top !== "." && !PROTECTED_TASK_SUBDIRS.has(top));
}

export function gateFloorOf(rules, toolName, args, cwd) {
  const tool = String(toolName || "");
  const a = args && typeof args === "object" ? args : {};
  const editor = /str_replace/i.test(tool);
  const rawPath = String(a.file_path ?? a.path ?? a.abs_path ?? "").trim();
  const command = editor ? "" : String(a.command ?? a.script ?? "");
  const abs = rawPath && !isAbsolute(rawPath.replace(/\//g, "\\")) && cwd
    ? `${String(cwd).replace(/[\\/]+$/, "")}\\${rawPath}`
    : rawPath;
  const targets = abs ? [abs] : allAbsolutePaths(command);

  if (rules.offLimits.some((off) => targets.some((t) => under(t, off)) || (command && command.toLowerCase().includes(off.toLowerCase())))) {
    return "碰了不许动的地方（AgentHub 那几个目录）";
  }
  for (const r of rules.commandRules) {
    if (!command || !r.re.test(command)) continue;
    if (r.why === "整片删除" && cwd && isSafeTaskScratchWipe(command, cwd)) continue;
    return r.why;
  }
  const writes = WRITE_TOOLS.test(tool)
    || (editor && EDITOR_WRITES.has(String(a.command || "")))
    || "content" in a || "new_str" in a || "new_string" in a || "file_text" in a;
  const sourceInWs = !!cwd && rules.workspaceSourceExt.has(extOf(abs)) && under(abs, cwd);
  if (abs && writes && rules.executableExt.has(extOf(abs)) && !sourceInWs) return "写一个能被执行的文件";
  for (const r of rules.installRules) if (command && r.re.test(command)) return r.why;
  return "";
}

export function gateOutboundOf(rules, toolName, args) {
  if (/str_replace/i.test(String(toolName || ""))) return "";
  const a = args && typeof args === "object" ? args : {};
  const command = String(a.command ?? a.script ?? "");
  if (!command) return "";
  return rules.outboundRules.find((r) => r.re.test(command))?.why ?? "";
}

export function apply(ctx, config) {
  const rules = compileGateRules(config);
  ctx.logger?.warn?.(`[partita-gate] 已接上：${rules.commandRules.length + rules.installRules.length} 条命令规则、${rules.executableExt.size} 种可执行后缀`);
  ctx.on("tools/pre-execute", async (exec, next) => {
    let hit = "";
    try {
      hit = gateFloorOf(rules, exec.name, exec.arguments, exec.agent?.session?.header?.cwd);
      if (!hit) {
        const sending = gateOutboundOf(rules, exec.name, exec.arguments);
        if (sending) return { kind: "ask", reason: `Partita 外发：${sending}` };
      }
    } catch {
      hit = "判不出来（闸门自己出错了）";
    }
    if (hit) return { kind: "ask", reason: `Partita 硬地板：${hit}` };
    return next();
  });
}
