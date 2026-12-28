export function humanizeAgentLine(line: string): string | null {
  const s = line.trim();
  if (!s) return null;
  if (!s.startsWith("{")) return s;
  let j: Record<string, unknown>;
  try { j = JSON.parse(s) as Record<string, unknown>; } catch { return s; }

  const type = String(j.type ?? "");
  if (type === "result") {
    const r = String((j as { result?: unknown }).result ?? "").trim();
    return r || null;
  }
  if (type === "system") return null;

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

function describeToolInput(input?: Record<string, unknown>): string {
  if (!input) return "";
  for (const k of ["file_path", "path", "notebook_path", "command", "pattern", "url", "query"]) {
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
