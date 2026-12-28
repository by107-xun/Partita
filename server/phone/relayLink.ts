import type { TLSSocket } from "node:tls";
import { WebSocket } from "ws";
import { edgePriority, pcDisplayName, pcInstanceId } from "../paths";
import type { CloudToEdgeMsg } from "../../shared/cloudProtocol";
import { splitPhoneId, withPhoneId } from "./envelope";
import { pairedPhones, phoneById, relayConf } from "./pairing";
import { PhoneSession, type PhoneSink } from "./session";
import { isServerlessMode } from "../system/deploymentMode";
import { noteRelayStateForTunnelWatch } from "./tunnelWatch";

export type RelayState = "off" | "no-config" | "connecting" | "online" | "bad-pin" | "denied" | "offline";

let ws: WebSocket | null = null;
let hbTimer: NodeJS.Timeout | null = null;
let state: RelayState = "off";
let stateAt = 0;
let peerIsCloudCore = false;
let retryMs = 2000;
let timer: NodeJS.Timeout | null = null;
let stopped = true;
const sessions = new Map<string, PhoneSession>();
const onlinePhones = new Set<string>();
let sink: PhoneSink | null = null;
let privacy: () => boolean = () => false;

export function relayState(): { state: RelayState; at: number } { return { state, at: stateAt }; }
export function relayPhoneOnline(id: string): boolean { return state === "online" && onlinePhones.has(id); }
export function relayIsCloudCore(): boolean { return state === "online" && peerIsCloudCore; }
function setState(s: RelayState): void {
  if (s !== "online") onlinePhones.clear();
  if (s !== state) console.log(`[手机·中转] ${STATE_WORD[s]}`);
  state = s; stateAt = Date.now();
  try { noteRelayStateForTunnelWatch(s, stateAt); } catch {  }
}
const STATE_WORD: Record<RelayState, string> = {
  off: "关着", "no-config": "还没配中转地址", connecting: "在连…", online: "连上了",
  "bad-pin": "⚠ 证书指纹对不上，没发口令就断了（有人冒充服务器？或者服务器换了证书）", denied: "⚠ 大脑口令不对，中转拒绝了", offline: "断了，等会儿重连",
};

export function normPin(fp: string | undefined): string { return String(fp ?? "").replace(/:/g, "").toLowerCase(); }

export function startRelayLink(opts: { sink: PhoneSink; privacy: () => boolean }): void {
  sink = opts.sink; privacy = opts.privacy; stopped = false;
  connect();
}

function clearHeartbeat(): void {
  if (hbTimer) {
    clearInterval(hbTimer);
    hbTimer = null;
  }
}

function teardownRelaySessions(): void {
  for (const s of sessions.values()) s.dropped();
  sessions.clear();
  onlinePhones.clear();
  try { onEdgeHooks?.down(); } catch {  }
}

export function stopRelayLink(): void {
  stopped = true;
  peerIsCloudCore = false;
  clearHeartbeat();
  if (timer) clearTimeout(timer);
  timer = null;
  const old = ws;
  ws = null;
  teardownRelaySessions();
  try { old?.terminate(); } catch {  }
  setState("off");
}

function later(): void {
  if (stopped || timer) return;
  timer = setTimeout(() => { timer = null; connect(); }, retryMs);
  retryMs = Math.min(retryMs * 2, 60_000);
}

export function syncRelayWithDeploymentMode(): void {
  if (isServerlessMode()) {
    peerIsCloudCore = false;
    clearHeartbeat();
    if (timer) { clearTimeout(timer); timer = null; }
    const old = ws;
    ws = null;
    teardownRelaySessions();
    if (old) { try { old.terminate(); } catch {  } }
    setState("off");
    return;
  }
  if (!stopped && !ws) connect();
}

function connect(): void {
  if (stopped) return;
  if (isServerlessMode()) { setState("off"); return; }
  const conf = relayConf();
  if (!conf) { setState("no-config"); return; }
  setState("connecting");
  const sock = new WebSocket(`${conf.url}/brain`, { rejectUnauthorized: false, handshakeTimeout: 15_000, maxPayload: 2 * 1024 * 1024 });
  clearHeartbeat();
  ws = sock;
  let pinned = false;
  let alive = true;
  sock.on("upgrade", (res) => {
    const got = normPin((res.socket as TLSSocket).getPeerCertificate?.()?.fingerprint256);
    if (got !== conf.pin) { setState("bad-pin"); sock.terminate(); return; }
    pinned = true;
  });
  sock.on("pong", () => {
    if (sock === ws) alive = true;
  });
  sock.on("open", () => {
    if (!pinned) { sock.terminate(); return; }
    alive = true;
    clearHeartbeat();
    hbTimer = setInterval(() => {
      if (sock !== ws || sock.readyState !== WebSocket.OPEN) { clearHeartbeat(); return; }
      if (!alive) {
        console.warn("[手机·中转] ⚠ 心跳超时（检测到半开假死连接），主动断开重连");
        clearHeartbeat();
        sock.terminate();
        return;
      }
      alive = false;
      try { sock.ping(); } catch { sock.terminate(); }
    }, 25_000);
    hbTimer.unref?.();
    sock.send(JSON.stringify({
      t: "hello",
      token: conf.token,
      pcId: pcInstanceId(),
      pcName: pcDisplayName(),
      priority: edgePriority(),
    }));
  });
  sock.on("message", (data, isBinary) => {
    if (sock !== ws) return;
    alive = true;
    if (!isBinary) return control(sock, String(data));
    const parts = splitPhoneId(data as Buffer);
    if (!parts) return;
    let s = sessions.get(parts.phoneId);
    if (!s || s.closed) {
      const phone = phoneById(parts.phoneId);
      if (!phone || !sink) return;
      const id = parts.phoneId;
      s = new PhoneSession(phone, {
        via: "relay",
        send: (frame) => {
          if (sock.readyState !== WebSocket.OPEN) return false;
          try { sock.send(withPhoneId(id, frame)); return true; } catch { return false; }
        },
        close: () => { sessions.delete(id); },
      }, sink, privacy, { cloudBridged: peerIsCloudCore });
      sessions.set(id, s);
    }
    s.onFrame(parts.payload);
  });
  sock.on("close", (code) => {
    if (sock !== ws) return;
    clearHeartbeat();
    ws = null;
    peerIsCloudCore = false;
    teardownRelaySessions();
    if (state === "bad-pin") { later(); return; }
    if (code === 4003) setState("denied");
    else setState("offline");
    later();
  });
  sock.on("error", () => {  });
}

let onRelayUp: (() => void) | null = null;
let onTimedSent: ((ids: string[]) => void) | null = null;
export function setRelayTimedHooks(h: { up: () => void; sent: (ids: string[]) => void }): void { onRelayUp = h.up; onTimedSent = h.sent; }

let onEdgeHooks: { up: () => void; down: () => void; msg: (m: CloudToEdgeMsg) => void } | null = null;
export function setEdgeCloudHooks(h: { up: () => void; down: () => void; msg: (m: CloudToEdgeMsg) => void } | null): void { onEdgeHooks = h; }

let onCloudPhoneUp: ((s: PhoneSession) => void) | null = null;
export function setRelayCloudPhoneUpHook(fn: ((s: PhoneSession) => void) | null): void { onCloudPhoneUp = fn; }

function ensureCloudSession(sock: WebSocket, id: string): PhoneSession | null {
  if (!peerIsCloudCore || !sink) return null;
  const existing = sessions.get(id);
  if (existing && !existing.closed) return existing;
  const phone = phoneById(id);
  if (!phone) return null;
  const s = new PhoneSession(phone, {
    via: "relay",
    send: (frame) => { if (sock.readyState === WebSocket.OPEN) sock.send(withPhoneId(id, frame)); },
    close: () => { sessions.delete(id); },
  }, sink, privacy, { cloudBridged: true, preHello: true });
  sessions.set(id, s);
  try { onCloudPhoneUp?.(s); } catch {  }
  return s;
}

export function hydrateCloudPhoneSession(info: {
  id: string;
  kind?: "phone" | "watch";
  tz?: string;
  tzOffsetMin?: number;
  calendarReadable?: boolean;
  calendarWritable?: boolean;
  caps?: readonly string[];
  lastSeenAt?: number;
}): PhoneSession | null {
  const s = sessions.get(info.id) ?? (ws ? ensureCloudSession(ws, info.id) : null);
  if (!s || s.closed) return null;
  if (info.kind === "watch" || info.kind === "phone") s.deviceKind = info.kind;
  if (typeof info.calendarReadable === "boolean") s.calendarReadable = info.calendarReadable;
  if (typeof info.calendarWritable === "boolean") s.calendarWritable = info.calendarWritable;
  if (Array.isArray(info.caps)) {
    s.caps = info.caps.filter((x): x is string => typeof x === "string").slice(0, 20);
    if (s.caps.includes("calendar_write")) s.calendarWritable = true;
  }
  if (typeof info.tz === "string" && info.tz.trim()) s.deviceTz = info.tz.trim().slice(0, 64);
  if (typeof info.tzOffsetMin === "number" && Number.isFinite(info.tzOffsetMin)) s.deviceTzOffsetMin = Math.round(info.tzOffsetMin);
  if (typeof info.lastSeenAt === "number" && info.lastSeenAt > s.lastSeenAt) s.lastSeenAt = info.lastSeenAt;
  return s;
}

export function sendRelayControl(m: object): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN || state !== "online") return false;
  ws.send(JSON.stringify(m));
  return true;
}

function control(sock: WebSocket, text: string): void {
  let m: { t?: string; id?: string; ids?: unknown; online?: unknown; n?: unknown; cloudCore?: unknown } = {};
  try { m = JSON.parse(text); } catch { return; }
  if (m.t === "ok") {
    retryMs = 2000;
    peerIsCloudCore = m.cloudCore === true;
    setState("online");
    pushPhones(sock);
    try { onRelayUp?.(); } catch (e) { console.warn("[手机·中转] 交定时提醒出错：", e instanceof Error ? e.message : e); }
    try { onEdgeHooks?.up(); } catch (e) { console.warn("[PC边缘] 握手云端核心出错：", e instanceof Error ? e.message : e); }
  } else if (typeof m.t === "string" && m.t.startsWith("cloud_")) {
    try { onEdgeHooks?.msg(m as unknown as CloudToEdgeMsg); } catch (e) { console.warn("[PC边缘] 处理云端消息出错：", e instanceof Error ? e.message : e); }
  } else if (m.t === "timed_sent") {
    const ids = Array.isArray(m.ids) ? m.ids.filter((x): x is string => typeof x === "string") : [];
    if (ids.length) try { onTimedSent?.(ids); } catch (e) { console.warn("[手机·中转] 记定时提醒出错：", e instanceof Error ? e.message : e); }
  } else if (m.t === "timed_ok" && typeof m.n === "number") {
    console.log(`[手机·中转] 已接收 ${m.n} 条待办提醒或小结`);
  } else if (m.t === "timed_bad") {
    console.warn("[手机·中转] ⚠ 中转没收定时提醒（格式不对）");
  } else if (m.t === "phones_ok" && Array.isArray(m.online)) {
    onlinePhones.clear();
    for (const id of m.online) {
      if (typeof id !== "string") continue;
      onlinePhones.add(id);
      if (peerIsCloudCore) ensureCloudSession(sock, id);
    }
  } else if (m.t === "phone_down" || m.t === "phone_absent") {
    if (m.id) onlinePhones.delete(m.id);
    const s = m.id ? sessions.get(m.id) : undefined;
    if (s) { s.dropped(); sessions.delete(m.id!); }
  } else if (m.t === "phone_up") {
    if (m.id) onlinePhones.add(m.id);
    const s = m.id ? sessions.get(m.id) : undefined;
    if (s) { s.dropped(); sessions.delete(m.id!); }
    if (m.id && peerIsCloudCore) ensureCloudSession(sock, m.id);
  }
}

function pushPhones(sock: WebSocket | null = ws): void {
  if (!sock || sock.readyState !== WebSocket.OPEN || state !== "online") return;
  const list = pairedPhones().map((p) => (
    peerIsCloudCore
      ? { id: p.id, name: p.name, sha256: p.tokenSha256, key: p.key }
      : { id: p.id, sha256: p.tokenSha256 }
  ));
  sock.send(JSON.stringify({ t: "phones", phones: list }));
  for (const [id, s] of sessions) if (!phoneById(id)) { s.dropped(); sessions.delete(id); }
}

export function relayPhonesChanged(): void { pushPhones(); }

export function relayConfChanged(): void {
  if (stopped) return;
  retryMs = 2000;
  clearHeartbeat();
  if (timer) { clearTimeout(timer); timer = null; }
  const old = ws; ws = null;
  for (const s of sessions.values()) s.dropped();
  sessions.clear();
  old?.terminate();
  connect();
}
