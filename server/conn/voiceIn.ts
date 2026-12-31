import type { WebSocket } from "ws";
import { polishHeard } from "../asr";
import { consumeAirDictationText, isAirDictationMode } from "../devices/airGesture";
import { initOfflineAsr, offlineReady, parseSenseVoiceEmotion, recognizeOfflineAsync, recognizeOfflineAsyncFull, textAgreement } from "../asr-offline";
import { asrIsEndpoint, asrLastEmotionRaw, asrPartial, asrReset, asrTakeFinalSamples, asrVadSpeechActive, feedAsrStream, newAsrStream, recognizeWhole, streamEngineKind, streamReady } from "../asr-stream";
import { isJunkText, looksGarbled, pickFinalText, segPeakRms } from "../heardText";
import { cloudTimeoutMs, finalizeRoute, recognizeCloud } from "../asrCloud";
import { type HeldSpeech, HOLD_WINDOW_MS, canStitch, decideHold, stitchSpeech, worthHolding } from "../judge/heldSpeech";
import { predictSmartTurn, smartTurnAvailable } from "../embed";
import { resolveUrgentStopTarget } from "../voice/intentArbitrator";
import { ADDRESSED_OPTIONS, ADDRESSED_SYS, type AddressedSceneContext, type AddressedVerdict, BARGE_IN_WINDOW_MS, NOISE_OPTIONS, NOISE_SYS, decideAddressedToMe, decideNoiseGate, detectActiveVoiceChannelApp, groupMediaHush, looksLikePetOnlyCapability, mediaGuard, nearbyConversationGuard, shouldBypassGroupSilenceForOwnerCommand, shouldRouteGameSpeechToJudge } from "../judge/listenJudge";
import { isDeterministicSmartHomeFastCommand, listAdoptedSmartDevices } from "../devices/smartHome";
import { isMiniSkydiveFastGuiRunning, recentMiniSkydiveJob } from "../devices/miniSkydiveBridge";
import { parseVoiceCapabilityIntent } from "../voice/voiceCapabilities";
import { judgeChatFor, logJudgeConfidence } from "../llm";
import { addPerson, addUtterance, addVoiceprint, loadPeople, touchPerson } from "../people";
import { archiveFarfieldOwnerSample } from "../phone/shoutMicArchive";
import { saveLiveVoiceClip } from "../liveVoiceClips";
import { analyzeVoiceQuality, othersEvidenceUsable, qualityFlaws, strangerEnrollPolicy } from "../voiceQuality";
import { activeMeetingCall, casualCallNow, currentGameVoiceMode, hasFreshAudioMeter, heardInput, inMeetingNow, noteOwnerLine, recentSoundingApps } from "../screenrec/recorder";
import { feedBanterLine } from "../companion/banter";
import { wasInGameAt } from "../envAwareness";
import { notePcMicLine, notePetDialogueLine } from "../phone/mic";
import { onAmbientSpeechHeard } from "../cameraAmbient";
import { readRoomPresence } from "../perception/roomPresence";
import { envState } from "../state/envState";
import { isShortAnswer, letThroughInCall, GAME_RECENT_MS, gameTalkTo } from "../judge/callGate";
import { askState } from "../state/askState";
import { ownerStateNow } from "../ownerNow";
import { EARS_HEAD, GUEST_TAG, OWNER_TAG, STRANGER_TAG, guestSpeakerTag, strangerSpeakerTag } from "../provenance";
import { findBestVoiceMatch, resolveGuestIdentity } from "../social/roomPeople";
import { cosine, embed } from "../speaker";
import { isFastEndpointReady } from "../systemHotwords";
import { gameTeammate } from "../gameTeammate/teammateService";
import { normalizeInGameVoiceText, parseGameTeammateSessionIntent, parseInGameTacticalOrder } from "../gameTeammate/voiceOrders";
import { desktopGuide } from "../desktopGuide/guideService";
import { entryAt } from "../schedule/logic";
import { currentTermStart, timetable } from "../schedule/store";
import { currentWhere } from "../whereNow";
import { resolveSemanticPlace } from "../whereSemantic";
import { buildQuietOfficeSkipHint, classifyNameCall, evaluateAmbientGate, QUIET_OFFICE_SKIP_HINT_COOLDOWN_MS, resolveAmbientVoiceMode, ShortOtherSpeakerTracker } from "../voice/ambientPolicy";
import { send } from "../ws/hub";
import type { ChatBox, Guest, Stranger, VoiceBox } from "./boxes";
import { EARS_KEEPALIVE, type makeEars } from "./ears";
import type { makeInterrupt } from "./interrupt";
import type { makeSpeak } from "./speak";

export const OWNER_THRESHOLD = 0.30;
export const WAKE_NAME_SIM = 0.15;
export const BARGE_RMS = 0.011;
export const BARGE_WINDOWS = 3;
export const FAR_VOICE_RMS = 0.04;
export const LISTEN_MIN_RMS = 0.006;
export const EARS_IDLE = 2500;
export const EARS_MAX_SEGS = 10;
export const BACKCHANNELS = ["嗯嗯", "哈哈", "有道理", "是吧~", "我也这么觉得", "嗯，在听呢", "确实", "诶~"];
export const BARGE_WIN = 512;

export function shouldAcceptBargeInFrame(opts: {
  rms: number;
  thr: number;
  zcr: number;
  thinkingOnly: boolean;
  elapsedSincePlayMs: number;
  vadSpeech: boolean | null;
  farVoiceRms?: number;
}): boolean {
  if (opts.elapsedSincePlayMs <= 800) return false;
  if (opts.zcr > 0.46) return false;
  if (opts.rms <= opts.thr) return false;
  const farRms = opts.farVoiceRms ?? FAR_VOICE_RMS;
  if (opts.thinkingOnly && opts.rms < farRms) return false;
  if (opts.vadSpeech === false) {
    return opts.rms >= 0.16 && opts.zcr <= 0.35;
  }
  return true;
}
const GAME_TALK_ON = process.env.PARTITA_GAME_TALK !== "0";
const inGameNow = (now = Date.now()): boolean =>
  (wasInGameAt(now, GAME_RECENT_MS) || (!!envState.envLastGameAt && now - envState.envLastGameAt < GAME_RECENT_MS))
  && !activeMeetingCall(now);
export const CALL_GATE_ON = process.env.PARTITA_CALL_GATE !== "0";
function waitingAnswer(now = Date.now()): boolean {
  return !!askState.pending && now - askState.pending.at <= 3 * 60_000;
}
function answerLike(text: string): boolean {
  return isShortAnswer(text) || (askState.pending?.kind === "whereAsk" && text.trim().length > 0 && text.trim().length <= 24);
}

export const SHORT_FOLLOW_FLOOR = 0.12;
export const SHORT_FOLLOW_MAX = 16000 * 2.5;
export const SHORT_FOLLOW_WINDOW = 15000;
export const ACTIVE_TASK_FOLLOW_MARGIN = 0.05;
export const ACTIVE_TASK_FOLLOW_WINDOW_MS = 60_000;
export const OTHERS_PRESENT_TIMEOUT = 90000;

export const FAR_FIELD_RMS = 0.019;
export const SECOND_PASS_ON = process.env.PARTITA_SECOND_PASS !== "0";

export const MIC_FINALIZE_ON = process.env.PARTITA_MIC_FINALIZE !== "0";
export function micFinalizeTimeoutMs(samplesLen: number): number {
  return Math.min(3000, 600 + 80 * (samplesLen / 16000));
}
export const ADDRESSED_GATE_ON = process.env.PARTITA_ADDRESSED_GATE !== "0";
const MEDIA_ACTIVITIES = new Set(["看视频", "打游戏", "听音乐"]);
export const OTHERS_PRESENT_ON = process.env.PARTITA_OTHERS_PRESENT !== "0";
export const HOLD_WAIT_ON = process.env.PARTITA_HOLD_WAIT !== "0";

export function provesOthersPresent(ownerSim: number, samplesLen: number): boolean {
  return samplesLen >= SHORT_FOLLOW_MAX && ownerSim < OWNER_THRESHOLD;
}

export function shortFollowOk(
  ownerSim: number, samplesLen: number, lastOwnerAt: number, othersPresentUntil: number, now: number,
): boolean {
  if (now < othersPresentUntil) return false;
  return ownerSim >= SHORT_FOLLOW_FLOOR && samplesLen < SHORT_FOLLOW_MAX && now - lastOwnerAt < SHORT_FOLLOW_WINDOW;
}

export function activeTaskOwnerFollowOk(opts: {
  ownerSim: number;
  ownerThreshold: number;
  samplesLen: number;
  peakRms: number;
  lastOwnerAt: number;
  othersPresentUntil: number;
  cameraOthersPresent: boolean;
  now: number;
  hasActiveGuiOrCommand: boolean;
}): boolean {
  if (!opts.hasActiveGuiOrCommand) return false;
  if (opts.now < opts.othersPresentUntil || opts.cameraOthersPresent) return false;
  if (opts.peakRms < FAR_VOICE_RMS) return false;
  if (opts.samplesLen >= SHORT_FOLLOW_MAX) return false;
  const floor = Math.max(SHORT_FOLLOW_FLOOR, opts.ownerThreshold - ACTIVE_TASK_FOLLOW_MARGIN);
  if (opts.ownerSim < floor) return false;
  return opts.lastOwnerAt > 0 && opts.now - opts.lastOwnerAt < ACTIVE_TASK_FOLLOW_WINDOW_MS;
}
export function isOpenEarsTrigger(t: string): boolean {
  const hasListen = /听听|听一下|听一听|帮我听|给你听|你听|听个|过来听|听这|听听看/.test(t);
  const hasObj = /这个|这段|一下|视频|音频|声音|内容|歌|说啥|说什么|讲什么|它说|这玩意/.test(t);
  return (hasListen && hasObj) || /听听这|听一下这|你听这/.test(t);
}
export function recognizeSafe(samples: Float32Array): string {
  let text = "";
  try { text = polishHeard(recognizeWhole(samples)); } catch (err) { console.error("[耳朵] 识别出错：", err); }
  text = text.trim();
  if (!text || isJunkText(text)) return "";
  if (looksGarbled(text)) { console.log("[耳朵] 识别像乱码，丢弃：", text); return ""; }
  return text;
}

export function makeVoiceIn(ctx: { socket: WebSocket; voice: VoiceBox; chat: ChatBox; queueUserText: (userText: string, speakerTag?: string, learnOwner?: boolean, gate?: Promise<boolean>, proactive?: boolean, opts?: { speakerPersonId?: number; ambientVoice?: boolean }) => void; quickReply: ReturnType<typeof makeSpeak>["quickReply"]; pushTurn: ReturnType<typeof makeSpeak>["pushTurn"]; dropLastTurn: ReturnType<typeof makeSpeak>["dropLastTurn"]; calledName: ReturnType<typeof makeEars>["calledName"]; groupDecide: ReturnType<typeof makeEars>["groupDecide"]; pruneGuests: ReturnType<typeof makeEars>["pruneGuests"]; startOpenEars: ReturnType<typeof makeEars>["startOpenEars"]; bargeInIfReplying: ReturnType<typeof makeInterrupt>["bargeInIfReplying"]; maybeInterject: ReturnType<typeof makeInterrupt>["maybeInterject"]; onRoomChange?: () => void }) {
  const { socket, voice, chat, queueUserText, quickReply, pushTurn, dropLastTurn, groupDecide, pruneGuests, startOpenEars, bargeInIfReplying, maybeInterject, onRoomChange } = ctx;
  const gameQuiet = () => GAME_TALK_ON && !voice.addressedAlways && inGameNow();
  const calledName = (text: string) => ctx.calledName(text, gameQuiet());
  const shortOtherTracker = new ShortOtherSpeakerTracker();

  function currentAmbientMode(now = Date.now()) {
    const rp = readRoomPresence(now);
    const inFormalMeeting = inMeetingNow() && !casualCallNow();
    const inScheduledClass = Boolean(entryAt(timetable(), now, 5, currentTermStart()));
    const fix = currentWhere(now);
    const sem = fix && Number.isFinite(fix.lat) && Number.isFinite(fix.lon)
      ? resolveSemanticPlace(fix, now)
      : null;
    return resolveAmbientVoiceMode({
      inFormalMeeting,
      inScheduledClass,
      placeCategory: sem?.category ?? null,
      placeLabel: sem?.label || fix?.place || "",
      groupMode: voice.groupMode,
      othersPresent: now < voice.othersPresentUntil || rp.othersPresent,
      cameraOthersPresent: rp.cameraOthersPresent,
      shortOtherBurstActive: shortOtherTracker.isActive(now),
    });
  }

  function collectEars(t: string) {
    voice.earsBuffer.push(t);
    voice.openEarsUntil = Date.now() + EARS_KEEPALIVE;
    if (voice.earsIdleTimer) clearTimeout(voice.earsIdleTimer);
    if (voice.earsBuffer.length >= EARS_MAX_SEGS) { commentEars(); return; }
    voice.earsIdleTimer = setTimeout(commentEars, EARS_IDLE);
  }
  function commentEars() {
    if (voice.earsIdleTimer) { clearTimeout(voice.earsIdleTimer); voice.earsIdleTimer = null; }
    const heard = voice.earsBuffer.join(" ").replace(/\s+/g, " ").trim();
    voice.earsBuffer = [];
    if (heard.replace(/[^\p{L}\p{N}]/gu, "").length < 4) return;
    voice.openEarsUntil = Date.now() + EARS_KEEPALIVE;
    console.log("[耳朵·开耳朵] 一段听完，点评：", heard);
    queueUserText(`${EARS_HEAD}，这一段内容是：「${heard}」）自然简短地接一句你的反应或看法，别复述原文。`);
  }

  function othersAround(): boolean {
    const now = Date.now();
    const amb = currentAmbientMode(now);
    return amb.mode !== "solo" || voice.groupMode || now < voice.othersPresentUntil || readRoomPresence(now).cameraOthersPresent;
  }

  function matchStranger(ev: Float32Array, policy: { allowCreate: boolean; allowAppendVp: boolean; why?: string } = { allowCreate: true, allowAppendVp: true }): Stranger | null {
    const now = Date.now();
    let best: Stranger | null = null, bestSim = OWNER_THRESHOLD;
    for (const s of voice.strangers) {
      const sim = cosine(ev, s.emb);
      if (sim >= bestSim) { bestSim = sim; best = s; }
    }
    if (best) {
      touchPerson(best.personId, { now });
      if (policy.allowAppendVp && voice.strangers.length && Math.random() < 0.2) addVoiceprint(best.personId, ev);
      return best;
    }
    const hit = findBestVoiceMatch(ev, knownPeople(), OWNER_THRESHOLD);
    if (hit) {
      const back: Stranger = { emb: ev, lastActive: now, personId: hit.person.id, label: hit.person.label };
      if (policy.allowAppendVp) voice.strangers.push(back);
      touchPerson(hit.person.id, { now });
      console.log(`[声纹] 又听见「${hit.person.label}」了（库里见过，相似度 ${hit.sim.toFixed(3)}）`);
      return back;
    }
    if (!policy.allowCreate) {
      console.log(`[声纹] ${policy.why === "游戏态" ? "游戏态" : `这段${policy.why || "声音不合格"}，`}未匹配段，不新建某人（文字照记，不记声纹）`);
      return null;
    }
    const label = `${STRANGER_TAG}${nextStrangerNumber()}`;
    const personId = addPerson(label);
    if (personId) addVoiceprint(personId, ev);
    const fresh: Stranger = { emb: ev, lastActive: now, personId, label };
    voice.strangers.push(fresh);
    console.log(`[声纹] 听见一个认不出的人 →「${label}」（在场 ${voice.strangers.length} 位）`);
    return fresh;
  }

  let knownCache: ReturnType<typeof loadPeople> | null = null;
  function knownPeople() {
    if (!knownCache) knownCache = loadPeople();
    return knownCache;
  }
  function nextStrangerNumber(): number {
    const used = knownPeople()
      .map((p) => Number(new RegExp(`^${STRANGER_TAG}(\\d+)$`).exec(p.label)?.[1] ?? 0))
      .concat(voice.strangers.map((s) => Number(new RegExp(`^${STRANGER_TAG}(\\d+)$`).exec(s.label)?.[1] ?? 0)))
      .concat(voice.guests.map((g) => Number(new RegExp(`^${STRANGER_TAG}(\\d+)$`).exec(g.label)?.[1] ?? 0)));
    knownCache = null;
    return Math.max(0, ...used) + 1;
  }

  function cleanAmbientSpeaker(tag?: string): string | undefined {
    if (!tag) return undefined;
    const m = /^(?:访客|旁人)（([^）]+)）$/.exec(tag.trim());
    if (!m) return undefined;
    const name = m[1].trim();
    return name && !/^某人\d+$/.test(name) && name !== "访客" ? name : undefined;
  }

  function safeNotePcMic(text: string, isOwner: boolean, speakerTag?: string): void {
    try { notePcMicLine({ text, isOwner, speaker: isOwner ? undefined : cleanAmbientSpeaker(speakerTag) }); } catch {  }
  }

  function safeNotePetDialogue(text: string): void {
    try { notePetDialogueLine(text); } catch {  }
  }

  async function handleListenText(text: string, speakerTag?: string, speakerPersonId?: number, rawSamples?: Float32Array) {
    const isOwner = !speakerTag;
    if (isOwner && isAirDictationMode() && consumeAirDictationText(text)) {
      send(socket, { type: "idle_thought", payload: { text: `🎙 已听写输入：${text.slice(0, 28)}`, emotion: "neutral" } });
      return;
    }
    const who = speakerTag ?? OWNER_TAG;
    const uiWho = isOwner ? "你" : who;
    const turnOpts = !isOwner && speakerPersonId ? { speakerPersonId } : undefined;
    const segPeak = voice.lastSegPeak;
    const isPcAmbient = !voice.addressedAlways && !voice.trustedOwnerSession;

    const rawSeg = text;
    let carried: HeldSpeech | null = null;
    if (HOLD_WAIT_ON && canStitch(voice.heldSpeech, who, Date.now())) {
      carried = voice.heldSpeech;
      voice.heldSpeech = null;
      const prevShown = stitchSpeech(carried!, "");
      text = stitchSpeech(carried!, rawSeg);
      dropLastTurn(who, prevShown);
      console.log(`[半句] 接上了：「${prevShown}」＋「${rawSeg}」→「${text}」`);
    } else if (voice.heldSpeech) {
      console.log(`[半句] 攒着的「${stitchSpeech(voice.heldSpeech, "")}」没等到后半句 → 丢掉（和以前判 NO 一样）`);
      voice.heldSpeech = null;
    }

    onAmbientSpeechHeard(text, { source: "room_voice", sceneHint: inMeetingNow() ? "开会" : undefined });

    const nowAmb = Date.now();
    const amb = currentAmbientMode(nowAmb);
    const rawNameHit = calledName(text);
    const nameCall = classifyNameCall({
      text,
      petName: chat.currentName,
      rawNameMatched: rawNameHit,
      othersAround: amb.mode !== "solo" || voice.groupMode || nowAmb < voice.othersPresentUntil,
    });
    if (rawNameHit && nameCall === "mention_about_pet") {
      console.log(`[一直听·点名消歧] 含桌宠名但属第三人称聊起/介绍，不走必应（${who}｜${amb.mode}）：${text.slice(0, 40)}`);
    }
    const ambDecision = evaluateAmbientGate({
      mode: amb.mode,
      isOwner,
      nameCall,
      addressedAlways: voice.addressedAlways || voice.trustedOwnerSession,
      waitingAnswer: waitingAnswer(),
      answerLike: answerLike(text),
      activeDesktopGuide: desktopGuide.isActive(),
      activeGameTeammate: gameTeammate.isActive(),
    });
    if (ambDecision.action === "silent") {
      const verifiedOwner = isOwner && voice.ownerOnly && !!voice.ownerEmb && nowAmb - voice.lastOwnerAt < 3000;
      if (inMeetingNow() && !casualCallNow() && verifiedOwner && noteOwnerLine(text)) {
        console.log(`[一直听·${amb.mode}] ${ambDecision.reason}（已记入会议记录）：${text.slice(0, 40)}`);
      } else {
        if (isPcAmbient && !inGameNow() && (verifiedOwner || segPeak >= FAR_VOICE_RMS)) safeNotePcMic(text, verifiedOwner, speakerTag);
        console.log(`[一直听·${amb.mode}] ${ambDecision.reason}（${who}｜${amb.reason}）：${text.slice(0, 40)}`);
      }
      if (
        amb.mode === "quiet_office"
        && isOwner
        && text.trim().length >= 3
        && nowAmb - voice.lastQuietOfficeHintAt >= QUIET_OFFICE_SKIP_HINT_COOLDOWN_MS
      ) {
        voice.lastQuietOfficeHintAt = nowAmb;
        send(socket, {
          type: "listen_skipped",
          payload: { mode: amb.mode, reason: buildQuietOfficeSkipHint(amb.reason, chat.currentName) },
        });
      }
      return;
    }

    if (ambDecision.action === "pass_direct" && nameCall === "direct_call") {
      console.log(`[一直听] 点名必应（${who}｜${amb.mode}）：`, text);
      safeNotePetDialogue(text);
      voice.gameAnchorAt = nowAmb;
      if (voice.groupMode) pushTurn(who, text);
      voice.lastInterjectAt = nowAmb;
      send(socket, { type: "asr_text", payload: { text, who: uiWho } });
      queueUserText(text, voice.groupMode || !isOwner ? who : undefined, isOwner, undefined, false, turnOpts);
      return;
    }

    if (isOwner && gameTeammate.isActive()) {
      const normalizedGameText = normalizeInGameVoiceText(text);
      const liveGameOrder = parseInGameTacticalOrder(normalizedGameText);
      const liveGameSess = liveGameOrder ? null : parseGameTeammateSessionIntent(normalizedGameText);
      if (liveGameOrder || liveGameSess) {
        console.log(`[游戏队友·直达口令] 队友在线，跳过打游戏静音/对象闸 → 直接执行「${liveGameOrder ? liveGameOrder.label : liveGameSess!.label}」：${normalizedGameText.slice(0, 40)}`);
        safeNotePetDialogue(normalizedGameText);
        voice.gameAnchorAt = Date.now();
        voice.lastInterjectAt = Date.now();
        send(socket, { type: "asr_text", payload: { text: normalizedGameText, who: uiWho } });
        queueUserText(normalizedGameText, undefined, true, undefined, false, turnOpts);
        return;
      }
      const pureFiller = /^[嗯啊哦呃唔唉哈嘿呀呢吧嘛~～。，！!？?\s]{1,2}$/.test(normalizedGameText.trim());
      if (!inMeetingNow() && !pureFiller) {
        console.log(`[游戏队友·自然对话] 队友在线且未在语音通话中，放行给桌宠理解与自主执行：${normalizedGameText.slice(0, 40)}`);
        safeNotePetDialogue(normalizedGameText);
        voice.gameAnchorAt = Date.now();
        voice.lastInterjectAt = Date.now();
        send(socket, { type: "asr_text", payload: { text: normalizedGameText, who: uiWho } });
        queueUserText(normalizedGameText, undefined, true, undefined, false, turnOpts);
        return;
      }
    }

    let activeGameScene: AddressedSceneContext["game"] | undefined;
    if (gameQuiet()) {
      const lastMine = [...voice.recentTurns].reverse().find((t) => t.who === "我");
      const now = Date.now();
      const gm = currentGameVoiceMode(now, { inGame: true, recentOwnerText: text });
      const gameTalkResult = isOwner ? gameTalkTo(text, {
        waitingAnswer: waitingAnswer(), answerLike,
        sincePetSpokeMs: lastMine?.at ? now - lastMine.at : Infinity,
        sinceAnchorMs: voice.gameAnchorAt ? now - voice.gameAnchorAt : Infinity,
      }) : "";
      const deviceNames = listAdoptedSmartDevices().map((d) => d.alias);
      const routeDec = shouldRouteGameSpeechToJudge({
        text,
        isOwner,
        gameVoiceMode: gm.mode,
        gameTalkResult,
        deviceNames,
      });
      if (routeDec.route === "banter") {
        feedBanterLine({ atMs: now, text, self: true, device: "pc_mic" });
        console.log(`[打游戏·单人] ${routeDec.why}（${who}）：${text.slice(0, 40)}`);
        return;
      }
      if (routeDec.route === "silent") {
        console.log(`[打游戏] ${routeDec.why} → 不接（${who}）：${text.slice(0, 40)}`);
        return;
      }
      if (routeDec.refreshAnchor) voice.gameAnchorAt = now;
      activeGameScene = {
        active: true,
        title: envState.envTitle || envState.envLastApp || "",
        voiceMode: gm.mode,
        petIsTeammate: gameTeammate.isActive(),
      };
      console.log(`[打游戏] ${routeDec.why} → 交情境对象闸（${gm.mode}）：${text.slice(0, 40)}`);
    }

    const voiceAppNow = Date.now();
    const voiceApp = detectActiveVoiceChannelApp({
      foregroundApp: envState.envLastApp,
      openWindows: envState.envOpenWindows,
      openWindowsAt: envState.envOpenWindowsAt,
      soundingApps: recentSoundingApps(90_000, voiceAppNow),
      audioTelemetryFresh: hasFreshAudioMeter(voiceAppNow),
      now: voiceAppNow,
    });
    const inMeeting = inMeetingNow() || Boolean(voiceApp);
    const isCasualCall = (inMeetingNow() && casualCallNow()) || (!inMeetingNow() && voiceApp?.kind === "voice_channel");
    const callDeviceNames = isCasualCall ? listAdoptedSmartDevices().map((d) => d.alias) : [];
    const through = isCasualCall && isOwner && CALL_GATE_ON
      ? (letThroughInCall(text, waitingAnswer(), answerLike) || (looksLikePetOnlyCapability(text, callDeviceNames) ? "request" : ""))
      : "";
    if (through) console.log(`[开会] ${voiceApp ? `${voiceApp.appName}` : "开黑/闲聊语音"}里这句像是${through === "answer" ? "在回它的问题" : "在使唤它"} → 照常判要不要接：${text.slice(0, 40)}`);
    if (inMeeting && !through && !voice.addressedAlways) {
      const verified = isOwner && voice.ownerOnly && !!voice.ownerEmb && Date.now() - voice.lastOwnerAt < 3000;
      if (!isCasualCall && verified && noteOwnerLine(text)) console.log(`[开会] 主人在会上说：${text.slice(0, 40)}（记进这场会，不接话）`);
      else {
        if (!isCasualCall && isPcAmbient && (verified || segPeak >= FAR_VOICE_RMS)) safeNotePcMic(text, verified, speakerTag);
        console.log(`[${isCasualCall ? "开黑/闲聊" : "开会"}] ${voiceApp ? `检测到「${voiceApp.appName}」活跃，` : ""}听见${who}说话，通话时不接话${!isCasualCall && isOwner && !verified ? "（认不准是不是主人，也不记）" : ""}`);
      }
      return;
    }

    if (!isOwner && voice.lastSegPeak < FAR_VOICE_RMS) {
      console.log(`[一直听] ${who}的声音很轻（峰值 ${voice.lastSegPeak.toFixed(3)}），像远处放的视频 / 背景声 → 不理：${text.slice(0, 30)}`);
      return;
    }

    if (voice.groupMode) {
      const noise = decideNoiseGate(judgeChatFor(true), text);
      const ownerDirectCmd = isOwner && shouldBypassGroupSilenceForOwnerCommand({
        text,
        petName: chat.currentName,
        deviceNames: listAdoptedSmartDevices().map((d) => d.alias),
        hasDirectVoiceCapability: Boolean(parseVoiceCapabilityIntent(text)) || isDeterministicSmartHomeFastCommand(text),
      });
      if (ownerDirectCmd) {
        console.log(`[群聊·直控放行] 主人发出明确桌面/助手指令，直接回应：${text.slice(0, 40)}`);
      }
      const judged = isOwner && ((waitingAnswer() && answerLike(text)) || ownerDirectCmd)
        ? "RESPOND"
        : await groupDecide(text, who, gameQuiet());
      const media = judged === "BACKCHANNEL" && !isOwner ? mediaNow() : "";
      const decision = groupMediaHush(judged, { isOwner, media });
      if (decision !== judged) console.log(`[群聊·媒体] 判了附和，但${media}、说话的认不出是谁 → 沉默：`, text);
      pushTurn(who, text);
      if (decision === "SILENT") {
        console.log(`[群聊] 沉默（${who}）：`, text);
        if (isPcAmbient && !inGameNow() && (isOwner || segPeak >= FAR_VOICE_RMS)) {
          void noise.then((ok) => { if (ok) safeNotePcMic(text, isOwner, speakerTag); });
        }
        return;
      }
      send(socket, { type: "asr_text", payload: { text, who: uiWho } });
      if (decision === "BACKCHANNEL") {
        if (Date.now() - voice.lastInterjectAt < 8000) { console.log("[群聊] 附和冷却中→沉默"); return; }
        if (!(await noise)) { console.log(`[群聊] 判了附和，但噪音闸拦下→沉默：`, text); return; }
        const line = BACKCHANNELS[Math.floor(Math.random() * BACKCHANNELS.length)];
        console.log(`[群聊] 附和（${who}）：`, text, "→", line);
        voice.lastInterjectAt = Date.now();
        quickReply(line);
        pushTurn("我", line);
        return;
      }
      console.log(`[群聊] 回应（${who}）：`, text);
      void noise.then((ok) => { if (ok) safeNotePetDialogue(text); });
      voice.lastInterjectAt = Date.now();
      queueUserText(text, who, isOwner, noise, false, isOwner && isPcAmbient ? { ...turnOpts, ambientVoice: true } : turnOpts);
      return;
    }

    const answering = isOwner && waitingAnswer() && answerLike(text);
    if (answering) console.log(`[对象闸] 它正等着回答，这句「${text}」就是在回它 → 接`);
    const sure = isOwner && voice.addressedAlways;
    const others = othersAround();
    const bargeInStreak = Date.now() - voice.lastBargeInAt <= BARGE_IN_WINDOW_MS ? voice.bargeInStreak : 0;
    const gate = answering ? Promise.resolve(true) : decideNoiseGate(judgeChatFor(others), text);
    const ctxLines = ADDRESSED_GATE_ON && isOwner ? recentCtxLines() : "";
    const media = ADDRESSED_GATE_ON && isOwner ? mediaNow() : "";
    const sceneCtx: AddressedSceneContext = {
      ...(media ? { media } : {}),
      othersAround: others,
      ...(voiceApp ? { voiceCallApp: voiceApp.appName } : {}),
      ...(activeGameScene ? { game: activeGameScene } : {}),
    };
    const canSmartTurnHold = HOLD_WAIT_ON && isOwner && !answering && !sure && !carried
      && Boolean(rawSamples && rawSamples.length >= 3200)
      && smartTurnAvailable()
      && worthHolding(rawSeg)
      && resolveUrgentStopTarget({ text: rawSeg, desktopGuideActive: true, gameTeammateActive: true, workTaskRunning: true }) === "none";
    const smartTurnP = canSmartTurnHold && rawSamples
      ? predictSmartTurn(rawSamples, 600).catch(() => null)
      : Promise.resolve(null);
    const addressed: Promise<AddressedVerdict> = answering || sure ? Promise.resolve("YES")
      : ADDRESSED_GATE_ON && isOwner
      ? Promise.all([
          decideAddressedToMe(judgeChatFor(others), { name: chat.currentName, text, recentCtx: ctxLines, othersAround: others, scene: sceneCtx }),
          smartTurnP,
        ]).then(([v, st]) => {
            if (v === "YES" && st && st.prob < 0.38) {
              console.log(`[SmartTurn] 声学语调未完（完结概率 ${(st.prob * 100).toFixed(0)}% < 38%）→ 暂不抢话，转半句等待「${rawSeg.slice(0, 24)}」`);
              return "WAIT" as const;
            }
            const lastMine = [...voice.recentTurns].reverse().find((t) => t.who === "我");
            const deviceNames = listAdoptedSmartDevices().map((d) => d.alias);
            const g = mediaGuard(v, {
              media,
              text,
              name: chat.currentName,
              sincePetSpokeMs: lastMine?.at ? Date.now() - lastMine.at : Infinity,
              petLastLine: lastMine?.text,
              deviceNames,
              soloGame: activeGameScene?.active === true && activeGameScene.voiceMode === "solo_game",
            });
            if (g.why) console.log(`[对象闸·媒体] 判断器说在跟它说，但${g.why} → 改成不接`);
            const ng = nearbyConversationGuard(g.verdict, { text, name: chat.currentName, othersAround: others, bargeInStreak, deviceNames });
            if (ng.why) console.log(`[对象闸·身边对话] 判断器说在跟它说，但${ng.why} → 改成不接`);
            return ng.verdict;
          })
      : Promise.resolve("YES");
    if (ADDRESSED_GATE_ON && isOwner) void addressed.then((v) => console.log(`[对象闸] 判 ${v}「${text.slice(0, 30)}」${media ? `（${media}）` : ""}${activeGameScene ? `（游戏:${activeGameScene.voiceMode}）` : ""}`));
    void gate.then((ok) => logJudgeConfidence("噪音闸", NOISE_SYS, text, NOISE_OPTIONS, "OK", ok ? "OK" : "SKIP"));
    if (ADDRESSED_GATE_ON && isOwner) {
      void addressed.then((v) => logJudgeConfidence(
        "对象闸", ADDRESSED_SYS(chat.currentName, Boolean(ctxLines), others, sceneCtx),
        ctxLines ? `最近对话：\n${ctxLines}\n\n最新一句：${text}` : text,
        ADDRESSED_OPTIONS, "YES", v,
      ));
    }
    if (process.env.PARTITA_SHADOW_ADDRESSED === "1" && ADDRESSED_GATE_ON && isOwner) void compareAddressedVariants(text);
    console.log(`[耳朵·一直听] ${who}识别：`, text);
    send(socket, { type: "asr_text", payload: { text, who: uiWho } });
    pushTurn(who, text);
    const bothGates = Promise.all([gate, addressed]).then(([noiseOk, verdict]) => {
      if (isPcAmbient && !voice.listening) {
        console.log(`[耳朵·一直听] 一直听已关闭，丢弃在途待发句：`, text.slice(0, 40));
        return false;
      }
      const a = decideHold({ noiseOk, verdict, rawSeg, carried, who, now: Date.now(), on: HOLD_WAIT_ON });
      if (a.act === "hold") {
        voice.heldSpeech = a.next;
        console.log(`[半句] 攒着「${stitchSpeech(a.next, "")}」，等后半句（${HOLD_WINDOW_MS / 1000}秒内）`);
        return false;
      }
      if (a.act === "drop" && noiseOk) {
        console.log(`[对象闸] ${a.why} → 不接话：`, text.slice(0, 40));
        if (isPcAmbient && !inGameNow() && (isOwner || segPeak >= FAR_VOICE_RMS)) safeNotePcMic(text, isOwner, speakerTag);
      }
      if (a.act === "reply") safeNotePetDialogue(text);
      return a.act === "reply";
    });
    queueUserText(text, isOwner ? undefined : who, isOwner, bothGates, false, isOwner && isPcAmbient && !answering ? { ...turnOpts, ambientVoice: true } : turnOpts);
  }

  function recordOwnerVoiceEmotion(rawEmotion?: string): void {
    const parsed = parseSenseVoiceEmotion(rawEmotion || "");
    if (!parsed) return;
    voice.lastVoiceEmotion = { code: parsed.code, label: parsed.label, raw: parsed.raw, atMs: Date.now() };
    if (parsed.code !== "neutral") {
      console.log(`[耳朵·语音情绪] 听出主人语调偏「${parsed.label}」（${parsed.raw}）`);
    }
  }

  function onSegment(samples: Float32Array, streamText?: string, precomputedEmb?: Float32Array | null, rawEmotion?: string) {
    const getText = (): string => {
      if (streamText === undefined) return recognizeSafe(samples);
      const t = streamText.trim();
      if (!t || (isJunkText(t) && !(waitingAnswer() && answerLike(t)))) return "";
      if (looksGarbled(t)) { console.log("[耳朵] 识别像乱码，丢弃：", t); return ""; }
      return t;
    };
    if (voice.ownerOnly && voice.ownerEmb && Date.now() < voice.openEarsUntil) {
      const t = getText();
      if (t) { console.log("[耳朵·开耳朵] 收录：", t); collectEars(t); }
      return;
    }
    if (!(voice.ownerOnly && voice.ownerEmb)) {
      const t = getText();
      if (voice.wakeCheck) { const cb = voice.wakeCheck; voice.wakeCheck = null; cb(true, "没录主人声纹，不核"); }
      if (t) {
        recordOwnerVoiceEmotion(rawEmotion);
        handleListenText(t);
      }
      return;
    }
    const ev = precomputedEmb !== undefined ? precomputedEmb : embed(samples);
    if (!ev) {
      if (voice.trustedOwnerSession) {
        const shortText = getText();
        if (shortText) {
          voice.lastOwnerAt = Date.now();
          bargeInIfReplying(shortText);
          console.log("[诊断] ⌚ 手表按键短句 → 佩戴者本人直说：", shortText);
          handleListenText(shortText);
        }
        return;
      }
      const unknownText = getText();
      if (unknownText) {
        addUtterance({ personId: null, text: unknownText, addressedToPet: calledName(unknownText), peakRms: voice.lastSegPeak });
        console.log("[诊断] 这段太短算不出声纹 → 已落入 UNKNOWN 句库，不触发回复");
      } else {
        console.log("[诊断] 这段太短算不出声纹，丢弃");
      }
      return;
    }
    pruneGuests();
    let ownerSim = cosine(ev, voice.ownerEmb);
    for (const extra of voice.extraOwnerEmbs) {
      if (extra.length === ev.length) {
        const s = cosine(ev, extra);
        if (s > ownerSim) ownerSim = s;
      }
    }
    const ownerThr = voice.ownerThreshold;
    if (voice.trustedOwnerSession && !voice.wakeCheck) {
      console.log(`[诊断] ⌚ 手表按键说话（声纹最高相似度 ${ownerSim.toFixed(3)}）→ 佩戴者本人直说`);
      if (samples.length >= 19200 && segPeakRms(samples) >= FAR_VOICE_RMS) {
        try { voice.onTrustedOwnerEmb?.(ev); } catch {  }
      }
      voice.lastOwnerAt = Date.now();
      const t = getText();
      if (!t) { console.log("[诊断] 手表主动说话识别为空/杂音，丢弃"); return; }
      recordOwnerVoiceEmotion(rawEmotion);
      bargeInIfReplying(t);
      console.log("[诊断] 主人识别出（手表）：", t);
      if (isOpenEarsTrigger(t)) {
        startOpenEars();
        send(socket, { type: "asr_text", payload: { text: t, who: "你" } });
        quickReply("好，我听听~");
        return;
      }
      handleListenText(t, undefined, undefined, samples);
      return;
    }
    if (voice.wakeCheck) {
      const cb = voice.wakeCheck;
      voice.wakeCheck = null;
      const t = getText();
      const ok = ownerSim >= ownerThr || (!!t && calledName(t) && ownerSim >= WAKE_NAME_SIM);
      cb(ok, ok ? "" : `不像是你叫的（声纹 ${ownerSim.toFixed(2)}${t ? "" : "，没听出字"}）`);
      if (!ok) return;
    }
    console.log(`[诊断] 与主人声纹相似度 ${ownerSim.toFixed(3)}（门槛 ${ownerThr}，${ownerSim >= ownerThr ? "✅判为主人" : "❌不是主人"}）`);
    const quality = analyzeVoiceQuality(samples, segPeakRms(samples), FAR_VOICE_RMS);
    const inGame = inGameNow();
    const othersOk = othersEvidenceUsable(quality, inGame);
    if (OTHERS_PRESENT_ON && provesOthersPresent(ownerSim, samples.length) && !othersOk) {
      console.log(`[声纹] 一句不像主人的长话(${ownerSim.toFixed(3)})，但${qualityFlaws(quality)}${inGame ? "（在打游戏）" : ""} → 不算身边有别人`);
    }
    if (OTHERS_PRESENT_ON && othersOk && provesOthersPresent(ownerSim, samples.length)) {
      if (Date.now() >= voice.othersPresentUntil) {
        console.log(`[声纹] 听见一句不是主人的长话(${ownerSim.toFixed(3)}) → 进入多人模式，${OTHERS_PRESENT_TIMEOUT / 1000}秒内不做短句跟随`);
      }
      voice.othersPresentUntil = Date.now() + OTHERS_PRESENT_TIMEOUT;
      onRoomChange?.();
    } else if (OTHERS_PRESENT_ON && othersOk && samples.length < SHORT_FOLLOW_MAX) {
      const wasActive = shortOtherTracker.isActive();
      const nowActive = shortOtherTracker.recordShortNonOwner({
        ownerSim,
        peakRms: quality.peakRms,
        farVoiceRms: FAR_VOICE_RMS,
      });
      if (nowActive) {
        if (!wasActive && Date.now() >= voice.othersPresentUntil) {
          console.log(`[声纹] 短时间内多次听到近场非主人短句(${ownerSim.toFixed(3)}) → 自动进入社交克制态 ${OTHERS_PRESENT_TIMEOUT / 1000}秒`);
        }
        voice.othersPresentUntil = Math.max(voice.othersPresentUntil, Date.now() + OTHERS_PRESENT_TIMEOUT);
        onRoomChange?.();
      }
    }
    const nowSeg = Date.now();
    const shortFollow = quality.peakRms >= FAR_VOICE_RMS && shortFollowOk(ownerSim, samples.length, voice.lastOwnerAt, voice.othersPresentUntil, nowSeg);
    let cachedText: string | undefined;
    const readTextOnce = () => {
      if (cachedText === undefined) cachedText = getText();
      return cachedText;
    };
    let activeTaskFollow = false;
    if (
      ownerSim < ownerThr
      && !shortFollow
      && samples.length < SHORT_FOLLOW_MAX
      && quality.peakRms >= FAR_VOICE_RMS
      && ownerSim >= Math.max(SHORT_FOLLOW_FLOOR, ownerThr - ACTIVE_TASK_FOLLOW_MARGIN)
    ) {
      const candidateText = readTextOnce();
      const deviceNames = listAdoptedSmartDevices().map((d) => d.alias);
      const hasActiveGuiOrCommand =
        isMiniSkydiveFastGuiRunning()
        || Boolean(recentMiniSkydiveJob(nowSeg, ACTIVE_TASK_FOLLOW_WINDOW_MS))
        || Boolean(candidateText && (parseVoiceCapabilityIntent(candidateText) || looksLikePetOnlyCapability(candidateText, deviceNames)));
      activeTaskFollow = activeTaskOwnerFollowOk({
        ownerSim,
        ownerThreshold: ownerThr,
        samplesLen: samples.length,
        peakRms: quality.peakRms,
        lastOwnerAt: voice.lastOwnerAt,
        othersPresentUntil: voice.othersPresentUntil,
        cameraOthersPresent: readRoomPresence(nowSeg).cameraOthersPresent,
        now: nowSeg,
        hasActiveGuiOrCommand,
      });
    }
    if (ownerSim >= ownerThr || shortFollow || activeTaskFollow) {
      if (ownerSim < ownerThr) {
        console.log(
          activeTaskFollow
            ? `[声纹] 临近门槛(${ownerSim.toFixed(3)})且处于主人操控续句窗口→当主人（不误入群聊）`
            : `[声纹] 短句声纹不稳(${ownerSim.toFixed(3)})但紧跟主人对话→当主人`,
        );
      }
      const nowOwner = Date.now();
      voice.lastOwnerAt = nowOwner;
      if (
        ownerSim >= ownerThr
        && samples.length >= 19200
        && quality.peakRms >= FAR_FIELD_RMS
        && quality.peakRms < 0.28
        && nowOwner - lastFarfieldArchiveAt >= 5 * 60_000
      ) {
        lastFarfieldArchiveAt = nowOwner;
        try {
          archiveFarfieldOwnerSample({
            vec: ev,
            anchorVecs: [voice.ownerEmb, ...voice.extraOwnerEmbs],
            rms: quality.peakRms,
            source: inGame ? "game_shout" : "pc_farfield",
            nowMs: nowOwner,
          });
        } catch {  }
      }
      const t = readTextOnce();
      if (!t) { console.log("[诊断] 判为主人但识别为空/杂音，丢弃"); return; }
      recordOwnerVoiceEmotion(rawEmotion);
      bargeInIfReplying(t);
      console.log("[诊断] 主人识别出：", t);
      if (isOpenEarsTrigger(t)) {
        startOpenEars();
        console.log("[耳朵] 主人让我听听 → 开耳朵（按停顿分段点评）");
        send(socket, { type: "asr_text", payload: { text: t, who: "你" } });
        quickReply("好，我听听~");
        return;
      }
      handleListenText(t, undefined, undefined, samples);
      return;
    }
    let best: Guest | null = null, bestSim = OWNER_THRESHOLD;
    for (const g of voice.guests) { const s = cosine(ev, g.emb); if (s >= bestSim) { bestSim = s; best = g; } }
    if (best) {
      const now = Date.now();
      best.lastActive = now;
      if (best.personId) {
        touchPerson(best.personId, { now });
        if (!qualityFlaws(quality) && Math.random() < 0.2) addVoiceprint(best.personId, ev);
      }
      onRoomChange?.();
      const t = readTextOnce();
      bargeInIfReplying(t);
      if (t) {
        addUtterance({ personId: best.personId || null, text: t, addressedToPet: calledName(t) || voice.groupMode, peakRms: voice.lastSegPeak });
        if (best.personId) saveLiveVoiceClip(best.personId, samples, t, voice.lastSegPeak);
        handleListenText(t, guestSpeakerTag(best.label), best.personId || undefined);
      }
      return;
    }
    const t = readTextOnce();
    if (!t) { console.log("[诊断] 不是主人、识别为空/杂音，丢弃"); return; }
    const NAME_MAX_LEN = 25;
    const guestAmb = currentAmbientMode();
    const guestNameKind = classifyNameCall({
      text: t,
      petName: chat.currentName,
      rawNameMatched: calledName(t),
      othersAround: true,
    });
    if (guestAmb.mode !== "quiet_office" && guestNameKind === "direct_call" && t.length <= NAME_MAX_LEN) {
      const resolved = resolveGuestIdentity(ev, voice.strangers, knownPeople(), {
        threshold: OWNER_THRESHOLD,
        now: Date.now(),
        nextStrangerNumber,
        addPerson,
        addVoiceprint,
        touchPerson,
      });
      if (resolved.promotedStrangerIndex >= 0) voice.strangers.splice(resolved.promotedStrangerIndex, 1);
      voice.guests.push(resolved.guest);
      knownCache = null;
      console.log(`[声纹] ${resolved.returning ? `老访客「${resolved.guest.label}」回来了` : `新访客「${resolved.guest.label}」获准`}（叫了名字），访客数`, voice.guests.length);
      pruneGuests();
      addUtterance({ personId: resolved.guest.personId || null, text: t, addressedToPet: true, peakRms: voice.lastSegPeak });
      if (resolved.guest.personId) saveLiveVoiceClip(resolved.guest.personId, samples, t, voice.lastSegPeak);
      handleListenText(t, guestSpeakerTag(resolved.guest.label), resolved.guest.personId || undefined);
      return;
    }
    const s = matchStranger(ev, strangerEnrollPolicy(quality, { gameQuiet: GAME_TALK_ON && inGame, calledPet: calledName(t) }));
    if (!s) {
      addUtterance({ personId: null, text: t, addressedToPet: calledName(t), peakRms: voice.lastSegPeak });
      handleListenText(t, strangerSpeakerTag(""));
      return;
    }
    s.lastActive = Date.now();
    pruneGuests();
    addUtterance({ personId: s.personId || null, text: t, addressedToPet: calledName(t), peakRms: voice.lastSegPeak });
    if (s.personId) saveLiveVoiceClip(s.personId, samples, t, voice.lastSegPeak);
    handleListenText(t, strangerSpeakerTag(s.label), s.personId || undefined);
  }
  function feedStream(int16: Int16Array) {
    if (!streamReady()) return;
    if (!voice.asrStream) voice.asrStream = newAsrStream();
    const f = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) f[i] = int16[i] / 32768;
    voice.uttBuf.push(f); voice.uttLen += f.length;
    const MAX_UTT_SAMPLES = 16_000 * 60;
    while (voice.uttLen > MAX_UTT_SAMPLES && voice.uttBuf.length > 1) {
      const dropped = voice.uttBuf.shift();
      if (dropped) voice.uttLen -= dropped.length;
    }

    feedAsrStream(voice.asrStream, f);
    const vadSpeech = asrVadSpeechActive(voice.asrStream);

    if ((chat.replying || chat.audioPlaying) && voice.ownerOnly && voice.ownerEmb && Date.now() - voice.interjectTime > 4000) {
      const g = new Float32Array(voice.bargeRem.length + f.length);
      g.set(voice.bargeRem, 0); g.set(f, voice.bargeRem.length);
      let off = 0;
      for (; off + BARGE_WIN <= g.length; off += BARGE_WIN) {
        let e = 0;
        let zc = 0;
        for (let i = off; i < off + BARGE_WIN; i++) {
          const v = g[i];
          e += v * v;
          if (i > off && ((v >= 0) !== (g[i - 1] >= 0))) zc++;
        }
        const rms = Math.sqrt(e / BARGE_WIN);
        const zcr = zc / BARGE_WIN;
        if (rms > voice.replyPeakRms) voice.replyPeakRms = rms;
        voice.echoFloor = voice.echoFloor * 0.95 + rms * 0.05;
        const thr = Math.max(BARGE_RMS, voice.echoFloor * 2.5);
        const thinkingOnly = chat.replying && !chat.audioPlaying;
        const okFrame = shouldAcceptBargeInFrame({
          rms,
          thr,
          zcr,
          thinkingOnly,
          elapsedSincePlayMs: Date.now() - voice.audioPlayStartAt,
          vadSpeech,
        });
        if (okFrame) {
          if (++voice.bargeRun >= BARGE_WINDOWS) {
            console.log(`[全双工] 播音中检测到明显人声(rms≈${rms.toFixed(3)} > 门槛${thr.toFixed(3)}[回声地板${voice.echoFloor.toFixed(3)}×2.5], zcr=${zcr.toFixed(2)}, vad=${vadSpeech === null ? "n/a" : vadSpeech ? "speech" : "shout"}) → 打断`);
            bargeInIfReplying(); voice.bargeRun = 0;
          }
        } else voice.bargeRun = 0;
      }
      voice.bargeRem = g.slice(off);
    } else { voice.bargeRun = 0; voice.bargeRem = new Float32Array(0); voice.echoFloor = 0.003; }

    let chunkPeakRms = 0;
    for (let off = 0; off + BARGE_WIN <= f.length; off += BARGE_WIN) {
      let e = 0; for (let i = off; i < off + BARGE_WIN; i++) e += f[i] * f[i];
      const r = Math.sqrt(e / BARGE_WIN);
      if (r > voice.uttPeak) voice.uttPeak = r;
      if (r > chunkPeakRms) chunkPeakRms = r;
    }
    if (chunkPeakRms === 0 && f.length > 0) {
      let e = 0; for (let i = 0; i < f.length; i++) e += f[i] * f[i];
      chunkPeakRms = Math.sqrt(e / f.length);
    }
    const nowFeed = Date.now();
    const curPartial = asrPartial(voice.asrStream).trim();
    if (chunkPeakRms > 0.012) lastSpeechRmsAt = nowFeed;
    if (curPartial !== lastPartialText) {
      lastPartialText = curPartial;
      lastPartialChangeAt = nowFeed;
    }

    const farOnlyWhileThinking = chat.replying && !chat.audioPlaying && voice.uttPeak < FAR_VOICE_RMS;
    if ((chat.replying || (chat.audioPlaying && nowFeed - voice.audioPlayStartAt > 800)) && !farOnlyWhileThinking && curPartial.length >= voice.bargeBaseLen + 2) {
      console.log("[打断] 识别到你(新)开口 → 停");
      bargeInIfReplying(curPartial);
    }

    if (!chat.replying && !chat.audioPlaying && voice.ownerOnly && voice.ownerEmb && voice.uttPeak >= FAR_VOICE_RMS && !(GAME_TALK_ON && inGameNow())) maybeInterject();

    if (asrIsEndpoint(voice.asrStream)) {
      processUtterance("端点");
    } else if (curPartial && lastSpeechRmsAt > 0 && isFastEndpointReady(curPartial, nowFeed - lastSpeechRmsAt, nowFeed - lastPartialChangeAt)) {
      processUtterance("快端点");
    }
  }

  function recentCtxLines(): string {
    return voice.recentTurns.map((t) => `${t.who}：${t.text}`).join("\n");
  }

  function mediaNow(now = Date.now()): string {
    try {
      const h = heardInput(now);
      if (h && h.phase === "ongoing" && (h.kind === "video" || h.kind === "music" || h.kind === "browser")) {
        return `电脑正在放声音（${h.source || h.label}）`;
      }
      const o = ownerStateNow(now);
      if (o.freshness === "active" && o.activity && MEDIA_ACTIVITIES.has(o.activity)) return `他在${o.label}`;
    } catch {  }
    return "";
  }

  async function compareAddressedVariants(text: string): Promise<void> {
    try {
      const ctx = recentCtxLines();
      if (!ctx) return;
      const [withCtx, without] = await Promise.all([
        decideAddressedToMe(judgeChatFor(othersAround()), { name: chat.currentName, text, recentCtx: ctx }),
        decideAddressedToMe(judgeChatFor(othersAround()), { name: chat.currentName, text, recentCtx: "" }),
      ]);
      if (withCtx !== without) {
        console.log(`[对象闸·对照] 两版不一致「${text.slice(0, 40)}」`
          + `　给上下文=${withCtx}　不给=${without}`);
      }
    } catch {  }
  }

  function secondPass(samples: Float32Array, streamText: string, peak: number) {
    if (!SECOND_PASS_ON || MIC_FINALIZE_ON || peak >= FAR_FIELD_RMS) return;
    if (!initOfflineAsr()) return;
    const t0 = Date.now();
    void recognizeOfflineAsync(samples, { priority: "normal" })
      .then((offline) => {
        if (!offline) return;
        const agree = textAgreement(streamText, offline);
        console.log(`[耳朵·第二遍] 远场嫌疑(峰值${peak.toFixed(3)}<${FAR_FIELD_RMS})，离线又听了一遍（${Date.now() - t0}ms）\n`
          + `   流式："${streamText}"\n`
          + `   离线："${offline}"\n`
          + `   一致度 ${(agree * 100).toFixed(0)}%　${agree < 0.3 ? "← 两边差很多，这段不确定" : ""}`);
      })
      .catch(() => {});
  }

  let lastSpeechRmsAt = 0;
  let lastPartialText = "";
  let lastPartialChangeAt = 0;
  let lastFarfieldArchiveAt = 0;

  function processUtterance(reason: string) {
    lastSpeechRmsAt = 0;
    lastPartialText = "";
    lastPartialChangeAt = 0;
    voice.lastJudgedLen = 0;
    voice.bargeBaseLen = 0;
    if (!voice.asrStream || voice.uttLen === 0) return;
    const text = polishHeard(asrPartial(voice.asrStream));
    const streamEmotionRaw = asrLastEmotionRaw(voice.asrStream);
    const vadSamples = asrTakeFinalSamples(voice.asrStream);
    asrReset(voice.asrStream);
    let samples: Float32Array;
    if (vadSamples && vadSamples.length >= BARGE_WIN) {
      samples = vadSamples;
      voice.uttBuf = []; voice.uttLen = 0; voice.uttPeak = 0;
    } else {
      const all = new Float32Array(voice.uttLen);
      let o = 0; for (const c of voice.uttBuf) { all.set(c, o); o += c.length; }
      voice.uttBuf = []; voice.uttLen = 0; voice.uttPeak = 0;
      let endIdx = all.length;
      for (let i = all.length - BARGE_WIN; i >= 0; i -= BARGE_WIN) {
        let e = 0; for (let j = i; j < i + BARGE_WIN; j++) e += all[j] * all[j];
        if (Math.sqrt(e / BARGE_WIN) > 0.01) { endIdx = Math.min(all.length, i + BARGE_WIN * 8); break; }
      }
      samples = all.subarray(0, endIdx);
    }
    let peak = 0;
    for (let i = 0; i + BARGE_WIN <= samples.length; i += BARGE_WIN) {
      let e = 0; for (let j = i; j < i + BARGE_WIN; j++) e += samples[j] * samples[j];
      const r = Math.sqrt(e / BARGE_WIN); if (r > peak) peak = r;
    }
    if (peak < LISTEN_MIN_RMS) { console.log(`[诊断] ${reason}=太轻(峰值${peak.toFixed(3)}<${LISTEN_MIN_RMS})，丢弃幽灵段`); return; }
    if (!text || (!(waitingAnswer() && answerLike(text)) && (isJunkText(text) || looksGarbled(text)))) {
      if (text) console.log(`[诊断] ${reason}=空/语气词/乱码，丢弃："${text}"（音量峰值rms≈${peak.toFixed(3)}）`);
      return;
    }
    console.log(`[诊断] ${reason}断句 时长${(samples.length / 16000).toFixed(2)}s 音量峰值rms≈${peak.toFixed(3)} ${chat.replying ? "(它正说话←压制场景)" : "(它没说话←正常)"} 文字"${text}" → 进入认人`);
    const alreadySenseVoiceFinal = streamEngineKind() === "sensevoice_vad" && finalizeRoute().mode !== "cloud";
    if (alreadySenseVoiceFinal || !MIC_FINALIZE_ON || (!offlineReady() && finalizeRoute().mode !== "cloud")) {
      voice.lastSegPeak = peak;
      onSegment(samples, text, undefined, streamEmotionRaw);
      if (!alreadySenseVoiceFinal) secondPass(samples, text, peak);
      return;
    }
    const seg = samples.slice();
    finalTail = finalTail
      .then(() => finalizeAndHandle(seg, text, peak, streamEmotionRaw))
      .catch((e) => console.error("[耳朵·定稿] 出错（这句没交出去）：", e));
  }

  let finalTail: Promise<void> = Promise.resolve();

  async function finalizeAndHandle(samples: Float32Array, streamText: string, peak: number, fallbackEmotionRaw = ""): Promise<void> {
    const t0 = Date.now();
    let timedOut = false;
    const limit = micFinalizeTimeoutMs(samples.length);
    const route = finalizeRoute();
    let offline: string | null = null;
    let detectedEmotionRaw = fallbackEmotionRaw;
    let who = "SenseVoice";
    const needPreEmb = voice.ownerOnly && Boolean(voice.ownerEmb) && Date.now() >= voice.openEarsUntil;
    let precomputedEmb: Float32Array | null | undefined;
    const computePreEmbOnce = () => {
      if (needPreEmb && precomputedEmb === undefined) {
        try { precomputedEmb = embed(samples); } catch { precomputedEmb = null; }
      }
    };
    if (route.mode === "cloud") {
      const cloudP = recognizeCloud(samples, cloudTimeoutMs(samples.length));
      computePreEmbOnce();
      offline = await cloudP;
      who = "云端";
    }
    if (offline === null && offlineReady()) {
      who = route.mode === "cloud" ? "SenseVoice（云端没答上来）" : "SenseVoice";
      const offP = recognizeOfflineAsyncFull(samples, { priority: "high" });
      computePreEmbOnce();
      const offFull = await Promise.race([
        offP,
        new Promise<null>((r) => setTimeout(() => { timedOut = true; r(null); }, limit)),
      ]);
      if (offFull) {
        offline = offFull.text;
        if (offFull.emotion) detectedEmotionRaw = offFull.emotion;
      }
    }
    const picked = pickFinalText(streamText, offline ? polishHeard(offline) : offline, calledName);
    const ms = Date.now() - t0;
    if (timedOut) console.log(`[耳朵·定稿] ${who} 超过 ${Math.round(limit)}ms 没认完 → 用流式："${streamText}"`);
    else if (offline === null) console.log(`[耳朵·定稿] ${who} 没认出来 → 用流式："${streamText}"`);
    else if (picked.text !== streamText) console.log(`[耳朵·定稿] ${picked.from === "offline" ? `改用 ${who}` : `${who} 多出一大截，仍用流式`}（${ms}ms）\n   流式："${streamText}"\n   定稿："${offline ?? ""}"`);
    else console.log(`[耳朵·定稿] 两边一致（${who}，${ms}ms）`);
    voice.lastSegPeak = peak;
    onSegment(samples, picked.text, precomputedEmb, detectedEmotionRaw);
  }

  return { collectEars, commentEars, processUtterance, handleListenText, feedStream, onSegment };
}
