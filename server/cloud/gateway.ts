import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { WebSocket, WebSocketServer } from "ws";
import type { CloudToEdgeMsg, EdgeRole, EdgeToCloudMsg, OnlineEdgePeer } from "../../shared/cloudProtocol";
import type { BrainToPhone, PhoneToBrain } from "../../shared/protocol";
import { open, seal, splitPhoneId, withPhoneId } from "../phone/envelope";
import type { CloudCoreConfig, CloudPhoneCredential } from "./config";
import { EdgeCluster, normalizePcId, normalizePriority } from "./edgeCluster";

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_CLOUD_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_CLOUD_IMAGES = 8;
const PENDING_CLOUD_IMAGE_TTL_MS = 60_000;
const HELLO_TIMEOUT_MS = 10_000;
const CLOCK_SKEW_TOLERANCE_MS = 2 * 60_000;

function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

function sameHash(token: string, expectedHex: string): boolean {
  const a = Buffer.from(sha256Hex(token), "utf8");
  const b = Buffer.from(expectedHex.toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface CloudPhoneClient {
  readonly id: string;
  readonly name: string;
  readonly sid: string;
  readonly caps: string[];
  readonly calendarReadable: boolean;
  readonly calendarWritable?: boolean;
  readonly deviceKind?: "phone" | "watch";
  readonly deviceTz?: string;
  clockSkewMs: number;
  lastSeenAt: number;
  send(m: BrainToPhone, body?: Buffer): boolean;
  sendRaw(frame: Buffer): boolean;
  toLocalTime(ms: number): number;
  close(code?: number, reason?: string): void;
}

export interface CloudGatewayHooks {
  isPrivacyOn: () => boolean;
  isWatchPrivacyOn?: () => boolean;
  onZonePrivacyState?: (client: CloudPhoneClient, msg: Extract<PhoneToBrain, { type: "zone_privacy_state" }>) => void;
  onDownstreamZoneOverride?: () => void;
  isOfflineShotBlocked?: (shotAt: number) => string | null;
  isCloudImageEnabled: () => boolean;
  isCloudVoiceEnabled: () => boolean;
  onPhoneReady?: (client: CloudPhoneClient) => void;
  onPhoneClosed?: (client: CloudPhoneClient) => void;
  onDeviceTzChanged?: () => void;
  onPhoneMessage: (client: CloudPhoneClient, msg: PhoneToBrain, body: Buffer, ctx: { pcOnline: boolean }) => Promise<void> | void;
  onCloudImage?: (client: CloudPhoneClient, img: { itemId: string; kind: "shot" | "photo"; name: string; mime: string; at: number; data: Buffer }) => Promise<void> | void;
  onEdgeOnline?: (send: (m: CloudToEdgeMsg) => boolean, meta?: { pcId: string; role: EdgeRole }) => void;
  onEdgeOffline?: () => void;
  onEdgeMessage?: (msg: EdgeToCloudMsg, send: (m: CloudToEdgeMsg) => boolean, meta?: { pcId: string; role: EdgeRole }) => Promise<void> | void;
  onLegacyTimedSet?: (phoneId: string, items: { id: string; delay_ms: number; ttl_ms: number; blob: string }[]) => number | null;
  onPhonesSynced?: (phones: CloudPhoneCredential[]) => void;
  hasCloudAsk?: (id: string) => boolean;
}

interface PhoneConn extends CloudPhoneClient {
  ws: WebSocket;
  cred: CloudPhoneCredential;
  keyBuf: Buffer | null;
  inSeq: number;
  outSeq: number;
  helloed: boolean;
  caps: string[];
  deviceKind: "phone" | "watch";
  deviceTz: string;
  deviceTzOffsetMin: number | null;
  calendarReadable: boolean;
  calendarWritable: boolean;
}

interface PendingCloudImg {
  itemId: string;
  kind: "shot" | "photo";
  name: string;
  mime: string;
  size: number;
  sha256: string;
  at: number;
  written: number;
  updatedAt: number;
  chunks: Buffer[];
  hash: crypto.Hash;
}

export class CloudGateway {
  private server: http.Server | https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private phonesById = new Map<string, CloudPhoneCredential>();
  private livePhones = new Map<string, PhoneConn>();
  private pendingImages = new Map<string, PendingCloudImg>();
  private edgeCluster = new EdgeCluster<WebSocket>();
  private actualPort = 0;

  constructor(
    private readonly config: CloudCoreConfig,
    private readonly hooks: CloudGatewayHooks,
  ) {
    for (const p of config.phones) this.phonesById.set(p.id, p);
  }

  get port(): number { return this.actualPort; }
  get pcOnline(): boolean {
    const p = this.edgeCluster.primary();
    return !!p && p.socket.readyState === WebSocket.OPEN;
  }
  get onlineEdgeCount(): number {
    return this.edgeCluster.all().filter((e) => e.socket.readyState === WebSocket.OPEN).length;
  }
  get primaryPcId(): string { return this.edgeCluster.primaryPcId ?? ""; }
  onlineEdgePeers(): OnlineEdgePeer[] { return this.edgeCluster.peersView(); }
  edgeRoleOf(pcId: string): EdgeRole { return this.edgeCluster.roleOf(pcId); }
  updateEdgeMeta(pcId: string, patch: { pcName?: string; priority?: number; capabilities?: string[] }): void {
    const res = this.edgeCluster.updateMeta(pcId, patch);
    if (res.primaryChanged) this.broadcastEdgeRoles();
  }

  onlinePhones(): CloudPhoneClient[] {
    return [...this.livePhones.values()].filter((p) => p.helloed && p.ws.readyState === WebSocket.OPEN);
  }

  phoneById(id: string): CloudPhoneClient | undefined {
    const p = this.livePhones.get(id);
    return p && p.helloed && p.ws.readyState === WebSocket.OPEN ? p : undefined;
  }

  registerPhone(cred: CloudPhoneCredential): void {
    this.phonesById.set(cred.id, cred);
  }

  revokePhone(id: string): void {
    this.phonesById.delete(id);
    const live = this.livePhones.get(id);
    if (live) {
      try { live.ws.send(JSON.stringify({ t: "revoked" })); } catch {  }
      live.close(4011, "revoked");
    }
  }

  broadcastToPhones(msg: BrainToPhone): number {
    let n = 0;
    for (const p of this.onlinePhones()) {
      if (p.send(msg)) n++;
    }
    return n;
  }

  private sendToEdgeSocket(ws: WebSocket | null | undefined, msg: CloudToEdgeMsg | Record<string, unknown>): boolean {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  sendToEdge(msg: CloudToEdgeMsg | Record<string, unknown>, pcId?: string): boolean {
    const entry = pcId ? this.edgeCluster.get(pcId) : this.edgeCluster.primary();
    return this.sendToEdgeSocket(entry?.socket, msg);
  }

  broadcastToEdges(msg: CloudToEdgeMsg | Record<string, unknown>): number {
    let n = 0;
    for (const entry of this.edgeCluster.all()) {
      if (this.sendToEdgeSocket(entry.socket, msg)) n++;
    }
    return n;
  }

  broadcastEdgeRoles(): void {
    const peers = this.edgeCluster.peersView();
    const primaryPcId = this.edgeCluster.primaryPcId ?? "";
    for (const entry of this.edgeCluster.all()) {
      this.sendToEdgeSocket(entry.socket, {
        t: "cloud_edge_role",
        role: this.edgeCluster.roleOf(entry.pcId),
        primaryPcId,
        peers,
      });
    }
  }

  private sendBinaryToEdge(frame: Buffer): boolean {
    const primary = this.edgeCluster.primary();
    if (!primary || primary.socket.readyState !== WebSocket.OPEN) return false;
    try {
      primary.socket.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  private prunePendingImages(now = Date.now()): void {
    for (const [k, v] of this.pendingImages) {
      if (now - v.updatedAt > PENDING_CLOUD_IMAGE_TTL_MS) this.pendingImages.delete(k);
    }
  }

  pushPhoneOnlineToEdge(): void {
    if (!this.pcOnline) return;
    this.broadcastToEdges({
      t: "cloud_phone_online",
      phones: this.onlinePhones().map((p) => {
        const c = p as PhoneConn;
        return {
          id: c.id,
          name: c.name,
          kind: c.deviceKind,
          ...(c.deviceTz ? { tz: c.deviceTz } : {}),
          ...(typeof c.deviceTzOffsetMin === "number" ? { tzOffsetMin: c.deviceTzOffsetMin } : {}),
          calendarReadable: c.calendarReadable,
          calendarWritable: c.calendarWritable,
          ...(c.caps.length ? { caps: [...c.caps] } : {}),
          lastSeenAt: c.lastSeenAt,
        };
      }),
    });
  }

  forwardPhoneEventToEdge(phoneId: string, phoneName: string, msg: Record<string, unknown>): boolean {
    if (!this.pcOnline) return false;
    return this.broadcastToEdges({ t: "cloud_phone_event", phoneId, phoneName, msg }) > 0;
  }

  notifyPhonesPcState(why?: string): void {
    this.broadcastToPhones({
      type: "pc_state",
      online: this.pcOnline,
      cloudCore: true,
      cloudImage: this.hooks.isCloudImageEnabled(),
      ...(why ? { why } : {}),
    });
  }

  async start(): Promise<number> {
    if (this.server) return this.actualPort;
    if (this.config.allowPlainWsForTest) {
      this.server = http.createServer({ maxHeaderSize: 65_536 }, (_req, res) => { res.statusCode = 404; res.end(); });
    } else {
      const cert = fs.readFileSync(this.config.certPath!, "utf8");
      const key = fs.readFileSync(this.config.keyPath!, "utf8");
      this.server = https.createServer({ cert, key, maxHeaderSize: 65_536 }, (_req, res) => { res.statusCode = 404; res.end(); });
    }

    this.wss = new WebSocketServer({ server: this.server, maxPayload: MAX_FRAME_BYTES });
    this.wss.on("error", (e) => console.warn("[云网关] WSS 出错：", e instanceof Error ? e.message : e));
    this.wss.on("connection", (ws, req) => this.onConnection(ws, req.url || ""));

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(this.config.port, this.config.host, () => {
        const addr = this.server!.address();
        this.actualPort = typeof addr === "object" && addr ? addr.port : this.config.port;
        resolve();
      });
    });
    return this.actualPort;
  }

  async stop(): Promise<void> {
    for (const p of this.livePhones.values()) p.close(1001, "shutdown");
    this.livePhones.clear();
    this.pendingImages.clear();
    for (const sock of this.edgeCluster.clear()) {
      try { sock.close(1001, "shutdown"); } catch {  }
    }
    await new Promise<void>((resolve) => {
      if (!this.wss) return resolve();
      this.wss.close(() => resolve());
      this.wss = null;
    });
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server = null;
    });
  }

  private onConnection(ws: WebSocket, rawUrl: string): void {
    ws.on("error", (e) => console.warn("[云网关] 单条连接异常：", e instanceof Error ? e.message : e));
    const pathname = rawUrl.split("?")[0];
    if (pathname !== "/phone" && pathname !== "/brain") {
      ws.close(4004, "bad path");
      return;
    }
    const timer = setTimeout(() => {
      try { ws.close(4004, "hello timeout"); } catch {  }
    }, HELLO_TIMEOUT_MS);
    timer.unref?.();

    ws.once("message", (data, isBinary) => {
      clearTimeout(timer);
      if (isBinary) { ws.close(4004, "bad hello"); return; }
      let hello: Record<string, unknown>;
      try { hello = JSON.parse(String(data)) as Record<string, unknown>; } catch { ws.close(4004, "bad json"); return; }
      if (hello.t !== "hello") { ws.close(4004, "bad hello"); return; }
      if (pathname === "/brain") this.attachEdge(ws, hello);
      else this.attachPhone(ws, hello);
    });
  }

  private attachEdge(ws: WebSocket, hello: Record<string, unknown>): void {
    const token = typeof hello.token === "string" ? hello.token : "";
    if (!token || !sameHash(token, this.config.brainTokenSha256)) {
      try { ws.send(JSON.stringify({ t: "denied" })); } catch {  }
      ws.close(4003, "denied");
      return;
    }
    const pcId = normalizePcId(hello.pcId);
    const pcName = (typeof hello.pcName === "string" && hello.pcName.trim() ? hello.pcName.trim() : pcId).slice(0, 48);
    const priority = normalizePriority(hello.priority);
    const wasEmpty = this.edgeCluster.size === 0;
    const attached = this.edgeCluster.attach({
      pcId,
      pcName,
      priority,
      capabilities: [],
      socket: ws,
    });
    if (attached.replaced) {
      try { attached.replaced.close(4000, "replaced"); } catch {  }
    }
    const role = this.edgeCluster.roleOf(pcId);
    const sendSelf = (m: CloudToEdgeMsg | Record<string, unknown>) => this.sendToEdgeSocket(ws, m);
    sendSelf({ t: "ok", role: "brain", cloudCore: true, pcId, edgeRole: role, primaryPcId: this.primaryPcId });
    this.broadcastEdgeRoles();
    this.pushPhoneOnlineToEdge();
    if (wasEmpty) {
      for (const p of this.livePhones.values()) {
        if (!p.keyBuf && p.ws.readyState === WebSocket.OPEN) {
          try { p.ws.send(JSON.stringify({ t: "ok", role: "phone", cloudCore: false })); } catch {  }
          this.sendToEdge({ t: "phone_up", id: p.id });
        }
      }
      this.notifyPhonesPcState("家里电脑已上线");
    }
    this.hooks.onEdgeOnline?.((m) => sendSelf(m), { pcId, role });

    ws.on("message", (data, isBinary) => {
      if (this.edgeCluster.get(pcId)?.socket !== ws) return;
      if (isBinary) {
        const parts = splitPhoneId(data as Buffer);
        if (!parts) return;
        const phone = this.livePhones.get(parts.phoneId);
        if (phone && phone.ws.readyState === WebSocket.OPEN) {
          if (phone.keyBuf) {
            if (!phone.helloed) return;
            const opened = open(phone.keyBuf, phone.id, "d", parts.payload);
            if (opened) {
              const { seq: _seq, sid: _sid, ...head } = opened.head;
              if (head.type === "zone_privacy_override") {
                this.hooks.onDownstreamZoneOverride?.();
              }
              phone.send(head as unknown as BrainToPhone, opened.body.length ? opened.body : undefined);
            }
          } else {
            phone.sendRaw(parts.payload);
          }
        } else {
          sendSelf({ t: "phone_absent", id: parts.phoneId });
        }
        return;
      }
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(String(data)) as Record<string, unknown>; } catch { return; }
      const t = String(msg.t ?? "");
      if (t === "phones" && Array.isArray(msg.phones)) {
        const allowed = new Set<string>();
        for (const p of msg.phones as { id?: string; sha256?: string; key?: string; name?: string }[]) {
          if (!p?.id || !p?.sha256) continue;
          const sha = String(p.sha256).trim().toLowerCase();
          if (!/^[0-9a-f]{64}$/.test(sha)) continue;
          allowed.add(p.id);
          const prev = this.phonesById.get(p.id);
          const validKey = typeof p.key === "string" && Buffer.from(p.key, "base64").length === 32 ? p.key : undefined;
          const nextCred: CloudPhoneCredential = {
            id: p.id,
            name: String(p.name || prev?.name || "手机").slice(0, 40),
            tokenSha256: sha,
            ...(validKey ? { key: validKey } : prev?.key ? { key: prev.key } : {}),
          };
          this.phonesById.set(p.id, nextCred);
          const live = this.livePhones.get(p.id);
          if (live && !live.keyBuf && nextCred.key) {
            live.close(4000, "key synced");
          }
        }
        for (const id of [...this.phonesById.keys()]) {
          if (!allowed.has(id)) this.revokePhone(id);
        }
        try { this.hooks.onPhonesSynced?.([...this.phonesById.values()]); } catch {  }
        sendSelf({ t: "phones_ok", n: allowed.size, online: this.onlinePhones().map((x) => x.id) });
        return;
      }
      if (t === "timed_set" && typeof msg.phone === "string" && Array.isArray(msg.items)) {
        const n = this.hooks.onLegacyTimedSet?.(msg.phone, msg.items as { id: string; delay_ms: number; ttl_ms: number; blob: string }[]) ?? 0;
        sendSelf(n === null ? { t: "timed_bad" } : { t: "timed_ok", phone: msg.phone, n });
        return;
      }
      if (t.startsWith("edge_")) {
        void Promise.resolve(this.hooks.onEdgeMessage?.(
          msg as unknown as EdgeToCloudMsg,
          (m) => sendSelf(m),
          { pcId, role: this.edgeCluster.roleOf(pcId) },
        ));
      }
    });

    ws.on("close", () => {
      const det = this.edgeCluster.detach(pcId, ws);
      if (!det.removed) return;
      if (this.edgeCluster.size > 0) {
        if (det.primaryChanged) {
          this.broadcastEdgeRoles();
          this.pushPhoneOnlineToEdge();
        }
        return;
      }
      for (const p of this.livePhones.values()) {
        if (!p.keyBuf && p.ws.readyState === WebSocket.OPEN) {
          try { p.ws.send(JSON.stringify({ t: "brain_offline" })); } catch {  }
        }
      }
      this.notifyPhonesPcState("家里电脑已离线，已切换云端常在线接管");
      this.hooks.onEdgeOffline?.();
    });
  }

  private attachPhone(ws: WebSocket, hello: Record<string, unknown>): void {
    const pid = typeof hello.id === "string" ? hello.id : "";
    const token = typeof hello.token === "string" ? hello.token : "";
    const cred = this.phonesById.get(pid);
    if (!cred || !token || !sameHash(token, cred.tokenSha256)) {
      try { ws.send(JSON.stringify({ t: "denied" })); } catch {  }
      ws.close(4003, "denied");
      return;
    }

    const old = this.livePhones.get(pid);
    if (old) old.close(4000, "replaced");

    const keyBuf = cred.key ? Buffer.from(cred.key, "base64") : null;
    const conn: PhoneConn = {
      id: cred.id,
      name: cred.name,
      sid: crypto.randomBytes(8).toString("hex"),
      ws,
      cred,
      keyBuf,
      inSeq: 0,
      outSeq: 0,
      helloed: false,
      caps: [],
      deviceKind: "phone",
      deviceTz: "",
      deviceTzOffsetMin: null,
      calendarReadable: false,
      calendarWritable: false,
      clockSkewMs: 0,
      lastSeenAt: Date.now(),
      toLocalTime(ms: number) { return ms - this.clockSkewMs; },
      send(m: BrainToPhone, body?: Buffer): boolean {
        if (!this.keyBuf || this.ws.readyState !== WebSocket.OPEN) return false;
        try {
          const frame = seal(this.keyBuf, this.id, "d", { ...m, seq: ++this.outSeq, sid: this.sid }, body);
          this.ws.send(frame);
          return true;
        } catch {
          return false;
        }
      },
      sendRaw(frame: Buffer): boolean {
        if (this.ws.readyState !== WebSocket.OPEN) return false;
        if (this.keyBuf) {
          if (!this.helloed) return false;
          const opened = open(this.keyBuf, this.id, "d", frame);
          if (opened) {
            const { seq: _seq, sid: _sid, ...head } = opened.head;
            return this.send(head as unknown as BrainToPhone, opened.body.length ? opened.body : undefined);
          }
        }
        try { this.ws.send(frame); return true; } catch { return false; }
      },
      close(code = 1000, reason = "closed"): void {
        try { this.ws.close(code, reason); } catch {  }
      },
    };
    this.livePhones.set(pid, conn);

    if (conn.keyBuf) {
      ws.send(JSON.stringify({ t: "ok", role: "phone", cloudCore: true }));
    } else if (this.pcOnline) {
      ws.send(JSON.stringify({ t: "ok", role: "phone", cloudCore: false }));
      this.sendToEdge({ t: "phone_up", id: pid });
    } else {
      ws.send(JSON.stringify({ t: "brain_offline" }));
    }

    ws.on("message", (data, isBinary) => {
      if (this.livePhones.get(pid) !== conn) return;
      if (!isBinary) return;
      const frame = data as Buffer;

      if (!conn.keyBuf) {
        if (this.pcOnline) this.sendBinaryToEdge(withPhoneId(pid, frame));
        return;
      }

      const opened = open(conn.keyBuf, pid, "u", frame);
      if (!opened) {
        if (!conn.helloed) conn.close(4004, "bad envelope");
        return;
      }
      const seq = Number(opened.head.seq);
      if (!Number.isSafeInteger(seq) || seq <= conn.inSeq) return;
      const m = opened.head as unknown as PhoneToBrain & { sid?: string };

      if (!conn.helloed) {
        if (m.type !== "hello") { conn.close(4004, "expected hello"); return; }
        conn.inSeq = seq;
        conn.helloed = true;
        conn.calendarReadable = m.calendar === true;
        conn.caps = Array.isArray(m.caps) ? m.caps.filter((x): x is string => typeof x === "string").slice(0, 20) : [];
        conn.calendarWritable = m.calendarWritable === true || conn.caps.includes("calendar_write");
        conn.deviceKind = m.deviceKind === "watch" ? "watch" : "phone";
        conn.deviceTz = typeof m.tz === "string" ? m.tz.trim().slice(0, 64) : "";
        conn.deviceTzOffsetMin = typeof m.tzOffsetMin === "number" && Number.isFinite(m.tzOffsetMin) ? Math.round(m.tzOffsetMin) : null;
        conn.lastSeenAt = Date.now();
        const skew = Number(m.at) - conn.lastSeenAt;
        conn.clockSkewMs = Number.isFinite(skew) && Math.abs(skew) > CLOCK_SKEW_TOLERANCE_MS ? skew : 0;
        conn.send({
          type: "welcome",
          sid: conn.sid,
          privacy: conn.deviceKind === "watch"
            ? (this.hooks.isWatchPrivacyOn?.() ?? this.hooks.isPrivacyOn())
            : this.hooks.isPrivacyOn(),
          cloudCore: true,
          pcOnline: this.pcOnline,
        });
        conn.send({
          type: "pc_state",
          online: this.pcOnline,
          cloudCore: true,
          cloudImage: this.hooks.isCloudImageEnabled(),
        });
        if (this.pcOnline) this.sendToEdge({ t: "phone_up", id: pid });
        this.pushPhoneOnlineToEdge();
        this.hooks.onDeviceTzChanged?.();
        this.hooks.onPhoneReady?.(conn);
        return;
      }

      if (m.sid !== conn.sid) return;
      conn.inSeq = seq;
      conn.lastSeenAt = Date.now();
      if (m.type === "ping") { conn.send({ type: "pong", at: Date.now() }); return; }
      if (m.type === "tz_update") {
        if (typeof m.tz === "string" && m.tz.trim()) {
          conn.deviceTz = m.tz.trim().slice(0, 64);
          conn.deviceTzOffsetMin = typeof m.tzOffsetMin === "number" && Number.isFinite(m.tzOffsetMin) ? Math.round(m.tzOffsetMin) : null;
          this.pushPhoneOnlineToEdge();
          this.forwardPhoneEventToEdge(conn.id, conn.name, {
            type: "tz_update",
            deviceKind: conn.deviceKind,
            tz: conn.deviceTz,
            tzOffsetMin: conn.deviceTzOffsetMin,
            at: Number(m.at) || Date.now(),
          });
          this.hooks.onDeviceTzChanged?.();
        }
        return;
      }

      void this.dispatchPhoneMessage(conn, m, opened.body, frame);
    });

    ws.on("close", () => {
      if (this.livePhones.get(pid) !== conn) return;
      this.livePhones.delete(pid);
      this.dropPendingImagesOf(pid);
      if (this.pcOnline) {
        this.sendToEdge({ t: "phone_down", id: pid });
        this.pushPhoneOnlineToEdge();
      }
      this.hooks.onDeviceTzChanged?.();
      this.hooks.onPhoneClosed?.(conn);
    });
  }

  private async dispatchPhoneMessage(conn: PhoneConn, m: PhoneToBrain, body: Buffer, rawFrame: Buffer): Promise<void> {
    const pcOnline = this.pcOnline;

    if (m.type === "journal_batch") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      conn.send({ type: "journal_ack", batchId: m.batchId, ok: false });
      return;
    }
    if (m.type === "note_upsert" || m.type === "note_sync_req" || m.type === "scan_page" || m.type === "scan_batch_act") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "scan_page") {
        conn.send({
          type: "scan_page_result",
          batchId: m.batchId,
          pageIndex: m.pageIndex,
          ok: false,
          status: "retake",
          issue: "电脑未开机，暂无法在后台扫描精修，请开机后重试",
          blurScore: 0,
          clippedEdges: [],
          width: 0,
          height: 0,
          at: Date.now(),
        });
      } else if (m.type === "scan_batch_act") {
        conn.send({ type: "answer_result", ok: false, text: "电脑未开机，暂无法提交扫描操作，请开机后重试" });
      }
      return;
    }
    if (m.type === "zone_privacy_state") {
      this.hooks.onZonePrivacyState?.(conn, m);
      if (pcOnline) this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame));
      return;
    }
    if (m.type === "item_begin" || m.type === "item_chunk" || m.type === "item_end") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      await this.handleOfflineItem(conn, m, body);
      return;
    }

    if (m.type === "live" || m.type === "live_audio") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "live") {
        conn.send({ type: "live_state", on: false, by: null, scene: null, hint: "电脑未开机，实时课堂听写暂不可用" });
      }
      return;
    }

    if (m.type === "companion" || m.type === "companion_audio") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "companion") {
        conn.send({ type: "companion_state", on: false, why: "电脑未开机，随身实时陪伴暂不可用（随身听仍可在本地缓存）" });
      }
      return;
    }

    if (m.type === "talk_barge") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      conn.send({ type: "talk_barge_result", ok: false });
      return;
    }

    if (m.type === "talk" && m.on && m.wake === true) {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      conn.send({
        type: "talk_state",
        state: "off",
        why: "电脑未开机，声纹核人暂不可用；请打字或手动点「说话」按钮",
      });
      return;
    }

    if ((m.type === "talk" || m.type === "talk_audio") && pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
      return;
    }

    if (m.type === "answer" && pcOnline) {
      const isCloudOwnAsk = m.kind === "event" && this.hooks.hasCloudAsk?.(String(m.id ?? "")) === true;
      if (!isCloudOwnAsk && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
    }

    if (m.type === "sync_dashboard" || m.type === "smarthome_act" || m.type === "todo_action" || m.type === "smart_watch_action") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "smarthome_act") {
        conn.send({ type: "answer_result", ok: false, text: "家里电脑未在线，暂无法控制智能家居设备" });
        return;
      }
      if (m.type === "smart_watch_action") {
        conn.send({ type: "answer_result", ok: false, text: "家里电脑未在线，暂无法更新智能盯守状态" });
        return;
      }
    }

    if (m.type === "ar_avatar_sync_request" || m.type === "ar_poke") {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "ar_poke") {
        conn.send({ type: "ar_reaction", emotion: "happy", text: "我在呢～家里电脑还没开，先在云端陪你聊着。", at: Date.now() });
      }
      return;
    }

    const isContinuityRev = m.type === "chat_text"
      && /^(?:继续改稿|改稿|批注|续做|修改草稿|帮我改一下草稿|把刚才(?:那个)?(?:草稿|文档|方案|汇报))/.test(String(m.text || "").trim());
    if (m.type === "chat_text" && (body.length > 0 || isContinuityRev) && pcOnline) {
      if (this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
    }

    if (
      m.type === "get_my_profile_card"
      || m.type === "save_my_profile_card"
      || m.type === "set_my_profile_card_media"
      || m.type === "publish_my_profile_card"
      || m.type === "preview_profile_card"
      || m.type === "import_profile_card"
    ) {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "preview_profile_card") {
        conn.send({ type: "profile_card_preview", result: { ok: false, empty: false, message: "家里电脑未在线，暂无法解析导入资料卡", modules: [], moduleLabels: [] }, at: Date.now() });
      } else if (m.type === "import_profile_card") {
        conn.send({ type: "profile_card_import_result", result: { ok: false, empty: false, message: "家里电脑未在线，暂无法写入人物库", modules: [], moduleLabels: [] }, at: Date.now() });
      } else {
        conn.send({ type: "answer_result", ok: false, text: "家里电脑未在线，资料卡编辑与亮码需连上电脑后使用" });
      }
      return;
    }

    if (
      m.type === "chat_sticker"
      || m.type === "sticker_pack_request"
      || m.type === "sticker_asset_request"
    ) {
      if (pcOnline && this.sendBinaryToEdge(withPhoneId(conn.id, rawFrame))) {
        return;
      }
      if (m.type === "chat_sticker") {
        conn.send({ type: "talk_text", text: "收到你的表情包啦～家里电脑还没开，先用文字陪你聊。", done: true });
      } else if (m.type === "sticker_pack_request") {
        conn.send({ type: "sticker_pack", items: [] });
      }
      return;
    }

    await this.hooks.onPhoneMessage(conn, m, body, { pcOnline });
  }

  private async handleOfflineItem(
    conn: PhoneConn,
    m: Extract<PhoneToBrain, { type: "item_begin" | "item_chunk" | "item_end" }>,
    body: Buffer,
  ): Promise<void> {
    const key = `${conn.id}:${m.itemId}`;
    const now = Date.now();
    this.prunePendingImages(now);
    if (m.type === "item_begin") {
      if (!this.pendingImages.has(key) && this.pendingImages.size >= MAX_PENDING_CLOUD_IMAGES) {
        conn.send({ type: "ack", itemId: m.itemId, ok: false, retry: true, why: "云端图片缓冲已满，稍后重试" });
        return;
      }
      const shotAt = conn.toLocalTime(Number(m.at) || now);
      const shotBlockWhy = m.kind === "shot" ? (this.hooks.isOfflineShotBlocked?.(shotAt) ?? null) : null;
      const canCloudSee =
        (m.kind === "shot" || m.kind === "photo") &&
        !shotBlockWhy &&
        this.hooks.isCloudImageEnabled() &&
        !this.hooks.isPrivacyOn() &&
        m.size > 0 &&
        m.size <= MAX_CLOUD_IMAGE_BYTES &&
        /^[0-9a-f]{64}$/.test(String(m.sha256));
      if (!canCloudSee) {
        conn.send({
          type: "ack",
          itemId: m.itemId,
          ok: false,
          retry: true,
          why: shotBlockWhy
            ?? (m.kind === "audio" ? "电脑未开机，随身听录音已留待开机本机转写" : "电脑未开机，已留待开机处理"),
        });
        return;
      }
      const imgKind: "shot" | "photo" = m.kind === "photo" ? "photo" : "shot";
      this.pendingImages.set(key, {
        itemId: m.itemId,
        kind: imgKind,
        name: String(m.name || "shot.png").slice(0, 120),
        mime: String(m.mime || "image/png"),
        size: m.size,
        sha256: m.sha256,
        at: conn.toLocalTime(Number(m.at) || now),
        written: 0,
        updatedAt: now,
        chunks: [],
        hash: crypto.createHash("sha256"),
      });
      return;
    }
    const p = this.pendingImages.get(key);
    if (!p) return;
    if (m.type === "item_chunk") {
      if (m.offset !== p.written || body.length === 0 || p.written + body.length > p.size) {
        this.pendingImages.delete(key);
        conn.send({ type: "ack", itemId: m.itemId, ok: false, retry: true, why: "块偏移对不上" });
        return;
      }
      p.written += body.length;
      p.updatedAt = now;
      p.chunks.push(Buffer.from(body));
      p.hash.update(body);
      return;
    }
    this.pendingImages.delete(key);
    if (p.written !== p.size || p.hash.digest("hex") !== p.sha256) {
      conn.send({ type: "ack", itemId: m.itemId, ok: false, retry: true, why: "校验对不上" });
      return;
    }
    conn.send({ type: "ack", itemId: m.itemId, ok: true });
    const data = Buffer.concat(p.chunks);
    try {
      await this.hooks.onCloudImage?.(conn, { itemId: p.itemId, kind: p.kind, name: p.name, mime: p.mime, at: p.at, data });
    } catch {  }
  }

  private dropPendingImagesOf(phoneId: string): void {
    const prefix = `${phoneId}:`;
    for (const k of [...this.pendingImages.keys()]) {
      if (k.startsWith(prefix)) this.pendingImages.delete(k);
    }
  }
}
