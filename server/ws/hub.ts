import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { ClientToServer, ServerToClient } from "../../shared/protocol";
import { listEpisodes, listFacts, listRules } from "../memory";
import { allowedOrigin, checkAccess, isLoopback, isPhonePath, phoneEnabled, remoteEnabled } from "../access";
import { verifyPairedPhoneHttpAuth } from "../phone/pairing";

let BRAIN_PORT_NOW = 0;
let onConnection: (socket: WebSocket) => void = () => {  };
let onLoopback: (socket: WebSocket) => void = (s) => s.close();
let onPhone: (socket: WebSocket) => void = (s) => s.close();
let onHttpRequest: ((req: http.IncomingMessage, res: http.ServerResponse) => boolean | Promise<boolean>) | null = null;

function safeParseUrl(url: string | undefined): URL | null {
  try {
    return new URL(url || "/", "http://x");
  } catch {
    return null;
  }
}

export function isLoopbackPath(url: string | undefined): boolean {
  return safeParseUrl(url)?.pathname === "/loopback";
}

let wss: WebSocketServer;
let httpSrv: http.Server | null = null;
let wssRetries = 0;
const localSockets = new WeakSet<WebSocket>();
const desktopClients = new Set<WebSocket>();
export function localSocket(socket: WebSocket): boolean { return localSockets.has(socket); }
export function _desktopClientCountForTest(): number { return desktopClients.size; }
export function isPublicHttpAllowed(
  url: string | undefined,
  remoteAddress: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  method = "GET",
): boolean {
  const parsed = safeParseUrl(url);
  const pathname = parsed?.pathname ?? "";
  const m = method.toUpperCase();
  const isRead = m === "GET" || m === "HEAD" || m === "OPTIONS";
  const isDeskRoute = pathname === "/desk"
    || pathname.startsWith("/desk/")
    || pathname === "/api/desk/snapshot"
    || pathname === "/api/desk/events"
    || pathname === "/api/desk/act"
    || pathname === "/api/desk/pointer";
  const isArReadRoute = isRead && (
    pathname === "/ar"
    || pathname.startsWith("/ar/")
    || pathname === "/api/embodiment/active-avatar"
    || pathname === "/api/embodiment/avatar-portrait"
  );
  const isCardShareRoute = isRead && pathname.startsWith("/__card_share/");
  const isFreeBusyRoute = isRead && pathname === "/api/schedule/freebusy.ics";
  if (!isDeskRoute && !isArReadRoute && !isCardShareRoute && !isFreeBusyRoute) return false;
  if (isLoopback(remoteAddress)) return true;
  if (isFreeBusyRoute) {
    return Boolean(parsed?.searchParams.get("token")?.trim())
      && (phoneEnabled(env) || remoteEnabled(env) || env.PARTITA_LAN_PUBLIC === "1");
  }
  return phoneEnabled(env) || remoteEnabled(env) || env.PARTITA_LAN_PUBLIC === "1";
}

export function hardenHttpCors(req: http.IncomingMessage, res: http.ServerResponse, allowPublicCors: boolean): void {
  if (allowPublicCors) return;
  const reqOrigin = req.headers.origin;
  const safeOrigin = reqOrigin && allowedOrigin(reqOrigin) ? reqOrigin : null;

  const origSetHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) => {
    if (name.toLowerCase() === "access-control-allow-origin" && String(value).trim() === "*") {
      if (safeOrigin) {
        origSetHeader("Vary", "Origin");
        return origSetHeader(name, safeOrigin);
      }
      return res;
    }
    return origSetHeader(name, value);
  }) as typeof res.setHeader;

  const origWriteHead = res.writeHead.bind(res) as (...args: any[]) => http.ServerResponse;
  res.writeHead = ((statusCode: number, ...rest: any[]) => {
    const hdrIdx = rest.length >= 2 && typeof rest[0] === "string" ? 1 : 0;
    const hdrs = rest[hdrIdx];
    if (hdrs && typeof hdrs === "object" && !Array.isArray(hdrs)) {
      const sanitized: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(hdrs as Record<string, unknown>)) {
        if (k.toLowerCase() === "access-control-allow-origin" && String(v).trim() === "*") {
          if (safeOrigin) {
            sanitized[k] = safeOrigin;
            sanitized["Vary"] = "Origin";
          }
          continue;
        }
        sanitized[k] = v;
      }
      rest[hdrIdx] = sanitized;
    }
    return origWriteHead(statusCode, ...rest);
  }) as typeof res.writeHead;
}

function startWss() {
  const srv = http.createServer({ maxHeaderSize: 65_536 }, (req, res) => {
    if (!safeParseUrl(req.url)) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Bad Request" }));
      return;
    }
    const reqPath = safeParseUrl(req.url)?.pathname ?? "";
    const pairedVoiceSync = (reqPath === "/api/models/speaker.onnx" || reqPath === "/api/voiceprint/owner-embedding")
      && verifyPairedPhoneHttpAuth(req.headers, reqPath);
    const publicPath = isPublicHttpAllowed(req.url, req.socket.remoteAddress, process.env, req.method || "GET") || pairedVoiceSync;
    if (!publicPath) {
      const decision = checkAccess({
        remoteAddress: req.socket.remoteAddress,
        origin: req.headers.origin || undefined,
        url: req.url,
        door: "http",
      });
      if (!decision.ok) {
        console.warn(`[门禁·HTTP] 拒绝请求 ${req.method} ${(req.url || "").split("?")[0]}：${decision.why}`);
        res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
        return;
      }
    }
    const reqOrigin = req.headers.origin;
    const safeOrigin = reqOrigin && allowedOrigin(reqOrigin) ? reqOrigin : null;
    if (safeOrigin) {
      res.setHeader("Access-Control-Allow-Origin", safeOrigin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Partita-Token");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    hardenHttpCors(req, res, publicPath);
    if (onHttpRequest) {
      Promise.resolve(onHttpRequest(req, res))
        .then((handled) => {
          if (!handled && !res.writableEnded) { res.statusCode = 404; res.end(); }
        })
        .catch(() => {
          if (!res.writableEnded) { res.statusCode = 500; res.end(); }
        });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  httpSrv = srv;
  wss = new WebSocketServer({
    server: srv,
    maxPayload: 32 * 1024 * 1024,
    verifyClient: (info, cb) => {
      if (!safeParseUrl(info.req.url)) {
        cb(false, 400, "Bad Request");
        return;
      }
      const d = checkAccess({ remoteAddress: info.req.socket.remoteAddress, origin: info.origin || undefined, url: info.req.url, door: "ws" });
      if (!d.ok) console.warn(`[门禁] 拒绝一个连接：${d.why}`);
      cb(d.ok, 403, "Forbidden");
    },
  });
  wss.on("connection", (socket, req) => {
    socket.on("error", () => {  });
    if (isLoopbackPath(req.url)) return onLoopback(socket);
    if (isPhonePath(req.url)) return onPhone(socket);
    desktopClients.add(socket);
    socket.on("close", () => desktopClients.delete(socket));
    if (isLoopback(req.socket.remoteAddress) && allowedOrigin(req.headers.origin)) localSockets.add(socket);
    onConnection(socket);
  });
  wss.on("error", (e: any) => {
    console.error("[大脑] WS 服务器出错：", e);
  });
  srv.on("listening", () => { wssRetries = 0; console.log(`[大脑] 已启动，等待前端连接：ws://localhost:${BRAIN_PORT_NOW}`); });
  srv.on("error", (e: any) => {
    if (e?.code === "EADDRINUSE") {
      try { wss.close(); } catch {  }
      try { srv.close(); } catch {  }
      wssRetries++;
      if (wssRetries >= 15) {
        console.error(`[大脑] 端口 ${BRAIN_PORT_NOW} 连续 ${wssRetries} 秒被占用——多半是已经有一个大脑在跑（启动脚本开了两份？）。本进程退出，避免两个大脑同时写存档。`);
        process.exit(1);
      }
      console.warn(`[大脑] 端口 ${BRAIN_PORT_NOW} 还被占用（上个进程没退干净？），1 秒后重试…（${wssRetries}/15）`);
      setTimeout(startWss, 1000);
    } else {
      console.error("[大脑] HTTP/WS 监听出错：", e);
    }
  });
  srv.listen(BRAIN_PORT_NOW);
}

export function send(socket: WebSocket, msg: ServerToClient) {
  try { if (sendTap && !sendTap(socket, msg)) return; } catch {  }
  if (socket.readyState !== WebSocket.OPEN) return;
  try { socket.send(JSON.stringify(msg)); } catch {  }
}

let sendTap: ((socket: WebSocket, msg: ServerToClient) => boolean) | null = null;
export function tapSend(fn: ((socket: WebSocket, msg: ServerToClient) => boolean) | null): void { sendTap = fn; }

export function broadcast(msg: ServerToClient) {
  for (const fn of broadcastTaps) {
    try { fn(msg); } catch {  }
  }
  if (!desktopClients.size) return;
  const raw = JSON.stringify(msg);
  for (const c of desktopClients) {
    if (c.readyState !== WebSocket.OPEN) continue;
    try { c.send(raw); } catch {  }
  }
}

const broadcastTaps = new Set<(msg: ServerToClient) => void>();
export function tapBroadcast(fn: ((msg: ServerToClient) => void) | null): () => void {
  if (!fn) {
    broadcastTaps.clear();
    return () => {  };
  }
  broadcastTaps.add(fn);
  return () => { broadcastTaps.delete(fn); };
}
export function broadcastExcept(msg: ServerToClient, skip: WebSocket | null | undefined) {
  if (!desktopClients.size) return;
  const raw = JSON.stringify(msg);
  for (const c of desktopClients) {
    if (c === skip || c.readyState !== WebSocket.OPEN) continue;
    try { c.send(raw); } catch {  }
  }
}
export function factsForClient() {
  return listFacts().map((f) => {
    const { vec: _vec, ...rest } = f as typeof f & { vec?: unknown };
    return rest;
  });
}
export function episodesForClient() {
  return listEpisodes().map((e) => {
    const { vec: _vec, ...rest } = e as typeof e & { vec?: unknown };
    return rest;
  });
}
export function broadcastMemory() { broadcast({ type: "memory_list", payload: { facts: factsForClient() } }); }
export function broadcastEpisodes() { broadcast({ type: "episode_list", payload: { episodes: episodesForClient() } }); }
export function broadcastRules() { broadcast({ type: "rule_list", payload: { rules: listRules() } }); }

export function startBrainWss(opts: {
  port: number;
  onConnection: (socket: WebSocket) => void;
  onLoopback: (socket: WebSocket) => void;
  onPhone: (socket: WebSocket) => void;
  onHttpRequest?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean | Promise<boolean>;
}): void {
  BRAIN_PORT_NOW = opts.port;
  onConnection = opts.onConnection;
  onLoopback = opts.onLoopback;
  onPhone = opts.onPhone;
  onHttpRequest = opts.onHttpRequest ?? null;
  startWss();
}

export type ClientMsg<T extends ClientToServer["type"]> = Extract<ClientToServer, { type: T }>;
