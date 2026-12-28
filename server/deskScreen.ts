import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import QRCode from "qrcode";
import { BRAIN_PORT } from "../shared/protocol";
import { allowedOrigin, isLoopback, tokenMatches } from "./access";
import { getEnvironmentState } from "./devices/envState";
import { getSpatialContinuitySnapshot } from "./devices/spatialContinuity";
import {
  dismissLifeCareCard,
  getLifeAutonomySnapshotSync,
  type LifeDomainKey,
} from "./life/lifeAutonomy";
import { updateLifeRecurringStatus, updateLifeWishStatus } from "./life/lifeWishlist";
import { setGoalPlanStepStatus } from "./life/goalPlans";
import { readyParcels } from "./parcels/store";
import { DESK_UI_REV, renderDeskHtml, renderDeskManifest } from "./deskScreen/templates";
import {
  applyDeskControl,
  clearDeskQrOverlay,
  DESK_AMBIENT_WIDGETS,
  DESK_DEVICE_KEY,
  DESK_HERO_WIDGETS,
  getDeskControlState,
  getPreferredDeskDisplay,
  normalizeDeskMode,
  noteDeskScreenHeartbeat,
  onDeskControlChange,
  setPreferredDeskDisplay,
  syncDeskLocalState,
  type DeskAmbientWidget,
  type DeskHeroWidget,
} from "./devices/deskControl";
import { deskPointerSignal, handleDeskPointer } from "./devices/deskPointer";
import { healthSummaryView } from "./devices/health";
import { detectExtendedDisplayEnv, getWindowsNowPlaying, getWindowsNowPlayingArt, runPcDeckAction, type PcDeckAction } from "./devices/pcDeck";
import { actSmartDeviceStructured, completeIntegrationQrFromDesk, listAdoptedSmartDeviceSummaries } from "./devices/smartHome";
import { getEnergy } from "./energy";
import { autoAdvanceStatusView } from "./goals/todoAutoAdvance";
import { buildActionablePrepCards } from "./goals/prepCards";
import { watchesView } from "./goals/watch";
import { getCachedWeather } from "./weather";
import { listMessageArchive } from "./memory";
import { getMood } from "./mood";
import { dataPath } from "./paths";
import { asksNow } from "./phone/asks";
import { sendSmartHomeToPhone, sendTodosToPhone } from "./phone/dashboardSync";
import { lanAddresses } from "./phone/index";
import { privacyOn, setPrivacy } from "./privacy";
import { clients } from "./state/clients";
import { appParts, getAppTimeZone } from "./timezone";
import { closeTodo, openTodos, reopenTodo } from "./todos";
import { readStickerFile } from "./wechat/stickers";
import { onActiveAvatarChange, readActiveAvatarImageForSync, resolveActiveAvatar } from "./embodiment/activeAvatar";
import { requestDesktopPoseCaptureIfMissing } from "./phone/arSync";
import { broadcastTodos } from "./ws/todoHandlers";

let cachedDeskToken: string | null = null;
let deskSnapshotRev = 0;
let cachedSnap: { at: number; data: Awaited<ReturnType<typeof buildDeskSnapshotUncached>> } | null = null;
let snapInFlight: Promise<Awaited<ReturnType<typeof buildDeskSnapshotUncached>>> | null = null;
const DESK_SNAP_CACHE_MS = 2500;

function invalidateDeskSnapshotCache(): void {
  cachedSnap = null;
}

function buildDeskAvatarPayload() {
  try {
    const info = resolveActiveAvatar();
    const hasImage = Boolean(info.portraitPath || info.states.length > 0);
    if (!hasImage && info.kind !== "sprite") {
      requestDesktopPoseCaptureIfMissing(false);
    }
    return {
      label: info.label,
      kind: info.kind,
      bodyForm: info.bodyForm,
      versionHash: info.versionHash,
      states: info.states,
      hasImage,
    };
  } catch {
    return null;
  }
}

onDeskControlChange(() => invalidateDeskSnapshotCache());
onActiveAvatarChange(() => invalidateDeskSnapshotCache());

export function deskToken(): string {
  if (cachedDeskToken) return cachedDeskToken;
  const p = dataPath("desk-token");
  try {
    const raw = fs.readFileSync(p, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(raw)) return (cachedDeskToken = raw);
  } catch {  }
  const next = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(p, next, "utf8");
  return (cachedDeskToken = next);
}

export function resetDeskToken(): string {
  const next = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(dataPath("desk-token"), next, "utf8");
  cachedDeskToken = next;
  return next;
}

function extractToken(req: http.IncomingMessage, url: URL): string {
  const q = url.searchParams.get("token")?.trim();
  if (q) return q;
  const hdr = req.headers["x-desk-token"];
  if (typeof hdr === "string" && hdr.trim()) return hdr.trim();
  return "";
}

function isDeskAuthorized(req: http.IncomingMessage, url: URL): boolean {
  if (isLoopback(req.socket.remoteAddress)) return true;
  return tokenMatches(extractToken(req, url), deskToken());
}

function corsHeaders(req: http.IncomingMessage): Record<string, string> {
  const origin = req.headers.origin;
  return {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Desk-Token",
    ...(origin && allowedOrigin(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
  };
}

function sendJson(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...corsHeaders(req),
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

async function buildDeskSnapshotUncached() {
  const now = Date.now();
  noteDeskScreenHeartbeat(now);
  const env = getEnvironmentState(now);
  const health = healthSummaryView(now);
  const priv = privacyOn();

  const awaySec = env.seat.verifiedPhysical && env.seat.state === "empty" && env.seat.sinceAt > 0
    ? Math.max(0, Math.floor((now - env.seat.sinceAt) / 1000))
    : 0;
  const sleeping = env.activity === "sleep" || (health.ongoingSleepMin ?? 0) >= 10;

  const activeWatchTodoIds = new Set(
    watchesView()
      .filter((w) => w.state === "active" && typeof w.todoId === "number")
      .map((w) => w.todoId as number),
  );
  const todos = openTodos(12)
    .map((t) => ({
      id: t.id,
      what: t.what,
      dueAt: t.dueAt || "",
      watched: activeWatchTodoIds.has(t.id),
    }));

  const rawAsks = asksNow();
  const asks = {
    pending: rawAsks.pending ? { what: rawAsks.pending.what, detail: rawAsks.pending.detail || "" } : null,
    offers: rawAsks.offers.slice(0, 3).map((o) => ({ id: o.id, ask: o.ask, from: o.from, why: o.why || "" })),
    meetingsCount: rawAsks.meetings.length,
  };

  let devices: Awaited<ReturnType<typeof listAdoptedSmartDeviceSummaries>> = [];
  try {
    devices = (await listAdoptedSmartDeviceSummaries()).filter((d) => d.deviceKey !== DESK_DEVICE_KEY);
  } catch {  }

  const recentArchive = listMessageArchive(36);
  const revArchive = [...recentArchive].reverse();
  const latestPet = revArchive.find((m) => m.kind === "assistant" || m.kind === "proactive" || m.kind === "idle_thought");
  const latestWhisper = revArchive.find(
    (m) => (m.kind === "assistant" || m.kind === "proactive" || m.kind === "idle_thought")
      && !/^(?:🎬|🏠|🔧|⚡|已按场景)/.test(m.text.trim())
      && m.text.trim().length >= 4,
  );
  const stickerFile = latestPet && typeof latestPet.meta?.stickerFile === "string" ? latestPet.meta.stickerFile : "";
  const nowPlaying = getWindowsNowPlaying(now);
  const weather = getCachedWeather(now);
  const latestAdvance = (() => {
    try {
      const r = autoAdvanceStatusView(now).recent[0];
      return r ? { what: r.what, summary: r.summary, score: r.score, at: r.at } : null;
    } catch { return null; }
  })();
  const prepCard = (() => {
    try { return buildActionablePrepCards({ now })[0] ?? null; } catch { return null; }
  })();
  const continuity = (() => {
    try { return getSpatialContinuitySnapshot(now); } catch { return null; }
  })();
  const lifeSnap = (() => {
    try { return getLifeAutonomySnapshotSync(now); } catch { return null; }
  })();
  const lifeCards = lifeSnap ? lifeSnap.cards.slice(0, 4) : [];
  const lifeCare = lifeCards[0] ?? null;
  const todayFestival = lifeSnap?.todayFestival ?? null;
  const upcomingFestival = lifeSnap?.upcomingFestival ?? null;
  const readyParcelsCount = priv ? 0 : (() => {
    try { return readyParcels(now).length; } catch { return 0; }
  })();
  const warmGreeting = (() => {
    const hr = appParts(now).hour;
    if (todayFestival) {
      return `${todayFestival.name}安康 · ${todayFestival.headline}`;
    }
    if (hr < 6) return "夜深了，早点歇息，屏幕替你留一盏微光";
    if (hr < 10) return "早安，新的一天慢慢开始，记得吃口热的";
    if (hr < 14) return "午安，忙完手头这阵记得好好吃顿午饭";
    if (hr < 18) return "下午好，顺手喝口水、活动一下肩颈";
    if (hr < 22) return "晚上好，辛苦一天了，节奏可以慢慢放缓";
    return "夜渐深了，收尾后早点放松休息吧";
  })();

  const avatar = buildDeskAvatarPayload();

  return {
    ok: true,
    uiRev: DESK_UI_REV,
    stateRev: ++deskSnapshotRev,
    now,
    tz: getAppTimeZone(),
    privacy: priv,
    avatar,
    weather,
    latestAdvance,
    prepCard,
    continuity,
    lifeCare,
    lifeCards,
    todayFestival,
    upcomingFestival,
    readyParcelsCount,
    warmGreeting,
    presence: {
      seatState: env.seat.state,
      seatVerified: env.seat.verifiedPhysical,
      remoteSuspected: env.seat.remoteSuspected,
      awaySec,
      homeState: env.home.state,
      homeLabel: env.home.label,
      activity: env.activity,
      lightBand: env.ambientLight.band,
      cameraLuma: env.ambientLight.cameraLuma ?? null,
      ambientLux: env.ambientLight.lux ?? health.ambientLux ?? null,
      sleeping,
      hrBpm: health.heartRateBpm ?? null,
      wristTempC: health.wristTempC ?? null,
      watchOnWrist: health.onWrist ?? null,
      mood: Number(getMood().toFixed(2)),
      energy: Number(getEnergy(now).toFixed(2)),
    },
    todos,
    asks,
    devices,
    nowPlaying,
    control: getDeskControlState(now),
    catalog: {
      hero: DESK_HERO_WIDGETS,
      ambient: DESK_AMBIENT_WIDGETS,
    },
    whisperText: latestWhisper ? latestWhisper.text.trim().slice(0, 72) : "",
    petTicker: latestPet
      ? {
          id: latestPet.id,
          kind: latestPet.kind,
          text: latestPet.text.slice(0, 140),
          at: latestPet.at,
          stickerFile,
        }
      : null,
  };
}

async function buildDeskSnapshot() {
  const now = Date.now();
  if (cachedSnap && now - cachedSnap.at < DESK_SNAP_CACHE_MS) {
    noteDeskScreenHeartbeat(now);
    return cachedSnap.data;
  }
  if (snapInFlight) return snapInFlight;
  snapInFlight = buildDeskSnapshotUncached()
    .then((data) => {
      cachedSnap = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      snapInFlight = null;
    });
  return snapInFlight;
}

async function handleDeskAction(body: Record<string, unknown>): Promise<{ ok: boolean; message: string; nowPlaying?: ReturnType<typeof getWindowsNowPlaying> }> {
  const kind = String(body.kind || "");
  if (kind === "todo_done") {
    const id = Number(body.id);
    if (!Number.isFinite(id) || id <= 0) return { ok: false, message: "待办编号无效" };
    closeTodo(id, "done", "主人在桌面副屏上标为做完了");
    broadcastTodos();
    sendTodosToPhone();
    return { ok: true, message: "已勾选完成" };
  }
  if (kind === "todo_reopen") {
    const id = Number(body.id);
    if (!Number.isFinite(id) || id <= 0) return { ok: false, message: "待办编号无效" };
    const restored = reopenTodo(id);
    if (!restored) return { ok: false, message: "撤销窗口已过或待办已恢复" };
    broadcastTodos();
    sendTodosToPhone();
    return { ok: true, message: "已撤销，待办已恢复" };
  }
  if (kind === "smarthome") {
    const deviceKey = String(body.deviceKey || "").trim();
    if (!deviceKey) return { ok: false, message: "缺少设备标识" };
    const rawAct = String(body.action || "turn_on");
    const action = rawAct === "turn_off"
      ? "turn_off"
      : rawAct === "set_brightness"
        ? "set_brightness"
        : rawAct === "set_number"
          ? "set_number"
          : rawAct === "select_option"
            ? "select_option"
            : "turn_on";
    const res = await actSmartDeviceStructured({
      deviceKey,
      action,
      ...(typeof body.entityId === "string" && body.entityId ? { entityId: body.entityId } : {}),
      ...(typeof body.brightnessPct === "number" ? { brightnessPct: body.brightnessPct } : {}),
      ...(typeof body.value === "number" ? { value: body.value } : {}),
      ...(typeof body.option === "string" ? { option: body.option } : {}),
    });
    void sendSmartHomeToPhone();
    return { ok: res.ok, message: res.reply };
  }
  if (kind === "ask_answer") {
    const pet = clients.petSocket;
    if (!pet || pet.readyState !== pet.OPEN) {
      return { ok: false, message: "桌面桌宠未运行，暂无法确认" };
    }
    const askKind = String(body.askKind || "");
    const ok = body.ok === true;
    if (askKind === "pending") {
      pet.emit("message", Buffer.from(JSON.stringify({ type: "answer_pending", payload: { ok } })), false);
      return { ok: true, message: ok ? "已允许" : "已忽略" };
    }
    if (askKind === "event") {
      const id = String(body.id || "").trim();
      if (!id) return { ok: false, message: "缺少事件编号" };
      pet.emit("message", Buffer.from(JSON.stringify({ type: "answer_event_offer", payload: { id, ok } })), false);
      return { ok: true, message: ok ? "已交给桌宠处理" : "已收起" };
    }
    return { ok: false, message: "不支持的确认类型" };
  }
  if (kind === "pc_deck") {
    const act = String(body.action || "");
    if (act === "toggle_privacy") {
      const next = !privacyOn();
      setPrivacy(next);
      return { ok: true, message: next ? "已开启隐私模式" : "已关闭隐私模式" };
    }
    if (act === "pet_look_screen") {
      if (privacyOn()) return { ok: false, message: "隐私模式已开启，暂不看屏幕" };
      const pet = clients.petSocket;
      if (!pet || pet.readyState !== pet.OPEN) return { ok: false, message: "桌面桌宠未运行" };
      pet.emit(
        "message",
        Buffer.from(JSON.stringify({ type: "user_message", payload: { text: "帮我看一眼我现在电脑屏幕上在干嘛" } })),
        false,
      );
      return { ok: true, message: "已让桌宠看一眼主屏" };
    }
    const allowed: PcDeckAction[] = [
      "media_play_pause", "media_prev", "media_next",
      "vol_mute", "vol_down", "vol_up",
      "lock_pc", "show_desktop",
    ];
    if (allowed.includes(act as PcDeckAction)) {
      return runPcDeckAction(act as PcDeckAction);
    }
    return { ok: false, message: "未知的电脑控制动作" };
  }
  if (kind === "life_action") {
    const op = String(body.op || "");
    const id = String(body.id || "").trim();
    if (op === "dismiss_card" && id) {
      const domain = typeof body.domain === "string" ? (body.domain as LifeDomainKey) : undefined;
      dismissLifeCareCard(id, domain);
      invalidateDeskSnapshotCache();
      return { ok: true, message: "已收起这条关怀提醒" };
    }
    if (op === "complete_wish" && id) {
      updateLifeWishStatus(id, "done");
      invalidateDeskSnapshotCache();
      return { ok: true, message: "已拔草，好好享受～" };
    }
    if (op === "complete_recurring" && id) {
      updateLifeRecurringStatus(id, "done");
      invalidateDeskSnapshotCache();
      return { ok: true, message: "已标为办完" };
    }
    if (op === "complete_goal_step" && id.includes(":")) {
      const [planId, stepId] = id.split(":", 2);
      const updated = setGoalPlanStepStatus(planId, stepId, "done", "副屏一键确认完成");
      invalidateDeskSnapshotCache();
      return updated ? { ok: true, message: updated.state === "completed" ? "整个目标达成啦！" : "这一步已打勾，已推进到下一步" } : { ok: false, message: "未找到该目标步骤" };
    }
    if (op === "smarthome_off" && id) {
      const res = await actSmartDeviceStructured({ deviceKey: id, action: "turn_off" });
      void sendSmartHomeToPhone();
      invalidateDeskSnapshotCache();
      return { ok: res.ok, message: res.reply || "已远程关闭设备" };
    }
    return { ok: false, message: "未知的生活关怀操作" };
  }
  if (kind === "integration_qr_done") {
    const flowId = String(body.flowId || "").trim();
    if (!flowId) return { ok: false, message: "缺少扫码流程编号" };
    return completeIntegrationQrFromDesk(flowId);
  }
  if (kind === "integration_qr_dismiss") {
    const flowId = typeof body.flowId === "string" ? body.flowId.trim() : undefined;
    clearDeskQrOverlay(flowId);
    return { ok: true, message: "已收起扫码页" };
  }
  if (kind === "desk_control") {
    const mode = typeof body.mode === "string" ? normalizeDeskMode(body.mode) ?? undefined : undefined;
    const theme = body.theme === "day" || body.theme === "dark" ? body.theme : undefined;
    const heroWidget = typeof body.heroWidget === "string" ? (body.heroWidget as DeskHeroWidget) : undefined;
    const ambientWidget = typeof body.ambientWidget === "string" ? (body.ambientWidget as DeskAmbientWidget) : undefined;
    const customQuote = typeof body.customQuote === "string" ? body.customQuote : undefined;
    const clearNotice = body.clearNotice === true;
    if (body.localSync === true && !heroWidget && !ambientWidget && customQuote === undefined) {
      syncDeskLocalState({ ...(mode ? { mode } : {}), ...(theme ? { theme } : {}), clearNotice });
      return { ok: true, message: "" };
    }
    const r = await applyDeskControl({
      ...(mode ? { mode } : {}),
      ...(theme ? { theme } : {}),
      ...(heroWidget ? { heroWidget } : {}),
      ...(ambientWidget ? { ambientWidget } : {}),
      ...(customQuote !== undefined ? { customQuote } : {}),
      ...(clearNotice ? { notice: null } : {}),
    });
    return { ok: r.ok, message: r.message };
  }
  return { ok: false, message: "未知操作" };
}

export async function handleDeskScreenHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;
  if (
    pathname !== "/desk" &&
    pathname !== "/desk/" &&
    pathname !== "/desk/manifest.json" &&
    !pathname.startsWith("/api/desk/")
  ) {
    return false;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(req));
    res.end();
    return true;
  }

  if (req.method === "GET" && (pathname === "/desk" || pathname === "/desk/")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(renderDeskHtml());
    return true;
  }
  if (req.method === "GET" && pathname === "/desk/manifest.json") {
    res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(renderDeskManifest());
    return true;
  }

  if (pathname === "/api/desk/pointer") {
    const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
    const signal = deskPointerSignal(req, req.socket.remoteAddress, port);
    if (!signal) sendJson(req, res, 403, { ok: false });
    else sendJson(req, res, 200, { ok: true, ready: handleDeskPointer(signal) });
    return true;
  }

  if (pathname === "/api/desk/info" && req.method === "GET") {
    if (!isLoopback(req.socket.remoteAddress)) {
      sendJson(req, res, 403, { ok: false, error: "loopback_only" });
      return true;
    }
    const token = deskToken();
    const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
    const lanAddrs = lanAddresses(undefined, port);
    const lanUrls = lanAddrs.map((hp) => `http://${hp}/desk?token=${token}`);
    const localUrl = `http://127.0.0.1:${port}/desk`;
    const primaryUrl = lanUrls[0] || localUrl;
    let qrSvg = "";
    try {
      qrSvg = await QRCode.toString(primaryUrl, {
        type: "svg",
        margin: 2,
        width: 220,
        color: { dark: "#111318", light: "#ffffff" },
      });
    } catch {  }
    const displayEnv = await detectExtendedDisplayEnv();
    sendJson(req, res, 200, {
      ok: true,
      localUrl,
      lanUrls,
      primaryUrl,
      qrSvg,
      token,
      port,
      displayEnv,
      preferredDisplay: getPreferredDeskDisplay(),
    });
    return true;
  }

  if (pathname === "/api/desk/preferred-display" && req.method === "POST") {
    if (!isLoopback(req.socket.remoteAddress)) {
      sendJson(req, res, 403, { ok: false, error: "loopback_only" });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const clear = body.clear === true;
      const saved = clear
        ? setPreferredDeskDisplay(null)
        : setPreferredDeskDisplay({
            deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
            width: typeof body.width === "number" ? body.width : undefined,
            height: typeof body.height === "number" ? body.height : undefined,
          });
      sendJson(req, res, 200, {
        ok: true,
        preferredDisplay: saved,
        message: saved
          ? `已将 ${saved.deviceName || `${saved.width}×${saved.height}`} 设为桌宠专属副屏`
          : "已恢复自动选择扩展副屏（多副屏时默认选小屏）",
      });
    } catch (e) {
      sendJson(req, res, 400, { ok: false, message: e instanceof Error ? e.message : "bad_request" });
    }
    return true;
  }

  if (pathname === "/api/desk/launch-display2" && req.method === "POST") {
    if (!isLoopback(req.socket.remoteAddress)) {
      sendJson(req, res, 403, { ok: false, error: "loopback_only" });
      return true;
    }
    const port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
    const out = await applyDeskControl({ mode: "normal", deskUrl: `http://127.0.0.1:${port}/desk` });
    sendJson(req, res, out.ok ? 200 : 400, out);
    return true;
  }

  if (pathname === "/api/desk/reset-token" && req.method === "POST") {
    if (!isLoopback(req.socket.remoteAddress)) {
      sendJson(req, res, 403, { ok: false, error: "loopback_only" });
      return true;
    }
    resetDeskToken();
    sendJson(req, res, 200, { ok: true });
    return true;
  }

  if (!isDeskAuthorized(req, url)) {
    sendJson(req, res, 401, { ok: false, error: "unauthorized" });
    return true;
  }

  if (pathname === "/api/desk/events" && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...corsHeaders(req),
    });
    res.write(`event: control\ndata: ${JSON.stringify(getDeskControlState())}\n\n`);
    res.write(`event: avatar\ndata: ${JSON.stringify(buildDeskAvatarPayload())}\n\n`);
    const unsub = onDeskControlChange((st) => {
      try { res.write(`event: control\ndata: ${JSON.stringify(st)}\n\n`); } catch {  }
    });
    const unsubAvatar = onActiveAvatarChange(() => {
      try { res.write(`event: avatar\ndata: ${JSON.stringify(buildDeskAvatarPayload())}\n\n`); } catch {  }
    });
    const ka = setInterval(() => {
      try { res.write(": keepalive\n\n"); } catch {  }
    }, 25_000);
    ka.unref?.();
    req.on("close", () => {
      clearInterval(ka);
      unsub();
      unsubAvatar();
    });
    return true;
  }

  if (pathname === "/api/desk/snapshot" && req.method === "GET") {
    const snap = await buildDeskSnapshot();
    sendJson(req, res, 200, snap);
    return true;
  }

  if (pathname === "/api/desk/act" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const out = await handleDeskAction(body);
      invalidateDeskSnapshotCache();
      sendJson(req, res, out.ok ? 200 : 400, out);
    } catch (e) {
      sendJson(req, res, 400, { ok: false, message: e instanceof Error ? e.message : "bad_request" });
    }
    return true;
  }

  if (pathname === "/api/desk/media-art" && req.method === "GET") {
    const key = (url.searchParams.get("k") || "").trim();
    const hit = getWindowsNowPlayingArt(key || undefined);
    if (!hit) {
      sendJson(req, res, 404, { ok: false, error: "art_not_found" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": hit.mime,
      "Content-Length": String(hit.buf.length),
      "Cache-Control": "public, max-age=86400",
    });
    res.end(hit.buf);
    return true;
  }

  if (pathname === "/api/desk/avatar" && (req.method === "GET" || req.method === "HEAD")) {
    const pose = (url.searchParams.get("pose") || "idle").trim();
    const hit = await readActiveAvatarImageForSync(pose, { allowLargeRaw: true });
    if (!hit) {
      sendJson(req, res, 404, { ok: false, error: "avatar_not_found" });
      return true;
    }
    const cacheControl = url.searchParams.get("v")
      ? "public, max-age=86400, immutable"
      : "no-store";
    res.writeHead(200, {
      "Content-Type": hit.mime,
      "Content-Length": String(hit.buf.length),
      "Cache-Control": cacheControl,
      ...corsHeaders(req),
    });
    if (req.method === "HEAD") res.end();
    else res.end(hit.buf);
    return true;
  }

  if (pathname.startsWith("/api/desk/sticker/") && req.method === "GET") {
    const file = decodeURIComponent(pathname.slice("/api/desk/sticker/".length));
    const hit = readStickerFile(file);
    if (!hit) {
      sendJson(req, res, 404, { ok: false, error: "not_found" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": hit.mime,
      "Content-Length": String(hit.buf.length),
      "Cache-Control": "public, max-age=86400",
    });
    res.end(hit.buf);
    return true;
  }

  return false;
}
