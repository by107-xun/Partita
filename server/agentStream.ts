export function humanizeAgentLine(line: string): string | null {
  const s = line.trim();
  if (!s) return null;
  if (s.startsWith("AGY_ERROR:")) {
    const raw = s.slice("AGY_ERROR:".length).trim();
    try {
      const e = JSON.parse(raw) as { short_error?: unknown; status?: unknown };
      const msg = String(e.short_error ?? "").trim();
      const st = String(e.status ?? "").trim();
      if (msg && st) return `${st}: ${msg}`;
      if (msg) return msg;
      if (st) return st;
      return null;
    } catch {
      return s;
    }
  }
  if (!s.startsWith("{")) return s;
  let j: Record<string, unknown>;
  try { j = JSON.parse(s) as Record<string, unknown>; } catch { return s; }

  const agyEvent = String(j.event ?? "");
  if (agyEvent) return humanizeAgyEvent(agyEvent, j);

  const type = String(j.type ?? "");
  if (type === "result") {
    const r = String((j as { result?: unknown }).result ?? "").trim();
    return r || null;
  }
  if (type === "system") return null;

  if (!type && typeof j.status === "string" && ("response" in j || "error" in j)) {
    return formatAgyResultPayload(j);
  }

  const msg = (j.message ?? {}) as { content?: unknown };
  const content = Array.isArray(msg.content) ? msg.content : [];
  const out: string[] = [];
  for (const raw of content) {
    const c = (raw ?? {}) as { type?: string; text?: string; name?: string; input?: Record<string, unknown>; content?: unknown; is_error?: boolean };
    if (c.type === "text" && c.text?.trim()) out.push(c.text.trim());
    else if (c.type === "tool_use") out.push(`· 用了「${c.name || "某个工具"}」${describeToolInput(c.input)}`);
    else if (c.type === "tool_result") {
      out.push(c.is_error ? "  ↳ 没成" : "  ↳ 好了");
    }
  }
  return out.length ? out.join("\n") : null;
}

function formatAgyResultPayload(r: Record<string, unknown>): string | null {
  const resp = String(r.response ?? "").trim();
  const err = String(r.error ?? "").trim();
  if (resp && err) return `${resp}\n${err}`;
  if (resp) return resp;
  if (err) return err;
  return null;
}

function humanizeAgyEvent(event: string, j: Record<string, unknown>): string | null {
  if (event === "init") return null;
  if (event === "result") {
    const r = (j.result ?? {}) as Record<string, unknown>;
    return formatAgyResultPayload(r);
  }
  if (event === "step_update") {
    const su = (j.step_update ?? {}) as {
      state?: string;
      step_type?: string;
      tool_name?: string;
      tool_info?: { name?: string; parameters?: Record<string, unknown>; error?: string | { message?: string } };
      subagent_info?: { subagents?: Array<{ role?: string; type_name?: string }> };
    };
    if (su.state !== "DONE") return null;
    if (su.step_type === "tool") {
      const info = su.tool_info;
      const name = String(info?.name || su.tool_name || "某个工具");
      const desc = describeToolInput(info?.parameters);
      const errObj = info?.error;
      const errMsg = typeof errObj === "string"
        ? errObj.trim()
        : errObj && typeof errObj === "object"
          ? String(errObj.message ?? "").trim()
          : "";
      const tail = errObj ? (errMsg ? `  ↳ 没成：${errMsg.slice(0, 120)}` : "  ↳ 没成") : "  ↳ 好了";
      return `· 用了「${name}」${desc}\n${tail}`;
    }
    const subs = Array.isArray(su.subagent_info?.subagents) ? su.subagent_info.subagents : [];
    if (subs.length) {
      const names = subs.map((x) => String(x?.role || x?.type_name || "子代理").trim()).filter(Boolean);
      if (names.length) return `· 派了子代理：${names.join("、")}`;
    }
    return null;
  }
  return null;
}

const TOOL_INPUT_KEYS = [
  "file_path", "path", "Path", "TargetFile", "AbsolutePath", "DirectoryPath", "SearchDirectory", "SearchPath",
  "notebook_path", "command", "CommandLine", "pattern", "Pattern", "url", "Url", "query", "Query",
] as const;

function describeToolInput(input?: Record<string, unknown>): string {
  if (!input) return "";
  for (const k of TOOL_INPUT_KEYS) {
    const v = input[k];
    if (typeof v === "string" && v.trim()) return `：${v.trim().slice(0, 80)}`;
  }
  return "";
}

export function humanizeChunk(pending: string, chunk: string): { text: string; rest: string } {
  const all = pending + chunk;
  const lines = all.split(/\r?\n/);
  const rest = lines.pop() ?? "";
  const out: string[] = [];
  for (const line of lines) {
    const h = humanizeAgentLine(line);
    if (h) out.push(h);
  }
  return { text: out.length ? out.join("\n") + "\n" : "", rest };
}
