import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataPath, modelPath, resPath } from "../paths";
import { isLoopback } from "../access";
import { onPrivacyChange, privacyOn } from "../privacy";
import { setExternalCameraYield } from "../cameraAmbient";
import { noteCameraAmbientLuma } from "./envState";
import { handleOfflinePresenceProbe } from "./smartHome";

export type AirGestureMode = "full" | "boot" | "hud";
export type AirRemoteProfile = "browse" | "media" | "slides";
export type BootVisualStyle = "astrolabe" | "cyber" | "celestial";

export interface AirRadialSlot {
  key: string;
  label: string;
  badge: string;
}

export const AIR_RADIAL_PRESETS: readonly AirRadialSlot[] = [
  { key: "play_pause", label: "播放/暂停", badge: "⏯" },
  { key: "vol_up", label: "音量 +", badge: "🔊" },
  { key: "vol_down", label: "音量 -", badge: "🔉" },
  { key: "vol_mute", label: "静音", badge: "🔇" },
  { key: "next_track", label: "下一首", badge: "⏭" },
  { key: "prev_track", label: "上一首", badge: "⏮" },
  { key: "copy", label: "复制", badge: "📋" },
  { key: "paste", label: "粘贴", badge: "📥" },
  { key: "undo", label: "撤销", badge: "↩" },
  { key: "alt_tab", label: "切窗口", badge: "⧉" },
  { key: "win_d", label: "回桌面", badge: "🖥" },
  { key: "enter", label: "回车", badge: "↵" },
  { key: "esc", label: "Esc", badge: "⎋" },
  { key: "space", label: "空格", badge: "␣" },
  { key: "pgup", label: "上一页", badge: "⇞" },
  { key: "pgdn", label: "下一页", badge: "⇟" },
];

export const DEFAULT_AIR_RADIAL_SLOTS: readonly AirRadialSlot[] = [
  { key: "play_pause", label: "播放/暂停", badge: "⏯" },
  { key: "vol_up", label: "音量 +", badge: "🔊" },
  { key: "next_track", label: "下一首", badge: "⏭" },
  { key: "copy", label: "复制", badge: "📋" },
  { key: "paste", label: "粘贴", badge: "📥" },
  { key: "alt_tab", label: "切窗口", badge: "⧉" },
  { key: "vol_down", label: "音量 -", badge: "🔉" },
  { key: "win_d", label: "回桌面", badge: "🖥" },
];

export function sanitizeRadialSlots(raw: unknown): AirRadialSlot[] {
  if (!Array.isArray(raw) || raw.length !== 8) {
    return DEFAULT_AIR_RADIAL_SLOTS.map((s) => ({ ...s }));
  }
  const byKey = new Map(AIR_RADIAL_PRESETS.map((p) => [p.key, p]));
  const out: AirRadialSlot[] = [];
  for (let i = 0; i < 8; i++) {
    const item = raw[i] as Partial<AirRadialSlot> | null | undefined;
    const key = typeof item?.key === "string" ? item.key.trim().toLowerCase() : "";
    const preset = byKey.get(key);
    if (preset) {
      out.push({
        key: preset.key,
        label: typeof item?.label === "string" && item.label.trim() ? item.label.trim().slice(0, 8) : preset.label,
        badge: typeof item?.badge === "string" && item.badge.trim() ? item.badge.trim().slice(0, 4) : preset.badge,
      });
    } else {
      out.push({ ...DEFAULT_AIR_RADIAL_SLOTS[i] });
    }
  }
  return out;
}

export interface BootGesturePrefs {
  bootAnimEnabled: boolean;
  bootGestureEnabled: boolean;
  bootStyle: BootVisualStyle;
  cameraIndex: number;
  remoteProfile: AirRemoteProfile;
  scrollStrength: number;
  radialSlots: AirRadialSlot[];
}

export interface AirGestureStatus {
  running: boolean;
  mode: AirGestureMode | null;
  pose: string;
  paused: boolean;
  preview: boolean;
  dictating: boolean;
  modelReady: boolean;
  lastError: string;
  lastEvent: Record<string, unknown> | null;
  prefs: BootGesturePrefs;
}

const PREFS_FILE = () => dataPath("boot-gesture-prefs.json");
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
function resolveAirGestureScriptPath(): string {
  const packaged = resPath("scripts", "air_gesture.py");
  if (fs.existsSync(packaged)) return packaged;
  return path.resolve(MODULE_DIR, "../scripts/air_gesture.py");
}
function resolveAirGestureModelPath(): string {
  const p = modelPath("hand_landmarker.task");
  if (fs.existsSync(p)) return p;
  const fallback = path.resolve(MODULE_DIR, "../models/hand_landmarker.task");
  return fs.existsSync(fallback) ? fallback : p;
}
const SCRIPT_PATH = resolveAirGestureScriptPath();
const MODEL_PATH = resolveAirGestureModelPath();

const DEFAULT_PREFS: BootGesturePrefs = {
  bootAnimEnabled: true,
  bootGestureEnabled: false,
  bootStyle: "astrolabe",
  cameraIndex: 0,
  remoteProfile: "browse",
  scrollStrength: 1.0,
  radialSlots: DEFAULT_AIR_RADIAL_SLOTS.map((s) => ({ ...s })),
};

let cachedPrefs: BootGesturePrefs | null = null;
let proc: ChildProcessWithoutNullStreams | null = null;
let curMode: AirGestureMode | null = null;
let curPose = "none";
let curPaused = false;
let curPreview = false;
let dictationActive = false;
let lastError = "";
let lastEvent: Record<string, unknown> | null = null;
let stdoutBuf = "";

const sseClients = new Set<http.ServerResponse>();

onPrivacyChange((on) => {
  if (on && proc && !proc.killed) {
    stopAirGesture();
  }
});

export function getBootGesturePrefs(): BootGesturePrefs {
  if (cachedPrefs) return { ...cachedPrefs, radialSlots: cachedPrefs.radialSlots.map((s) => ({ ...s })) };
  try {
    const raw = JSON.parse(fs.readFileSync(PREFS_FILE(), "utf8")) as Partial<BootGesturePrefs>;
    const style = raw.bootStyle === "cyber" || raw.bootStyle === "celestial" || raw.bootStyle === "astrolabe" ? raw.bootStyle : DEFAULT_PREFS.bootStyle;
    const prof: AirRemoteProfile = raw.remoteProfile === "media" || raw.remoteProfile === "slides" ? raw.remoteProfile : "browse";
    const strength = typeof raw.scrollStrength === "number" && Number.isFinite(raw.scrollStrength)
      ? Math.max(0.5, Math.min(2.2, Math.round(raw.scrollStrength * 20) / 20))
      : DEFAULT_PREFS.scrollStrength;
    cachedPrefs = {
      bootAnimEnabled: typeof raw.bootAnimEnabled === "boolean" ? raw.bootAnimEnabled : DEFAULT_PREFS.bootAnimEnabled,
      bootGestureEnabled: typeof raw.bootGestureEnabled === "boolean" ? raw.bootGestureEnabled : DEFAULT_PREFS.bootGestureEnabled,
      bootStyle: style,
      cameraIndex: Number.isInteger(raw.cameraIndex) && Number(raw.cameraIndex) >= 0 && Number(raw.cameraIndex) <= 8 ? Number(raw.cameraIndex) : 0,
      remoteProfile: prof,
      scrollStrength: strength,
      radialSlots: sanitizeRadialSlots(raw.radialSlots),
    };
  } catch {
    cachedPrefs = { ...DEFAULT_PREFS, radialSlots: DEFAULT_AIR_RADIAL_SLOTS.map((s) => ({ ...s })) };
  }
  return { ...cachedPrefs, radialSlots: cachedPrefs.radialSlots.map((s) => ({ ...s })) };
}

export function saveBootGesturePrefs(patch: Partial<BootGesturePrefs>): BootGesturePrefs {
  const cur = getBootGesturePrefs();
  const nextStrength = typeof patch.scrollStrength === "number" && Number.isFinite(patch.scrollStrength)
    ? Math.max(0.5, Math.min(2.2, Math.round(patch.scrollStrength * 20) / 20))
    : cur.scrollStrength;
  const next: BootGesturePrefs = {
    bootAnimEnabled: typeof patch.bootAnimEnabled === "boolean" ? patch.bootAnimEnabled : cur.bootAnimEnabled,
    bootGestureEnabled: typeof patch.bootGestureEnabled === "boolean" ? patch.bootGestureEnabled : cur.bootGestureEnabled,
    bootStyle: patch.bootStyle === "cyber" || patch.bootStyle === "celestial" || patch.bootStyle === "astrolabe" ? patch.bootStyle : cur.bootStyle,
    cameraIndex: Number.isInteger(patch.cameraIndex) && Number(patch.cameraIndex) >= 0 && Number(patch.cameraIndex) <= 8 ? Number(patch.cameraIndex) : cur.cameraIndex,
    remoteProfile: patch.remoteProfile === "browse" || patch.remoteProfile === "media" || patch.remoteProfile === "slides" ? patch.remoteProfile : cur.remoteProfile,
    scrollStrength: nextStrength,
    radialSlots: patch.radialSlots ? sanitizeRadialSlots(patch.radialSlots) : cur.radialSlots,
  };
  cachedPrefs = next;
  try {
    fs.writeFileSync(PREFS_FILE(), JSON.stringify(next, null, 2), "utf8");
  } catch {  }
  if (proc && !proc.killed) {
    sendToProc({ op: "set_config", remoteProfile: next.remoteProfile, scrollStrength: next.scrollStrength });
  }
  broadcastSse({ event: "prefs", prefs: next });
  return { ...next, radialSlots: next.radialSlots.map((s) => ({ ...s })) };
}

export function getAirGestureStatus(): AirGestureStatus {
  const mPath = resolveAirGestureModelPath();
  const modelReady = fs.existsSync(mPath) && fs.statSync(mPath).size > 1_000_000;
  return {
    running: Boolean(proc && !proc.killed),
    mode: curMode,
    pose: curPose,
    paused: curPaused,
    preview: curPreview,
    dictating: dictationActive,
    modelReady,
    lastError,
    lastEvent,
    prefs: getBootGesturePrefs(),
  };
}

function broadcastSse(payload: Record<string, unknown>): void {
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sendToProc(cmd: Record<string, unknown>): boolean {
  if (!proc || proc.killed || !proc.stdin.writable) return false;
  try {
    proc.stdin.write(JSON.stringify(cmd) + "\n");
    return true;
  } catch {
    return false;
  }
}

export function stopAirGesture(): AirGestureStatus {
  if (proc && !proc.killed) {
    sendToProc({ op: "stop" });
    const old = proc;
    setTimeout(() => {
      try { if (!old.killed) old.kill(); } catch {  }
    }, 800).unref?.();
  }
  proc = null;
  curMode = null;
  curPose = "none";
  curPaused = false;
  curPreview = false;
  setExternalCameraYield("air_gesture", false);
  broadcastSse({ event: "stopped", status: getAirGestureStatus() });
  return getAirGestureStatus();
}

export function startAirGesture(opts: { mode?: AirGestureMode; maxSec?: number; preview?: boolean } = {}): AirGestureStatus {
  if (privacyOn()) {
    lastError = "隐私模式已开启，禁止调用摄像头";
    return getAirGestureStatus();
  }
  const mode: AirGestureMode = opts.mode === "boot" || opts.mode === "hud" || opts.mode === "full" ? opts.mode : "full";
  const preview = Boolean(opts.preview);

  if (proc && !proc.killed) {
    if (!(curMode === "full" && mode === "boot")) {
      curMode = mode;
      sendToProc({ op: "set_mode", mode });
    }
    if (preview !== curPreview) {
      curPreview = preview;
      sendToProc({ op: "set_preview", enabled: preview });
    }
    return getAirGestureStatus();
  }

  lastError = "";
  curMode = mode;
  curPaused = false;
  curPreview = preview;
  stdoutBuf = "";

  setExternalCameraYield("air_gesture", true);
  if (mode !== "boot") {
    broadcastSse({ event: "starting", mode });
  }

  const prefs = getBootGesturePrefs();
  const maxSec = typeof opts.maxSec === "number" && opts.maxSec > 0 ? opts.maxSec : (mode === "boot" ? 5.0 : 0);
  const scriptFile = resolveAirGestureScriptPath();
  const modelFile = resolveAirGestureModelPath();
  const pyArgs = [
    scriptFile,
    "--mode", mode,
    "--remote-profile", prefs.remoteProfile,
    "--scroll-strength", String(prefs.scrollStrength),
    "--camera", String(prefs.cameraIndex),
    "--model", modelFile,
    ...(maxSec > 0 ? ["--max-sec", String(maxSec)] : []),
  ];

  const child = spawn(process.env.PARTITA_PYTHON?.trim() || "python", pyArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
  });
  proc = child;

  if (preview) {
    setTimeout(() => {
      if (proc === child) sendToProc({ op: "set_preview", enabled: true });
    }, 350).unref?.();
  }

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    let idx = stdoutBuf.indexOf("\n");
    while (idx >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line) {
        try {
          const ev = JSON.parse(line) as Record<string, unknown>;
          if (ev.event === "env_luma") {
            const luma = Number(ev.luma);
            const at = typeof ev.capturedAt === "number" ? ev.capturedAt : Date.now();
            if (!privacyOn() && Number.isFinite(luma)) {
              noteCameraAmbientLuma(luma, at);
            }
          } else if (ev.event === "env_probe") {
            const luma = Number(ev.luma);
            const img = typeof ev.imageDataUrl === "string" ? ev.imageDataUrl : "";
            const at = typeof ev.capturedAt === "number" ? ev.capturedAt : Date.now();
            if (!privacyOn() && Number.isFinite(luma)) {
              void handleOfflinePresenceProbe(luma, img, Date.now(), at).catch(() => {});
            }
          } else {
            if (ev.event === "pose" && typeof ev.pose === "string") {
              curPose = ev.pose;
              curPaused = ev.pose === "clutch";
            }
            if (ev.event === "clutch") curPaused = Boolean(ev.paused);
            if (ev.event === "state" && typeof ev.paused === "boolean") curPaused = ev.paused;
            if (ev.event === "error") lastError = String(ev.message || "手势引擎异常");
            if (ev.event !== "landmarks") lastEvent = { ...ev, at: Date.now() };
            broadcastSse(ev);
          }
        } catch {  }
      }
      idx = stdoutBuf.indexOf("\n");
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => {
    const s = d.trim();
    if (s && !/INFO:|WARNING:|TensorFlow|delegate|XNNPACK/i.test(s)) {
      lastError = s.slice(0, 180);
    }
  });

  child.on("error", (err) => {
    lastError = `启动隔空手势 Python 引擎失败：${err.message}`;
    console.warn(`[隔空手势] ${lastError}`);
    if (proc === child) {
      proc = null;
      curMode = null;
      curPose = "none";
      curPaused = false;
      curPreview = false;
      setExternalCameraYield("air_gesture", false);
      broadcastSse({ event: "error", message: lastError });
      broadcastSse({ event: "stopped", status: getAirGestureStatus() });
    }
  });

  child.on("exit", () => {
    if (proc === child) {
      proc = null;
      curMode = null;
      curPose = "none";
      curPaused = false;
      curPreview = false;
      setExternalCameraYield("air_gesture", false);
      broadcastSse({ event: "stopped", status: getAirGestureStatus() });
    }
  });

  return getAirGestureStatus();
}

export function isAirDictationMode(): boolean {
  return dictationActive;
}

export function setAirDictationMode(on: boolean): AirGestureStatus {
  dictationActive = Boolean(on);
  broadcastSse({ event: "dictation_mode", dictating: dictationActive, status: getAirGestureStatus() });
  return getAirGestureStatus();
}

export function consumeAirDictationText(
  text: string,
  injector: (input: { typeText?: string; key?: string }) => boolean = injectAirKeyboardInput,
): boolean {
  const clean = String(text || "").trim();
  if (!dictationActive || !clean) return false;
  if (/^(?:关闭|退出|停止|结束)听写[。！!]?$/.test(clean)) {
    setAirDictationMode(false);
    return true;
  }
  const ok = injector({ typeText: clean });
  broadcastSse({ event: "dictation", text: clean, ok });
  return ok;
}

export function injectAirKeyboardInput(input: { typeText?: string; key?: string }): boolean {
  if (proc && !proc.killed) {
    if (input.typeText) return sendToProc({ op: "type_text", text: input.typeText });
    if (input.key) return sendToProc({ op: "key", name: input.key });
    return false;
  }
  if (process.platform !== "win32") return false;
  const snippet = input.typeText
    ? `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(SCRIPT_PATH))}); import air_gesture as g; g.win_type_text(${JSON.stringify(input.typeText)})`
    : input.key
      ? `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(SCRIPT_PATH))}); import air_gesture as g; v=g.NAMED_KEYS.get(${JSON.stringify(input.key.toLowerCase())}); v and g.win_press_combo(*v)`
      : "";
  if (!snippet) return false;
  try {
    const helper = spawn(process.env.PARTITA_PYTHON?.trim() || "python", ["-c", snippet], { windowsHide: true, stdio: "ignore" });
    helper.on("error", () => {  });
    helper.unref();
    return true;
  } catch {
    return false;
  }
}

function sendJson(res: http.ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 64 * 1024) raw = raw.slice(0, 64 * 1024);
    });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

export async function handleAirGestureHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const rawUrl = req.url || "/";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/air-gesture")) return false;

  if (!isLoopback(req.socket?.remoteAddress)) {
    sendJson(res, 403, { ok: false, error: "loopback only" });
    return true;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }

  if (req.method === "GET" && pathname === "/api/air-gesture/status") {
    sendJson(res, 200, { ok: true, ...getAirGestureStatus() });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/air-gesture/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`data: ${JSON.stringify({ event: "status", ...getAirGestureStatus() })}\n\n`);
    sseClients.add(res);
    const hb = setInterval(() => {
      try { res.write(": ping\n\n"); } catch { clearInterval(hb); sseClients.delete(res); }
    }, 20_000);
    req.on("close", () => {
      clearInterval(hb);
      sseClients.delete(res);
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/air-gesture/start") {
    const body = await readJsonBody(req);
    const st = startAirGesture({
      mode: body.mode as AirGestureMode | undefined,
      maxSec: typeof body.maxSec === "number" ? body.maxSec : undefined,
      preview: typeof body.preview === "boolean" ? body.preview : undefined,
    });
    sendJson(res, 200, { ok: true, ...st });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/air-gesture/stop") {
    const st = stopAirGesture();
    sendJson(res, 200, { ok: true, ...st });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/air-gesture/mode") {
    const body = await readJsonBody(req);
    if (proc && !proc.killed) {
      if (body.mode === "full" || body.mode === "boot" || body.mode === "hud") {
        curMode = body.mode;
        sendToProc({ op: "set_mode", mode: body.mode });
      }
      if (typeof body.preview === "boolean") {
        curPreview = body.preview;
        sendToProc({ op: "set_preview", enabled: body.preview });
      }
    }
    sendJson(res, 200, { ok: true, ...getAirGestureStatus() });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/air-gesture/input") {
    const body = await readJsonBody(req);
    const ok = injectAirKeyboardInput({
      typeText: typeof body.typeText === "string" ? body.typeText : undefined,
      key: typeof body.key === "string" ? body.key : undefined,
    });
    sendJson(res, 200, { ok });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/air-gesture/dictate") {
    const body = await readJsonBody(req);
    if (typeof body.on === "boolean") {
      const st = setAirDictationMode(body.on);
      sendJson(res, 200, { ok: true, ...st });
      return true;
    }
    if (typeof body.text === "string" && body.text.trim()) {
      const ok = injectAirKeyboardInput({ typeText: body.text.trim() });
      broadcastSse({ event: "dictation", text: body.text.trim(), ok });
      sendJson(res, 200, { ok, dictating: dictationActive });
      return true;
    }
    const st = setAirDictationMode(!dictationActive);
    sendJson(res, 200, { ok: true, ...st });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/air-gesture/prefs") {
    const body = await readJsonBody(req);
    const prefs = saveBootGesturePrefs(body as Partial<BootGesturePrefs>);
    sendJson(res, 200, { ok: true, ...getAirGestureStatus(), prefs });
    return true;
  }

  return false;
}
