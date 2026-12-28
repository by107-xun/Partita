import type { JudgeChat } from "./JudgeChat";

export const MAX_GUESSES = 5;

export function cleanPackageNames(raw: string): string[] {
  const out: string[] = [];
  for (const line of (raw || "").split(/[\n,、]/)) {
    const s = line.trim()
      .replace(/^[-*\d.\s]+/, "")
      .replace(/^[`"'「『]+|[`"'」』]+$/g, "")
      .trim();
    if (!s || s.length > 100) continue;
    if (!/^@?[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/i.test(s)) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= MAX_GUESSES) break;
  }
  return out;
}

export async function guessMcpPackages(chat: JudgeChat, want: string): Promise<string[]> {
  const t = (want || "").trim();
  if (!t) return [];
  try {
    const raw = await chat({
      maxTokens: 120, temperature: 0,
      system: `主人想装一个 MCP 服务器（Model Context Protocol server），你猜猜它在 npm 上可能叫什么。

规矩：
· 只输出 npm 包名，一行一个，最多 ${MAX_GUESSES} 个，别的什么都别写。
· 官方那批是 @modelcontextprotocol/server-XXX 这种形状（XXX 是 filesystem、memory、git 这类）。
· 第三方的常见形状是 xxx-mcp、mcp-server-xxx、@某某/mcp-xxx。
· **拿不准就少猜几个**。猜错了会被核验拦下来，不丢人；但硬凑一堆没影的只是浪费。
· 完全没头绪就输出 NONE。`,
      user: `主人说：${t}`,
    });
    if (/^\s*NONE\s*$/i.test(raw)) return [];
    return cleanPackageNames(raw);
  } catch { return []; }
}
