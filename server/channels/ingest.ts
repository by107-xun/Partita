import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { allowedOrigin, checkAccess, isLoopback } from "../access";
import { observedReady, recentChatContext, recordObserved } from "../observed/store";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import {
  type AcquireMode,
  type ChannelCapabilities,
  type MessageEnvelope,
  formatChatDoing,
  formatChatGroupId,
  formatChatSource,
  formatEnvelopeLine,
  normalizeEnvelope,
  normalizePlatformId,
  platformDefaultLocalOnly,
  platformDisplayLabel,
} from "./protocol";

export interface ChannelRegistration {
  platform: string;
  label: string;
  acquireMode: AcquireMode;
  capabilities: ChannelCapabilities;
  defaultLocalOnly: boolean;
  registeredAt: number;
  lastIngestAt?: number;
  messageCount: number;
}

export interface ChannelHelpSeg {
  groupId: string;
  from: string;
  doing: string;
  points: readonly string[];
  pointTimes: readonly number[];
  todos: true;
  atMs: number;
  before: readonly string[];
  beforeTimes?: readonly number[];
}

export interface IngestResult {
  accepted: number;
  deduped: number;
  skipped: number;
  conversations: number;
  localOnlyCount: number;
}

export interface IngestDeps {
  record?: (input: {
    channel: "chat";
    points: string[];
    sourceLabel: string;
    doing: string;
    fromMs: number;
    toMs: number;
    groupId: string;
    localOnly?: boolean;
  }) => void;
  recentLines?: (sourceLabel: string, beforeMs: number, limit: number) => string[];
  onHelp?: (seg: ChannelHelpSeg) => void;
  now?: number;
}

interface CursorStore {
  seenIds: Record<string, string[]>;
  inboxOffsets: Record<string, { offset: number; mtimeMs: number }>;
}

const SEG_GAP_MS = 20 * 60_000;
const CONTEXT_LINES = 20;
const MAX_SEEN_PER_CONV = 400;
const MAX_CONVS_TRACKED = 300;
const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_INBOX_POLL_MS = 30_000;

const registry = new Map<string, ChannelRegistration>();
let helpHook: ((seg: ChannelHelpSeg) => void) | null = null;
let cursorCache: CursorStore | null = null;
let inboxTimer: ReturnType<typeof setInterval> | null = null;
let customCursorPath: string | null = null;
let customInboxDir: string | null = null;

const cursorFilePath = () => customCursorPath ?? dataPath("channel-cursors.json");
const inboxDirPath = () => customInboxDir ?? dataPath("channel-inbox");

function loadCursors(): CursorStore {
  if (cursorCache) return cursorCache;
  try {
    const j = JSON.parse(fs.readFileSync(cursorFilePath(), "utf8")) as Partial<CursorStore>;
    cursorCache = {
      seenIds: j.seenIds && typeof j.seenIds === "object" ? { ...j.seenIds } : {},
      inboxOffsets: j.inboxOffsets && typeof j.inboxOffsets === "object" ? { ...j.inboxOffsets } : {},
    };
  } catch {
    cursorCache = { seenIds: {}, inboxOffsets: {} };
  }
  return cursorCache;
}

function saveCursors(): void {
  if (!cursorCache) return;
  try {
    const p = cursorFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const keys = Object.keys(cursorCache.seenIds);
    if (keys.length > MAX_CONVS_TRACKED) {
      for (const k of keys.slice(0, keys.length - MAX_CONVS_TRACKED)) delete cursorCache.seenIds[k];
    }
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(cursorCache, null, 1), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[渠道总线] 保存游标失败：", e instanceof Error ? e.message : e);
  }
}

export function registerChannel(input: {
  platform: string;
  label?: string;
  acquireMode: AcquireMode;
  capabilities?: Partial<ChannelCapabilities>;
  defaultLocalOnly?: boolean;
}, now = Date.now()): ChannelRegistration {
  const id = normalizePlatformId(input.platform);
  const existing = registry.get(id);
  const reg: ChannelRegistration = {
    platform: id,
    label: platformDisplayLabel(id, input.label ?? existing?.label),
    acquireMode: input.acquireMode,
    capabilities: {
      canReadHistory: input.capabilities?.canReadHistory ?? existing?.capabilities.canReadHistory ?? true,
      canFetchAttachment: input.capabilities?.canFetchAttachment ?? existing?.capabilities.canFetchAttachment ?? false,
      canSend: false,
      isRealtime: input.capabilities?.isRealtime ?? existing?.capabilities.isRealtime ?? false,
    },
    defaultLocalOnly: input.defaultLocalOnly ?? existing?.defaultLocalOnly ?? platformDefaultLocalOnly(id),
    registeredAt: existing?.registeredAt ?? now,
    ...(existing?.lastIngestAt ? { lastIngestAt: existing.lastIngestAt } : {}),
    messageCount: existing?.messageCount ?? 0,
  };
  registry.set(id, reg);
  return reg;
}

export function listChannels(): ChannelRegistration[] {
  return [...registry.values()].sort((a, b) => a.platform.localeCompare(b.platform));
}

export function setChannelHelpHandler(fn: ((seg: ChannelHelpSeg) => void) | null): void {
  helpHook = fn;
}

function envelopeFingerprint(env: MessageEnvelope): string {
  if (env.id) return `id:${env.id}`;
  const raw = `${env.platform}|${env.conversationId}|${Math.floor(env.sentAt / 1000)}|${env.sender.isSelf ? "1" : "0"}|${env.sender.name}|${env.text.slice(0, 120)}|${env.attachment?.name ?? ""}`;
  return `h:${crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16)}`;
}

function splitEnvelopesByTime(sorted: readonly MessageEnvelope[]): MessageEnvelope[][] {
  const out: MessageEnvelope[][] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (!last || m.sentAt - last[last.length - 1].sentAt > SEG_GAP_MS) {
      out.push([m]);
    } else {
      last.push(m);
    }
  }
  return out;
}

export function ingestMessages(
  rawItems: readonly unknown[],
  opts: { acquireMode?: AcquireMode; defaultLocalOnly?: boolean; deps?: IngestDeps } = {},
): IngestResult {
  const now = opts.deps?.now ?? Date.now();
  const cursors = loadCursors();
  const grouped = new Map<string, { envList: MessageEnvelope[]; convKey: string }>();

  let skipped = 0;
  let deduped = 0;
  let accepted = 0;
  let localOnlyCount = 0;

  for (const raw of rawItems) {
    const env = normalizeEnvelope(raw, now);
    if (!env) { skipped++; continue; }
    const convKey = `${env.platform}:${env.conversationId}`;
    const fp = envelopeFingerprint(env);
    const seen = cursors.seenIds[convKey] ?? [];
    if (seen.includes(fp)) { deduped++; continue; }
    seen.push(fp);
    if (seen.length > MAX_SEEN_PER_CONV) seen.splice(0, seen.length - MAX_SEEN_PER_CONV);
    cursors.seenIds[convKey] = seen;

    let bucket = grouped.get(convKey);
    if (!bucket) {
      bucket = { envList: [], convKey };
      grouped.set(convKey, bucket);
    }
    bucket.envList.push(env);
  }

  const doRecord = opts.deps?.record ?? ((input) => {
    if (observedReady()) recordObserved(input);
  });
  const doRecentCtx = opts.deps?.recentLines
    ? (label: string, beforeMs: number, limit: number) => ({ lines: opts.deps!.recentLines!(label, beforeMs, limit), times: [] as number[] })
    : (label: string, beforeMs: number, limit: number) => (
      observedReady() ? recentChatContext(label, beforeMs, { limit }) : { lines: [], times: [] }
    );
  const doHelp = opts.deps?.onHelp ?? helpHook;

  for (const { envList } of grouped.values()) {
    envList.sort((a, b) => a.sentAt - b.sentAt);
    const first = envList[0];
    const reg = registerChannel({
      platform: first.platform,
      label: first.platformLabel,
      acquireMode: opts.acquireMode ?? "api",
      ...(opts.defaultLocalOnly !== undefined ? { defaultLocalOnly: opts.defaultLocalOnly } : {}),
    }, now);

    const isLocalOnly = envList.some((e) => e.localOnly === true)
      || (envList.every((e) => e.localOnly !== false) && reg.defaultLocalOnly);

    const source = formatChatSource(first.platform, first.conversationName, first.conversationType, first.platformLabel);
    const doing = formatChatDoing(first.platform, first.conversationName, first.conversationType, first.platformLabel);
    const beforeCtx = doRecentCtx(first.conversationName, first.sentAt, CONTEXT_LINES);
    const before = beforeCtx.lines;
    const beforeTimes = beforeCtx.times.length === before.length && before.length > 0 ? beforeCtx.times : undefined;

    const segs = splitEnvelopesByTime(envList);
    const allPoints: string[] = [];
    const allTimes: number[] = [];
    let lastGroupId = "";

    for (const seg of segs) {
      const points = seg.map(formatEnvelopeLine);
      const times = seg.map((m) => m.sentAt);
      const fromMs = times[0];
      const toMs = times[times.length - 1];
      lastGroupId = formatChatGroupId(first.platform, first.conversationId, fromMs);
      doRecord({
        channel: "chat",
        points,
        sourceLabel: first.conversationName,
        doing,
        fromMs,
        toMs,
        groupId: lastGroupId,
        ...(isLocalOnly ? { localOnly: true } : {}),
      });
      allPoints.push(...points);
      allTimes.push(...times);
    }

    accepted += envList.length;
    if (isLocalOnly) localOnlyCount += envList.length;
    reg.lastIngestAt = now;
    reg.messageCount += envList.length;

    if (doHelp && !isLocalOnly && !privacyOn() && first.conversationType !== "self_transfer" && allPoints.length) {
      doHelp({
        groupId: lastGroupId,
        from: source,
        doing,
        points: allPoints,
        pointTimes: allTimes,
        todos: true,
        atMs: allTimes[allTimes.length - 1],
        before,
        ...(beforeTimes ? { beforeTimes } : {}),
      });
    }
  }

  if (accepted > 0) saveCursors();
  return {
    accepted,
    deduped,
    skipped,
    conversations: grouped.size,
    localOnlyCount,
  };
}

export function scanChannelInbox(deps?: IngestDeps): IngestResult {
  const dir = inboxDirPath();
  if (!fs.existsSync(dir)) return { accepted: 0, deduped: 0, skipped: 0, conversations: 0, localOnlyCount: 0 };
  const cursors = loadCursors();
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return { accepted: 0, deduped: 0, skipped: 0, conversations: 0, localOnlyCount: 0 };
  }

  const total: IngestResult = { accepted: 0, deduped: 0, skipped: 0, conversations: 0, localOnlyCount: 0 };
  let dirty = false;

  for (const name of files) {
    const full = path.join(dir, name);
    let st: fs.Stats;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile() || st.size === 0) continue;

    const prev = cursors.inboxOffsets[name];
    const startOffset = prev && st.size >= prev.offset ? prev.offset : 0;
    if (startOffset >= st.size) continue;

    let buf: Buffer;
    try {
      const fd = fs.openSync(full, "r");
      try {
        const len = Math.min(st.size - startOffset, MAX_HTTP_BODY_BYTES);
        buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, startOffset);
      } finally {
        fs.closeSync(fd);
      }
    } catch { continue; }

    const lastNl = buf.lastIndexOf(0x0a);
    const completeBuf = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : (st.size - startOffset <= buf.length ? buf : null);
    if (!completeBuf || completeBuf.length === 0) continue;

    const defaultPlat = name.replace(/\.jsonl$/i, "");
    const rawItems: unknown[] = [];
    for (const line of completeBuf.toString("utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && !parsed.platform) parsed.platform = defaultPlat;
        rawItems.push(parsed);
      } catch {
        total.skipped++;
      }
    }

    const r = ingestMessages(rawItems, { acquireMode: "jsonl_drop", deps });
    total.accepted += r.accepted;
    total.deduped += r.deduped;
    total.skipped += r.skipped;
    total.conversations += r.conversations;
    total.localOnlyCount += r.localOnlyCount;

    cursors.inboxOffsets[name] = { offset: startOffset + completeBuf.length, mtimeMs: st.mtimeMs };
    dirty = true;
  }

  if (dirty) saveCursors();
  return total;
}

export function startChannelBus(opts: { onHelp?: (seg: ChannelHelpSeg) => void; pollMs?: number } = {}): void {
  if (opts.onHelp) setChannelHelpHandler(opts.onHelp);
  registerChannel({
    platform: "wechat",
    label: "微信",
    acquireMode: "db_export",
    capabilities: { canReadHistory: true, canFetchAttachment: true, canSend: false, isRealtime: false },
    defaultLocalOnly: false,
  });
  try {
    const r = scanChannelInbox();
    if (r.accepted > 0) console.log(`[渠道总线] 离线投递箱接进 ${r.accepted} 条新消息（${r.conversations} 个会话）`);
  } catch (e) {
    console.warn("[渠道总线] 初次扫投递箱失败：", e instanceof Error ? e.message : e);
  }
  if (inboxTimer) clearInterval(inboxTimer);
  inboxTimer = setInterval(() => {
    try {
      const r = scanChannelInbox();
      if (r.accepted > 0) console.log(`[渠道总线] 离线投递箱接进 ${r.accepted} 条新消息（${r.conversations} 个会话）`);
    } catch {  }
  }, opts.pollMs ?? DEFAULT_INBOX_POLL_MS);
  inboxTimer.unref?.();
}

export function stopChannelBus(): void {
  if (inboxTimer) { clearInterval(inboxTimer); inboxTimer = null; }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        req.destroy();
        reject(new Error("请求体超过 2MB 上限"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

export async function handleChannelHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps?: IngestDeps,
): Promise<boolean> {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith("/api/channels/")) return false;

  const remote = req.socket?.remoteAddress;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!isLoopback(remote) || !allowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环接入消息渠道" });
    return true;
  }
  const gate = checkAccess({ remoteAddress: remote, origin, url: req.url, door: "http" });
  if (!gate.ok) {
    sendJson(res, 403, { ok: false, error: gate.why });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/channels/status") {
    sendJson(res, 200, {
      ok: true,
      inboxDir: inboxDirPath(),
      channels: listChannels(),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/channels/register") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const platform = String(body.platform ?? "").trim();
      if (!platform) { sendJson(res, 400, { ok: false, error: "缺少 platform" }); return true; }
      const rawMode = String(body.acquireMode ?? "api");
      const acquireMode: AcquireMode = (["api", "db_export", "notify_bridge", "jsonl_drop", "webhook"] as const).includes(rawMode as AcquireMode)
        ? (rawMode as AcquireMode)
        : "api";
      const reg = registerChannel({
        platform,
        label: typeof body.label === "string" ? body.label : undefined,
        acquireMode,
        capabilities: body.capabilities && typeof body.capabilities === "object" ? (body.capabilities as Partial<ChannelCapabilities>) : undefined,
        defaultLocalOnly: typeof body.defaultLocalOnly === "boolean" ? body.defaultLocalOnly : undefined,
      });
      sendJson(res, 200, { ok: true, channel: reg });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/channels/ingest") {
    try {
      const body = await readJsonBody(req);
      let items: unknown[] = [];
      let acquireMode: AcquireMode = "webhook";
      let defaultLocalOnly: boolean | undefined;
      if (Array.isArray(body)) {
        items = body;
      } else if (body && typeof body === "object") {
        const o = body as Record<string, unknown>;
        if (Array.isArray(o.messages)) items = o.messages;
        else if (o.conversationId || o.chatId) items = [o];
        if (typeof o.acquireMode === "string" && (["api", "db_export", "notify_bridge", "jsonl_drop", "webhook"] as const).includes(o.acquireMode as AcquireMode)) {
          acquireMode = o.acquireMode as AcquireMode;
        }
        if (typeof o.defaultLocalOnly === "boolean") defaultLocalOnly = o.defaultLocalOnly;
      }
      if (!items.length) {
        sendJson(res, 400, { ok: false, error: "缺少 messages 数组或单条 MessageEnvelope" });
        return true;
      }
      const result = ingestMessages(items, { acquireMode, defaultLocalOnly, deps });
      if (result.accepted > 0) {
        console.log(`[渠道总线] HTTP 接入 ${result.accepted} 条新消息（${result.conversations} 个会话｜去重 ${result.deduped}｜跳过 ${result.skipped}${result.localOnlyCount ? `｜仅本机 ${result.localOnlyCount}` : ""}）`);
      }
      sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  sendJson(res, 404, { ok: false, error: "未知渠道接口" });
  return true;
}

export function _resetChannelBusForTest(opts?: { cursorPath?: string | null; inboxDir?: string | null }): void {
  stopChannelBus();
  registry.clear();
  helpHook = null;
  cursorCache = null;
  customCursorPath = opts?.cursorPath ?? null;
  customInboxDir = opts?.inboxDir ?? null;
}
