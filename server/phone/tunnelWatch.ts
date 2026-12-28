import dns from "node:dns/promises";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { isServerlessMode } from "../system/deploymentMode";
import { relayConf } from "./pairing";

export interface TunnelAlert {
  id: string;
  at: number;
  kind: "dns_ip_changed" | "relay_url_changed" | "relay_auth_error" | "relay_sustained_offline" | "relay_recovered";
  message: string;
}

export interface TunnelSnapshot {
  relayUrl: string;
  host: string;
  resolvedIps: string[];
  relayState: string;
  offlineSince: number;
  lastCheckedAt: number;
  lastChangedAt: number;
  recentAlerts: TunnelAlert[];
}

export interface TunnelChangeEval {
  changed: boolean;
  alerts: TunnelAlert[];
  next: TunnelSnapshot;
}

const SUSTAINED_OFFLINE_MS = 3 * 60_000;
let fileOverride: string | null = null;
let memState: TunnelSnapshot | null = null;
let alertHook: ((alert: TunnelAlert) => void) | null = null;

export function _resetTunnelWatchForTest(p: string | null = null): void {
  fileOverride = p;
  memState = null;
  alertHook = null;
}

export function setTunnelAlertHook(fn: ((alert: TunnelAlert) => void) | null): void {
  alertHook = fn;
}

function storePath(): string {
  return fileOverride ?? dataPath("tunnel-watch.json");
}

function emptySnapshot(): TunnelSnapshot {
  return {
    relayUrl: "",
    host: "",
    resolvedIps: [],
    relayState: "off",
    offlineSince: 0,
    lastCheckedAt: 0,
    lastChangedAt: 0,
    recentAlerts: [],
  };
}

function loadState(): TunnelSnapshot {
  if (memState) return memState;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<TunnelSnapshot>;
    memState = {
      relayUrl: String(raw.relayUrl || ""),
      host: String(raw.host || ""),
      resolvedIps: Array.isArray(raw.resolvedIps) ? raw.resolvedIps.map(String) : [],
      relayState: String(raw.relayState || "off"),
      offlineSince: Number(raw.offlineSince) || 0,
      lastCheckedAt: Number(raw.lastCheckedAt) || 0,
      lastChangedAt: Number(raw.lastChangedAt) || 0,
      recentAlerts: Array.isArray(raw.recentAlerts) ? raw.recentAlerts.slice(-15) : [],
    };
    return memState;
  } catch {
    memState = emptySnapshot();
    return memState;
  }
}

function saveState(st: TunnelSnapshot): void {
  memState = st;
  try {
    const p = storePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(st, null, 2), "utf8");
  } catch {  }
}

export function parseRelayHost(url: string): string {
  try {
    return new URL(url).hostname.trim().toLowerCase();
  } catch {
    return "";
  }
}

export function evaluateTunnelChange(
  prev: TunnelSnapshot,
  curr: { relayUrl: string; resolvedIps?: readonly string[]; relayState?: string },
  now = Date.now(),
): TunnelChangeEval {
  const relayUrl = String(curr.relayUrl || "").trim();
  const host = parseRelayHost(relayUrl);
  const resolvedIps = curr.resolvedIps
    ? [...new Set(curr.resolvedIps.map((x) => x.trim()).filter(Boolean))].sort()
    : [...prev.resolvedIps];
  const relayState = curr.relayState ?? prev.relayState;
  const alerts: TunnelAlert[] = [];

  if (prev.relayUrl && relayUrl && prev.relayUrl !== relayUrl) {
    alerts.push({
      id: `tunnel-url:${now}`,
      at: now,
      kind: "relay_url_changed",
      message: `🌐 公网中转地址已变更（${parseRelayHost(prev.relayUrl) || prev.relayUrl} → ${host || relayUrl}），请核对手机端配对连接`,
    });
  }

  if (
    prev.host
    && host === prev.host
    && prev.resolvedIps.length > 0
    && resolvedIps.length > 0
    && prev.resolvedIps.join(",") !== resolvedIps.join(",")
  ) {
    alerts.push({
      id: `tunnel-ip:${now}`,
      at: now,
      kind: "dns_ip_changed",
      message: `🌐 中转节点「${host}」解析 IP 发生变化（${prev.resolvedIps[0]} → ${resolvedIps[0]}），如手机连不上请确认隧道/证书是否同步更新`,
    });
  }

  if ((relayState === "bad-pin" || relayState === "denied") && prev.relayState !== relayState) {
    const why = relayState === "bad-pin" ? "证书指纹与本地钉死值不匹配" : "中转认证口令被拒绝";
    alerts.push({
      id: `tunnel-auth:${relayState}:${now}`,
      at: now,
      kind: "relay_auth_error",
      message: `⚠️ 公网中转连接异常：${why}，手机远程通道暂不可用`,
    });
  }

  let offlineSince = prev.offlineSince;
  if (relayState === "offline") {
    if (!offlineSince) offlineSince = now;
    const alreadyAlerted = prev.recentAlerts.some((a) => a.kind === "relay_sustained_offline" && a.at >= offlineSince);
    if (!alreadyAlerted && now - offlineSince >= SUSTAINED_OFFLINE_MS) {
      alerts.push({
        id: `tunnel-offline:${now}`,
        at: now,
        kind: "relay_sustained_offline",
        message: "⚠️ 公网中转已连续断开超过 3 分钟，请检查中转服务器或隧道进程是否掉线",
      });
    }
  } else if (relayState === "online") {
    if (prev.offlineSince > 0 && now - prev.offlineSince >= SUSTAINED_OFFLINE_MS) {
      alerts.push({
        id: `tunnel-recovered:${now}`,
        at: now,
        kind: "relay_recovered",
        message: "✅ 公网中转隧道已恢复在线，手机远程同步继续工作",
      });
    }
    offlineSince = 0;
  }

  const next: TunnelSnapshot = {
    relayUrl,
    host,
    resolvedIps,
    relayState,
    offlineSince,
    lastCheckedAt: now,
    lastChangedAt: alerts.length ? now : prev.lastChangedAt,
    recentAlerts: [...prev.recentAlerts, ...alerts].slice(-15),
  };

  return { changed: alerts.length > 0, alerts, next };
}

export function noteRelayStateForTunnelWatch(relayState: string, now = Date.now()): TunnelAlert[] {
  if (isServerlessMode()) return [];
  const conf = relayConf();
  const prev = loadState();
  const ev = evaluateTunnelChange(prev, { relayUrl: conf?.url ?? prev.relayUrl, relayState }, now);
  saveState(ev.next);
  for (const a of ev.alerts) {
    try { alertHook?.(a); } catch {  }
  }
  return ev.alerts;
}

export async function checkRelayTunnelNow(
  deps: {
    resolveFn?: (host: string) => Promise<string[]>;
    now?: number;
    relayUrlOverride?: string;
    relayStateOverride?: string;
  } = {},
): Promise<TunnelChangeEval | null> {
  if (!deps.relayUrlOverride && (isServerlessMode() || privacyOn())) return null;
  const now = deps.now ?? Date.now();
  const conf = deps.relayUrlOverride ? { url: deps.relayUrlOverride } : relayConf();
  if (!conf?.url) return null;
  const host = parseRelayHost(conf.url);
  if (!host) return null;

  let ips: string[] = [];
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    ips = [host];
  } else {
    try {
      if (deps.resolveFn) {
        ips = await deps.resolveFn(host);
      } else {
        const res = await dns.lookup(host, { all: true });
        ips = res.map((x) => x.address);
      }
    } catch {
      ips = [];
    }
  }

  const prev = loadState();
  const ev = evaluateTunnelChange(
    prev,
    {
      relayUrl: conf.url,
      ...(ips.length ? { resolvedIps: ips } : {}),
      ...(deps.relayStateOverride ? { relayState: deps.relayStateOverride } : {}),
    },
    now,
  );
  saveState(ev.next);
  for (const a of ev.alerts) {
    try { alertHook?.(a); } catch {  }
  }
  return ev;
}

export function getTunnelWatchStatus(): TunnelSnapshot {
  return loadState();
}

export function handleTunnelWatchHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = (req.url ?? "").split("?")[0];
  if (req.method === "GET" && url === "/api/relay/tunnel-status") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ ok: true, serverless: isServerlessMode(), status: getTunnelWatchStatus() }));
    return true;
  }
  return false;
}
