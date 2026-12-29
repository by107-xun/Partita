import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { taskAgents } from "./appTasks/agents";
import { activeCooldowns, clearAgentCooldown, markAgentCooldownManual } from "./appTasks/fallback";
import { dataPath } from "./paths";

const execFileAsync = promisify(execFile);

export const HANDS_PATH = dataPath("hands.json");

export type HandKind = "agent" | "mcp" | "device";

export interface HandProjection {
  kind: "mcp-config";
  flag: string;
  strictFlag?: string;
}

export interface KnownHand {
  id: string;
  name: string;
  kind: HandKind;
  bin: string;
  versionArgs: string[];
  run: string;
  good: string;
  projection?: HandProjection;
  install?: { manager: "npm"; pkg: string };
}

export const KNOWN_HANDS: readonly KnownHand[] = [
  {
    id: "claude", name: "Claude Code", kind: "agent", bin: "claude", versionArgs: ["--version"],
    run: `claude -p "{输入}" --output-format stream-json --verbose`,
    good: "建文件、改文件、读一堆东西、写代码、整理资料。手最全，长活也扛得住。",
    projection: { kind: "mcp-config", flag: "--mcp-config", strictFlag: "--strict-mcp-config" },
    install: { manager: "npm", pkg: "@anthropic-ai/claude-code" },
  },
  {
    id: "codex", name: "Codex", kind: "agent", bin: "codex", versionArgs: ["--version"],
    run: `codex exec --full-auto "{输入}"`,
    good: "写代码、改代码。",
    install: { manager: "npm", pkg: "@openai/codex" },
  },
  {
    id: "gemini", name: "Gemini CLI", kind: "agent", bin: "gemini", versionArgs: ["--version"],
    run: `gemini -p "{输入}"`,
    good: "问答、看长文档。",
    install: { manager: "npm", pkg: "@google/gemini-cli" },
  },
  {
    id: "opencode", name: "OpenCode", kind: "agent", bin: "opencode", versionArgs: ["--version"],
    run: `opencode run "{输入}"`,
    good: "写代码、改代码。可以挑用哪家的模型。",
    install: { manager: "npm", pkg: "opencode-ai" },
  },
  {
    id: "agy", name: "Antigravity CLI", kind: "agent", bin: "agy", versionArgs: ["--version"],
    run: `agy -p "{输入}" --output-format stream-json --mode accept-edits`,
    good: "综合编码、多步工程与文档调研任务（Google Antigravity CLI）。",
  },
];

export interface HandState {
  id: string;
  name: string;
  kind: HandKind;
  installed: boolean;
  binPath: string;
  enabled: boolean;
  good: string;
  canProject: boolean;
}

interface HandsFile { enabled?: Record<string, boolean> }

function readFile(file = HANDS_PATH): HandsFile {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as HandsFile; } catch { return {}; }
}

export function setHandEnabled(id: string, on: boolean, file = HANDS_PATH): void {
  const j = readFile(file);
  const enabled = { ...(j.enabled ?? {}), [id]: on };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ enabled }, null, 2), "utf8");
  if (fs.existsSync(file)) { try { fs.copyFileSync(file, `${file}.bak`); } catch {  } }
  fs.renameSync(tmp, file);
}

export function resolveBin(bin: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!bin) return "";
  const dirs = (env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32"
    ? ["", ...(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)]
    : [""];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, bin + e);
      try { if (fs.statSync(p).isFile()) return p; } catch {  }
    }
  }
  return "";
}

export function hiddenHands(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    String(env.PARTITA_HIDE_HANDS || "").split(",").map((x) => x.trim()).filter(Boolean),
  );
}

export function detectHands(env: NodeJS.ProcessEnv = process.env, file = HANDS_PATH): HandState[] {
  const saved = readFile(file).enabled ?? {};
  const hidden = hiddenHands(env);
  return KNOWN_HANDS.map((h) => {
    const binPath = hidden.has(h.id) ? "" : resolveBin(h.bin, env);
    const installed = Boolean(binPath);
    return {
      id: h.id, name: h.name, kind: h.kind, installed, binPath,
      enabled: installed && saved[h.id] === true,
      good: h.good,
      canProject: installed && Boolean(h.projection),
    };
  });
}

export function usableHands(env: NodeJS.ProcessEnv = process.env, file = HANDS_PATH): HandState[] {
  return detectHands(env, file).filter((h) => h.enabled);
}

export function knownHand(id: string): KnownHand | undefined {
  return KNOWN_HANDS.find((h) => h.id === id);
}

export interface CliHandHealth {
  id: string;
  name: string;
  installed: boolean;
  enabled: boolean;
  binPath: string;
  version: string;
  authDetected: boolean;
  ccSwitchDetected: boolean;
  status: "ready" | "cooldown" | "no_auth" | "missing";
  cooldownReason?: string;
  cooldownUntil?: number;
  note: string;
}

function hasAnyExistingPath(paths: readonly string[]): boolean {
  return paths.some((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
}

function matchingCooldownIdsForHand(handId: string): Array<{ id: string; name: string }> {
  const ids: Array<{ id: string; name: string }> = [];
  const seen = new Set<string>();
  const add = (id: string, name: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push({ id, name });
  };
  if (handId === "dsh") {
    add("dsh", "DeepSeek dsh");
    return ids;
  }
  const known = knownHand(handId);
  const binRe = new RegExp(`\\b${(known?.bin || handId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  for (const a of taskAgents()) {
    if (a.id === handId || a.id === `skill:${handId}` || (a.skill?.target && binRe.test(a.skill.target)) || binRe.test(a.name)) {
      add(a.id, a.name);
    }
  }
  add(`hand:${handId}`, known?.name || handId);
  return ids;
}

export async function probeAllCliHandsHealth(env: NodeJS.ProcessEnv = process.env): Promise<{
  ccSwitchInstalled: boolean;
  probedAt: number;
  items: CliHandHealth[];
}> {
  const home = os.homedir();
  const ccSwitchInstalled = hasAnyExistingPath([
    path.join(home, ".cc-switch"),
    path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "cc-switch"),
    path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "cc-switch"),
  ]);
  const enabledMap = new Map(detectHands(env).map((h) => [h.id, h.enabled]));
  const cooldownMap = new Map(activeCooldowns().map((c) => [c.agentId, c]));

  const targets: Array<{ id: string; name: string; bin: string; versionArgs: readonly string[]; authHints: string[] }> = [
    { id: "dsh", name: "DeepSeek dsh (主力)", bin: "dsh", versionArgs: ["--version"], authHints: [path.join(home, ".dsh"), dataPath(".dsh")] },
    ...KNOWN_HANDS.map((h) => ({
      id: h.id,
      name: h.name,
      bin: h.bin,
      versionArgs: h.versionArgs,
      authHints:
        h.id === "claude" ? [path.join(home, ".claude", ".credentials.json"), path.join(home, ".claude", "settings.json"), path.join(home, ".claude.json")]
        : h.id === "codex" ? [path.join(home, ".codex", "auth.json"), path.join(home, ".codex", "config.toml")]
        : h.id === "opencode" ? [path.join(home, ".config", "opencode"), path.join(home, ".local", "share", "opencode")]
        : h.id === "gemini" ? [path.join(home, ".gemini")]
        : [path.join(home, ".gemini", "antigravity"), path.join(home, ".gemini", "antigravity-cli")],
    })),
  ];

  const items = await Promise.all(targets.map(async (t): Promise<CliHandHealth> => {
    const binPath = resolveBin(t.bin, env);
    const enabled = t.id === "dsh" ? true : enabledMap.get(t.id) === true;
    const matchIds = matchingCooldownIdsForHand(t.id);
    const cd = matchIds.map((m) => cooldownMap.get(m.id)).find(Boolean);
    if (!binPath) {
      return {
        id: t.id, name: t.name, installed: false, enabled: false, binPath: "", version: "",
        authDetected: false, ccSwitchDetected: ccSwitchInstalled, status: "missing", note: "未安装",
      };
    }
    let version = "";
    try {
      const cmd = process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(binPath) ? "cmd.exe" : binPath;
      const args = cmd === "cmd.exe" ? ["/c", t.bin, ...t.versionArgs] : [...t.versionArgs];
      const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: 4000, windowsHide: true });
      const raw = String(stdout || stderr || "").trim().split(/\r?\n/)[0] ?? "";
      version = raw.slice(0, 48);
    } catch {
      version = "已安装（版本查询超时）";
    }
    const authDetected = hasAnyExistingPath(t.authHints) || Boolean(t.id === "dsh" && env.DEEPSEEK_API_KEY);
    const status: CliHandHealth["status"] = cd ? "cooldown" : authDetected ? "ready" : "no_auth";
    const note = cd
      ? `冷却中：${cd.reason}（自动路由将跳过它）`
      : authDetected
        ? `已就绪${ccSwitchInstalled && (t.id === "claude" || t.id === "codex" || t.id === "opencode") ? "（检测到 cc-switch 可切渠道）" : ""}`
        : "已安装但未检测到本地认证配置";
    return {
      id: t.id,
      name: t.name,
      installed: true,
      enabled,
      binPath,
      version,
      authDetected,
      ccSwitchDetected: ccSwitchInstalled,
      status,
      ...(cd ? { cooldownReason: cd.reason, cooldownUntil: cd.until } : {}),
      note,
    };
  }));

  return { ccSwitchInstalled, probedAt: Date.now(), items };
}

let cachedHealth: { ccSwitchInstalled: boolean; probedAt: number; items: CliHandHealth[] } | null = null;
const HEALTH_CACHE_TTL_MS = 60_000;

export function clearHandsHealthCache(): void {
  cachedHealth = null;
}

export async function getCliHandsHealth(opts: { force?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<{
  ccSwitchInstalled: boolean;
  probedAt: number;
  items: CliHandHealth[];
}> {
  if (!opts.force && cachedHealth && Date.now() - cachedHealth.probedAt < HEALTH_CACHE_TTL_MS) {
    return cachedHealth;
  }
  const fresh = await probeAllCliHandsHealth(opts.env ?? process.env);
  cachedHealth = fresh;
  return fresh;
}

export function setCliHandCooldown(handId: string, opts: { cooldown: boolean; reason?: string }): { affected: string[] } {
  const targets = matchingCooldownIdsForHand(handId);
  const affected: string[] = [];
  for (const t of targets) {
    if (opts.cooldown) {
      markAgentCooldownManual(t.id, t.name, opts.reason || "额度已用尽/暂不可用");
      affected.push(t.id);
    } else if (clearAgentCooldown(t.id)) {
      affected.push(t.id);
    }
  }
  clearHandsHealthCache();
  return { affected };
}
