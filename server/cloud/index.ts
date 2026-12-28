import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

for (const [k, v] of Object.entries(process.env)) {
  if (k.startsWith("SOUL_LINK_") && v !== undefined) {
    const next = "PARTITA_" + k.slice("SOUL_LINK_".length);
    if (process.env[next] === undefined) process.env[next] = v;
  }
}

if (!process.env.TZ) {
  process.env.TZ = (process.env.PARTITA_TZ || "").trim() || "Asia/Shanghai";
}
import type {
  CloudHealthMetrics,
  CloudParcelRecord,
  CloudParcelStationSpot,
  CloudSyncStatePayload,
  CloudToEdgeMsg,
  EdgeToCloudMsg,
} from "../../shared/cloudProtocol";
import type { CameraAmbientScene, CameraAutoMode, PhoneAsks, PhoneToBrain } from "../../shared/protocol";
import { decideCameraCapture } from "../cameraDecision";
import { rainForBrief } from "../goals/umbrella";
import { formatParcelGeofenceMessage, formatParcelQueryContext, matchParcelGeofence } from "../parcels/query";
import type { ParcelRecord } from "../parcels/types";
import { setPrivacy } from "../privacy";
import { CloudChatEngine, type CloudLlmDeps } from "./chat";
import { briefRainWindow, CloudClock } from "./clock";
import { CLOUD_CORE_VERSION, loadCloudConfig, type CloudCoreConfig } from "./config";
import { CloudGateway, type CloudPhoneClient } from "./gateway";
import { CloudPerceptionHub } from "./perception";
import { CloudExternalSources, type CloudSourcesHooks } from "./sources";
import { CloudStore } from "./store";
import { ranaConfig, ranaGet } from "./rana";
import { resolveCloudTimezone } from "./tz";
import { applyExternalTimeZone, getAppTimeZone } from "../timezone";

export interface CloudCoreOptions {
  config: CloudCoreConfig;
  dataDir: string;
  llmDeps?: CloudLlmDeps;
  sourceHooks?: Partial<Pick<CloudSourcesHooks, "fetchGmail" | "fetchHtml" | "visionAnalyze">>;
  disableTimers?: boolean;
}

export class CloudCoreServer {
  readonly store: CloudStore;
  readonly perception: CloudPerceptionHub;
  readonly chat: CloudChatEngine;
  readonly clock: CloudClock;
  readonly sources: CloudExternalSources;
  readonly gateway: CloudGateway;

  private startedAt = 0;
  private healthServer: http.Server | null = null;
  private healthPort = 0;
  private calTimer: NodeJS.Timeout | null = null;
  private privacyOnState = false;
  private zonePrivacyActive = false;
  private cloudImageEnabled: boolean;
  private cameraAutoMode: CameraAutoMode = "ask";
  private lastPhoneCameraAt = 0;
  private lastPhoneCameraDecisionAt = 0;
  private readonly parcelGeofenceCooldown = new Map<string, number>();

  constructor(private readonly opts: CloudCoreOptions) {
    this.cloudImageEnabled = opts.config.cloudImageEnabled;
    this.store = new CloudStore(path.join(opts.dataDir, "cloud-core.db"));
    this.privacyOnState = this.store.getKv("privacy") === "1";
    const savedImg = this.store.getKv("cloud_image_enabled");
    if (savedImg === "1" || savedImg === "0") this.cloudImageEnabled = savedImg === "1";
    const savedCamMode = this.store.getKv("camera_auto_mode");
    if (savedCamMode === "off" || savedCamMode === "ask" || savedCamMode === "auto") {
      this.cameraAutoMode = savedCamMode;
    }

    this.perception = new CloudPerceptionHub(this.store, () => this.privacyOnState);

    this.chat = new CloudChatEngine(this.store, {
      ...opts.llmDeps,
      perceptionLine: (now) => this.perception.describePerception(now),
      agendaLine: (now) => this.perception.describeTodayAgenda(now),
      wherePlace: (now) => this.perception.getWherePlace(now),
      parcelLine: (text, now) => formatParcelQueryContext(text, this.getSyncedParcels(), now),
      onTodoChanged: () => {
        this.clock.tick(Date.now());
        this.pushSyncStateToEdge();
      },
      onWorkQueued: (job) => {
        this.gateway.sendToEdge({ t: "cloud_work_new", job });
      },
      checkCameraNeed: ({ text, recentCtx, privacyOn, now }) => {
        const dec = decideCameraCapture({
          userText: text,
          recentCtx,
          channel: "phone",
          mode: this.cameraAutoMode,
          privacyOn,
          lastCameraAt: this.lastPhoneCameraAt,
          lastDecisionAt: this.lastPhoneCameraDecisionAt,
          now,
        });
        if (dec.action === "blocked_privacy") {
          return { handled: true, reply: "这个需要看一眼画面才答得准，但现在隐私模式开着，我已拦截摄像头。" };
        }
        if (dec.action === "snap_now" || dec.action === "ask_confirm") {
          this.lastPhoneCameraDecisionAt = now;
          const auto = dec.action === "snap_now";
          const reqId = `camreq_${crypto.randomBytes(6).toString("hex")}`;
          const target = this.primaryPhone();
          if (target) {
            target.send({ type: "camera_request", id: reqId, goal: dec.goal, prompt: text.slice(0, 240), auto });
          }
          return {
            handled: true,
            reply: auto
              ? `我看一眼画面会更准，已经在你手机上拉起镜头了（${dec.goal}），对准拍一帧发过来我马上告诉你。`
              : `这个我看一眼画面会更准，手机上方已经放好了「📷 拍一帧给它」按钮，方便的话点一下拍给我看看？`,
          };
        }
        return null;
      },
    });

    this.clock = new CloudClock(this.store, {
      isPrivacyOn: () => this.privacyOnState,
      onlinePhones: () => this.gateway.onlinePhones(),
      calendarItems: (now) => this.perception.getCalendarItems(now),
      rainHintForBrief: (slot) => {
        const w = briefRainWindow(slot);
        return w ? rainForBrief(w[0], w[1], slot.at) : null;
      },
      gmailTitlesForBrief: () =>
        this.store.openAsks(10).filter((a) => a.kind === "gmail").map((a) => a.title),
    });

    this.sources = new CloudExternalSources(opts.config, this.store, {
      isPrivacyOn: () => this.privacyOnState,
      isCloudImageEnabled: () => this.cloudImageEnabled,
      onNotifyPhone: (title, text, id) => this.pushNoticeToPhones(id, title, text),
      onAsksChanged: () => this.broadcastAsksToPhones(),
      ...opts.sourceHooks,
    });

    this.gateway = new CloudGateway(opts.config, {
      isPrivacyOn: () => this.privacyOnState,
      isWatchPrivacyOn: () => this.privacyOnState || this.zonePrivacyActive,
      onZonePrivacyState: (_client, msg) => {
        const next = msg.active === true;
        if (this.zonePrivacyActive !== next) {
          this.zonePrivacyActive = next;
          this.syncWatchesPrivacy();
        }
      },
      onDownstreamZoneOverride: () => {
        if (this.zonePrivacyActive) {
          this.zonePrivacyActive = false;
          this.syncWatchesPrivacy();
        }
      },
      isOfflineShotBlocked: (shotAt) => {
        if (this.zonePrivacyActive) return "自动隐私地点内截屏不上传云端，已留待离开或电脑开机";
        return this.perception.offlineShotWorkBlockReason(shotAt);
      },
      isCloudImageEnabled: () => this.cloudImageEnabled,
      isCloudVoiceEnabled: () => this.opts.config.cloudVoiceEnabled,
      onPhoneReady: (client) => {
        this.sendAsksToPhone(client);
        this.clock.flushCatchupToPhone(client, Date.now());
        this.perception.requestCalendarRefresh(client);
      },
      onPhoneClosed: (client) => {
        this.chat.dropVoiceSession(client.id);
      },
      onPhoneMessage: (client, msg, body, ctx) => this.onPhoneMessage(client, msg, body, ctx),
      onCloudImage: async (client, img) => {
        const res = await this.sources.analyzeOfflineScreenshot(img);
        if (res.ok && res.offered) {
          client.send({ type: "notice", id: `shot-ack:${img.itemId}`, title: "截图已看懂", text: `发现可能要办的事，已挂进「等你点头」：${res.summary?.slice(0, 60) ?? ""}` });
        }
      },
      onEdgeOnline: (send, meta) => {
        const sentIds = this.clock.consumeLegacySentIds();
        if (sentIds.length) this.gateway.sendToEdge({ t: "timed_sent", ids: sentIds });
        send({
          t: "cloud_hello",
          version: CLOUD_CORE_VERSION,
          capabilities: this.capabilities(),
          health: this.healthMetrics(),
          ...(meta ? {
            edgeRole: meta.role,
            primaryPcId: this.gateway.primaryPcId,
            peers: this.gateway.onlineEdgePeers(),
          } : {}),
        });
        send({ t: "cloud_sync_state", payload: this.buildSyncState() });
      },
      onEdgeOffline: () => {
        this.refreshTimezone();
      },
      onDeviceTzChanged: () => this.refreshTimezone(),
      onEdgeMessage: (msg, send, meta) => this.onEdgeMessage(msg, send, meta),
      onLegacyTimedSet: (phoneId, items) => this.clock.setLegacyTimed(phoneId, items),
      onPhonesSynced: (phones) => {
        this.store.setKv("synced_phones_json", JSON.stringify(phones));
      },
      hasCloudAsk: (id) => !!id && this.store.openAsks(50).some((a) => a.id === id),
    });

    try {
      const savedRaw = this.store.getKv("synced_phones_json");
      if (savedRaw) {
        const list = JSON.parse(savedRaw) as { id?: unknown; name?: unknown; tokenSha256?: unknown; key?: unknown }[];
        if (Array.isArray(list)) {
          const cfgById = new Map(opts.config.phones.map((p) => [p.id, p]));
          const syncedIds = new Set<string>();
          for (const p of list) {
            if (!p || typeof p.id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(p.id)) continue;
            const sha = String(p.tokenSha256 ?? "").trim().toLowerCase();
            if (!/^[0-9a-f]{64}$/.test(sha)) continue;
            syncedIds.add(p.id);
            const fromCfg = cfgById.get(p.id);
            const key = typeof p.key === "string" && Buffer.from(p.key, "base64").length === 32
              ? p.key
              : fromCfg?.key;
            this.gateway.registerPhone({
              id: p.id,
              name: String(p.name || fromCfg?.name || "手机").slice(0, 40),
              tokenSha256: sha,
              ...(key ? { key } : {}),
            });
          }
          for (const id of cfgById.keys()) {
            if (!syncedIds.has(id)) this.gateway.revokePhone(id);
          }
        }
      }
    } catch {  }
  }

  get wsPort(): number { return this.gateway.port; }
  get httpHealthPort(): number { return this.healthPort; }

  capabilities(): string[] {
    const caps = ["chat", "todos", "clock", "outbox", "perception", "work_queue", "parcel_screen", "chat_sticker", "profile_card", "ar_sync"];
    if (this.opts.config.cloudVoiceEnabled) caps.push("voice");
    if (this.cloudImageEnabled) caps.push("cloud_vision");
    if (this.opts.config.cloudGmailEnabled) caps.push("gmail");
    if (this.opts.config.cloudPublicWatchEnabled) caps.push("public_notices");
    if (ranaConfig()) caps.push("rana");
    return caps;
  }

  healthMetrics(now = Date.now()): CloudHealthMetrics {
    const mem = process.memoryUsage();
    return {
      uptimeSec: this.startedAt ? Math.max(0, Math.round((now - this.startedAt) / 1000)) : 0,
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      phoneOnlineCount: this.gateway.onlinePhones().length,
      edgeOnline: this.gateway.pcOnline,
      edgeOnlineCount: this.gateway.onlineEdgeCount,
      primaryPcId: this.gateway.primaryPcId,
      openTodos: this.store.openTodos(200).length,
      queuedWorkJobs: this.store.queuedWorkJobs(50).length,
      openAsks: this.store.openAsks(50).length,
      privacyOn: this.privacyOnState,
      capabilities: this.capabilities(),
      now,
    };
  }

  private primaryPhone(): CloudPhoneClient | undefined {
    const all = this.gateway?.onlinePhones() ?? [];
    return all.find((p) => p.deviceKind !== "watch") ?? all[0];
  }

  refreshTimezone(now = Date.now()): string {
    const r = resolveCloudTimezone({
      pcTz: this.store.getKv("pc_effective_tz") ?? "",
      pcMode: this.store.getKv("pc_tz_mode") === "manual" ? "manual" : "auto",
      pcOnline: this.gateway?.pcOnline ?? false,
      devices: (this.gateway ? this.gateway.onlinePhones() : []).map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.deviceKind,
        tz: p.deviceTz,
      })),
      defaultTz: (process.env.PARTITA_TZ || "").trim() || "Asia/Shanghai",
      now,
    });
    const prev = getAppTimeZone();
    if (applyExternalTimeZone(r.tz, r.reason, now)) {
      console.log(`[云端时区] ${prev} → ${r.tz}（${r.reason}）`);
    }
    return r.tz;
  }

  async start(): Promise<{ wsPort: number; healthPort: number }> {
    this.startedAt = Date.now();
    const wsPort = await this.gateway.start();
    this.refreshTimezone(this.startedAt);
    if (this.opts.config.healthPort >= 0) {
      await this.startHealthHttp(this.opts.config.healthPort);
    }
    if (!this.opts.disableTimers) {
      this.clock.start(10_000);
      this.sources.start();
      this.calTimer = setInterval(() => {
        for (const p of this.gateway.onlinePhones()) this.perception.requestCalendarRefresh(p);
      }, 5 * 60_000);
      this.calTimer.unref?.();
    }
    return { wsPort, healthPort: this.healthPort };
  }

  async stop(): Promise<void> {
    this.clock.stop();
    this.sources.stop();
    if (this.calTimer) { clearInterval(this.calTimer); this.calTimer = null; }
    await this.gateway.stop();
    await new Promise<void>((resolve) => {
      if (!this.healthServer) return resolve();
      this.healthServer.close(() => resolve());
      this.healthServer = null;
    });
    this.store.close();
  }

  private async startHealthHttp(port: number): Promise<void> {
    if (port === 0 && !this.opts.config.allowPlainWsForTest) return;
    this.healthServer = http.createServer((req, res) => {
      if (req.url === "/healthz") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: true, ...this.healthMetrics() }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve, reject) => {
      this.healthServer!.once("error", reject);
      this.healthServer!.listen(port, "127.0.0.1", () => {
        const addr = this.healthServer!.address();
        this.healthPort = typeof addr === "object" && addr ? addr.port : port;
        resolve();
      });
    });
  }

  private async onPhoneMessage(
    client: CloudPhoneClient,
    msg: PhoneToBrain,
    body: Buffer,
    ctx: { pcOnline: boolean },
  ): Promise<void> {
    const now = Date.now();
    switch (msg.type) {
      case "where": {
        const mirrored = this.perception.ingest(client, msg, now);
        if (ctx.pcOnline && mirrored) {
          this.gateway.forwardPhoneEventToEdge(client.id, client.name, mirrored);
        } else if (!ctx.pcOnline && !this.privacyOnState) {
          this.checkOfflineParcelGeofence(msg, now);
        }
        return;
      }
      case "usage":
      case "app_time":
      case "steps":
      case "bluetooth":
      case "health":
      case "calendar_changed":
      case "calendar_result":
      case "notification":
      case "parcel_screen": {
        const mirrored = this.perception.ingest(client, msg, now);
        if (ctx.pcOnline && mirrored) {
          this.gateway.forwardPhoneEventToEdge(client.id, client.name, mirrored);
        }
        return;
      }
      case "calendar_write_result": {
        if (ctx.pcOnline) {
          this.gateway.forwardPhoneEventToEdge(client.id, client.name, msg as unknown as Record<string, unknown>);
        }
        return;
      }
      case "notice_shown": {
        const at = client.toLocalTime(Number(msg.at) || now);
        this.clock.onNoticeShown(String(msg.id ?? ""), at, String(msg.seen ?? ""));
        if (ctx.pcOnline) {
          this.gateway.forwardPhoneEventToEdge(client.id, client.name, { ...msg, at } as unknown as Record<string, unknown>);
        }
        return;
      }
      case "chat_text": {
        const res = await this.chat.handleText(msg.text, {
          channel: "phone_text",
          pcOnline: ctx.pcOnline,
          privacyOn: this.privacyOnState,
          now,
        });
        if (res.reply) client.send({ type: "talk_text", text: res.reply, done: true });
        return;
      }
      case "camera_look": {
        if (this.privacyOnState) {
          client.send({ type: "talk_text", text: "隐私模式开着，摄像头画面已拦截。", done: true });
          return;
        }
        const imgBuf = body.length > 0 ? body : (msg.dataB64 ? Buffer.from(msg.dataB64, "base64") : Buffer.alloc(0));
        if (imgBuf.length === 0 || imgBuf.length > 900 * 1024) {
          client.send({ type: "talk_text", text: imgBuf.length === 0 ? "没收到画面内容，请重新拍一帧。" : "画面超过传输上限，请重试。", done: true });
          return;
        }
        const mime = typeof msg.mime === "string" && msg.mime ? msg.mime : "image/jpeg";
        const prompt = typeof msg.prompt === "string" ? msg.prompt.trim().slice(0, 240) : "";
        this.lastPhoneCameraAt = now;
        if (ctx.pcOnline) {
          const forwarded = this.gateway.forwardPhoneEventToEdge(client.id, client.name, {
            type: "camera_look",
            mime,
            dataB64: imgBuf.toString("base64"),
            ...(prompt ? { prompt } : {}),
            at: now,
          });
          if (forwarded) return;
        }
        const res = await this.sources.analyzeCameraLookOffline({ mime, data: imgBuf, ...(prompt ? { prompt } : {}) });
        client.send({ type: "talk_text", text: res.reply, done: true });
        for (const peer of this.gateway.onlinePhones()) {
          if (peer.id !== client.id && peer.deviceKind === "watch") {
            peer.send({
              type: "camera_ambient_note",
              id: Math.floor(now % 1_000_000_000),
              at: now,
              title: prompt ? prompt.slice(0, 16) : "手机镜头结果",
              summary: res.reply.slice(0, 260),
              scene: "auto",
              trigger: "command",
              mandatory: true,
            });
          }
        }
        return;
      }
      case "camera_ambient_state": {
        if (ctx.pcOnline) {
          this.gateway.forwardPhoneEventToEdge(client.id, client.name, {
            type: "camera_ambient_state",
            active: msg.active === true,
            scene: msg.scene ?? "auto",
            at: now,
          });
        }
        return;
      }
      case "camera_ambient_frame": {
        if (this.privacyOnState) return;
        const imgBuf = body.length > 0 ? body : (msg.dataB64 ? Buffer.from(msg.dataB64, "base64") : Buffer.alloc(0));
        if (imgBuf.length === 0 || imgBuf.length > 900 * 1024) return;
        const mime = typeof msg.mime === "string" && msg.mime ? msg.mime : "image/jpeg";
        const scene: CameraAmbientScene = msg.scene === "classroom" || msg.scene === "outing" || msg.scene === "social" || msg.scene === "desk" ? msg.scene : "auto";
        const trigger = msg.trigger === "slide_flip" || msg.trigger === "gaze_dwell" || msg.trigger === "speech_cue" || msg.trigger === "command" || msg.trigger === "periodic_check"
          ? msg.trigger
          : "gaze_dwell";
        const mandatory = msg.mandatory === true || trigger === "command";
        this.lastPhoneCameraAt = now;
        if (ctx.pcOnline) {
          const forwarded = this.gateway.forwardPhoneEventToEdge(client.id, client.name, {
            type: "camera_ambient_frame",
            mime,
            dataB64: imgBuf.toString("base64"),
            trigger,
            scene,
            ...(msg.cueText ? { cueText: String(msg.cueText).slice(0, 140) } : {}),
            mandatory,
            ...(msg.sensorSource ? { sensorSource: msg.sensorSource } : {}),
            at: now,
          });
          if (forwarded) return;
        }
        const off = await this.sources.analyzeAmbientFrameOffline({
          mime,
          data: imgBuf,
          scene,
          cueText: msg.cueText,
          mandatory,
        });
        if (off.ok && off.summary) {
          const notePayload = {
            type: "camera_ambient_note" as const,
            id: Math.floor(now % 1_000_000_000),
            at: now,
            title: off.title || "云端眼镜预演",
            summary: off.summary,
            scene,
            trigger,
            mandatory,
          };
          client.send(notePayload);
          for (const peer of this.gateway.onlinePhones()) {
            if (peer.id !== client.id && peer.deviceKind === "watch") peer.send(notePayload);
          }
        } else if (mandatory && off.reply) {
          const errPayload = {
            type: "camera_ambient_note" as const,
            id: Math.floor(now % 1_000_000_000),
            at: now,
            title: "云端暂未看成",
            summary: off.reply,
            scene,
            trigger,
            mandatory: true,
          };
          client.send(errPayload);
          for (const peer of this.gateway.onlinePhones()) {
            if (peer.id !== client.id && peer.deviceKind === "watch") peer.send(errPayload);
          }
        }
        return;
      }
      case "watch_remote_snap": {
        if (this.privacyOnState) {
          client.send({ type: "answer_result", ok: false, text: "隐私模式开着，摄像头已拦截" });
          return;
        }
        if (ctx.pcOnline) {
          const forwarded = this.gateway.forwardPhoneEventToEdge(client.id, client.name, {
            type: "watch_remote_snap",
            scene: msg.scene ?? "auto",
            at: now,
          });
          if (forwarded) {
            client.send({ type: "answer_result", ok: true, text: "已通过电脑通知手机拍 1 帧" });
            return;
          }
        }
        const other = this.gateway.onlinePhones().find((p) => p.id !== client.id);
        if (other) {
          const reqId = `wcam_${crypto.randomBytes(5).toString("hex")}`;
          other.send({ type: "camera_request", id: reqId, goal: "手表遥控看一眼", auto: true });
          client.send({ type: "answer_result", ok: true, text: "已通知手机拉起镜头拍一帧" });
        } else {
          client.send({ type: "answer_result", ok: false, text: "手机当前未连线，暂无法遥控拍照" });
        }
        return;
      }
      case "watch_meeting": {
        const on = msg.on === true;
        if (ctx.pcOnline) {
          const forwarded = this.gateway.forwardPhoneEventToEdge(client.id, client.name, {
            type: "watch_meeting",
            on,
            at: now,
          });
          if (forwarded) {
            client.send({
              type: "answer_result",
              ok: true,
              text: on ? "已同步电脑进入「开会」状态，散会后会自动在本机整理纪要与待办" : "已同步电脑散会，几分钟内自动整理纪要与待办",
            });
            return;
          }
        }
        client.send({
          type: "answer_result",
          ok: true,
          text: on ? "电脑离线，手表已开始本地录音缓存，恢复连接后自动补传" : "已停止本次开会录音，连上电脑后自动补传",
        });
        return;
      }
      case "talk":
      case "talk_audio":
        await this.chat.handleManualVoiceMessage(client, msg, body, {
          voiceEnabled: this.opts.config.cloudVoiceEnabled,
          privacyOn: this.privacyOnState,
          pcOnline: ctx.pcOnline,
        });
        return;
      case "answer":
        this.handlePhoneAnswer(client, msg, now);
        return;
      case "sync_dashboard":
        this.sendAsksToPhone(client);
        this.sendCloudTodosToPhone(client, now);
        return;
      case "todo_action":
        this.handleOfflineTodoAction(client, msg, now);
        return;
      default:
        return;
    }
  }

  private sendCloudTodosToPhone(client: CloudPhoneClient, now = Date.now()): void {
    const items = this.store.openTodos(40).map((t, idx) => {
      const m = /^pc:todo:(\d+)$/.exec(t.externalKey ?? "");
      const numId = m ? Number(m[1]) : (idx + 1);
      return {
        id: numId,
        what: t.what,
        dueAt: t.dueAt || "",
        origin: "told" as const,
        watched: false,
      };
    });
    client.send({ type: "todos_sync", items, rev: Math.floor(now % 1_000_000_000), at: now });
  }

  private handleOfflineTodoAction(
    client: CloudPhoneClient,
    m: Extract<PhoneToBrain, { type: "todo_action" }>,
    now: number,
  ): void {
    if (m.op === "add") {
      const what = String(m.what ?? "").trim();
      if (!what) {
        client.send({ type: "answer_result", ok: false, text: "待办内容不能为空" });
        return;
      }
      const dueAt = String(m.dueAt ?? "");
      this.store.upsertTodo({
        externalKey: `cloud:phone:${now}:${Math.random().toString(36).slice(2, 6)}`,
        what,
        dueAt,
        discharge: dueAt ? "at_time" : "anytime",
        source: "手机离线记下",
        createdAt: now,
        updatedAt: now,
        origin: "cloud",
      });
      this.clock.tick(now);
      this.sendCloudTodosToPhone(client, now);
      client.send({ type: "answer_result", ok: true, text: "电脑离线，已先记进云端待办" });
      return;
    }
    const reqId = String(m.id ?? "").trim();
    const target = this.store.openTodos(100).find((t, idx) => {
      if (t.id === reqId) return true;
      const pm = /^pc:todo:(\d+)$/.exec(t.externalKey ?? "");
      if (pm && pm[1] === reqId) return true;
      return String(idx + 1) === reqId;
    });
    if (!target) {
      this.sendCloudTodosToPhone(client, now);
      client.send({ type: "answer_result", ok: false, text: "云端未找到对应待办，已刷新列表" });
      return;
    }
    const state = m.op === "done" ? "done" : "dropped";
    this.store.markTodoState(target.id, state, now);
    this.sendCloudTodosToPhone(client, now);
    client.send({ type: "answer_result", ok: true, text: state === "done" ? "已先在云端销账" : "已先在云端取消" });
  }

  private handlePhoneAnswer(client: CloudPhoneClient, m: Extract<PhoneToBrain, { type: "answer" }>, now: number): void {
    if (m.kind === "event") {
      const resolved = this.store.resolveAsk(m.id, m.ok === true);
      if (!resolved) {
        client.send({ type: "answer_result", ok: false, text: "这条待确认已经处理过了" });
        this.sendAsksToPhone(client);
        return;
      }
      if (m.ok) {
        this.store.upsertTodo({
          externalKey: `ask:${resolved.id}`,
          what: resolved.title.replace(/^邮件待办：/, ""),
          dueAt: resolved.dueAt ?? "",
          discharge: resolved.dueAt ? "at_time" : "anytime",
          source: resolved.source || "云端待确认",
          createdAt: now,
          updatedAt: now,
          origin: "cloud",
        });
        this.clock.tick(now);
        this.pushSyncStateToEdge();
        client.send({ type: "answer_result", ok: true, text: `已记进待办：${resolved.title.slice(0, 30)}` });
      } else {
        client.send({ type: "answer_result", ok: true, text: "好，这条先收掉了" });
      }
      this.broadcastAsksToPhones();
      return;
    }
    client.send({ type: "answer_result", ok: false, text: "电脑离线时暂不支持此类桌面卡操作，打开电脑后再点" });
  }

  private buildPhoneAsks(): PhoneAsks {
    const offers = this.store.openAsks(15).map((a) => ({
      id: a.id,
      ask: a.title,
      from: a.source,
      why: a.detail,
    }));
    return { pending: null, offers, meetings: [], replies: [], answers: [] };
  }

  private sendAsksToPhone(client: CloudPhoneClient): void {
    if (this.gateway.pcOnline) return;
    client.send({ type: "asks", ...this.buildPhoneAsks() });
  }

  private broadcastAsksToPhones(): void {
    if (this.gateway.pcOnline) return;
    this.gateway.broadcastToPhones({ type: "asks", ...this.buildPhoneAsks() });
  }

  private pushNoticeToPhones(id: string, title: string, text: string, now = Date.now()): void {
    if (this.privacyOnState) return;
    this.store.enqueueDelivery({ id, kind: "inform", title, text }, now);
    let sent = false;
    for (const p of this.gateway.onlinePhones()) {
      if (p.send({ type: "notice", id, title, text })) sent = true;
    }
    if (sent) this.store.markDeliverySent(id, "云端实时推送", now);
  }

  private buildSyncState(now = Date.now()): CloudSyncStatePayload {
    return {
      todos: this.store.listTodos(200),
      workJobs: this.store.listWorkJobs(30),
      asks: this.store.openAsks(30),
      privacy: this.privacyOnState,
      health: this.healthMetrics(now),
      syncedAt: now,
    };
  }

  private pushSyncStateToEdge(): void {
    if (!this.gateway.pcOnline) return;
    this.gateway.broadcastToEdges({ t: "cloud_sync_state", payload: this.buildSyncState() });
  }

  private onEdgeMessage(
    msg: EdgeToCloudMsg,
    send: (m: CloudToEdgeMsg) => boolean,
    meta?: { pcId: string; role: "primary" | "standby" },
  ): void {
    const now = Date.now();
    switch (msg.t) {
      case "edge_hello": {
        if (meta?.pcId) {
          this.gateway.updateEdgeMeta(meta.pcId, {
            pcName: msg.pcName,
            priority: msg.priority,
            capabilities: msg.capabilities,
          });
        }
        const role = meta?.pcId ? this.gateway.edgeRoleOf(meta.pcId) : undefined;
        send({
          t: "cloud_hello",
          version: CLOUD_CORE_VERSION,
          capabilities: this.capabilities(),
          health: this.healthMetrics(now),
          ...(role ? {
            edgeRole: role,
            primaryPcId: this.gateway.primaryPcId,
            peers: this.gateway.onlineEdgePeers(),
          } : {}),
        });
        send({ t: "cloud_sync_state", payload: this.buildSyncState(now) });
        this.gateway.pushPhoneOnlineToEdge();
        const live = this.gateway.onlinePhones()[0];
        if (live) {
          for (const ev of this.perception.cachedEvents()) {
            send({ t: "cloud_phone_event", phoneId: live.id, phoneName: live.name, msg: ev });
          }
        }
        return;
      }
      case "edge_sync_pull":
        send({ t: "cloud_sync_state", payload: this.buildSyncState(now) });
        return;
      case "edge_privacy":
        this.applyPrivacy(msg.on === true, now);
        return;
      case "edge_sync_push": {
        const p = msg.payload ?? {};
        if (typeof p.privacy === "boolean") this.applyPrivacy(p.privacy, now);
        if (typeof p.cloudImageEnabled === "boolean") {
          this.cloudImageEnabled = p.cloudImageEnabled;
          this.store.setKv("cloud_image_enabled", p.cloudImageEnabled ? "1" : "0", now);
          this.gateway.notifyPhonesPcState();
        }
        if (p.cameraAutoMode === "off" || p.cameraAutoMode === "ask" || p.cameraAutoMode === "auto") {
          this.cameraAutoMode = p.cameraAutoMode;
          this.store.setKv("camera_auto_mode", p.cameraAutoMode, now);
        }
        if (typeof p.effectiveTz === "string" && p.effectiveTz.trim()) {
          this.store.setKv("pc_effective_tz", p.effectiveTz.trim().slice(0, 64), now);
          this.store.setKv("pc_tz_mode", p.tzMode === "manual" ? "manual" : "auto", now);
          this.refreshTimezone(now);
        }
        if (typeof p.persona === "string" && p.persona.trim()) {
          this.store.setKv("persona", p.persona.trim().slice(0, 3000), now);
        }
        if (Array.isArray(p.timetable)) {
          this.store.setJsonKv("timetable", p.timetable.slice(0, 80), now);
        }
        if (Array.isArray(p.todos)) {
          for (const t of p.todos.slice(0, 200)) {
            const synced = this.store.upsertTodo({ ...t, origin: "pc" });
            if (synced.dueAt === t.dueAt && t.holdUntil !== undefined) this.clock.setTodoHold(synced.id, t.dueAt, t.holdUntil, now);
          }
        }
        if (Array.isArray(p.memories)) {
          for (const m of p.memories.slice(0, 150)) {
            this.store.upsertMemory(m);
          }
        }
        if (Array.isArray(p.parcels)) {
          this.store.setJsonKv("parcels", p.parcels.slice(0, 60), now);
        }
        if (Array.isArray(p.parcelStations)) {
          this.store.setJsonKv("parcel_stations", p.parcelStations.slice(0, 30), now);
        }
        this.clock.tick(now);
        const stateMsg: CloudToEdgeMsg = { t: "cloud_sync_state", payload: this.buildSyncState(now) };
        if (this.gateway.broadcastToEdges(stateMsg) === 0) send(stateMsg);
        return;
      }
      case "edge_work_claim": {
        this.store.claimWorkJob(msg.jobId, now);
        const stateMsg: CloudToEdgeMsg = { t: "cloud_sync_state", payload: this.buildSyncState(now) };
        if (this.gateway.broadcastToEdges(stateMsg) === 0) send(stateMsg);
        return;
      }
      case "edge_work_result": {
        const done = this.store.finishWorkJob(msg.jobId, msg.ok === true, msg.summary || "", now);
        if (done) {
          this.pushNoticeToPhones(
            `workdone:${done.id}`,
            msg.ok ? "电脑活办完了" : "电脑活没办成",
            `${done.title}：${done.resultSummary || (msg.ok ? "已完成" : "执行失败")}`,
            now,
          );
        }
        const stateMsg: CloudToEdgeMsg = { t: "cloud_sync_state", payload: this.buildSyncState(now) };
        if (this.gateway.broadcastToEdges(stateMsg) === 0) send(stateMsg);
        return;
      }
      case "edge_rana_get": {
        if (this.privacyOnState) { send({ t: "cloud_rana_result", id: msg.id, ok: false, status: 0, error: "隐私模式开着" }); return; }
        void ranaGet(msg.path, msg.query ?? {}).then((r) => { send({ t: "cloud_rana_result", id: msg.id, ...r }); })
          .catch(() => { send({ t: "cloud_rana_result", id: msg.id, ok: false, status: 0, error: "云端转发出错" }); });
        return;
      }
      case "edge_phone_reply": {
        const target = this.gateway.phoneById(msg.phoneId);
        const text = String(msg.text || "").trim().slice(0, 1500);
        if (target && text) {
          target.send({ type: "talk_text", text, done: true });
        }
        return;
      }
      case "edge_phone_camera_req": {
        if (this.privacyOnState) return;
        const target = msg.phoneId ? this.gateway.phoneById(msg.phoneId) : this.primaryPhone();
        if (target) {
          target.send({
            type: "camera_request",
            id: msg.id,
            goal: msg.goal,
            ...(msg.prompt ? { prompt: msg.prompt } : {}),
            auto: msg.auto === true,
          });
        }
        return;
      }
      case "edge_phone_ambient_pull": {
        if (this.privacyOnState) return;
        const target = msg.phoneId ? this.gateway.phoneById(msg.phoneId) : this.primaryPhone();
        if (target) {
          target.send({
            type: "camera_ambient_pull",
            id: msg.id,
            scene: msg.scene,
            cueText: msg.cueText,
            trigger: msg.trigger,
          });
        }
        return;
      }
      case "edge_phone_ambient_note": {
        const target = this.gateway.phoneById(msg.phoneId) ?? this.primaryPhone();
        if (target && msg.note?.summary) {
          target.send({
            type: "camera_ambient_note",
            ...msg.note,
          });
        }
        return;
      }
    }
  }

  private getSyncedParcels(): ParcelRecord[] {
    const raw = this.store.getJsonKv<CloudParcelRecord[]>("parcels", []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && typeof p.id === "string" && (p.status === "waiting_arrival" || p.status === "ready_for_pickup" || p.status === "picked_up"))
      .map((p) => ({ ...p, origins: ["manual" as const], lastNote: "" }));
  }

  private getSyncedParcelStations(): CloudParcelStationSpot[] {
    const raw = this.store.getJsonKv<CloudParcelStationSpot[]>("parcel_stations", []);
    if (!Array.isArray(raw)) return [];
    return raw.filter((s) => s && typeof s.station === "string" && Number.isFinite(s.lat) && Number.isFinite(s.lon));
  }

  private checkOfflineParcelGeofence(
    msg: Extract<PhoneToBrain, { type: "where" }>,
    now: number,
  ): void {
    const parcels = this.getSyncedParcels();
    if (!parcels.some((p) => p.status === "ready_for_pickup")) return;
    const hit = matchParcelGeofence(parcels, this.getSyncedParcelStations(), {
      labels: [msg.place],
      lat: msg.lat,
      lon: msg.lon,
      accuracyM: msg.accuracyM,
    });
    if (!hit || !hit.matched.length) return;
    const key = hit.matched.map((m) => m.id).sort().join(",");
    const prev = this.parcelGeofenceCooldown.get(key) ?? 0;
    if (now - prev < 45 * 60_000) return;
    this.parcelGeofenceCooldown.set(key, now);
    const text = formatParcelGeofenceMessage(hit.matched, hit.spotLabel);
    this.pushNoticeToPhones(`parcel_geo:${key}:${Math.floor(now / 60_000)}`, "快递取件管家", text, now);
  }

  private syncWatchesPrivacy(): void {
    const watchOn = this.privacyOnState || this.zonePrivacyActive;
    for (const p of this.gateway.onlinePhones()) {
      if (p.deviceKind === "watch") {
        p.send({ type: "privacy", on: watchOn });
      }
    }
  }

  private applyPrivacy(on: boolean, now: number): void {
    this.privacyOnState = on;
    setPrivacy(on);
    this.store.setKv("privacy", on ? "1" : "0", now);
    for (const p of this.gateway.onlinePhones()) {
      p.send({ type: "privacy", on: p.deviceKind === "watch" ? (on || this.zonePrivacyActive) : on });
    }
    this.gateway.broadcastToEdges({ t: "cloud_privacy", on });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const cfgPath = process.argv[2] || process.env.PARTITA_CLOUD_CONFIG || path.resolve("cloud-config.json");
  const dataDir = process.env.PARTITA_DATA_DIR || path.dirname(path.resolve(cfgPath));
  const config = loadCloudConfig(cfgPath);
  const srv = new CloudCoreServer({ config, dataDir });
  srv.start().then(({ wsPort, healthPort }) => {
    const m = srv.healthMetrics();
    console.log(`[云端核心] 已启动 v${CLOUD_CORE_VERSION}：wss=${config.host}:${wsPort}，health=127.0.0.1:${healthPort}，初始 RSS=${m.rssMb}MB`);
  }).catch((e) => {
    console.error("[云端核心] 启动失败：", e);
    process.exit(1);
  });
  const shutdown = () => { void srv.stop().finally(() => process.exit(0)); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
