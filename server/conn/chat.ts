import fs from "node:fs";
import type { WebSocket } from "ws";
import type { GivenFile, GivenImage } from "../../shared/protocol";
import { asrPartial } from "../asr-stream";
import { archiveMessage, attachArchiveSticker } from "../consoleActions";
import { continuityModeInstruction, continuityModeLabel } from "../continuityMode";
import { embedReady, embedText } from "../embed";
import { SPEND, energyLabel, getEnergy, spendEnergy } from "../energy";
import { gateProactiveLine, recordFact } from "../factLedger";
import type { ConversationFloor } from "../floor";
import { obviouslyNoSearch } from "../judge/smallTalk";
import type { WorkDecision } from "../router/decision";
import { looksLikeNo, looksLikeYes } from "../router/decision";
import { WHERE_ASK_LINE, currentWhere, declinesWhereAsk, latestKnownPhoneFix, localizeNearQuery, needWhereAsk, noteWhere, placeFromAnswer, placeSaidIn, privateWhereBlock, whereaboutsBlock } from "../whereNow";
import { resolveSemanticPlace, PLACE_CATEGORY_LABEL, upsertUserSemanticPlace } from "../whereSemantic";
import { cardBriefFor } from "../chatCardUse";
import { mergeStreamUsage, type StreamUsageAcc } from "../budgetGuard";
import { CHAT_MODEL, dchat, interactiveJudgeChat, judgeChat, privateJudge } from "../llm";
import {
  executeSelfControlTurn,
  isUndoSelfControlUtterance,
  looksLikeCompoundSelfControl,
  looksLikeSelfControlCandidate,
  parseFastSelfControl,
  type PlannedAction,
} from "../selfControl/dispatcher";
import { createLiveSelfControlDeps, FORBIDDEN_SELF_CONTROL_RE, listAllAvatars } from "../selfControl/registry";
import { getAvatarSettings } from "../avatarStore";
import { decideReplyExpect, followUpDelayMs } from "../judge/replyExpectJudge";
import { type Episode, addStyleSample, episodeSourceMark, listFacts, notePicked, pickStyleSamples, profileForPromptRelevant, queryBigramsOf, recallEpisodesHybrid, recallEpisodesScored, recentOwnerMatters, removeEpisode, recallMissedTheWords, recallRulesHybrid, recordUsage, selfEpisodesSince, staleObjectMark, unresolvedDoingMark } from "../memory";
import { getMood, moodDeltaFromMix, moodLabel, nudgeMood } from "../mood";
import { activePersonaMemoryScope, isCleanStyleSample, listPersonaCards } from "../persona";
import { getLifeAutonomyPrefs } from "../life/lifeAutonomy";
import { maybeCaptureLifeNoteFromChat, queryLifeWishlistContext } from "../life/lifeWishlist";
import { appParts, getAppTimeZone } from "../timezone";
import { timelineContextLine } from "../devices/activityTimeline";
import { ownerDayChatContext, ownerDayContextMatch } from "../ownerDayState";
import { openJobView } from "../openJob";
import { judgeContext } from "../provenance";
import { addUtterance, getPersonEncounterSummary, getPersonProfileCard } from "../people";
import { recentNonOwnerEpisodesForPerson } from "../social/guestMemory";
import { embedEpisode } from "../memoryVec";
import { buildRoomParticipants, formatRoomPeopleContext } from "../social/roomPeople";
import { recordNonOwnerEpisode } from "../social/guestMemory";
import { broadcastEpisodes } from "../ws/hub";
import { privacyOn, setPrivacy } from "../privacy";
import { blockedPlaceholder, decideCanSend } from "../privacyGate";
import { broadcastPeople } from "../ws/peopleHandlers";
import { evaluateWorkExecution, mayTriggerWork } from "../workBoundary";
import { looksLikeInstall } from "../handInstall";
import { looksLikeRetry } from "../work";
import { liveCommandOf } from "../live/mode";
import { setLiveByOwner } from "../live/run";
import { addConversationTime, closenessLabel, markMilestoneCelebrated, penalizeIfHurt, pendingMilestone, relationshipLabel } from "../relationship";
import { recordBehaviorTransientEvent } from "../runtime/behavior/BehaviorRuntime";
import { getCachedWeather } from "../weather";
import { buildWeatherRichBubble } from "../devices/richBubble";
import { assembleConversationContext } from "../runtime/context/ContextAssembler";
import { formatConversationContext } from "../runtime/context/ContextFormatter";
import { type ContextRolloutMode, selectConversationMessages } from "../runtime/context/ContextRollout";
import { logContextDarkLaunch } from "../runtime/context/ContextTrace";
import type { ContextCandidate } from "../runtime/context/ContextTypes";
import { buildUnifiedContextCandidates, readUnifiedContext } from "../context/contextHub";
import { legacyEpisodeCandidates, legacyProfileFactCandidates, legacyRuleCandidates } from "../runtime/context/LegacyContextAdapter";
import type { RuntimeEventSource } from "../runtime/events/RuntimeEvent";
import { RUNTIME_STATE_EVENT_TYPES, type RuntimeStateEventPayloadMap, type RuntimeStateEventType } from "../runtime/events/RuntimeStateEvent";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import type { OngoingProvider } from "../runtime/state/OngoingProvider";
import { recentActivityContextLine, screenTimeContextLine } from "../screentime";
import { recentActivityCandidate, screenTimeContextMatch } from "../recentActivityBlock";
import { heardInput, inMeetingNow, casualCallNow } from "../screenrec/recorder";
import { hitsForPrompt, webSearch } from "../search";
import type { Pending } from "../state/askTypes";
import { avatarAct } from "../state/avatarAct";
import { envState } from "../state/envState";
import { todoEcho } from "../state/todoEcho";
import { openTodos, recentlyClosedTodos, reopenTodo, REOPEN_WINDOW_MS } from "../todos";
import { todoLedgerText } from "../todoLogic";
import { parseRestoreTodoIntent, pickTodoToRestore } from "../todoRestore";
import { focus } from "../state/focus";
import { lastWork } from "../state/recentWork";
import { rhythm } from "../state/rhythm";
import { episodeTimeLabel, nowString } from "../timeText";
import { runTool } from "../tools";
import { sovitsStreamMode, sovitsWarmup, ttsReady } from "../tts";
import { scheduleThinkingVoiceFiller, type FillerScheduleHandle } from "../voice/fillers";
import { splitFirstClause, splitSentences } from "../ttsText";
import { normalizeSystemFeatureHotwords } from "../systemHotwords";
import { visionContextLine, cameraAutoModeNow, lastCameraLook } from "../vision";
import { decideCameraCapture, lastCameraDecisionAt, listCameraDecisions, recordCameraDecision } from "../cameraDecision";
import { ambientCameraContextLine } from "../cameraAmbient";
import { readRoomPresence } from "../perception/roomPresence";
import { phoneTalk, talkToPhone } from "../state/phoneTalk";
import { phoneShotsLine } from "../phone/shots";
import { phoneHeardLine } from "../phone/mic";
import { sessionContextLine } from "../sessions/run";
import { type ImportResult, importScheduleImage, importScheduleText, importSummary } from "../schedule/import";
import { SCHEDULE_CUE, asksSchedule, dayAskedText, entryAt, isScheduleEntry, timetableText } from "../schedule/logic";
import { currentTermStart, timetable } from "../schedule/store";
import { cancelWorkTask, listWorkTasks, runningWorkTasks } from "../work";
import {
  activeMiniSkydiveFastGuiGoal,
  buildMiniSkydiveOutcomeReport,
  buildMiniSkydivePhoneHandoffText,
  emergencyStopMiniSkydive,
  isMiniSkydiveDshEnabled,
  isMiniSkydiveFastGuiRunning,
  recentMiniSkydiveJob,
} from "../devices/miniSkydiveBridge";
import { detectDesktopLocked, isDesktopProvablyActiveFromEnv } from "../devices/desktopLock";
import { chooseGuiExecutor } from "../work/guiRouter";
import { pushPhoneNotice } from "../phone/notice";
import { sendSmartWatchesToPhone } from "../phone/dashboardSync";
import { recentOwnJobs } from "../worklog";
import { broadcast, send } from "../ws/hub";
import type { ChatBox, IdentBox, ThreadBox, VoiceBox } from "./boxes";
import { askedAboutObserved, countBlockedLocalOnly, formatObserved, observedBlockHead, pickObserved } from "../observed/recall";
import { noteOwnerSpoke, noteProactiveSaid } from "../proactiveReactions";
import { ownerStateNow } from "../ownerNow";
import { attentionNow, petFocusWords } from "../state/attentionNow";
import { armFreshPromiseAsk, classifyCuriousReply, curiousRelevant, curiousTopicOn, dismissMatchingPromises, isHollowCuriousStatement, noteCuriousIfAsked, noteOwnerReplyForCurious, petGoalsForReply, petGoalsLine, petGoalsNow, staleCuriousEpisode } from "../goals/petGoals";
import { ownerGoalsLine, ownerGoalsNow } from "../goals/ownerGoals";
import { maybeBuildEmpathyCue } from "../goals/empathyC";
import { needLine, needNow, noteOwnerTalked, petNeedOn } from "../drive/socialNeed";
import { consumePetLifeShareCue, getActivePersonaCard, hasCareTopicCooldown, inferPersonaRealm, mintMilestoneKeepsake, noteOwnerInteraction } from "../life/petLife";
import { formatEmotionalContinuityForPrompt } from "../memory/sleepReflection";
import { formatRealityBriefForPrompt, getCachedRealityBrief, warmRealityBriefInBackground } from "../life/realityGrounder";
import { consumeCharacterDeferredCue, noteCharacterChatTurn } from "../character/core";

import { looksLikeCorrection, pickCorrectionTarget } from "../observed/revise";
import { screenSeenFor } from "../observed/screenSeen";
import { clearSurfaced, correctObserved, listObserved, markObservedRecalled, noteSurfaced, observedForPeople, observedForRecall, observedIdOfEpisode, recentlySurfaced, unlinkOwnerEpisode } from "../observed/store";
import { ownerAliases } from "../ownerAliases";
import { neutralizeMasterWordForLLM } from "../userAddressing";
import type { ChatMessage } from "./convo";
import type { makeInterrupt } from "./interrupt";
import type { makeMemoryExtract } from "./memoryExtract";
import type { makeSpeak } from "./speak";
import type { makeUpkeep } from "./upkeep";
import { BARGE_RMS } from "./voiceIn";
import { maybeExtractOnMention } from "../wechat/source";
import { chatLookupBriefLine } from "../wechat/lookup";
import { isExportAsk, tryChatExport } from "../wechat/exportChat";
import { callSmartHomeServiceDirect, handleSmartHomeUtterance, isDeterministicSmartHomeFastCommand } from "../devices/smartHome";
import {
  confirmScanBatch,
  finalizeScanBatch,
  getActiveCapturingBatch,
  getReviewingScanBatch,
  looksLikeConfirmProceedCommand,
  looksLikeScanDoneCommand,
  looksLikeScanMaterialCommand,
  startScanBatch,
} from "../appTasks/scanBatch";
import { confirmQuestMaterials, findConfirmingQuest } from "../appTasks/quests";
import { tryBrainToolOrchestrator } from "../work/brainToolRouter";
import { setBanterSettings } from "../companion/banter";
import { patchVisionConfig, getVisionConfig } from "../vision";
import { calmDownMeta, clearMetaPositionFlag, getMetaStatePayload, restoreMetaAmbientLight, setMetaSettings } from "../goals/metaAutonomy";
import { executeVoiceControlIntent, parseVoiceControlIntent } from "../voiceSettings";
import { resolveAmbientVoiceMode, setAmbientModeOverride } from "../voice/ambientPolicy";
import { setInterruptPolicy } from "../voice/interruptPolicy";
import { arbitratePendingReply, chooseFuzzyToolLane, resolveUrgentStopTarget, type PendingSlotCandidate } from "../voice/intentArbitrator";
import { executeVoiceCapabilityIntent, parseVoiceCapabilityIntent } from "../voice/voiceCapabilities";
import {
  executeVoiceMacro,
  matchVoiceMacro,
  parseCreateVoiceMacroUtterance,
  upsertVoiceMacro,
} from "../voice/voiceMacros";
import { startAirGesture, stopAirGesture } from "../devices/airGesture";
import { desktopGuide } from "../desktopGuide/guideService";
import { parseDesktopGuideLiveVoice } from "../desktopGuide/voiceRedirect";
import { launchWhitelistedSystemTool, parseSystemToolIntent, type PendingSystemToolChoice } from "../desktopGuide/systemToolIntent";
import { gameTeammate } from "../gameTeammate/teammateService";
import {
  isAntiCheatGameMention,
  isExplicitlyAddressingPetForGame,
  isInvitingOtherPersonNotPet,
  normalizeInGameVoiceText,
  parseExplicitGameSessionControl,
  parseFastInGameTacticalOrder,
  parseInGameTacticalOrder,
  resolveCoopGameTarget,
  resolveSemanticGameTeammateAction,
  type GameTeammateSessionIntent,
} from "../gameTeammate/voiceOrders";
import { pickMcpCap } from "../router/mcpPick";
import { mcpCapabilities } from "../mcp/McpRegistry";
import { routeEnvNow, routeTurn } from "../router/live";
import { routeToWork } from "../router/act";
import { hasCapabilityCue, hasQuestionCue } from "../router/gate";
import {
  alignCommandEntities,
  DEFAULT_FEATURE_ENTITIES,
  extractDynamicWindowEntities,
  resolveExplicitCharCorrection,
  type PhoneticEntity,
} from "../router/phoneticAlign";
import {
  CACHEABLE_HABIT_DOMAINS,
  learnRouteHabit,
  matchRouteHabit,
  rejectRouteHabit,
  type HabitPolarity,
} from "../router/habitCache";
import {
  getActiveActionSession,
  noteActionSession,
  parseRelativeSessionFollowUp,
  recentHabitIdForFeedback,
  updateActionSessionStatus,
  wasRecentlyInterrupted,
} from "../router/actionSession";
import {
  classifySemanticRoute,
  resolveDomainPolarityAction,
  semanticRouterReady,
  type MaterializedDirectAction,
} from "../router/semanticRouter";
import { mentionBriefs, peopleMentioned, personAllNames } from "../peopleGraph";
import { resolveOpenTarget } from "../openTarget";
import { isAgentHubWorkSkill, listWorkSkills } from "../work";
import { toLabel } from "../router/route";
import { labelKey } from "../router/vocab";
import { stickerForReply } from "../wechat/stickers";
import { filesBrief, searchFiles } from "../fileIndex";
import { ranaBriefLine } from "../rana";
import { buildRanaKnowledgeContext } from "../ranaKnowledge";
import { buildInstantPersonaAlignmentBlock, observeHumanChatTone } from "../personaTone";
import { queryItemLocationContext, recordItemsFromUserPlacement } from "../vision/itemLocationMemory";
import { queryFinanceLogisticsContext } from "../reports/financeLogisticsDigest";
import { buildCompanionStylePrompt } from "../life/companionStyle";
import { buildEnergyRhythmProfile, energyRhythmPromptHint } from "../life/energyRhythm";
import { buildLeaveHomeChecklist, queryLeaveHomeContext } from "../life/leaveHomeCheck";
import { buildLeaveHomeRichBubble } from "../devices/richBubble";
import { queryPreMeetContext } from "../social/preMeetBrief";
import { addContinuityRevisionNote, parseMobileRevisionCommand } from "../devices/workContinuity";
import { addTodo } from "../todos";
import { broadcastTodos } from "../ws/todoHandlers";
import { noticeSayLine } from "../goals/notices";
import { routineSayLine, routineSpots } from "../goals/routines";
import { umbrellaSayLine } from "../goals/umbrella";
import { applyProactiveLine } from "../proactiveLevel";
import { applyOutboundLine } from "../ws/workHandlers";
import { trailContextLine, trailSayLine } from "../whereTrail";
import { parcelQueryContext } from "../parcels/store";
import { healthContextLine } from "../devices/health";
import { buildChatMemeContext, handleOwnerCircleMemeTeach, isAskingMeaning, learnMemeFromWebSearch, markCircleCandidateStatus, matchHeardMemes, observeCircleSpeech } from "../meme";
import { ASKED_PREFIX, watchAskOf, watchSayLine } from "../goals/watch";
import { smartWatcherStatusBrief, tryHandleSmartWatcherChat } from "../goals/smartWatchers";
import { tryHandleGoalPlanChat } from "../life/goalPlans";
import {
  MUTED_TEXT_GRACE_MS,
  executeEmergencyStopWorkTasks,
  oneLineStream,
  ownerGoalLines,
  peopleLines,
  selfAwareLines,
  type ActionDecisionLog,
  type TurnExtras,
} from "./chatContextHelpers";
import { runTurnRecallAndCorrection } from "./chatRecallAndCorrection";
import { applyPostReplyExpressionAndEffects } from "./chatPostReply";

export type { ActionDecisionLog, TurnExtras };

export function makeChat(ctx: { socket: WebSocket; voice: VoiceBox; chat: ChatBox; thread: ThreadBox; ident: IdentBox; repeatTimes: ReturnType<typeof makeUpkeep>["repeatTimes"]; compactHistory: ReturnType<typeof makeUpkeep>["compactHistory"]; persistConvo: ReturnType<typeof makeSpeak>["persistConvo"]; enqueueTTS: ReturnType<typeof makeSpeak>["enqueueTTS"]; flushTtsCarry: ReturnType<typeof makeSpeak>["flushTtsCarry"]; pushTurn: ReturnType<typeof makeSpeak>["pushTurn"]; quickReply: ReturnType<typeof makeSpeak>["quickReply"]; flushPendingQuickReplies: ReturnType<typeof makeSpeak>["flushPendingQuickReplies"]; learnFromOwner: ReturnType<typeof makeMemoryExtract>["learnFromOwner"]; transitionRuntimeState: ReturnType<typeof makeInterrupt>["transitionRuntimeState"]; replaceConversationOngoing: (runtime: ConversationRuntime, key: string, label: string, target: string, source: string, nowMs: number) => void; applyRuntimeStateEvent: <TType extends RuntimeStateEventType>(runtime: ConversationRuntime, type: TType, payload: RuntimeStateEventPayloadMap[TType], source: RuntimeEventSource, nowMs: number) => boolean; floor: ConversationFloor; persistProactiveRhythm: () => void; primeFocusFromUserText: (text: string) => void; observeBehavior: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; dispatchBehaviorTakeover: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; refreshFactNote: (history: ChatMessage[], userText: string, busy: boolean) => void; workBusy: () => boolean; retractBeforeProactive: (history: ChatMessage[], busy: boolean) => void; applyGivenImage: (img: GivenImage, said: string) => Promise<string>; applyGivenFile: (f: GivenFile, said: string) => Promise<string>; expirePending: () => void; routeJobHint: () => string; currentPending: () => Pending | null; applyWorkDecision: (d: WorkDecision, runtime: ConversationRuntime, userText?: string, hasImage?: boolean, forcedPending?: Pending) => Promise<string>; pendingAsk: (p: Pending | null) => { name: string; input: string; } | null; retractEmptyPromise: (history: ChatMessage[], what: string) => void; recentEnough: (e: { created_at: string; }) => boolean; CONTEXT_ROLLOUT_MODE: ContextRolloutMode; capabilityLine: () => string; buildSystemPrompt: (name: string) => string; ENV_FACT_BOUNDARY: string; judgeEmotionMix: (text: string, actions?: { name: string; triggers?: string[]; }[]) => Promise<{ mix: Record<string, number>; dominant: string; action?: string; }>; actionCooldownMs: () => number; pushActionLog: (log: Omit<ActionDecisionLog, "id" | "at">) => void; PENDING_FRESH_MS: number; ongoingProvider: OngoingProvider; setPending: (p: Pending | null) => void }) {
  const { socket, voice, chat, thread, ident, repeatTimes, compactHistory, persistConvo, enqueueTTS, flushTtsCarry, pushTurn, quickReply, flushPendingQuickReplies, learnFromOwner, transitionRuntimeState, replaceConversationOngoing, applyRuntimeStateEvent, floor, persistProactiveRhythm, primeFocusFromUserText, observeBehavior, dispatchBehaviorTakeover, refreshFactNote, workBusy, retractBeforeProactive, applyGivenImage, applyGivenFile, expirePending, routeJobHint, currentPending, applyWorkDecision, pendingAsk, retractEmptyPromise, recentEnough, CONTEXT_ROLLOUT_MODE, capabilityLine, buildSystemPrompt, ENV_FACT_BOUNDARY, judgeEmotionMix, actionCooldownMs, pushActionLog, PENDING_FRESH_MS, ongoingProvider, setPending } = ctx;

  let pendingSystemTool: PendingSystemToolChoice | null = null;
  let pendingGameTeammate: {
    gameId: string;
    gameName: string;
    adapterId: "stardew_smapi" | "minecraft_mineflayer" | null;
    orderHint?: string;
    askedAt: number;
  } | null = null;

  async function scheduleFollowUp(petLine: string): Promise<void> {
    try {
      if (!/[？?]/.test(petLine)) { rhythm.pendingFollowUp = null; return; }
      const level = await decideReplyExpect(judgeChat, { name: chat.currentName, petLine });
      const delay = followUpDelayMs(level);
      if (delay <= 0) { rhythm.pendingFollowUp = null; return; }
      const line = petLine.replace(/（[^）]*）/g, "").replace(/\([^)]*\)/g, "").trim().slice(0, 60);
      rhythm.pendingFollowUp = { line, askedAt: Date.now(), dueAt: Date.now() + delay };
      console.log(`[追问] 「${line.slice(0, 24)}」期待程度=${level}，${Math.round(delay / 1000)} 秒没回就当没人答`);
    } catch {  }
  }

  function queueUserText(userText: string, speakerTag?: string, learnOwner = false, gate?: Promise<boolean>, proactive = false, opts: TurnExtras = {}): void {
    const runtime = thread.conversationRuntime;
    if (chat.replying && chat.mutedGen === chat.genId) {
      const g = chat.genId;
      setTimeout(() => {
        if (chat.genId !== g || !chat.replying) return;
        console.log("[打断] 被打断那句的文字出了几秒还没完，主人的新话在等 → 掐掉");
        chat.genId++;
        chat.replying = false;
      }, MUTED_TEXT_GRACE_MS);
    }
    void runtime
      .enqueue(() => handleUserText(userText, speakerTag, learnOwner, gate, proactive, runtime, opts))
      .catch((error) => console.error("[对话运行时] 排队任务失败：", error));
  }

  async function handleUserText(userText: string, speakerTag?: string, learnOwner = false, gate?: Promise<boolean>, proactive = false, runtime: ConversationRuntime = thread.conversationRuntime, extras: TurnExtras = {}) {
    extras.beforeRun?.();
    const history = runtime.history;
    const requestStartedAt = Date.now();
    if (!proactive) maybeExtractOnMention(userText);
    const requestGeneration = runtime.nextRequestGeneration(requestStartedAt);
    const requestOngoingKey = `conversation:${runtime.conversationId}:request:${requestGeneration}`;
    replaceConversationOngoing(
      runtime,
      requestOngoingKey,
      proactive ? "组织主动发言" : "回应用户",
      proactive ? "internal" : ident.runtimeIdentity.userId,
      proactive ? "proactive_request" : "chat_request",
      requestStartedAt,
    );
    runtime.state = { ...runtime.state, identity: ident.runtimeIdentity };
    applyRuntimeStateEvent(
      runtime,
      RUNTIME_STATE_EVENT_TYPES.conversationRequestStarted,
      { proactive, userId: ident.runtimeIdentity.userId },
      { kind: proactive ? "system" : "ui", deviceId: ident.runtimeIdentity.deviceId },
      requestStartedAt,
    );
    const wasReplying = chat.replying;
    const myGen = ++chat.genId;
    voice.ttsCarry = "";
    sovitsWarmup();
    chat.replying = true;
    let firstReplyAudioStarted = false;
    let fillerHandle: FillerScheduleHandle | null = null;
    if (!proactive && !gate && ttsReady() && !(talkToPhone() && phoneTalk.silent)) {
      fillerHandle = scheduleThinkingVoiceFiller({
        gen: myGen,
        getCurrentGen: () => chat.genId,
        isMuted: () => chat.mutedGen === myGen || (talkToPhone() && phoneTalk.silent),
        hasSpoken: () => firstReplyAudioStarted || voice.ttsPending > 0,
        onEmit: (clip) => {
          send(socket, { type: "audio", payload: { dataB64: clip.dataB64, format: clip.format } });
        },
      });
    }
    voice.replyPeakRms = 0;
    voice.bargeBaseLen = voice.asrStream ? asrPartial(voice.asrStream).trim().length : 0;
    if (Date.now() - voice.interjectTime > 4000) { voice.streamAbort?.abort(); send(socket, { type: "stop_audio" }); }
    if (wasReplying) history.push({ role: "system", content: "（用户打断了你上一句，别复述，直接回应新的话。）" });
    let returnedAfter = 0;
    if (!proactive) {
      returnedAfter = Date.now() - rhythm.lastUserAt;
      if (learnOwner && (userText.trim() || extras.sticker?.file)) {
        archiveMessage("user", userText || "（发了个表情包）", {
          meta: {
            speaker: speakerTag || "owner",
            ...(extras.sticker?.file
              ? { stickerFile: extras.sticker.file, ...(extras.sticker.meaning ? { stickerMeaning: extras.sticker.meaning } : {}) }
              : {}),
          },
        });
      }
      const heardAt = Date.now();
      const settle = () => {
        addConversationTime(returnedAfter);
        rhythm.lastUserAt = heardAt; rhythm.proactiveMisses = 0; rhythm.innerMomentsThisIdle = 0;
        rhythm.lastOwnerSpokeAt = heardAt;
        if (learnOwner) {
          noteOwnerTalked(heardAt);
          noteOwnerInteraction(heardAt);
          noteCharacterChatTurn(userText, heardAt);
        }
        if (learnOwner) { const at = placeSaidIn(userText); if (at) { noteWhere({ source: "said", place: at, atMs: heardAt }); console.log(`[位置] 他说了在哪：${at}`); } }
        rhythm.pendingFollowUp = null;
        floor.dropOptional();
        persistProactiveRhythm();
        primeFocusFromUserText(userText);
        if (learnOwner && userText.trim()) noteOwnerSpoke(userText);
        if (learnOwner && userText.trim()) {
          try { armFreshPromiseAsk(); } catch {  }
          const c = noteOwnerReplyForCurious(userText);
          if (c && (c.reply === "answered" || c.reply === "refused")) console.log(`[它的目标] ${c.id.startsWith("promise:") ? "问他的事" : "好奇的事"} ${c.id} ${c.reply === "answered" ? "他答了" : "他叫别问了"} → 不再提`);
        }
      };
      if (gate) void gate.then((ok) => { if (ok) settle(); }).catch(() => {  });
      else settle();
    }
    observeBehavior(runtime, proactive ? "proactive_request_started" : "chat_request_started", requestStartedAt);
    if (wasReplying) {
      recordBehaviorTransientEvent(runtime, {
        type: "conversation.interrupt",
        source: { kind: "ui", deviceId: ident.runtimeIdentity.deviceId },
        capturedAt: requestStartedAt,
        payload: { emotion: "surprised", semanticAction: "look_at_user", intensity: 0.65 },
      }, { receivedAt: requestStartedAt });
      dispatchBehaviorTakeover(runtime, "conversation_interrupt_accent", requestStartedAt);
    }
    let repeatNote = "";
    if (!proactive) {
      const n = repeatTimes(userText);
      if (n >= 2) {
        repeatNote = `（【察觉·重复】用户这句短时间内已经是第 ${n} 次说/问了，跟前面很接近。像真人一样你会注意到——别装第一次听到、也别一字不差复读上次的回答。怎么接你自己拿捏：打趣("这都第${n}遍啦~")、疑惑("你逗我呢/还是网卡了？")、或关心("今天是不是有点走神？")都行，自然就好。）`;
        console.log(`[元意识] 重复察觉：第 ${n} 次「${userText.slice(0, 16)}」`);
      }
    }
    let proIns: ChatMessage | null = null;
    let privacyBlocked = false;
    if (proactive) {
      for (let i = 0; i < history.length - 1; i++) {
        if (history[i].role === "system" && history[i].content.includes("我刚主动开口找了主人说一句话")
            && history[i + 1]?.role === "assistant" && !history[i + 1].content.startsWith("（……")
            && history[i + 2]?.role !== "user") {
          history[i + 1].content = "（……我说完，他在忙自己的，没接话。）";
        }
      }
      refreshFactNote(history, "", workBusy());
      retractBeforeProactive(history, workBusy());
      proIns = { role: "system", content: userText }; history.push(proIns);
    } else {
      refreshFactNote(history, userText, workBusy());
      const priv = await decideCanSend(privateJudge, userText, privacyOn());
      if (!priv.send) {
        console.log(`[隐私闸] 拦下一句（${priv.why}），内容留在本机、不进上下文与下游云端`);
        addUtterance({ personId: null, text: userText, addressedToPet: true, blocked: true });
        broadcastPeople();
        privacyBlocked = true;
        userText = blockedPlaceholder();
        history.push({ role: "user", content: userText });
      } else {
        history.push({ role: "user", content: speakerTag ? `${speakerTag}：${userText}` : userText });
      }
    }
    const preRecentCtx = !proactive && !privacyBlocked
      ? history.slice(0, -1).filter((m) => m.role !== "system").slice(-4)
        .map((m) => `${m.role === "user" ? "用户" : "你"}：${m.content}`).join("\n")
      : "";
    const hotwordCheck = !proactive && !privacyBlocked && mayTriggerWork({ learnOwner, speakerTag })
      ? normalizeSystemFeatureHotwords(userText, { recentContext: preRecentCtx })
      : { text: userText, changed: false, hits: [], hasHighImpactFix: false };
    const hotwordMatchesRealCommand = hotwordCheck.changed && (
      Boolean(parseVoiceControlIntent(hotwordCheck.text))
      || Boolean(parseFastSelfControl(hotwordCheck.text, createLiveSelfControlDeps()))
      || Boolean(parseVoiceCapabilityIntent(hotwordCheck.text))
      || liveCommandOf(hotwordCheck.text) !== null
      || looksLikeScanMaterialCommand(hotwordCheck.text)
    );
    const baseCommandText = hotwordMatchesRealCommand ? hotwordCheck.text : userText;
    const hotwordHighImpact = hotwordMatchesRealCommand && hotwordCheck.hasHighImpactFix;
    if (hotwordMatchesRealCommand) {
      console.log(`[热词·上下文核验] 「${userText}」→「${baseCommandText}」（${hotwordCheck.hits.map((h) => `${h.from}→${h.to}`).join(" / ")}${hotwordHighImpact ? "，高影响·须过对象闸" : ""}）`);
    }
    const activeActionSessNow = getActiveActionSession(Date.now());
    let commandText = baseCommandText;
    if (!proactive && !privacyBlocked && mayTriggerWork({ learnOwner, speakerTag }) && baseCommandText.trim().length <= 48) {
      const dynamicEntities: PhoneticEntity[] = [
        ...DEFAULT_FEATURE_ENTITIES,
        ...listAllAvatars(getAvatarSettings()).map((a) => ({ canonical: a.label, kind: "avatar" as const })),
        ...listPersonaCards().cards.map((p) => ({ canonical: p.name, kind: "persona" as const })),
        ...listWorkSkills().filter((s) => !s.fallback).map((s) => ({ canonical: s.name, kind: "skill" as const })),
        ...extractDynamicWindowEntities([
          envState.envTitle || "",
          envState.envStableTitle || "",
          ...(envState.envOpenWindows || []).filter((w) => !w.minimized).slice(0, 6).map((w) => w.title),
          activeActionSessNow?.goal || "",
        ]),
      ];
      const aligned = alignCommandEntities(baseCommandText, dynamicEntities, { recentContext: preRecentCtx });
      if (aligned.changed) {
        commandText = aligned.text;
        console.log(`[拼音对齐] 「${baseCommandText}」→「${commandText}」（${aligned.hits.map((h) => `${h.from}→${h.to}`).join(" / ")}）`);
      }
    }
    if (
      !proactive && !privacyBlocked && mayTriggerWork({ learnOwner, speakerTag })
      && (isUndoSelfControlUtterance(commandText) || /^(?:不对|错了|不是这个|别这样|撤回去|停下?)[。！!~～]*$/.test(commandText.trim()))
    ) {
      const recentHbId = recentHabitIdForFeedback(Date.now());
      if (recentHbId && rejectRouteHabit(recentHbId)) {
        console.log(`[习惯缓存] 收到负反馈，已淘汰近期快捷习惯 ${recentHbId}`);
      }
    }
    if (wasReplying && isMiniSkydiveFastGuiRunning()) {
      updateActionSessionStatus("interrupted", Date.now());
    }
    const liveCmd = !proactive && !privacyBlocked && mayTriggerWork({ learnOwner, speakerTag }) ? liveCommandOf(commandText) : null;
    if (liveCmd !== null) {
      const liveGateOk = !hotwordHighImpact || !gate || await gate;
      if (liveGateOk) {
        history.push({ role: "system", content: `（你刚照他说的办了：${setLiveByOwner(liveCmd, "口头")}。回一句简短确认就行。）` });
      }
    }
    if (!proactive && !privacyBlocked && !extras.forcedWork) expirePending();
    const nowArb = Date.now();
    if (pendingGameTeammate && nowArb - pendingGameTeammate.askedAt > 90_000) {
      pendingGameTeammate = null;
    }
    if (pendingSystemTool && nowArb - pendingSystemTool.askedAt > 90_000) {
      pendingSystemTool = null;
    }
    const pendingSlots: PendingSlotCandidate[] = [];
    const guideConfirmAt = desktopGuide.getOverlayState().pendingConfirm?.createdAt ?? 0;
    if (desktopGuide.isActive() && guideConfirmAt > 0) {
      pendingSlots.push({ kind: "desktop_guide", askedAt: guideConfirmAt, ttlMs: 120_000 });
    }
    if (pendingGameTeammate) {
      pendingSlots.push({ kind: "game_teammate", askedAt: pendingGameTeammate.askedAt, ttlMs: 90_000 });
    }
    if (pendingSystemTool) {
      pendingSlots.push({ kind: "system_tool", askedAt: pendingSystemTool.askedAt, ttlMs: 90_000 });
    }
    const workPendingNow = currentPending();
    if (workPendingNow) {
      pendingSlots.push({ kind: "work_ask", askedAt: workPendingNow.at, ttlMs: PENDING_FRESH_MS });
    }
    const pendingArb = !proactive && !privacyBlocked && !extras.forcedWork && mayTriggerWork({ learnOwner, speakerTag })
      ? arbitratePendingReply({ text: commandText, slots: pendingSlots, now: nowArb })
      : { winner: null, polarity: null, reason: "" };
    if (pendingArb.winner && pendingSlots.length > 1) {
      console.log(`[语音仲裁] 多挂起并存(${pendingSlots.map((s) => s.kind).join("/")}) → ${pendingArb.winner}（${pendingArb.reason}）`);
    }
    const stopTarget = !proactive && !privacyBlocked && !extras.forcedWork && mayTriggerWork({ learnOwner, speakerTag })
      ? resolveUrgentStopTarget({
        text: commandText,
        desktopGuideActive: desktopGuide.isActive(),
        gameTeammateActive: gameTeammate.isActive(),
        workTaskRunning: runningWorkTasks().length > 0 || isMiniSkydiveFastGuiRunning(),
      })
      : "none";

    const rawLiveGuideVoice = !proactive && !privacyBlocked && !extras.forcedWork && desktopGuide.isActive() && mayTriggerWork({ learnOwner, speakerTag })
      ? parseDesktopGuideLiveVoice(commandText, { active: true, hasPendingConfirm: desktopGuide.hasPendingConfirm() })
      : null;
    const preLiveGuideVoice = rawLiveGuideVoice && (
      rawLiveGuideVoice.kind !== "confirm"
      || !pendingArb.winner
      || pendingArb.winner === "desktop_guide"
    )
      ? rawLiveGuideVoice
      : null;
    const openWinsHint = (envState.envOpenWindows || [])
      .filter((w) => !w.minimized)
      .map((w) => `${w.app} ${w.title}`)
      .join(" ");
    const activeWindowHint = [envState.envLastApp, envState.envTitle, envState.envStableTitle, openWinsHint]
      .filter(Boolean)
      .join(" ");
    const pendingGameReply: "confirm" | "cancel" | null =
      !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && pendingGameTeammate && mayTriggerWork({ learnOwner, speakerTag })
      && (!pendingArb.winner || pendingArb.winner === "game_teammate")
        ? (looksLikeYes(commandText) ? "confirm" : looksLikeNo(commandText) ? "cancel" : null)
        : null;
    const preGameSession: GameTeammateSessionIntent | null = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && mayTriggerWork({ learnOwner, speakerTag })
      ? (pendingGameReply === "confirm" && pendingGameTeammate
          ? {
              kind: "start",
              gameId: pendingGameTeammate.gameId,
              gameName: pendingGameTeammate.gameName,
              adapterId: pendingGameTeammate.adapterId,
              label: `确认开启「${pendingGameTeammate.gameName}」队友`,
              ...(pendingGameTeammate.orderHint ? { initialOrder: parseInGameTacticalOrder(pendingGameTeammate.orderHint) ?? undefined } : {}),
            }
          : pendingGameReply === "cancel"
            ? null
            : stopTarget === "game_teammate"
              ? { kind: "pause", label: "先停下游戏队友行动" }
              : parseExplicitGameSessionControl(commandText))
      : null;
    const preGameOrder = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && gameTeammate.isActive() && mayTriggerWork({ learnOwner, speakerTag })
      ? parseFastInGameTacticalOrder(normalizeInGameVoiceText(commandText))
      : null;
    const preSelfControlCompound = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && stopTarget !== "work_task" && mayTriggerWork({ learnOwner, speakerTag })
      && looksLikeCompoundSelfControl(commandText);
    const rawPreVcIntent = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && stopTarget !== "work_task" && !/^(?:停|别干了|算了|取消任务|别弄了)/.test(commandText.trim())
      ? parseVoiceControlIntent(commandText)
      : null;
    let preVcIntent = rawPreVcIntent && !(preSelfControlCompound && rawPreVcIntent.kind !== "privacy" && rawPreVcIntent.kind !== "meta_calm_restore")
      ? rawPreVcIntent
      : null;
    const prevAssistantText = !proactive && !privacyBlocked
      ? ([...history].slice(0, -1).reverse().find((m) => m.role === "assistant")?.content ?? "")
      : "";
    const preRestoreTodo = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && mayTriggerWork({ learnOwner, speakerTag })
      ? parseRestoreTodoIntent(commandText, String(prevAssistantText))
      : null;
    const rawSystemTool = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && mayTriggerWork({ learnOwner, speakerTag })
      ? parseSystemToolIntent(commandText, pendingSystemTool, nowArb)
      : null;
    const preSystemTool = rawSystemTool && (
      pendingArb.winner !== "work_ask" && pendingArb.winner !== "game_teammate" && pendingArb.winner !== "desktop_guide"
    )
      ? rawSystemTool
      : null;
    const recentGuiForFix = recentMiniSkydiveJob(nowArb, 3 * 60_000);
    const prevGuiGoal = recentGuiForFix?.goal || (activeActionSessNow?.domainId === "cap.skydive" ? activeActionSessNow.goal : "");
    const explicitCharFix = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && !preSystemTool && prevGuiGoal && mayTriggerWork({ learnOwner, speakerTag })
      ? resolveExplicitCharCorrection(commandText, prevGuiGoal)
      : null;
    let preVoiceCap = explicitCharFix
      ? {
          kind: "skydive_fast_gui" as const,
          goal: `${explicitCharFix.correctedGoal}（已将上一条中的「${explicitCharFix.fromChar}」修正为「${explicitCharFix.toChar}」）`,
          mutating: true as const,
          label: `纠字重执行：${explicitCharFix.correctedGoal.slice(0, 28)}`,
        }
      : (!proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && !preSystemTool && !preSelfControlCompound && mayTriggerWork({ learnOwner, speakerTag })
        ? parseVoiceCapabilityIntent(commandText)
        : null);
    if (explicitCharFix) {
      console.log(`[纠字快轨] 「${explicitCharFix.fromChar}」→「${explicitCharFix.toChar}」：「${prevGuiGoal.slice(0, 28)}」→「${explicitCharFix.correctedGoal.slice(0, 28)}」`);
    }
    let preSelfControlPreplanned: PlannedAction[] | null = null;
    let semanticMatchedMeta: { domainId: string; polarity: HabitPolarity; paramHint?: string; via: "habit" | "semantic" | "relative"; habitId?: string } | null = null;
    if (!proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && !preSystemTool && !preVoiceCap && !preSelfControlCompound && mayTriggerWork({ learnOwner, speakerTag })) {
      const rel = parseRelativeSessionFollowUp(commandText, nowArb);
      if (rel) {
        const relAction = resolveDomainPolarityAction(rel.domainId, commandText, rel.direction);
        if (relAction) {
          if (relAction.kind === "voice_cap") preVoiceCap = relAction.intent;
          else if (relAction.kind === "voice_ctrl") preVcIntent = relAction.intent;
          else preSelfControlPreplanned = relAction.actions;
          semanticMatchedMeta = { domainId: relAction.domainId, polarity: relAction.polarity, paramHint: relAction.paramHint, via: "relative" };
          console.log(`[会话续调] 继承活跃域 ${rel.domainId}（${rel.direction}）：「${commandText}」`);
        }
      }
    }
    let preSelfControlDeterministic = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && !preSystemTool && !preVoiceCap && mayTriggerWork({ learnOwner, speakerTag })
      && (Boolean(preSelfControlPreplanned) || isUndoSelfControlUtterance(commandText) || FORBIDDEN_SELF_CONTROL_RE.test(commandText) || Boolean(parseFastSelfControl(commandText, createLiveSelfControlDeps())));
    let preSelfControlFast = preSelfControlDeterministic || (
      !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && !preSystemTool && !preVoiceCap && mayTriggerWork({ learnOwner, speakerTag })
      && preSelfControlCompound
    );
    const preMacroCreate = !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && mayTriggerWork({ learnOwner, speakerTag })
      ? parseCreateVoiceMacroUtterance(commandText)
      : null;
    const preVoiceMacro = !preMacroCreate && !proactive && !privacyBlocked && !extras.forcedWork && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && mayTriggerWork({ learnOwner, speakerTag })
      ? matchVoiceMacro(commandText)
      : null;
    const preSmartHomeFast = !preMacroCreate && !preVoiceMacro && !proactive && !privacyBlocked && !extras.forcedWork && !extras.image && !extras.file
      && !preLiveGuideVoice && !preGameSession && !pendingGameReply && !preGameOrder && !preVcIntent && !preRestoreTodo && !preSystemTool && !preVoiceCap && !preSelfControlFast
      && mayTriggerWork({ learnOwner, speakerTag })
      && isDeterministicSmartHomeFastCommand(commandText, nowArb);
    let skipRouteForLocalVc = Boolean((stopTarget === "work_task" || preMacroCreate || preVoiceMacro || preSmartHomeFast || preLiveGuideVoice || preGameSession || pendingGameReply || preGameOrder || preVcIntent || preRestoreTodo || preSystemTool || preVoiceCap || preSelfControlFast) && mayTriggerWork({ learnOwner, speakerTag }));

    const pendingForRoute = !proactive && !privacyBlocked
      ? (() => { const a = pendingAsk(currentPending() ?? extras.forcedPending ?? null); return a ? `${a.name}：${a.input}`.slice(0, 120) : ""; })()
      : "";
    const activeGameState = gameTeammate.isActive() ? gameTeammate.getState() : null;
    const activeGameHint = activeGameState
      ? `进行中：正在作为联机队友玩「${activeGameState.gameName || activeGameState.gameId}」（当前分工：${activeGameState.currentOrder?.label || "自主行动"}；实时状态：${(activeGameState.lastCommandSummary || "运行中").slice(0, 48)}）`
      : "";

    let preSharedQvec: Float32Array | null = null;
    let semanticShortlistCaps: ReturnType<typeof classifySemanticRoute>["shortlistCaps"];
    let semanticRedLight = false;
    const canRunSemanticLayer = !proactive && !privacyBlocked && !extras.forcedWork && !extras.image && !extras.file && !skipRouteForLocalVc;
    if (canRunSemanticLayer) {
      const applyMaterialized = (act: MaterializedDirectAction, via: "habit" | "semantic", habitId?: string) => {
        if (act.kind === "voice_cap") preVoiceCap = act.intent;
        else if (act.kind === "voice_ctrl") preVcIntent = act.intent;
        else {
          preSelfControlPreplanned = act.actions;
          preSelfControlDeterministic = true;
          preSelfControlFast = true;
        }
        semanticMatchedMeta = { domainId: act.domainId, polarity: act.polarity, paramHint: act.paramHint, via, ...(habitId ? { habitId } : {}) };
        skipRouteForLocalVc = true;
      };
      const ownerCanMutate = mayTriggerWork({ learnOwner, speakerTag }) && !pendingForRoute && !workBusy() && !activeGameState && !wasRecentlyInterrupted(nowArb);
      if (ownerCanMutate) {
        const exactHabit = matchRouteHabit(commandText, null);
        if (exactHabit) {
          const mat = resolveDomainPolarityAction(exactHabit.entry.domainId, commandText, exactHabit.entry.polarity, exactHabit.entry.paramHint);
          if (mat) {
            applyMaterialized(mat, "habit", exactHabit.entry.id);
            console.log(`[习惯路由] 0ms 精确命中 ${exactHabit.entry.domainId}(${exactHabit.entry.polarity})：「${commandText.slice(0, 24)}」`);
          }
        }
      }
      if (!skipRouteForLocalVc && embedReady()) {
        preSharedQvec = await embedText(commandText).catch(() => null);
        if (preSharedQvec && ownerCanMutate) {
          const semHabit = matchRouteHabit(commandText, preSharedQvec);
          if (semHabit) {
            const mat = resolveDomainPolarityAction(semHabit.entry.domainId, commandText, semHabit.entry.polarity, semHabit.entry.paramHint);
            if (mat) {
              applyMaterialized(mat, "habit", semHabit.entry.id);
              console.log(`[习惯路由] 语义近邻(${semHabit.score.toFixed(2)})命中 ${semHabit.entry.domainId}(${semHabit.entry.polarity})：「${commandText.slice(0, 24)}」`);
            }
          }
        }
        if (!skipRouteForLocalVc && preSharedQvec && semanticRouterReady()) {
          const semDec = classifySemanticRoute(commandText, preSharedQvec, {
            activeSessionDomain: activeActionSessNow?.domainId,
            hasPending: Boolean(pendingForRoute),
            running: workBusy(),
            activeGame: Boolean(activeGameState),
            hasActionCue: hasCapabilityCue(commandText),
            hasQuestionCue: hasQuestionCue(commandText),
          });
          if (semDec.zone === "green" && semDec.directAction && ownerCanMutate) {
            applyMaterialized(semDec.directAction, "semantic");
            console.log(`[语义路由·绿灯] ${semDec.reason}：「${commandText.slice(0, 28)}」`);
          } else if (semDec.zone === "red") {
            semanticRedLight = true;
            console.log(`[语义路由·红灯] ${semDec.reason}：「${commandText.slice(0, 28)}」`);
          } else if (semDec.shortlistCaps?.length) {
            semanticShortlistCaps = semDec.shortlistCaps;
          }
        }
      }
    }

    const isInstantL1FastTurn = Boolean(
      !proactive && !privacyBlocked && !extras.forcedWork && !extras.image && !extras.file
      && mayTriggerWork({ learnOwner, speakerTag })
      && (
        stopTarget === "work_task"
        || Boolean(preMacroCreate)
        || Boolean(preVoiceMacro)
        || Boolean(preSmartHomeFast)
        || Boolean(preVcIntent && preVcIntent.kind !== "desktop_guide")
        || preSelfControlDeterministic
        || Boolean(preSystemTool && preSystemTool.kind === "open_now")
        || (preVoiceCap && (
          preVoiceCap.kind === "pc_volume"
          || preVoiceCap.kind === "pc_brightness"
          || preVoiceCap.kind === "pc_media"
          || preVoiceCap.kind === "pc_window"
          || preVoiceCap.kind === "pc_open"
          || preVoiceCap.kind === "skydive_fast_gui"
        ))
      ),
    );
    const roomPresentNow = readRoomPresence(Date.now());
    const othersAroundNow = Boolean(speakerTag) || voice.groupMode || roomPresentNow.othersPresent;
    const routeT0 = Date.now();
    const earlyRouteP = !proactive && !privacyBlocked && !extras.forcedWork && !skipRouteForLocalVc
      ? routeTurn(
          commandText,
          preRecentCtx,
          routeEnvNow(pendingForRoute, workBusy(), routeJobHint(), activeGameHint),
          othersAroundNow,
          undefined,
          undefined,
          semanticRedLight || semanticShortlistCaps?.length
            ? { shortlistCaps: semanticShortlistCaps, semanticRedLight }
            : undefined,
        ).catch(() => null)
      : Promise.resolve(null);
    try {
      let queryText = userText;
      if (proactive) {
        const envLive = envState.envUpdatedAt > 0 && Date.now() - envState.envUpdatedAt < 2 * 60000 && envState.envIdleSec < 90 && !!envState.envCategory;
        const lastReal = [...voice.recentTurns].reverse().find((t) => t.who === "主人" || t.who === "访客");
        queryText = [envLive ? (envState.envTitle || envState.envCategory) : "", lastReal ? lastReal.text : ""].filter(Boolean).join(" ").trim();
      }
      const qvec = !isInstantL1FastTurn
        ? (preSharedQvec ?? (embedReady() && queryText ? await embedText(queryText) : null))
        : null;
      const personaScope = activePersonaMemoryScope();
      if (!proactive && !privacyBlocked && personaScope !== "isolated" && getLifeAutonomyPrefs().domains.lifeWishlist) {
        const capturedLife = maybeCaptureLifeNoteFromChat(userText);
        if (capturedLife) {
          console.log(`[生活愿望单] 自动记下${capturedLife.bucket === "wish" ? "愿望" : "补给/倒计时"}：${capturedLife.title}`);
        }
      }
      const profile = profileForPromptRelevant(qvec, 6, { memoryScope: personaScope });
      const {
        correctionNote,
        recalls: recalledEpisodes,
        mentionedPeopleHits,
        resolvedMentions,
        mentionedPersonNames,
        homophoneFixes,
        effectiveObsText,
        askedObs,
        observedPicks,
        blockedLocalOnlyCount,
      } = await runTurnRecallAndCorrection({
        userText,
        queryText,
        qvec,
        proactive,
        isInstantL1FastTurn,
        personaScope,
      });
      const recalls = recalledEpisodes;
      if (recalls.length) console.log("[记忆] 想起", recalls.length, "条相关往事：", recalls.map((e) => e.content).join(" / "));
      const recalledLine = (e: Episode) => `[${episodeTimeLabel(e)}]${episodeSourceMark(e)}${staleObjectMark(e, fs.existsSync)}${unresolvedDoingMark(e)} ${e.content}${e.self_gist ? `（当时你：${e.self_gist}）` : ""}`;
      const recallText = recalls.map((e) => `· ${recalledLine(e)}`).join("\n");
      const ruleQuery = [focus.currentFocus, queryText, userText, envState.envTitle].filter(Boolean).join(" ");
      const recalledRules = !isInstantL1FastTurn && ruleQuery ? recallRulesHybrid(ruleQuery, qvec, 3, { allowShort: !proactive, maxShort: 1 }) : [];
      const recalledRuleText = recalledRules.map((r) => `· ${r.scope === "short" ? "[短期规则] " : ""}${r.topic}：${r.content}`).join("\n");
      let searchBlock = "";
      let workNote = "";
      let localActionNote = "";
      let fixedLine = "";
      chat.replyMustFinish = false;
      const runningNow = runningWorkTasks();
      const proactiveWorkGag = proactive
        ? "⚠ 这一轮【绝对不许】提任何干活的结果（办成了/建好了/跑完了）。干活的结果有专门的汇报，不归你这一轮说。"
          + "⚠⚠ 也【绝对不许】说你这就要去做什么（「我这就去写」「我直接重写一遍」「我马上改」）——"
          + "**这一轮你动不了手**，说了也没有任何东西会去执行，下一轮你还会顺着这句以为自己做过了。"
          + "真想办，就只问一句「要不要我现在去弄」，等主人开口。"
        : "";
      const doneRecently = listWorkTasks()
        .filter((t) => t.status !== "running" && Date.now() - Date.parse(t.startedAt) < 2 * 3600_000)
        .slice(-3);
      const ownRecently = recentOwnJobs(2 * 3600_000).map(
        (j) => `你自己办的「${j.goal.slice(0, 50)}」→ ${
          !j.ok ? "没办成" : j.touched ? "跑完了" : "跑完了，但**只是查了查，一个字节都没改**"}`,
      );
      const bookLines = [
        ...doneRecently.map((t) => `「${t.skillName}」${t.input ? `（${t.input.slice(0, 40)}）` : ""}→ ${t.status === "done" ? "命令跑完了" : t.status === "canceled" ? "被叫停" : "失败"}${t.output.trim() ? `，它说：${t.output.trim().slice(-160)}` : "，没有任何输出"}`),
        ...ownRecently,
      ];
      const ledgerNote = bookLines.length
        ? `【你真正跑过的活·两小时内】${bookLines.join("；")}。`
          + `★这是账本上的事实。**账上没有的，就是没发生过**——别把"我说过要做"当成"我做过"，也别把它反问你的话当成它办成了。`
          + `⚠ 反过来也一样：账上写着"跑完了"只说明**那一趟跑完了**，不等于主人要的结果就对了。他说不对，那就是还没成。`
        : `【你真正跑过的活】两小时内**一次都没有**。★所以不管上文里你自己说过什么，`
          + `涉及"我办好了/我建好了/我改好了"的话一律不能说——账上没有就是没发生。`;
      const runningNote = runningNow.length
        ? runningNow.map((t) => {
          const sec = Math.max(1, Math.round((Date.now() - Date.parse(t.startedAt)) / 1000));
          const how = sec < 60 ? `${sec} 秒` : `${Math.round(sec / 60)} 分钟`;
          return `「${t.skillName}」${t.input ? `（交代的是：${t.input.slice(0, 60)}）` : ""}已经跑了 ${how}，还没有结果。`;
        }).join("")
        : "";
      const givenImageP = extras.image ? applyGivenImage(extras.image, userText)
        : extras.file ? applyGivenFile(extras.file, userText)
        : Promise.resolve("");
      const scheduleP: Promise<ImportResult | null> = proactive || privacyBlocked ? Promise.resolve(null)
        : extras.image && (SCHEDULE_CUE.test(userText) || /课表|课程表|日程|作息|安排/.test(userText)) ? importScheduleImage(extras.image.dataUrl, "截图")
        : !extras.image && isScheduleEntry(userText) ? importScheduleText(userText, "他说的")
        : Promise.resolve(null);
      let chatLookupLine = "";
      let chatCardLine = "";
      let filesLine = "";
      let ranaLine = "";
      let watchLine = "";
      let memeAskTerm = "";
      if (!proactive && !privacyBlocked) {
        const recentCtx = history.slice(0, -1).filter((m) => m.role !== "system").slice(-4)
          .map((m) => `${m.role === "user" ? "用户" : "你"}：${m.content}`).join("\n");
        const route = await earlyRouteP;
        if (!extras.forcedWork) {
          if (skipRouteForLocalVc) {
            const fastLabel = preLiveGuideVoice ? preLiveGuideVoice.label
              : preGameSession ? preGameSession.label
                : pendingGameReply === "cancel" ? "取消开启游戏队友"
                  : preGameOrder ? `游戏口令·${preGameOrder.label}`
                    : preVcIntent ? preVcIntent.label
                      : preRestoreTodo ? preRestoreTodo.label
                        : preSystemTool ? `系统工具·${preSystemTool.tool.name}`
                          : preVoiceCap ? preVoiceCap.label
                            : preSmartHomeFast ? "智能家居·0ms直控"
                              : semanticMatchedMeta ? `${semanticMatchedMeta.via === "habit" ? "习惯" : semanticMatchedMeta.via === "semantic" ? "语义" : "续调"}·${semanticMatchedMeta.domainId}`
                                : "自我操控快轨";
            console.log(`[路由] 本地直达「${fastLabel}」→ 跳过云端路由（省 ${Date.now() - routeT0}ms+）`);
          } else {
            console.log(route
              ? `[路由] 「${userText.slice(0, 30)}」→ ${labelKey(toLabel(route))}｜${Date.now() - routeT0}ms${route.via === "gate" ? "｜门卫" : ""}`
              : `[路由] 「${userText.slice(0, 30)}」判不出来 → 这一句只聊天`);
          }
        }
        const routeRead = (cap: string) => route?.reads.find((x) => x.cap === cap);
        const sq = routeRead("search") ? (routeRead("search")!.arg || userText).slice(0, 60) : "";
        if (sq) {
          send(socket, { type: "work_step", payload: { text: `正在查一下「${sq.slice(0, 14)}」…` } });
          const sqNear = privacyOn() ? sq : localizeNearQuery(sq, userText, currentWhere());
          if (sqNear !== sq) console.log(`[位置] 搜「附近」按${currentWhere()?.source === "phone" ? "手机定位" : "他这会儿的位置"}：「${sq}」→「${sqNear}」`);
          const hits = await runTool("search", sqNear, () => webSearch(sqNear, 5, userText), {
            source: "chat", summarize: (h) => `命中 ${h.length} 条`,
          });
          console.log(`[搜索] 「${sq}」命中 ${hits.length} 条${hits.length ? "，已据此回答" : "（搜索没返回结果→它只能靠自己，可能猜/说不确定）"}`);
          recordFact("search", `${sq}（${hits.length} 条）`, hits.length > 0);
          if (hits.length) {
            searchBlock = hitsForPrompt(hits);
            chat.replyMustFinish = true;
            if (isAskingMeaning(userText) && matchHeardMemes(userText, { recordHits: false }).length === 0) {
              learnMemeFromWebSearch(userText, hits);
            }
          }
        }
        const wj = { read: !!routeRead("wechat_read"), who: routeRead("wechat_read")?.arg ?? "" };
        if (wj.read) chatLookupLine = await chatLookupBriefLine(wj.who || userText, { triggered: true }).catch(() => "");
        const cardName = mayTriggerWork({ learnOwner, speakerTag }) ? (routeRead("people_card")?.arg ?? "") : "";
        if (cardName) chatCardLine = await cardBriefFor(cardName).catch(() => "");
        const filesAsk = route && mayTriggerWork({ learnOwner, speakerTag }) ? routeRead("files_read") : undefined;
        if (filesAsk) { const q = (filesAsk.arg || "").trim(); const rows = searchFiles(q); filesLine = filesBrief(q, rows); console.log(`[文件索引] 按「${q || "最近"}」查到 ${rows.length} 个`); }
        const ranaAsk = route && mayTriggerWork({ learnOwner, speakerTag }) ? routeRead("rana_read") : undefined;
        if (ranaAsk) ranaLine = await ranaBriefLine((ranaAsk.arg || userText).trim()).catch(() => "");
        let pendingWatchAskText: string | null = null;
        if (!proactive && !extras.forcedWork && mayTriggerWork({ learnOwner, speakerTag })) {
          watchLine = parcelQueryContext(userText) || trailSayLine(userText, routineSpots()) || umbrellaSayLine(userText) || routineSayLine(userText) || noticeSayLine(userText) || watchSayLine(userText);
          if (/(?:在|都)盯(?:着)?(?:什么|啥|哪)|盯(?:着)?(?:什么|啥|哪些)|盯得怎么样/.test(userText)) {
            const smartBrief = smartWatcherStatusBrief();
            if (smartBrief) {
              watchLine = watchLine
                ? `${watchLine}\n（系统补充：另外智能结构化盯守正在盯：${smartBrief}。一并简短告诉他。）`
                : `（系统：智能结构化盯守正在盯：${smartBrief}。只照这个说，别编。）`;
            }
          }
          if (!watchLine && !preSelfControlCompound) {
            const mutatingLine = applyProactiveLine(userText) || applyOutboundLine(userText);
            if (mutatingLine && (!gate || await gate)) {
              watchLine = mutatingLine;
            } else {
              pendingWatchAskText = watchAskOf(userText);
            }
          }
        }
        const pendingBefore = currentPending();
        let decision: WorkDecision = extras.forcedWork ?? { do: "none" };
        const r3 = !!route && !extras.forcedWork;
        let routeActNote = "";
        let routeOffer: { ask: string; task: string } | null = null;
        if (r3 && route) {
          if (!mayTriggerWork({ learnOwner, speakerTag })) decision = { do: "none" };
          else {
            const mcpCap = route.act?.cap === "mcp" ? await pickMcpCap(interactiveJudgeChat, route.act.arg || userText, mcpCapabilities()) : null;
            const m = routeToWork(route, {
              userText,
              skills: listWorkSkills(),
              resolveOpen: (q) => resolveOpenTarget(q),
              isAgentHub: isAgentHubWorkSkill,
              mcpCap,
              pending: !!pendingForRoute,
              activeGame: activeGameState ? { gameId: activeGameState.gameId, gameName: activeGameState.gameName || activeGameState.gameId } : null,
            });
            decision = m.decision;
            routeActNote = m.note ?? "";
            routeOffer = m.offer ?? null;
            if (decision.do !== "none" || routeOffer) console.log(`[路由·做] → ${decision.do}${routeOffer ? "（话没说满，先问一句）" : ""}`);
            if (route.decision === "ask" && !privacyOn() && needWhereAsk(userText, currentWhere())) {
              setPending({ kind: "whereAsk", want: userText, said: userText, at: Date.now() });
              routeActNote = "【干活·先问一句】他要找的是「附近 / 周围」的，可你不知道他这会儿在哪。只问他一句「按哪儿找？」（越短越好），"
                + "这一轮什么都没做，绝不说「这就去」「在找了」—— 他报了地方，系统才会真去办。"
                + "⚠ 就算你记得他以前在哪（学校 / 家 / 上次说的地方），也别拿来用、别替他说出来 —— 他这会儿可能不在那儿，问他就好。";
              console.log(`[位置] 说了附近，可不知道他这会儿在哪 → 先问一句：${userText.slice(0, 40)}`);
            }
          }
        }
        if (route && !extras.forcedWork) {
          const look = routeRead("look");
          if (look && decision.do === "none" && mayTriggerWork({ learnOwner, speakerTag })) {
            decision = { do: "look", task: look.arg || "看看他屏幕上是什么", sure: /屏幕|看(一?下|一眼|看)|瞧|帮我看/.test(userText) };
          }
        }
        if (!extras.forcedWork && !extras.image && !watchLine && mayTriggerWork({ learnOwner, speakerTag }) && (decision.do === "none" || decision.do === "look")) {
          const nowCam = Date.now();
          const camChannel = talkToPhone(nowCam) ? "phone" : "pc";
          const camDec = decideCameraCapture({
            userText,
            recentCtx,
            channel: camChannel,
            routerLook: decision.do === "look" ? { arg: decision.task, sure: decision.sure } : null,
            mode: cameraAutoModeNow(),
            privacyOn: privacyOn(),
            othersPresent: readRoomPresence(nowCam).othersPresent,
            lastCameraAt: lastCameraLook(nowCam)?.at ?? 0,
            lastDecisionAt: lastCameraDecisionAt(),
            now: nowCam,
          });
          const logged = recordCameraDecision({ userText, channel: camChannel }, camDec, nowCam);
          if (logged) {
            console.log(`[镜头判断] ${camChannel}「${logged.userSnippet}」→ ${camDec.action}（${camDec.reason}）`);
            broadcast({ type: "camera_decisions", payload: { items: listCameraDecisions(15) } });
          }
          if (camDec.action === "snap_now" || camDec.action === "ask_confirm" || camDec.action === "blocked_privacy") {
            decision = {
              do: "camera_look",
              target: camDec.target === "phone" ? "phone" : "pc",
              goal: camDec.goal,
              prompt: userText,
              action: camDec.action,
            };
          } else if (camDec.action === "reuse_recent" && decision.do === "look") {
            decision = { do: "none" };
          }
        }
        if (watchLine && !extras.forcedWork) decision = { do: "none" };
        let workSaid = userText;
        const whereAsked = pendingBefore?.kind === "whereAsk" && Date.now() - pendingBefore.at <= PENDING_FRESH_MS ? pendingBefore : null;
        if (whereAsked && !extras.forcedWork && decision.do !== "cancel" && mayTriggerWork({ learnOwner, speakerTag })) {
          setPending(null);
          const t = userText.trim();
          if (decision.do === "no" || looksLikeNo(t) || declinesWhereAsk(t)) {
            routeActNote = ""; routeOffer = null; decision = { do: "none" };
            console.log("[位置] 问了按哪儿找，他说不用 → 作罢");
          } else if (looksLikeYes(t)) {
            setPending({ ...whereAsked, at: Date.now() });
            routeOffer = null; decision = { do: "none" };
            routeActNote = "【还没说地方】你问他按哪儿找，他只应了一声，没说地方。再短短问一句在哪一带，这一轮什么都没做。";
          } else if (t.length <= 40) {
            routeActNote = ""; routeOffer = null;
            const place = placeFromAnswer(t);
            noteWhere({ source: "said", place, atMs: Date.now() });
            decision = { do: "lack", want: `${whereAsked.want}（按「${place}」一带找）` };
            workSaid = `${whereAsked.said || whereAsked.want}（你问他按哪儿找，他答：${t}）`;
            console.log(`[位置] 问了按哪儿找，他答「${place}」→ 记下，接着办`);
          }
        }
        let gateResult: boolean | null = null;
        const gateAllows = async (): Promise<boolean> => {
          if (!gate || decision.do === "cancel") return true;
          if (gateResult === null) gateResult = await gate;
          return gateResult;
        };
        const callerAllowed = mayTriggerWork({ learnOwner, speakerTag });
        if (!watchLine && callerAllowed && await gateAllows()) {
          const smartWatchReply = tryHandleSmartWatcherChat(userText);
          const goalPlanReply = smartWatchReply ? null : tryHandleGoalPlanChat(userText);
          if (smartWatchReply || goalPlanReply) {
            if (smartWatchReply) sendSmartWatchesToPhone();
            watchLine = smartWatchReply || goalPlanReply || "";
            decision = { do: "none" };
          } else if (pendingWatchAskText) {
            if (addTodo({ what: `${ASKED_PREFIX}${pendingWatchAskText}`, origin: "told", originNote: userText, confidence: null, discharge: "on_say_done" })) {
              broadcastTodos();
              watchLine = `（系统：已经记下了，开始替他盯「${pendingWatchAskText}」，有新情况才飘气泡，这一轮没去查。告诉他一声就行，别说现在已经查到什么。）`;
              decision = { do: "none" };
            }
          }
        }
        let voiceControlNote: string | null = null;
        if (!proactive && !extras.forcedWork && preLiveGuideVoice && callerAllowed) {
          if (preLiveGuideVoice.kind === "emergency_stop") {
            const sRes = desktopGuide.stopGuide("explicit_voice");
            voiceControlNote = `（系统：已立即紧急叫停桌面操作——${sRes.detail} 请简短安抚回复用户已停下。）`;
          } else if (preLiveGuideVoice.kind === "confirm") {
            if (!preLiveGuideVoice.approve || await gateAllows()) {
              const cRes = await desktopGuide.confirmPendingAction(preLiveGuideVoice.approve);
              voiceControlNote = `（系统：${cRes.detail} 请简短自然回复用户。）`;
            }
          } else if (preLiveGuideVoice.kind === "redirect") {
            if (await gateAllows()) {
              const rRes = await desktopGuide.redirectGuide(preLiveGuideVoice.instruction, preLiveGuideVoice.preferVisual);
              voiceControlNote = `（系统：已中断原目标并按用户实时插话热重规划——${rRes.detail} 请简短自然回应。）`;
            }
          }
        }
        if (!voiceControlNote && !proactive && !extras.forcedWork && preMacroCreate && callerAllowed && await gateAllows()) {
          try {
            const saved = upsertVoiceMacro(preMacroCreate);
            fixedLine = `好嘞！已保存自定义口令宏「${saved.name}」（共 ${saved.steps.length} 步），以后直接说「${saved.phrases[0]}」就会自动串联执行啦~`;
            voiceControlNote = `（系统：已保存自定义口令宏「${saved.name}」。）`;
            send(socket, {
              type: "idle_thought",
              payload: {
                text: fixedLine,
                emotion: "happy",
                rich: { kind: "brief", badge: "口令宏", title: `已创建：${saved.name}`, body: fixedLine, stayMs: 7500 },
              },
            });
          } catch (e) {
            fixedLine = `保存口令宏失败了：${e instanceof Error ? e.message : String(e)}`;
          }
        } else if (!voiceControlNote && !proactive && !extras.forcedWork && preVoiceMacro && callerAllowed && await gateAllows()) {
          const runRes = await executeVoiceMacro(preVoiceMacro, {
            petSay: (text, emotion) => {
              send(socket, {
                type: "idle_thought",
                payload: {
                  text,
                  emotion: emotion || "happy",
                  rich: { kind: "brief", badge: "口令宏", title: preVoiceMacro.name, body: text, stayMs: 7500 },
                },
              });
            },
          });
          fixedLine = runRes.spokenReply;
          voiceControlNote = `（系统：${runRes.summary}。）`;
          console.log(`[口令宏] L1 直达执行「${preVoiceMacro.name}」→ ${runRes.summary}`);
        }
        if (!voiceControlNote && !proactive && !extras.forcedWork && stopTarget === "work_task" && callerAllowed) {
          const stopped = executeEmergencyStopWorkTasks();
          updateActionSessionStatus("interrupted");
          voiceControlNote = stopped.voiceControlNote;
          fixedLine = stopped.fixedLine;
          decision = { do: "none" };
        }
        if (!voiceControlNote && !proactive && !extras.forcedWork && pendingGameReply === "cancel" && callerAllowed) {
          const canceledName = pendingGameTeammate?.gameName ?? "游戏";
          pendingGameTeammate = null;
          voiceControlNote = `（系统：用户取消了开启「${canceledName}」队友模式。简短自然应一声好就行。）`;
        }
        if (!voiceControlNote && !proactive && !extras.forcedWork && (preGameSession || preGameOrder || decision.do === "game_teammate") && callerAllowed) {
          if (preGameSession?.kind === "stop") {
            pendingGameTeammate = null;
            const gRes = await gameTeammate.stop();
            voiceControlNote = `（系统：${gRes.detail} 请简短自然回复用户。）`;
          } else if (preGameSession?.kind === "pause") {
            const gRes = gameTeammate.pause();
            voiceControlNote = `（系统：${gRes.detail} 请简短自然回复用户。）`;
          } else if (preGameSession?.kind === "resume" && await gateAllows()) {
            const gRes = gameTeammate.resume();
            voiceControlNote = `（系统：${gRes.detail} 请简短自然回复用户。）`;
          } else if (preGameSession?.kind === "start" && await gateAllows()) {
            pendingGameTeammate = null;
            const gRes = await gameTeammate.start({
              gameId: preGameSession.gameId,
              gameName: preGameSession.gameName,
              adapterId: preGameSession.adapterId ?? "auto",
              autoLaunch: true,
              initialOrder: preGameSession.initialOrder,
            });
            const orderNote = gRes.ok && !gRes.preparing && preGameSession.initialOrder
              ? `；初始分工已设为「${preGameSession.initialOrder.label}」`
              : "";
            voiceControlNote = gRes.preparing
              ? `（系统：${gRes.detail} 请立刻自然活泼地告诉用户已经开始准备了，装好/准备好马上叫他。）`
              : `（系统：${gRes.detail}${orderNote}。请自然活泼地应一声准备开玩。）`;
          } else if (decision.do === "game_teammate") {
            const gmDecision = decision;
            decision = { do: "none" };
            if (isAntiCheatGameMention(gmDecision.gameHint) || isAntiCheatGameMention(userText)) {
              voiceControlNote = "（系统：对方提到的是带反作弊系统的竞技网游，严禁接入游戏队友。自然说明不能接竞技网游，但可以陪聊或一起玩星露谷、我的世界这类合作游戏。）";
            } else if (!gameTeammate.isActive() && isInvitingOtherPersonNotPet(userText)) {
            } else {
              const curState = gameTeammate.getState();
              const isActivelyPlaying = gameTeammate.isActive();
              const resolved = resolveCoopGameTarget(
                gmDecision.gameHint || (isActivelyPlaying ? curState.gameName : userText),
                {
                  contextText: recentCtx,
                  activeWindowHint,
                },
              );
              const effectiveAdapterId = isActivelyPlaying && curState.gameId === resolved.gameId && curState.adapterId
                ? curState.adapterId
                : resolved.adapterId;
              const semAction = resolveSemanticGameTeammateAction({
                active: isActivelyPlaying && curState.gameId === resolved.gameId,
                adapterId: effectiveAdapterId,
                gameHint: gmDecision.gameHint,
                orderHint: gmDecision.orderHint,
                userText,
              });
              const needConfirmBecauseOthers = !isActivelyPlaying && othersAroundNow && !isExplicitlyAddressingPetForGame(userText);
              const sureToAct = (gmDecision.sure && !needConfirmBecauseOthers) || (isActivelyPlaying && curState.gameId === resolved.gameId);
              if (sureToAct) {
                const needGate = !(semAction.kind === "order" && semAction.order.kind === "wait_here") && semAction.kind !== "stop_session";
                if (!needGate || await gateAllows()) {
                  pendingGameTeammate = null;
                  if (semAction.kind === "stop_session") {
                    const sRes = await gameTeammate.stop();
                    voiceControlNote = `（系统：${sRes.detail} 请简短自然回复用户。）`;
                  } else if (isActivelyPlaying && curState.gameId === resolved.gameId && semAction.kind === "order") {
                    const oRes = gameTeammate.setOrder(semAction.order);
                    voiceControlNote = `（系统：联机游戏队友已立刻按你的意思切换——${oRes.detail}。用极短一句自然活人感的话回应，不超过15字。）`;
                  } else {
                    const gRes = await gameTeammate.start({
                      gameId: resolved.gameId,
                      gameName: resolved.gameName,
                      adapterId: "auto",
                      autoLaunch: true,
                      ...(semAction.kind === "order" ? { initialOrder: semAction.order } : {}),
                    });
                    const orderNote = gRes.ok && !gRes.preparing && semAction.kind === "order"
                      ? `；已立刻切到「${semAction.order.label}」`
                      : "";
                    voiceControlNote = gRes.preparing
                      ? `（系统：${gRes.detail} 请立刻自然活泼地告诉用户已经开始准备了，装好/准备好马上叫他。）`
                      : `（系统：${gRes.detail}${orderNote}。请自然活泼地应一声准备开玩。）`;
                  }
                }
              } else {
                pendingGameTeammate = {
                  gameId: resolved.gameId,
                  gameName: resolved.gameName,
                  adapterId: resolved.adapterId,
                  ...(gmDecision.orderHint ? { orderHint: gmDecision.orderHint } : {}),
                  askedAt: Date.now(),
                };
                voiceControlNote = `（系统：用户像是想拉你一起玩「${resolved.gameName}」，但陪玩对象或意图还不完全确定（${othersAroundNow ? "房间里此刻有旁人" : "对方话没说满"}）。请用一句简短自然的话轻声确认：「是在叫我陪你一起玩${resolved.gameName}吗？是的话我现在就开始准备啦~」这一轮还没启动，等对方应一声就行。）`;
              }
            }
          } else if (preGameOrder && (preGameOrder.kind === "wait_here" || await gateAllows())) {
            const oRes = gameTeammate.setOrder(preGameOrder);
            voiceControlNote = `（系统：联机游戏队友已立刻切换分工——${oRes.detail} 用极短一句带活人感的话回应，不超过15字。）`;
          }
        }
        if (decision.do === "game_teammate") decision = { do: "none" };
        if (!voiceControlNote && !proactive && !extras.forcedWork && decision.do !== "cancel") {
          const vcIntent = preVcIntent ?? (preSelfControlCompound ? null : parseVoiceControlIntent(commandText));
          if (vcIntent) {
            const gateOk = vcIntent.safety && !hotwordHighImpact ? true : await gateAllows();
            if (gateOk) {
              const nowVc = Date.now();
              const roomNow = readRoomPresence(nowVc);
              const fixVc = currentWhere(nowVc);
              const semVc = fixVc && Number.isFinite(fixVc.lat) && Number.isFinite(fixVc.lon)
                ? resolveSemanticPlace(fixVc, nowVc)
                : null;
              const ambVc = resolveAmbientVoiceMode({
                inFormalMeeting: inMeetingNow() && !casualCallNow(),
                inScheduledClass: Boolean(entryAt(timetable(), nowVc, 5, currentTermStart())),
                placeCategory: semVc?.category ?? null,
                placeLabel: semVc?.label || fixVc?.place || "",
                groupMode: voice.groupMode,
                othersPresent: roomNow.othersPresent,
                cameraOthersPresent: roomNow.cameraOthersPresent,
              });
              const vcRes = await executeVoiceControlIntent(vcIntent, {
                isOwnerConfirmed: callerAllowed,
                privacyOn: privacyOn(),
                othersPresent: roomNow.othersPresent,
                inMeetingOrClass: ambVc.isQuietContext,
                setAmbientMode: (mode) => {
                  setAmbientModeOverride(mode);
                  return mode === "quiet_office"
                    ? "已切入办公/上课极静档：平时静默不插嘴，只有你直接叫我名字才会轻声回应"
                    : mode === "social"
                      ? "已切入多人在场克制档：朋友聊天时默认保持安静，只回应明确叫我或明确指令"
                      : "已恢复一直听三境自动感应（按所在地点、课表、会议和身边人自动切档）";
                },
                setInterruptStyle: (style) => {
                  setInterruptPolicy({ style });
                  return style === "minimal"
                    ? "已把打断反馈调为极简静默让话：你开口我就立刻停声，不冒气泡也不惊动画面"
                    : style === "lively"
                      ? "已把打断反馈调为活泼档：你插话时我会立刻停声并给一个轻快的神情与短气泡回应"
                      : "已把打断反馈调为温柔默认档：你插话时我会轻轻停声看向你并冒一句简短确认";
                },
                setPrivacy: (on) => {
                  setPrivacy(on);
                  broadcast({ type: "privacy_state", payload: { on } });
                },
                setBanterMode: (mode) => {
                  setBanterSettings({ mode });
                },
                setCameraAuto: (on) => {
                  patchVisionConfig({ cameraAutoMode: on ? "auto" : "off" });
                  broadcast({ type: "vision_config", payload: getVisionConfig() });
                },
                setAmbientCamera: (on) => {
                  patchVisionConfig({ ambientCameraEnabled: on });
                  broadcast({ type: "vision_config", payload: getVisionConfig() });
                },
                setAirGesture: (on, mode = "full") => {
                  if (!on) {
                    stopAirGesture();
                    return { ok: true, detail: "已关闭隔空手势操控并彻底释放摄像头（常驻桌前视觉如开着会自动恢复）" };
                  }
                  const st = startAirGesture({ mode, preview: mode === "hud" });
                  if (!st.running) {
                    return { ok: false, detail: st.lastError || "未能开启隔空手势（请检查隐私模式或摄像头状态）" };
                  }
                  return {
                    ok: true,
                    detail: mode === "hud"
                      ? "已开启隔空手势仅预览模式（不注入按键滚轮，环境光与人脸核验同步运行）"
                      : "已开启极简「宏观隔空遥控」（5 个互斥稳健手势：✌️双指上下推丝滑滑屏翻页、👉/👈单食指横向指右/指左切换下/上一个窗口、✋五指张开停稳 0.65 秒播放/暂停、👍/👎竖拇指调音量、👌比 OK 稳停半秒自动关闭；环境光与人脸核验照常运行）",
                  };
                },
                desktopGuideAction: async (action, goal) => {
                  if (action === "start") {
                    send(socket, { type: "work_step", payload: { text: "正在看屏幕找位置…" } });
                    return desktopGuide.startGuide({ goal: goal || "桌面标注引导", mode: "teach" });
                  }
                  if (action === "assist") {
                    send(socket, { type: "work_step", payload: { text: "正在看屏幕准备操作…" } });
                    return desktopGuide.startGuide({ goal: goal || "桌面伴随操作", mode: "assist" });
                  }
                  if (action === "execute_step") return desktopGuide.executeCurrentStep();
                  if (action === "resume") return desktopGuide.resumeGuide(goal || "");
                  if (action === "pause") return desktopGuide.pauseByUser("voice_pause");
                  return desktopGuide.stopGuide("explicit_voice");
                },
                labelCurrentPlace: (label, category) => {
                  const nowMs = Date.now();
                  const fix = currentWhere(nowMs) ?? latestKnownPhoneFix(nowMs);
                  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) {
                    return `收到，不过手机这边近 6 小时都没有传回有效坐标，稍等定位刷新后我再帮你记成「${label}」（也可在控制台「手机页 → 语义地点」里随时改）`;
                  }
                  const saved = upsertUserSemanticPlace({ lat: fix.lat, lon: fix.lon, label, category });
                  if (saved) {
                    const confirmText = `📍 已将当前位置永久标记为「${saved.label}」（${PLACE_CATEGORY_LABEL[saved.category]}）`;
                    broadcast({ type: "idle_thought", payload: { text: confirmText, emotion: "neutral" } });
                    return `已把当前位置永久标为「${saved.label}」（${PLACE_CATEGORY_LABEL[saved.category]}），以后自动识别不会覆盖你的纠正`;
                  }
                  return `这次没存下来「${label}」，可以在控制台手机页手动改一下`;
                },
                setMetaEnabled: (on) => {
                  const st = setMetaSettings({ enabled: on });
                  broadcast({ type: "meta_state", payload: st });
                },
                calmMetaAndRestore: async ({ restoreLight, restorePosition }) => {
                  const parts: string[] = [];
                  if (restoreLight) {
                    const lr = await restoreMetaAmbientLight((d, s, data) => callSmartHomeServiceDirect(d, s, data));
                    if (lr.restored) parts.push(lr.summary);
                  }
                  if (restorePosition) {
                    clearMetaPositionFlag();
                    broadcast({ type: "desktop_command", payload: { action: "restore_position", notice: "好啦，乖乖回到原位了" } });
                    parts.push("已回到原来的位置");
                  }
                  const st = calmDownMeta();
                  broadcast({ type: "meta_state", payload: st });
                  return parts.length ? `${parts.join("；")}，接下来老实待着不捣乱` : "收到，接下来老实待着不捣乱";
                },
                clearMetaPosFlag: () => {
                  clearMetaPositionFlag();
                  broadcast({ type: "meta_state", payload: getMetaStatePayload() });
                },
                sendDesktopCommand: (cmd) => {
                  broadcast({ type: "desktop_command", payload: cmd });
                },
              });
              if (vcRes.handled) {
                voiceControlNote = vcRes.systemNote;
                if (vcRes.fastAck && isInstantL1FastTurn) {
                  fixedLine = vcRes.fastAck;
                }
                const vcDomain = vcIntent.kind === "docked" ? "avatar.dock"
                  : vcIntent.kind === "resize" ? "avatar.scale"
                    : vcIntent.kind === "mute" ? "pet.mute"
                      : vcIntent.kind === "open_admin" ? "pet.console"
                        : vcIntent.kind === "meta_calm_restore" || vcIntent.kind === "restore_position" || vcIntent.kind === "move_anchor" ? "avatar.position"
                          : `vc.${vcIntent.kind}`;
                let learnedHbId = semanticMatchedMeta?.habitId;
                if (semanticMatchedMeta?.via === "semantic" && CACHEABLE_HABIT_DOMAINS.has(semanticMatchedMeta.domainId)) {
                  const hb = learnRouteHabit({
                    rawText: commandText,
                    domainId: semanticMatchedMeta.domainId,
                    polarity: semanticMatchedMeta.polarity,
                    paramHint: semanticMatchedMeta.paramHint,
                    vec: preSharedQvec,
                  });
                  if (hb) learnedHbId = hb.id;
                }
                noteActionSession({
                  domainId: semanticMatchedMeta?.domainId || vcDomain,
                  cap: "self_control",
                  goal: vcIntent.label,
                  targetApp: envState.envLastApp,
                  status: "done",
                  ...(learnedHbId ? { habitId: learnedHbId } : {}),
                });
              }
            }
          }
        }
        if (!voiceControlNote && preRestoreTodo && !extras.forcedWork && decision.do !== "cancel" && callerAllowed) {
          if (await gateAllows()) {
            const nowRestore = Date.now();
            const recentClosed = recentlyClosedTodos(REOPEN_WINDOW_MS, 10, nowRestore);
            const picked = pickTodoToRestore(recentClosed, preRestoreTodo.query, nowRestore);
            if (picked.status === "picked") {
              const ok = reopenTodo(picked.todo.id, nowRestore);
              if (ok) {
                broadcastTodos();
                const prevWhy = (picked.todo.closedWhy || "").replace(/\s+/g, " ").trim().slice(0, 60);
                voiceControlNote = `（系统：已经真实恢复了待办「${picked.todo.what}」回到进行中列表${prevWhy ? `（原划掉原因：${prevWhy}）` : ""}，并且已标记为用户手动恢复、不会再被同一条旧消息误划。直接自然简短告诉用户已恢复这一条就行，绝不要再提或编造其他无关事项。）`;
              } else {
                voiceControlNote = `（系统：尝试恢复待办「${picked.todo.what}」但未成功（可能已超过 24 小时恢复窗或已处于打开状态）。如实简短告知用户即可。）`;
              }
            } else if (picked.status === "no_match") {
              const brief = picked.candidates.map((c) => `「${c.what}」`).join("、");
              voiceControlNote = `（系统：查了最近 24 小时内被划掉的待办，没有直接对上「${picked.query}」的；最近划掉的实际是：${brief}。直接照实问用户是不是其中某一条，绝不要去旧往事里翻陈年记录充数。）`;
            } else {
              voiceControlNote = "（系统：查了待办表，最近 24 小时内没有被划掉或取消的待办可以恢复。如实简短告诉用户即可，绝不要从旧往事里翻出其他事充数。）";
            }
          }
        }
        if (!voiceControlNote && preSystemTool && !extras.forcedWork && decision.do !== "cancel" && callerAllowed) {
          if (await gateAllows()) {
            if (preSystemTool.kind === "cancel_choice") {
              pendingSystemTool = null;
              dismissMatchingPromises(preSystemTool.tool.name);
              voiceControlNote = `（系统：用户取消打开「${preSystemTool.tool.name}」，简短应一声好就行。）`;
            } else if (preSystemTool.kind === "ask_choice") {
              pendingSystemTool = { tool: preSystemTool.tool, askedAt: Date.now() };
              voiceControlNote = `（系统：用户想找/打开「${preSystemTool.tool.name}」，请用一句极简自然的话确认：要我**直接帮你打开**，还是我在屏幕上**标注步骤**带你找？这一轮还没有动手打开，等对方回复即可。）`;
            } else if (preSystemTool.kind === "open_now") {
              pendingSystemTool = null;
              const launched = launchWhitelistedSystemTool(preSystemTool.tool);
              if (launched.ok) dismissMatchingPromises(preSystemTool.tool.name);
              voiceControlNote = `（系统：已经办好了——${launched.detail}。直接自然告诉用户一声已经打开了就行。）`;
              if (isInstantL1FastTurn) {
                fixedLine = launched.ok ? `打开「${preSystemTool.tool.name}」啦~` : `${launched.detail}。`;
              }
            } else if (preSystemTool.kind === "guide_now") {
              pendingSystemTool = null;
              send(socket, { type: "work_step", payload: { text: `正在看屏幕找「${preSystemTool.tool.name}」…` } });
              const guided = await desktopGuide.startGuide({ goal: preSystemTool.goal, mode: "teach" });
              voiceControlNote = `（系统：已经启动桌面视觉标注——${guided.detail} 如实简短告诉用户，并顺口提一句如果想直接打开说「直接打开」就行。）`;
            }
          }
        }
        if (!voiceControlNote && preVoiceCap && !extras.forcedWork && decision.do !== "cancel" && callerAllowed) {
          let activeCap: typeof preVoiceCap | null = preVoiceCap;
          if (await gateAllows()) {
            if (activeCap.kind === "skydive_fast_gui") {
              const activeDesktop = !talkToPhone() && isDesktopProvablyActiveFromEnv(envState);
              const lockState = await detectDesktopLocked({ recentActiveDesktop: activeDesktop });
              const userAway = talkToPhone() || envState.envIdleSec >= 300;
              const guiRoute = chooseGuiExecutor({
                goal: activeCap.goal,
                desktopLocked: lockState.locked,
                userAway,
                miniSkydiveAvailable: isMiniSkydiveDshEnabled(),
                playwrightAvailable: true,
                hasAdbPhone: true,
              });
              if (guiRoute.executor === "playwright") {
                console.log(`[快车道·GUI分流] ${guiRoute.reason} → 交由后台 Playwright（dsh）`);
                send(socket, { type: "work_step", payload: { text: `电脑${lockState.locked ? "已锁屏" : "无人值守"}，自动切后台浏览器处理…` } });
                decision = { do: "lack", want: activeCap.goal };
                activeCap = null;
              } else if (guiRoute.executor === "phone_handoff") {
                const handoffTitle = lockState.locked ? "🔒 电脑已锁屏无法点击" : "⏸ 需要你亲自接手";
                const handoffBody = `收到「${activeCap.goal.slice(0, 32)}」，但${guiRoute.reason}。解锁电脑后再告诉我即可继续。`;
                pushPhoneNotice(handoffBody, handoffTitle, undefined, { kind: "ask_decision" });
                broadcast({ type: "work_step", payload: { text: `${handoffTitle}：已转手机提醒` } });
                voiceControlNote = `（系统：${handoffBody} 如实简短告诉用户已推提醒到手机/手表，解锁后再继续，绝不假装已经点击。）`;
                if (isInstantL1FastTurn) {
                  fixedLine = lockState.locked ? "电脑锁屏着呢，我没法直接点桌面，先发手机提醒你啦，解锁了再喊我~" : `这件事现在点不了：${guiRoute.reason}。`;
                }
                decision = { do: "none" };
                activeCap = null;
              } else {
                send(socket, { type: "work_step", payload: { text: `视觉操作中（喊「停」可随时停）：${activeCap.goal.slice(0, 24)}…` } });
                noteActionSession({ domainId: "cap.skydive", cap: "skydive", goal: activeCap.goal, targetApp: envState.envLastApp, status: "running" });
              }
            }
            if (!activeCap) {  } else {
            const runCap = activeCap;
            const capRes = await executeVoiceCapabilityIntent(runCap, Date.now(), {
              activeWindowHint: [envState.envLastApp, envState.envTitle].filter(Boolean).join(" · "),
              onFastGuiStep: (ev) => {
                broadcast({ type: "work_step", payload: { text: ev.text } });
              },
              onFastGuiDone: (res) => {
                updateActionSessionStatus(res.aborted ? "interrupted" : "done");
                const guiGoal = runCap.kind === "skydive_fast_gui" ? runCap.goal : runCap.label;
                const report = buildMiniSkydiveOutcomeReport(guiGoal, res);
                if (runCap.kind === "skydive_fast_gui") {
                  if (report) {
                    recordFact(report.factKind, report.factWhat, report.ok);
                  } else {
                    recordFact(res.ok ? "work_done" : "work_failed", `视觉操作（${guiGoal.slice(0, 60)}）`, res.ok);
                  }
                  dismissMatchingPromises(guiGoal);
                  if (!res.aborted) {
                    const handoff = buildMiniSkydivePhoneHandoffText(guiGoal, res);
                    if (handoff) {
                      pushPhoneNotice(handoff.body, handoff.title, undefined, { kind: "ask_decision" });
                    }
                  }
                }
                if (!report) return;
                broadcast({
                  type: "work_step",
                  payload: { text: report.stepText },
                });
                if (report.shouldSpeak && report.spokenLine) {
                  quickReply(report.spokenLine, { emotion: report.emotion, replace: true });
                  archiveMessage("assistant", report.spokenLine, {
                    emotion: report.emotion,
                    meta: {
                      source: "miniskydive_report",
                      goal: guiGoal.slice(0, 80),
                      ok: report.ok,
                      paused: report.paused,
                      blockKind: res.block?.kind || "none",
                    },
                  });
                }
              },
            });
            if (capRes.handled) {
              voiceControlNote = capRes.systemNote;
              if (capRes.fastAck && isInstantL1FastTurn) {
                fixedLine = capRes.fastAck;
              }
              if (preVoiceCap.kind !== "skydive_fast_gui") {
                const capDomain = preVoiceCap.kind === "pc_volume" ? "pc.volume"
                  : preVoiceCap.kind === "pc_brightness" ? "pc.brightness"
                    : preVoiceCap.kind === "pc_media" ? "pc.media"
                      : preVoiceCap.kind === "pc_window" ? "pc.window"
                        : `cap.${preVoiceCap.kind}`;
                let learnedHbId = semanticMatchedMeta?.habitId;
                if (semanticMatchedMeta?.via === "semantic" && CACHEABLE_HABIT_DOMAINS.has(semanticMatchedMeta.domainId)) {
                  const hb = learnRouteHabit({
                    rawText: commandText,
                    domainId: semanticMatchedMeta.domainId,
                    polarity: semanticMatchedMeta.polarity,
                    paramHint: semanticMatchedMeta.paramHint,
                    vec: preSharedQvec,
                  });
                  if (hb) learnedHbId = hb.id;
                }
                noteActionSession({
                  domainId: semanticMatchedMeta?.domainId || capDomain,
                  goal: preVoiceCap.label,
                  targetApp: envState.envLastApp,
                  status: "done",
                  ...(learnedHbId ? { habitId: learnedHbId } : {}),
                });
              }
            }
            }
          }
        }
        const routedSelfControl = decision.do === "self_control";
        const selfControlInput = decision.do === "self_control" ? (decision.instruction || commandText) : commandText;
        if (
          !voiceControlNote && !watchLine && !proactive && !privacyBlocked && !extras.forcedWork && decision.do !== "cancel"
          && (Boolean(preSelfControlPreplanned) || routedSelfControl || looksLikeSelfControlCandidate(commandText))
        ) {
          const scRes = await executeSelfControlTurn(selfControlInput, {
            isOwnerConfirmed: callerAllowed,
            gateAllows,
            judge: interactiveJudgeChat,
            bypassCandidateFilter: routedSelfControl,
            ...(preSelfControlPreplanned ? { preplannedActions: preSelfControlPreplanned } : {}),
          });
          if (scRes.handled) {
            voiceControlNote = scRes.systemNote;
            decision = { do: "none" };
            if (scRes.fastAck && isInstantL1FastTurn) {
              fixedLine = scRes.fastAck;
            }
            if (scRes.executedIds.length) {
              console.log(`[自我操控] 命中：${scRes.executedIds.join(" + ")}${routedSelfControl ? "（统一路由）" : semanticMatchedMeta ? `（${semanticMatchedMeta.via}）` : ""}`);
              const scDomain = scRes.executedIds.includes("activity.level") ? "pet.activity"
                : scRes.executedIds.includes("avatar.perch") ? "avatar.perch"
                  : scRes.executedIds.includes("avatar.visible") ? "avatar.visible"
                    : scRes.executedIds.includes("console.theme") ? "pet.console"
                      : "cap.self_control";
              let learnedHbId = semanticMatchedMeta?.habitId;
              if (semanticMatchedMeta?.via === "semantic" && CACHEABLE_HABIT_DOMAINS.has(semanticMatchedMeta.domainId)) {
                const hb = learnRouteHabit({
                  rawText: commandText,
                  domainId: semanticMatchedMeta.domainId,
                  polarity: semanticMatchedMeta.polarity,
                  paramHint: semanticMatchedMeta.paramHint,
                  vec: preSharedQvec,
                });
                if (hb) learnedHbId = hb.id;
              }
              noteActionSession({
                domainId: semanticMatchedMeta?.domainId || scDomain,
                cap: "self_control",
                goal: selfControlInput.slice(0, 80),
                targetApp: envState.envLastApp,
                status: "done",
                ...(learnedHbId ? { habitId: learnedHbId } : {}),
              });
            }
          }
        }
        if (decision.do === "self_control") decision = { do: "none" };
        let rpgMaterialNote: string | null = null;
        if (!voiceControlNote && !extras.forcedWork && decision.do !== "cancel" && callerAllowed) {
          if (looksLikeScanDoneCommand(userText)) {
            const activeBatch = getActiveCapturingBatch();
            if (activeBatch && await gateAllows()) {
              const fin = await finalizeScanBatch(activeBatch.batchId, { mergePdf: true, requireConfirm: true }).catch(() => null);
              if (fin) {
                rpgMaterialNote = fin.ok
                  ? `【线下材料整理核对卡】${fin.summary} 请直接自然地向用户播报这份整理摘要，请对方确认页序和分组没问题，回一句「对，接着做」就立刻送审续跑。`
                  : `【线下材料整理提示】${fin.summary}`;
              }
            }
          } else if (looksLikeConfirmProceedCommand(userText)) {
            const reviewing = getReviewingScanBatch();
            if (reviewing && await gateAllows()) {
              const conf = await confirmScanBatch(reviewing.batchId).catch(() => null);
              if (conf?.ok) {
                rpgMaterialNote = `【线下材料已确认交付】${conf.summary} 请简短告知用户已按确认结果送入任务验收并推进下一步。`;
              }
            } else if (findConfirmingQuest() && await gateAllows()) {
              const conf = await confirmQuestMaterials().catch(() => null);
              if (conf?.ok) {
                rpgMaterialNote = `【线上补料已确认收齐】${conf.message} 请简短告知用户已确认收齐并开始续跑下一步。`;
              }
            }
          } else if (looksLikeScanMaterialCommand(commandText) && await gateAllows()) {
            try {
              const rec = startScanBatch();
              rpgMaterialNote = `【多页连拍已开启】已给在线手机下发「${rec.title}」多页连拍模式（90 秒连拍窗，自动拉直去阴影保红章）。请简短提醒用户用手机连续拍完后直接说「我拍完了」，你会帮对方自动去重、按页码重排并出核对卡。`;
            } catch (e) {
              rpgMaterialNote = `【多页连拍未开启】${e instanceof Error ? e.message : "无法开启连拍"}`;
            }
          }
        }
        const smartHomeRecentCtx = history.slice(0, -1).filter((m) => m.role !== "system").slice(-10)
          .map((m) => `${m.role === "user" ? "用户" : "你"}：${m.content}`).join("\n");
        const fuzzyLane = !voiceControlNote && !rpgMaterialNote && !extras.forcedWork && decision.do !== "cancel" && callerAllowed
          ? (preSmartHomeFast ? "smart_home" : chooseFuzzyToolLane(userText))
          : "none";
        if (fuzzyLane === "smart_home") {
          send(socket, { type: "work_step", payload: { text: "正在调整设备…" } });
        } else if (fuzzyLane === "brain_tool") {
          send(socket, { type: "work_step", payload: { text: "正在调用工具核对…" } });
        }
        const smartHomeNote = fuzzyLane === "smart_home"
          ? await handleSmartHomeUtterance(userText, Date.now(), gate ? gateAllows : undefined, {
            fuzzyJudge: interactiveJudgeChat,
            timeLabel: nowString(),
            recentContext: smartHomeRecentCtx,
          }).catch(() => null)
          : null;
        if (smartHomeNote) {
          console.log(`[智能家居] 命中本轮对话 → ${smartHomeNote.slice(0, 100)}`);
        }
        const needsBrainFallbackAfterSmartHome = fuzzyLane === "smart_home" && !smartHomeNote && !preSmartHomeFast
          && /(?:课表|天气|待办|日程|预案|受控|代办|顺延|体检|健康|内存|卡顿|简报|放行|驳回|如果|要是|提前|推迟|功率|几瓦|电量|传感器|有人吗|氛围|场景)/.test(userText);
        const brainToolNote = !voiceControlNote && !rpgMaterialNote && !smartHomeNote && !extras.forcedWork && decision.do !== "cancel" && callerAllowed
          && (fuzzyLane === "brain_tool" || needsBrainFallbackAfterSmartHome)
          && await gateAllows()
          ? await tryBrainToolOrchestrator(userText, {
            judge: interactiveJudgeChat,
            recentContext: smartHomeRecentCtx,
            executeDeviceService: async (d, s, data) => {
              const r = await callSmartHomeServiceDirect(d, s, data);
              return Boolean(r && (typeof r === "boolean" ? r : (r as { ok?: boolean }).ok !== false));
            },
          }).catch(() => null)
          : null;
        if (brainToolNote) {
          console.log(`[主脑工具编排] 命中本轮对话 → ${brainToolNote.slice(0, 100)}`);
        }
        const exportNote = !voiceControlNote && !rpgMaterialNote && !smartHomeNote && !brainToolNote && !extras.forcedWork && decision.do !== "cancel" && callerAllowed
          && isExportAsk(userText) && (wj.read || /微信|群|聊天/.test(userText)) && (await gateAllows())
          ? await tryChatExport(userText, wj.who || "").catch(() => null) : null;
        const hasFreshPending = Boolean(pendingBefore && Date.now() - pendingBefore.at <= PENDING_FRESH_MS);
        const hasNoneSideEffect = looksLikeInstall(workSaid) || looksLikeRetry(workSaid) || hasFreshPending || Boolean(openJobView(lastWork.lastDshJob));
        const workExec = evaluateWorkExecution({
          decisionDo: decision.do,
          forcedWork: Boolean(extras.forcedWork),
          callerAllowed,
          hasNoneSideEffect,
          hasGate: Boolean(gate),
        });
        if (voiceControlNote) {
          workNote = voiceControlNote;
          localActionNote = voiceControlNote;
          chat.replyMustFinish = true;
        } else if (rpgMaterialNote) {
          workNote = rpgMaterialNote;
          localActionNote = rpgMaterialNote;
          chat.replyMustFinish = true;
        } else if (smartHomeNote) {
          workNote = smartHomeNote;
          localActionNote = smartHomeNote;
          chat.replyMustFinish = true;
        } else if (brainToolNote) {
          workNote = brainToolNote;
          localActionNote = brainToolNote;
          chat.replyMustFinish = true;
        } else if (exportNote) {
          workNote = exportNote;
          chat.replyMustFinish = true;
        } else if (routeActNote) {
          workNote = routeActNote;
        } else if (!proactive && gameTeammate.isActive()) {
          const liveGameCtx = gameTeammate.getLiveChatContext();
          if (liveGameCtx) {
            workNote = `${liveGameCtx}（正常像一起联机开黑的搭档一样自然聊天即可，除非对方问到，不要生硬复述括号里的状态）`;
          }
        } else if (routeOffer) {
          if (await gateAllows()) {
            setPending({ kind: "workOffer", ask: routeOffer.ask, task: routeOffer.task, goalId: `route:${Date.now()}`, at: Date.now() });
            workNote = `【干活·先问一句】他像是要你「${routeOffer.task.slice(0, 60)}」，但话没说满。只问他一句「${routeOffer.ask}」，`
              + "这一轮什么都没做，绝不说「这就去」「在弄了」—— 他说好，系统才会真去办。";
          }
        } else if (!extras.forcedWork && (chatLookupLine || chatCardLine) && decision.do !== "cancel" && !(r3 && decision.do !== "none")) {
          console.log(`[干活] 这轮在问${chatCardLine && !chatLookupLine ? "怎么跟某人聊（要点卡已带上）" : "微信且已查到聊天/群消息"} → 不派 dsh：${userText.slice(0, 30)}`);
          if (decision.do !== "none") {
            workNote = "【干活·这一轮没动手】这一轮没有派任何人去做事：他问到的微信内容在上面，照着答。"
              + "要是他是在让你做一件事，如实说这一轮还没开始做、请他再明确说一声要做什么；绝不说「这就去」「我去弄」「等我信儿」。";
          }
        } else if (!workExec.run) {
        } else if (workExec.needGate && !(await gateAllows())) {
          console.log(`[干活] 闸没放行（不是在跟它说 / 话没说完）→ 不动手：${userText.slice(0, 30)}`);
        } else {
          workNote = await applyWorkDecision(decision, runtime, workSaid, Boolean(extras.image || extras.file), extras.forcedPending);
          if (workNote) chat.replyMustFinish = true;
        }
        const pendingNow = currentPending();
        if (pendingNow && pendingNow !== pendingBefore && pendingNow.kind === "whereAsk") fixedLine = WHERE_ASK_LINE;
        if (pendingNow && pendingNow !== pendingBefore) {
          const ask = pendingAsk(pendingNow);
          if (ask) retractEmptyPromise(history, ask.name);
        }
      }
      const imageNote = (extras.image || extras.file) ? await givenImageP : "";
      const scheduleRes = await scheduleP.catch(() => null);
      const prevUser = [...history].reverse().filter((m) => m.role === "user").map((m) => String(m.content ?? ""))[1] ?? "";
      const asksTimetable = asksSchedule(userText)
        || (userText.length <= 12 && /周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|今天|明天|后天/.test(userText) && asksSchedule(prevUser));
      const ttEntries = timetable();
      const ttNow = Date.now();
      const ttTermStart = currentTermStart();
      const tt = timetableText(ttEntries, ttNow, ttTermStart);
      const dayLine = tt ? dayAskedText(userText, ttEntries, ttNow, ttTermStart) : "";
      const scheduleNote = scheduleRes
        ? `刚把他${extras.image ? "发的图" : "说的"}录进课表 / 日程，结果：${importSummary(scheduleRes)}。照实告诉他记下了什么、没认出什么，别说没记下的；哪条不对让他直接说对的那条（会盖掉那一格）。`
        : !proactive && asksTimetable
          ? (tt ? `${dayLine ? `${dayLine}\n` : ""}${tt}\n以这份课表为准回答他问的那天；你前面要是说过没有课表 / 查不到，那是当时没看到，直接更正，别再说没有。` : "他还没录过课表：可以发课表截图，或者直接说哪天几点上什么课。")
          : "";
      const innerToShare = returnedAfter > 20 * 60000 ? selfEpisodesSince(rhythm.lastInnerSharedAt, 3).filter(recentEnough).filter((e) => !staleCuriousEpisode(e) && !isHollowCuriousStatement(e.content)) : [];
      const deferredCue = !proactive ? consumeCharacterDeferredCue(Date.now()) : null;
      const reunionLifeCue = (!proactive && returnedAfter > 20 * 60000 && !innerToShare.length && !deferredCue) ? consumePetLifeShareCue(Date.now()) : null;
      const milestone = pendingMilestone();
      if (milestone) {
        markMilestoneCelebrated(milestone.days);
        mintMilestoneKeepsake({
          key: `rel_${milestone.days}d`,
          name: `相识${milestone.label}徽章`,
          note: `相识第 ${milestone.days} 天的共同纪念`,
        });
        console.log(`[关系] 🎉 里程碑：${milestone.label}（相识第 ${milestone.days} 天）`);
      }
      const emotionalContinuityLine = !proactive && personaScope !== "isolated" ? formatEmotionalContinuityForPrompt(Date.now()) : "";
      const runtimeStateText = `【你此刻的背景状态——自然流露在语气和分寸里就好，别直接报给用户听、别动不动报"认识第X天"；刚相处时还客气、相处久了就像老朋友、越来越自在随意】
· 心情底色：${moodLabel()}
· 精神状态：${energyLabel()}
· ${relationshipLabel()}
· ${closenessLabel()}${emotionalContinuityLine ? `\n· ${emotionalContinuityLine}` : ""}${selfAwareLines(Date.now(), proactive ? null : `${userText} ${[...history].reverse().find((m) => m.role === "assistant")?.content ?? ""}`)}${ownerGoalLines()}${proactive ? "" : peopleLines(`${userText} ${[...history].reverse().find((m) => m.role === "assistant")?.content ?? ""} ${chatLookupLine.slice(0, 3000)}`)}`;
      const shadowContext = (() => {
        if (fixedLine || CONTEXT_ROLLOUT_MODE === "legacy") return null;
        try {
          const nowMs = Date.now();
          const state = runtime.state;
          const profileFacts = listFacts();
          const profileCandidates = legacyProfileFactCandidates(profileFacts);
          if (qvec) {
            profileCandidates.forEach((candidate, index) => {
              const fact = profileFacts[index];
              if (fact?.category === "喜好" && profile.includes(fact.content)) candidate.relevance = 0.7;
            });
          }
          const candidates: ContextCandidate[] = [
            ...profileCandidates,
            ...legacyEpisodeCandidates(recalls, recalledLine),
            ...legacyRuleCandidates(recalledRules),
          ];

          const focusAgeMinutes = focus.currentFocus ? (nowMs - focus.focusAt) / 60_000 : Number.POSITIVE_INFINITY;
          if (focus.currentFocus && focusAgeMinutes < 90) {
            candidates.push({
              id: "runtime:focus",
              kind: "focus",
              text: [
                `主人${focusAgeMinutes > 25 || proactive ? "之前在" : "此刻正在"}：${focus.currentFocus}`,
                focus.focusRules ? `规则：${focus.focusRules}` : "",
                focus.currentMode !== "none" ? `持续状态：${continuityModeLabel(focus.currentMode)}` : "",
              ].filter(Boolean).join("\n"),
              source: "runtime_focus",
              relevance: 0.9,
              confidence: 0.85,
              freshness: focusAgeMinutes > 25 || proactive ? "stale" : "fresh",
              temporalScope: "current",
              priority: 90,
              observedAt: focus.focusAt,
            });
          }

          const asksEnvironment = /我.{0,4}(在干嘛|在做什么|忙什么)|屏幕|窗口|电脑/.test(userText);
          if (!proactive && envState.envCategory && nowMs - envState.envUpdatedAt < 2 * 60_000) {
            candidates.push({
              id: "world:desktop-activity",
              kind: "environment",
              text: `桌面活动：${envState.envCategory}${envState.envTitle ? `；窗口：${envState.envTitle}` : ""}`
                + `${screenSeenFor(envState.envTitle) ? `；画面上（机器看图总结，可能看错）：${screenSeenFor(envState.envTitle)}` : ""}。这是背景，不应主动提起。`,
              source: "desktop_activity",
              contextMatch: asksEnvironment ? 1 : 0,
              confidence: 0.75,
              freshness: "fresh",
              temporalScope: "current",
              observedAt: envState.envUpdatedAt,
              priority: 62,
            });
          }
          const heardNow = proactive ? null : heardInput(nowMs);
          if (heardNow) {
            const meetingDone = heardNow.phase === "ended" && heardNow.kind === "meeting";
            candidates.push({
              id: "world:heard-activity",
              kind: "environment",
              text: `从主人电脑里放出来的声音听出来：他${heardNow.label}。`
                + (meetingDone ? "会上整理出来的要点在记忆里（开头标着 [会议·…]），他问起可以照着说，说「我好像听到」，别编没记下的。" : "")
                + "这是背景，他没提就别主动说。",
              source: "heard_activity",
              contextMatch: asksEnvironment || /会|视频|刚才/.test(userText) ? 1 : 0,
              confidence: 0.8,
              freshness: "fresh",
              temporalScope: "current",
              observedAt: heardNow.updatedAt,
              priority: 64,
            });
          }
          if (observedPicks.length) {
            candidates.push({
              id: "memory:observed",
              kind: "graph_evidence",
              text: `${observedBlockHead(askedObs, mentionedPersonNames.length > 0)}\n${observedPicks.map((p) => `· ${formatObserved(p, episodeTimeLabel({ created_at: new Date(p.item.fromMs).toISOString(), happened_at: "", time_note: "" }))}`).join("\n")}`,
              source: "observed_store",
              contextMatch: 1,
              confidence: Math.max(...observedPicks.map((p) => p.item.confidence)),
              freshness: observedPicks.some((p) => p.freshness === "fresh") ? "fresh" : "stale",
              temporalScope: "historical",
              observedAt: Math.max(...observedPicks.map((p) => p.item.fromMs)),
              priority: askedObs.asked || mentionedPersonNames.length ? 74 : 40,
            });
          }
          if (homophoneFixes.length) {
            candidates.push({
              id: "transient:homophone-people",
              kind: "transient",
              text: `【语音同音参考】用户话里语音识别出的${homophoneFixes.map((h) => `「${h.as}」大概率指人物库里的「${h.label}」`).join("、")}。如果下面见闻/聊天/记录里有该人的近期信息，直接结合回答，不必纠正字面错别字。`,
              source: "people_homophone",
              contextMatch: 1,
              confidence: 0.9,
              priority: 72,
            });
          }
          if (correctionNote) candidates.push({
            id: "transient:observed-corrected", kind: "transient", text: correctionNote,
            source: "observed_revise", contextMatch: 1, confidence: 1, priority: 80,
          });
          const proCtx = !proactive && rhythm.lastProactiveContext && nowMs - rhythm.lastProactiveContext.at <= 10 * 60_000
            ? rhythm.lastProactiveContext
            : null;
          if (proCtx) {
            const shortFollowup = userText.trim().length <= 24
              && (classifyCuriousReply(userText) === "pending" || /[？?]|什么|啥|哪|怎么|咋|展开|具体|继续|说说/.test(userText));
            if (shortFollowup) {
              candidates.push({
                id: "transient:proactive-followup",
                kind: "transient",
                text: `【你刚才主动开口的由头】你刚主动对主人说过：「${proCtx.spoken}」${proCtx.topic ? `（当时想聊的具体是：${proCtx.topic}）` : ""}。主人这句是在接着你刚说的话追问，直接把这件事顺着讲清楚；⚠ 绝不要把你自己心里对账用的「（……我心里过一遍……）」那段内部自检当成你刚才说过的话或「翻到的记录」！`,
                source: "proactive_followup",
                required: true,
                relevance: 1,
                confidence: 1,
                freshness: "fresh",
                temporalScope: "current",
                priority: 96,
              });
            }
            rhythm.lastProactiveContext = null;
          }
          const ownerNames = ownerAliases().map((a) => a.alias);
          if (ownerNames.length && (observedPicks.length || recalls.some((e) => e.kind === "他的事"))) {
            candidates.push({
              id: "transient:owner-aliases",
              kind: "transient",
              text: `会议转写和见闻里，这些称呼指的就是主人本人（正在跟你聊天的他）：${ownerNames.join("、")}。看到它们就是在说他。`,
              source: "owner_aliases",
              contextMatch: 1,
              confidence: 1,
              priority: 55,
            });
          }
          const recentAct = proactive ? null : recentActivityCandidate(recentActivityContextLine(nowMs), userText, asksEnvironment);
          if (recentAct) candidates.push(recentAct);
          const screenLine = proactive ? "" : screenTimeContextLine();
          if (screenLine) candidates.push({
            id: "world:screen-time",
            kind: "world_state",
            text: `最近屏幕时间统计：${screenLine}。只在用户问起时使用，不主动汇报精确数字。`,
            source: "screen_time",
            contextMatch: screenTimeContextMatch(userText),
            confidence: 0.9,
            temporalScope: "historical",
            priority: 58,
          });
          const trail = proactive ? "" : trailContextLine(routineSpots());
          if (trail) candidates.push({
            id: "world:where-trail",
            kind: "world_state",
            text: `他最近待过的地方（手机定位，不一定准）：${trail}。只当背景：他问到或者事情跟位置有关才用；别主动提他在哪，别说成是他告诉你的。`,
            source: "where_trail",
            contextMatch: /哪|附近|周围|路上|到了|回去|回家|出门|多远|堵|天气|吃什么|健身/.test(userText) ? 1 : 0.4,
            confidence: 0.6,
            temporalScope: "current",
            priority: 45,
          });
          const ownerDayLine = proactive ? "" : ownerDayChatContext(nowMs);
          if (ownerDayLine) candidates.push({
            id: "world:owner-day-state",
            kind: "world_state",
            text: ownerDayLine,
            source: "owner_day_state",
            contextMatch: ownerDayContextMatch(userText),
            confidence: 0.8,
            freshness: "fresh",
            temporalScope: "current",
            priority: 62,
          });
          const watchHealthLine = proactive ? "" : healthContextLine(nowMs, userText);
          if (watchHealthLine) candidates.push({
            id: "world:watch-health",
            kind: "world_state",
            text: `主人手表的实时体征与穿戴状态（${watchHealthLine}）。只当背景心里有数，绝不主动报精确数字或显得在监控；只有在主人问起心率/压力/睡眠/体温/血氧/手表电量，或聊到累、熬夜、紧张、久坐、不舒服时，才自然轻提一句；绝不下医疗诊断。`,
            source: "watch_health",
            contextMatch: /心率|心跳|脉搏|hrv|压力|紧张|累|困|睡|熬夜|体温|发烧|血氧|手表|电量|久坐|身体|状态|健康|头晕|难受/i.test(userText) ? 1 : 0.45,
            confidence: 0.85,
            freshness: "fresh",
            temporalScope: "current",
            priority: 56,
          });
          const freshVoiceEmo = !proactive && !speakerTag && voice.lastVoiceEmotion && nowMs - voice.lastVoiceEmotion.atMs <= 90_000
            ? { ...voice.lastVoiceEmotion, ageMs: nowMs - voice.lastVoiceEmotion.atMs }
            : null;
          if (freshVoiceEmo && freshVoiceEmo.code !== "neutral") {
            candidates.push({
              id: "transient:voice-ser",
              kind: "transient",
              text: `【刚才那句话的语调底色】从语音语调里听出他此刻语气偏「${freshVoiceEmo.label}」（声学估计可能不准，仅供参考）。自然顺着这个情绪分寸回应就好，绝不要点破「我检测到你语音情绪是某某」。`,
              source: "voice_ser",
              contextMatch: 1,
              confidence: 0.72,
              freshness: "fresh",
              temporalScope: "current",
              priority: 76,
            });
          }
          const appHour = appParts(nowMs).hour;
          const empathyC = maybeBuildEmpathyCue({
            userText,
            voiceEmotion: freshVoiceEmo,
            hourOfDay: appHour,
            healthLine: watchHealthLine,
            ownerDayLine,
            proactive,
            isOwner: !speakerTag,
          }, nowMs);
          if (empathyC.triggered && empathyC.promptHint) {
            console.log(`[关怀·惊喜C] 轻柔触发（score=${empathyC.score.toFixed(1)}，线索：${empathyC.reasons.join("、")}）`);
            candidates.push({
              id: `transient:empathy-c:${nowMs}`,
              kind: "transient",
              text: empathyC.promptHint,
              source: "empathy_c",
              contextMatch: 1,
              confidence: 0.85,
              freshness: "fresh",
              temporalScope: "current",
              priority: 86,
            });
          }
          if (!proactive && !speakerTag && userText.trim().length >= 3) {
            handleOwnerCircleMemeTeach(userText, nowMs);
          }
          const memeCtx = proactive ? null : buildChatMemeContext(userText, qvec, nowMs);
          memeAskTerm = memeCtx?.askCandidateTerm ?? "";
          if (memeCtx?.text) candidates.push({
            id: "transient:meme-hints",
            kind: "transient",
            text: memeCtx.text,
            source: "meme_kb",
            contextMatch: memeCtx.heardCount > 0 || memeCtx.askedMeaning ? 1 : 0.65,
            confidence: 0.85,
            freshness: "fresh",
            temporalScope: "current",
            priority: memeCtx.askedMeaning ? 78 : 60,
          });
          if (!proactive && !privacyBlocked && userText.trim().length >= 2) {
            observeCircleSpeech([{ text: userText, self: !speakerTag, channel: "pet_chat" }], null, "pet_chat");
            if (!speakerTag && userText.trim().length >= 4) {
              observeHumanChatTone([userText], "pet_chat");
            }
          }
          const visionLine = proactive ? "" : visionContextLine();
          if (visionLine) candidates.push({
            id: "world:submitted-vision",
            kind: "world_state",
            text: `${visionLine}。直接可见和不确定内容必须严格区分。`,
            source: "submitted_vision",
            contextMatch: /图|画面|屏幕|看到|看见|照片/.test(userText) ? 1 : 0,
            confidence: 0.75,
            freshness: "fresh",
            temporalScope: "current",
            priority: 68,
          });
          const ambientCamLine = proactive ? "" : ambientCameraContextLine(nowMs);
          if (ambientCamLine) candidates.push({
            id: "world:ambient-camera",
            kind: "world_state",
            text: `${ambientCamLine}。主人问起刚才镜头前展示的东西或画面时可直接接话；与当前话题无关时不要硬提。`,
            source: "camera_ambient",
            contextMatch: /刚才|刚给|手里|这个|镜头|看到|看见|看一眼|PPT|黑板/.test(userText) ? 1 : 0,
            confidence: 0.75,
            freshness: "fresh",
            temporalScope: "current",
            priority: 64,
          });
          const timelineLine = proactive ? "" : timelineContextLine(nowMs, userText);
          if (timelineLine) candidates.push({
            id: "world:activity-timeline",
            kind: "world_state",
            text: `${timelineLine}。只是心里有数，像熟人一样顺口接话，绝不要像监控查岗一样主动背时间点或流水账。`,
            source: "activity_timeline",
            contextMatch: 1,
            confidence: 0.85,
            freshness: "fresh",
            temporalScope: "current",
            priority: 72,
          });
          const whereBlock = proactive ? "" : privacyOn() ? privateWhereBlock(userText) : whereaboutsBlock(userText, currentWhere(), Date.now(), userText);
          if (whereBlock) candidates.push({
            id: "world:whereabouts",
            kind: "world_state",
            text: whereBlock,
            source: "where_now",
            contextMatch: 1,
            confidence: 0.9,
            freshness: "fresh",
            temporalScope: "current",
            priority: 70,
          });
          const phoneLine = proactive ? "" : phoneShotsLine(userText);
          if (phoneLine) candidates.push({
            id: "transient:phone-items",
            kind: "retrieved_record",
            text: phoneLine,
            source: "phone",
            required: true,
            relevance: 1,
            confidence: 0.8,
            freshness: "fresh",
            temporalScope: "current",
            priority: 98,
          });
          const sessionLine = proactive || phoneLine ? "" : sessionContextLine(userText);
          if (sessionLine) candidates.push({
            id: "transient:session",
            kind: "retrieved_record",
            text: sessionLine,
            source: "session_notes",
            required: true,
            relevance: 1,
            confidence: 0.7,
            freshness: "fresh",
            temporalScope: "current",
            priority: 97,
          });
          const heardLine = proactive || phoneLine || sessionLine ? "" : phoneHeardLine(userText);
          if (heardLine) candidates.push({
            id: "transient:phone-heard",
            kind: "retrieved_record",
            text: heardLine,
            source: "phone_mic",
            required: true,
            relevance: 1,
            confidence: 0.6,
            freshness: "fresh",
            temporalScope: "current",
            priority: 97,
          });
          if (watchLine) candidates.push({
            id: "transient:watch",
            kind: "retrieved_record",
            text: watchLine,
            source: "watch",
            required: true,
            relevance: 1,
            confidence: 1,
            freshness: "fresh",
            temporalScope: "current",
            priority: 96,
          });
          if (ranaLine) candidates.push({
            id: "transient:rana",
            kind: "retrieved_record",
            text: ranaLine,
            source: "rana",
            required: true,
            relevance: 1,
            confidence: 0.9,
            freshness: "fresh",
            temporalScope: "current",
            priority: 95,
          });
          else if (!proactive && !privacyBlocked) {
            const ranaKb = buildRanaKnowledgeContext(userText, qvec);
            if (ranaKb.text) candidates.push({
              id: "transient:rana-knowledge",
              kind: "memory_fact",
              text: ranaKb.text,
              source: "rana_knowledge",
              relevance: Math.min(1, ranaKb.topScore),
              contextMatch: 0.9,
              confidence: 0.85,
              freshness: "fresh",
              temporalScope: "timeless",
              priority: 66,
            });
          }
          if (!proactive && !privacyBlocked && mayTriggerWork({ learnOwner, speakerTag })) {
            recordItemsFromUserPlacement({ said: userText });
            const itemLoc = queryItemLocationContext(userText);
            if (itemLoc.text) candidates.push({
              id: "transient:item-location",
              kind: "retrieved_record",
              text: itemLoc.text,
              source: "item_location_memory",
              required: true,
              relevance: 1,
              contextMatch: 0.98,
              confidence: 0.94,
              freshness: "fresh",
              temporalScope: "current",
              priority: 93,
            });
            const wishlistLine = queryLifeWishlistContext(userText);
            if (wishlistLine) candidates.push({
              id: "transient:life-wishlist",
              kind: "retrieved_record",
              text: wishlistLine,
              source: "life_wishlist",
              required: true,
              relevance: 1,
              contextMatch: 0.95,
              confidence: 0.94,
              freshness: "fresh",
              temporalScope: "current",
              priority: 91,
            });
            const financeLine = queryFinanceLogisticsContext(userText);
            if (financeLine) candidates.push({
              id: "transient:finance-logistics",
              kind: "retrieved_record",
              text: financeLine,
              source: "finance_logistics_digest",
              required: true,
              relevance: 1,
              contextMatch: 0.96,
              confidence: 0.94,
              freshness: "fresh",
              temporalScope: "current",
              priority: 92,
            });
            const preMeetLine = queryPreMeetContext(userText);
            if (preMeetLine) candidates.push({
              id: "transient:pre-meet-brief",
              kind: "retrieved_record",
              text: preMeetLine,
              source: "pre_meet_brief",
              required: true,
              relevance: 1,
              contextMatch: 0.97,
              confidence: 0.94,
              freshness: "fresh",
              temporalScope: "current",
              priority: 93,
            });
            const leaveHomeLine = queryLeaveHomeContext(userText);
            if (leaveHomeLine) {
              candidates.push({
                id: "transient:leave-home-check",
                kind: "retrieved_record",
                text: leaveHomeLine,
                source: "leave_home_check",
                required: true,
                relevance: 1,
                contextMatch: 0.97,
                confidence: 0.95,
                freshness: "fresh",
                temporalScope: "current",
                priority: 93,
              });
              try {
                const cl = buildLeaveHomeChecklist();
                if (!cl.privacyMasked) {
                  broadcast({
                    type: "idle_thought",
                    payload: {
                      text: cl.headline,
                      emotion: "happy",
                      rich: buildLeaveHomeRichBubble(cl, getCachedWeather()),
                    },
                  });
                }
              } catch {  }
            }
            const revCmd = parseMobileRevisionCommand(userText);
            if (revCmd) {
              const revDevice: "phone" | "watch" | "pc" = talkToPhone()
                ? (String(ident.runtimeIdentity.deviceId || "").toLowerCase().includes("watch") ? "watch" : "phone")
                : "pc";
              const revRes = addContinuityRevisionNote({ instruction: revCmd.instruction, fromDevice: revDevice });
              if (revRes.ok && revRes.card) {
                candidates.push({
                  id: "transient:continuity-revision",
                  kind: "retrieved_record",
                  text: `【跨端任务接力已记录批注】已把你的改稿要求「${revCmd.instruction}」记到任务「${revRes.card.title}」接力卡上，可在控制台任务/接力面板一键续改或放行。`,
                  source: "work_continuity",
                  required: true,
                  relevance: 1,
                  contextMatch: 0.98,
                  confidence: 0.98,
                  freshness: "fresh",
                  temporalScope: "current",
                  priority: 94,
                });
              }
            }
          }
          const styleHint = buildCompanionStylePrompt({
            nowMs,
            inMeetingOrClass: inMeetingNow(),
            activeAppCategory: envState.envCategory,
          });
          if (styleHint) candidates.push({
            id: "world:companion-style",
            kind: "world_state",
            text: styleHint,
            source: "companion_style",
            contextMatch: 0.85,
            confidence: 0.95,
            freshness: "fresh",
            temporalScope: "current",
            priority: 82,
          });
          if (!privacyBlocked) {
            const rhythmHint = energyRhythmPromptHint(buildEnergyRhythmProfile({ nowMs }));
            if (rhythmHint) candidates.push({
              id: "world:energy-rhythm",
              kind: "world_state",
              text: rhythmHint,
              source: "energy_rhythm",
              contextMatch: 0.45,
              confidence: 0.85,
              freshness: "fresh",
              temporalScope: "current",
              priority: 50,
            });
          }
          if (filesLine) candidates.push({
            id: "transient:file-index",
            kind: "retrieved_record",
            text: filesLine,
            source: "file_index",
            required: true,
            relevance: 1,
            confidence: 0.9,
            freshness: "fresh",
            temporalScope: "current",
            priority: 95,
          });
          if (chatCardLine) candidates.push({
            id: "transient:chat-card",
            kind: "retrieved_record",
            text: chatCardLine,
            source: "chat_card",
            required: true,
            relevance: 1,
            confidence: 0.9,
            freshness: "fresh",
            temporalScope: "current",
            priority: 95,
          });
          if (chatLookupLine) candidates.push({
            id: "transient:wechat-lookup",
            kind: "retrieved_record",
            text: chatLookupLine,
            source: "wechat_lookup",
            required: true,
            relevance: 1,
            confidence: 1,
            freshness: "fresh",
            temporalScope: "current",
            priority: 96,
          });
          if (innerToShare.length) candidates.push({
            id: `transient:inner:${rhythm.lastInnerSharedAt}`,
            kind: "transient",
            text: `主人离开期间的内在念头，若自然可选一条分享：\n${innerToShare.map((item) => `· ${item.content}`).join("\n")}`,
            source: "inner_life",
            relevance: 0.5,
            temporalScope: "historical",
            priority: 55,
          });
          if (deferredCue) candidates.push({
            id: `transient:deferred:${nowMs}`,
            kind: "transient",
            text: deferredCue,
            source: "expression_queue",
            relevance: 0.58,
            temporalScope: "current",
            priority: 58,
          });
          if (reunionLifeCue) candidates.push({
            id: `transient:petlife:${nowMs}`,
            kind: "transient",
            text: `主人离开一阵回来了，若自然可顺嘴提一句刚才的小日子：${reunionLifeCue}`,
            source: "pet_life",
            relevance: 0.48,
            temporalScope: "current",
            priority: 52,
          });
          const activePersonaCard = getActivePersonaCard();
          if (!proactive) {
            const instantAlignment = buildInstantPersonaAlignmentBlock({
              card: activePersonaCard,
              styleSamples: pickStyleSamples(2),
              recentTurnCount: Math.max(0, runtime.history.length - 1),
              idleGapMs: returnedAfter,
            });
            if (instantAlignment) {
              candidates.push({
                id: "persona:instant-alignment",
                kind: "explicit_constraint",
                text: instantAlignment,
                source: "persona_tone",
                required: true,
                confidence: 1,
                priority: 94,
              });
            }
          }
          if (inferPersonaRealm(activePersonaCard) === "shared_reality") {
            warmRealityBriefInBackground(activePersonaCard);
            const realityBrief = getCachedRealityBrief(activePersonaCard);
            if (realityBrief) {
              candidates.push({
                id: `transient:reality-grounding:${realityBrief.dayKey}`,
                kind: "explicit_constraint",
                text: formatRealityBriefForPrompt(realityBrief, nowMs),
                source: "reality_grounding",
                required: true,
                confidence: 1,
                priority: 96,
              });
            }
          }
          if (milestone) candidates.push({
            id: `transient:milestone:${milestone.days}`,
            kind: "transient",
            text: `今天是${milestone.label}，只自然轻提一次。`,
            source: "relationship_milestone",
            confidence: 1,
            priority: 92,
          });
          if (!proactive && !privacyOn() && (voice.groupMode || speakerTag)) {
            const roomLine = formatRoomPeopleContext(
              buildRoomParticipants(voice.guests, voice.strangers),
              getPersonEncounterSummary,
              nowMs,
              {
                lookupProfileCard: getPersonProfileCard,
                lookupRecentMemories: recentNonOwnerEpisodesForPerson,
              },
            );
            if (roomLine) candidates.push({
              id: "transient:room-people",
              kind: "explicit_constraint",
              text: roomLine,
              source: "room_people",
              required: true,
              confidence: 1,
              priority: 105,
            });
          }
          if (runtime.memSummary) candidates.push({
            id: "conversation:summary",
            kind: "conversation_summary",
            text: runtime.memSummary,
            source: "conversation_summary",
            confidence: 0.7,
            temporalScope: "historical",
            priority: 64,
          });
          if (blockedLocalOnlyCount > 0) candidates.push({
            id: "transient:local-only-withheld",
            kind: "explicit_constraint",
            text: `【仅本机记录提醒】有 ${blockedLocalOnlyCount} 条标记为「仅本机（localOnly）」的记录（如私密/工作便签或截图）因安全规则不能发给云端模型，你看不到它们的正文。如实告诉主人可以在手机便签或控制台本地查看，绝不要猜测或编造其中内容。`,
            source: "local_only_gate",
            required: true,
            confidence: 1,
            priority: 102,
          });
          if (searchBlock) candidates.push({
            id: "transient:web-search",
            kind: "external_search",
            text: searchBlock,
            source: "web_search",
            relevance: 1,
            confidence: 0.8,
            priority: 95,
          });
          candidates.push({
            id: "runtime:capabilities",
            kind: "profile_core",
            text: capabilityLine(),
            source: "tools",
            required: true,
            confidence: 1,
            priority: 108,
          });
          if (proactiveWorkGag) candidates.push({
            id: "transient:proactive-gag",
            kind: "explicit_constraint",
            text: proactiveWorkGag,
            source: "work_runtime",
            required: true,
            confidence: 1,
            priority: 120,
          });
          if (ledgerNote) candidates.push({
            id: "transient:work-ledger",
            kind: "work_result",
            text: ledgerNote,
            source: "work_runtime",
            confidence: 1,
            priority: 96,
          });
          if (runningNote) candidates.push({
            id: "transient:work-running",
            kind: "work_running",
            text: runningNote,
            source: "work_runtime",
            confidence: 1,
            priority: 97,
          });
          try {
            candidates.push({
              id: "transient:todo-ledger",
              kind: "todo_ledger",
              text: todoLedgerText(openTodos(), todoEcho.last, nowMs, Date.parse, recentlyClosedTodos(2 * 3600_000, 3, nowMs)),
              source: "todo_ledger",
              confidence: 1,
              required: true,
              priority: 96,
            });
          } catch {  }
          if (imageNote) candidates.push({
            id: "transient:given-image",
            kind: "given_by_user",
            text: imageNote,
            source: "work_runtime",
            confidence: 1,
            priority: 99,
          });
          if (scheduleNote) candidates.push({
            id: "transient:schedule",
            kind: scheduleRes ? "work_result" : "retrieved_record",
            text: scheduleNote,
            source: "schedule",
            required: true,
            relevance: 1,
            contextMatch: 1,
            freshness: "fresh",
            temporalScope: "current",
            confidence: 1,
            priority: 99,
          });
          if (workNote) candidates.push({
            id: "transient:work-current",
            kind: "work_result",
            text: workNote,
            source: "work_runtime",
            required: true,
            confidence: 1,
            priority: 98,
          });
          else if (lastWork.recentWorkNote && nowMs - lastWork.recentWorkAt < 30 * 60_000) candidates.push({
            id: "transient:work-recent",
            kind: "work_result",
            text: `最近完成的工作：${lastWork.recentWorkNote}。仅在用户追问结果或进展时使用。`,
            source: "work_runtime",
            contextMatch: /结果|进展|刚才|刚刚|那个/.test(userText) ? 1 : 0,
            confidence: 0.8,
            priority: 60,
          });
          try {
            if (!proactive) {
              candidates.push(...buildUnifiedContextCandidates(readUnifiedContext(nowMs, { includeTimeline: false, includeObserved: false }), userText));
            }
          } catch {  }
          if (repeatNote) candidates.push({
            id: "transient:repeat-signal",
            kind: "transient",
            text: repeatNote,
            source: "conversation_signal",
            confidence: 0.9,
            priority: 85,
          });
          candidates.push(
            {
              id: "runtime:current-time",
              kind: "current_time",
              text: `现在是${getAppTimeZone() === "Asia/Shanghai" ? "北京时间" : `当地时间（${getAppTimeZone()}）`} ${nowString()}。`,
              source: "system_clock",
              confidence: 1,
              priority: 90,
              required: true,
            },
            {
              id: "conversation:anchor",
              kind: "conversation_anchor",
              text: "优先回应当前对话；背景信息不得盖过用户刚说的话。",
              source: "context_policy",
              confidence: 1,
              priority: 100,
              required: true,
            },
          );

          return assembleConversationContext({
            identity: ident.runtimeIdentity,
            userMessage: userText,
            mode: proactive ? "proactive" : "conversation",
            persona: buildSystemPrompt(chat.currentName),
            runtimeState: state,
            runtimeStateText,
            recentConversation: runtime.history.slice(1),
            candidates,
          });
        } catch (error) {
          console.error("[上下文·暗运行] 组装失败，已忽略：", error);
          return null;
        }
      })();
      const assembledMessages = shadowContext ? formatConversationContext(shadowContext) : null;
      const buildLegacyMessages = (): ChatMessage[] => [
        { role: "system", content: buildSystemPrompt(chat.currentName) },
        { role: "system", content: runtimeStateText },
        ...(milestone ? [{ role: "system", content: `【今天是你们的小纪念日：${milestone.label}（相识第 ${milestone.days} 天）】找个自然的时机，用你自己的方式、轻轻暖暖地提一句这个小纪念就好——别太隆重、别像念稿、别铺张排比，像朋友想起"欸今天是我们认识满一周诶"那样随口一提；提过一次就够，别反复念。` } as ChatMessage] : []),
        ...(() => {
          if (!focus.currentFocus) return [];
          const ageMin = (Date.now() - focus.focusAt) / 60000;
          if (ageMin >= 90) return [];
          const stale = proactive || ageMin > 25;
          const modeLine = focus.currentMode !== "none" ? `\n【当前持续状态姿态：${continuityModeLabel(focus.currentMode)}】${continuityModeInstruction(focus.currentMode)}${stale ? " 但这条姿态已经有些弱化，先试探确认，不要硬当成仍在进行。" : ""}` : "";
          const content = stale
            ? `【主人${ageMin >= 60 ? "之前" : "刚才"}在：${focus.currentFocus}】——但已经约 ${Math.round(ageMin)} 分钟没动静了，这件事【很可能已经结束、或他已经走开】。别张口就当成"正在进行时"、别假设还在继续；要提就用过去式或试探着问（如"那件事忙完了吗"）。${focus.focusRules ? `（若真还没结束，这件事的规则：${focus.focusRules}）` : ""}${modeLine}`
            : `【主人此刻正在：${focus.currentFocus}】${focus.focusRules ? `\n【这件事的规则/设定（你已经知道的，务必记住并遵守，别再弄错）：${focus.focusRules}】` : ""}${modeLine}\n相关进展、对象、阶段和细节都以此为准，别跟丢、别串到别的事上、别违反上面的规则；主人这句若跟它有关就顺着接。`;
          return [{ role: "system", content } as ChatMessage];
        })(),
        ...(!proactive && envState.envCategory && Date.now() - envState.envUpdatedAt < 2 * 60000
          ? [{ role: "system", content: `（背景·你隐约知道主人此刻大概在【${envState.envCategory}${envState.envTitle ? `，具体像是「${envState.envTitle}」` : ""}】——这只是让你【心里有数】，【不是话题、更不是要你提的事】。【要紧·知道≠随便说】：正常聊天就正常聊，别没头没脑冒一句"你在${envState.envCategory}吧"、别把话题往这上面引、${envState.envTitle ? "更别把那个窗口标题抖出来、显得你在盯着监视他；" : ""}只有当主人这句话【本来就跟这件事相关】(比如他直接问"我在忙啥"、或主动聊到他正做的这件事)时，才自然顺一句；其余一律当没这条、专心接他的话。${ENV_FACT_BOUNDARY}）` } as ChatMessage]
          : []),
        ...(() => {
          if (proactive) return [];
          const line = screenTimeContextLine();
          return line ? [{ role: "system", content: `（背景·主人最近的屏幕时间（真实统计）：${line}。只是心里有数，别主动汇报、别报精确数字；主人问起或聊到相关时才自然带出。）` } as ChatMessage] : [];
        })(),
        ...(() => {
          if (proactive) return [];
          const line = healthContextLine(Date.now(), userText);
          return line ? [{ role: "system", content: `（背景·主人手表的实时体征与穿戴状态：${line}。只是心里有数，别主动报数字或显得在监控；只有在主人问起身体/心率/压力/睡眠/电量，或聊到累、熬夜、紧张、久坐、不舒服时才自然轻提一句；绝不下医疗诊断。）` } as ChatMessage] : [];
        })(),
        ...(() => {
          if (proactive) return [];
          const line = timelineContextLine(Date.now(), userText);
          return line ? [{ role: "system", content: `（背景·${line}。只是心里有数，像熟人一样顺口接话，绝不要像监控查岗一样主动背时间点或流水账。）` } as ChatMessage] : [];
        })(),
        ...(() => {
          if (proactive) return [];
          const out: ChatMessage[] = [];
          const line = visionContextLine();
          if (line) out.push({ role: "system", content: `（背景·你刚刚看过主人主动提交的画面：${line}。只有“直接可见”的内容能当事实；“仍不确定”的内容要承认拿不准或向主人确认。画面只是当前对话的短期背景，不要声称已经把它永久记住。主人当前这句话与画面无关时，不要硬提画面。）` });
          const amb = ambientCameraContextLine();
          if (amb) out.push({ role: "system", content: `（${amb}。主人问起刚才给镜头看的物品或内容时可直接接话；无关时不要硬提。）` });
          return out;
        })(),
        ...(innerToShare.length ? [{ role: "system", content: `（你刚才独处时冒出过这些念头——主人隔了一阵才回来，若自然，可以挑【一个】随口聊一句，直接把具体内容带出来；不顺口就先收着，挑一个说就够；别用括号写动作，也别说「在赛博空间/数据流里」这类词）：\n${innerToShare.map((m) => "· " + m.content).join("\n")}` } as ChatMessage] : []),
        ...(deferredCue ? [{ role: "system", content: `（${deferredCue}）` } as ChatMessage] : []),
        ...(reunionLifeCue ? [{ role: "system", content: `（主人刚回来，若聊得顺手可自然带一句你刚才的小日子，不顺口就别硬塞：${reunionLifeCue}）` } as ChatMessage] : []),
        ...(profile ? [{ role: "system", content: `关于主人的背景（你心里有数的底子——像熟人一样，平时聊天用不上就放着，等聊到相关的，自然带上一条就好，就像你本来就了解他）：\n${profile}\n（这些是【过去某时记下的】，有的带了具体日期：带时间的【人生阶段】(毕业/读研/换工作之类)是会往前走的——对照现在的日期，别把"当时"当成"现在还停在那"(如"6月毕业"到现在多半已经过去、可能已入学)。你也可以像熟人那样把它们做【合理的常识串联】：比如"毕业了、又在读研"，按直觉多半就是本科升的硕士——【允许你这样自然地推测、并据此说话】，当作"八成是这样"的判断用着就好，不必死板地非追问"是本科吗"；万一猜错了，主人会纠正你，你改过来即可，别当成铁板钉钉的事实硬认。）` } as ChatMessage] : []),
        ...(recalledRuleText ? [{ role: "system", content: `可能相关的已存规则（来自主人之前说明或纠正过的玩法/赛制/人际相处/协作约定/沟通边界/场景处理原则）。这些规则只是候选：不要硬套，也不要在未确认时当成新对象的事实规则。若当前对象和候选规则看起来相似，先用自然方式向主人确认；确认方式要按当前领域变化，可以直接问“是不是和X那套一样”，也可以抽出关键条款问“判定方式/胜负条件/边界处理/协作流程/沟通尺度是不是也这样”。即使主人说“和X一样/按X那套”，也先复述关键规则或问一句确认；只有主人明确确认后，后续才把它迁移成当前新对象的规则。例子只用于启发，别把规则库局限在游戏或某一种人际关系上。注意：进入报比分/游戏陪伴/提醒等状态后该如何持续执行，属于状态锚点或运行策略，不属于规则库。规则库：\n${recalledRuleText}` } as ChatMessage] : []),
        ...(recallText ? [{ role: "system", content: `可能相关的往事（聊到对得上的，可以像老朋友那样用【回忆的语气】自然提一句"还记得…吗"，贴合就提、不贴合就先放着）。`
          + `⚠【出身要分清】没标记的是**你和主人真的一起经历过的**，可以说"还记得吗"；`
          + `标了【你自己独处时的事】的，是你一个人待着时冒出来的念头，**主人当时不在场、根本不知道这回事**——`
          + `那种只能当你自己的心事，**绝不许说成"我们那次…"、也别问他"你还记得吗"**（他记不得，因为他没经历过）。`
          + `⏱【双时间戳·必看：每条开头方括号是它【真正发生的时间】，而【现在是 ${nowString()}】——拿这两个时间一对照就知道隔了多久】。【关键：这些都是【过去】发生的事，要用【过去式/追忆口吻】说，别当成正在发生；现在情况可能已变(对手换了/比分变了/计划改了)——一切以【当前对话】为准，旧往事里的具体细节(谁打谁、几比几)别当成现在。】若某条内容里出现"今天/明天/昨天"等词，那是当时记录的说法、指的是那条往事发生当天，不是现在，别误当成此刻。末尾"（当时你：…）"是你自己当时的表态/承诺/推荐——心里记着、到点了自然兑现或跟进（如"我上次说帮你查的…"），自然流露就好：\n${recallText}` } as ChatMessage] : []),
        ...(runtime.memSummary ? [{ role: "system", content: `（你和用户之前聊过的事，供参考：${runtime.memSummary}）` } as ChatMessage] : []),
        ...(searchBlock ? [{ role: "system", content: `你刚联网查到的资料（可能有用，也可能没搜对）。怎么用：
① 若资料【确实答到了】用户的问题，就以资料为准（它通常比你记忆新/准），自然说句"我查了下…"，可提下来源。
　 ★ 来源那行带着链接。主人想核对时，把链接原样给他——**别改写、别只说站点名**，那样他没法验。
② 若资料【跟问题对不上/是无关内容/没答到】，就【别用它硬凑】——可以凭你已有的知识谨慎回答，或老实说"我不太确定"。
③ 别因为"资料里没有"就断定"没有/没发生/没打过"——【搜不到≠不存在】；这种情况就说"我没查到确切的"，绝不下否定结论。
④ 【最重要·谁说了算】若资料跟【用户亲口告诉过你的】对不上(比如他说过"甲队赢了"，资料却是旧的/没结果)——【以用户说的为准】，别拿搜来的旧资料去推翻他亲口说的结论；可以说"嗯你说的，我之前查的还是旧消息"。
资料：\n${searchBlock}` } as ChatMessage] : []),
        { role: "system", content: capabilityLine() } as ChatMessage,
        ...(proactiveWorkGag ? [{ role: "system", content: proactiveWorkGag } as ChatMessage] : []),
        ...(ledgerNote ? [{ role: "system", content: ledgerNote } as ChatMessage] : []),
        ...(runningNote ? [{ role: "system", content: runningNote } as ChatMessage] : []),
        ...(imageNote ? [{ role: "system", content: imageNote } as ChatMessage] : []),
        ...(workNote ? [{ role: "system", content: workNote } as ChatMessage] : []),
        ...(!workNote && lastWork.recentWorkNote && Date.now() - lastWork.recentWorkAt < 30 * 60000
          ? [{ role: "system", content: `（背景·你最近替主人干过的活：${lastWork.recentWorkNote}。主人问起结果/进展时按这个说；他没问就不用主动提。）` } as ChatMessage]
          : []),
        { role: "system", content: `参考信息：现在是${getAppTimeZone() === "Asia/Shanghai" ? "北京时间" : `当地时间（${getAppTimeZone()}）`} ${nowString()}。用户问到日期/星期/几点时，按这个回答。` },
        ...(repeatNote ? [{ role: "system", content: repeatNote } as ChatMessage] : []),
        { role: "system", content: `——以下是你和主人【此刻正在进行的对话】，这是最要紧的：你的回应首先要贴着它、接住主人刚说的话；上面那些是背景资料，别让它们盖过当下这段你来我往。\n你也像真人一样留意对话的节奏：话题自然过渡就顺着聊、别大惊小怪；但若主人【突然从一件事跳到完全不相干的另一件事】，你可以自然地反应一下（如"诶怎么突然说这个""刚不还在聊X嘛"），不必假装无缝衔接——注意是【只有明显跳脱】才点一下，不是每次换话题都要。\nPhase3.6 接住反馈：主人对你说的/推荐的东西表示【否定·嫌弃·差评】时（如"这个不好""是屎""没意思""不准"），那是他在【给你反馈】，不是耍你、为难你或故意逗你——好好接住：可以澄清/辩两句、换个建议、或自嘲一下，别误读成"他在逗我"而答非所问。` },
        ...history.slice(1),
      ];
      const needLegacy = !fixedLine && (CONTEXT_ROLLOUT_MODE !== "active" || !assembledMessages);
      const legacyMessages = needLegacy ? buildLegacyMessages() : [];
      if (shadowContext && assembledMessages && CONTEXT_ROLLOUT_MODE === "shadow") {
        try {
          logContextDarkLaunch(shadowContext, legacyMessages, assembledMessages);
        } catch (error) {
          console.error("[上下文·暗运行] 比较失败，已忽略：", error);
        }
      }
      const contextSelection = selectConversationMessages(
        CONTEXT_ROLLOUT_MODE,
        legacyMessages,
        assembledMessages,
      );
      const messages: ChatMessage[] = contextSelection.messages.map((m, idx, arr) => {
        if (m.role === "system") return { ...m, content: neutralizeMasterWordForLLM(m.content) };
        if (proactive && m.role === "user" && idx === arr.length - 1) {
          return { ...m, content: neutralizeMasterWordForLLM(m.content) };
        }
        return m;
      });
      if (localActionNote && !fixedLine) {
        const directive: ChatMessage = {
          role: "system",
          content: neutralizeMasterWordForLLM(`【本轮刚执行的本地系统结果·最高优先级】系统刚刚已经替你完成以下本地操作/扫描，必须严格按此真实结果回复用户（如果前面历史对话里你说过「连不上/够不着/办不到」，那是旧状态，立刻改口并按本轮最新结果回复）：\n${localActionNote}`),
        };
        const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");
        if (lastUserIdx >= 0) messages.splice(lastUserIdx, 0, directive);
        else messages.push(directive);
      }
      console.log(`[上下文] 本轮输入来源：${contextSelection.source}`);
      if (innerToShare.length) rhythm.lastInnerSharedAt = Date.now();
      if (fixedLine) {
        if (fillerHandle) { fillerHandle.cancel(); fillerHandle = null; }
        console.log(`[快车道] 零召回直出（${Date.now() - requestStartedAt}ms）：${fixedLine}`);
      } else {
        const sys = messages.filter((m) => m.role === "system");
        const convo = messages.filter((m) => m.role !== "system");
        const sumChars = (arr: ChatMessage[]) => arr.reduce((n, m) => n + m.content.length, 0);
        const sysChars = sumChars(sys), convoChars = sumChars(convo);
        const brief = messages
          .map((m, i) => `    #${i} [${m.role === "user" ? "用户" : m.role === "assistant" ? "回复" : "设定"}·${m.content.length}字] ${m.content.slice(0, 16).replace(/\n/g, " ")}…`)
          .join("\n");
        console.log(`[上下文] 共 ${messages.length} 条(设定 ${sys.length} / 对话 ${convo.length})｜设定 ${sysChars}字 + 对话 ${convoChars}字 ≈ 总 ${sysChars + convoChars}字\n${brief}`);
      }
      const stream = fixedLine ? oneLineStream(fixedLine) : await dchat({
        model: CHAT_MODEL, messages, stream: true,
        temperature: 0.7,
        stream_options: { include_usage: true },
      });
      if (gate && !(await gate)) {
        console.log("[耳朵·一直听] 门卫并行判定：跳过无意义：", userText);
        history.pop();
        send(socket, { type: "listen_skipped" });
        if (myGen === chat.genId) chat.replying = false;
        return;
      }
      let full = "", pending = "", voiced = false, firstClauseSent = false, replyEmotion = "";
      let streamUsage: StreamUsageAcc | null = null;
      const useSovitsStreaming = chat.clientCanStream && sovitsStreamMode() > 0;
      try {
        for await (const part of stream) {
          if (part.usage) {
            streamUsage = mergeStreamUsage(streamUsage, part.usage as any, part.model);
          }
          if (myGen !== chat.genId) break;
          const delta = part.choices[0]?.delta?.content;
          if (!delta) continue;
          if (!firstReplyAudioStarted) {
            firstReplyAudioStarted = true;
            if (fillerHandle) { fillerHandle.cancel(); fillerHandle = null; }
          }
          full += delta; pending += delta;
          if (proactive) continue;
          send(socket, { type: "assistant_chunk", payload: { text: delta, done: false } });
          const { sentences, rest } = splitSentences(pending);
          pending = rest;
          if (chat.mutedGen === myGen) continue;
          for (const s of sentences) {
            if (enqueueTTS(s, true, undefined, true)) { voiced = true; firstClauseSent = true; }
          }
          if (!voiced && !firstClauseSent && !useSovitsStreaming) {
            const first = splitFirstClause(pending);
            if (first) {
              pending = first.rest;
              firstClauseSent = true;
              if (enqueueTTS(first.clause, false, undefined, true)) voiced = true;
            }
          }
        }
      } finally {
        if (streamUsage) {
          recordUsage(streamUsage.promptTokens, streamUsage.completionTokens, streamUsage.model, {
            cachedTokens: streamUsage.cachedTokens,
            slot: "chat",
            caller: proactive ? "proactive_chat" : "user_chat",
          });
        }
      }
      const stickerSlot: { archivedId: number; pending: { file: string; meaning: string } | null } = {
        archivedId: 0,
        pending: null,
      };
      if (myGen === chat.genId) {
        if (proactive) {
          const gated = gateProactiveLine(full);
          if (gated.dropped.length) {
            console.log(`[开口·闸] 砍掉 ${gated.dropped.length} 句许诺（这一轮它没有手）：`
              + gated.dropped.join(" / ").slice(0, 90));
          }
          full = gated.text;
          pending = "";
          if (full) {
            const recentAssistant = history
              .filter((m) => m.role === "assistant" && typeof m.content === "string")
              .slice(-8)
              .map((m) => ({ text: String(m.content) }));
            const cd = hasCareTopicCooldown(full, recentAssistant);
            if (cd.blocked) {
              console.log(`[心流·反重复] 拦截同主题主动关怀（${cd.topic}）：${full.slice(0, 48)}`);
              full = "";
            }
          }
          if (full) {
            send(socket, { type: "assistant_chunk", payload: { text: full, done: false } });
            if (enqueueTTS(full, true)) voiced = true;
          } else if (gated.dropped.length) {
            console.log("[开口·闸] 砍完不剩一句人话 → 这一轮不开口了");
          }
        }
        const muted = chat.mutedGen === myGen;
        if (!muted && pending.trim() && enqueueTTS(pending.trim(), false)) voiced = true;
        if (!muted) flushTtsCarry();
        if (!muted && !voiced && full.trim()) enqueueTTS(full, true);
        send(socket, { type: "assistant_chunk", payload: { text: "", done: true } });
        replyEmotion = await applyPostReplyExpressionAndEffects({
          socket,
          chat,
          ident,
          runtime,
          myGen,
          full,
          proactive,
          userText,
          stickerSlot,
          judgeEmotionMix,
          dispatchBehaviorTakeover,
          actionCooldownMs,
          pushActionLog,
        });
      }
      let asstMsg: ChatMessage | null = null;
      if (full) { asstMsg = { role: "assistant", content: full }; history.push(asstMsg); pushTurn("我", full); }
      if (full && memeAskTerm && full.includes(memeAskTerm)) {
        markCircleCandidateStatus(memeAskTerm, "asked");
      }
      const voiceCut = chat.mutedGen === myGen;
      if (voiceCut) history.push({ role: "system", content: "（你上一句说到一半被主人打断了：后面没念出来、只在屏幕上显示了文字。别复述，直接回应他接下来的话。）" });
      if (full) {
        const pendingSt = stickerSlot.pending;
        const archived = archiveMessage(proactive ? "proactive" : "assistant", full, {
          emotion: replyEmotion,
          meta: {
            interrupted: myGen !== chat.genId || voiceCut,
            ...(pendingSt
              ? { stickerFile: pendingSt.file, ...(pendingSt.meaning ? { stickerMeaning: pendingSt.meaning } : {}) }
              : {}),
          },
        });
        if (archived) stickerSlot.archivedId = archived.id;
      }
      if (full && proactive) noteProactiveSaid(full, { activity: ownerStateNow().activity ?? "", focus: attentionNow.ownerFocus });
      if (full && curiousTopicOn()) { try { const id = noteCuriousIfAsked(full); if (id) console.log(`[它的目标] 拿好奇的事问了他：${id}（等他回话）`); } catch {  } }
      if (proactive && full) {
        const cleanSpoken = full.replace(/（[^）]*）/g, "").replace(/\([^)]*\)/g, "").trim();
        rhythm.lastProactiveLine = cleanSpoken.slice(0, 40);
        const seed = rhythm.pendingProactiveTopic;
        rhythm.pendingProactiveTopic = null;
        rhythm.lastProactiveContext = {
          at: Date.now(),
          kind: seed?.kind ?? "general",
          topic: seed?.detail ?? "",
          spoken: cleanSpoken.slice(0, 120),
        };
        persistProactiveRhythm();
        if (proIns) proIns.content = "（我刚主动开口找了主人说一句话）";
        void asstMsg;
      }
      if (full && !proactive && myGen === chat.genId) void scheduleFollowUp(full);
      const ask = currentPending();
      const troubled = workBusy() || Boolean(ask && Date.now() - ask.at <= PENDING_FRESH_MS);
      if (full && myGen === chat.genId && !troubled) {
        const spoken = full.replace(/（[^）]*）/g, "").replace(/\([^)]*\)/g, "").trim();
        if (spoken.length >= 12 && isCleanStyleSample(full)) addStyleSample(full);
      }
      const wasInterrupted = myGen !== chat.genId || chat.mutedGen === myGen;
      if (!proactive) {
        const nowMs = Date.now();
        if (wasInterrupted) {
          voice.bargeInStreak = nowMs - voice.lastBargeInAt <= 90_000 ? voice.bargeInStreak + 1 : 1;
          voice.lastBargeInAt = nowMs;
        } else if (full) {
          voice.bargeInStreak = 0;
        }
      }
      console.log("[大脑] 回复完成，长度", full.length, myGen !== chat.genId ? "(被打断)" : chat.mutedGen === myGen ? "(声音被打断，文字照出)" : "");
      if (full) console.log(`[回复]${proactive ? "(主动)" : ""}${myGen !== chat.genId ? "(被打断)" : chat.mutedGen === myGen ? "(声音被打断)" : ""} ${full}`);
      if (voice.replyPeakRms > 0) console.log(`[全双工·校准] 本轮回复期间麦克风峰值 rms≈${voice.replyPeakRms.toFixed(3)}（打断门槛 ${BARGE_RMS}；你想打断却没断说明峰值<门槛，告诉我我再降）`);
      await compactHistory(runtime);
      persistConvo(runtime);
      const skipImmediateCommandTodo = Boolean(
        isInstantL1FastTurn
        || preVoiceCap
        || preSmartHomeFast
        || preSystemTool
        || preVcIntent
        || preSelfControlFast,
      );
      if (learnOwner && !privacyBlocked && userText.trim()) {
        learnFromOwner(userText, wasInterrupted ? "" : full, {
          ...(extras.ambientVoice ? { ambientVoice: true } : {}),
          ...(skipImmediateCommandTodo ? { skipTodo: true } : {}),
        });
      }
      else if (!proactive && !privacyBlocked && speakerTag && userText.trim()) {
        const ep = recordNonOwnerEpisode({ speakerTag, personId: extras.speakerPersonId, text: userText });
        if (ep) { embedEpisode(ep); broadcastEpisodes(); }
      }
    } catch (e: any) {
      const reason = e?.message ?? String(e);
      console.error("[大脑] 调用 DeepSeek 失败：", reason);
      send(socket, { type: "system", payload: { text: "调用 DeepSeek 出错：" + reason } });
      send(socket, { type: "assistant_chunk", payload: { text: "", done: true } });
    } finally {
      if (fillerHandle) { fillerHandle.cancel(); fillerHandle = null; }
      if (myGen === chat.genId) {
        chat.replying = false;
        flushPendingQuickReplies();
      }
      if (runtime.activeRequestGeneration === requestGeneration) {
        const nowMs = Date.now();
        ongoingProvider.remove(runtime.key, requestOngoingKey);
        transitionRuntimeState(
          runtime,
          RUNTIME_STATE_EVENT_TYPES.conversationRequestFinished,
          { userId: ident.runtimeIdentity.userId, audioPlaying: chat.audioPlaying, talking: voice.talking, listening: voice.listening, replying: chat.replying },
          "chat_request_finished",
          { kind: "system", deviceId: ident.runtimeIdentity.deviceId },
          nowMs,
        );
      }
    }
  }

  return { queueUserText, handleUserText };
}
