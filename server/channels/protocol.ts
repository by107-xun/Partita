export type ConversationType = "dm" | "group" | "channel" | "self_transfer";
export type MessageKind = "text" | "file" | "image" | "audio" | "quote" | "notice" | "system";
export type AcquireMode = "api" | "db_export" | "notify_bridge" | "jsonl_drop" | "webhook";

export interface ChannelCapabilities {
  canReadHistory: boolean;
  canFetchAttachment: boolean;
  canSend: boolean;
  isRealtime: boolean;
}

export interface PlatformSpec {
  id: string;
  label: string;
  aliases: readonly string[];
  defaultLocalOnly?: boolean;
}

export const BUILTIN_PLATFORMS: readonly PlatformSpec[] = [
  { id: "wechat", label: "微信", aliases: ["微信", "wx", "wechat"] },
  { id: "wecom", label: "企微", aliases: ["企微", "企业微信", "wecom", "wxwork"], defaultLocalOnly: true },
  { id: "qq", label: "QQ", aliases: ["QQ", "qq", "TIM", "tim"] },
  { id: "feishu", label: "飞书", aliases: ["飞书", "Lark", "lark", "feishu"] },
  { id: "dingtalk", label: "钉钉", aliases: ["钉钉", "dingtalk", "ding"] },
  { id: "telegram", label: "Telegram", aliases: ["Telegram", "telegram", "TG", "tg"] },
  { id: "discord", label: "Discord", aliases: ["Discord", "discord"] },
  { id: "slack", label: "Slack", aliases: ["Slack", "slack"] },
  { id: "sms", label: "短信", aliases: ["短信", "sms"] },
];

const NON_CHAT_PREFIX = /^(?:会议|课堂|课堂纪要|视频|音乐|网页|邮件|Gmail|QQ邮箱|邮箱|手机|一直听|录屏|待办|你最近|系统|本地|日程|便签|通知|随身听|屏幕)/i;

const SELF_TRANSFER_NAME = /^(?:文件传输助手|我的电脑|Saved Messages|我的Android手机|我的iPhone|文件助手|备忘录)$/i;

export interface MessageAttachment {
  name: string;
  kind?: "file" | "image" | "audio";
  textPreview?: string;
  localPath?: string;
}

export interface MessageEnvelope {
  id?: string;
  platform: string;
  platformLabel?: string;
  conversationId: string;
  conversationName: string;
  conversationType: ConversationType;
  sender: {
    id?: string;
    name: string;
    isSelf: boolean;
  };
  sentAt: number;
  kind?: MessageKind;
  text: string;
  quoteText?: string;
  attachment?: MessageAttachment;
  localOnly?: boolean;
}

export interface ParsedChatSource {
  platform: string;
  platformLabel: string;
  conversationType: ConversationType;
  label: string;
  isSelfTransfer: boolean;
}

export interface ParsedChatGroupId {
  platform: string;
  conversationId: string;
  tsSec?: number;
  isNotice?: boolean;
}

export function normalizePlatformId(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return "chat";
  const lower = s.toLowerCase();
  const hit = BUILTIN_PLATFORMS.find((p) => p.id === lower || p.aliases.some((a) => a.toLowerCase() === lower));
  if (hit) return hit.id;
  const clean = lower.replace(/[^a-z0-9_-]+/g, "").slice(0, 24);
  return clean || "chat";
}

export function platformDisplayLabel(platform: string, customLabel?: string): string {
  const id = normalizePlatformId(platform);
  const hit = BUILTIN_PLATFORMS.find((p) => p.id === id);
  if (hit) return hit.label;
  const c = (customLabel || platform || "").trim().slice(0, 16);
  return c || "聊天";
}

export function platformDefaultLocalOnly(platform: string): boolean {
  const id = normalizePlatformId(platform);
  return BUILTIN_PLATFORMS.find((p) => p.id === id)?.defaultLocalOnly === true;
}

export function formatChatSource(
  platform: string,
  conversationName: string,
  conversationType: ConversationType,
  customLabel?: string,
): string {
  const pLabel = platformDisplayLabel(platform, customLabel);
  const name = conversationName.trim();
  if (conversationType === "group" || conversationType === "channel") {
    return `${pLabel}群「${name}」`;
  }
  return `${pLabel}·${name}`;
}

export function formatChatDoing(
  platform: string,
  conversationName: string,
  conversationType: ConversationType,
  customLabel?: string,
): string {
  const pLabel = platformDisplayLabel(platform, customLabel);
  const name = conversationName.trim();
  if (conversationType === "group" || conversationType === "channel") {
    return `${pLabel}群聊·${name}`;
  }
  return `${pLabel}·${name}`;
}

export function formatChatGroupId(platform: string, conversationId: string, tsMs: number): string {
  const id = normalizePlatformId(platform);
  const tsSec = Math.max(0, Math.floor((tsMs > 1e12 ? tsMs : tsMs * 1000) / 1000));
  const safeConv = conversationId.trim().replace(/:/g, "_");
  if (id === "wechat") return `wx:${safeConv}:${tsSec}`;
  return `ch:${id}:${safeConv}:${tsSec}`;
}

export function parseChatGroupId(rawGroupId: string): ParsedChatGroupId | null {
  const g = (rawGroupId || "").trim().replace(/^event:/, "");
  if (!g) return null;
  if (g.startsWith("wx:")) {
    const parts = g.slice(3).split(":");
    if (!parts[0]) return null;
    const ts = Number(parts[parts.length - 1]);
    return { platform: "wechat", conversationId: parts[0], ...(Number.isFinite(ts) && ts > 0 ? { tsSec: ts } : {}) };
  }
  if (g.startsWith("wxnotice:")) {
    const parts = g.slice("wxnotice:".length).split(":");
    if (!parts[0]) return null;
    const ts = Number(parts[parts.length - 1]);
    return { platform: "wechat", conversationId: parts[0], isNotice: true, ...(Number.isFinite(ts) && ts > 0 ? { tsSec: ts } : {}) };
  }
  if (g.startsWith("ch:")) {
    const parts = g.slice(3).split(":");
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    const ts = parts.length >= 3 ? Number(parts[parts.length - 1]) : NaN;
    const convId = parts.length >= 3 ? parts.slice(1, -1).join(":") : parts[1];
    return {
      platform: normalizePlatformId(parts[0]),
      conversationId: convId,
      ...(Number.isFinite(ts) && ts > 0 ? { tsSec: ts } : {}),
    };
  }
  return null;
}

export function parseChatSource(from: string): ParsedChatSource | null {
  const s = (from || "").trim();
  if (!s) return null;

  const grpMatch = /^([^\s·「」]{0,16})群「(.+)」$/.exec(s) ?? /^([^\s·「」]{1,16})群聊·(.+)$/.exec(s);
  if (grpMatch) {
    const rawPlat = grpMatch[1].trim();
    const label = grpMatch[2].trim();
    if (!label) return null;
    if (rawPlat && NON_CHAT_PREFIX.test(rawPlat)) return null;
    const platform = rawPlat ? normalizePlatformId(rawPlat) : "chat";
    const platformLabel = rawPlat ? platformDisplayLabel(platform, rawPlat) : "群聊";
    return { platform, platformLabel, conversationType: "group", label, isSelfTransfer: false };
  }

  const dmMatch = /^([^\s·「」]{1,16})·(.+)$/.exec(s);
  if (dmMatch) {
    const rawPlat = dmMatch[1].trim();
    const label = dmMatch[2].trim();
    if (!label || NON_CHAT_PREFIX.test(rawPlat)) return null;
    const platform = normalizePlatformId(rawPlat);
    const known = BUILTIN_PLATFORMS.some((p) => p.id === platform || p.aliases.some((a) => a.toLowerCase() === rawPlat.toLowerCase()));
    if (!known && rawPlat !== "聊天" && !/^[A-Za-z][A-Za-z0-9_-]{1,15}$/.test(rawPlat)) return null;
    const platformLabel = rawPlat === "聊天" ? "聊天" : platformDisplayLabel(platform, rawPlat);
    const isSelfTransfer = SELF_TRANSFER_NAME.test(label);
    return {
      platform,
      platformLabel,
      conversationType: isSelfTransfer ? "self_transfer" : "dm",
      label,
      isSelfTransfer,
    };
  }

  return null;
}

export function isChatSource(from: string): boolean {
  return parseChatSource(from) !== null;
}

export function isDmChatSource(from: string): boolean {
  const p = parseChatSource(from);
  return p !== null && p.conversationType === "dm";
}

export function isGroupChatSource(from: string): boolean {
  const p = parseChatSource(from);
  return p !== null && (p.conversationType === "group" || p.conversationType === "channel");
}

export function isSelfTransferSource(from: string): boolean {
  const p = parseChatSource(from);
  return p !== null && p.isSelfTransfer;
}

export function chatLabelFromSource(from: string): string {
  return parseChatSource(from)?.label ?? "";
}

export function normalizeEnvelope(raw: unknown, now = Date.now()): MessageEnvelope | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const platform = normalizePlatformId(String(o.platform ?? ""));
  const conversationId = String(o.conversationId ?? o.chatId ?? "").trim().slice(0, 160);
  const conversationName = String(o.conversationName ?? o.chatName ?? "").trim().slice(0, 120);
  if (!conversationId || !conversationName) return null;

  const rawType = String(o.conversationType ?? (o.isGroup ? "group" : "dm")).trim().toLowerCase();
  const isSelfTransfer = rawType === "self_transfer" || SELF_TRANSFER_NAME.test(conversationName);
  const conversationType: ConversationType = isSelfTransfer
    ? "self_transfer"
    : rawType === "group" || rawType === "channel"
      ? rawType
      : "dm";

  const senderObj = (o.sender && typeof o.sender === "object" ? o.sender : {}) as Record<string, unknown>;
  const isSelf = senderObj.isSelf === true || o.isSelf === true || o.self === true;
  const senderName = String(senderObj.name ?? o.senderName ?? (isSelf ? "我（主人自己）" : conversationName)).trim().slice(0, 80);
  const senderId = typeof senderObj.id === "string" && senderObj.id.trim() ? senderObj.id.trim().slice(0, 120) : undefined;

  const rawTs = Number(o.sentAt ?? o.ts ?? o.timestamp ?? now);
  if (!Number.isFinite(rawTs) || rawTs <= 0) return null;
  const sentAt = rawTs < 1e12 ? Math.round(rawTs * 1000) : Math.round(rawTs);

  const text = String(o.text ?? o.content ?? "").replace(/\r\n/g, "\n").trim().slice(0, 4000);
  const quoteText = typeof o.quoteText === "string" && o.quoteText.trim() ? o.quoteText.trim().slice(0, 300) : undefined;

  let attachment: MessageAttachment | undefined;
  if (o.attachment && typeof o.attachment === "object") {
    const a = o.attachment as Record<string, unknown>;
    const name = String(a.name ?? "").trim().slice(0, 200);
    if (name) {
      const k = String(a.kind ?? "file");
      attachment = {
        name,
        kind: k === "image" || k === "audio" ? k : "file",
        ...(typeof a.textPreview === "string" && a.textPreview.trim() ? { textPreview: a.textPreview.trim().slice(0, 1500) } : {}),
        ...(typeof a.localPath === "string" && a.localPath.trim() ? { localPath: a.localPath.trim().slice(0, 400) } : {}),
      };
    }
  }

  if (!text && !attachment) return null;

  const rawKind = String(o.kind ?? (attachment?.kind === "image" ? "image" : attachment?.kind === "audio" ? "audio" : attachment ? "file" : quoteText ? "quote" : "text"));
  const kind: MessageKind = (["text", "file", "image", "audio", "quote", "notice", "system"] as const).includes(rawKind as MessageKind)
    ? (rawKind as MessageKind)
    : "text";

  const platformLabel = typeof o.platformLabel === "string" && o.platformLabel.trim() ? o.platformLabel.trim().slice(0, 16) : undefined;
  const id = typeof o.id === "string" && o.id.trim() ? o.id.trim().slice(0, 160) : undefined;
  const localOnly = typeof o.localOnly === "boolean" ? o.localOnly : undefined;

  return {
    ...(id ? { id } : {}),
    platform,
    ...(platformLabel ? { platformLabel } : {}),
    conversationId,
    conversationName,
    conversationType,
    sender: { ...(senderId ? { id: senderId } : {}), name: senderName || conversationName, isSelf },
    sentAt,
    kind,
    text,
    ...(quoteText ? { quoteText } : {}),
    ...(attachment ? { attachment } : {}),
    ...(localOnly !== undefined ? { localOnly } : {}),
  };
}

export function formatEnvelopeLine(env: MessageEnvelope): string {
  const who = env.sender.isSelf ? "我（主人自己）" : (env.sender.name || env.conversationName);
  if (env.attachment && env.attachment.kind !== "image" && env.attachment.kind !== "audio") {
    const preview = env.attachment.textPreview ? `，正文：「${env.attachment.textPreview.slice(0, 600)}」` : "";
    const extra = env.text && env.text !== env.attachment.name ? `（附言：${env.text.slice(0, 200)}）` : "";
    return `${who} 发来文件：${env.attachment.name}${preview}${extra}`;
  }
  if (env.attachment && env.attachment.kind === "image") {
    const desc = env.attachment.textPreview || env.text || env.attachment.name;
    return `${who} 发来图片：${desc}`;
  }
  if (env.kind === "notice") {
    return `${who}（群公告）：${env.text}`;
  }
  if (env.quoteText) {
    return `${who}：（回复「${env.quoteText.slice(0, 120)}」）${env.text}`;
  }
  return `${who}：${env.text}`;
}
