export const OUTBOUND_RULES: readonly { why: string; re: RegExp }[] = [
  { why: "用 curl 发东西", re: /\bcurl(?:\.exe)?\b[^\n;|]*\s(?:-d\b|--data\S*|-F\b|--form\S*|-T\b|--upload-file\b|--json\b|-X\s*(?:POST|PUT|PATCH|DELETE)\b|--request\s+(?:POST|PUT|PATCH|DELETE)\b)/i },
  { why: "用 wget 发东西", re: /\bwget(?:\.exe)?\b[^\n;|]*\s--(?:post-data|post-file|body-data|body-file|method=(?:POST|PUT|PATCH|DELETE)\b)/i },
  { why: "用 PowerShell 发请求", re: /\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^\n;|]*\s-(?:Method\s+['"]?(?:Post|Put|Patch|Delete)\b|Body\b|InFile\b|Form\b)/i },
  { why: "传文件到别的机器", re: /(?:^|[\s;&|(])(?:scp|sftp|ftp|rsync)(?:\.exe)?\s/i },
  { why: "推代码", re: /\bgit(?:\.exe)?\s+push\b/i },
  { why: "在 GitHub 上发东西", re: /\bgh(?:\.exe)?\s+(?:pr|issue|release|gist|repo)\s+(?:create|upload|edit|comment)\b/i },
  { why: "发布软件包", re: /\b(?:npm|pnpm|yarn)\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b|\bcargo\s+publish\b/i },
  { why: "发邮件", re: /\bSend-MailMessage\b|\bsendmail\b/i },
  { why: "在命令里写代码发请求", re: /\brequests\.(?:post|put|patch)\s*\(|\bhttpx\.(?:post|put|patch)\s*\(|\bmethod\s*[:=]\s*['"](?:POST|PUT|PATCH)['"]|\.Upload(?:File|String|Data)\s*\(/i },
];

export const REMOTE_RULES: readonly { why: string; re: RegExp }[] = [
  { why: "登录别的机器", re: /(?:^|[\s;&|("'\\/])(?:ssh|plink|mosh)(?:\.exe)?["']?\s+(?!-V\b)\S/i },
  { why: "传文件到别的机器", re: /(?:^|[\s;&|("'\\/])(?:scp|sftp|pscp)(?:\.exe)?["']?\s/i },
  { why: "传文件到别的机器", re: /(?:^|[\s;&|("'\\/])rsync(?:\.exe)?["']?\s[^\n;|]*[\w.-]+:/i },
  { why: "远程控制别的机器", re: /\b(?:Enter-PSSession|New-PSSession)\b|\bInvoke-Command\b[^\n;|]*-ComputerName\b|\bmstsc(?:\.exe)?\b/i },
];

export function remoteWhy(command: string): string {
  const c = String(command || "");
  return REMOTE_RULES.find((r) => r.re.test(c))?.why ?? "";
}

export function remoteHost(command: string): string {
  const c = String(command || "");
  const at = /(?:^|[\s"'])[\w.-]+@([\w.-]+)/.exec(c)?.[1];
  if (at) return at.toLowerCase();
  const pc = /-ComputerName\s+['"]?([\w.-]+)/i.exec(c)?.[1] ?? /\bmstsc(?:\.exe)?\b[^\n;|]*\/v:([\w.-]+)/i.exec(c)?.[1];
  if (pc) return pc.toLowerCase();
  const m = /(?:^|[\s;&|(])(?:ssh|plink|mosh)(?:\.exe)?\s+((?:-[A-Za-z]+(?:\s+(?!-)\S+)?\s+)*)([\w.-]+)/i.exec(c);
  return m?.[2] ? m[2].toLowerCase() : "";
}

export function outboundWhy(command: string): string {
  const c = String(command || "");
  return OUTBOUND_RULES.find((r) => r.re.test(c))?.why ?? "";
}

export function outboundHost(command: string): string {
  const c = String(command || "");
  const url = /\b(?:https?|ftp|sftp):\/\/(?:[^/\s"'@]+@)?([^/\s"':?#]+)/i.exec(c)?.[1];
  if (url) return url.toLowerCase();
  const remote = /(?:^|\s)(?:[\w.-]+@)([\w.-]+\.[\w.-]+|[\w-]+):/.exec(c)?.[1];
  return remote ? remote.toLowerCase() : "";
}

const SAY_OFF = /(?:发到外面|往外发|外发)[^，。！？]{0,6}(?:不用|别|不要|不必)[^，。！？]{0,2}问|(?:关掉?|关闭)[^，。！？]{0,2}外发询问/;
const SAY_ON = /(?:发到外面|往外发|外发)[^，。！？]{0,8}(?:先|要)?问(?:一下|一声|下)?我|(?:打开|开启|开)[^，。！？]{0,2}外发询问/;

export function outboundIntent(text: string): boolean | null {
  const t = String(text || "");
  if (SAY_OFF.test(t)) return false;
  return SAY_ON.test(t) ? true : null;
}
