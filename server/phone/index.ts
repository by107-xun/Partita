import os from "node:os";
import type { WebSocket } from "ws";
import { BRAIN_PORT, type PhoneStatusView } from "../../shared/protocol";
import { phoneEnabled, setPhoneSwitch } from "../access";
import { privacyOn } from "../privacy";
import { imageRestSec, phoneImageCloud } from "../localImage";
import { savePhoneAppDay } from "../screentime";
import { currentWhere } from "../whereNow";
import { handleIncomingPhoneWhere } from "./whereProcess";
import fs from "node:fs";
import {
  clearOwnerCardImage,
  clearOwnerCardVoiceprint,
  commitImportedProfileCard,
  enrollOwnerCardVoiceprintFromPcm,
  loadOwnerProfileCard,
  ownerCardImageFile,
  pcm16BufferToFloat32,
  previewImportedProfileCard,
  publishOwnerProfileCardShare,
  resolveProfileCardInput,
  saveOwnerProfileCard,
  setOwnerCardImage,
} from "../social/profileCard";
import { broadcastPeople } from "../ws/peopleHandlers";
import { cleanInboxTmp, dropPendingOf, handlePhoneMessage, lastArrived, setPhoneSinks } from "./inbox";
import { onPhoneLanSocket } from "./lan";
import { handlePhoneAudio, micSeen, startPhoneMic } from "./mic";
import { unlabeledStrangersToday } from "./voiceBind";
import { banterView } from "../companion/banter";
import { onPhonesChanged, pairedPhones, phoneSwitchSaved, relayConf, savePhoneSwitch } from "./pairing";
import { relayPhonesChanged, relayState, setRelayCloudPhoneUpHook, startRelayLink, stopRelayLink } from "./relayLink";
import { livePhoneSessions, setWatchZonePrivacySource, tellPhonesPrivacy, type PhoneSession, type PhoneSink } from "./session";
import { handlePhoneShot } from "./shots";
import { handlePhoneNoteSyncReq, initPhoneNotes, upsertNoteFromPhone } from "./notes";
import { handleZonePrivacyState, isZonePrivacyActive, pushPrivacyPlacesToPhones, syncWatchPrivacy } from "./autoPrivacy";
import { evaluateShotWorkProtection } from "./workNotify";
import { handleScanBatchAction, handleScanPage } from "../appTasks/scanBatch";
import { handlePhoneUsage, phoneUsageNow, startPhoneUsage } from "./usage";
import { handlePhoneNotification } from "./notifications";
import { handleParcelScreenEvent } from "./parcelScreen";
import { handlePhoneSteps, phoneStepsView, refreshMotionEvidence } from "./steps";
import { handlePhoneAnswer, sendAsks, startPhoneAsks } from "./asks";
import {
  handlePhoneSmartHomeAct,
  handlePhoneSmartWatchAction,
  handlePhoneTodoAction,
  sendDailyReportToPhone,
  sendSmartHomeToPhone,
  sendSmartWatchesToPhone,
  sendTodosToPhone,
  sendWeatherToPhone,
  startPhoneDashboardSync,
} from "./dashboardSync";
import { handlePhoneChatSticker, handlePhoneChatText, handlePhoneStickerAssetRequest, handlePhoneStickerPackRequest, handlePhoneTalk, phoneTalkClosed, startPhoneTalk } from "./talk";
import { handlePhoneArAvatarSyncRequest, handlePhoneArPoke, pushArAvatarMetaToPhone } from "./arSync";
import { clearPhoneAmbientPreview, handleAmbientCameraFrame, hasActiveAmbientPreview, pcScreenSuppressNow, setPhoneAmbientPreview, triggerRemoteSnapFromWatch } from "../cameraAmbient";
import { onSceneChange, setManualMeeting } from "../attention/scene";
import { sceneNow } from "../state/attentionNow";
import { handlePhoneCameraLook } from "./cameraLook";
import { startPhoneTimed, syncTimed } from "./timed";
import { closeCalendarRequest, finishCalendarRequest, refreshPhoneCalendar, startCalendarSync } from "./calendar";
import { closeCalendarWriteRequest, finishCalendarWriteRequest } from "./calendarWrite";
import { onCalendarAgendaChanged, pruneCalendarAgenda } from "./calendarAgenda";
import { handlePhoneLive, liveHello } from "../live/run";
import { handlePhoneCompanion, phoneCompanionClosed, setCompanionHooks } from "../companion/stream";
import { handlePhoneBluetooth, phoneBluetoothView } from "../devices/bluetooth";
import { handlePhoneHealth, healthSummaryView } from "../devices/health";
import { recordLiveBluetooth, recordLiveHealth, recordLiveSteps } from "../devices/activityTimeline";
import { startDevices } from "../devices/index";
import { hasOwnerWatch, ownerWatchUpdatedAt } from "../speaker";
import { getActiveEdgeBridge } from "../edge/bridge";
import { startPcEdge } from "../edge/startEdge";
import { markDeviceTimezoneOffline } from "../timezone";

const sink: PhoneSink = {
  onMessage: handlePhoneMessage,
  onClose: (s) => { dropPendingOf(s.sid); phoneTalkClosed(s); phoneCompanionClosed(s); closeCalendarRequest(s); closeCalendarWriteRequest(s); clearPhoneAmbientPreview(s.phone.id); markDeviceTimezoneOffline(s.phone.id); },
};

let wired = false;
let running = false;
let lastPushedSceneKey = "";

function pushSceneStateToPhone(s?: PhoneSession, force = true): void {
  const scene = sceneNow()?.scene ?? "";
  const pcSuppress = pcScreenSuppressNow();
  const key = `${scene}|${pcSuppress}`;
  if (!s && !force && key === lastPushedSceneKey) return;
  lastPushedSceneKey = key;
  const msg = { type: "scene_state" as const, scene, pcSuppress, at: Date.now() };
  for (const x of s ? [s] : livePhoneSessions()) x.send(msg);
}

function wire(): void {
  if (wired) return;
  wired = true;
  initPhoneNotes();
  setWatchZonePrivacySource(isZonePrivacyActive);
  setPhoneSinks({
    item: {
      shot: (it) => {
        if (!it.localOnly) {
          const prot = evaluateShotWorkProtection(it.at);
          if (prot.protect) {
            console.log(`[办公通知保护] 截屏自动升格为 🔒仅本机 + 工作域（${prot.why}）`);
            return handlePhoneShot({ ...it, localOnly: true, domain: "work" });
          }
        }
        return handlePhoneShot(it);
      },
      photo: handlePhoneShot,
      file: handlePhoneShot,
      audio: handlePhoneAudio,
    },
    where: (m) => { handleIncomingPhoneWhere(m); },
    usage: (m) => handlePhoneUsage(m),
    appTime: (m) => { for (const d of Array.isArray(m.days) ? m.days : []) savePhoneAppDay(d); },
    notification: (m) => { handlePhoneNotification(m); },
    parcelScreen: (m) => { handleParcelScreenEvent(m); },
    steps: (m) => { handlePhoneSteps(m); recordLiveSteps(m.delta, m.sinceMs, m.atMs, m.source === "watch" ? "watch" : "phone"); },
    bluetooth: (m) => { const st = handlePhoneBluetooth(m); if (st) recordLiveBluetooth(st.devices, st.audioPrivate, st.at); },
    health: (m) => { if (handlePhoneHealth(m)) { recordLiveHealth(m, m.source && /watch/i.test(m.source) ? "watch" : "phone"); refreshMotionEvidence(); } },
    chatText: (s, m, body) => handlePhoneChatText(s, m, body),
    chatSticker: (s, m) => handlePhoneChatSticker(s, m),
    stickerPackReq: (s) => handlePhoneStickerPackRequest(s),
    stickerAssetReq: (s, m) => handlePhoneStickerAssetRequest(s, m),
    cameraLook: (s, m, body) => {
      const data = body.length > 0 ? body : (m.dataB64 ? Buffer.from(m.dataB64, "base64") : Buffer.alloc(0));
      const rawPrompt = typeof m.prompt === "string" ? m.prompt.trim() : "";
      if (/^\[AR\]\s*/i.test(rawPrompt)) {
        const cleanText = rawPrompt.replace(/^\[AR\]\s*/i, "").trim();
        if (cleanText) {
          handlePhoneChatText(
            s,
            { type: "chat_text", text: cleanText, at: Number(m.at) || Date.now(), imageMime: m.mime || "image/jpeg", imageLabel: "AR实景底图" },
            data,
          );
          return;
        }
      }
      void handlePhoneCameraLook(
        { mime: m.mime, data, prompt: m.prompt, viaLabel: s.via === "lan" ? "家里直连" : "经中转" },
        (text) => s.send({ type: "talk_text", text, done: true }),
      );
    },
    cameraAmbientState: (s, m) => {
      setPhoneAmbientPreview(s.phone.id, m.active === true, m.scene ?? "auto");
      if (m.active === true) pushSceneStateToPhone(s);
    },
    cameraAmbientFrame: (s, m, body) => {
      const data = body.length > 0 ? body : (m.dataB64 ? Buffer.from(m.dataB64, "base64") : Buffer.alloc(0));
      if (!data.length || data.length > 2 * 1024 * 1024) return;
      const mime = typeof m.mime === "string" && /^image\/(jpeg|jpg|png|webp)$/i.test(m.mime) ? m.mime.replace(/jpg/i, "jpeg") : "image/jpeg";
      void handleAmbientCameraFrame({
        imageDataUrl: `data:${mime};base64,${data.toString("base64")}`,
        via: "phone",
        phoneId: s.phone.id,
        sourceLabel: `手机眼镜预演（${s.via === "lan" ? "家里直连" : "经中转"}）`,
        trigger: m.trigger ?? "gaze_dwell",
        scene: m.scene ?? "auto",
        cueText: m.cueText,
        mandatory: m.mandatory === true,
        sensorSource: m.sensorSource ?? "phone_imu",
      });
    },
    watchRemoteSnap: (s, m) => {
      const r = triggerRemoteSnapFromWatch(m.scene ?? "auto");
      s.send({ type: "answer_result", ok: r.ok, text: r.message });
    },
    watchMeeting: (s, m) => {
      const on = m.on === true;
      setManualMeeting(on, "手表标记");
      s.send({
        type: "answer_result",
        ok: true,
        text: on ? "已进入线下「开会」状态，散会后会自动在本机整理纪要与待办" : "已标记散会，几分钟内自动整理本场会议纪要与待办",
      });
    },
    calendar: finishCalendarRequest,
    calendarWrite: finishCalendarWriteRequest,
    hello: (s) => {
      sendAsks(s);
      sendTodosToPhone(s);
      sendDailyReportToPhone(s);
      sendSmartWatchesToPhone(s);
      void sendWeatherToPhone(s);
      liveHello(s);
      pushSceneStateToPhone(s);
      if (s.deviceKind !== "watch") {
        void refreshPhoneCalendar(s);
        handlePhoneNoteSyncReq(s, 0);
        pushPrivacyPlacesToPhones(s);
        void sendSmartHomeToPhone(s);
        pushArAvatarMetaToPhone(s);
      } else {
        syncWatchPrivacy();
      }
    },
    arAvatarSyncReq: (s, m) => handlePhoneArAvatarSyncRequest(s, m.currentHash, m.haveStates),
    arPoke: (s) => handlePhoneArPoke(s),
    answer: (s, m) => handlePhoneAnswer(s, m),
    talk: (s, m, body) => handlePhoneTalk(s, m, body),
    live: (s, m, body) => handlePhoneLive(s, m, body),
    companion: (s, m, body) => handlePhoneCompanion(s, m, body),
    noteUpsert: (s, m) => {
      upsertNoteFromPhone(m.note, Date.now(), { session: s, toLocalTime: (ms) => s.toLocalTime(ms) });
    },
    noteSyncReq: (s, m) => {
      handlePhoneNoteSyncReq(s, m.sinceMs, Date.now());
    },
    zonePrivacyState: (s, m) => {
      handleZonePrivacyState(m, s, Date.now());
    },
    scanPage: (s, m, body) => {
      void handleScanPage(m, body, s, Date.now()).catch((e) => console.warn("[多页扫描] 单页精修失败：", e));
    },
    scanBatchAct: (s, m) => {
      void handleScanBatchAction(m, s, Date.now()).catch((e) => console.warn("[多页扫描] 批次操作失败：", e));
    },
    todoAction: (s, m) => handlePhoneTodoAction(s, m),
    smartHomeAct: (s, m) => { void handlePhoneSmartHomeAct(s, m).catch((e) => console.warn("[手机家居] 执行失败：", e)); },
    smartWatchAction: (s, m) => handlePhoneSmartWatchAction(s, m),
    syncDashboard: (s, m) => {
      sendAsks(s);
      sendTodosToPhone(s);
      sendDailyReportToPhone(s);
      sendSmartWatchesToPhone(s);
      void sendWeatherToPhone(s, true);
      if (s.deviceKind !== "watch") {
        void sendSmartHomeToPhone(s);
        const extra = m as unknown as { arAvatarHash?: string; arHaveStates?: string[]; arForce?: boolean };
        if (extra?.arForce === true || typeof extra?.arAvatarHash === "string" || Array.isArray(extra?.arHaveStates)) {
          handlePhoneArAvatarSyncRequest(
            s,
            extra?.arForce ? "" : (typeof extra?.arAvatarHash === "string" ? extra.arAvatarHash : undefined),
            Array.isArray(extra?.arHaveStates) ? extra.arHaveStates : undefined,
          );
        }
      }
    },
    getMyProfileCard: (s) => {
      const card = loadOwnerProfileCard();
      const avaFile = ownerCardImageFile("avatar");
      const faceF = ownerCardImageFile("face");
      s.send({
        type: "my_profile_card_state",
        card,
        ...(avaFile ? { avatarBase64: fs.readFileSync(avaFile).toString("base64") } : {}),
        ...(faceF ? { faceBase64: fs.readFileSync(faceF).toString("base64") } : {}),
        at: Date.now(),
      });
    },
    saveMyProfileCard: (s, m) => {
      const card = saveOwnerProfileCard({
        nickname: m.nickname,
        preferredCalling: m.preferredCalling,
        bio: m.bio,
        likes: m.likes,
        dislikes: m.dislikes,
        basicInfo: m.basicInfo,
        shareFlags: m.shareFlags,
      });
      const avaFile = ownerCardImageFile("avatar");
      const faceF = ownerCardImageFile("face");
      s.send({
        type: "my_profile_card_state",
        card,
        ...(avaFile ? { avatarBase64: fs.readFileSync(avaFile).toString("base64") } : {}),
        ...(faceF ? { faceBase64: fs.readFileSync(faceF).toString("base64") } : {}),
        note: "已保存个人资料卡",
        at: Date.now(),
      });
    },
    setMyProfileCardMedia: (s, m) => {
      void (async () => {
        let note = "";
        if (m.clear) {
          if (m.kind === "avatar" || m.kind === "face") clearOwnerCardImage(m.kind);
          else if (m.kind === "voiceprint") clearOwnerCardVoiceprint();
          note = `已清空${m.kind === "avatar" ? "头像" : m.kind === "face" ? "自拍" : "自定义声纹"}`;
        } else if ((m.kind === "avatar" || m.kind === "face") && typeof m.dataBase64 === "string" && m.dataBase64.length > 16) {
          const cleanB64 = m.dataBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "").trim();
          const r = await setOwnerCardImage(m.kind, Buffer.from(cleanB64, "base64"));
          note = r.ok ? `已更新${m.kind === "avatar" ? "头像" : "自拍（单人正脸核验通过）"}` : (r.error || "图片核验未通过，请换一张清晰照片");
        } else if (m.kind === "voiceprint" && typeof m.dataBase64 === "string" && m.dataBase64.length > 64) {
          const pcm = pcm16BufferToFloat32(Buffer.from(m.dataBase64.trim(), "base64"));
          const r = enrollOwnerCardVoiceprintFromPcm(pcm);
          note = r.ok ? "资料卡声纹已录入（原声已即时销毁，仅留特征向量）" : (r.error || "未能提取有效声纹，请靠近麦克风重读一遍");
        }
        const card = loadOwnerProfileCard();
        const avaFile = ownerCardImageFile("avatar");
        const faceF = ownerCardImageFile("face");
        s.send({
          type: "my_profile_card_state",
          card,
          ...(avaFile ? { avatarBase64: fs.readFileSync(avaFile).toString("base64") } : {}),
          ...(faceF ? { faceBase64: fs.readFileSync(faceF).toString("base64") } : {}),
          ...(note ? { note } : {}),
          at: Date.now(),
        });
      })().catch((e) => console.warn("[手机资料卡] 媒体处理失败：", e));
    },
    publishMyProfileCard: (s) => {
      const port = Number(process.env.PARTITA_BRAIN_PORT) || 18765;
      const share = publishOwnerProfileCardShare({ port });
      s.send({
        type: "my_profile_card_published",
        share: {
          token: share.token,
          expiresAt: share.expiresAt,
          shareUrl: share.shareUrl,
          ...(share.inlineCode ? { inlineCode: share.inlineCode } : {}),
          isEmpty: share.isEmpty,
          modules: share.modules,
          moduleLabels: share.moduleLabels,
          displayModules: share.displayModules,
        },
        at: Date.now(),
      });
    },
    previewProfileCard: (s, m) => {
      void (async () => {
        const resolved = await resolveProfileCardInput(m.raw ?? "");
        const result = resolved.ok
          ? previewImportedProfileCard(resolved.payload)
          : { ok: false, empty: false, message: resolved.error, modules: [], moduleLabels: [] };
        s.send({ type: "profile_card_preview", result, at: Date.now() });
      })().catch((e) => {
        s.send({ type: "profile_card_preview", result: { ok: false, empty: false, message: `解析失败：${e instanceof Error ? e.message : String(e)}`, modules: [], moduleLabels: [] }, at: Date.now() });
      });
    },
    importProfileCard: (s, m) => {
      void (async () => {
        const resolved = await resolveProfileCardInput(m.raw ?? "");
        const result = resolved.ok
          ? await commitImportedProfileCard(resolved.payload, { targetPersonId: m.targetPersonId, label: m.label })
          : { ok: false, empty: false, message: resolved.error, modules: [], moduleLabels: [] };
        s.send({ type: "profile_card_import_result", result, at: Date.now() });
        if (result.ok) broadcastPeople();
      })().catch((e) => {
        s.send({ type: "profile_card_import_result", result: { ok: false, empty: false, message: `录入失败：${e instanceof Error ? e.message : String(e)}`, modules: [], moduleLabels: [] }, at: Date.now() });
      });
    },
  });
  setCompanionHooks({
    onDirectCall: (s, text) => handlePhoneChatText(s, { type: "chat_text", text, at: Date.now() }),
  });
  startDevices();
  startPcEdge();
  startPhoneAsks();
  startPhoneDashboardSync();
  setRelayCloudPhoneUpHook((s) => {
    sendAsks(s);
    sendTodosToPhone(s);
    sendDailyReportToPhone(s);
    sendSmartWatchesToPhone(s);
    void sendWeatherToPhone(s);
    liveHello(s);
    pushSceneStateToPhone(s);
    if (s.deviceKind !== "watch") {
      handlePhoneNoteSyncReq(s, 0);
      pushPrivacyPlacesToPhones(s);
      void sendSmartHomeToPhone(s);
      handlePhoneArAvatarSyncRequest(s);
    } else {
      syncWatchPrivacy();
    }
  });
  onSceneChange(() => pushSceneStateToPhone());
  setInterval(() => {
    if (hasActiveAmbientPreview().phone) pushSceneStateToPhone(undefined, false);
  }, 5_000).unref();
  startPhoneTalk();
  startPhoneMic();
  startPhoneUsage();
  startPhoneTimed();
  startCalendarSync();
  onCalendarAgendaChanged(() => syncTimed());
  const pruneCalendars = () => pruneCalendarAgenda(new Set(pairedPhones().map((p) => p.id)));
  pruneCalendars();
  onPhonesChanged(pruneCalendars);
  onPhonesChanged(relayPhonesChanged);
}

export function startPhone(): void {
  setPhoneSwitch(phoneSwitchSaved());
  if (!phoneEnabled() || running) return;
  running = true;
  cleanInboxTmp();
  wire();
  startRelayLink({ sink, privacy: privacyOn });
  console.log("[手机] 已开：连服务器中转 + 收家里直连 /phone");
}

export function stopPhone(): void {
  if (!running) return;
  running = false;
  stopRelayLink();
  for (const s of livePhoneSessions()) s.close("phone off");
  console.log("[手机] 关了");
}

export function setPhoneOn(on: boolean): void {
  savePhoneSwitch(on);
  setPhoneSwitch(on);
  if (phoneEnabled()) startPhone(); else stopPhone();
}

export function onPhoneSocket(socket: WebSocket): void {
  if (!phoneEnabled()) { socket.close(4003, "phone off"); return; }
  onPhoneLanSocket(socket, sink, privacyOn);
}

export function phonePrivacyChanged(on: boolean): void {
  if (phoneEnabled()) tellPhonesPrivacy(on);
  getActiveEdgeBridge()?.pushPrivacy(on);
}

export function lanAddresses(nets = os.networkInterfaces(), port = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(nets)) {
    if (/vmware|virtual|vethernet|wsl|hyper-v|radmin|zerotier|tailscale|meta|tun|tap|clash|loopback|docker|vpn/i.test(name)) continue;
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (!/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) continue;
      out.push(`${a.address}:${port}`);
    }
  }
  return out.sort((a, b) => Number(!a.startsWith("192.168.")) - Number(!b.startsWith("192.168."))).slice(0, 2);
}

export function phoneStatus(): PhoneStatusView {
  const env = process.env.PARTITA_PHONE;
  const r = relayConf();
  const st = relayState();
  const live = livePhoneSessions();
  const fix = currentWhere();
  const u = phoneUsageNow();
  return {
    enabled: phoneEnabled(),
    forced: env === "1" ? "on" : env === "0" ? "off" : null,
    privacy: privacyOn(),
    relay: { configured: !!r, url: r?.url ?? "", pinShort: r ? `${r.pin.slice(0, 8)}…${r.pin.slice(-4)}` : "", state: st.state, stateAt: st.at },
    lan: lanAddresses(),
    phones: pairedPhones().map((p) => {
      const s = live.find((x) => x.phone.id === p.id && !x.closed);
      const cp = !s ? getActiveEdgeBridge()?.cloudOnlinePhones().find((x) => x.id === p.id) : undefined;
      const kind: "phone" | "watch" = (s?.deviceKind === "watch" || p.kind === "watch") ? "watch" : "phone";
      return {
        id: p.id, name: p.name, kind, pairedAt: p.pairedAt,
        online: !!s || !!cp,
        via: s ? s.via : cp ? "relay" : null,
        lastSeenAt: s?.lastSeenAt ?? cp?.lastSeenAt ?? 0,
      };
    }),
    last: {
      shot: lastArrived.shot ?? 0, photo: lastArrived.photo ?? 0, file: lastArrived.file ?? 0, audio: lastArrived.audio ?? 0,
      where: lastArrived.where ?? 0, usage: lastArrived.usage ?? 0, notification: lastArrived.notification ?? 0, steps: lastArrived.steps ?? 0, hello: lastArrived.hello ?? 0,
      bluetooth: lastArrived.bluetooth ?? 0, health: lastArrived.health ?? 0,
    },
    mic: { ...micSeen },
    usage: { screenOn: u.screenOn, app: u.app, at: u.at },
    where: fix?.source === "phone" ? { at: fix.atMs, accuracyM: fix.accuracyM ?? null, place: fix.place ?? "" } : null,
    steps: phoneStepsView(),
    bluetooth: phoneBluetoothView(),
    health: healthSummaryView(),
    imageCloud: phoneImageCloud(),
    imageRestSec: imageRestSec(),
    watchVoiceprint: { enrolled: hasOwnerWatch(), updatedAt: ownerWatchUpdatedAt() },
    unlabeledStrangers: unlabeledStrangersToday(),
    banter: banterView(),
  };
}
