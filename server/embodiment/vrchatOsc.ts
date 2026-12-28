import dgram from "node:dgram";
import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { listVr3dAvatars, resolveActiveAvatar, type Vr3dAvatarOption } from "./activeAvatar";

export type OscArg =
  | { type: "i"; value: number }
  | { type: "f"; value: number }
  | { type: "s"; value: string }
  | { type: "b"; value: boolean };

export interface VrchatOscConfig {
  enabled: boolean;
  host: string;
  sendPort: number;
  recvPort?: number;
  bidirectional?: boolean;
  chatboxEnabled: boolean;
  vrAvatarUrl?: string;
}

export interface VrchatIncomingState {
  listening: boolean;
  recvPort: number;
  currentAvatarId: string;
  avatarChangedAt: number;
  avatarChangeCount: number;
  nativeEyeTrackingDetected: boolean;
  lastNativeEyeAt: number;
  eyeConflictGuardUntil: number;
  receivedCount: number;
  lastRecvAddress: string;
}

export interface OscQueryDiscoveryResult {
  found: boolean;
  host: string;
  httpPort?: number;
  oscPort?: number;
  hostName?: string;
  hasNativeEyeParams?: boolean;
}

export const EMOTION_TO_SL_CODE: Record<string, number> = {
  neutral: 0,
  happy: 1,
  curious: 2,
  sad: 3,
  surprised: 4,
  angry: 5,
  shy: 6,
  sleepy: 7,
};

export const GESTURE_TO_SL_CODE: Record<string, number> = {
  idle: 0,
  wave: 1,
  nod: 2,
  cheer: 3,
  think: 4,
  poke: 5,
};

function padOscString(s: string): Buffer {
  const raw = Buffer.from(s, "utf8");
  const lenWithNull = raw.length + 1;
  const padded = Math.ceil(lenWithNull / 4) * 4;
  const buf = Buffer.alloc(padded);
  raw.copy(buf);
  return buf;
}

export function encodeOscMessage(address: string, args: readonly OscArg[]): Buffer {
  const addrBuf = padOscString(address.startsWith("/") ? address : `/${address}`);
  let tags = ",";
  const payloadParts: Buffer[] = [];
  for (const arg of args) {
    if (arg.type === "i") {
      tags += "i";
      const b = Buffer.alloc(4);
      b.writeInt32BE(Math.trunc(arg.value), 0);
      payloadParts.push(b);
    } else if (arg.type === "f") {
      tags += "f";
      const b = Buffer.alloc(4);
      b.writeFloatBE(Number.isFinite(arg.value) ? arg.value : 0, 0);
      payloadParts.push(b);
    } else if (arg.type === "s") {
      tags += "s";
      payloadParts.push(padOscString(arg.value));
    } else if (arg.type === "b") {
      tags += arg.value ? "T" : "F";
    }
  }
  return Buffer.concat([addrBuf, padOscString(tags), ...payloadParts]);
}

export function decodeOscMessage(buf: Buffer): { address: string; args: OscArg[] } | null {
  const readStr = (offset: number): { str: string; next: number } | null => {
    const zero = buf.indexOf(0, offset);
    if (zero < 0) return null;
    const str = buf.toString("utf8", offset, zero);
    const next = offset + Math.ceil((zero - offset + 1) / 4) * 4;
    return { str, next };
  };
  const a = readStr(0);
  if (!a || !a.str.startsWith("/")) return null;
  const t = readStr(a.next);
  if (!t || !t.str.startsWith(",")) return null;
  let pos = t.next;
  const args: OscArg[] = [];
  for (let i = 1; i < t.str.length; i++) {
    const code = t.str[i];
    if (code === "i") {
      if (pos + 4 > buf.length) return null;
      args.push({ type: "i", value: buf.readInt32BE(pos) });
      pos += 4;
    } else if (code === "f") {
      if (pos + 4 > buf.length) return null;
      args.push({ type: "f", value: buf.readFloatBE(pos) });
      pos += 4;
    } else if (code === "s") {
      const s = readStr(pos);
      if (!s) return null;
      args.push({ type: "s", value: s.str });
      pos = s.next;
    } else if (code === "T") {
      args.push({ type: "b", value: true });
    } else if (code === "F") {
      args.push({ type: "b", value: false });
    }
  }
  return { address: a.str, args };
}

let cfgOverride: string | null = null;
let cfgCache: VrchatOscConfig | null = null;
let udpSock: dgram.Socket | null = null;
let recvSock: dgram.Socket | null = null;
let sentCount = 0;
let lastSentAt = 0;
let lastAddress = "";
let lastChatboxAt = 0;

const incomingState: VrchatIncomingState = {
  listening: false,
  recvPort: 9001,
  currentAvatarId: "",
  avatarChangedAt: 0,
  avatarChangeCount: 0,
  nativeEyeTrackingDetected: false,
  lastNativeEyeAt: 0,
  eyeConflictGuardUntil: 0,
  receivedCount: 0,
  lastRecvAddress: "",
};

const AVATAR_CHANGE_EYE_GUARD_MS = 2500;
const NATIVE_EYE_HOLD_MS = 10_000;
const NATIVE_EYE_PARAM_RE = /^\/avatar\/parameters\/(?:v2\/Eye|FT\/v2\/Eye|Eye(?:Lid|Look|Blink|Gaze|Closed|Open|X|Y))/i;

export function _setVrchatOscConfigFileForTest(p: string | null): void {
  cfgOverride = p;
  cfgCache = null;
  stopVrchatOscReceiver();
  incomingState.currentAvatarId = "";
  incomingState.avatarChangedAt = 0;
  incomingState.avatarChangeCount = 0;
  incomingState.nativeEyeTrackingDetected = false;
  incomingState.lastNativeEyeAt = 0;
  incomingState.eyeConflictGuardUntil = 0;
  incomingState.receivedCount = 0;
  incomingState.lastRecvAddress = "";
}

function cfgPath(): string {
  return cfgOverride ?? dataPath("vrchat-osc.json");
}

export function getVrchatOscConfig(): VrchatOscConfig {
  if (cfgCache) return cfgCache;
  try {
    const j = JSON.parse(fs.readFileSync(cfgPath(), "utf8")) as Partial<VrchatOscConfig>;
    const host = typeof j.host === "string" && /^(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/.test(j.host.trim())
      ? j.host.trim()
      : "127.0.0.1";
    const port = Number(j.sendPort);
    const recvPort = Number(j.recvPort);
    cfgCache = {
      enabled: Boolean(j.enabled),
      host,
      sendPort: Number.isFinite(port) && port >= 1024 && port <= 65535 ? port : 9000,
      recvPort: Number.isFinite(recvPort) && recvPort >= 1024 && recvPort <= 65535 ? recvPort : 9001,
      bidirectional: j.bidirectional !== false,
      chatboxEnabled: j.chatboxEnabled !== false,
      vrAvatarUrl: typeof j.vrAvatarUrl === "string" ? j.vrAvatarUrl.trim() : "",
    };
  } catch {
    cfgCache = { enabled: false, host: "127.0.0.1", sendPort: 9000, recvPort: 9001, bidirectional: true, chatboxEnabled: true, vrAvatarUrl: "" };
  }
  return cfgCache;
}

export function setVrchatOscConfig(patch: Partial<VrchatOscConfig>): VrchatOscConfig {
  const cur = getVrchatOscConfig();
  const nextHost = typeof patch.host === "string" && /^(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/.test(patch.host.trim())
    ? patch.host.trim()
    : cur.host;
  const nextPort = patch.sendPort !== undefined && Number.isFinite(Number(patch.sendPort))
    ? Math.max(1024, Math.min(65535, Math.round(Number(patch.sendPort))))
    : cur.sendPort;
  const nextRecvPort = patch.recvPort !== undefined && Number.isFinite(Number(patch.recvPort))
    ? Math.max(1024, Math.min(65535, Math.round(Number(patch.recvPort))))
    : (cur.recvPort ?? 9001);
  const nextVrUrl = typeof patch.vrAvatarUrl === "string" ? patch.vrAvatarUrl.trim() : (cur.vrAvatarUrl ?? "");
  cfgCache = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    host: nextHost,
    sendPort: nextPort,
    recvPort: nextRecvPort,
    bidirectional: patch.bidirectional !== undefined ? Boolean(patch.bidirectional) : (cur.bidirectional !== false),
    chatboxEnabled: patch.chatboxEnabled !== undefined ? Boolean(patch.chatboxEnabled) : cur.chatboxEnabled,
    vrAvatarUrl: nextVrUrl,
  };
  try {
    fs.writeFileSync(cfgPath(), JSON.stringify(cfgCache, null, 2), "utf8");
  } catch {  }
  if (cfgCache.enabled && cfgCache.bidirectional !== false) {
    startVrchatOscReceiver(nextRecvPort);
  } else {
    stopVrchatOscReceiver();
  }
  return cfgCache;
}

export function handleIncomingOscPacket(
  packet: Buffer,
  now = Date.now(),
): { address: string; avatarChanged?: string; nativeEye?: boolean } | null {
  const dec = decodeOscMessage(packet);
  if (!dec) return null;
  incomingState.receivedCount++;
  incomingState.lastRecvAddress = dec.address;

  if (dec.address === "/avatar/change") {
    const firstStr = dec.args.find((a) => a.type === "s");
    const avatarId = firstStr && firstStr.type === "s" ? firstStr.value.trim().slice(0, 80) : "";
    incomingState.currentAvatarId = avatarId;
    incomingState.avatarChangedAt = now;
    incomingState.avatarChangeCount++;
    incomingState.nativeEyeTrackingDetected = false;
    incomingState.eyeConflictGuardUntil = Math.max(incomingState.eyeConflictGuardUntil, now + AVATAR_CHANGE_EYE_GUARD_MS);
    return { address: dec.address, avatarChanged: avatarId };
  }

  if (NATIVE_EYE_PARAM_RE.test(dec.address)) {
    incomingState.nativeEyeTrackingDetected = true;
    incomingState.lastNativeEyeAt = now;
    incomingState.eyeConflictGuardUntil = Math.max(incomingState.eyeConflictGuardUntil, now + NATIVE_EYE_HOLD_MS);
    return { address: dec.address, nativeEye: true };
  }

  return { address: dec.address };
}

export function isVrEyeGazeSuppressed(now = Date.now()): boolean {
  return now < incomingState.eyeConflictGuardUntil;
}

export function startVrchatOscReceiver(port = getVrchatOscConfig().recvPort ?? 9001): boolean {
  if (privacyOn()) return false;
  if (recvSock && incomingState.listening && incomingState.recvPort === port) return true;
  stopVrchatOscReceiver();
  try {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("message", (msg) => {
      if (privacyOn()) return;
      handleIncomingOscPacket(msg, Date.now());
    });
    sock.on("error", () => {
      incomingState.listening = false;
    });
    sock.bind(port, "127.0.0.1", () => {
      incomingState.listening = true;
      incomingState.recvPort = port;
    });
    sock.unref?.();
    recvSock = sock;
    incomingState.recvPort = port;
    return true;
  } catch {
    incomingState.listening = false;
    return false;
  }
}

export function stopVrchatOscReceiver(): void {
  if (recvSock) {
    try { recvSock.close(); } catch {  }
    recvSock = null;
  }
  incomingState.listening = false;
}

export function buildOscQueryHostInfo(recvPort = getVrchatOscConfig().recvPort ?? 9001): Record<string, unknown> {
  return {
    NAME: "Partita-Companion",
    OSC_IP: "127.0.0.1",
    OSC_PORT: recvPort,
    OSC_TRANSPORT: "UDP",
    EXTENSIONS: {
      ACCESS: true,
      VALUE: true,
      RANGE: false,
      DESCRIPTION: true,
    },
  };
}

export function buildOscQueryTree(): Record<string, unknown> {
  return {
    FULL_PATH: "/",
    DESCRIPTION: "Partita VRChat Bidirectional OSCQuery Node",
    CONTENTS: {
      avatar: {
        FULL_PATH: "/avatar",
        CONTENTS: {
          change: {
            FULL_PATH: "/avatar/change",
            TYPE: "s",
            ACCESS: 2,
            DESCRIPTION: "Receive VRChat avatar switch event to reset eye-gaze guard",
          },
          parameters: {
            FULL_PATH: "/avatar/parameters",
            CONTENTS: {
              SL_Expression: { FULL_PATH: "/avatar/parameters/SL_Expression", TYPE: "i", ACCESS: 1 },
              SL_ExpressionWeight: { FULL_PATH: "/avatar/parameters/SL_ExpressionWeight", TYPE: "f", ACCESS: 1 },
              SL_Gesture: { FULL_PATH: "/avatar/parameters/SL_Gesture", TYPE: "i", ACCESS: 1 },
              SL_GesturePulse: { FULL_PATH: "/avatar/parameters/SL_GesturePulse", TYPE: "T", ACCESS: 1 },
            },
          },
        },
      },
    },
  };
}

export async function discoverVrchatOscQuery(
  opts: { host?: string; ports?: readonly number[]; fetchFn?: typeof fetch } = {},
): Promise<OscQueryDiscoveryResult> {
  const host = opts.host || getVrchatOscConfig().host || "127.0.0.1";
  const ports = opts.ports ?? [9000, 9001, 56900, 56901];
  const fetchFn = opts.fetchFn ?? fetch;

  for (const p of ports) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 900);
      const r = await fetchFn(`http://${host}:${p}/?HOST_INFO`, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
      if (!r.ok) continue;
      const info = (await r.json()) as { NAME?: string; OSC_PORT?: number };
      if (!info || typeof info.OSC_PORT !== "number") continue;
      let hasNativeEyeParams = false;
      try {
        const treeRes = await fetchFn(`http://${host}:${p}/avatar/parameters`);
        if (treeRes.ok) {
          const text = await treeRes.text();
          hasNativeEyeParams = /EyeLook|FT\/v2\/Eye|v2\/Eye|EyeLid/i.test(text);
        }
      } catch {  }
      if (info.OSC_PORT >= 1024 && info.OSC_PORT <= 65535) {
        setVrchatOscConfig({ sendPort: info.OSC_PORT });
      }
      if (hasNativeEyeParams) {
        incomingState.nativeEyeTrackingDetected = true;
        incomingState.eyeConflictGuardUntil = Math.max(incomingState.eyeConflictGuardUntil, Date.now() + NATIVE_EYE_HOLD_MS);
      }
      return {
        found: true,
        host,
        httpPort: p,
        oscPort: info.OSC_PORT,
        hostName: String(info.NAME || "VRChat-Client"),
        hasNativeEyeParams,
      };
    } catch {  }
  }
  return { found: false, host };
}

function getSocket(): dgram.Socket {
  if (!udpSock) {
    udpSock = dgram.createSocket("udp4");
    udpSock.unref?.();
    udpSock.on("error", () => {  });
  }
  return udpSock;
}

export function sendOscPacket(address: string, args: readonly OscArg[], force = false): boolean {
  if (privacyOn()) return false;
  const cfg = getVrchatOscConfig();
  if (!cfg.enabled && !force) return false;
  try {
    const packet = encodeOscMessage(address, args);
    getSocket().send(packet, cfg.sendPort, cfg.host);
    sentCount++;
    lastSentAt = Date.now();
    lastAddress = address;
    return true;
  } catch {
    return false;
  }
}

export function syncEmotionToVrchat(emotion: string, intensity = 0.85, force = false): boolean {
  const code = EMOTION_TO_SL_CODE[emotion] ?? 0;
  const w = Math.max(0, Math.min(1, Number(intensity) || 0));
  const ok1 = sendOscPacket("/avatar/parameters/SL_Expression", [{ type: "i", value: code }], force);
  const ok2 = sendOscPacket("/avatar/parameters/SL_ExpressionWeight", [{ type: "f", value: w }], force);
  return ok1 && ok2;
}

export function pulseGestureToVrchat(gesture: keyof typeof GESTURE_TO_SL_CODE, force = false): boolean {
  const code = GESTURE_TO_SL_CODE[gesture] ?? 0;
  const ok1 = sendOscPacket("/avatar/parameters/SL_Gesture", [{ type: "i", value: code }], force);
  const ok2 = sendOscPacket("/avatar/parameters/SL_GesturePulse", [{ type: "b", value: true }], force);
  if (ok1 || ok2) {
    setTimeout(() => {
      sendOscPacket("/avatar/parameters/SL_GesturePulse", [{ type: "b", value: false }], force);
    }, 1200).unref?.();
  }
  return ok1 && ok2;
}

export function syncChatboxToVrchat(text: string, force = false): boolean {
  const cfg = getVrchatOscConfig();
  if ((!cfg.enabled || !cfg.chatboxEnabled) && !force) return false;
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 144);
  if (!clean) return false;
  const now = Date.now();
  if (!force && now - lastChatboxAt < 1500) return false;
  lastChatboxAt = now;
  return sendOscPacket("/chatbox/input", [
    { type: "s", value: clean },
    { type: "b", value: true },
    { type: "b", value: false },
  ], force);
}

export function resolveVrAvatarBinding(): {
  desktopAvatar: { label: string; kind: string; url: string };
  vrAvatar: Vr3dAvatarOption | null;
  available3d: Vr3dAvatarOption[];
  modeNote: string;
} {
  const desktop = resolveActiveAvatar();
  const available3d = listVr3dAvatars();
  const cfg = getVrchatOscConfig();

  const explicit = cfg.vrAvatarUrl
    ? available3d.find((a) => a.url === cfg.vrAvatarUrl || a.rel === cfg.vrAvatarUrl)
    : undefined;
  if (explicit) {
    return {
      desktopAvatar: { label: desktop.label, kind: desktop.kind, url: desktop.url },
      vrAvatar: explicit,
      available3d,
      modeNote:
        desktop.kind === "live2d" || desktop.kind === "sprite"
          ? `桌面当前为 ${desktop.kind.toUpperCase()}（平面网格不适合进真 3D VR），VR 自动映射至你绑定的 3D 形象「${explicit.label}」，灵魂与表情保持连续。`
          : `VR 已绑定 3D 形象「${explicit.label}」。`,
    };
  }

  if (desktop.kind === "vrm" || desktop.kind === "pmx") {
    const matched = available3d.find((a) => desktop.url.includes(a.rel)) ?? {
      url: desktop.url,
      label: desktop.label,
      kind: desktop.kind,
      rel: desktop.url,
    };
    return {
      desktopAvatar: { label: desktop.label, kind: desktop.kind, url: desktop.url },
      vrAvatar: matched,
      available3d,
      modeNote: `与桌面当前 3D 形象「${matched.label}」完全一致，灵魂与情绪实时同步。`,
    };
  }

  const fallback = available3d[0] ?? null;
  return {
    desktopAvatar: { label: desktop.label, kind: desktop.kind, url: desktop.url },
    vrAvatar: fallback,
    available3d,
    modeNote: fallback
      ? `桌面当前为 ${desktop.kind.toUpperCase()}，VR 坚持 3D 路线：已自动选中「${fallback.label}」（${fallback.kind.toUpperCase()}），可在下方更换。`
      : "桌面当前为平面形象且尚未导入 3D（VRM/PMX）形象；导入 3D 模型后即可在 VR 空间绑定同灵魂形象。",
  };
}

export function getVrchatOscStatus() {
  return {
    ok: true,
    config: getVrchatOscConfig(),
    binding: resolveVrAvatarBinding(),
    stats: { sentCount, lastSentAt, lastAddress },
    incoming: {
      ...incomingState,
      eyeGazeSuppressed: isVrEyeGazeSuppressed(),
    },
    oscQuery: buildOscQueryHostInfo(),
    parameters: [
      "/avatar/parameters/SL_Expression (int 0..7)",
      "/avatar/parameters/SL_ExpressionWeight (float 0..1)",
      "/avatar/parameters/SL_Gesture (int 0..5) + SL_GesturePulse (bool)",
      "/chatbox/input (string, immediate=true, sfx=false)",
      "入站 9001：/avatar/change (string) + 头显原生眼动防冲突守卫",
    ],
  };
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on("end", () => {
      if (total > maxBytes) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handleVrchatOscHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/embodiment/vrchat")) return false;
  if (req.method === "OPTIONS") { sendJson(res, 204, {}); return true; }
  if (req.method === "GET" && url === "/api/embodiment/vrchat") {
    sendJson(res, 200, getVrchatOscStatus());
    return true;
  }
  if (req.method === "GET" && url === "/api/embodiment/vrchat/oscquery") {
    const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    sendJson(res, 200, q.has("HOST_INFO") ? buildOscQueryHostInfo() : buildOscQueryTree());
    return true;
  }
  if (req.method === "POST" && url === "/api/embodiment/vrchat/discover") {
    const body = await readJsonBody(req);
    const ports = Array.isArray(body.ports) ? body.ports.map(Number).filter(Number.isFinite) : undefined;
    const discovered = await discoverVrchatOscQuery({
      ...(typeof body.host === "string" ? { host: body.host } : {}),
      ...(ports?.length ? { ports } : {}),
    });
    sendJson(res, 200, { ...getVrchatOscStatus(), discovered });
    return true;
  }
  if (req.method === "POST" && url === "/api/embodiment/vrchat/config") {
    const body = await readJsonBody(req);
    setVrchatOscConfig({
      ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
      ...(typeof body.host === "string" ? { host: body.host } : {}),
      ...(body.sendPort !== undefined ? { sendPort: Number(body.sendPort) } : {}),
      ...(body.recvPort !== undefined ? { recvPort: Number(body.recvPort) } : {}),
      ...(body.bidirectional !== undefined ? { bidirectional: Boolean(body.bidirectional) } : {}),
      ...(body.chatboxEnabled !== undefined ? { chatboxEnabled: Boolean(body.chatboxEnabled) } : {}),
      ...(typeof body.vrAvatarUrl === "string" ? { vrAvatarUrl: body.vrAvatarUrl } : {}),
    });
    sendJson(res, 200, getVrchatOscStatus());
    return true;
  }
  if (req.method === "POST" && url === "/api/embodiment/vrchat/test") {
    const body = await readJsonBody(req);
    const emo = typeof body.emotion === "string" ? body.emotion : "happy";
    const text = typeof body.text === "string" && body.text.trim()
      ? body.text.trim()
      : "Partita 已连上 VRChat OSC 身体啦！";
    const okEmo = syncEmotionToVrchat(emo, 0.9, true);
    const okWave = pulseGestureToVrchat("wave", true);
    const okChat = syncChatboxToVrchat(text, true);
    sendJson(res, 200, {
      ...getVrchatOscStatus(),
      tested: { okEmo, okWave, okChat },
    });
    return true;
  }
  return false;
}
