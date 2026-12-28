import fs from "node:fs";
import path from "node:path";

export type AdapterKind = "channel" | "device";
export type AdapterStrategyAxis =
  | "official_api"
  | "local_storage_readonly"
  | "os_side_channel"
  | "composable_oss";

export interface AdapterDryRunRecord {
  at: number;
  ok: boolean;
  sampleCount: number;
  samples: readonly string[];
  summary: string;
}

export interface AdapterManifest {
  id: string;
  name: string;
  kind: AdapterKind;
  target: string;
  strategyAxis: AdapterStrategyAxis;
  components: readonly string[];
  command: string;
  args: readonly string[];
  dryRunArgs?: readonly string[];
  requiredEnv?: readonly string[];
  readOnly: boolean;
  approved: boolean;
  enabled: boolean;
  createdAt: number;
  approvedAt?: number;
  lastDryRun?: AdapterDryRunRecord;
}

export interface SafetyFinding {
  severity: "blocker" | "warning";
  rule: string;
  file: string;
  line?: number;
  detail: string;
}

export interface AdapterSafetyReport {
  ok: boolean;
  blockers: SafetyFinding[];
  warnings: SafetyFinding[];
  filesScanned: number;
}

export const ALLOWED_ADAPTER_COMMANDS = new Set([
  "node",
  "node.exe",
  "python",
  "python.exe",
  "python3",
  "python3.exe",
  "tsx",
  "uv",
  "uv.exe",
  "pwsh",
  "pwsh.exe",
  "powershell",
  "powershell.exe",
]);

const SCANNABLE_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".py", ".ps1", ".sh", ".go", ".rs"]);
const SKIP_SCAN_DIRS = new Set(["node_modules", ".venv", "__pycache__", ".git", "dist", "target"]);
const MAX_SCAN_FILES = 80;
const MAX_SCAN_BYTES = 512 * 1024;

interface SafetyRule {
  id: string;
  severity: "blocker" | "warning";
  re: RegExp;
  detail: string;
  channelOnly?: boolean;
}

const SAFETY_RULES: readonly SafetyRule[] = [
  {
    id: "no_process_injection",
    severity: "blocker",
    re: /\b(?:WriteProcessMemory|CreateRemoteThread|VirtualAllocEx|SetWindowsHookEx[AW]?|NtCreateThreadEx|RtlCreateUserThread|ReadProcessMemory|OpenProcess)\b/i,
    detail: "检出 Windows 进程注入 / 内存读写 / 钩子 API（极易触发封号与反作弊冲突）",
  },
  {
    id: "no_hook_frameworks",
    severity: "blocker",
    re: /\b(?:frida|pymem|minhook|detours|WeChatFerry|wcferry|dll_inject|LD_PRELOAD|DYLD_INSERT_LIBRARIES)\b/i,
    detail: "检出进程 Hook / 动态库注入框架，违反只读无侵入红线",
  },
  {
    id: "no_keylogger_cred_theft",
    severity: "blocker",
    re: /\b(?:GetAsyncKeyState|pynput\.keyboard|CryptUnprotectData|mimikatz|lsass\.exe)\b|Chrome[\\/]+User Data[\\/]+.*Login Data/i,
    detail: "检出键盘监听或系统/浏览器凭据窃取特征",
  },
  {
    id: "no_partita_core_mutation",
    severity: "blocker",
    re: /\b(?:writeFileSync|writeFile|open\()\b[^\n]{0,120}(?:server[\\/](?:index|access|privacy|memory|todos|goals)[\\/.\w-]*)/i,
    detail: "插件试图修改 Partita 核心源码或核心数据库文件，越过插件隔离边界",
  },
  {
    id: "no_channel_outbound_send",
    severity: "blocker",
    channelOnly: true,
    re: /\b(?:send_private_msg|send_group_msg|sendMessage|send_msg|postMessage|reply_message)\b|\/im\/v1\/messages\b/i,
    detail: "消息渠道插件检出疑似外发消息接口调用（消息接入强制只读，绝不替用户外发）",
  },
  {
    id: "warn_shell_exec",
    severity: "warning",
    re: /\b(?:execSync|os\.system|subprocess\.Popen\([^)]*shell\s*=\s*True)\b/i,
    detail: "存在 shell 命令拼接调用，人工审批时请确认参数无注入风险",
  },
];

export function validateAdapterCommand(manifest: Pick<AdapterManifest, "command" | "args" | "kind" | "readOnly">, adapterDir: string): SafetyFinding[] {
  const findings: SafetyFinding[] = [];
  const cmdBase = path.basename((manifest.command || "").trim()).toLowerCase();
  if (!cmdBase || !ALLOWED_ADAPTER_COMMANDS.has(cmdBase)) {
    findings.push({
      severity: "blocker",
      rule: "command_not_allowed",
      file: "adapter.json",
      detail: `命令「${manifest.command || "空"}」不在白名单（允许：node / python / python3 / tsx / uv / pwsh）`,
    });
  }
  if (manifest.kind === "channel" && manifest.readOnly !== true) {
    findings.push({
      severity: "blocker",
      rule: "channel_must_be_readonly",
      file: "adapter.json",
      detail: "消息渠道插件必须声明 readOnly: true",
    });
  }
  const resolvedRoot = path.resolve(adapterDir);
  const argsList = manifest.args ?? [];
  const isPowerShell = cmdBase === "pwsh" || cmdBase === "pwsh.exe" || cmdBase === "powershell" || cmdBase === "powershell.exe";
  const INLINE_EXEC_FLAG_RE = /^(?:--?(?:e|eval|p|print|c|command|encodedcommand|enc|ec)|\/c|\/k)$/i;
  for (const arg of argsList) {
    const trimmedArg = String(arg || "").trim();
    if (INLINE_EXEC_FLAG_RE.test(trimmedArg)) {
      findings.push({
        severity: "blocker",
        rule: "inline_code_execution_flag",
        file: "adapter.json",
        detail: `启动参数「${trimmedArg}」包含内联代码执行开关，插件仅允许执行目录内可静态扫描的脚本文件`,
      });
    }
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(arg)) {
      findings.push({
        severity: "blocker",
        rule: "arg_path_traversal",
        file: "adapter.json",
        detail: `启动参数「${arg}」包含目录穿越（..），禁止访问插件目录外路径`,
      });
    }
    if (path.isAbsolute(arg)) {
      const norm = path.resolve(arg);
      if (!norm.toLowerCase().startsWith(`${resolvedRoot.toLowerCase()}${path.sep}`) && norm.toLowerCase() !== resolvedRoot.toLowerCase()) {
        findings.push({
          severity: "warning",
          rule: "arg_external_abs_path",
          file: "adapter.json",
          detail: `启动参数引用了插件目录外的绝对路径「${arg}」，请审批时确认确为用户授权路径`,
        });
      }
    }
  }
  if (isPowerShell) {
    const fileIdx = argsList.findIndex((a) => /^-file$/i.test(String(a || "").trim()));
    const scriptArg = fileIdx >= 0 ? String(argsList[fileIdx + 1] || "").trim() : "";
    const scriptAbs = scriptArg ? path.resolve(resolvedRoot, scriptArg) : "";
    const inDir = scriptAbs.toLowerCase().startsWith(`${resolvedRoot.toLowerCase()}${path.sep}`);
    if (!scriptArg || !/\.ps1$/i.test(scriptArg) || !inDir) {
      findings.push({
        severity: "blocker",
        rule: "powershell_requires_local_ps1",
        file: "adapter.json",
        detail: "PowerShell 插件必须通过 -File 指定插件目录内的 .ps1 脚本文件",
      });
    }
  }
  return findings;
}

export function scanAdapterSafety(
  adapterDir: string,
  manifest?: Pick<AdapterManifest, "command" | "args" | "kind" | "readOnly">,
): AdapterSafetyReport {
  const blockers: SafetyFinding[] = [];
  const warnings: SafetyFinding[] = [];
  let filesScanned = 0;

  if (!fs.existsSync(adapterDir)) {
    blockers.push({ severity: "blocker", rule: "missing_dir", file: ".", detail: "插件目录不存在" });
    return { ok: false, blockers, warnings, filesScanned: 0 };
  }

  if (manifest) {
    for (const f of validateAdapterCommand(manifest, adapterDir)) {
      (f.severity === "blocker" ? blockers : warnings).push(f);
    }
  }

  const stack = [adapterDir];
  while (stack.length && filesScanned < MAX_SCAN_FILES) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (filesScanned >= MAX_SCAN_FILES) break;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_SCAN_DIRS.has(ent.name)) stack.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!SCANNABLE_EXTS.has(ext)) continue;
      let st: fs.Stats;
      try { st = fs.statSync(full); } catch { continue; }
      if (st.size > MAX_SCAN_BYTES) continue;

      let content: string;
      try { content = fs.readFileSync(full, "utf8"); } catch { continue; }
      filesScanned++;
      const rel = path.relative(adapterDir, full);
      const lines = content.split(/\r?\n/);

      for (const rule of SAFETY_RULES) {
        if (rule.channelOnly && manifest?.kind !== "channel") continue;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (/^\s*(?:\/\/|#|\/\*|\*)/.test(line)) continue;
          if (rule.re.test(line)) {
            const finding: SafetyFinding = {
              severity: rule.severity,
              rule: rule.id,
              file: rel,
              line: i + 1,
              detail: `${rule.detail}：${line.trim().slice(0, 90)}`,
            };
            (rule.severity === "blocker" ? blockers : warnings).push(finding);
            break;
          }
        }
      }
    }
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    filesScanned,
  };
}
