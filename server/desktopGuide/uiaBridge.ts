import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resPath } from "../paths";
import { onPrivacyChange, privacyOn } from "../privacy";
import type { ExecuteActionResult, PlannedGuiAction, ScreenRect, UiaSnapshot, WindowCaptureResult } from "./types";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
function resolveUiaScriptPath(): string {
  const packaged = resPath("scripts", "desktop_uia.py");
  if (fs.existsSync(packaged)) return packaged;
  return path.resolve(MODULE_DIR, "../scripts/desktop_uia.py");
}
const SCRIPT_PATH = resolveUiaScriptPath();

export interface UiaBridgeEvents {
  onTakeover?: (ev: { at: number; reason: "mouse_move" | "mouse_click" | "keyboard"; cursor: { x: number; y: number }; distPx: number }) => void;
  onDoubleEsc?: (ev: { at: number }) => void;
  onForegroundChanged?: (ev: { at: number; hwnd: number; pid: number; app: string; title: string; sensitiveReason: string }) => void;
}

export interface UiaBridgeLike {
  ensureStarted(): Promise<boolean>;
  snapshot(maxControls?: number): Promise<UiaSnapshot | null>;
  captureWindow?(opts?: { maxDim?: number; quality?: number; hashOnly?: boolean; cropRect?: ScreenRect }): Promise<WindowCaptureResult | null>;
  executeAction?(action: PlannedGuiAction): Promise<ExecuteActionResult | null>;
  setWatch(watching: boolean, detectTakeover: boolean): Promise<void>;
  stop(): void;
  isRunning(): boolean;
  setHandlers(handlers: UiaBridgeEvents): void;
}

export class PythonUiaBridge implements UiaBridgeLike {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuf = "";
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; timer: ReturnType<typeof setTimeout> }>();
  private readyPromise: Promise<boolean> | null = null;
  private readyResolve: ((ok: boolean) => void) | null = null;
  private handlers: UiaBridgeEvents = {};
  private excludePids = new Set<number>([process.pid]);

  constructor() {
    onPrivacyChange((on) => {
      if (on) this.stop();
    });
  }

  setHandlers(handlers: UiaBridgeEvents): void {
    this.handlers = handlers;
  }

  addExcludePid(pid: number): void {
    if (Number.isInteger(pid) && pid > 0) {
      this.excludePids.add(pid);
      if (this.proc && !this.proc.killed) {
        this.sendRaw({ op: "exclude_pid", pid });
      }
    }
  }

  isRunning(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
  }

  async ensureStarted(): Promise<boolean> {
    if (privacyOn()) return false;
    if (this.isRunning() && this.readyPromise) return this.readyPromise;
    if (!fs.existsSync(SCRIPT_PATH)) {
      console.warn(`[桌面标注] 找不到 UIA 脚本：${SCRIPT_PATH}`);
      return false;
    }

    const args = [SCRIPT_PATH, ...[...this.excludePids].map((p) => `--exclude-pid=${p}`)];
    const py = process.env.PARTITA_PYTHON?.trim() || "python";

    this.readyPromise = new Promise<boolean>((resolve) => {
      this.readyResolve = resolve;
    });
    const startupTimer = setTimeout(() => {
      this.readyResolve?.(false);
      this.readyResolve = null;
    }, 6000);

    try {
      const child = spawn(py, args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      });
      this.proc = child;
      this.stdoutBuf = "";

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        this.stdoutBuf += chunk;
        let idx = this.stdoutBuf.indexOf("\n");
        while (idx >= 0) {
          const line = this.stdoutBuf.slice(0, idx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
          if (line) this.handleLine(line, startupTimer);
          idx = this.stdoutBuf.indexOf("\n");
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (d: string) => {
        const msg = d.trim();
        if (msg) console.warn(`[桌面标注·UIA] ${msg.slice(0, 200)}`);
      });

      child.on("exit", () => {
        clearTimeout(startupTimer);
        if (this.proc === child) this.proc = null;
        this.readyResolve?.(false);
        this.readyResolve = null;
        this.readyPromise = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.resolve(null);
        }
        this.pending.clear();
      });

      child.on("error", (err) => {
        clearTimeout(startupTimer);
        console.warn("[桌面标注] 启动 UIA 进程失败：", err.message);
        if (this.proc === child) this.proc = null;
        this.readyResolve?.(false);
        this.readyResolve = null;
        this.readyPromise = null;
      });
    } catch (e) {
      clearTimeout(startupTimer);
      console.warn("[桌面标注] 启动 UIA 异常：", e instanceof Error ? e.message : e);
      return false;
    }

    return this.readyPromise;
  }

  private handleLine(line: string, startupTimer: ReturnType<typeof setTimeout>): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const type = String(msg?.type ?? "");
    if (type === "ready") {
      clearTimeout(startupTimer);
      this.readyResolve?.(true);
      this.readyResolve = null;
      return;
    }
    if (typeof msg?.id === "number" && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg.data ?? msg);
      return;
    }
    if (type === "user_takeover") {
      this.handlers.onTakeover?.(msg);
    } else if (type === "double_esc") {
      this.handlers.onDoubleEsc?.(msg);
    } else if (type === "foreground_changed") {
      this.handlers.onForegroundChanged?.(msg);
    }
  }

  private sendRaw(obj: Record<string, unknown>): boolean {
    if (!this.isRunning() || !this.proc?.stdin?.writable) return false;
    try {
      this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private request<T>(op: string, payload: Record<string, unknown> = {}, timeoutMs = 2500): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(null);
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      if (!this.sendRaw({ op, id, ...payload })) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  async snapshot(maxControls = 60): Promise<UiaSnapshot | null> {
    if (privacyOn()) return null;
    const ok = await this.ensureStarted();
    if (!ok) return null;
    return this.request<UiaSnapshot>("snapshot", { maxControls }, 2500);
  }

  async captureWindow(opts: { maxDim?: number; quality?: number; hashOnly?: boolean; cropRect?: ScreenRect } = {}): Promise<WindowCaptureResult | null> {
    if (privacyOn()) return null;
    const ok = await this.ensureStarted();
    if (!ok) return null;
    return this.request<WindowCaptureResult>("capture_window", {
      maxDim: opts.maxDim ?? 1280,
      quality: opts.quality ?? 75,
      hashOnly: opts.hashOnly ?? false,
      ...(opts.cropRect ? { cropRect: opts.cropRect } : {}),
    }, 3500);
  }

  async executeAction(action: PlannedGuiAction): Promise<ExecuteActionResult | null> {
    if (privacyOn()) return { ok: false, blockedReason: "privacy_on" };
    const ok = await this.ensureStarted();
    if (!ok) return null;
    return this.request<ExecuteActionResult>("execute_action", { ...action }, 3500);
  }

  async setWatch(watching: boolean, detectTakeover: boolean): Promise<void> {
    if (!this.isRunning()) {
      if (!watching) return;
      const ok = await this.ensureStarted();
      if (!ok) return;
    }
    await this.request("watch", { watching, detectTakeover }, 1500);
  }

  stop(): void {
    const p = this.proc;
    this.proc = null;
    this.readyResolve?.(false);
    this.readyResolve = null;
    this.readyPromise = null;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pending.clear();
    if (!p) return;
    try {
      if (p.stdin.writable) p.stdin.write('{"op":"quit"}\n');
    } catch {  }
    setTimeout(() => {
      try {
        if (!p.killed && p.exitCode === null) p.kill();
      } catch {  }
    }, 300).unref();
  }
}
