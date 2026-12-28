import type { JudgeChat } from "../judge/JudgeChat";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import type { McpCapability } from "../mcp/McpRegistry";

export async function pickMcpCap(chat: JudgeChat, task: string, caps: readonly McpCapability[]): Promise<McpCapability | null> {
  if (!caps.length) return null;
  const list = caps.map((c) => `- ${c.id}：${c.name}｜${c.description.slice(0, 120)}`).join("\n");
  try {
    const raw = await chat({
      maxTokens: 60, temperature: 0, json: true,
      system: `主人要办一件事，从下面的外部工具里挑一个最合适的。只输出 JSON：{"cap":"工具id"}，没有合适的写 {"cap":""}。\n\n${list}`,
      user: task,
    });
    const j = parseJudgeJson<{ cap?: unknown }>(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    return caps.find((c) => c.id === j.cap) ?? null;
  } catch { return null; }
}
