import type { CameraAmbientScene, CameraAmbientTriggerKind } from "../../shared/cameraAmbientLogic";
import type {
  CloudHealthMetrics,
  CloudPhoneOnlineItem,
  CloudSyncStatePayload,
  CloudToEdgeMsg,
  CloudWorkJobRecord,
  EdgeRole,
  EdgeSyncPushPayload,
  EdgeToCloudMsg,
  OnlineEdgePeer,
  RuntimeCloudSplitStatus,
} from "../../shared/cloudProtocol";
import { setHomeTurf } from "../attention/signals";
import { edgePriority, pcDisplayName, pcInstanceId } from "../paths";

export interface EdgeBridgeAdapters {
  sendControl: (msg: EdgeToCloudMsg) => boolean;
  collectLocalPush?: () => EdgeSyncPushPayload;
  applyCloudTodos?: (todos: CloudSyncStatePayload["todos"]) => void;
  executeWorkJob?: (job: CloudWorkJobRecord) => Promise<{ ok: boolean; summary: string }>;
  onCloudPrivacy?: (on: boolean) => void;
  onCloudPhoneEvent?: (phoneId: string, phoneName: string, msg: Record<string, unknown>) => void;
  onCloudPhonesOnline?: (phones: CloudPhoneOnlineItem[]) => void;
  cloudUrl?: () => string;
}

export class PcEdgeBridge {
  private cloudConnected = false;
  private capabilities: string[] = [];
  private lastHealth: CloudHealthMetrics | null = null;
  private lastSyncAt = 0;
  private recentJobs: CloudWorkJobRecord[] = [];
  private claimingIds = new Set<string>();
  private onlinePhones: CloudPhoneOnlineItem[] = [];
  private role: EdgeRole = "primary";
  private onlinePeers: OnlineEdgePeer[] = [];

  constructor(private readonly adapters: EdgeBridgeAdapters) {}

  get connected(): boolean { return this.cloudConnected; }
  get edgeRole(): EdgeRole { return this.role; }
  get peers(): OnlineEdgePeer[] { return [...this.onlinePeers]; }
  cloudOnlinePhones(): CloudPhoneOnlineItem[] { return this.cloudConnected ? [...this.onlinePhones] : []; }

  onTransportUp(now = Date.now()): void {
    this.adapters.sendControl({
      t: "edge_hello",
      version: "0.1.0",
      pcId: pcInstanceId(),
      pcName: pcDisplayName(),
      priority: edgePriority(),
      capabilities: ["wechat_read", "files_index", "local_asr_voiceprint", "dsh_work", "desktop_body"],
      at: now,
    });
  }

  onTransportDown(): void {
    this.cloudConnected = false;
    this.claimingIds.clear();
    this.onlinePhones = [];
    this.onlinePeers = [];
    this.role = "primary";
  }

  pushLocalSnapshot(now = Date.now()): boolean {
    if (!this.cloudConnected || !this.adapters.collectLocalPush) return false;
    const payload = this.adapters.collectLocalPush();
    return this.adapters.sendControl({ t: "edge_sync_push", payload, at: now });
  }

  pushTodoSnapshot(now = Date.now()): boolean {
    if (!this.cloudConnected || !this.adapters.collectLocalPush) return false;
    const { todos } = this.adapters.collectLocalPush();
    return this.adapters.sendControl({ t: "edge_sync_push", payload: { todos }, at: now });
  }

  pushTimezone(effectiveTz: string, tzMode: "auto" | "manual", now = Date.now()): boolean {
    if (!this.cloudConnected) return false;
    return this.adapters.sendControl({ t: "edge_sync_push", payload: { effectiveTz, tzMode }, at: now });
  }

  pushPrivacy(on: boolean): boolean {
    if (!this.cloudConnected) return false;
    return this.adapters.sendControl({ t: "edge_privacy", on });
  }

  sendPhoneReply(phoneId: string, text: string): boolean {
    if (!this.cloudConnected || !phoneId || !text.trim()) return false;
    return this.adapters.sendControl({ t: "edge_phone_reply", phoneId, text: text.trim().slice(0, 1500) });
  }

  sendPhoneCameraRequest(req: { phoneId?: string; id: string; goal: string; prompt?: string; auto: boolean }): boolean {
    if (!this.cloudConnected) return false;
    return this.adapters.sendControl({ t: "edge_phone_camera_req", ...req });
  }

  sendPhoneAmbientPull(req: { phoneId?: string; id: string; scene: CameraAmbientScene; cueText: string; trigger: CameraAmbientTriggerKind }): boolean {
    if (!this.cloudConnected) return false;
    return this.adapters.sendControl({ t: "edge_phone_ambient_pull", ...req });
  }

  sendPhoneAmbientNote(
    phoneId: string,
    note: {
      id: number;
      at: number;
      title: string;
      summary: string;
      text?: string;
      scene: CameraAmbientScene;
      trigger: CameraAmbientTriggerKind;
      mandatory: boolean;
    },
  ): boolean {
    if (!this.cloudConnected || !phoneId) return false;
    return this.adapters.sendControl({ t: "edge_phone_ambient_note", phoneId, note });
  }

  private ranaWaits = new Map<string, (r: { ok: boolean; status: number; body?: unknown; error?: string }) => void>();
  private ranaSeq = 0;
  ranaAvailable(): boolean { return this.cloudConnected && this.capabilities.includes("rana"); }
  ranaGet(path: string, query: Record<string, string>, timeoutMs = 20_000): Promise<{ ok: boolean; status: number; body?: unknown; error?: string }> {
    if (!this.ranaAvailable()) return Promise.resolve({ ok: false, status: 0, error: "云端核心没连上，或者那边没有 rana" });
    const id = `rana:${Date.now()}:${++this.ranaSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.ranaWaits.delete(id); resolve({ ok: false, status: 0, error: "云端没答上来（超时）" }); }, timeoutMs);
      this.ranaWaits.set(id, (r) => { clearTimeout(timer); this.ranaWaits.delete(id); resolve(r); });
      if (!this.adapters.sendControl({ t: "edge_rana_get", id, path, query })) { clearTimeout(timer); this.ranaWaits.delete(id); resolve({ ok: false, status: 0, error: "发不出去（通道断了）" }); }
    });
  }

  handleCloudMessage(msg: CloudToEdgeMsg, now = Date.now()): void {
    switch (msg.t) {
      case "cloud_rana_result":
        this.ranaWaits.get(msg.id)?.({ ok: msg.ok === true, status: Number(msg.status) || 0, ...(msg.body !== undefined ? { body: msg.body } : {}), ...(msg.error ? { error: msg.error } : {}) });
        return;
      case "cloud_hello":
        this.cloudConnected = true;
        this.capabilities = [...(msg.capabilities ?? [])];
        this.lastHealth = msg.health ?? null;
        if (msg.edgeRole) this.role = msg.edgeRole;
        if (Array.isArray(msg.peers)) {
          this.onlinePeers = [...msg.peers];
          setHomeTurf(this.onlinePeers.length <= 1);
        }
        this.lastSyncAt = now;
        this.pushLocalSnapshot(now);
        return;
      case "cloud_edge_role":
        this.role = msg.role;
        this.onlinePeers = Array.isArray(msg.peers) ? [...msg.peers] : [];
        setHomeTurf(this.onlinePeers.length <= 1);
        console.log(`[云边协同] 热双活角色更新：${this.role === "primary" ? "主节点(primary)" : "热备节点(standby)"}（在线电脑 ${this.onlinePeers.length} 台）`);
        if (this.role === "primary") {
          for (const job of this.recentJobs) {
            if (job.status === "queued") void this.claimAndRun(job);
          }
        }
        return;
      case "cloud_sync_state": {
        this.cloudConnected = true;
        const p = msg.payload;
        this.lastHealth = p.health ?? this.lastHealth;
        this.lastSyncAt = p.syncedAt || now;
        this.recentJobs = [...(p.workJobs ?? [])].slice(0, 15);
        try { this.adapters.applyCloudTodos?.(p.todos ?? []); } catch {  }
        if (this.role === "primary") {
          for (const job of p.workJobs ?? []) {
            if (job.status === "queued") void this.claimAndRun(job);
          }
        }
        return;
      }
      case "cloud_work_new":
        this.recentJobs = [msg.job, ...this.recentJobs.filter((j) => j.id !== msg.job.id)].slice(0, 15);
        if (this.role === "primary" && msg.job.status === "queued") void this.claimAndRun(msg.job);
        return;
      case "cloud_privacy":
        this.adapters.onCloudPrivacy?.(msg.on === true);
        return;
      case "cloud_phone_online":
        this.onlinePhones = Array.isArray(msg.phones) ? msg.phones.slice(0, 10) : [];
        this.adapters.onCloudPhonesOnline?.([...this.onlinePhones]);
        return;
      case "cloud_phone_event":
        try {
          if (msg.phoneId && !this.onlinePhones.some((p) => p.id === msg.phoneId)) {
            this.onlinePhones.push({ id: msg.phoneId, name: msg.phoneName || "手机", lastSeenAt: now });
          } else {
            const p = this.onlinePhones.find((x) => x.id === msg.phoneId);
            if (p) p.lastSeenAt = now;
          }
          this.adapters.onCloudPhoneEvent?.(msg.phoneId, msg.phoneName || "手机", msg.msg ?? {});
        } catch {  }
        return;
    }
  }

  private async claimAndRun(job: CloudWorkJobRecord): Promise<void> {
    if (!this.adapters.executeWorkJob || this.claimingIds.has(job.id)) return;
    this.claimingIds.add(job.id);
    try {
      this.adapters.sendControl({ t: "edge_work_claim", jobId: job.id });
      const res = await this.adapters.executeWorkJob(job);
      this.adapters.sendControl({
        t: "edge_work_result",
        jobId: job.id,
        ok: res.ok === true,
        summary: String(res.summary || (res.ok ? "已在电脑上完成" : "执行失败")).slice(0, 400),
      });
    } catch (e) {
      this.adapters.sendControl({
        t: "edge_work_result",
        jobId: job.id,
        ok: false,
        summary: `本机执行出错：${e instanceof Error ? e.message : String(e)}`.slice(0, 400),
      });
    } finally {
      this.claimingIds.delete(job.id);
    }
  }

  statusView(configured: boolean): RuntimeCloudSplitStatus {
    return {
      enabled: configured,
      mode: !configured ? "local_only" : this.cloudConnected ? "edge_connected" : "edge_offline",
      cloudUrl: this.adapters.cloudUrl?.() ?? "",
      cloudCapabilities: [...this.capabilities],
      pcId: pcInstanceId(),
      edgeRole: this.role,
      onlineEdgePeers: [...this.onlinePeers],
      lastSyncAt: this.lastSyncAt,
      cloudRssMb: this.lastHealth?.rssMb ?? null,
      cloudOpenTodos: this.lastHealth?.openTodos ?? 0,
      pendingWorkJobs: this.recentJobs.filter((j) => j.status === "queued" || j.status === "claimed").length,
      recentWorkJobs: this.recentJobs.slice(0, 8).map((j) => ({
        id: j.id,
        title: j.title,
        status: j.status,
        createdAt: j.createdAt,
        ...(j.resultSummary ? { resultSummary: j.resultSummary } : {}),
      })),
    };
  }
}

let activeBridge: PcEdgeBridge | null = null;

export function setActiveEdgeBridge(bridge: PcEdgeBridge | null): void {
  activeBridge = bridge;
}

export function getActiveEdgeBridge(): PcEdgeBridge | null {
  return activeBridge;
}

export function buildRuntimeCloudSplitView(configured: boolean, cloudUrl = ""): RuntimeCloudSplitStatus {
  if (activeBridge) return activeBridge.statusView(configured);
  return {
    enabled: configured,
    mode: configured ? "edge_offline" : "local_only",
    cloudUrl,
    cloudCapabilities: [],
    lastSyncAt: 0,
    cloudRssMb: null,
    cloudOpenTodos: 0,
    pendingWorkJobs: 0,
    recentWorkJobs: [],
  };
}
