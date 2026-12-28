import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { Readable, Writable } from "node:stream";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { dataPath, resPath } from "./paths";
import { DSH_TOOLS_SERVER, gatePatchYaml, gateRules } from "./workPolicy";
import { importOptionalPackage, resolveOptionalPackage } from "./system/optionalModules";
import { backupConfig } from "./filePolicy";
import { buildDshBrief, turnPrompt } from "./dshBrief";
import { isMiniSkydiveDshEnabled, miniSkydiveDshMcpSpec } from "./devices/miniSkydiveBridge";
import { buildSkillIndexLines } from "./skills/SkillRegistry";
import { changedRules } from "./handbook";
import { machineEnv, machineLines } from "./machineEnv";
import { describeStep, describeToolCall, pickPermissionOption, spokenAsk, type PermissionOption, type PermitFacts, type StepUpdate } from "./dshAcpDecide";
import { askOwner, type AskOutcome } from "./dshAsk";
import { DshPool, type PoolConn, type PoolJob } from "./dshPool";
import {
  buildSessionHandoffBlock,
  collectAgentTextUpdate,
  createTurnTextBuffer,
  decideDshSessionAction,
  dshResumeEnabled,
  forgetDshSession,
  inspectDshSessionHealth,
  readTurnTextBuffer,
  recordDshTurn,
  saveDshSession,
  savedDshSession,
  type TurnTextBuffer,
} from "./dshSessions";

export interface DshPermissionAsk {
  toolCallId: string;
  title: string;
  spoken: string;
  facts: PermitFacts;
  signal?: AbortSignal;
}

export interface DshHooks {
  onSay(line: string): void;
  onAsk?(ask: DshPermissionAsk): Promise<AskOutcome>;
}

export interface DshRunOptions {
  goal: string;
  cwd: string;
  hooks: DshHooks;
  owner?: string;
}

export interface DshRunResult {
  stopReason: string;
  text: string;
  facts: { paths: string[]; commands: string[] };
  retries: number;
}

export const BRIEF_FILE = "AGENTS.md";

export function writeDshBrief(offLimits: readonly string[] = []): string {
  fs.mkdirSync(DSH_HOME, { recursive: true });
  const file = path.join(DSH_HOME, BRIEF_FILE);
  const b = backupConfig();
  const text = buildDshBrief({
    offLimits,
    backupDir: b.dir,
    backupOff: !b.on,
    machine: machineLines(machineEnv()),
    ownerRules: changedRules(),
    skillLines: buildSkillIndexLines(),
    miniSkydiveEnabled: isMiniSkydiveDshEnabled(),
  });
  try { if (fs.readFileSync(file, "utf8") === text) return file; } catch {  }
  fs.writeFileSync(file, text, "utf8");
  return file;
}

export const GATE_FILE = "partita-gate.mjs";
export const HOME_PATCH_FILE = "cordis.patch.yml";
export const TOOLS_FILE = "partita-tools.mjs";
export const TOOLS_STATE_FILE = "partita-tools-state.json";
const TOOLS_ENV_KEYS = ["SystemRoot", "windir", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles", "PATH", "Path", "COMSPEC", "COMPUTERNAME", "USERNAME", "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "PATHEXT"];

export interface PetToolsState { findArgv: readonly string[]; transcribe?: { url: string; token: string; exts: readonly string[] } }
let petToolsInfo: (() => PetToolsState) | null = null;
export function setPetToolsInfo(fn: () => PetToolsState): void { petToolsInfo = fn; }

export function refreshPetToolsState(): void {
  if (!petToolsInfo) return;
  try {
    fs.mkdirSync(DSH_HOME, { recursive: true });
    writeIfChanged(path.join(DSH_HOME, TOOLS_STATE_FILE), JSON.stringify(petToolsInfo()));
  } catch (e) { console.warn("[桌宠工具] 状态没写成（查索引 / 转写可能用不了）：", e instanceof Error ? e.message : e); }
}

export const PET_TOOLS_ID = DSH_TOOLS_SERVER;
export function petToolsServer(): { id: string; command: string; args: string[]; env: Record<string, string> } | null {
  try {
    fs.mkdirSync(DSH_HOME, { recursive: true });
    const toolsFile = path.join(DSH_HOME, TOOLS_FILE);
    writeIfChanged(toolsFile, fs.readFileSync(resPath("dshTools.mjs"), "utf8"));
    const env: Record<string, string> = {};
    const seenLower = new Set<string>();
    for (const k of TOOLS_ENV_KEYS) {
      const lower = k.toLowerCase();
      if (seenLower.has(lower)) continue;
      const v = process.env[k];
      if (v) { env[k] = v; seenLower.add(lower); }
    }
    return { id: PET_TOOLS_ID, command: process.execPath, args: [toolsFile], env };
  } catch { return null; }
}

function writeIfChanged(file: string, text: string): boolean {
  try { if (fs.readFileSync(file, "utf8") === text) return false; } catch {  }
  fs.writeFileSync(file, text, "utf8");
  return true;
}

export function writeDshGate(): boolean {
  fs.mkdirSync(DSH_HOME, { recursive: true });
  let source: string;
  try {
    source = fs.readFileSync(resPath("dshGate.mjs"), "utf8");
  } catch {
    console.log("[dsh闸门] ⚠ 找不到 dshGate.mjs —— 这次工作目录【里面】的硬地板没人守");
    return false;
  }
  const pluginFile = path.join(DSH_HOME, GATE_FILE);
  const a = writeIfChanged(pluginFile, source);
  const own = petToolsServer();
  const tools = own ? { command: own.command, args: own.args, env: own.env } : undefined;
  if (!own) console.log("[dsh工具] ⚠ 找不到 dshTools.mjs —— 这次 dsh 没有桌宠自己的工具（查索引 / Excel / Office / 转写）");
  const skydiveSpec = miniSkydiveDshMcpSpec();
  const extraMcps = skydiveSpec ? [skydiveSpec] : [];
  const b = writeIfChanged(
    path.join(DSH_HOME, HOME_PATCH_FILE),
    gatePatchYaml(pathToFileURL(pluginFile).href, gateRules(), tools, extraMcps),
  );
  if (a || b) console.log(`[dsh闸门] 工作目录【里面】那道闸已装进 dsh 的家：${DSH_HOME}`);
  return true;
}

export function resolveDshEntry(): { cmd: string; args: string[]; shell: boolean } {
  const override = process.env.PARTITA_DSH_ENTRY?.trim();
  if (override) return { cmd: process.execPath, args: [override], shell: false };
  const entry = resolveOptionalPackage("@deepseek-ai/dsh/lib/bin.js", "helper-dsh");
  if (entry) return { cmd: process.execPath, args: [entry], shell: false };
  try {
    const localEntry = createRequire(import.meta.url).resolve("@deepseek-ai/dsh/lib/bin.js");
    return { cmd: process.execPath, args: [localEntry], shell: false };
  } catch {  }
  if (process.platform === "win32") return { cmd: "dsh.cmd", args: [], shell: true };
  return { cmd: "dsh", args: [], shell: false };
}

export const DSH_HOME = dataPath(".dsh");

export const DSH_SESSION_KEEP_MS = 7 * 24 * 3600_000;

export function pruneDshSessions(now = Date.now()): number {
  let n = 0;
  const targets = [
    path.join(DSH_HOME, "sessions"),
    path.join(DSH_HOME, "storages", "session_projcache", "sessions"),
  ];
  for (const dir of targets) {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        try {
          if (now - fs.statSync(p).mtimeMs <= DSH_SESSION_KEEP_MS) continue;
          fs.rmSync(p, { recursive: true, force: true });
          n += 1;
        } catch {  }
      }
    } catch {  }
  }
  if (n) console.log(`[dsh] 清掉 ${n} 份过期会话/项目缓存记录（留最近 ${DSH_SESSION_KEEP_MS / 86400_000} 天）`);
  return n;
}

function killDshTree(child: ChildProcess): void {
  const pid = child.pid;
  try { child.kill(); } catch {  }
  if (process.platform === "win32" && pid) {
    try {
      const tk = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      tk.unref();
    } catch {  }
  }
}

export function selectToolChildPidsToKill(
  children: readonly { pid: number; commandLine: string }[],
): number[] {
  const out: number[] = [];
  for (const c of children) {
    if (!Number.isFinite(c.pid) || c.pid <= 0) continue;
    const cmd = String(c.commandLine || "").toLowerCase();
    if (cmd.includes("partita-tools.mjs")) continue;
    out.push(c.pid);
  }
  return out;
}

function killDshToolChildren(dshPid: number | undefined): void {
  if (process.platform !== "win32" || !dshPid || dshPid <= 0) return;
  const script =
    `$kids = Get-CimInstance Win32_Process -Filter "ParentProcessId=${dshPid}" -ErrorAction SilentlyContinue; `
    + `foreach ($k in $kids) { `
    + `  $cmd = [string]$k.CommandLine; `
    + `  if ($cmd -match 'partita-tools\\.mjs') { continue } `
    + `  & taskkill.exe /PID $k.ProcessId /T /F | Out-Null `
    + `}`;
  try {
    const ps = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: "ignore",
    });
    ps.unref();
  } catch {  }
}

export function spawnDsh(cwd: string, bin?: string): ChildProcess {
  const r = bin ? { cmd: bin, args: [], shell: false } : resolveDshEntry();
  fs.mkdirSync(DSH_HOME, { recursive: true });
  pruneDshSessions();
  return spawn(r.cmd, [...r.args, "--profile", "acp"], {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    shell: r.shell,
    env: {
      ...process.env,
      DSH_HOME,
      DSH_TELEMETRY_MODE: "DISABLED",
      DSH_TELEMETRY_DISABLED: "1",
      DSH_PERMISSION_MODE: process.env.DSH_PERMISSION_MODE || "workspace-write",
    },
  });
}

interface DshTurn { goal: string; owner: string; hooks: DshHooks }

interface DshSession {
  sessionId: string;
  prompt(p: string): Promise<{ stopReason?: string }>;
  readText(): Promise<string>;
}

export const DSH_IDLE_MS = 10 * 60_000;

export const DSH_POOL_MAX = 3;

const pool = new DshPool<DshTurn, DshRunResult>({
  open: openDsh,
  max: DSH_POOL_MAX,
  idleMs: DSH_IDLE_MS,
  cancelled: () => ({ stopReason: "cancelled", text: "", facts: { paths: [], commands: [] }, retries: 0 }),
  log: (s) => console.log(s),
});

export function closeDsh(why = ""): void { pool.closeAll(why); }

export function dshBusy(): boolean { return pool.busy(); }

export function dshJobs(): PoolJob[] { return pool.jobs(); }

export function dshAhead(id: number): number { return pool.ahead(id); }

export async function cancelDsh(why = "", id?: number): Promise<number> {
  if (!pool.busy()) return 0;
  console.log(`[dsh] 打断${id === undefined ? "手上所有的活" : `第 ${id} 件`}${why ? `（${why}）` : ""}`);
  return pool.cancel(id);
}

export function startDsh(opts: DshRunOptions): { id: number; done: Promise<DshRunResult> } {
  const owner = (opts.owner || opts.goal).trim();
  return pool.submit(opts.cwd, owner, { goal: opts.goal, owner, hooks: opts.hooks });
}

export function runWithDsh(opts: DshRunOptions): Promise<DshRunResult> {
  return startDsh(opts).done;
}

async function openDsh(cwd: string): Promise<PoolConn<DshTurn, DshRunResult>> {
  const acpSdk = await importOptionalPackage<{ client: any; ndJsonStream: any }>("@agentclientprotocol/sdk", "helper-dsh");
  if (!acpSdk?.client || !acpSdk?.ndJsonStream) {
    throw new Error("未安装「帮办自动干活」模块（helper-dsh），请先在控制台「设置 → 模块与模型」中一键安装。");
  }
  const { client, ndJsonStream } = acpSdk;
  writeDshBrief();
  writeDshGate();
  const child = spawnDsh(cwd);
  console.log(`[dsh] 在 ${cwd} 开一个新会话（同时最多开 ${DSH_POOL_MAX} 个地方）`);
  child.stderr?.on("data", (b: Buffer) => {
    const s = String(b).trim();
    if (s) console.log(`[dsh] ${s.slice(0, 400)}`);
  });

  let turn: { hooks: DshHooks; facts: DshRunResult["facts"]; retries: number; textBuf: TurnTextBuffer } | null = null;
  const ask = (a: DshPermissionAsk) => {
    const h = turn?.hooks;
    return h?.onAsk ? h.onAsk(a) : askOwner(a.toolCallId, a.signal);
  };

  const seenCalls = new Map<string, { what: string; facts: PermitFacts }>();

  const app = client()
    .onRequest("session/request_permission", async (ctx: any) => {
      const p = ctx.params as {
        toolCall?: { toolCallId?: string };
        options?: PermissionOption[];
      };
      const toolCallId = String(p?.toolCall?.toolCallId || "");
      const seen = seenCalls.get(toolCallId);
      const title = seen?.what || "动一下工作目录外面的东西";
      const facts = seen?.facts ?? { tool: "", path: "", command: "" };
      const options = p?.options ?? [];
      const answer = await ask({ toolCallId, title, spoken: spokenAsk(title, facts), facts, signal: ctx.signal });
      if (answer === "cancelled") return { outcome: { outcome: "cancelled" } };
      const optionId = pickPermissionOption(options, answer);
      if (!optionId) {
        console.log(`[dsh闸门] 给不出安全的选项（只有永久授权那种）→ 不放行：${title}`);
        return { outcome: { outcome: "cancelled" } };
      }
      return { outcome: { outcome: "selected", optionId } };
    })
    .onNotification("session/update", (ctx: any) => {
      const rawUpdate = ((ctx.params as { update?: Record<string, unknown> })?.update ?? {});
      if (turn) collectAgentTextUpdate(turn.textBuf, rawUpdate);
      const u = rawUpdate as StepUpdate;
      const id = String(u.toolCallId || "");
      if (u.sessionUpdate === "tool_call" && turn) {
        const a0 = u.rawInput ?? {};
        const p0 = String(a0.file_path ?? a0.path ?? a0.abs_path ?? "").trim();
        const c0 = String(a0.command ?? a0.script ?? "").trim();
        if (p0 && !turn.facts.paths.includes(p0)) turn.facts.paths.push(p0);
        if (c0 && !turn.facts.commands.includes(c0)) turn.facts.commands.push(c0);
      }
      if (u.sessionUpdate === "tool_call_update" && u.status === "failed" && turn) turn.retries += 1;
      if (id && u.sessionUpdate === "tool_call") {
        const what = describeToolCall(u);
        const a = u.rawInput ?? {};
        if (what) {
          seenCalls.set(id, {
            what,
            facts: {
              tool: String(u.title ?? ""),
              path: String(a.file_path ?? a.path ?? a.abs_path ?? ""),
              command: String(a.command ?? a.script ?? ""),
            },
          });
        }
      }
      const line = describeStep(u);
      if (line) turn?.hooks.onSay(line);
    });

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
  );
  const conn = app.connect(stream);
  let exited = false;
  child.on("error", (err) => {
    exited = true;
    console.warn(`[dsh] ${cwd} 进程启动或通信出错：${err.message}`);
  });
  child.once("exit", (code) => {
    exited = true;
    console.log(`[dsh] ${cwd} 那个进程退了（code ${code}）`);
  });
  let session: DshSession | null = null;
  const createFreshSession = async (): Promise<DshSession> =>
    (await conn.agent.buildSession(cwd).start()) as DshSession;
  const resumeSavedSession = async (sessionId: string): Promise<DshSession> => {
    await conn.agent.request("session/resume" as never, { sessionId, cwd, mcpServers: [] } as never);
    return {
      sessionId,
      prompt: (p: string) => conn.agent.request("session/prompt" as never, { sessionId, prompt: [{ type: "text", text: p }] } as never) as Promise<{ stopReason?: string }>,
      readText: async () => (turn ? readTurnTextBuffer(turn.textBuf) : ""),
    };
  };

  async function ensureSessionForTurn(owner: string): Promise<{ active: DshSession; handoff: string }> {
    const now = Date.now();
    const saved = dshResumeEnabled() ? savedDshSession(cwd, now) : null;
    const health = saved ? inspectDshSessionHealth(DSH_HOME, cwd, saved.sessionId) : null;
    const decision = decideDshSessionAction(cwd, owner, saved, health, now);

    if (decision.action === "reuse" && saved) {
      if (session && session.sessionId === saved.sessionId) {
        return { active: session, handoff: "" };
      }
      try {
        session = await resumeSavedSession(saved.sessionId);
        saveDshSession(cwd, session.sessionId, now);
        console.log(`[dsh] 续上上次的会话 ${session.sessionId}（${cwd}）`);
        return { active: session, handoff: "" };
      } catch (e) {
        forgetDshSession(cwd, now);
        console.log(`[dsh] 旧会话 ${saved.sessionId} 续不上（${e instanceof Error ? e.message : String(e)}），改开新会话并带交接摘要`);
        session = await createFreshSession();
        saveDshSession(cwd, session.sessionId, now, {
          turns: 0,
          taskGoal: saved.taskGoal || owner.slice(0, 200),
          lastOwner: saved.lastOwner,
          lastSummary: saved.lastSummary,
          lastPaths: saved.lastPaths,
        });
        return { active: session, handoff: buildSessionHandoffBlock(saved) };
      }
    }

    if (decision.action === "handoff" && saved) {
      console.log(`[dsh会话] ${decision.reason}`);
      const handoff = buildSessionHandoffBlock(saved);
      session = await createFreshSession();
      saveDshSession(cwd, session.sessionId, now, {
        turns: 0,
        taskGoal: saved.taskGoal || owner.slice(0, 200),
        lastOwner: saved.lastOwner,
        lastSummary: saved.lastSummary,
        lastPaths: saved.lastPaths,
      });
      return { active: session, handoff };
    }

    if (saved || session) {
      console.log(`[dsh会话] 换干净新会话（${decision.reason}）`);
    }
    session = await createFreshSession();
    saveDshSession(cwd, session.sessionId, now, {
      turns: 0,
      taskGoal: owner.slice(0, 200),
    });
    return { active: session, handoff: "" };
  }

  return {
    alive: () => !exited && child.exitCode === null && !child.killed,
    close: () => { killDshTree(child); },
    cancel: async () => {
      if (session) await conn.agent.notify("session/cancel" as never, { sessionId: session.sessionId } as never);
      killDshToolChildren(child.pid);
      setTimeout(() => killDshToolChildren(child.pid), 350).unref();
    },
    run: async (t) => {
      const mine = { hooks: t.hooks, facts: { paths: [] as string[], commands: [] as string[] }, retries: 0, textBuf: createTurnTextBuffer() };
      turn = mine;
      let active: DshSession;
      let handoff = "";
      try {
        ({ active, handoff } = await ensureSessionForTurn(t.owner));
      } catch (e) {
        killDshTree(child);
        throw e;
      }
      const fullGoal = handoff ? `${handoff}\n\n${t.goal}` : t.goal;
      const res = await active.prompt(turnPrompt(fullGoal, cwd));
      const stopReason = String(res?.stopReason ?? "");
      const text = await active.readText().catch(() => readTurnTextBuffer(mine.textBuf));
      recordDshTurn(cwd, active.sessionId, { owner: t.owner, stopReason, text, paths: mine.facts.paths });
      return {
        stopReason,
        text,
        facts: mine.facts, retries: mine.retries,
      };
    },
  };
}
