export const CLAUDE_TOOLS = [
  "Bash", "Read", "Write", "Edit", "Glob", "Grep",
  "WebSearch", "WebFetch", "NotebookEdit", "TodoWrite", "Task",
  "mcp__partita",
] as const;
export type ClaudeTool = (typeof CLAUDE_TOOLS)[number];

const SAYS: { re: RegExp; tool: ClaudeTool }[] = [
  { re: /WebSearch|联网搜|上网搜|网络搜索|搜索权限|查官网|访问网络|联网权限/i, tool: "WebSearch" },
  { re: /WebFetch|抓取网页|打开网址|读网页|下载页面/i, tool: "WebFetch" },
  { re: /\bWrite\b|写入|写文件|创建文件|新建文件|落盘|存到|保存到|装到.{0,4}盘|写.{0,3}盘/i, tool: "Write" },
  { re: /\bEdit\b|改文件|修改文件|编辑文件/i, tool: "Edit" },
  { re: /\bRead\b|读文件|查看文件|读取文件/i, tool: "Read" },
  { re: /\bGlob\b|找文件|列目录|遍历目录/i, tool: "Glob" },
  { re: /\bGrep\b|搜内容|全文搜索/i, tool: "Grep" },
  { re: /\bBash\b|PowerShell|命令行|执行权限|跑命令|winget|choco|运行安装|执行安装/i, tool: "Bash" },
];

export function looksLikePermissionWall(output: string): boolean {
  const t = String(output || "");
  return /权限|授权|allowedTools|permission|not allowed|没有权限|放开|开放|批准/i.test(t);
}

export function permissionWall(output: string): ClaudeTool[] {
  const t = String(output || "");
  if (!looksLikePermissionWall(t)) return [];
  const want: ClaudeTool[] = [];
  for (const s of SAYS) if (s.re.test(t) && !want.includes(s.tool)) want.push(s.tool);
  return want;
}

export function currentAllowed(command: string): string[] | null {
  const m = String(command || "").match(/--allowed-?tools[= ]+(?:"([^"]*)"|'([^']*)'|(\S+))/i);
  if (!m) return null;
  const raw = m[1] ?? m[2] ?? m[3] ?? "";
  return raw.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
}

export interface WidenResult {
  command: string;
  added: ClaudeTool[];
  why: string;
}

export function widenAllowedTools(command: string, add: readonly string[]): WidenResult {
  const cmd = String(command || "");
  const want = add.filter((x): x is ClaudeTool => (CLAUDE_TOOLS as readonly string[]).includes(x));
  if (!want.length) return { command: cmd, added: [], why: "没有一样是我认得的权限名" };
  const now = currentAllowed(cmd);
  if (now === null) {
    return { command: cmd, added: [], why: "这只手的命令行里没写 --allowedTools，白名单不是我立的，我不替主人发明一个" };
  }
  const added = want.filter((w) => !now.some((x) => x.toLowerCase() === w.toLowerCase()));
  if (!added.length) return { command: cmd, added: [], why: "它要的这几样白名单里本来就有——加宽解决不了这次的问题" };
  const next = [...now, ...added].join(",");
  const out = cmd.replace(/--allowed-?tools[= ]+(?:"[^"]*"|'[^']*'|\S+)/i, `--allowedTools "${next}"`);
  return { command: out, added, why: "" };
}

export function permitWords(tools: readonly string[]): string {
  const WORD: Record<string, string> = {
    WebSearch: "联网查资料", WebFetch: "打开网页看内容",
    Write: "往硬盘写文件", Edit: "改文件", Read: "读文件",
    Glob: "找文件", Grep: "在文件里搜内容", Bash: "跑命令",
    NotebookEdit: "改笔记本文件", TodoWrite: "记待办", Task: "开子任务", "mcp__partita": "用桌宠自己的工具",
  };
  return tools.map((t) => WORD[t] || t).join("、");
}
