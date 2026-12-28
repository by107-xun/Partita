import { parseJudgeJson } from "./parseJudgeJson";
import type { JudgeChat } from "./JudgeChat";

export interface McpArgsInput {
  toolName: string;
  description: string;
  schema?: Record<string, unknown>;
  task: string;
  recentCtx?: string;
  lore?: readonly string[];
}

interface Prop { name: string; type: string; desc: string; required: boolean; enum?: string[] }

export function describeSchema(schema?: Record<string, unknown>): Prop[] {
  const props = schema?.properties;
  if (!props || typeof props !== "object") return [];
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as string[]) : []);
  const out: Prop[] = [];
  for (const [name, raw] of Object.entries(props as Record<string, unknown>)) {
    const p = (raw ?? {}) as Record<string, unknown>;
    const t = p.type;
    out.push({
      name,
      type: typeof t === "string" ? t : Array.isArray(t) ? (t as string[]).join("|") : "any",
      desc: typeof p.description === "string" ? p.description.trim().slice(0, 120) : "",
      required: required.has(name),
      enum: Array.isArray(p.enum) ? (p.enum as unknown[]).map(String).slice(0, 12) : undefined,
    });
  }
  return out;
}

function schemaLines(props: readonly Prop[]): string {
  return props.map((p) => {
    const bits = [`${p.name}（${p.type}${p.required ? "，必填" : ""}）`];
    if (p.enum?.length) bits.push(`只能是：${p.enum.join(" / ")}`);
    if (p.desc) bits.push(p.desc);
    return `· ${bits.join("　")}`;
  }).join("\n");
}

export function keepKnownArgs(raw: unknown, props: readonly Prop[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const allow = new Set(props.map((p) => p.name));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (props.length && !allow.has(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    out[k] = v;
  }
  return out;
}

export function missingRequired(args: Record<string, unknown>, props: readonly Prop[]): string[] {
  return props.filter((p) => p.required && !(p.name in args)).map((p) => p.name);
}

export interface McpArgsResult {
  args: Record<string, unknown>;
  missing: string[];
}

export async function fillMcpArgs(chat: JudgeChat, input: McpArgsInput): Promise<McpArgsResult> {
  const props = describeSchema(input.schema);
  if (!props.length) return { args: {}, missing: [] };

  try {
    const raw = await chat({
      maxTokens: 200, temperature: 0, json: true,
      system: `你在给一个工具填参数，只输出一行 JSON，别的都不要。

工具：${input.toolName}
它是干什么的：${input.description || "（服务器没写说明）"}

参数表：
${schemaLines(props)}

${input.lore?.length ? `以前用它踩过的坑（**这些是实打实撞出来的，比参数说明更靠谱**）：
${input.lore.map((l) => `· ${l}`).join("\n")}

` : ""}规矩：
· 只输出参数表里【有】的键，别自己发明参数。
· 拿不准的可选参数就【不填】，别硬编一个——空着比编错强。
· 必填的从【主人交代的事】和【最近对话】里取；实在取不到就留空，外面会去问主人。
· 只输出 JSON 对象，比如 {"text":"你好"}。`,
      user: `【最近对话】\n${input.recentCtx || "（无）"}\n\n【主人交代的事】${input.task}`,
    });
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return { args: {}, missing: props.filter((p) => p.required).map((p) => p.name) };
    const args = keepKnownArgs(parseJudgeJson(m[0]), props);
    return { args, missing: missingRequired(args, props) };
  } catch {
    return { args: {}, missing: props.filter((p) => p.required).map((p) => p.name) };
  }
}
