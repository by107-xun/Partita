export interface StardewMcpToolResult {
  ok: boolean;
  text: string;
  reason?: string;
  partial?: boolean;
  data?: Record<string, unknown>;
}

export interface StardewMcpSeatState {
  id: string;
  name?: string;
  role?: string;
  active?: boolean;
  connected?: boolean;
  inBed?: boolean;
  action?: string;
  location?: string;
  x?: number;
  y?: number;
  energy?: number;
  maxEnergy?: number;
  health?: number;
  maxHealth?: number;
}

export interface StardewMcpWorldState {
  online: boolean;
  ready: boolean;
  paused: boolean;
  saveFolder?: string;
  day?: number;
  season?: string;
  timeOfDay?: number;
  weather?: string;
  seats: StardewMcpSeatState[];
}

export interface ParsedStardewCoords {
  self?: { x: number; y: number; location?: string };
  otherPlayer?: { x: number; y: number; location?: string; name?: string };
  treeTiles: Array<[number, number]>;
}

export function parseStardewMcpCoords(text: string): ParsedStardewCoords {
  const src = String(text || "");
  const out: ParsedStardewCoords = { treeTiles: [] };

  const locPosMatch = src.match(/(?:Location|Place|At|in|@)?\s*([A-Za-z][A-Za-z0-9_ ]{1,24})?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/i);
  if (locPosMatch) {
    const loc = (locPosMatch[1] || "").trim();
    const x = Number(locPosMatch[2]);
    const y = Number(locPosMatch[3]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      out.self = { x, y, ...(loc && !/^(?:at|in|tile|pos|position)$/i.test(loc) ? { location: loc } : {}) };
    }
  }

  const lines = src.split(/\r?\n/);
  for (const ln of lines) {
    if (/(?:player|farmer|p1|host)/i.test(ln) && !/\bpartita\b/i.test(ln) && !/\bp2\b/i.test(ln)) {
      const m = ln.match(/\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/);
      if (m) {
        out.otherPlayer = { x: Number(m[1]), y: Number(m[2]) };
      }
    }
    if (/(?:tree|oak|maple|pine|mahogany|stump)/i.test(ln)) {
      const matches = ln.matchAll(/\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/g);
      for (const m of matches) {
        out.treeTiles.push([Number(m[1]), Number(m[2])]);
        if (out.treeTiles.length >= 12) break;
      }
    }
  }

  return out;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export class StardewMcpClient {
  private readonly baseUrl: string;
  private readonly seat: string;
  private readonly fetchFn: FetchLike;
  private rpcId = 1;
  private initialized = false;
  private sessionId = "";

  constructor(opts: { baseUrl?: string; seat?: string; fetchFn?: FetchLike } = {}) {
    this.baseUrl = (opts.baseUrl || process.env.PARTITA_STARDEW_MCP_URL || "http://127.0.0.1:8770").replace(/\/+$/, "");
    this.seat = opts.seat || "p2";
    this.fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  }

  get endpointUrl(): string {
    return `${this.baseUrl}/mcp/${this.seat}`;
  }

  resetSession(): void {
    this.initialized = false;
    this.sessionId = "";
  }

  async probeState(): Promise<StardewMcpWorldState> {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 1600);
      const res = await this.fetchFn(`${this.baseUrl}/api/state`, { method: "GET", signal: ac.signal });
      clearTimeout(timer);
      if (!res.ok) return { online: false, ready: false, paused: false, seats: [] };
      const raw = JSON.parse(await res.text()) as Record<string, unknown>;
      const rawSeats = Array.isArray(raw.players)
        ? raw.players
        : Array.isArray(raw.seats)
          ? raw.seats
          : raw.seats && typeof raw.seats === "object"
            ? Object.entries(raw.seats as Record<string, unknown>).map(([id, val]) => ({ id, ...(typeof val === "object" && val ? val as Record<string, unknown> : {}) }))
            : [];
      const seats: StardewMcpSeatState[] = rawSeats.map((s: any, idx: number) => {
        const st = s?.state && typeof s.state === "object" ? s.state : s;
        const tileArr = Array.isArray(st?.tile) ? st.tile : null;
        const x = typeof tileArr?.[0] === "number" ? tileArr[0] : (typeof st?.x === "number" ? st.x : undefined);
        const y = typeof tileArr?.[1] === "number" ? tileArr[1] : (typeof st?.y === "number" ? st.y : undefined);
        return {
          id: String(s?.id ?? s?.seat ?? `p${idx + 1}`).toLowerCase(),
          name: typeof st?.name === "string" ? st.name : (typeof s?.name === "string" ? s.name : undefined),
          role: typeof s?.role === "string" ? s.role : undefined,
          active: Boolean(s?.active ?? s?.attached ?? s?.connected ?? true),
          connected: Boolean(s?.connected ?? s?.attached),
          inBed: Boolean(st?.inBed),
          action: typeof s?.action === "string" ? s.action : (typeof s?.currentAction === "string" ? s.currentAction : ""),
          location: typeof st?.location === "string" ? st.location : undefined,
          x,
          y,
          energy: typeof st?.energy === "number" ? st.energy : undefined,
          maxEnergy: typeof st?.maxEnergy === "number" ? st.maxEnergy : undefined,
          health: typeof st?.health === "number" ? st.health : undefined,
          maxHealth: typeof st?.maxHealth === "number" ? st.maxHealth : undefined,
        };
      });
      const saveFolder = typeof raw.saveFolder === "string" ? raw.saveFolder : "";
      const ready = Boolean(raw.ready ?? saveFolder ?? seats.some((s) => s.active));
      return {
        online: true,
        ready,
        paused: Boolean(raw.paused),
        saveFolder,
        day: typeof raw.day === "number" ? raw.day : undefined,
        season: typeof raw.season === "string" ? raw.season : undefined,
        timeOfDay: typeof raw.timeOfDay === "number" ? raw.timeOfDay : undefined,
        weather: typeof raw.weather === "string" ? raw.weather : undefined,
        seats,
      };
    } catch {
      return { online: false, ready: false, paused: false, seats: [] };
    }
  }

  async control(action: "pause" | "resume" | "clear_stop"): Promise<boolean> {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 2000);
      const res = await this.fetchFn(`${this.baseUrl}/api/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
        signal: ac.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 3000);
      const res = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this.rpcId++,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "partita", version: "1.0.0" },
          },
        }),
        signal: ac.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        this.initialized = true;
        this.sessionId = `stardew-${this.seat}`;
      }
    } catch {
    }
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<StardewMcpToolResult> {
    await this.ensureInitialized();
    const ac = new AbortController();
    const timeoutMs = Math.max(2000, opts.timeoutMs ?? 45_000);
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const onExternalAbort = () => ac.abort();
    opts.signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
      const res = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this.rpcId++,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        signal: ac.signal,
      });
      const rawText = await res.text();
      if (!res.ok) {
        return { ok: false, text: `HTTP ${res.status}: ${rawText.slice(0, 120)}`, reason: "http_error" };
      }
      const j = JSON.parse(rawText) as {
        error?: { message?: string };
        result?: {
          isError?: boolean;
          content?: Array<{ type?: string; text?: string }>;
          structuredContent?: { ok?: boolean; reason?: string; partial?: boolean; data?: Record<string, unknown> };
        };
      };
      if (j.error) {
        return { ok: false, text: j.error.message || "MCP error", reason: "rpc_error" };
      }
      const result = j.result;
      const text = (result?.content || []).map((c) => c.text || "").filter(Boolean).join("\n").trim();
      const sc = result?.structuredContent;
      return {
        ok: result?.isError !== true && sc?.ok !== false,
        text,
        reason: sc?.reason,
        partial: sc?.partial,
        data: sc?.data,
      };
    } catch (e) {
      const aborted = ac.signal.aborted;
      return {
        ok: false,
        text: aborted ? "操作已取消或超时" : (e instanceof Error ? e.message : String(e)),
        reason: aborted ? "interrupted" : "network_error",
      };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
