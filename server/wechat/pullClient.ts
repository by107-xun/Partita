export const WX_TYPE = Object.freeze({
  TEXT: 0, IMAGE: 1, VOICE: 2, VIDEO: 3, FILE: 4, STICKER: 5,
  LINK: 7, LOCATION: 8, QUOTE: 25, SYSTEM: 80, RECALL: 81, OTHER: 99,
  FORWARD: 30,
  SOLITAIRE: 31,
});

export interface WxMedia { kind: "image" | "file"; md5: string; localPath: string; fileName: string;  xmlMd5?: string }

export interface WxSession {
  id: string;
  name: string;
  isGroup: boolean;
  lastAt?: number;
}

export interface WxMessage {
  id: string;
  sender: string;
  name: string;
  ts: number;
  type: number;
  content: string;
  self: boolean;
  media?: WxMedia;
  replyTo?: { name: string; wxid?: string };
  referImg?: string;
  voice?: { path: string; localId: number; ms: number };
}

export interface PullClient {
  health(): Promise<boolean>;
  sessions(): Promise<WxSession[]>;
  messages(sessionId: string, sinceSec: number, limit?: number): Promise<{ messages: WxMessage[]; nextSince: number; hasMore: boolean }>;
}

const DEFAULT_LIMIT = 500;

export function httpPullClient(base: string, token?: string, timeoutMs = 8000): PullClient {
  const root = base.replace(/\/+$/, "");
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  async function getJson(path: string): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(root + path, { headers, signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async health() {
      try { await getJson("/health"); return true; } catch { return false; }
    },
    async sessions() {
      const j = await getJson("/sessions") as { sessions?: unknown };
      return parseSessions(j);
    },
    async messages(sessionId, sinceSec, limit = DEFAULT_LIMIT) {
      const q = `?format=chatlab&since=${Math.max(0, Math.floor(sinceSec))}&limit=${limit}`;
      const j = await getJson(`/sessions/${encodeURIComponent(sessionId)}/messages${q}`) as Record<string, unknown>;
      return parseMessages(j, sinceSec);
    },
  };
}

export function parseSessions(j: unknown): WxSession[] {
  const arr = (j && typeof j === "object" && Array.isArray((j as { sessions?: unknown }).sessions))
    ? (j as { sessions: unknown[] }).sessions : [];
  const out: WxSession[] = [];
  for (const s of arr) {
    if (!s || typeof s !== "object") continue;
    const o = s as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    if (!id) continue;
    const name = typeof o.name === "string" && o.name ? o.name : id;
    const isGroup = o.type === "group" || id.endsWith("@chatroom");
    out.push({ id, name, isGroup });
  }
  return out;
}

export function parseMessages(j: Record<string, unknown>, sinceSec: number): { messages: WxMessage[]; nextSince: number; hasMore: boolean } {
  const raw = Array.isArray(j.messages) ? j.messages : [];
  const msgs: WxMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    const ts = typeof o.timestamp === "number" ? o.timestamp : Number(o.timestamp) || 0;
    const name = typeof o.accountName === "string" ? o.accountName : "";
    const sender = typeof o.sender === "string" ? o.sender : "";
    const self = name === "我" || sender === "__self__";
    msgs.push({
      id: typeof o.platformMessageId === "string" ? o.platformMessageId : `${sender}:${ts}`,
      sender, name, ts,
      type: typeof o.type === "number" ? o.type : Number(o.type) || WX_TYPE.OTHER,
      content: typeof o.content === "string" ? o.content : "",
      self,
    });
  }
  const sync = (j.sync && typeof j.sync === "object") ? j.sync as Record<string, unknown> : {};
  const nextSince = typeof sync.nextSince === "number" ? sync.nextSince
    : msgs.reduce((mx, m) => Math.max(mx, m.ts), sinceSec);
  return { messages: msgs, nextSince, hasMore: sync.hasMore === true };
}
