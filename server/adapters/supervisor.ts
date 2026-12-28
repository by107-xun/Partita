import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { normalizeEnvelope } from "../channels/protocol";
import { normalizeDeviceManifest } from "../devices/manifest";
import { dataPath } from "../paths";
import {
  type AdapterDryRunRecord,
  type AdapterKind,
  type AdapterManifest,
  type AdapterSafetyReport,
  type AdapterStrategyAxis,
  scanAdapterSafety,
} from "./safety";

export type AdapterRunState = "stopped" | "running" | "crashed" | "unapproved";

export interface AdapterRuntimeStatus {
  manifest: AdapterManifest;
  dir: string;
  state: AdapterRunState;
  pid?: number;
  startedAt?: number;
  restartsInWindow: number;
  lastError?: string;
  recentLogs: readonly string[];
}

interface ManagedProc {
  child: ChildProcess | null;
  state: AdapterRunState;
  startedAt?: number;
  restartTimes: number[];
  restartTimer?: ReturnType<typeof setTimeout>;
  stopping: boolean;
  lastError?: string;
  logs: string[];
}

const VALID_AXES: readonly AdapterStrategyAxis[] = [
  "official_api",
  "local_storage_readonly",
  "os_side_channel",
  "composable_oss",
];
const MAX_LOG_LINES = 80;
const RESTART_WINDOW_MS = 10 * 60_000;
const MAX_RESTARTS_IN_WINDOW = 3;
const DRY_RUN_TIMEOUT_MS = 25_000;

let customAdaptersRoot: string | null = null;
let brainPortRef = 18765;
const procs = new Map<string, ManagedProc>();

export function adaptersRootDir(): string {
  return customAdaptersRoot ?? dataPath("adapter-plugins");
}

export function adapterDirOf(id: string): string {
  const safe = sanitizeAdapterId(id);
  if (!safe) throw new Error("无效的插件 id");
  return path.join(adaptersRootDir(), safe);
}

export function sanitizeAdapterId(raw: string): string {
  return (raw || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

export function setAdapterBrainPort(port: number): void {
  if (Number.isFinite(port) && port > 0) brainPortRef = Math.round(port);
}

export function normalizeAdapterManifest(raw: unknown, now = Date.now()): AdapterManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = sanitizeAdapterId(String(o.id ?? ""));
  const name = String(o.name ?? "").trim().slice(0, 80);
  const target = String(o.target ?? name).trim().slice(0, 60);
  const command = String(o.command ?? "").trim().slice(0, 80);
  if (!id || !name || !command) return null;

  const kind: AdapterKind = o.kind === "device" ? "device" : "channel";
  const rawAxis = String(o.strategyAxis ?? "composable_oss") as AdapterStrategyAxis;
  const strategyAxis: AdapterStrategyAxis = VALID_AXES.includes(rawAxis) ? rawAxis : "composable_oss";
  const args = Array.isArray(o.args) ? o.args.map((a) => String(a)).slice(0, 24) : [];
  const dryRunArgs = Array.isArray(o.dryRunArgs) ? o.dryRunArgs.map((a) => String(a)).slice(0, 24) : undefined;
  const components = Array.isArray(o.components) ? o.components.map((c) => String(c).trim()).filter(Boolean).slice(0, 16) : [];
  const requiredEnv = Array.isArray(o.requiredEnv) ? o.requiredEnv.map((e) => String(e).trim()).filter(Boolean).slice(0, 16) : undefined;

  let lastDryRun: AdapterDryRunRecord | undefined;
  if (o.lastDryRun && typeof o.lastDryRun === "object") {
    const d = o.lastDryRun as Record<string, unknown>;
    lastDryRun = {
      at: Number(d.at) || now,
      ok: d.ok === true,
      sampleCount: Math.max(0, Math.round(Number(d.sampleCount) || 0)),
      samples: Array.isArray(d.samples) ? d.samples.map((s) => String(s).slice(0, 200)).slice(0, 5) : [],
      summary: String(d.summary ?? "").slice(0, 200),
    };
  }

  return {
    id,
    name,
    kind,
    target,
    strategyAxis,
    components,
    command,
    args,
    ...(dryRunArgs?.length ? { dryRunArgs } : {}),
    ...(requiredEnv?.length ? { requiredEnv } : {}),
    readOnly: kind === "channel" ? true : o.readOnly !== false,
    approved: o.approved === true,
    enabled: o.enabled === true && o.approved === true,
    createdAt: Number(o.createdAt) > 0 ? Math.round(Number(o.createdAt)) : now,
    ...(Number(o.approvedAt) > 0 ? { approvedAt: Math.round(Number(o.approvedAt)) } : {}),
    ...(lastDryRun ? { lastDryRun } : {}),
  };
}

export function readAdapterManifest(id: string): AdapterManifest | null {
  try {
    const dir = adapterDirOf(id);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "adapter.json"), "utf8"));
    return normalizeAdapterManifest({ ...raw, id: raw?.id || sanitizeAdapterId(id) });
  } catch {
    return null;
  }
}

export function writeAdapterManifest(manifest: AdapterManifest): void {
  const dir = adapterDirOf(manifest.id);
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, "adapter.json");
  fs.writeFileSync(`${p}.tmp`, JSON.stringify(manifest, null, 2), "utf8");
  fs.renameSync(`${p}.tmp`, p);
}

export function listAdapters(): AdapterRuntimeStatus[] {
  const root = adaptersRootDir();
  if (!fs.existsSync(root)) return [];
  let dirs: fs.Dirent[];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out: AdapterRuntimeStatus[] = [];
  const now = Date.now();
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const m = readAdapterManifest(d.name);
    if (!m) continue;
    const p = procs.get(m.id);
    const recentRestarts = p ? p.restartTimes.filter((t) => now - t <= RESTART_WINDOW_MS).length : 0;
    const state: AdapterRunState = !m.approved
      ? "unapproved"
      : p?.state ?? "stopped";
    out.push({
      manifest: m,
      dir: path.join(root, d.name),
      state,
      ...(p?.child?.pid ? { pid: p.child.pid } : {}),
      ...(p?.startedAt ? { startedAt: p.startedAt } : {}),
      restartsInWindow: recentRestarts,
      ...(p?.lastError ? { lastError: p.lastError } : {}),
      recentLogs: p ? [...p.logs] : [],
    });
  }
  return out.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
}

function appendLog(proc: ManagedProc, line: string): void {
  const clean = line.trim();
  if (!clean) return;
  proc.logs.push(clean.slice(0, 260));
  if (proc.logs.length > MAX_LOG_LINES) proc.logs.splice(0, proc.logs.length - MAX_LOG_LINES);
}

export function parseDryRunSamples(kind: AdapterKind, stdout: string): { ok: boolean; samples: string[]; summary: string } {
  const samples: string[] = [];
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { continue; }
    const candidates = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).messages))
        ? ((parsed as Record<string, unknown>).messages as unknown[])
        : [parsed];
    for (const c of candidates) {
      if (kind === "channel") {
        const env = normalizeEnvelope(c);
        if (env) {
          samples.push(`[${env.platform}/${env.conversationName}] ${env.sender.name}: ${env.text.slice(0, 60)}`);
        }
      } else {
        const dm = normalizeDeviceManifest(c);
        if (dm) {
          samples.push(`[设备 ${dm.name}] 输入 ${dm.inputs.length} / 输出 ${dm.outputs.length} / 动作 ${dm.actions.length}`);
        } else if (c && typeof c === "object" && typeof (c as Record<string, unknown>).deviceId === "string" && typeof (c as Record<string, unknown>).readings === "object") {
          const obj = c as { deviceId: string; readings: Record<string, unknown> };
          samples.push(`[遥测 ${obj.deviceId}] ${JSON.stringify(obj.readings).slice(0, 80)}`);
        }
      }
    }
  }
  if (!samples.length) {
    return {
      ok: false,
      samples: [],
      summary: kind === "channel"
        ? "试跑未输出任何合法 MessageEnvelope JSON 样本"
        : "试跑未输出任何合法 DeviceManifest 或遥测 JSON 样本",
    };
  }
  return {
    ok: true,
    samples: samples.slice(0, 5),
    summary: `试跑通过：验得 ${samples.length} 条标准样本`,
  };
}

export async function dryRunAdapter(id: string): Promise<{
  ok: boolean;
  safety: AdapterSafetyReport;
  dryRun?: AdapterDryRunRecord;
  error?: string;
}> {
  const m = readAdapterManifest(id);
  if (!m) {
    return {
      ok: false,
      safety: { ok: false, blockers: [{ severity: "blocker", rule: "missing_manifest", file: "adapter.json", detail: "找不到 adapter.json" }], warnings: [], filesScanned: 0 },
      error: `未找到插件「${id}」的 adapter.json`,
    };
  }
  const dir = adapterDirOf(m.id);
  const safety = scanAdapterSafety(dir, m);
  if (!safety.ok) {
    return { ok: false, safety, error: `静态安全扫描未通过（${safety.blockers.length} 项硬拦截）` };
  }

  const runArgs = m.dryRunArgs?.length ? [...m.dryRunArgs] : [...m.args, "--dry-run"];
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (ok: boolean, summary: string, samples: string[] = [], err?: string) => {
      if (settled) return;
      settled = true;
      const rec: AdapterDryRunRecord = { at: Date.now(), ok, sampleCount: samples.length, samples, summary };
      writeAdapterManifest({ ...m, lastDryRun: rec });
      resolve({ ok, safety, dryRun: rec, ...(err ? { error: err } : {}) });
    };

    let child: ChildProcess;
    try {
      child = spawn(m.command, runArgs, {
        cwd: dir,
        shell: false,
        windowsHide: true,
        env: {
          ...process.env,
          PARTITA_DRY_RUN: "1",
          PARTITA_BRAIN_PORT: String(brainPortRef),
          PARTITA_INBOX_DIR: dataPath("channel-inbox"),
        },
      });
    } catch (e) {
      finish(false, "无法拉起插件进程", [], e instanceof Error ? e.message : String(e));
      return;
    }

    const timer = setTimeout(() => {
      try { child.kill(); } catch {  }
      finish(false, `试跑超时（>${DRY_RUN_TIMEOUT_MS / 1000}s）`, [], "dry-run timeout");
    }, DRY_RUN_TIMEOUT_MS);

    child.stdout?.on("data", (buf: Buffer) => {
      if (stdout.length < 256 * 1024) stdout += buf.toString("utf8");
    });
    child.stderr?.on("data", (buf: Buffer) => {
      if (stderr.length < 32 * 1024) stderr += buf.toString("utf8");
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      finish(false, `进程启动失败：${e.message}`, [], e.message);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        finish(false, `试跑退出码 ${code}：${stderr.trim().slice(0, 120) || "无错误信息"}`, [], `exit ${code}`);
        return;
      }
      const parsed = parseDryRunSamples(m.kind, stdout);
      finish(parsed.ok, parsed.summary, parsed.samples, parsed.ok ? undefined : parsed.summary);
    });
  });
}

export function startAdapter(id: string): { ok: boolean; error?: string } {
  const m = readAdapterManifest(id);
  if (!m) return { ok: false, error: `插件「${id}」不存在` };
  if (!m.approved) return { ok: false, error: `插件「${m.name}」尚未经过用户批准，禁止启动` };
  const dir = adapterDirOf(m.id);
  const safety = scanAdapterSafety(dir, m);
  if (!safety.ok) return { ok: false, error: `安全复检未通过：${safety.blockers[0]?.detail}` };

  let proc = procs.get(m.id);
  if (proc?.child && proc.state === "running") return { ok: true };
  if (!proc) {
    proc = { child: null, state: "stopped", restartTimes: [], stopping: false, logs: [] };
    procs.set(m.id, proc);
  }
  if (proc.restartTimer) { clearTimeout(proc.restartTimer); proc.restartTimer = undefined; }
  proc.stopping = false;
  proc.lastError = undefined;

  try {
    const child = spawn(m.command, [...m.args], {
      cwd: dir,
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        PARTITA_DRY_RUN: "0",
        PARTITA_BRAIN_PORT: String(brainPortRef),
        PARTITA_INBOX_DIR: dataPath("channel-inbox"),
      },
    });
    proc.child = child;
    proc.state = "running";
    proc.startedAt = Date.now();
    appendLog(proc, `[supervisor] 已启动 pid=${child.pid ?? "?"}`);

    child.stdout?.on("data", (buf: Buffer) => {
      for (const l of buf.toString("utf8").split(/\r?\n/)) appendLog(proc!, l);
    });
    child.stderr?.on("data", (buf: Buffer) => {
      for (const l of buf.toString("utf8").split(/\r?\n/)) appendLog(proc!, `[err] ${l}`);
    });
    child.on("error", (e) => {
      proc!.lastError = e.message;
      proc!.state = "crashed";
      appendLog(proc!, `[supervisor] 进程异常：${e.message}`);
    });
    child.on("close", (code) => {
      proc!.child = null;
      if (proc!.stopping) {
        proc!.state = "stopped";
        appendLog(proc!, `[supervisor] 已停止（code=${code ?? 0}）`);
        return;
      }
      const now = Date.now();
      proc!.restartTimes = proc!.restartTimes.filter((t) => now - t <= RESTART_WINDOW_MS);
      proc!.restartTimes.push(now);
      proc!.lastError = `意外退出（code=${code ?? "?"}）`;
      appendLog(proc!, `[supervisor] ${proc!.lastError}`);
      if (proc!.restartTimes.length >= MAX_RESTARTS_IN_WINDOW) {
        proc!.state = "crashed";
        appendLog(proc!, `[supervisor] 10 分钟内连续崩溃 ${MAX_RESTARTS_IN_WINDOW} 次，已熔断停机`);
        return;
      }
      const delayMs = proc!.restartTimes.length * 5_000;
      proc!.state = "crashed";
      proc!.restartTimer = setTimeout(() => {
        const latest = readAdapterManifest(m.id);
        if (latest?.approved && latest.enabled && !proc!.stopping) startAdapter(m.id);
      }, delayMs);
      proc!.restartTimer.unref?.();
    });
    return { ok: true };
  } catch (e) {
    proc.state = "crashed";
    proc.lastError = e instanceof Error ? e.message : String(e);
    return { ok: false, error: proc.lastError };
  }
}

export function stopAdapter(id: string): { ok: boolean } {
  const safe = sanitizeAdapterId(id);
  const proc = procs.get(safe);
  if (proc) {
    proc.stopping = true;
    if (proc.restartTimer) { clearTimeout(proc.restartTimer); proc.restartTimer = undefined; }
    if (proc.child) {
      try { proc.child.kill(); } catch {  }
      proc.child = null;
    }
    proc.state = "stopped";
  }
  const m = readAdapterManifest(safe);
  if (m && m.enabled) writeAdapterManifest({ ...m, enabled: false });
  return { ok: true };
}

export function approveAndEnableAdapter(id: string, opts: { skipDryRunCheck?: boolean; startNow?: boolean } = {}): {
  ok: boolean;
  safety?: AdapterSafetyReport;
  error?: string;
} {
  const m = readAdapterManifest(id);
  if (!m) return { ok: false, error: `插件「${id}」不存在` };
  const dir = adapterDirOf(m.id);
  const safety = scanAdapterSafety(dir, m);
  if (!safety.ok) return { ok: false, safety, error: `静态安全扫描未通过：${safety.blockers[0]?.detail}` };
  if (!opts.skipDryRunCheck && !m.lastDryRun?.ok) {
    return { ok: false, safety, error: "尚未通过 --dry-run 样本验收，请先干跑校验再批准启用" };
  }
  const updated: AdapterManifest = { ...m, approved: true, enabled: true, approvedAt: Date.now() };
  writeAdapterManifest(updated);
  if (opts.startNow !== false) {
    const r = startAdapter(m.id);
    if (!r.ok) return { ok: false, safety, error: r.error };
  }
  return { ok: true, safety };
}

export function removeAdapter(id: string): { ok: boolean } {
  const safe = sanitizeAdapterId(id);
  stopAdapter(safe);
  procs.delete(safe);
  try {
    const dir = adapterDirOf(safe);
    fs.rmSync(path.join(dir, "adapter.json"), { force: true });
    if (fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
      } catch {
        const t = setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {  } }, 300);
        t.unref?.();
      }
    }
  } catch {  }
  return { ok: true };
}

export function startAllApprovedAdapters(): number {
  let started = 0;
  for (const st of listAdapters()) {
    if (st.manifest.approved && st.manifest.enabled) {
      const r = startAdapter(st.manifest.id);
      if (r.ok) started++;
      else console.warn(`[插件托管] 自启「${st.manifest.name}」失败：${r.error}`);
    }
  }
  if (started > 0) console.log(`[插件托管] 已自启 ${started} 个已批准接入插件`);
  return started;
}

export function stopAllAdapters(): void {
  for (const id of [...procs.keys()]) {
    const p = procs.get(id);
    if (!p) continue;
    p.stopping = true;
    if (p.restartTimer) { clearTimeout(p.restartTimer); p.restartTimer = undefined; }
    if (p.child) { try { p.child.kill(); } catch {  } p.child = null; }
    p.state = "stopped";
  }
  procs.clear();
}

export function _resetAdaptersForTest(rootDir: string | null = null): void {
  stopAllAdapters();
  customAdaptersRoot = rootDir;
}
