import { execFile } from "node:child_process";
import fs from "node:fs";
import { dataPath, resDir } from "./paths";

export interface MachineEnv {
  probedAt: string;
  installKey?: string;
  os: string;
  osVer: string;
  ps: string;
  ansiCp: number;
  desktop: string;
  documents: string;
  cmds: Record<string, string>;
  com: string[];
}

const PROBE_PS = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$o = [ordered]@{}
$o.ps = $PSVersionTable.PSVersion.ToString()
$os = Get-CimInstance Win32_OperatingSystem
$o.os = [string]$os.Caption
$o.osVer = [string]$os.Version
$o.ansiCp = (Get-Culture).TextInfo.ANSICodePage
$o.desktop = [Environment]::GetFolderPath('Desktop')
$o.documents = [Environment]::GetFolderPath('MyDocuments')
$c = [ordered]@{}
foreach ($n in 'pwsh','python','py','node','npm','git','pandoc','ffmpeg','winget','soffice','7z','curl') {
  $x = Get-Command $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($x) { $c[$n] = $x.Source }
}
$o.cmds = $c
$m = @()
foreach ($p in 'Word.Application','Excel.Application','PowerPoint.Application','KWPS.Application','KET.Application','KWPP.Application') {
  if (Test-Path ("Registry::HKEY_CLASSES_ROOT\\" + $p)) { $m += $p }
}
$o.com = $m
$o | ConvertTo-Json -Compress -Depth 3
`;

export function parseMachineProbe(stdout: string, now = Date.now()): MachineEnv | null {
  const s = String(stdout || "");
  const at = s.indexOf("{");
  if (at < 0) return null;
  try {
    const j = JSON.parse(s.slice(at, s.lastIndexOf("}") + 1)) as Record<string, unknown>;
    const cmds: Record<string, string> = {};
    if (j.cmds && typeof j.cmds === "object") {
      for (const [k, v] of Object.entries(j.cmds as Record<string, unknown>)) if (typeof v === "string" && v) cmds[k] = v;
    }
    const com = Array.isArray(j.com) ? j.com.map(String) : typeof j.com === "string" ? [j.com] : [];
    return {
      probedAt: new Date(now).toISOString(),
      os: String(j.os ?? ""), osVer: String(j.osVer ?? ""), ps: String(j.ps ?? ""),
      ansiCp: Number(j.ansiCp) || 0,
      desktop: String(j.desktop ?? ""), documents: String(j.documents ?? ""),
      cmds, com,
    };
  } catch { return null; }
}

const isStoreStub = (n: string, p: string) => /^(python3?|py)$/.test(n) && /\\WindowsApps\\/i.test(p);

export function machineLines(env: MachineEnv | null): string[] {
  if (!env) return [];
  const has = (n: string) => !!env.cmds[n] && !isStoreStub(n, env.cmds[n]);
  const out: string[] = [`- 系统：${env.os || "Windows"}${env.osVer ? `（${env.osVer}）` : ""}。`];
  if (has("pwsh")) out.push(`- 装了 PowerShell 7（\`${env.cmds.pwsh}\`），另有 Windows PowerShell ${env.ps}。先用 \`$PSVersionTable.PSVersion\` 看一眼你的 \`pwsh\` 工具实际跑的是哪个。`);
  else out.push(`- 没装 PowerShell 7：你的 \`pwsh\` 工具实际跑的是 **Windows PowerShell ${env.ps || "5.1"}**。`);
  if (env.ansiCp === 936) out.push("- 系统默认编码是 GBK（936）：`.ps1` 不带 BOM 就按 GBK 读，里面的中文会变乱码；读写中文文本文件都显式写 `-Encoding UTF8`。");
  if (env.desktop) out.push(`- 桌面在 \`${env.desktop}\`，文档在 \`${env.documents}\`（以这两个为准，别自己拼 \`%USERPROFILE%\\Desktop\`）。`);
  const names = ["git", "node", "npm", "python", "py", "pandoc", "ffmpeg", "soffice", "7z", "winget", "curl"];
  const got = names.filter(has);
  const miss = names.filter((n) => !has(n) && !(n === "py" && has("python")) && !(n === "npm" && !has("node")));
  if (got.length) out.push(`- 手边现成的命令：${got.map((n) => `\`${n}\``).join("、")}。`);
  if (miss.length) out.push(`- 没有的：${miss.map((n) => `\`${n}\``).join("、")}${env.cmds.python && isStoreStub("python", env.cmds.python) ? "（`python` 只是微软商店的占位，一跑就弹商店，别用）" : ""}——别去试，也别自己装。`);
  const office = env.com.filter((c) => /^(Word|Excel|PowerPoint)\./.test(c)).map((c) => c.split(".")[0]);
  const wps = env.com.some((c) => /^K(WPS|ET|WPP)\./.test(c));
  if (office.length) out.push(`- 装了 Microsoft Office（${office.join(" / ")}），能用 COM 调（\`New-Object -ComObject Word.Application\`）；启动要半分钟到一分钟，超时给够，用完 \`Quit()\`。`);
  else if (wps) out.push("- 没有 Microsoft Office，装了 WPS：COM 名字是 `KWPS.Application`（文字）/ `KET.Application`（表格）/ `KWPP.Application`（演示）。");
  else out.push("- 没有 Office 也没有 WPS：要出 .docx / .xlsx 先跟主人说清楚，别硬造。");
  return out;
}

const FILE = () => dataPath("machine-env.json");
let cached: MachineEnv | null | undefined;

export function installKey(): string {
  let m = 0;
  try { m = Math.round(fs.statSync(process.execPath).mtimeMs); } catch {  }
  return `${process.execPath}|${m}|${resDir()}`;
}

export function machineEnv(): MachineEnv | null {
  if (cached !== undefined) return cached;
  try { cached = parseMachineProbe(fs.readFileSync(FILE(), "utf8")); } catch { cached = null; }
  return cached;
}

export function startMachineProbe(): void {
  if (process.platform !== "win32" || process.env.PARTITA_MACHINE_PROBE === "0") return;
  const key = installKey();
  let saved: { installKey?: string } = {};
  try { saved = JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch {  }
  if (saved.installKey === key) return;
  const encoded = Buffer.from(PROBE_PS, "utf16le").toString("base64");
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
    { windowsHide: true, timeout: 60_000, encoding: "utf8" },
    (err, stdout) => {
      const env = err ? null : parseMachineProbe(stdout);
      if (!env) { console.warn("[这台电脑] 没查成，dsh 用上次存下的（或通用说法）"); return; }
      env.installKey = key;
      cached = env;
      try { fs.writeFileSync(FILE(), JSON.stringify(env, null, 1), "utf8"); } catch {  }
      console.log(`[这台电脑] 这次安装头一回启动，查了一遍：${env.os}｜PowerShell ${env.ps}｜命令 ${Object.keys(env.cmds).length} 个｜办公 ${env.com.join("、") || "无"}`);
    });
}
