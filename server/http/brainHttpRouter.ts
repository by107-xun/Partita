import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { modelPath } from "../paths";
import { loadOwner, resolveSpeakerModelPath, speakerModelStatus } from "../speaker";
import { verifyPairedPhoneHttpAuth } from "../phone/pairing";
import {
  assertRelation,
  getEntityGraphSnapshot,
  invalidateEdge,
  type EntityKind,
} from "../memory/entityGraph";
import {
  deleteVoiceMacro,
  executeVoiceMacro,
  listVoiceMacros,
  toggleVoiceMacro,
  upsertVoiceMacro,
} from "../voice/voiceMacros";
import { handleAdapterHttpRequest } from "../adapters/wishFlow";
import { handleChannelHttpRequest } from "../channels/ingest";
import { handleQqHttpRequest } from "../channels/qqConnector";
import { handleCharacterHttpRequest } from "../character/core";
import { handleDailyBriefingHttpRequest, type DailyBriefing } from "../context/dailyBriefing";
import { handleDeskScreenHttpRequest } from "../deskScreen";
import { handleDesktopGuideHttpRequest } from "../desktopGuide/guideService";
import { handleAirGestureHttpRequest } from "../devices/airGesture";
import { handleDeviceToolsSchemaHttpRequest } from "../devices/deviceToolSchema";
import { handleDeviceHttpRequest } from "../devices/manifest";
import { handleProtocolBridgeHttpRequest } from "../devices/protocolBridge";
import { handleSmartHomeHttpRequest } from "../devices/smartHome";
import { handleArCompanionHttpRequest } from "../embodiment/arPage";
import { handleVrchatOscHttpRequest } from "../embodiment/vrchatOsc";
import { handleSystemDiagnosticsHttpRequest } from "../eventLoopWatchdog";
import { handleGameTeammateHttpRequest } from "../gameTeammate/teammateService";
import { handleGameCompanionHttpRequest } from "../games/gameCompanion";
import { handleAutonomyMatrixHttpRequest } from "../goals/autonomyMatrix";
import { handlePrepCardsHttpRequest } from "../goals/prepCards";
import { handleTodoCyclesHttpRequest } from "../goals/recurringTodos";
import { handleAutoAdvanceHttpRequest } from "../goals/todoAutoAdvance";
import { handleTodoLifecycleSchemaHttpRequest } from "../goals/todoLifecycleSchema";
import { handleSmartWatchersHttpRequest } from "../goals/smartWatchers";
import { handleLifeGoalPlansHttpRequest } from "../life/goalPlans";
import { handlePartitaContextMcpHttpRequest } from "../mcp/partitaContextHttp";
import { getCliHandsHealth } from "../hands";
import { keyViews, saveKey, type KeyProvider } from "../modelSetup/apiKeys";
import { downloadMissingVoiceModels, getVoiceDownloadState, inspectVoiceModelsReadiness, type VoiceModelId } from "../modelSetup/voiceModels";
import { handlePetLifeHttpRequest } from "../life/petLife";
import { handleMultiPersonaHttpRequest } from "../life/multiPersonaStage";
import type { RichBubbleCard } from "../../shared/protocol";
import { handleLiveSessionDigestHttpRequest } from "../live/sessionLiveDigest";
import { handleMatterHttpRequest } from "../matters/store";
import { handleParcelHttpRequest } from "../parcels/store";
import { handleItemLocationHttpRequest } from "../vision/itemLocationMemory";
import { handleCampaignHttpRequest } from "../workspace/campaignView";
import { handleCompanionStyleHttpRequest } from "../life/companionStyle";
import { handleEnergyRhythmHttpRequest } from "../life/energyRhythm";
import { handleLeaveHomeCheckHttpRequest } from "../life/leaveHomeCheck";
import { handleWellnessGuardrailHttpRequest } from "../life/wellnessGuardrail";
import { handlePreMeetHttpRequest } from "../social/preMeetBrief";
import {
  formatContinuityMobilePush,
  handleWorkContinuityHttpRequest,
  registerContinuityCard,
} from "../devices/workContinuity";
import { pushPhoneNotice } from "../phone/notice";
import { handleMemoryTransparencyHttpRequest } from "../memory/memoryTransparency";
import { handleSecondBrainExportHttpRequest } from "../memory/obsidianExport";
import { handleSoulSnapshotHttpRequest } from "../memory/soulSnapshot";
import { inMeetingNow } from "../screenrec/recorder";
import { envState } from "../state/envState";
import { handlePetSoulHttpRequest } from "../relationship";
import { handleReportsHttpRequest } from "../reports/periodicReports";
import { handleFinanceLogisticsHttpRequest } from "../reports/financeLogisticsDigest";
import { handleCalendarIcsHttpRequest } from "../schedule/icsExport";
import { handleTunnelWatchHttpRequest } from "../phone/tunnelWatch";
import { servePublishedCardShare } from "../social/profileCard";
import { handleSystemBackupHttpRequest } from "../system/backup";
import { handleDiagnosticsExportHttpRequest } from "../system/diagnosticsExport";
import { handleDbStorageHttpRequest } from "../maintenance/dbHealth";
import { handleModuleManagerHttpRequest } from "../system/moduleManager";
import { handleSystemHealthHttpRequest } from "../system/selfHeal";
import { handlePetStickerHttpRequest } from "../wechat/stickers";
import { handleSemanticPlaceHttpRequest } from "../whereSemantic";
import { handleSupervisedExecutorHttpRequest } from "../work/supervisedExecutor";

import { buildContinuityRevisionRichBubble, buildPreviewRichBubble } from "../devices/richBubble";
import { getCachedWeather } from "../weather";
import { openTodos } from "../todos";

export interface BrainHttpRouterDeps {
  pushBriefingEverywhere: (b: DailyBriefing) => void;
  emitMultiPersonaLine?: (p: { text: string; emotion: string; rich: RichBubbleCard }) => void;
  emitRichBubble?: (p: { text: string; emotion?: string; rich: RichBubbleCard }) => void;
}

export async function handleBrainHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BrainHttpRouterDeps,
): Promise<boolean> {
  if (
    (await handleChannelHttpRequest(req, res))
    || (await handleQqHttpRequest(req, res))
    || (await handleProtocolBridgeHttpRequest(req, res))
    || (await handleDeviceHttpRequest(req, res))
    || handleDeviceToolsSchemaHttpRequest(req, res)
    || (await handleSmartHomeHttpRequest(req, res))
    || (await handleSemanticPlaceHttpRequest(req, res))
    || (await handleMatterHttpRequest(req, res))
    || (await handleParcelHttpRequest(req, res))
    || (await handleItemLocationHttpRequest(req, res))
    || (await handleCampaignHttpRequest(req, res, {
      onHandoff: (goal, workspace) => {
        const card = registerContinuityCard({
          title: goal.slice(0, 120),
          stageLabel: "已从课题战役发起续推",
          draftSnippet: workspace ? `关联目录：${workspace}` : "已在跨端任务接力登记，可在电脑或手机端继续批注推进",
          workspace,
        });
        const pushText = formatContinuityMobilePush(card);
        const pushedPhone = pushPhoneNotice(pushText, "课题战役续推", undefined, { id: `camp:${card.id}`, kind: "inform" });
        deps.emitRichBubble?.({
          text: `已将「${card.title.slice(0, 26)}」转入跨端任务接力`,
          emotion: "happy",
          rich: {
            kind: "brief",
            badge: "课题续推",
            title: card.title.slice(0, 42),
            body: workspace ? `工作目录：${workspace}` : "已生成跨端接力卡，可随时在电脑或手机端继续改稿推进",
            stayMs: 7500,
          },
        });
        return {
          ok: true,
          note: pushedPhone ? "已登记跨端接力并同步推到手机" : "已登记跨端接力并在桌面提示",
        };
      },
    }))
    || (await handleCompanionStyleHttpRequest(req, res, () => ({
      inMeetingOrClass: inMeetingNow(),
      activeAppCategory: envState.envCategory,
    })))
    || handleEnergyRhythmHttpRequest(req, res)
    || handleLeaveHomeCheckHttpRequest(req, res)
    || (await handleWellnessGuardrailHttpRequest(req, res))
    || handlePreMeetHttpRequest(req, res)
    || (await handleWorkContinuityHttpRequest(req, res, {
      onApplyRevision: (card, instruction) => {
        const lastFrom = card.notes[card.notes.length - 1]?.fromDevice ?? "phone";
        if (lastFrom !== "pc") {
          const rich = buildContinuityRevisionRichBubble(card, instruction, lastFrom);
          deps.emitRichBubble?.({
            text: `收到${lastFrom === "watch" ? "手表" : "手机"}改稿批注：${instruction}`,
            emotion: "curious",
            rich,
          });
        }
        return { ok: true, note: "已同步桌面接力气泡" };
      },
    }))
    || (await handleMemoryTransparencyHttpRequest(req, res))
    || handleSecondBrainExportHttpRequest(req, res)
    || handleSoulSnapshotHttpRequest(req, res)
    || (await handleModuleManagerHttpRequest(req, res))
    || (await handlePetSoulHttpRequest(req, res))
    || (await handlePetStickerHttpRequest(req, res))
    || (await handleDeskScreenHttpRequest(req, res))
    || (await handleAirGestureHttpRequest(req, res))
    || (await handleDesktopGuideHttpRequest(req, res))
    || (await handleGameTeammateHttpRequest(req, res))
    || handleFinanceLogisticsHttpRequest(req, res)
    || (await handleReportsHttpRequest(req, res))
    || (await handleAutoAdvanceHttpRequest(req, res))
    || (await handleAutonomyMatrixHttpRequest(req, res))
    || handlePrepCardsHttpRequest(req, res)
    || handleLiveSessionDigestHttpRequest(req, res)
    || (await handleTodoCyclesHttpRequest(req, res))
    || (await handleSupervisedExecutorHttpRequest(req, res))
    || (await handleSmartWatchersHttpRequest(req, res))
    || (await handleLifeGoalPlansHttpRequest(req, res))
    || (await handlePartitaContextMcpHttpRequest(req, res))
    || handleTodoLifecycleSchemaHttpRequest(req, res)
    || handleSystemHealthHttpRequest(req, res)
    || (await handleDbStorageHttpRequest(req, res))
    || handleDiagnosticsExportHttpRequest(req, res)
    || (await handleSystemBackupHttpRequest(req, res))
    || (await handleDailyBriefingHttpRequest(req, res, deps.pushBriefingEverywhere))
    || handleCalendarIcsHttpRequest(req, res)
    || handleTunnelWatchHttpRequest(req, res)
    || (await handlePetLifeHttpRequest(req, res))
    || (await handleMultiPersonaHttpRequest(req, res, deps.emitMultiPersonaLine))
    || handleCharacterHttpRequest(req, res)
    || (await handleGameCompanionHttpRequest(req, res))
    || (await handleVrchatOscHttpRequest(req, res))
    || handleArCompanionHttpRequest(req, res)
    || handleSystemDiagnosticsHttpRequest(req, res)
  ) {
    return true;
  }

  const rawUrl = req.url || "";
  if (req.method === "POST" && rawUrl.split("?")[0] === "/api/rich-bubble/preview") {
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 16_384) break;
    }
    let body: { kind?: unknown } = {};
    try { body = raw ? JSON.parse(raw) as { kind?: unknown } : {}; } catch {  }
    const k = body.kind === "todo" || body.kind === "weather" || body.kind === "confirm" ? body.kind : "brief";
    const card = buildPreviewRichBubble(k, {
      weather: getCachedWeather(),
      todos: openTodos(5),
    });
    deps.emitRichBubble?.({ text: card.body || card.title || "富气泡预览", emotion: "happy", rich: card });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ ok: true, card }));
    return true;
  }

  if (req.method === "GET" && rawUrl.split("?")[0] === "/api/hands/health") {
    try {
      const h = await getCliHandsHealth({ force: rawUrl.includes("force=1") });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(h));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  if (req.method === "GET" && rawUrl.split("?")[0] === "/api/memory/entity-graph") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    if (!isLocal) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环读取实体图谱" }));
      return true;
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ ok: true, ...getEntityGraphSnapshot(80) }));
    return true;
  }

  if (req.method === "POST" && rawUrl.split("?")[0] === "/api/memory/entity-graph/assert") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    if (!isLocal) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环写入实体图谱" }));
      return true;
    }
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 16_384) break;
    }
    try {
      const b = JSON.parse(raw || "{}") as {
        subjectKind?: EntityKind;
        subjectName?: string;
        predicate?: string;
        objectKind?: EntityKind;
        objectName?: string;
        objectValue?: string;
      };
      const out = assertRelation({
        subject: { kind: b.subjectKind || "owner", name: b.subjectName || "主人" },
        predicate: String(b.predicate || "related_to"),
        ...(b.objectName?.trim() ? { object: { kind: b.objectKind || "topic", name: b.objectName.trim() } } : {}),
        ...(b.objectValue?.trim() ? { objectValue: b.objectValue.trim() } : {}),
        sourceChannel: "console_manual",
        confidence: 0.95,
      });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify({ ok: Boolean(out), result: out, ...getEntityGraphSnapshot(80) }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  if (req.method === "POST" && rawUrl.split("?")[0] === "/api/memory/entity-graph/invalidate") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    if (!isLocal) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环操作实体图谱" }));
      return true;
    }
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 4096) break;
    }
    let edgeId = 0;
    try { edgeId = Number((JSON.parse(raw || "{}") as { edgeId?: unknown }).edgeId || 0); } catch {  }
    const ok = edgeId > 0 ? invalidateEdge(edgeId) : false;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ ok, ...getEntityGraphSnapshot(80) }));
    return true;
  }

  if (rawUrl.split("?")[0] === "/api/voice-macros" || rawUrl.split("?")[0] === "/api/voice-macros/run") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    if (!isLocal) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环管理自定义口令宏" }));
      return true;
    }
    const cors = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return true;
    }
    const cleanPath = rawUrl.split("?")[0];
    if (req.method === "GET" && cleanPath === "/api/voice-macros") {
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, macros: listVoiceMacros() }));
      return true;
    }
    if (req.method === "DELETE" && cleanPath === "/api/voice-macros") {
      const id = new URL(rawUrl, "http://127.0.0.1").searchParams.get("id") || "";
      const ok = id ? deleteVoiceMacro(id) : false;
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok, macros: listVoiceMacros() }));
      return true;
    }
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 32_768) break;
    }
    try {
      const b = JSON.parse(raw || "{}") as Record<string, unknown>;
      if (req.method === "POST" && cleanPath === "/api/voice-macros/run") {
        const id = String(b.id || "");
        const target = listVoiceMacros().find((m) => m.id === id);
        if (!target) {
          res.writeHead(404, cors);
          res.end(JSON.stringify({ ok: false, error: "未找到该口令宏" }));
          return true;
        }
        const runRes = await executeVoiceMacro(target, {
          petSay: (text, emotion) => deps.emitRichBubble?.({
            text,
            emotion: emotion || "happy",
            rich: { kind: "brief", badge: "口令宏", title: target.name, body: text, stayMs: 7000 },
          }),
        });
        res.writeHead(200, cors);
        res.end(JSON.stringify({ ok: runRes.ok, summary: runRes.summary, spokenReply: runRes.spokenReply, macros: listVoiceMacros() }));
        return true;
      }
      if (req.method === "POST" && cleanPath === "/api/voice-macros") {
        if (b.toggleOnly && typeof b.id === "string") {
          const updated = toggleVoiceMacro(b.id, Boolean(b.enabled));
          res.writeHead(200, cors);
          res.end(JSON.stringify({ ok: Boolean(updated), macros: listVoiceMacros() }));
          return true;
        }
        const saved = upsertVoiceMacro({
          id: typeof b.id === "string" ? b.id : undefined,
          name: String(b.name || ""),
          phrases: Array.isArray(b.phrases) ? b.phrases.map(String) : [],
          enabled: typeof b.enabled === "boolean" ? b.enabled : true,
          steps: Array.isArray(b.steps) ? (b.steps as Parameters<typeof upsertVoiceMacro>[0]["steps"]) : [],
        });
        res.writeHead(200, cors);
        res.end(JSON.stringify({ ok: true, macro: saved, macros: listVoiceMacros() }));
        return true;
      }
    } catch (err) {
      res.writeHead(400, cors);
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      return true;
    }
  }

  if (req.method === "GET" && rawUrl.split("?")[0] === "/api/voice/speaker-status") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    if (!isLocal) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环查询声纹状态" }));
      return true;
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, ...speakerModelStatus() }));
    return true;
  }

  if (req.method === "GET" && rawUrl.split("?")[0] === "/api/models/speaker.onnx") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    const isLan = isLocal || /^(?:10\.|::ffff:10\.|192\.168\.|::ffff:192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|::ffff:172\.(?:1[6-9]|2\d|3[01])\.)/.test(addr);
    if (!isLocal && (!isLan || !verifyPairedPhoneHttpAuth(req.headers, "/api/models/speaker.onnx"))) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许已配对局域网设备拉取离线声纹模型" }));
      return true;
    }
    const fp = resolveSpeakerModelPath().path;
    if (!fs.existsSync(fp)) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "PC 端尚未下载 speaker.onnx" }));
      return true;
    }
    const stat = fs.statSync(fp);
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(stat.size),
      "Cache-Control": "private, max-age=3600",
    });
    fs.createReadStream(fp).pipe(res);
    return true;
  }

  if (req.method === "GET" && rawUrl.split("?")[0] === "/api/voiceprint/owner-embedding") {
    const addr = String(req.socket?.remoteAddress || "");
    const isLocal = /^(?:::1|127\.|::ffff:127\.)/.test(addr);
    if (!isLocal && !verifyPairedPhoneHttpAuth(req.headers, "/api/voiceprint/owner-embedding")) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环或已配对手机读取主人声纹向量" }));
      return true;
    }
    const vec = loadOwner();
    if (!vec) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "尚未录入主人声纹" }));
      return true;
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, dim: vec.length, embedding: Array.from(vec) }));
    return true;
  }

  if (req.method === "GET" && rawUrl.split("?")[0] === "/api/models/voice-readiness") {
    try {
      const readiness = inspectVoiceModelsReadiness();
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ...readiness, download: getVoiceDownloadState() }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  if (req.method === "POST" && rawUrl.split("?")[0] === "/api/models/voice-download") {
    try {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const ch of req) {
        const b = Buffer.isBuffer(ch) ? ch : Buffer.from(ch);
        totalBytes += b.byteLength;
        if (totalBytes > 32_768) {
          res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "请求体过大" }));
          return true;
        }
        chunks.push(b);
      }
      let body: { ids?: VoiceModelId[]; tier?: "core" | "all" } = {};
      if (chunks.length) {
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = {}; }
      }
      void downloadMissingVoiceModels({ ids: body.ids, tier: body.tier });
      res.writeHead(202, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ accepted: true, download: getVoiceDownloadState() }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  if (rawUrl.split("?")[0] === "/api/setup/quick-key") {
    const cors = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return true; }
    const addr = String(req.socket?.remoteAddress || "");
    if (!/^(?:::1|127\.|::ffff:127\.)/.test(addr)) {
      res.writeHead(403, cors);
      res.end(JSON.stringify({ ok: false, error: "仅允许本机回环配置 API Key" }));
      return true;
    }
    if (req.method === "GET") {
      const views = keyViews();
      res.writeHead(200, cors);
      res.end(JSON.stringify({
        ok: true,
        hasAnyChatKey: views.some((k) => k.set && (k.provider === "deepseek" || k.provider === "siliconflow" || k.provider === "dashscope")),
        keys: views,
      }));
      return true;
    }
    if (req.method === "POST") {
      let raw = "";
      for await (const chunk of req) {
        raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        if (raw.length > 8192) break;
      }
      let body: { provider?: unknown; apiKey?: unknown } = {};
      try { body = raw ? JSON.parse(raw) as { provider?: unknown; apiKey?: unknown } : {}; } catch {  }
      const provider = String(body.provider || "deepseek").trim() as KeyProvider;
      const apiKey = String(body.apiKey || "").trim();
      const allowedProviders = new Set<string>(["deepseek", "siliconflow", "dashscope", "mimo"]);
      if (!allowedProviders.has(provider)) {
        res.writeHead(400, cors);
        res.end(JSON.stringify({ ok: false, note: "不支持的模型服务商标识" }));
        return true;
      }
      if (apiKey.length < 16) {
        res.writeHead(400, cors);
        res.end(JSON.stringify({ ok: false, note: "请粘贴完整的 API Key（至少 16 个字符）" }));
        return true;
      }
      const r = await saveKey(provider, apiKey);
      res.writeHead(r.ok ? 200 : 400, cors);
      res.end(JSON.stringify({ ...r, keys: keyViews() }));
      return true;
    }
  }

  if (req.method === "GET" && rawUrl.startsWith("/__card_share/")) {
    servePublishedCardShare(req, res);
    return true;
  }

  return handleAdapterHttpRequest(req, res);
}
