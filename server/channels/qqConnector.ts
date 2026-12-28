import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import WebSocket from "ws";
import { allowedOrigin, checkAccess, isLoopback } from "../access";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { appWallToMs } from "../timezone";
import {
  type IngestDeps,
  type IngestResult,
  ingestMessages,
  registerChannel,
} from "./ingest";
import {
  type MessageAttachment,
  type MessageEnvelope,
  type MessageKind,
  normalizeEnvelope,
} from "./protocol";

export type QqConnectMode = "notify_only" | "onebot";
export type QqGroupWatchMode = "selected" | "all";

export interface QqWatchedGroup {
  id: string;
  name: string;
  memberCount?: number;
  enabled: boolean;
}

export interface QqRecentConversation {
  key: string;
  name: string;
  type: "dm" | "group";
  via: "onebot" | "notify_bridge" | "import";
  lastAt: number;
  count: number;
}

export interface QqConnectorConfig {
  enabled: boolean;
  mode: QqConnectMode;
  localOnly: boolean;
  notifyBridgeEnabled: boolean;
  onebotHttpUrl: string;
  onebotWsUrl: string;
  onebotToken: string;
  watchPrivateChats: boolean;
  groupMode: QqGroupWatchMode;
  groups: QqWatchedGroup[];
  notifyAllowGroups: string[];
  notifyBlockKeywords: string[];
  selfUin?: string;
  selfNickname?: string;
}

export interface QqConnectorStats {
  totalMessages: number;
  onebotMessages: number;
  notifyMessages: number;
  importedMessages: number;
  lastMessageAt: number | null;
  lastSyncAt: number | null;
  lastError: string;
  wsState: "disabled" | "idle" | "connecting" | "connected" | "error";
  recentConversations: QqRecentConversation[];
}

export interface QqStatusView {
  config: Omit<QqConnectorConfig, "onebotToken"> & { hasOnebotToken: boolean };
  stats: QqConnectorStats;
  webhookEndpoint: string;
  inboxFile: string;
  privacyBlocking: boolean;
}

const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RECENT_CONVS = 30;
const WS_RETRY_BASE_MS = 5_000;
const WS_RETRY_MAX_MS = 60_000;

let configCache: QqConnectorConfig | null = null;
let configFileOverride: string | null = null;
let wsClient: WebSocket | null = null;
let wsRetryTimer: ReturnType<typeof setTimeout> | null = null;
let wsRetryAttempt = 0;
let connectorStopped = true;

const stats: QqConnectorStats = {
  totalMessages: 0,
  onebotMessages: 0,
  notifyMessages: 0,
  importedMessages: 0,
  lastMessageAt: null,
  lastSyncAt: null,
  lastError: "",
  wsState: "disabled",
  recentConversations: [],
};

function defaultConfig(): QqConnectorConfig {
  return {
    enabled: true,
    mode: "notify_only",
    localOnly: false,
    notifyBridgeEnabled: true,
    onebotHttpUrl: "http://127.0.0.1:3000",
    onebotWsUrl: "",
    onebotToken: "",
    watchPrivateChats: true,
    groupMode: "selected",
    groups: [],
    notifyAllowGroups: [],
    notifyBlockKeywords: ["QQ邮箱提醒", "QQ空间", "腾讯新闻", "QQ看点", "QQ安全中心"],
  };
}

function configPath(): string {
  return configFileOverride ?? dataPath("qq-connector.json");
}

function safeWriteJson(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  const text = JSON.stringify(payload, null, 2);
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try { fs.rmSync(tmp, { force: true }); } catch {  }
  }
}

export function loadQqConfig(): QqConnectorConfig {
  if (configCache) return configCache;
  const def = defaultConfig();
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8")) as Partial<QqConnectorConfig>;
    configCache = {
      enabled: raw.enabled !== false,
      mode: raw.mode === "onebot" ? "onebot" : "notify_only",
      localOnly: raw.localOnly === true,
      notifyBridgeEnabled: raw.notifyBridgeEnabled !== false,
      onebotHttpUrl: typeof raw.onebotHttpUrl === "string" && raw.onebotHttpUrl.trim()
        ? raw.onebotHttpUrl.trim()
        : def.onebotHttpUrl,
      onebotWsUrl: typeof raw.onebotWsUrl === "string" ? raw.onebotWsUrl.trim() : "",
      onebotToken: typeof raw.onebotToken === "string" ? raw.onebotToken.trim() : "",
      watchPrivateChats: raw.watchPrivateChats !== false,
      groupMode: raw.groupMode === "all" ? "all" : "selected",
      groups: Array.isArray(raw.groups)
        ? raw.groups
            .filter((g): g is QqWatchedGroup => Boolean(g && typeof g.id === "string" && g.id.trim()))
            .map((g) => ({
              id: String(g.id).trim(),
              name: String(g.name || g.id).trim().slice(0, 48),
              ...(typeof g.memberCount === "number" ? { memberCount: g.memberCount } : {}),
              enabled: g.enabled === true,
            }))
        : [],
      notifyAllowGroups: Array.isArray(raw.notifyAllowGroups)
        ? raw.notifyAllowGroups.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 80)
        : [],
      notifyBlockKeywords: Array.isArray(raw.notifyBlockKeywords)
        ? raw.notifyBlockKeywords.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 80)
        : def.notifyBlockKeywords,
      ...(typeof raw.selfUin === "string" && raw.selfUin.trim() ? { selfUin: raw.selfUin.trim() } : {}),
      ...(typeof raw.selfNickname === "string" && raw.selfNickname.trim() ? { selfNickname: raw.selfNickname.trim() } : {}),
    };
  } catch {
    configCache = def;
  }
  return configCache;
}

function saveQqConfig(): void {
  if (!configCache) return;
  try {
    safeWriteJson(configPath(), configCache);
  } catch (e) {
    console.warn("[QQ接入] 保存配置失败：", e instanceof Error ? e.message : e);
  }
}

export function isSafeLocalEndpoint(rawUrl: string, allowedProtocols: readonly string[] = ["http:", "https:", "ws:", "wss:"]): boolean {
  const s = String(rawUrl || "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (!allowedProtocols.includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

function recordRecentConversation(
  env: Pick<MessageEnvelope, "conversationId" | "conversationName" | "conversationType" | "sentAt">,
  via: QqRecentConversation["via"],
): void {
  const type = env.conversationType === "group" || env.conversationType === "channel" ? "group" : "dm";
  const key = `${type}:${env.conversationId}`;
  const hit = stats.recentConversations.find((c) => c.key === key);
  if (hit) {
    hit.name = env.conversationName || hit.name;
    hit.lastAt = Math.max(hit.lastAt, env.sentAt);
    hit.count += 1;
    hit.via = via;
  } else {
    stats.recentConversations.unshift({
      key,
      name: env.conversationName,
      type,
      via,
      lastAt: env.sentAt,
      count: 1,
    });
  }
  stats.recentConversations.sort((a, b) => b.lastAt - a.lastAt);
  if (stats.recentConversations.length > MAX_RECENT_CONVS) {
    stats.recentConversations.length = MAX_RECENT_CONVS;
  }
}

export function shouldAcceptQqEnvelope(
  env: Pick<MessageEnvelope, "conversationId" | "conversationName" | "conversationType">,
  cfg: QqConnectorConfig,
  via: "onebot" | "notify_bridge" | "import",
): boolean {
  if (!cfg.enabled && via !== "import") return false;
  if (via === "notify_bridge" && !cfg.notifyBridgeEnabled) return false;
  const nameLower = env.conversationName.toLowerCase();
  if (via === "notify_bridge" && cfg.notifyBlockKeywords.some((kw) => kw && nameLower.includes(kw.toLowerCase()))) {
    return false;
  }
  if (env.conversationType === "self_transfer") return true;
  if (env.conversationType === "dm") {
    return via === "import" ? true : cfg.watchPrivateChats;
  }
  if (via === "import") return true;
  if (via === "notify_bridge") {
    if (!cfg.notifyAllowGroups.length) return true;
    return cfg.notifyAllowGroups.some((kw) => kw && nameLower.includes(kw.toLowerCase()));
  }
  if (cfg.groupMode === "all") return true;
  const grpId = env.conversationId.replace(/^grp[:_]/, "");
  return cfg.groups.some((g) => g.enabled && (g.id === grpId || g.name === env.conversationName));
}

function unescapeCq(s: string): string {
  return String(s || "")
    .replace(/&#91;/g, "[")
    .replace(/&#93;/g, "]")
    .replace(/&#44;/g, ",")
    .replace(/&amp;/g, "&");
}

function parseCqParams(paramStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of paramStr.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    out[part.slice(0, eq).trim()] = unescapeCq(part.slice(eq + 1).trim());
  }
  return out;
}

export function onebotSegmentsToMessage(
  rawMessage: unknown,
  fallbackRaw = "",
): { text: string; quoteText?: string; attachment?: MessageAttachment; kind: MessageKind } {
  const textParts: string[] = [];
  let quoteText = "";
  let attachment: MessageAttachment | undefined;
  let kind: MessageKind = "text";

  const handleSeg = (type: string, data: Record<string, unknown>) => {
    const t = type.toLowerCase();
    if (t === "text") {
      const s = String(data.text ?? "");
      if (s) textParts.push(s);
      return;
    }
    if (t === "at") {
      const qq = String(data.qq ?? "").trim();
      const name = String(data.name ?? "").trim();
      if (qq === "all") textParts.push("@所有人 ");
      else if (name) textParts.push(`@${name} `);
      else if (qq) textParts.push(`@${qq} `);
      return;
    }
    if (t === "reply") {
      const preview = String(data.text ?? data.summary ?? "").trim();
      quoteText = preview || `引用消息#${String(data.id ?? "").trim()}`;
      kind = "quote";
      return;
    }
    if (t === "file") {
      const name = String(data.name ?? data.file ?? "QQ文件").trim();
      attachment = { name, kind: "file" };
      kind = "file";
      return;
    }
    if (t === "image") {
      const summary = String(data.summary ?? "").trim();
      const name = String(data.file ?? "图片").trim();
      if (!attachment) {
        attachment = { name: summary || name || "图片", kind: "image" };
      }
      if (!textParts.length) kind = "image";
      return;
    }
    if (t === "record") {
      const name = String(data.file ?? "语音").trim();
      if (!attachment) attachment = { name, kind: "audio" };
      if (!textParts.length) kind = "audio";
      return;
    }
    if (t === "video") {
      textParts.push("[视频]");
      return;
    }
    if (t === "forward") {
      textParts.push("[合并转发聊天记录]");
      return;
    }
    if (t === "json") {
      const rawJson = String(data.data ?? "");
      try {
        const parsed = JSON.parse(rawJson) as { prompt?: string; meta?: { detail_1?: { desc?: string; title?: string }; news?: { title?: string; desc?: string } } };
        const cardTitle = parsed.meta?.detail_1?.title || parsed.meta?.news?.title || "";
        const cardDesc = parsed.meta?.detail_1?.desc || parsed.meta?.news?.desc || parsed.prompt || "";
        const label = [cardTitle, cardDesc].filter(Boolean).join("：").trim();
        if (label) textParts.push(`[卡片] ${label.slice(0, 140)}`);
      } catch {
        textParts.push("[分享卡片]");
      }
    }
  };

  if (Array.isArray(rawMessage)) {
    for (const seg of rawMessage) {
      if (!seg || typeof seg !== "object") continue;
      const o = seg as { type?: unknown; data?: unknown };
      handleSeg(String(o.type ?? ""), (o.data && typeof o.data === "object" ? o.data : {}) as Record<string, unknown>);
    }
  } else {
    const str = typeof rawMessage === "string" && rawMessage.trim() ? rawMessage : String(fallbackRaw || "");
    const re = /\[CQ:([a-z0-9_-]+)(?:,([^\]]*))?\]/gi;
    let lastIdx = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(str)) !== null) {
      if (m.index > lastIdx) {
        textParts.push(unescapeCq(str.slice(lastIdx, m.index)));
      }
      handleSeg(m[1], m[2] ? parseCqParams(m[2]) : {});
      lastIdx = re.lastIndex;
    }
    if (lastIdx < str.length) {
      textParts.push(unescapeCq(str.slice(lastIdx)));
    }
  }

  const text = textParts.join("").replace(/\s+/g, " ").trim();
  return {
    text,
    ...(quoteText ? { quoteText } : {}),
    ...(attachment ? { attachment } : {}),
    kind,
  };
}

export function convertOneBotEventToEnvelope(
  rawEvent: unknown,
  opts: { selfUin?: string; groupNameMap?: ReadonlyMap<string, string>; localOnly?: boolean } = {},
): MessageEnvelope | null {
  if (!rawEvent || typeof rawEvent !== "object") return null;
  const ev = rawEvent as Record<string, unknown>;
  const postType = String(ev.post_type ?? "").trim();
  const selfId = String(ev.self_id ?? opts.selfUin ?? "").trim();
  const tsRaw = Number(ev.time ?? 0);
  const sentAt = Number.isFinite(tsRaw) && tsRaw > 0 ? (tsRaw > 1e12 ? tsRaw : tsRaw * 1000) : Date.now();

  if (postType === "notice") {
    const noticeType = String(ev.notice_type ?? "").trim();
    if (noticeType === "group_upload" && ev.file && typeof ev.file === "object") {
      const fileObj = ev.file as Record<string, unknown>;
      const fileName = String(fileObj.name ?? "").trim();
      const groupId = String(ev.group_id ?? "").trim();
      const userId = String(ev.user_id ?? "").trim();
      if (!fileName || !groupId) return null;
      const groupName = String(ev.group_name ?? opts.groupNameMap?.get(groupId) ?? `QQ群${groupId}`).trim();
      const isSelf = Boolean(selfId && userId && selfId === userId);
      return normalizeEnvelope({
        id: `ob:gfile:${groupId}:${String(fileObj.id ?? fileName)}:${Math.floor(sentAt / 1000)}`,
        platform: "qq",
        platformLabel: "QQ",
        conversationId: `grp:${groupId}`,
        conversationName: groupName,
        conversationType: "group",
        sender: { id: userId, name: isSelf ? "我" : `成员${userId.slice(-4)}`, isSelf },
        sentAt,
        kind: "file",
        text: "",
        attachment: { name: fileName, kind: "file" },
        ...(opts.localOnly ? { localOnly: true } : {}),
      });
    }
    return null;
  }

  if (postType !== "message" && postType !== "message_sent") return null;
  const msgType = String(ev.message_type ?? "").trim();
  if (msgType !== "private" && msgType !== "group") return null;

  const senderObj = (ev.sender && typeof ev.sender === "object" ? ev.sender : {}) as Record<string, unknown>;
  const userId = String(ev.user_id ?? senderObj.user_id ?? "").trim();
  const isSelf = postType === "message_sent" || Boolean(selfId && userId && selfId === userId);
  const senderName = String(senderObj.card || senderObj.nickname || (isSelf ? "我" : userId || "QQ好友")).trim();

  const parsed = onebotSegmentsToMessage(ev.message, String(ev.raw_message ?? ""));
  if (!parsed.text && !parsed.attachment) return null;

  const msgId = ev.message_id !== undefined && ev.message_id !== null ? `ob:${String(ev.message_id)}` : undefined;

  if (msgType === "group") {
    const groupId = String(ev.group_id ?? "").trim();
    if (!groupId) return null;
    const groupName = String(ev.group_name ?? opts.groupNameMap?.get(groupId) ?? `QQ群${groupId}`).trim();
    return normalizeEnvelope({
      ...(msgId ? { id: msgId } : {}),
      platform: "qq",
      platformLabel: "QQ",
      conversationId: `grp:${groupId}`,
      conversationName: groupName,
      conversationType: "group",
      sender: { id: userId, name: senderName, isSelf },
      sentAt,
      kind: parsed.kind,
      text: parsed.text,
      ...(parsed.quoteText ? { quoteText: parsed.quoteText } : {}),
      ...(parsed.attachment ? { attachment: parsed.attachment } : {}),
      ...(opts.localOnly ? { localOnly: true } : {}),
    });
  }

  const targetId = String(ev.target_id ?? (isSelf ? ev.peer_id ?? ev.user_id : userId)).trim() || userId;
  if (!targetId) return null;
  const peerName = isSelf
    ? String(ev.target_name || ev.peer_name || `QQ好友${targetId}`).trim()
    : senderName;
  const isSelfTransfer = Boolean(selfId && targetId === selfId) || /^(?:我的电脑|文件助手|我的Android手机|我的iPhone)$/i.test(peerName);
  return normalizeEnvelope({
    ...(msgId ? { id: msgId } : {}),
    platform: "qq",
    platformLabel: "QQ",
    conversationId: `dm:${targetId}`,
    conversationName: isSelfTransfer ? "我的电脑" : peerName,
    conversationType: isSelfTransfer ? "self_transfer" : "dm",
    sender: { id: userId, name: senderName, isSelf },
    sentAt,
    kind: parsed.kind,
    text: parsed.text,
    ...(parsed.quoteText ? { quoteText: parsed.quoteText } : {}),
    ...(parsed.attachment ? { attachment: parsed.attachment } : {}),
    ...(opts.localOnly ? { localOnly: true } : {}),
  });
}

export function parseQqTxtExport(
  rawText: string,
  opts: { selfNames?: readonly string[]; defaultConversationName?: string; isGroupHint?: boolean; localOnly?: boolean } = {},
): MessageEnvelope[] {
  const text = String(rawText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) return [];
  const selfNameSet = new Set(
    (opts.selfNames ?? [])
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  selfNameSet.add("我");

  let groupCategory = "";
  let convName = String(opts.defaultConversationName ?? "").trim();
  let convType: "dm" | "group" = opts.isGroupHint ? "group" : "dm";

  const MSG_HEADER_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(.+?)(?:[（(]([^）)\s]{3,32})[）)]|<([^>\s]{3,40})>)?\s*$/;
  const out: MessageEnvelope[] = [];
  let cur: {
    sentAt: number;
    senderName: string;
    senderId: string;
    lines: string[];
    convName: string;
    convType: "dm" | "group";
  } | null = null;

  const flush = () => {
    if (!cur) return;
    const body = cur.lines.join("\n").trim();
    const targetConv = cur.convName || cur.senderName || "QQ会话";
    cur = null;
    if (!body) return;
    const senderLower = curSenderName.toLowerCase();
    const isSelf = selfNameSet.has(senderLower) || (Boolean(curSenderId) && selfNameSet.has(curSenderId.toLowerCase()));
    const env = normalizeEnvelope({
      platform: "qq",
      platformLabel: "QQ",
      conversationId: `${curConvType === "group" ? "grp" : "dm"}:${targetConv}`,
      conversationName: targetConv,
      conversationType: curConvType,
      sender: { ...(curSenderId ? { id: curSenderId } : {}), name: curSenderName, isSelf },
      sentAt: curSentAt,
      text: body,
      ...(opts.localOnly ? { localOnly: true } : {}),
    });
    if (env) out.push(env);
  };

  let curSenderName = "";
  let curSenderId = "";
  let curSentAt = 0;
  let curConvType: "dm" | "group" = convType;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (/^={10,}$/.test(trimmed)) continue;

    const grpM = /^消息分组[：:]\s*(.+)$/.exec(trimmed);
    if (grpM) {
      if (cur) {
        curSenderName = cur.senderName;
        curSenderId = cur.senderId;
        curSentAt = cur.sentAt;
        curConvType = cur.convType;
        flush();
      }
      groupCategory = grpM[1].trim();
      convType = /群|讨论组|频道/.test(groupCategory) ? "group" : (opts.isGroupHint ? "group" : "dm");
      continue;
    }

    const objM = /^消息对象[：:]\s*(.+)$/.exec(trimmed);
    if (objM) {
      if (cur) {
        curSenderName = cur.senderName;
        curSenderId = cur.senderId;
        curSentAt = cur.sentAt;
        curConvType = cur.convType;
        flush();
      }
      convName = objM[1].trim();
      if (/群/.test(convName) && !/好友/.test(groupCategory)) convType = "group";
      continue;
    }

    const headM = MSG_HEADER_RE.exec(trimmed);
    if (headM) {
      if (cur) {
        curSenderName = cur.senderName;
        curSenderId = cur.senderId;
        curSentAt = cur.sentAt;
        curConvType = cur.convType;
        flush();
      }
      const sentAt = appWallToMs(
        Number(headM[1]),
        Number(headM[2]),
        Number(headM[3]),
        Number(headM[4]),
        Number(headM[5]),
        Number(headM[6] || "0"),
      );
      const sName = headM[7].trim();
      const sId = String(headM[8] || headM[9] || "").trim();
      cur = {
        sentAt,
        senderName: sName,
        senderId: sId,
        lines: [],
        convName: convName || sName,
        convType,
      };
      continue;
    }

    if (cur) {
      if (trimmed) cur.lines.push(trimmed);
    }
  }
  if (cur) {
    curSenderName = cur.senderName;
    curSenderId = cur.senderId;
    curSentAt = cur.sentAt;
    curConvType = cur.convType;
    flush();
  }
  return out;
}

function commitQqEnvelopes(
  envelopes: readonly MessageEnvelope[],
  via: "onebot" | "notify_bridge" | "import",
  deps?: IngestDeps,
): IngestResult {
  const cfg = loadQqConfig();
  const acceptedList = envelopes
    .filter((env) => shouldAcceptQqEnvelope(env, cfg, via))
    .map((env) => (cfg.localOnly ? { ...env, localOnly: true } : env));
  if (!acceptedList.length) {
    return { accepted: 0, deduped: 0, skipped: envelopes.length, conversations: 0, localOnlyCount: 0 };
  }
  const acquireMode = via === "notify_bridge" ? "notify_bridge" : via === "import" ? "jsonl_drop" : "api";
  const res = ingestMessages(acceptedList, {
    acquireMode,
    defaultLocalOnly: cfg.localOnly,
    deps,
  });
  if (res.accepted > 0) {
    stats.totalMessages += res.accepted;
    if (via === "onebot") stats.onebotMessages += res.accepted;
    else if (via === "notify_bridge") stats.notifyMessages += res.accepted;
    else stats.importedMessages += res.accepted;
    stats.lastMessageAt = Math.max(stats.lastMessageAt ?? 0, ...acceptedList.map((e) => e.sentAt));
    for (const env of acceptedList) recordRecentConversation(env, via);
  }
  return res;
}

export function ingestQqNotificationEnvelope(rawEnvelope: Record<string, unknown>, deps?: IngestDeps): IngestResult {
  const env = normalizeEnvelope(rawEnvelope);
  if (!env) return { accepted: 0, deduped: 0, skipped: 1, conversations: 0, localOnlyCount: 0 };
  return commitQqEnvelopes([env], "notify_bridge", deps);
}

export function ingestOneBotEvents(events: readonly unknown[], deps?: IngestDeps): IngestResult {
  const cfg = loadQqConfig();
  const groupNameMap = new Map(cfg.groups.map((g) => [g.id, g.name]));
  const envelopes: MessageEnvelope[] = [];
  for (const ev of events) {
    const env = convertOneBotEventToEnvelope(ev, {
      selfUin: cfg.selfUin,
      groupNameMap,
      localOnly: cfg.localOnly,
    });
    if (env) envelopes.push(env);
  }
  return commitQqEnvelopes(envelopes, "onebot", deps);
}

type OneBotFetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const ALLOWED_ONEBOT_READ_ACTIONS = new Set([
  "get_login_info",
  "get_group_list",
  "get_group_msg_history",
  "get_friend_list",
]);

async function callOneBotReadApi(
  cfg: QqConnectorConfig,
  action: string,
  params: Record<string, unknown> = {},
  fetchFn: OneBotFetch = fetch as unknown as OneBotFetch,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  if (!ALLOWED_ONEBOT_READ_ACTIONS.has(action)) {
    return { ok: false, error: `拒绝调用非只读接口：${action}` };
  }
  const base = cfg.onebotHttpUrl.replace(/\/+$/, "");
  if (!isSafeLocalEndpoint(base, ["http:", "https:"])) {
    return { ok: false, error: "OneBot HTTP 地址仅限本机回环或局域网私有地址（如 http://127.0.0.1:3000）" };
  }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.onebotToken) headers.Authorization = `Bearer ${cfg.onebotToken}`;
  try {
    const res = await fetchFn(`${base}/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `OneBot HTTP ${res.status}` };
    const j = (await res.json()) as { status?: string; retcode?: number; data?: unknown; message?: string; wording?: string };
    if (j.status === "failed" || (typeof j.retcode === "number" && j.retcode !== 0)) {
      return { ok: false, error: j.wording || j.message || `OneBot retcode=${j.retcode}` };
    }
    return { ok: true, data: j.data };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "连接 OneBot 失败" };
  }
}

export async function testOneBotConnection(fetchFn?: OneBotFetch): Promise<{
  ok: boolean;
  selfUin?: string;
  selfNickname?: string;
  groupCount: number;
  error?: string;
}> {
  const cfg = loadQqConfig();
  const infoRes = await callOneBotReadApi(cfg, "get_login_info", {}, fetchFn);
  if (!infoRes.ok) {
    stats.lastError = infoRes.error || "连接失败";
    return { ok: false, groupCount: cfg.groups.length, error: stats.lastError };
  }
  const info = (infoRes.data && typeof infoRes.data === "object" ? infoRes.data : {}) as Record<string, unknown>;
  if (info.user_id !== undefined) cfg.selfUin = String(info.user_id);
  if (typeof info.nickname === "string" && info.nickname.trim()) cfg.selfNickname = info.nickname.trim();

  const grpRes = await callOneBotReadApi(cfg, "get_group_list", {}, fetchFn);
  if (grpRes.ok && Array.isArray(grpRes.data)) {
    const prevEnabled = new Map(cfg.groups.map((g) => [g.id, g.enabled]));
    const nextGroups: QqWatchedGroup[] = [];
    for (const item of grpRes.data) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const id = String(o.group_id ?? "").trim();
      if (!id) continue;
      nextGroups.push({
        id,
        name: String(o.group_name || `QQ群${id}`).trim().slice(0, 48),
        ...(typeof o.member_count === "number" ? { memberCount: o.member_count } : {}),
        enabled: prevEnabled.get(id) === true,
      });
    }
    cfg.groups = nextGroups.slice(0, 300);
  }

  stats.lastError = "";
  saveQqConfig();
  return {
    ok: true,
    selfUin: cfg.selfUin,
    selfNickname: cfg.selfNickname,
    groupCount: cfg.groups.length,
  };
}

export async function pullOneBotHistoryNow(opts: { count?: number; fetchFn?: OneBotFetch; deps?: IngestDeps } = {}): Promise<{
  ok: boolean;
  groupsPolled: number;
  accepted: number;
  deduped: number;
  errors: string[];
}> {
  const cfg = loadQqConfig();
  if (privacyOn()) return { ok: false, groupsPolled: 0, accepted: 0, deduped: 0, errors: ["隐私模式开启中，已暂停同步"] };
  const targets = cfg.groupMode === "all"
    ? cfg.groups.slice(0, 20)
    : cfg.groups.filter((g) => g.enabled).slice(0, 20);
  if (!targets.length) {
    return { ok: true, groupsPolled: 0, accepted: 0, deduped: 0, errors: ["尚未勾选需要同步的 QQ 群（先点「测试连接并拉取群列表」后勾选）"] };
  }

  const count = Math.max(5, Math.min(50, Math.round(Number(opts.count) || 25)));
  let accepted = 0;
  let deduped = 0;
  let groupsPolled = 0;
  const errors: string[] = [];

  for (const g of targets) {
    const r = await callOneBotReadApi(cfg, "get_group_msg_history", { group_id: Number(g.id) || g.id, count }, opts.fetchFn);
    if (!r.ok) {
      errors.push(`${g.name}: ${r.error}`);
      continue;
    }
    groupsPolled++;
    const data = (r.data && typeof r.data === "object" ? r.data : {}) as { messages?: unknown[] };
    const msgs = Array.isArray(data.messages) ? data.messages : Array.isArray(r.data) ? r.data : [];
    const normalizedEvents = msgs.map((m) => {
      if (!m || typeof m !== "object") return m;
      const o = m as Record<string, unknown>;
      return {
        post_type: "message",
        message_type: "group",
        group_id: g.id,
        group_name: g.name,
        ...o,
      };
    });
    const res = ingestOneBotEvents(normalizedEvents, opts.deps);
    accepted += res.accepted;
    deduped += res.deduped;
  }

  stats.lastSyncAt = Date.now();
  stats.lastError = errors[0] ?? "";
  return { ok: errors.length === 0 || groupsPolled > 0, groupsPolled, accepted, deduped, errors };
}

function clearWsRetry(): void {
  if (wsRetryTimer) {
    clearTimeout(wsRetryTimer);
    wsRetryTimer = null;
  }
}

export function disconnectOneBotWs(): void {
  clearWsRetry();
  if (wsClient) {
    const cur = wsClient;
    wsClient = null;
    try { cur.removeAllListeners(); } catch {  }
    try { cur.close(); } catch {  }
  }
  stats.wsState = "idle";
}

function scheduleWsReconnect(): void {
  if (connectorStopped) return;
  const cfg = loadQqConfig();
  if (!cfg.enabled || cfg.mode !== "onebot" || !cfg.onebotWsUrl || privacyOn()) return;
  clearWsRetry();
  const delay = Math.min(WS_RETRY_MAX_MS, WS_RETRY_BASE_MS * Math.pow(2, Math.min(4, wsRetryAttempt)));
  wsRetryAttempt++;
  wsRetryTimer = setTimeout(() => {
    wsRetryTimer = null;
    connectOneBotWs();
  }, delay);
  wsRetryTimer.unref?.();
}

export function connectOneBotWs(): void {
  if (connectorStopped) return;
  const cfg = loadQqConfig();
  if (!cfg.enabled || cfg.mode !== "onebot" || !cfg.onebotWsUrl || privacyOn()) {
    disconnectOneBotWs();
    stats.wsState = cfg.enabled && cfg.mode === "onebot" ? "idle" : "disabled";
    return;
  }
  if (!isSafeLocalEndpoint(cfg.onebotWsUrl, ["ws:", "wss:"])) {
    stats.wsState = "error";
    stats.lastError = "OneBot WebSocket 地址仅限本机回环或局域网私有地址";
    return;
  }
  disconnectOneBotWs();
  stats.wsState = "connecting";
  try {
    const headers: Record<string, string> = {};
    if (cfg.onebotToken) headers.Authorization = `Bearer ${cfg.onebotToken}`;
    const ws = new WebSocket(cfg.onebotWsUrl, { headers });
    wsClient = ws;

    ws.on("open", () => {
      if (wsClient !== ws || connectorStopped) return;
      wsRetryAttempt = 0;
      stats.wsState = "connected";
      stats.lastError = "";
      console.log(`[QQ接入] OneBot 11 只读 WebSocket 已连上：${cfg.onebotWsUrl}`);
    });

    ws.on("message", (raw) => {
      if (wsClient !== ws || connectorStopped || privacyOn()) return;
      try {
        const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
        const ev = JSON.parse(text) as Record<string, unknown>;
        if (!ev || typeof ev !== "object") return;
        if (ev.post_type === "meta_event") return;
        const r = ingestOneBotEvents([ev]);
        if (r.accepted > 0) {
          console.log(`[QQ接入] OneBot 实时收入 ${r.accepted} 条 QQ 消息（${r.conversations} 个会话）`);
        }
      } catch {  }
    });

    ws.on("error", (err) => {
      if (wsClient !== ws) return;
      stats.wsState = "error";
      stats.lastError = err instanceof Error ? err.message : String(err);
    });

    ws.on("close", () => {
      if (wsClient === ws) wsClient = null;
      if (connectorStopped) {
        stats.wsState = "disabled";
        return;
      }
      stats.wsState = "idle";
      scheduleWsReconnect();
    });
  } catch (e) {
    stats.wsState = "error";
    stats.lastError = e instanceof Error ? e.message : String(e);
    scheduleWsReconnect();
  }
}

export function startQqConnector(): void {
  connectorStopped = false;
  const cfg = loadQqConfig();
  registerChannel({
    platform: "qq",
    label: "QQ",
    acquireMode: cfg.mode === "onebot" ? "api" : "notify_bridge",
    capabilities: {
      canReadHistory: cfg.mode === "onebot",
      canFetchAttachment: false,
      canSend: false,
      isRealtime: cfg.mode === "onebot" && Boolean(cfg.onebotWsUrl),
    },
    defaultLocalOnly: cfg.localOnly,
  });
  if (cfg.enabled && cfg.mode === "onebot" && cfg.onebotWsUrl && !privacyOn()) {
    connectOneBotWs();
  } else {
    stats.wsState = cfg.enabled && cfg.mode === "onebot" ? "idle" : "disabled";
  }
}

export function stopQqConnector(): void {
  connectorStopped = true;
  disconnectOneBotWs();
  stats.wsState = "disabled";
}

export function getQqStatusView(): QqStatusView {
  const cfg = loadQqConfig();
  const { onebotToken, ...safeCfg } = cfg;
  return {
    config: {
      ...safeCfg,
      hasOnebotToken: Boolean(onebotToken),
    },
    stats: {
      ...stats,
      recentConversations: stats.recentConversations.map((c) => ({ ...c })),
    },
    webhookEndpoint: "/api/qq/onebot-event",
    inboxFile: path.join(dataPath("channel-inbox"), "qq.jsonl"),
    privacyBlocking: privacyOn(),
  };
}

export function updateQqConfig(patch: Record<string, unknown>): QqStatusView {
  const cfg = loadQqConfig();
  if (typeof patch.enabled === "boolean") cfg.enabled = patch.enabled;
  if (patch.mode === "notify_only" || patch.mode === "onebot") cfg.mode = patch.mode;
  if (typeof patch.localOnly === "boolean") cfg.localOnly = patch.localOnly;
  if (typeof patch.notifyBridgeEnabled === "boolean") cfg.notifyBridgeEnabled = patch.notifyBridgeEnabled;
  if (typeof patch.watchPrivateChats === "boolean") cfg.watchPrivateChats = patch.watchPrivateChats;
  if (patch.groupMode === "selected" || patch.groupMode === "all") cfg.groupMode = patch.groupMode;
  if (typeof patch.onebotHttpUrl === "string") {
    const u = patch.onebotHttpUrl.trim();
    if (!u || isSafeLocalEndpoint(u, ["http:", "https:"])) cfg.onebotHttpUrl = u || "http://127.0.0.1:3000";
    else throw new Error("OneBot HTTP 地址仅允许本机回环或局域网私有地址");
  }
  if (typeof patch.onebotWsUrl === "string") {
    const u = patch.onebotWsUrl.trim();
    if (!u || isSafeLocalEndpoint(u, ["ws:", "wss:"])) cfg.onebotWsUrl = u;
    else throw new Error("OneBot WebSocket 地址仅允许本机回环或局域网私有地址");
  }
  if (typeof patch.onebotToken === "string") {
    const t = patch.onebotToken.trim();
    if (t) cfg.onebotToken = t;
    else if (patch.clearToken === true) cfg.onebotToken = "";
  }
  if (Array.isArray(patch.notifyAllowGroups)) {
    cfg.notifyAllowGroups = patch.notifyAllowGroups.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 80);
  }
  if (Array.isArray(patch.notifyBlockKeywords)) {
    cfg.notifyBlockKeywords = patch.notifyBlockKeywords.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 80);
  }
  if (typeof patch.toggleGroupId === "string" && patch.toggleGroupId.trim()) {
    const gid = patch.toggleGroupId.trim();
    const target = cfg.groups.find((g) => g.id === gid);
    if (target) {
      target.enabled = typeof patch.groupEnabled === "boolean" ? patch.groupEnabled : !target.enabled;
    }
  }
  if (Array.isArray(patch.enabledGroupIds)) {
    const set = new Set(patch.enabledGroupIds.map((x) => String(x || "").trim()));
    for (const g of cfg.groups) g.enabled = set.has(g.id);
  }

  saveQqConfig();
  registerChannel({
    platform: "qq",
    label: "QQ",
    acquireMode: cfg.mode === "onebot" ? "api" : "notify_bridge",
    capabilities: {
      canReadHistory: cfg.mode === "onebot",
      canFetchAttachment: false,
      canSend: false,
      isRealtime: cfg.mode === "onebot" && Boolean(cfg.onebotWsUrl),
    },
    defaultLocalOnly: cfg.localOnly,
  });
  if (!connectorStopped) {
    if (cfg.enabled && cfg.mode === "onebot" && cfg.onebotWsUrl && !privacyOn()) {
      connectOneBotWs();
    } else {
      disconnectOneBotWs();
      stats.wsState = cfg.enabled && cfg.mode === "onebot" ? "idle" : "disabled";
    }
  }
  return getQqStatusView();
}

export function importQqTranscript(input: {
  content: string;
  format?: "auto" | "txt" | "jsonl";
  selfNames?: readonly string[];
  conversationName?: string;
  isGroup?: boolean;
  deps?: IngestDeps;
}): IngestResult & { parsedCount: number } {
  const cfg = loadQqConfig();
  const raw = String(input.content || "").trim();
  if (!raw) return { parsedCount: 0, accepted: 0, deduped: 0, skipped: 0, conversations: 0, localOnlyCount: 0 };

  const format = input.format && input.format !== "auto"
    ? input.format
    : (raw.startsWith("{") ? "jsonl" : "txt");

  let envelopes: MessageEnvelope[] = [];
  if (format === "jsonl") {
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try {
        const obj = JSON.parse(t) as Record<string, unknown>;
        const env = normalizeEnvelope({ platform: "qq", platformLabel: "QQ", ...obj });
        if (env) envelopes.push(env);
      } catch {  }
    }
  } else {
    const selfNames = [
      ...(input.selfNames ?? []),
      ...(cfg.selfNickname ? [cfg.selfNickname] : []),
      ...(cfg.selfUin ? [cfg.selfUin] : []),
    ];
    envelopes = parseQqTxtExport(raw, {
      selfNames,
      defaultConversationName: input.conversationName,
      isGroupHint: input.isGroup,
      localOnly: cfg.localOnly,
    });
  }

  const res = commitQqEnvelopes(envelopes, "import", input.deps);
  return { ...res, parsedCount: envelopes.length };
}

function sendQqJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
  if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$|^tauri:\/\/localhost$/i.test(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        req.destroy();
        reject(new Error("请求体超过 2MB 上限"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function verifyOneBotWebhookAuth(req: http.IncomingMessage, rawBody: string, secret: string): boolean {
  if (!secret) return true;
  const auth = String(req.headers.authorization ?? "").trim();
  if (auth === `Bearer ${secret}` || auth === `Token ${secret}`) return true;
  const sig = String(req.headers["x-signature"] ?? "").trim();
  if (sig.startsWith("sha1=")) {
    const expected = `sha1=${crypto.createHmac("sha1", secret).update(rawBody, "utf8").digest("hex")}`;
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }
  return false;
}

export async function handleQqHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps?: IngestDeps,
): Promise<boolean> {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith("/api/qq/")) return false;

  const remote = req.socket?.remoteAddress;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;

  if (req.method === "OPTIONS") {
    sendQqJson(res, 204, {}, origin);
    return true;
  }

  if (!isLoopback(remote) || !allowedOrigin(origin)) {
    sendQqJson(res, 403, { ok: false, error: "仅允许本机回环访问 QQ 连接器" }, origin);
    return true;
  }
  const gate = checkAccess({ remoteAddress: remote, origin, url: req.url, door: "http" });
  if (!gate.ok) {
    sendQqJson(res, 403, { ok: false, error: gate.why }, origin);
    return true;
  }

  if (req.method === "GET" && pathname === "/api/qq/status") {
    sendQqJson(res, 200, { ok: true, ...getQqStatusView() }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qq/config") {
    try {
      const raw = await readRawBody(req);
      const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const status = updateQqConfig(body);
      sendQqJson(res, 200, { ok: true, ...status }, origin);
    } catch (e) {
      sendQqJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qq/test") {
    const result = await testOneBotConnection();
    sendQqJson(res, 200, { ...result, ...getQqStatusView() }, origin);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qq/sync") {
    try {
      const raw = await readRawBody(req);
      const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const result = await pullOneBotHistoryNow({
        count: typeof body.count === "number" ? body.count : undefined,
        deps,
      });
      sendQqJson(res, 200, { ...result, ...getQqStatusView() }, origin);
    } catch (e) {
      sendQqJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qq/import") {
    try {
      const raw = await readRawBody(req);
      const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const content = String(body.content ?? "");
      if (!content.trim()) {
        sendQqJson(res, 400, { ok: false, error: "请粘贴或上传 QQ 导出的聊天记录内容" }, origin);
        return true;
      }
      const selfNames = Array.isArray(body.selfNames)
        ? body.selfNames.map((s) => String(s || "").trim()).filter(Boolean)
        : typeof body.selfName === "string" && body.selfName.trim()
          ? body.selfName.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean)
          : [];
      const result = importQqTranscript({
        content,
        format: body.format === "txt" || body.format === "jsonl" ? body.format : "auto",
        selfNames,
        conversationName: typeof body.conversationName === "string" ? body.conversationName.trim() : undefined,
        isGroup: typeof body.isGroup === "boolean" ? body.isGroup : undefined,
        deps,
      });
      sendQqJson(res, 200, { ok: true, result, ...getQqStatusView() }, origin);
    } catch (e) {
      sendQqJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qq/onebot-event") {
    try {
      const raw = await readRawBody(req);
      const cfg = loadQqConfig();
      if (!verifyOneBotWebhookAuth(req, raw, cfg.onebotToken)) {
        sendQqJson(res, 401, { ok: false, error: "OneBot 鉴权失败（Token / X-Signature 不匹配）" }, origin);
        return true;
      }
      if (privacyOn()) {
        sendQqJson(res, 200, { ok: true, accepted: 0, skipped: 1, privacyBlocking: true }, origin);
        return true;
      }
      const body = raw.trim() ? JSON.parse(raw) : null;
      const list = Array.isArray(body) ? body : body ? [body] : [];
      const result = ingestOneBotEvents(list, deps);
      sendQqJson(res, 200, { ok: true, ...result }, origin);
    } catch (e) {
      sendQqJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }

  sendQqJson(res, 404, { ok: false, error: "未知 QQ 接口" }, origin);
  return true;
}

export function _resetQqConnectorForTest(opts?: { configPath?: string | null }): void {
  stopQqConnector();
  configCache = null;
  configFileOverride = opts?.configPath ?? null;
  stats.totalMessages = 0;
  stats.onebotMessages = 0;
  stats.notifyMessages = 0;
  stats.importedMessages = 0;
  stats.lastMessageAt = null;
  stats.lastSyncAt = null;
  stats.lastError = "";
  stats.wsState = "disabled";
  stats.recentConversations = [];
}
