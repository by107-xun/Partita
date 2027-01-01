import { operationalMemory, hiddenStarReason } from "../shared/memorySelection";

import { ENV_FILES, envHint } from "./env";
import { getClockHealth, startClockHealthMonitor } from "./clockHealth";
import { enqueueLowPriorityTask, startEventLoopWatchdog, withBrainPhase, yieldEventLoop } from "./eventLoopWatchdog";
import { currentLogFile, initBrainLogTee } from "./logTee";
import { handleBrainHttpRequest } from "./http/brainHttpRouter";
import { dispatchStatelessWsMessage } from "./ws/statelessDispatch";
import { appDayKey, appMdHm, appParts, dismissTimezoneAlert, getAppTimeZone, getTimezoneState, initTimezone, onTimezoneChanged, setTimezoneConfig } from "./timezone";
import { activityTimelineView, clearActivityTimeline, onTimelineChanged } from "./devices/activityTimeline";
import fs from "node:fs";
import path from "node:path";
import { dataPath, describeDirs, migrateLegacyAppData } from "./paths";
import { WebSocket } from "ws";
import { MAX_GIVEN_IMAGE_BYTES, normalizeAvatarUrl, normalizeAvatarUrlKeys } from "../shared/protocol";
import { ConversationFloor, type FloorHolder } from "./floor";
import { EMOTION_KEYS, EMOTION_LABELS } from "../shared/embodiment/Emotions";
import { BRAIN_PORT, AVATAR_PORT, type AvatarCapabilityReportPayload, type AvatarCapabilityViewMsg, type AvatarClipInfo, type AvatarSemanticBindingRow, type ClientToServer, type RuntimeStatus, type BackendLogs, type ContinuityMode } from "../shared/protocol";
const BRAIN_PORT_NOW = Number(process.env.PARTITA_BRAIN_PORT) || BRAIN_PORT;
const AVATAR_PORT_NOW = Number(process.env.PARTITA_AVATAR_PORT) || AVATAR_PORT;
import { startTtsInit, ttsReady, ttsSynthesize, getTtsConfig, sovitsSynthStream, sovitsStreamMode, type EmotionKey } from "./tts";
import { startDiskGc } from "./maintenance/diskGc";
import { initSovits, onSovitsStatus, ensureRunning, isInstalled } from "./sovitsManager";
import { initStreamAsr } from "./asr-stream";
import { initSpeaker, cosine, embed, loadOwner, loadOwnerWatch, updateOwnerWatch, hasOwner } from "./speaker";
import { initMemory, queryBigramsOf, recentOwnerMatters, profileForPromptRelevant, listFacts, addFact, updateFact, normCat, addEpisode, listEpisodes, selfEpisodesSince, weightyEpisodes, recallEpisodesHybrid, setEpisodeVec, episodesNeedingVec, setFactVec, factsNeedingVec, addOrUpdateRule, listRules, recallRulesHybrid, setRuleVec, rulesNeedingVec, episodeSourceMark, staleObjectMark, unresolvedDoingMark, acceptsReplaces, supersedeFact, recallEpisodesScored, recallMissedTheWords, notePicked, innerQuoteIsGrounded, profileTracesToOwner, nearestFact, addStyleSample, pickStyleSamples, countStyleAnchors, recordUsage, earliestMemoryMs, saveConvo, loadConvo, saveRuntimeState, loadRuntimeState, listMessageArchive, type Episode } from "./memory";
import { initEntityGraph } from "./memory/entityGraph";
import { startEntityGraphHydrator } from "./memory/entityGraphHydrate";
import { registerBuiltinPresenceSources, registerVoiceprintPresence } from "./attention/run";
import { healthSummaryView, isLikelySleepingNow } from "./devices/health";
import { initPeople } from "./people";
import { scheduleFaceSync } from "./faceSync";
import { closeTodo, initTodos, openTodos, todoById } from "./todos";
import { startTodoSweep } from "./todoMerge";
import { createProactiveRhythmState, normalizeProactiveRhythmState, type ProactiveRhythmState } from "./proactiveRhythm";
import { initEmbed, embedReady, embedText, vecToBuf } from "./embed";
import { searchEnabled, searchProviders, webSearch, hitsForPrompt } from "./search";
import { getMood, nudgeMood, moodLabel, moodDeltaFromMix } from "./mood";
import { initEnergy, getEnergy, tickAwake, spendEnergy, energyLabel, SPEND } from "./energy";
import { initRelationship, relationshipLabel, daysKnown, pendingMilestone, markMilestoneCelebrated, addConversationTime, closenessLabel, closenessDebug, penalizeIfHurt, familiarity, handlePetSoulHttpRequest } from "./relationship";
import { SOUL_STYLE_HEADING, initPersona, oneBreath, keepSection, keepLedgerOutOfSoul, personaForPrompt, readSoul, updateSoul, soulAgeDays } from "./persona";
import { agentHubWorkSkill, isAgentHubWorkSkill, looksLikeRetry, looksLikeReference, wantTooVague, lastLine, listWorkSkills, listWorkTasks, runningWorkTasks, startAgentHubTask, startWorkTask, startWorkTaskQueued, startDshTask, endDshTask, DSH_SKILL_ID, cancelWorkTask, onWorkEvent, initWorkTasks, taskFolderOf } from "./work";
import { AGENT_HUB_CAPABILITY_ID } from "./agenthub/AgentHubWorkProvider";
import { initScreenTime, screenTimeContextLine, getScreenTimeDetail } from "./screentime";
import { analyzeVision, capturePointerScreen, clearVisionContext, frameDelta, getVisionConfig, loadImageFile, peekScreen, setVisionChatSource, visionContextLine, visionWatchOn } from "./vision";
import { ScreenWatchState, decideWatch } from "./screenWatch";
import { runTool, recordToolRun, toolsBanner, findTool, availableTools } from "./tools";
import { toolStats } from "./worklog";
import { OPEN_SKILL_PREFIX, resolveOpenTarget, type OpenTarget } from "./openTarget";
import { localJudgeOn, localModelStatus, localModelUp } from "./localModel";
import { obviouslyNoSearch } from "./judge/smallTalk";
import type { WorkDecision } from "./router/decision";
import { routeToWork } from "./router/act";
import { checkFolder } from "./appTasks/check";
import { DSH_AGENT_ID, taskAgents } from "./appTasks/agents";
import { appendLog } from "./appTasks/asks";
import { QUOTA_MESSAGE } from "./appTasks/questBudget";
import { detectAgentFailure, clearAgentCooldown, fallbackEnabled, formatCooldownUntil, planAutoFallback, recordAgentFailure } from "./appTasks/fallback";
import { auditFolderCode, writeAuditReport } from "./appTasks/deliverAudit";
import { finalizeWorkReport, readWorkReportHistory } from "./appTasks/report";
import { markTodoTask, todoIdByFolder, todoIdOfOffer } from "./appTasks/todoTasks";
import { startQuests, adoptQuestReport, adoptEventTodoReport } from "./appTasks/quests";
import { setDeskHeavyReworkRunner } from "./appTasks/taskDesk";
import { projectBriefFor, wireProjectAuto } from "./appTasks/projectAuto";
import { eventCardByFolder, eventCardState } from "./observed/eventCards";
import { onObservedRecorded } from "./observed/store";
import { addOwnerDayNote, clearOwnerDayNotes, onOwnerDayStateChanged, ownerDayStateView, refreshOwnerDayState } from "./ownerDayState";
import { deleteNoteFromBrain, initPhoneNotes, listPhoneNotes, onPhoneNotesChanged, upsertNoteFromBrain } from "./phone/notes";
import { autoPrivacyStateView, onAutoPrivacyChanged, overrideZonePrivacyFromConsole, saveAutoPrivacyConfig } from "./phone/autoPrivacy";
import { onWorkNotifyChanged, setWorkNotifyConfig, workNotifyStateView } from "./phone/workNotify";
import { confirmScanBatch, deleteScanPage, discardScanBatch, finalizeScanBatch, listScanBatchesView, onScanBatchesChanged, setScanBatchHooks, startScanBatch } from "./appTasks/scanBatch";
import { listRecentWechatFiles, stageWechatFileForDownload } from "./wechat/recentFiles";
import { getTicketLongrun, recordTicketRunUsage, setTicketWaitingFor } from "./tickets/longrun";
import { evaluateAndLogPropeller } from "./tickets/propeller";
import { recordIncomingShadow } from "./tickets/routeShadow";
import { logProof } from "./tickets/proofs";
import { routeEnvNow, routeTurn } from "./router/live";
import { pickMcpCap } from "./router/mcpPick";
import { judgeWorkOutcome, outcomeIsDone } from "./judge/outcomeJudge";
import { decideGroupReply, decideNoiseGate, type GroupReply } from "./judge/listenJudge";
import { fillMcpArgs } from "./judge/mcpArgsJudge";
import { decideAutonomy, wantsNoMoreAsking } from "./autonomy";
import { quotaWhy } from "./quota";
import { RETRY_WINDOW_MS, allLore, amendToolRun, lastOwnJob, lastUnfinishedTaskId, lastWorkRun, recentOwnJobs } from "./worklog";
import { learnLater, loreFor, skillLoreId, topLore } from "./lore";
import { detectHands, getCliHandsHealth, setHandEnabled } from "./hands";
import { FACT_NOTE_HEAD, FACT_RECALL_WINDOW_MS, FACT_WINDOW_MS, didTouchAnything, touchingFacts, usedExternalThisTurn, factSelfNote, gateProactiveLine, selfGistIsBacked, looksLikeEmptyPromise, looksLikePlannedAction, recordFact, shouldInjectFacts } from "./factLedger";
import { buildHandbook } from "./handbook";
import { briefHead, carryPlaceOver, namedPlaceIn, observedBlockForWork, situationBlock, transcriptForWork } from "./workBrief";
import { collectWorkKnowledge, formatWorkKnowledgeForDsh } from "./workKnowledge";
import { acceptPhoneFix, currentWhere, nearNamedPlace, needWhereAsk, noteWhere, privateWhereBlock, registerWhereObservation, saysNear, startPcWhere, whereaboutsBlock } from "./whereNow";
import { startMachineProbe } from "./machineEnv";
import { askedAboutObserved, formatObserved, pickObserved } from "./observed/recall";
import { cancelDsh, closeDsh, dshBusy, dshJobs, refreshPetToolsState, setPetToolsInfo, startDsh } from "./dshAcp";
import { placeLabel } from "./dshPool";
import { decideFollowUp } from "./judge/followUpJudge";
import { judgeRest, restWords, silenceOpener } from "./restWindow";
import { GLANCE_MAX_EDGE, PROACTIVE_LOOK_TIMEOUT_MS, activeSceneLine, proactiveLookAllowed, shouldPrewarm, withTimeout } from "./proactiveLook";
import { prewarmLocalVision } from "./vision";
import { recordItemsFromUserPlacement } from "./vision/itemLocationMemory";
import type { PendingAskMsg, VisionResult } from "../shared/protocol";
import { resultSpeaker, spokenPermit, stepForPet } from "./dshAcpDecide";
import { askLine, decidePermit, seedGrants, targetsOf, workspaceOf } from "./workPolicy";
import { canJudge, judgePermit, permitJudgeOn } from "./permitJudge";
import { activeGrantScopes, canWriteActionAuto, recordPermitEvent, workGrantsView } from "./workGrants";
import { decideRevise } from "./judge/reviseJudge";
import { capsForTask, runCap } from "./dshLore";
import { answerAsk, askOwner, oneAtATime } from "./dshAsk";
import { autoLevel, backupConfig, outputDir } from "./filePolicy";
import { focusIsTheJob, followUpOnOpenJob, openJobView, type OpenJob } from "./openJob";
import { ownerStateNow } from "./ownerNow";
import { EARS_HEAD, GUEST_TAG, INNER_HEAD, judgeContext } from "./provenance";
import { permissionWall, permitWords, widenAllowedTools } from "./handPermit";
const BUILTIN_SKILLS = ["联网搜索", "看屏幕", "打开应用或网站"] as const;
import { alreadyInstalled, fetchKind, fetchRules, handFromText, installPlan, looksLikeInstall, routeUnknownInstall, runInstall, sameInstallTarget, suggestHand, type InstallPlan } from "./handInstall";
import { cameraLookAsk, cameraLookBlocked, cameraLookFailure, cameraLookInjection, cameraLookPhoneRequested, givenFailure, lookAskFirst, lookFailure, lookGiven, lookInjection } from "./look";
import { clearPcAmbientPreview, onAmbientPrivacyChanged, setCameraAmbientOutputs } from "./cameraAmbient";
import { requestPcCameraSnap, unregisterCameraSnapClient } from "./cameraCapture";
import { sendPhoneCameraRequest } from "./phone/cameraLook";
import { DOC_CAVEAT, MAX_DOC_BYTES, MAX_FILE_BYTES, MAX_IMAGE_BYTES, clipText, fileKind, givenFileUnsupported, givenFolderNote, givenTextNote, looksBinary, nameOf, unsupportedWhy } from "./givenFile";
import { FOLDER_READ_CHARS, FOLDER_READ_FILES, folderTree, readDocx, readPdf, readPptx, readXlsx, walkFolder } from "./readDoc";
import { envAllowed, lookAllowed, lookBlocked, onPrivacyChange, privacyOn } from "./privacy";
import { onModelRoutingChanged, onProviderAuthError, visionSlotCandidates } from "./modelRouter";
import { phonePrivacyChanged } from "./phone";
import { noteOpenWindows } from "./envAwareness";
import { fileFindArgv, fileIndexDb, onFileIndexChange, onFileIndexProgress, onFileJobDone, refreshFilePaths, startFileIndex } from "./fileIndex";
import { habitsBlock, refreshHabits } from "./fileHabits";
import { templateReferenceBlock } from "./fileTemplates";
import { getActiveEdgeBridge } from "./edge/bridge";
import { startEventTracking } from "./goals/eventTracking";
import { applyFollowups, setOnFollowupChange, setOnFollowupClosed } from "./goals/chatFollowup";
import { noteDshRun } from "./dshTrail";
import { casualCallNow, meetingSceneSourceNow, onLoopbackSocket, screenrecOfferFrame, screenrecPieces, screenrecWantsFingerprint, setLoopbackTap, startScreenrec } from "./screenrec/recorder";
import { isMeetingPiece } from "./screenrec/logic";
import { loopInjection, runReadLoop } from "./readLoop";
import { callMcpCapability, installMcpServer, mcpCapabilities, reloadMcpServers, setMcpToolTrust, type McpCapability } from "./mcp/McpRegistry";
import { bootMiniSkydiveIfEnabled, buildMiniSkydiveOutcomeReport, buildMiniSkydivePhoneHandoffText, dispatchMiniSkydiveFastGui, emergencyStopMiniSkydive, isMiniSkydiveDshEnabled, killManagedMiniSkydiveDaemonSync, recentMiniSkydiveJob } from "./devices/miniSkydiveBridge";
import { isConnectionModuleEnabled, onModuleConfigChanged } from "./system/moduleManager";
import { registerShutdownHook, runGracefulShutdown } from "./system/shutdown";
import { detectDesktopLocked, isDesktopProvablyActiveFromEnv } from "./devices/desktopLock";
import { chooseGuiExecutor } from "./work/guiRouter";
import { formatActionSessionHint, noteActionSession, updateActionSessionStatus } from "./router/actionSession";
import { warmSemanticRouter } from "./router/semanticRouter";
import { warmPcDeck } from "./devices/pcDeck";
import { type McpCandidate } from "./mcp/McpDiscovery";
import { initWorklog } from "./worklog";
import type { WorkSkill, WorkTask, GivenImage, GivenFile } from "../shared/protocol";
import { getAvatarSettings } from "./avatarStore";
import { assembleConversationContext } from "./runtime/context/ContextAssembler";
import { formatConversationContext } from "./runtime/context/ContextFormatter";
import {
  legacyEpisodeCandidates,
  legacyProfileFactCandidates,
  legacyRuleCandidates,
} from "./runtime/context/LegacyContextAdapter";
import { logContextDarkLaunch } from "./runtime/context/ContextTrace";
import type { ContextCandidate } from "./runtime/context/ContextTypes";
import { resolveContextRolloutMode, selectConversationMessages } from "./runtime/context/ContextRollout";
import { resolveRuntimeIdentity } from "./runtime/state/RuntimeIdentity";
import { createInitialRuntimeState } from "./runtime/state/RuntimeState";
import { RuntimeStateStore } from "./runtime/state/RuntimeStateStore";
import type { ConversationRuntime } from "./runtime/state/ConversationRuntime";
import { OngoingProvider } from "./runtime/state/OngoingProvider";
import { applyRuntimeStateEvent as applyCanonicalRuntimeStateEvent } from "./runtime/state/RuntimeStateTransition";
import {
  RUNTIME_STATE_EVENT_TYPES,
  type RuntimeStateEventPayloadMap,
  type RuntimeStateEventType,
} from "./runtime/events/RuntimeStateEvent";
import type { RuntimeEventSource } from "./runtime/events/RuntimeEvent";
import { behaviorDarkRunStatus, observeBehaviorActionPlan, refreshBehaviorDarkRun } from "./runtime/behavior/BehaviorRuntime";
import { avatarActionRegistryLifecycle } from "./runtime/embodiment/AvatarCapabilityAdapter";
import {
  EMO_KEYS,
  actionCooldownMs,
  actionLogs,
  applyManualAvatarMap,
  avatarCapabilityProfile,
  avatarCapabilityReports,
  avatarCapabilityView,
  avatarMotionNames,
  classifyAvatarAssets,
  currentEnabledEmotions,
  detectEmotion,
  judgeEmotionMix,
  pushActionLog,
  sanitizeAvatarMapAgainstReport,
  saveAvatarMaps,
} from "./embodiment/avatarAssetsBridge";
import { dropStale, lastOwnLine, refreshFactNote, retractBeforeProactive, retractEmptyPromise } from "./conn/historyGuard";
import { planAvatarBehaviorWithFacade } from "./runtime/embodiment/AvatarBehaviorFacade";
import { RealTakeoverGate, createDefaultTakeoverPolicy } from "./runtime/embodiment/takeover/RealTakeoverGate";
import { applyPersistedTakeover } from "./takeoverStore";
import { assessParameterOwnership } from "./runtime/embodiment/takeover/ParameterOwnershipGuard";
import type { RendererBehaviorCommand, WorkSpriteContext } from "./runtime/embodiment/facades/RendererBehaviorFacade";
import { nextWorkingRhythmBoundaryMs } from "./runtime/embodiment/facades/SpriteBehaviorAdapter";
import { SEMANTIC_ACTIONS } from "../shared/behavior/SemanticAction";
import { fbxMotionAssetStore, startAvatarServer, vmdMotionAssetStore, vrmaMotionAssetStore } from "./assets/avatarServer";
import { interjectionFor, splitSentences, stripForTTS, ttsEmotionHint } from "./ttsText";
import { editDistance, isJunkText, nameMatches } from "./heardText";
import { continuityModeInstruction, continuityModeLabel, inferContinuityMode, normalizeContinuityMode } from "./continuityMode";
import { cleanNoteMaybe, episodeTimeLabel, groundedHappenedAt, nowString } from "./timeText";
import { broadcast, broadcastEpisodes, broadcastExcept, broadcastMemory, broadcastRules, episodesForClient, factsForClient, send, startBrainWss } from "./ws/hub";
import { onGetSovitsModels, onGetSovitsStatus, onGetTtsConfig, onOpenSovitsModelsDir, onSetSovitsWeights, onSetTtsCloud, onSetTtsEngine, onSetTtsLocalOpenAi, onSetTtsRef, onSetTtsSovits, onSetVoice, onSovitsCancelInstall, onSovitsInstall, onSovitsStart, onSovitsStop, onSovitsUninstall, onTtsHealth, onTtsPreview } from "./ws/voiceHandlers";
import { embedEpisode, embedFact, embedRule } from "./memoryVec";
import { onAddRule, onDeleteRule, onEditMemory, onEditRule, onGetEpisodeBrief, onGetEpisodes, onGetMemory, onGetRelatedStars, onGetRules, onGetStarField } from "./ws/memoryHandlers";
import { logModelSetupHint, onApplyModelPreset, onCancelLocalSetup, onDeleteModelProvider, onGetModelRouting, onGetModelSetup, onSaveModelProvider, onSetApiKey, onSetAsrMode, onSetModelChoice, onSetModelSlot, onTestModelProvider } from "./ws/modelSetupHandlers";
import { onClearMyProfileCardMedia, onClearPersonAvatar, onClearPersonFace, onCreateOfflinePerson, onDeletePerson, onDeletePersonVoiceprint, onGetMyProfileCard, onGetNameCandidates, onGetOwnerAliases, onGetPeople, onGetPeopleGraph, onGetPersonDetail, onIgnoreNames, onImportProfileCard, onMarkAmbiguousName, onMergeNames, onMergePersons, onPersonCalled, onPersonTag, onGetChatCard, onGetSharedMemories, onDigSharedMemories, onDeleteSharedMemory, onPreviewProfileCard, onPublishMyProfileCard, onSaveMyProfileCard, onSetPersonRelation, onSetPersonStatus, onSetPersonVisibility, onPersonLink, onRenamePerson, onSetOwnerAliases, onSetPeopleGuess, onSyncAddressBook, onSyncPeopleVisibility, onUnmarkAmbiguousName, onWipePeople, onAttachNames, onRejectSame } from "./ws/peopleHandlers";
import { servePublishedCardShare } from "./social/profileCard";
import { syncWechatInteractionVisibility } from "./wechat/ownerInteract";
import { onSetCloudChoice } from "./ws/todoHandlers";
import { broadcastEventOffers, broadcastOffers, broadcastPrepared, broadcastReplies, broadcastTodos, onReviewTodoMail, onTaskDesk, onQuestAction, onAddTodo, onAnswerMeetingOffer, onCloseTodo, onReopenTodo, onRevertTodoRefinement, onStartWatch, onStopWatch, onStopRoutine, onStopNoticeSource, onSetTodoSame, onDismissPrepared, onDismissReply, onEditTodo, onGetEventOffers, onGetMeetingOffers, onGetPreparedAnswers, onGetReplySuggestions, onGetTodos } from "./ws/todoHandlers";
import { setOnPrepared } from "./goals/prepared";
import { feedLive, setLiveOutputs, startLive } from "./live/run";
import { startScene } from "./attention/scene";
import { buildRuntimePerceptionView } from "./perception/nowSnapshot";
import { buildRuntimeDevicesView, startDevices } from "./devices/index";
import { setBanterHooks } from "./companion/banter";
import { setCompanionHooks } from "./companion/stream";
import { backfillMemeVecs, initMemeStore, resumePendingMemeResearch } from "./meme";
import { loadRanaStoredConfig } from "./rana";
import { initBuiltinRanaStore } from "./ranaLocal/store";
import { startBuiltinRanaScheduler } from "./ranaLocal/syncEngine";
import { backfillRanaKnowledgeVecs, initRanaKnowledgeStore, startRanaKnowledgeSyncScheduler, syncRanaKnowledgeAndMemes } from "./ranaKnowledge";
import { warmToneProfileFromObserved } from "./personaTone";
import { buildRuntimeCloudSplitView } from "./edge/bridge";
import { relayConf } from "./phone/pairing";
import { clearRoomPresence, updateRoomPresence } from "./perception/roomPresence";
import { registerBuiltinSourceCards } from "./perception/sourceCards";
import { buildRoomParticipants } from "./social/roomPeople";
import { onGetLive, onSetLive } from "./ws/liveHandlers";
import { advanceReply, onReplySuggestionsChange, replySuggestions, suggestReplyFor } from "./wechat/replySuggest";
import { onDeleteRecording, onGetAsrFixes, onGetRecordingTranscript, onGetRecordings, onRetryRecording, onSetAsrFixes, onSetRecordingFfmpeg, wireRecordingBroadcast } from "./ws/recordingHandlers";
import { onDeleteSession, onGetSessionText, onGetSessions, onRedoSession, onSetSessionCourse, wireSessionBroadcast } from "./ws/sessionHandlers";
import { onDeleteTimetableEntry, onEditTimetableEntry, onGetTimetable, onLookupSchoolCalendar, onScheduleImport, onSetTermConfig, wireTimetableBroadcast } from "./ws/scheduleHandlers";
import { onReadPersonalSource } from "./ws/personalSourcesHandlers";
import { startGmailSync } from "./google/inbox";
import { startMailSync } from "./mail/qqMail";
import { deliverAgentView, onAuditTaskFolder, onClearAgentCooldown, onEventCardAct, onGetEventLabelSheet, onGetEventTodos, onOpenEventTodoFolder, onRunEventTodos, onSetDeliverAgent, onGetDeliverAgent, onTaskAsk, onSetEventNote, onSetEventTodoVerdict, onSetEventTodosMode, onSetSegmentLabel } from "./ws/eventHandlers";
import { startEventTodos } from "./observed/eventTodos";
import { startEventCards } from "./observed/eventCards";
import { startRoutines, wireTodoPrepOffers } from "./goals/routinesRun";
import { startWatch } from "./goals/watchRun";
import { onDeleteScreenrecNote, onGetScreenrec, onGetScreenrecLines, onGetScreenrecNotes, onSetScreenrec } from "./ws/screenrecHandlers";
import { migrateLegacyScreenrecEpisodes, startScreenrecExtract } from "./screenrec/extract";
import { onPhoneSocket, startPhone } from "./phone/index";
import { pushPhoneNotice } from "./phone/notice";
import { livePhoneSessions } from "./phone/session";
import { sendAsks } from "./phone/asks";
import { sendDailyReportToPhone } from "./phone/dashboardSync";
import { setOnUrgentNotifyHook } from "./phone/notifyAction";
import { briefForDesk, calendarForDesk, phoneWillRemind, syncTimed } from "./phone/timed";
import { setPhoneOnHelp, setPhoneOnSeen } from "./phone/shots";
import { setMiniProgramOnHelp, stopMiniProgramWatch } from "./wechat/miniProgramWatch";
import { onBindPhoneVoice, onBindScreenrecVoice, onClearWatchVoiceprint, onDeletePhoneHeard, onDeleteVoiceprintItem, onGetPhone, onGetPhoneHeard, onGetPhoneNotices, onGetScreenrecVoices, onGetVoiceprintBook, onRefreshVoiceBook, onSetPhoneNoticeApp, onGetPhoneVoices, onPhonePairNew, onPhoneRevoke, onSetPhone, onWatchPairUsb } from "./ws/phoneHandlers";
import { backfillObservedVecs, getObserved, initObserved, observedForRecall } from "./observed/store";
import { onGetObserved, onGetProactiveReactions, onReviseObserved } from "./ws/observedHandlers";
import { closePetGoal, dismissMatchingPromises } from "./goals/petGoals";
import { tryChatExport } from "./wechat/exportChat";
import { maybeSaveNudgeState, nudgeState, noteNudgeSent, pickNudge, stepPresence } from "./nudges";
import { noteLifeCareNudgeSent, peekLifeAutonomyNudge, refreshLifeSmartHomeCache } from "./life/lifeAutonomy";
import { getSpatialContinuitySnapshot } from "./devices/spatialContinuity";
import { bubbleUrgentOnly } from "./state/attentionNow";
import { onClosePetGoal, onDismissOwnerGoal, onGetOwnerGoals } from "./ws/goalHandlers";
import { goalsForHelp, noteGoalTouched, ownerGoalsNow } from "./goals/ownerGoals";
import { answeredEventOffer, considerHelpFrom, eventOfferById, setOnNewAsk } from "./goals/eventOffers";
import { chatLabelOf, offerDoneSince } from "./goals/ownDone";
import { dirTail } from "./readyFiles";
import { noteDecision, offerOrigin } from "./ownerDecisions";
import { wechatWatch } from "./wechat/watch";
import { handleChannelHttpRequest, startChannelBus } from "./channels/ingest";
import { startQqConnector } from "./channels/qqConnector";
import { handleDeviceHttpRequest } from "./devices/manifest";
import { handleProtocolBridgeHttpRequest, startProtocolBridges } from "./devices/protocolBridge";
import { callSmartHomeServiceDirect, getSmartHomeHubConfig, handleSmartHomeHttpRequest, listAdoptedSmartDevices, startSmartHomeBridge, startSmartHomeWatcher, stopSmartHomeHub } from "./devices/smartHome";
import { noteConsoleOpen } from "./devices/envState";
import { handleSemanticPlaceHttpRequest } from "./whereSemantic";
import { handleMatterHttpRequest } from "./matters/store";
import { handleParcelHttpRequest, startParcelTrackingPoller } from "./parcels/store";
import { onPresenceProbeHint, registerPhysicalSeatPresenceSource } from "./devices/envState";
import { clearMetaPositionFlag, getMetaStatePayload, restoreMetaAmbientLight, setMetaSettings } from "./goals/metaAutonomy";
import { setAdapterBrainPort, startAllApprovedAdapters } from "./adapters/supervisor";
import { handleAdapterHttpRequest } from "./adapters/wishFlow";
import { ReplySettle } from "./wechat/replySettle";
import { ensureWechatTool, extractAndPoll, firstWechatPollDelay, lastWechatPoll, setWechatOnHelp, setWechatOnPrivate } from "./wechat/source";
import { hintOnPrivate, renewCardSoon } from "./chatCardUse";
import { chatFileBriefLine } from "./wechat/files";
import { wechatDataBrief } from "./wechat/brief";
import { handleDeskScreenHttpRequest } from "./deskScreen";
import { handleAirGestureHttpRequest } from "./devices/airGesture";
import { handleDesktopGuideHttpRequest } from "./desktopGuide/guideService";
import { handleGameTeammateHttpRequest } from "./gameTeammate/teammateService";
import { handleReportsHttpRequest, startPeriodicReports } from "./reports/periodicReports";
import { startSleepReflectionLoop } from "./memory/sleepReflection";
import { handleAutoAdvanceHttpRequest, startTodoAutoAdvance } from "./goals/todoAutoAdvance";
import { handleAutonomyMatrixHttpRequest } from "./goals/autonomyMatrix";
import { handlePrepCardsHttpRequest } from "./goals/prepCards";
import { handleLiveSessionDigestHttpRequest } from "./live/sessionLiveDigest";
import {
  discoverRecurringRules,
  handleTodoCyclesHttpRequest,
  initRecurringTodoHooks,
  setOnRecurringTodosChanged,
  spawnDueRecurringTodos,
} from "./goals/recurringTodos";
import { runTurnRolloverSweep } from "./goals/turnRollover";
import { handleSupervisedExecutorHttpRequest, setOnExecutorApprovalNeeded, setOnExecutorRunsChanged } from "./work/supervisedExecutor";
import { handleDeviceToolsSchemaHttpRequest } from "./devices/deviceToolSchema";
import { handleTodoLifecycleSchemaHttpRequest } from "./goals/todoLifecycleSchema";
import { checkpointAllSqliteDbs, handleSystemHealthHttpRequest, performSafeSelfHeal } from "./system/selfHeal";
import { applyPendingCoreRestore } from "./storage/coreBackup";
import { handleSystemBackupHttpRequest } from "./system/backup";
import { brainScheduler } from "./runtime/scheduler";
import { closeStateStore, stateStoreStats } from "./storage/stateStore";
import { dispatchPcDesktopBubble, hasRecentSentDelivery } from "./devices/outbox";
import { buildDailyBriefingRichBubble, buildLifeNudgeRichBubble, buildMediaRichBubble, buildPrepCardRichBubble, buildTodoReminderRichBubble } from "./devices/richBubble";
import { markPrepBubbleSent, pickActionablePrepTrigger } from "./goals/prepCards";
import { getCachedWeather } from "./weather";
import { getBriefingPrefs, handleDailyBriefingHttpRequest, startDailyBriefingScheduler, type DailyBriefing } from "./context/dailyBriefing";
import { isWellnessQuietNow, startWellnessGuardrailWatcher } from "./life/wellnessGuardrail";
import { isWechatWorkSilentBatchActive } from "./phone/autoPrivacy";
import { enqueueSilentWechatItem, onWorkWechatBatchFlushed } from "./wechat/workBatch";
import { checkRelayTunnelNow, setTunnelAlertHook } from "./phone/tunnelWatch";
import { handleCalendarIcsHttpRequest } from "./schedule/icsExport";
import { getActivePersonaCard, getCurrentPetLife, handlePetLifeHttpRequest, inferPersonaRealm, onPetLifeChanged, startPetLifeLoop } from "./life/petLife";
import { formatRealityBriefForPrompt, getCachedRealityBrief, warmRealityBriefInBackground } from "./life/realityGrounder";
import { handleCharacterHttpRequest } from "./character/core";
import { handleGameCompanionHttpRequest } from "./games/gameCompanion";
import { getVrchatOscConfig, handleVrchatOscHttpRequest, startVrchatOscReceiver, syncChatboxToVrchat, syncEmotionToVrchat } from "./embodiment/vrchatOsc";
import { handleArCompanionHttpRequest } from "./embodiment/arPage";
import { tapBroadcast } from "./ws/hub";
import { handlePetStickerHttpRequest, harvestStickersFromRecentChat } from "./wechat/stickers";
import { runVoiceBook } from "./wechat/voiceBook";
import { refreshMoments, syncMomentSources } from "./wechat/moments";
import { onGetMomentSources, onSyncMomentSources, onLoadMomentPreviews } from "./ws/momentsHandlers";
import { onGetWechat, onSetWechat, onWechatReadNow, onWechatDetectDbs, onWechatTool, onWechatFfmpeg } from "./ws/wechatHandlers";
import { onGetFileIndex, onSetFileIndex, pushFileIndex } from "./ws/fileIndexHandlers";
import { draftBrief, draftParts, guideFromSaid, offerBrief, quickQuery, quickToDoc } from "./goals/workOffer";
import { personByExactName } from "./personLinks";
import { personBrief, setOnCardDue } from "./peopleGraph";
import { cardsDue, liveCardDeps, ownerDraftStyle } from "./chatCardRun";
import { answerOffer, reviewOfferFor, reviewOffers } from "./screenrec/offers";
import { todoEcho } from "./state/todoEcho";
import { AUDIO_EXTS, TOOL_TOKEN, resumeRecordings } from "./recordings";
import { handsView } from "./consoleViews";
import { fallbackSkill, workRoots } from "./capabilityView";
import { onCalendarWriteCancel, onCalendarWriteConfirm, onCalendarWritePreview, onDeleteAgentSkill, onGetAgentSkills, onGetHands, onGetMailState, onGetMcp, onGetMiniSkydiveState, onGetPhoneCalendar, onGetRanaState, onGetToolRuns, onImportAgentSkill, onInstallOrUninstallHand, onMailWriteCancel, onMailWriteConfirm, onMailWritePreview, onMarkHandCooldown, onMcpInstall, onMcpReconnect, onMcpTrust, onMcpUninstall, onMiniSkydiveAction, onPreviewAgentSkill, onProbeHandsHealth, onSaveMailConfig, onSaveRanaConfig, onSetAgentSkillEnabled, onSetHandEnabled, onSetMiniSkydiveDeepLink, onSyncMailInbox, onTestMailConnection, onTestRanaConnection } from "./ws/toolHandlers";
import { onCancelWorkTask, onDeleteWorkSkill, onGetFilePolicy, onGetInstalledApps, onGetWorkGrants, onGetWorkSkills, onGetWorkTasks, onGrantWorkScope, onRevokeWorkGrant, onSaveWorkSkill, onSetAutoLevel, onSetOutboundAsk, onSetBackup, onSetHandbookRules } from "./ws/workHandlers";
import { onDeletePersonaCard, onDeleteStyleSample, onGetPersonaCards, onGetStyleSamples, onSavePersonaCard, onSetStyleAnchor } from "./ws/personaHandlers";
import { onCameraAmbientFrame, onCameraAmbientSnap, onCameraAmbientState, onCameraCaptureReply, onClearOwnerFace, onClearVisionContext, onEnrollOwnerFace, onGetCameraAmbientNotes, onGetCameraDecisions, onGetLocalModel, onGetOwnerFaceStatus, onGetScreenTime, onGetVisionConfig, onLabelAmbientFace, onSetLocalModel, onSetScreenTimeDetail, onSetVisionConfig, onVisionAnalyze, onVisionCaptureScreen } from "./ws/senseHandlers";
import { grants } from "./sessionGrants";
import { CHAT_BASE_URL, CHAT_MODEL, apiKey, cloudJudge, dchat, judgeChat } from "./llm";
import { onKeysChanged } from "./modelSetup/apiKeys";
import { reflect } from "./state/reflect";
import { rhythm } from "./state/rhythm";
import { focus } from "./state/focus";
import { avatarAct } from "./state/avatarAct";
import { envState } from "./state/envState";
import { screenWatch } from "./state/screenWatch";
import { type Pending } from "./state/askTypes";
import { askState, registerPendingSetter } from "./state/askState";
import { noteReceivedAnswer } from "./tickets/received";
import { startTicketSync } from "./tickets/closeSync";
import { clients } from "./state/clients";
import { phoneTalk, talkToPhone } from "./state/phoneTalk";
import { AGENT_HUB_DISPATCH_TOOL_ID, quotaNow } from "./quotaView";
import { archiveMessage, loreView, resolveMcpInput } from "./consoleActions";
import { sessionBriefLine, startSessionNotes } from "./sessions/run";
import { sessionTextsDir } from "./sessions/store";
import { makeChatBox, makeVoiceBox, type ChatBox, type Guest } from "./conn/boxes";
import { makeSpeak } from "./conn/speak";
import { makeEars, EARS_KEEPALIVE } from "./conn/ears";
import { makeUpkeep } from "./conn/upkeep";
import { makeInterrupt } from "./conn/interrupt";
import { makeVoiceIn, BARGE_RMS, OWNER_THRESHOLD, MIC_FINALIZE_ON } from "./conn/voiceIn";
import { initOfflineAsr } from "./asr-offline";
import { asrSettings } from "./asrCloud";
import { lastWork } from "./state/recentWork";
import { makeConvoInit, type ChatMessage } from "./conn/convo";
import { makeMemoryExtract } from "./conn/memoryExtract";
import { makeProactive } from "./conn/proactive";
import { makeChat, type ActionDecisionLog } from "./conn/chat";
import { makeVoiceMsgs } from "./conn/voiceMsgs";
import { type TakeoverDispatchTarget, takeoverDispatchTargets } from "./state/takeoverTargets";
import { makeAvatarMsgs } from "./conn/avatarMsgs";
import { makeConsoleMsgs } from "./conn/consoleMsgs";
import { type AvatarItem } from "./state/avatarItem";
import { avatarMapState } from "./state/avatarMapState";
import { makeHello } from "./conn/hello";

initBrainLogTee();
console.log(`[数据] ${describeDirs()}`);
{
  const moved = migrateLegacyAppData();
  if (moved) console.log(`[数据] ${moved}`);
}

const SERVER_STARTED_AT = Date.now();
const conversationRuntimeStore = new RuntimeStateStore();
const ongoingProvider = new OngoingProvider();
const workTaskRuntimeKeys = new Map<number, string>();
const realTakeoverGate = new RealTakeoverGate(applyPersistedTakeover(createDefaultTakeoverPolicy()));
let takeoverDispatchSequence = 0;

const floor = new ConversationFloor();
brainScheduler.register({
  id: "conversation_floor",
  label: "话权状态机心跳",
  intervalMs: 1000,
  initialDelayMs: 1000,
  run: (now) => {
    floor.setHolder(clients.floorProbe?.() ?? "idle", now);
    floor.tick(now);
  },
});
brainScheduler.start(1000);
function setPending(next: Pending | null): void {
  askState.pending = next;
  broadcast(pendingAskMsg(next));
}
function pendingAskMsg(next: Pending | null): PendingAskMsg {
  const ask = pendingAsk(next);
  return {
    type: "pending_ask",
    payload: {
      waiting: !!next,
      what: ask ? ask.name : "",
      detail: ask ? ask.input.slice(0, 200) : "",
      ...(next ? { kind: next.kind } : {}),
    },
  };
}

registerPendingSetter(setPending);

const PENDING_FRESH_MS = 3 * 60_000;
function currentPending(): Pending | null { return askState.pending; }
function noteWorkOfferDecision(p: Extract<Pending, { kind: "workOffer" }>, choice: "yes" | "no", said: string): void {
  const ev = p.goalId.startsWith("event:") ? eventOfferById(p.goalId) : null;
  noteDecision({
    kind: "work_offer", via: "voice", choice, ask: p.ask, task: p.task, origin: offerOrigin(p.goalId), id: p.goalId,
    offeredAt: new Date(p.at).toISOString(), ...(ev ? { from: ev.from, why: ev.why } : {}), quote: said.trim().slice(0, 80),
  });
}

function pendingAsk(p: Pending | null): { name: string; input: string } | null {
  if (!p) return null;
  if (p.kind === "skill") return { name: p.skill.name, input: p.input };
  if (p.kind === "agentHub") return { name: "AgentHub 长任务", input: p.task };
  if (p.kind === "mcpInstall") return { name: `装上「${p.candidate.evidence.packageName || p.candidate.id}」`, input: p.want };
  if (p.kind === "handInstall") return { name: `装上「${p.plan.hand.name}」`, input: p.want };
  if (p.kind === "toolPermit") return { name: `放宽权限：${permitWords(p.tools)}`, input: p.input };
  if (p.kind === "dshPermit") return { name: `放行：${p.what}`, input: p.what };
  if (p.kind === "meetingOffer") return { name: p.more?.length ? `记进待办：微信里 ${p.more.length + 1} 个聊天里像是要你做的 ${p.count} 件` : p.source ? `记进待办：${p.source}里像是要你做的 ${p.count} 件` : `记进待办：会上叫到你的 ${p.count} 条`, input: "" };
  if (p.kind === "workOffer") {
    if (p.confirmReason) return { name: `再确认：${p.ask}`, input: `${p.confirmReason}｜任务：${p.task}` };
    const name = p.ask.trim() || `帮你：${p.task}`;
    return { name, input: p.task.trim() === name ? "" : p.task };
  }
  if (p.kind === "whereAsk") return null;
  if (p.kind === "todoDone") return { name: `划掉待办：${p.what}`, input: "" };
  if (p.kind === "cameraLook") return { name: p.target === "phone" ? "用手机镜头拍一帧看一眼" : "用电脑摄像头拍一帧看一眼", input: p.goal };
  return { name: p.cap.name, input: p.task };
}
function onWhereFix(p: { lat: number; lon: number; accuracyM?: number; datum?: "wgs84" | "gcj02"; atMs?: number }): void {
  acceptPhoneFix(p);
}

let workOutcomeNonce = 0;
let latestWorkOutcome: { state: "done" | "failed"; until: number } | null = null;
function playWorkOutcome(ok: boolean, what: string): void {
  const nowMs = Date.now();
  latestWorkOutcome = { state: ok ? "done" : "failed", until: nowMs + (ok ? 2600 : 3600) };
  broadcast({ type: "work_outcome", payload: { ok, what: what.slice(0, 60), nonce: ++workOutcomeNonce } });
  dispatchAllBehaviorTakeovers("work_outcome");
}

function activePetRuntime(): ConversationRuntime | undefined {
  if (clients.petSocket) {
    for (const target of takeoverDispatchTargets.values()) {
      if (target.socket === clients.petSocket) return target.runtime;
    }
  }
  for (const target of takeoverDispatchTargets.values()) return target.runtime;
  return undefined;
}

function currentWorkSpriteContext(runtime: ConversationRuntime, nowMs: number): WorkSpriteContext | undefined {
  const activeWork = ongoingProvider.current(runtime.key, "work_task");
  const outcome = latestWorkOutcome && nowMs < latestWorkOutcome.until ? latestWorkOutcome : undefined;
  if (!activeWork && !outcome) return undefined;
  return {
    ...(activeWork ? { startedAt: activeWork.startedAt } : {}),
    ...(outcome ? { outcome } : {}),
  };
}

function workOngoingKey(taskId: number): string {
  return `work:${taskId}`;
}

function syncOngoing(runtime: ConversationRuntime, nowMs: number): boolean {
  return applyCanonicalRuntimeStateEvent(
    runtime,
    RUNTIME_STATE_EVENT_TYPES.ongoingSynchronized,
    { ongoing: ongoingProvider.current(runtime.key) ?? null },
    {
      source: { kind: "system", deviceId: runtime.state.identity.deviceId },
      capturedAt: nowMs,
      receivedAt: nowMs,
    },
  ).changed;
}

function rehydrateWorkFacts(now = Date.now()): void {
  const back: { kind: "work_done" | "work_failed"; what: string; ok: boolean; at: number }[] = [];
  for (const t of listWorkTasks()) {
    if (t.status !== "done" && t.status !== "failed") continue;
    const at = Date.parse(t.endedAt || "");
    if (!Number.isFinite(at) || now - at > FACT_RECALL_WINDOW_MS) continue;
    back.push({ kind: t.status === "done" ? "work_done" : "work_failed",
      what: `${t.skillName}${t.input ? `（${t.input.slice(0, 50)}）` : ""}`, ok: t.status === "done", at });
  }
  for (const j of recentOwnJobs(FACT_RECALL_WINDOW_MS, now)) {
    const what = j.touched ? `我自己办的：${j.goal.slice(0, 60)}` : `我自己只查了查（没动东西）：${j.goal.slice(0, 60)}`;
    back.push({ kind: j.ok ? "work_done" : "work_failed", what, ok: j.ok, at: j.at });
  }
  back.sort((a, b) => a.at - b.at);
  for (const f of back) recordFact(f.kind, f.what, f.ok, f.at);
  if (back.length) {
    console.log(`[事实] 重启前办完的 ${back.length} 件活已填回事实层`
      + `（最近 ${FACT_RECALL_WINDOW_MS / 86400_000} 天内的；平时对话只看最近 ${FACT_WINDOW_MS / 3600_000} 小时）`);
  }
}

function startWorkRuntimeProjection(task: WorkTask, runtime: ConversationRuntime, nowMs = Date.now()): void {
  const prevKey = workTaskRuntimeKeys.get(task.id);
  if (prevKey === runtime.key) return;
  if (!prevKey) {
    recordFact("work_start", `${task.skillName}${task.input ? `（${task.input.slice(0, 50)}）` : ""}`, true);
  } else {
    const prevRt = conversationRuntimeStore.getByKey(prevKey);
    if (prevRt) {
      ongoingProvider.remove(prevRt.key, workOngoingKey(task.id));
      syncOngoing(prevRt, nowMs);
    }
  }
  const startedAt = Date.parse(task.startedAt);
  const goalStartedAt = Number.isFinite(startedAt) ? startedAt : nowMs;
  workTaskRuntimeKeys.set(task.id, runtime.key);
  ongoingProvider.upsert(runtime.key, {
    key: workOngoingKey(task.id),
    source: "work_task",
    ongoing: {
      id: workOngoingKey(task.id),
      kind: "work_task",
      label: task.skillName,
      status: "active",
      startedAt: goalStartedAt,
      updatedAt: nowMs,
      target: task.input || task.skillName,
      urgency: 0.8,
      source: "work_task",
    },
  });
  applyCanonicalRuntimeStateEvent(
    runtime,
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: { id: workOngoingKey(task.id), label: task.skillName } },
    {
      source: { kind: "capability", deviceId: runtime.state.identity.deviceId },
      capturedAt: nowMs,
      receivedAt: nowMs,
    },
  );
  syncOngoing(runtime, nowMs);
  refreshBehaviorDarkRun(runtime, "work_task_started", nowMs);
  dispatchBehaviorTakeover(runtime, "work_task_started", nowMs);
}

function finishWorkRuntimeProjection(task: WorkTask, nowMs = Date.now()): void {
  const runtimeKey = workTaskRuntimeKeys.get(task.id);
  if (!runtimeKey) return;
  workTaskRuntimeKeys.delete(task.id);
  const runtime = conversationRuntimeStore.getByKey(runtimeKey);
  if (!runtime) return;
  ongoingProvider.remove(runtime.key, workOngoingKey(task.id));
  const nextWork = ongoingProvider.current(runtime.key, "work_task");
  syncOngoing(runtime, nowMs);
  applyCanonicalRuntimeStateEvent(
    runtime,
    RUNTIME_STATE_EVENT_TYPES.workActivitySynchronized,
    { task: nextWork ? { id: nextWork.id, label: nextWork.label } : null },
    {
      source: { kind: "capability", deviceId: runtime.state.identity.deviceId },
      capturedAt: nowMs,
      receivedAt: nowMs,
    },
  );
  refreshBehaviorDarkRun(runtime, "work_task_finished", nowMs);
  dispatchBehaviorTakeover(runtime, "work_task_finished", nowMs);
}

const PRICE_IN_PER_M = 2;
const PRICE_OUT_PER_M = 8;

process.on("uncaughtException", (e) => console.error("[大脑] 未捕获异常（已忽略，继续运行）：", e));
process.on("unhandledRejection", (e) => console.error("[大脑] 未处理的 Promise 拒绝（已忽略）：", e));
registerShutdownHook("sqlite_wal_checkpoint", () => { checkpointAllSqliteDbs("TRUNCATE"); closeStateStore(); });
registerShutdownHook("miniskydive_stop", () => { void emergencyStopMiniSkydive(); killManagedMiniSkydiveDaemonSync(); });
registerShutdownHook("smarthome_hub", () => { stopSmartHomeHub(); });
registerShutdownHook("dsh_child", () => { closeDsh("大脑退出"); });
registerShutdownHook("brain_scheduler", () => { brainScheduler.stop(); });
for (const sig of ["exit", "SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    runGracefulShutdown(sig);
    if (sig === "SIGINT" || sig === "SIGTERM") {
      process.exit(0);
    }
  });
}
if (!apiKey) {
  console.error(`[大脑] ❌ 没读到 DEEPSEEK_API_KEY —— ${envHint()}`);
} else if (ENV_FILES.length) {
  console.log(`[密钥] 读自 ${ENV_FILES.join("、")}`);
}
console.log(searchEnabled() ? `[搜索] 联网搜索已开启 ✅（${searchProviders()}）` : "[搜索] 没有 DEEPSEEK_API_KEY 也没有 BOCHA_API_KEY，联网搜索关闭");
void logModelSetupHint();
console.log(toolsBanner());
{
  const hands = detectHands();
  const on = hands.filter((h) => h.enabled);
  const got = hands.filter((h) => h.installed && !h.enabled);
  console.log(
    `[手] 能用的：${on.map((h) => h.name).join("、") || "（一只都没点开）"}`
    + `${got.length ? `；装了但没点开：${got.map((h) => h.name).join("、")}` : ""}`
    + `${hands.some((h) => !h.installed) ? `；没装：${hands.filter((h) => !h.installed).map((h) => h.name).join("、")}` : ""}`,
  );
}
void reloadMcpServers().then((states) => {
  if (states.length) console.log(toolsBanner());
});
bootMiniSkydiveIfEnabled();
warmPcDeck();
setVisionChatSource({ baseUrl: CHAT_BASE_URL, apiKey: apiKey ?? "", model: CHAT_MODEL });
onKeysChanged(() => setVisionChatSource({ baseUrl: CHAT_BASE_URL, apiKey: apiKey ?? "", model: CHAT_MODEL }));
const CONTEXT_ROLLOUT_MODE = resolveContextRolloutMode(
  process.env.PARTITA_CONTEXT_MODE,
  process.env.PARTITA_CONTEXT_DARK_LAUNCH,
);
console.log(`[上下文] ContextAssembler 模式：${CONTEXT_ROLLOUT_MODE}`);

function buildSystemPrompt(name: string): string {
  return personaForPrompt(name);
}

function backedGist(v: unknown): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || /^(空串?|空|无|（\s*无\s*）|null|none|n\/?a)$/i.test(s)) return "";
  if (selfGistIsBacked(s, workBusy())) return s;
  console.log(`[记忆·对账] 这句声称做完了，可账上一件真动过的事都没有 → 不记：「${s.slice(0, 60)}」`);
  return "";
}
const ENV_FACT_BOUNDARY = "【环境事实边界·铁律】窗口/视频标题只证明标题字面写了什么，以及一个很粗的活动类别；标题没写出的比分、输赢、人物正在做的具体操作、视频正在播放到的内容、作者真实观点、用户现实动作/表情/声音/天气地点等细节，都不是事实，不能断言。可以做温和常识联想，但必须是用户短时间内不容易一眼拆穿的宽泛联想；凡是用户正在看、经常见到、熟知、能立刻核对的细节，一律别编。";
void localModelStatus().then((st) => {
  console.log(`[判断器] 判断走${st.judgeOn ? "本机小模型" : "云端"}${st.judgeOn ? `——${st.note}` : ""}`);
  if (st.judgeOn && !st.running) console.warn("[判断器] ⚠ 说好用本机小模型，但 ollama 没在跑——这段时间全走云端（控制台⚙️设置里可以起它）");
});
const OWN_JOB_NAME = "我自己办的";

function lastWorkForJudge(): { name: string; input: string; ok: boolean; at: number } | null {
  const last = lastWorkRun();
  const t = last ? listWorkTasks().find((x) => String(x.id) === last.taskId) : undefined;
  const booked = last && t ? { name: t.skillName, input: t.input.slice(0, 200), ok: last.ok, at: last.at } : null;
  const own = lastOwnJob();
  if (own && (!booked || own.at > booked.at)) {
    const input = `${own.goal.slice(0, 200)}${own.ok && !own.touched ? "（那一趟只查了查，没动东西）" : ""}`;
    return { name: OWN_JOB_NAME, input, ok: own.ok, at: own.at };
  }
  return booked;
}

const quietReports = new Set<number>();
const dshPlaceOfTask = new Map<number, string>();
const promiseOfTask = new Map<number, string>();

function holdDshJob(goal: string): OpenJob {
  const j: OpenJob = { goal: goal.slice(0, 300), lastAt: Date.now(), did: [], running: true, stopped: false };
  lastWork.lastDshJob = j;
  return j;
}

function settleDshJob(j: OpenJob, r: { stopReason: string; facts: { paths: string[]; commands: string[] } } | null): void {
  j.running = false;
  j.lastAt = Date.now();
  j.stopped = r?.stopReason === "cancelled";
  if (r) {
    j.did = [
      ...r.facts.paths.map((p) => `碰过 ${p}`),
      ...r.facts.commands.map((c) => `跑过 ${c.replace(/\s+/g, " ").slice(0, 60)}`),
    ].slice(-6);
  }
  if (!lastWork.lastDshJob?.running) lastWork.lastDshJob = j;
}

function openJobForJudge(now = Date.now()): { goal: string; did: string; done: boolean } | null {
  return openJobView(lastWork.lastDshJob, now);
}

function expirePending(): void {
  if (askState.pending && Date.now() - askState.pending.at > PENDING_FRESH_MS) setPending(null);
}

function routeJobHint(): string {
  const now = Date.now();
  const open = openJobForJudge();
  const last = lastWorkForJudge();
  const gui = recentMiniSkydiveJob(now, 3 * 60_000);
  const sessHint = formatActionSessionHint(now);
  const showSess = sessHint && (!gui || !sessHint.includes("[cap.skydive]"));
  return [
    gui
      ? gui.active
        ? `桌面视觉操控（MiniSkydive）正在执行：「${gui.goal.slice(0, 100)}」`
        : gui.paused || gui.ok === false
          ? `桌面视觉操控（MiniSkydive）刚刚暂停/未完成：「${gui.goal.slice(0, 100)}」${gui.summary ? `（原因：${gui.summary.slice(0, 140)}；不要假装已完成，也不要在条件未变时盲目重复答应）` : ""}`
          : `桌面视觉操控（MiniSkydive）刚刚完成：「${gui.goal.slice(0, 100)}」${gui.summary ? `（${gui.summary.slice(0, 100)}）` : ""}`
      : "",
    showSess ? sessHint : "",
    open ? `手上：${open.goal.slice(0, 120)}${open.did ? `（做过：${open.did.slice(0, 120)}）` : ""}${open.done ? "，刚收场" : ""}` : "",
    last ? `上一件：${last.name}｜${last.input.slice(0, 120)}（${last.ok ? "成了" : "没成"}）` : "",
  ].filter(Boolean).join("；");
}

async function workDecisionFor(want: string): Promise<WorkDecision> {
  const route = await routeTurn(want, "", routeEnvNow("", false, routeJobHint()), false);
  if (!route) return { do: "none" };
  const cap = route.act?.cap === "mcp" ? await pickMcpCap(judgeChat, route.act.arg || want, mcpCapabilities()) : null;
  return routeToWork(route, { userText: want, skills: listWorkSkills(), resolveOpen: (q) => resolveOpenTarget(q), isAgentHub: isAgentHubWorkSkill, mcpCap: cap }).decision;
}
function openSkillFor(t: OpenTarget): WorkSkill {
  return {
    id: `${OPEN_SKILL_PREFIX}:${t.kind}`, name: `打开${t.name}`, desc: "", kind: "app",
    target: t.target, cwd: "", confirm: false, timeoutSec: 0, updatedAt: "",
  };
}
function askFirst(skill: WorkSkill, input: string, why: string, extra = ""): string {
  setPending({ kind: "skill", skill, input, at: Date.now() });
  return `【干活·先确认】${why}。这轮【先别当成已执行】，用你自己的口气跟主人确认一句（比如"要我现在就去弄吗？"），等他答应了才会真的动手。${extra}`;
}

function capabilityLine(): string {
  const bits: string[] = [];
  for (const t of availableTools()) {
    if (t.id === "work") continue;
    bits.push(`${t.name}${t.detail ? `（${t.detail()}）` : ""}`);
  }
  const hubCfg = getSmartHomeHubConfig();
  const adoptedSmart = listAdoptedSmartDevices();
  if (hubCfg.tokenSet || adoptedSmart.length > 0) {
    const names = adoptedSmart.map((d) => d.alias).join("、");
    bits.push(
      `本地 Home Assistant 智能家居中枢（由你本机运行并持有管理权限，内置 800+ 官方生态：涂鸦/米家/HomeKit/Aqara/Matter/易来/Hue/SwitchBot/ESPHome/Shelly/蓝牙等；支持在对话或控制台直接发起任意生态扫码/网页授权/配对码接入、扫描接管新设备、控灯/插座/充电口/传感器、一句话建场景${names ? `；当前已接管：${names}` : ""}）`,
    );
  }
  const skills = listWorkSkills().filter((k) => !k.fallback);
  const hand = fallbackSkill();
  const lines = [`【你手上有什么】${bits.join("、") || "（暂时什么都没有）"}`];
  if (skills.length) {
    lines.push(`主人给你登记过的活：${skills.map((k) => `「${k.name}」${k.desc ? `（${k.desc}）` : ""}`).join("；")}`);
  }
  lines.push("★这些杂活——建文件、改文件、读一堆东西、整理资料——**你自己就办得到**，"
    + "不用先有别人。主人让你办这类事的时候别说\"我没这个能力\"。");
  if (hand) {
    lines.push(`另外主人还给你留了一只**外援**「${hand.name}」：你自己试过之后确实啃不动的大活，可以转给它。`
      + `⚠ 它是【锦上添花】，不是你的底气——底气是上面那句。`);
  }
  lines.push(
    "★怎么用：**你不用也不能自己去调它们**，更不许自己拼命令行。主人开口要办的时候，"
    + "你只管听懂、应一声，系统会替你把活派出去；办没办成，系统会另外告诉你。"
    + "**在系统告诉你之前，一个字都不能说得像已经办完了。**",
  );
  return lines.join("\n");
}

let lastAskedWant = { key: "", at: 0 };

const HANDOFF_DIR = ".partita";
const HANDOFF_FILE = ".partita/对话背景.md";
function writeHandoff(dir: string, want: string, runtime: ConversationRuntime): string {
  if (!dir || !fs.existsSync(dir)) return "";
  try {
    fs.mkdirSync(path.join(dir, HANDOFF_DIR), { recursive: true });
    const recent = runtime.history.filter((m) => m.role !== "system").slice(-12)
      .map((m) => `${m.role === "user" ? "主人" : "你"}：${String(m.content).slice(0, 800)}`).join("\n");
    const last = lastWorkForJudge();
    const lastPart = last
      ? `\n# 上一件活（主人说"那个""再试试"时多半指的是这件）\n\n`
        + `- 交代的是：${last.input}\n- 结果：${last.ok ? "办成了" : "**没办成**"}\n`
      : "";
    const book = buildHandbook({
      builtin: BUILTIN_SKILLS,
      hands: detectHands().filter((h) => h.enabled).map((h) => h.name),
      lore: allLore(12).map((n) => n.note),
      cwd: dir,
    });
    const body = `${book}\n---\n\n# 这次要办的事\n\n${want}\n${lastPart}\n# 刚才的对话（供参考，可能用得上也可能用不上）\n\n${recent || "（没有）"}\n`;
    fs.writeFileSync(path.join(dir, HANDOFF_FILE), body, "utf8");
    return HANDOFF_FILE;
  } catch { return ""; }
}

function expandReference(want: string): string {
  if (!looksLikeReference(want)) return want;
  const last = lastWorkForJudge();
  if (!last?.input) return want;
  console.log(`[能力] 「${want}」是个指代 → 就地补成上一件活：「${last.input.slice(0, 40)}」`);
  return `${last.input}（主人这次说的是"${want}"，指的就是这件事）`;
}

function installGate(want: string): string {
  const target = handFromText(want);
  if (target) {
    if (alreadyInstalled(target.id)) {
      return `【已经有了】主人像是想让你装「${target.name}」，可这只手你机器上**已经有了**。`
        + `跟他说一声就行，别再装一遍。`;
    }
    const plan = installPlan(target.id);
    if (plan) {
      setPending({ kind: "handInstall", plan, want, at: Date.now() });
      console.log(`[装手] 主人点名要「${plan.hand.name}」→ 提议装（${plan.command}）`);
      return `【装得上·等你点头】主人想让你装「${plan.hand.name}」——${plan.hand.good}。`
        + `你知道怎么装它（这是你出厂就认得的手，包名是核对过的）。`
        + `用你自己的口气说【这个你会装】、【装上能干嘛】，然后问他要不要现在装。`
        + `⚠ 这轮【什么都还没装】，等他点头才装。`;
    }
  }
  console.log(`[装手] 「${want.slice(0, 40)}」要装的东西不在出厂清单里`);
  return "";
}

async function installGateWhenNone(userText: string, runtime?: ConversationRuntime): Promise<string> {
  const gate = installGate(userText);
  if (gate) return gate;
  return unknownInstall(userText, runtime);
}

async function installViaDsh(want: string, runtime: ConversationRuntime, said = ""): Promise<string | null> {
  const kind = fetchKind(said, want);
  console.log(`[装手] 交给 dsh（${kind === "download" ? "只下文件，不装" : "装东西"}）：「${(said.trim() || want).slice(0, 40)}」`);
  return runWithDshHere(want, said, runtime, { rules: fetchRules(kind) });
}

async function unknownInstall(want: string, runtime?: ConversationRuntime, said = ""): Promise<string> {
  const kind = fetchKind(said, want);
  const hand = fallbackSkill();
  if (!runtime) {
    return `【装不了·说实话】主人像是要你装个东西，可这会儿你既不认得它、也没法动手。`
      + `⚠ **绝不许答应**：别说"我去查查""装好了喊你"。老实讲你现在弄不了，问他能不能给个准确的名字。`;
  }
  const task = `${briefHead(said, want)}${fetchRules(kind)}`;
  const askedAgain = Boolean(lastAskedWant.key && Date.now() - lastAskedWant.at < 15 * 60_000
    && sameInstallTarget(lastAskedWant.key, want));
  const route = { hasHand: Boolean(hand), askedSameTargetRecently: askedAgain };
  if (hand && routeUnknownInstall({ ...route, selfGaveUp: false }) === "hand_now") {
    lastAskedWant = { key: "", at: 0 };
    setPending(null);
    const ctx = writeHandoff(hand.cwd, want, runtime);
    const t = startWorkTask(hand, `${task}${ctx ? `（这次的对话背景我写在工作目录的 ${ctx} 里了，需要就去读）` : ""}`, "chat");
    startWorkRuntimeProjection(t, runtime);
    spendEnergy(SPEND.work, `干活·${hand.name}`);
    console.log(`[装手] 这件事已经问过一次了 → 不再问，直接让「${hand.name}」去查了装`);
    return `【干活·已动手】这件事你已经问过主人一次了，他又说了一遍，那就是要你装——`
      + `你已经让「${hand.name}」去查官方装法并动手了，**刚开始跑**，还要一会儿。`
      + `⚠ 你仍旧【不认识】这个东西，所以别装懂：说清楚是让它去查了再装，查不到会回来告诉他。`
      + `这一轮只应一声，**别说"装好了""搞定了"**，也别编结果。`;
  }
  const mine = await installViaDsh(want, runtime, said);
  if (mine) return mine;
  if (!hand) return dshDownNote(want);
  lastAskedWant = { key: want.slice(0, 60), at: Date.now() };
  console.log(`[装手] 「${want.slice(0, 40)}」dsh 没走通 → 问主人要不要交给外援「${hand.name}」`);
  const verb = kind === "download" ? "下" : "装";
  return askFirst(hand, task,
    `主人想让你${kind === "download" ? "把一个文件下下来" : "装个东西"}（${want}）。你自己动手的那一层**这会儿没起来**`
    + `（不是能力问题，原因在日志里）；不过主人留了外援「${hand.name}」，它能联网查、能跑命令，这件事它接得住`,
    `⚠ 说清是【你这边这会儿没起来】，别说"我没这能力""我不认得它"。这轮【什么都还没${verb}】，等他点头才动。`);
}

const RETRACT_HEAD = "（……等一下，我得把话收回来";

const WORK_SYNC_BUDGET_MS = 6000;

function workBusy(): boolean { return dshBusy(); }

async function applyDshReply(
  p: { askId: string; what: string; jobId: number; cwd: string }, said: string, runtime?: ConversationRuntime,
): Promise<string> {
  const v = await decideRevise(judgeChat, { asked: `我得${p.what}，行吗？`, said });
  console.log(`[dsh闸门] 主人这句判成「${v}」：${said.slice(0, 40)}`);
  if (v === "unrelated") {
    return `【他说的像是别的事】主人刚才那句跟"${p.what}"对不上，`
      + `你还等着他答复呢。⚠ **别当成他答应了，也别当成他拒绝了**，`
      + `更别去动那件活。接住他这句话，顺口把刚才那个问题再轻轻提一次。`;
  }
  if (v === "reject") return answerDshPermit(p, false);
  answerDshPermit(p, false);
  const stopped = await cancelDsh("主人改主意了", p.jobId);
  console.log(`[dsh闸门] 改主意 → ${stopped ? "已打断" : "没活可打断"}，按新交代重来：${said.slice(0, 40)}`);
  if (runtime) void applyLack(said, runtime, said, p.cwd);
  return `【改主意了·已照办】主人不要刚才那个做法（${p.what}），他说的是：「${said}」。`
    + `你已经把手上那一趟停了，**正按他这句重新在办**。`
    + `⚠ 这一轮什么都还没做完——只应一声，**别说"好了"**，也别编结果。`;
}

function answerDshPermit(p: { askId: string; what: string }, allow: boolean): string {
  setPending(null);
  const ok = answerAsk(p.askId, allow ? "allow" : "reject");
  console.log(`[dsh闸门] 主人${allow ? "放行" : "没放行"}：${p.what}${ok ? "" : "（可那次请求已经过期了）"}`);
  if (!ok) {
    return `【放行·晚了一步】主人刚答复的那件事（${p.what}）**已经过了等他的时限**，那一趟按没放行收场了。`
      + `⚠ 别说"这就去弄"。老实讲刚才等超时了，问他要不要重来一次。`;
  }
  return allow
    ? `【放行了】主人同意让你${p.what}，活已经接着在跑。只回一两个字的应答（"好嘞""收到"），`
      + `**不提进度、不说做没做完、不说"还没回"**，也别说"好了""弄完了"；跑完会另外报给他。`
    : `【没放行】主人不让${p.what}。轻轻应一声就好，**别再劝、别换个说法再问一遍**。`;
}

function dshWorkspace(want: string, said: string): string {
  const last = lastWorkForJudge();
  const carried = last?.input
    ? carryPlaceOver(want, said, last.input, sameInstallTarget(last.input, want))
    : want;
  const named = namedPlaceIn(said) || namedPlaceIn(carried) || namedPlaceIn(want);
  const dir = named ? workspaceOf(named, pathKind) : "";
  if (dir) {
    try { fs.mkdirSync(dir, { recursive: true }); return dir; } catch {  }
  }
  if (!/桌面/.test(`${said}\n${carried}`)) {
    const out = outputDir();
    try { fs.mkdirSync(out, { recursive: true }); return out; } catch {  }
  }
  return workRoots()[0] || process.cwd();
}

function pathKind(p: string): "dir" | "file" | "none" {
  try { return fs.statSync(p).isDirectory() ? "dir" : "file"; } catch { return "none"; }
}

function dshDownNote(want: string): string {
  console.log(`[dsh] 「${want.slice(0, 40)}」没走通，手边也没有外援 → 老实说这会儿动不了手`);
  return `【干活·这会儿动不了手】主人让你${want}。你动手的那一层刚才**没起来**（原因只在日志里，别念给他听）。`
    + `这件事**一步都还没做**。老实说这会儿动不了手、晚点可以再试一次。`
    + `⚠ 别说"我没这能力""办不到"——不是能力问题；也别答应"弄好了喊你"，更别编结果。`;
}

function workSituation(now = Date.now()): string {
  if (process.env.PARTITA_WORK_SITUATION === "0" || privacyOn()) return "";
  try {
    const o = ownerStateNow(now);
    const doing = o.basis !== "none" && o.freshness !== "gone" ? o.label : "";
    const goals = ownerGoalsNow(openTodos(), now).filter((g) => g.source !== "待办").map((g) => g.statement);
    return situationBlock(doing, goals);
  } catch { return ""; }
}

async function workObserved(said: string, now = Date.now()): Promise<string> {
  if (process.env.PARTITA_WORK_OBSERVED === "0" || privacyOn() || !said.trim()) return "";
  try {
    const a = askedAboutObserved(said);
    const asked = a.channel ? { ...a, asked: true } : a;
    const qvec = embedReady() ? await embedText(said) : null;
    const items = observedForRecall(a.asked ? a.channel : undefined).map((it) => ({ ...it, lastRecalledAt: null }));
    const picks = pickObserved(items, { bigrams: queryBigramsOf(said), vec: qvec, asked, now, proactive: false, targetModel: "cloud" });
    const lines = picks.map((p) => formatObserved(p, episodeTimeLabel({ created_at: new Date(p.item.fromMs).toISOString(), happened_at: "", time_note: "" })));
    const mine = a.mine ? recentOwnerMatters(3).map((e) => e.content) : [];
    const block = observedBlockForWork(lines, mine);
    if (block) console.log(`[dsh] 带上可能相关的见闻 ${lines.length} 条${mine.length ? ` + 他的事 ${mine.length} 条` : ""}`);
    const raw = asked.channel ? workTranscript(picks[0]?.item.id) : "";
    return block + (raw ? `\n${raw}` : "");
  } catch { return ""; }
}

function workTranscript(observedId: string | undefined): string {
  if (!observedId || process.env.PARTITA_WORK_TRANSCRIPT === "0") return "";
  const it = getObserved(observedId);
  if (!it || (it.channel !== "meeting" && it.channel !== "media")) return "";
  const PAD = 60_000;
  const pieces = screenrecPieces(it.fromMs - PAD)
    .filter((p) => p.atMs <= it.toMs + PAD)
    .filter((p) => (it.channel === "meeting" ? isMeetingPiece(p) : !p.self));
  const hm = (ms: number) => new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: getAppTimeZone() });
  const text = transcriptForWork(pieces, `${it.doing || it.sourceLabel || "那一段"}，${hm(it.fromMs)}–${hm(it.toMs)}`, hm);
  if (text) console.log(`[dsh] 带上那一段的原始转写（${pieces.length} 小块）`);
  return text;
}

const dshAskTurn = oneAtATime();

async function runWithDshHere(
  want: string,
  said: string,
  runtime?: ConversationRuntime,
  opts: {
    intoCwd?: string;
    rules?: string;
    wechatChatId?: string;
    promiseGoalId?: string;
    onSettled?: (res: { ok: boolean; cancelled?: boolean; text: string; writtenPaths: string[] }) => void;
  } = {},
): Promise<string | null> {
  const cwd = opts.intoCwd || dshWorkspace(want, said);
  const past = capsForTask(`${said} ${want}`)
    .flatMap((c) => loreFor(c).map((n) => n.note))
    .filter((n, i, a) => n && a.indexOf(n) === i)
    .slice(0, 4);
  if (past.length) console.log(`[dsh] 带上 ${past.length} 条相关老经验`);
  const situation = workSituation();
  if (situation) console.log("[dsh] 带上他眼下的情况（在做什么 / 这阵子在忙什么）");
  const observed = await workObserved(said.trim() || want);
  const fileLine = await chatFileBriefLine(`${said} ${want}`, opts.wechatChatId);
  if (fileLine) console.log("[dsh] 带上一个微信聊天文件（已取到本地）");
  const sessionLine = sessionBriefLine(`${said} ${want}`);
  if (sessionLine) console.log("[dsh] 带上一场课 / 会的总结和全文位置");
  const wxData = wechatDataBrief(`${said} ${want}`);
  if (wxData) console.log("[dsh] 带上他的微信数据在哪（只读）");
  const whereFix = currentWhere();
  const whereabouts = privacyOn() ? privateWhereBlock(`${said} ${want}`) : whereaboutsBlock(`${said} ${want}`, whereFix, Date.now(), said.trim() || want);
  if (whereabouts) console.log(`[dsh] 带上他在哪（说了附近 / 周围；${privacyOn() ? "隐私模式：不给位置" : whereFix ? `按${whereFix.source}` : "不知道在哪"}）`);
  refreshPetToolsState();
  const tplBlock = templateReferenceBlock(`${said} ${want}`);
  const filesHelp = [
    habitsBlock(`${said} ${want}`),
    tplBlock,
  ].filter(Boolean).join("\n\n");
  if (filesHelp) console.log(`[dsh] 带上他的放置 / 起名习惯${tplBlock ? " + 历史同类参考模板" : ""}`);
  const workKbBundle = collectWorkKnowledge(`${said} ${want}`);
  const workKbBlock = formatWorkKnowledgeForDsh(workKbBundle);
  if (workKbBlock) console.log(`[dsh] 带上收藏与本机参考线索（Rana ${workKbBundle.rana.length} 条 + 本地文件 ${workKbBundle.files.length} 份）`);
  const activeRules = recallRulesHybrid(`${said} ${want}`, null, 2, { allowShort: true, maxShort: 1 });
  const ruleBlock = activeRules.length
    ? `【当前生效的规则/约定】\n${activeRules.map((r) => `· ${r.scope === "short" ? "[短期] " : ""}${r.topic}：${r.content}`).join("\n")}`
    : "";
  const goal = briefHead(said, want).trim()
    + (situation ? `\n\n${situation.trim()}` : "")
    + (filesHelp ? `\n\n${filesHelp}` : "")
    + (workKbBlock ? `\n\n${workKbBlock}` : "")
    + (observed ? `\n\n${observed.trim()}` : "")
    + (fileLine ? `\n\n${fileLine}` : "")
    + (sessionLine ? `\n\n${sessionLine}` : "")
    + (wxData ? `\n\n${wxData}` : "")
    + (whereabouts ? `\n\n${whereabouts}` : "")
    + (ruleBlock ? `\n\n${ruleBlock}` : "")
    + (opts.rules ? `\n\n${opts.rules}` : "")
    + (past.length ?`\n\n【以前在这类事上踩过的坑】\n${past.map((n) => `· ${n}`).join("\n")}` : "");
  let askedThisRun = false;
  const backup = backupConfig();
  const granted: string[] = seedGrants(cwd, namedPlaceIn(want), namedPlaceIn(said), backup.on ? backup.dir : "");
  if (sessionLine) granted.push(sessionTextsDir());
  console.log(`[dsh] 交给它办：「${(said.trim() || want).slice(0, 40)}」｜工作目录 ${cwd}`);
  const task = startDshTask(said.trim() || want, "chat", cwd);
  if (runtime) startWorkRuntimeProjection(task, runtime);
  const heldJob = holdDshJob(said.trim() || want);
  dshPlaceOfTask.set(task.id, cwd);
  if (opts.promiseGoalId) promiseOfTask.set(task.id, opts.promiseGoalId);
  let jobId = 0;
  const tag = (): string => {
    const others = dshJobs().filter((j) => j.id !== jobId).map((j) => j.cwd);
    return others.length ? `${placeLabel(cwd, others)}那边：` : "";
  };

  const started = startDsh({
    goal, cwd, owner: said.trim() || want,
    hooks: {
      onSay: (line) => {
        broadcastExcept({ type: "system", payload: { text: `🔧 ${tag()}${line}` } }, clients.petSocket);
        const short = stepForPet(line);
        if (short && clients.petSocket) send(clients.petSocket, { type: "work_step", payload: { text: tag() + short } });
      },
      onAsk: async (a) => {
        const v = decidePermit({
          facts: a.facts, level: autoLevel(),
          workspace: cwd, granted: [...granted, ...activeGrantScopes()], askedThisRun, outboundAsk: backupConfig().outboundAsk,
          privacyOn: privacyOn(),
        });
        if (v.plan === "auto") {
          console.log(`[dsh闸门] 放行（${v.why}）：${a.title}`);
          recordPermitEvent({ at: Date.now(), title: a.title, plan: "auto", why: v.why, outcome: "auto" });
          return "allow";
        }
        if (permitJudgeOn() && canJudge({ why: v.why, plan: v.plan, command: a.facts.command, path: a.facts.path, targets: targetsOf(a.facts), workspace: cwd })) {
          const j = await judgePermit(cloudJudge, { task: (want || said).trim(), title: a.title, command: a.facts.command, path: a.facts.path, why: v.why, workspace: cwd });
          if (j) {
            console.log(`[dsh闸门] 模型看过放行（${v.why}）：${a.title}｜${j.reason}`);
            recordPermitEvent({ at: Date.now(), title: a.title, plan: v.plan, why: `模型放行：${j.reason}`, outcome: "auto" });
            if (v.grantOnYes && !granted.includes(v.grantOnYes)) granted.push(v.grantOnYes);
            broadcast({ type: "idle_thought", payload: { text: `${tag()}${a.spoken}——我看了是这件活该做的，先放行了（${j.reason}）`, emotion: "neutral" } });
            return "allow";
          }
          console.log(`[dsh闸门] 模型拿不准 → 照旧问他：${a.title}`);
        }
        askedThisRun = true;
        console.log(`[dsh闸门] ${v.plan === "floor" ? "硬地板" : "要问"}｜${v.why}｜${a.title}`);
        const out = await dshAskTurn(async () => {
          if (a.signal?.aborted) return "cancelled" as const;
          setPending({ kind: "dshPermit", askId: a.toolCallId, what: a.title, at: Date.now(), jobId, cwd });
          const line = `${tag()}${askLine(a.spoken, v)}`;
          floor.request({
            key: "dsh:ask", policy: "must",
            say: () => { if (clients.petSpeak) clients.petSpeak(line); else broadcast({ type: "system", payload: { text: `🔓 ${line}` } }); },
            fallback: () => broadcast({ type: "system", payload: { text: `🔓 ${line}` } }),
          }, Date.now());
          const r = await askOwner(a.toolCallId, a.signal);
          const cur = currentPending();
          if (cur?.kind === "dshPermit" && cur.askId === a.toolCallId) setPending(null);
          return r;
        });
        if (out === "allow" && v.grantOnYes && !granted.includes(v.grantOnYes)) {
          granted.push(v.grantOnYes);
          console.log(`[dsh闸门] 这趟往后不再为「${v.grantOnYes}」问第二遍`);
        }
        recordPermitEvent({
          at: Date.now(),
          title: a.title,
          plan: v.plan,
          why: v.why,
          outcome: out === "reject" ? "deny" : out,
          ...(v.grantOnYes ? { scope: v.grantOnYes, tier: "this_run" as const } : {}),
        });
        broadcast({ type: "work_grants", payload: workGrantsView() });
        console.log(`[dsh闸门] 主人的答复：${out}`);
        return out;
      },
    },
  });
  jobId = started.id;

  let slowReplied = false;
  const run = started.done.then((r) => {
    console.log(`[dsh] 收场=${r.stopReason}｜它说：${r.text.slice(0, 80)}`);
    const touched = r.facts.paths.map((p) => path.resolve(cwd, p));
    noteDshRun({ start: Date.parse(task.startedAt) || Date.now(), end: Date.now(), cwd, paths: touched });
    refreshFilePaths(touched);
    settleDshJob(heldJob, r);
    if (r.stopReason === "cancelled") {
      console.log("[dsh] 这一趟是主人叫停的 → 不记失败、不汇报");
      dshPlaceOfTask.delete(task.id);
      const pid = promiseOfTask.get(task.id);
      if (pid) closePetGoal(pid, "dropped");
      promiseOfTask.delete(task.id);
      dismissMatchingPromises(said.trim() || want);
      cancelWorkTask(task.id);
      finishWorkRuntimeProjection(task);
      try { opts.onSettled?.({ ok: false, cancelled: true, text: "", writtenPaths: [] }); } catch {  }
      return r;
    }
    if (resultSpeaker("finished", !slowReplied) === "reply") quietReports.add(task.id);
    const written = filesWrittenDuring(r.facts.paths, Date.parse(task.startedAt));
    writtenOfTask.set(task.id, written);
    endDshTask(task, r.stopReason === "end_turn", r.text.slice(0, 800));
    finishWorkRuntimeProjection(task);
    try { opts.onSettled?.({ ok: r.stopReason === "end_turn", text: r.text.slice(0, 800), writtenPaths: written }); } catch {  }
    learnLater(judgeChat, {
      capId: runCap(r.facts), capName: "自己动手",
      description: "桌宠自己交给 dsh 办的活",
      task: (said.trim() || want).slice(0, 200),
      usedArgs: r.facts.commands.slice(0, 6).join(" ; ").slice(0, 400),
      ok: r.stopReason === "end_turn",
      outcome: r.text.slice(0, 1200),
      retries: r.retries,
    });
    return r;
  }, (e: unknown) => {
    const raw = e instanceof Error ? e.message : String(e);
    console.log(`[dsh] 这条路没走通：${raw}`);
    settleDshJob(heldJob, null);
    if (resultSpeaker("crashed", !slowReplied) === "reply") quietReports.add(task.id);
    dshPlaceOfTask.delete(task.id);
    const failedPid = promiseOfTask.get(task.id);
    if (failedPid) closePetGoal(failedPid, "dropped");
    promiseOfTask.delete(task.id);
    writtenOfTask.delete(task.id);
    runRowOfTask.delete(String(task.id));
    endDshTask(task, false, "这一趟中断了（原因只在日志里）");
    finishWorkRuntimeProjection(task);
    try { opts.onSettled?.({ ok: false, text: "这一趟中断了", writtenPaths: [] }); } catch {  }
    return null;
  });

  const raced = await Promise.race([
    run.then((r) => ({ kind: "done" as const, r })),
    new Promise<{ kind: "slow" }>((res) => setTimeout(() => { slowReplied = true; res({ kind: "slow" }); }, WORK_SYNC_BUDGET_MS)),
  ]);

  if (raced.kind === "slow") {
    if (dshJobs().find((j) => j.id === jobId)?.state === "queued") {
      return `【干活·排上了】主人这件事**记下了**，但同一个地方手上还有一件没办完，`
        + `这件**排在它后面、还没开始**。这一轮只应一声（"记下了，前面那件弄完就接着弄"），`
        + `**别说"在弄了"，更别说"好了"**——跑完了它会另外报给他。`;
    }
    return `【干活·已动手】主人这件事**已经在办了**，还没跑完。这一轮只应一声，`
      + `**别说"好了"**，也别编结果——跑完了它会另外报给他。`;
  }
  const r = raced.r;
  if (!r) return null;
  if (r.stopReason === "cancelled") {
    return `【停下了】这件活刚派出去就停了——是主人让停的。应一声就行，**别说办好了**。`;
  }
  return `【干活·已经办完·结果另报】主人让你${want}，这件事**已经办完了**，结果马上单独报给他（那一句会说清办成没有、东西在哪）。`
    + `这一轮只轻轻应一声（"好嘞"那类），**别自己报结果**，也**别说"这就去办""在弄了"**——已经弄完了。`;
}

function withCarriedPlace(want: string, said: string): string {
  const last = lastWorkForJudge();
  if (!last?.input) return want;
  const next = carryPlaceOver(want, said, last.input, sameInstallTarget(last.input, want));
  if (next !== want) console.log(`[能力] 这次没说放哪，上一件活点的是「${namedPlaceIn(last.input)}」→ 接上`);
  return next;
}

async function applyLack(want: string, runtime?: ConversationRuntime, said = "", intoCwd = ""): Promise<string> {
  want = withCarriedPlace(want, said);
  if (looksLikeInstall(want)) {
    const gate = installGate(want);
    if (gate) return gate;
    return unknownInstall(want, runtime, said);
  }

  const vague = wantTooVague(want);
  if (vague) {
    console.log(`[能力] 「${want.slice(0, 40)}」${vague}→ 不动手，问一句`);
    return `【干活·话没说全】主人这句话（${want.slice(0, 60)}）没说清要办什么——${vague}。`
      + `⚠ **别动手，也别答应**：这一轮你什么都没做。用你自己的口气问一句他到底想让你做哪件事。`;
  }
  want = expandReference(want);
  const nearSaid = said.trim() || want;
  if (runtime && saysNear(`${nearSaid} ${want}`) && !needWhereAsk(`${nearSaid} ${want}`, currentWhere(), nearSaid)) console.log(`[位置] 说了附近，不用问：${nearNamedPlace(nearSaid) ? "他话里点了地方" : `按${currentWhere()?.source}`}`);
  if (runtime && !intoCwd && !privacyOn() && needWhereAsk(`${nearSaid} ${want}`, currentWhere(), nearSaid)) {
    setPending({ kind: "whereAsk", want, said, at: Date.now() });
    console.log(`[位置] 说了附近，可不知道他这会儿在哪 → 先问一句：${(said || want).slice(0, 40)}`);
    return "【干活·先问一句】他要找的是「附近 / 周围」的，可你不知道他这会儿在哪。只问他一句「按哪儿找？」（越短越好），"
      + "这一轮什么都没做，绝不说「这就去」「在找了」—— 他报了地方，系统才会真去办。"
      + "⚠ 就算你记得他以前在哪（学校 / 家 / 上次说的地方），也别拿来用、别替他说出来 —— 他这会儿可能不在那儿，问他就好。";
  }

  if (runtime) {
    let into = intoCwd;
    let revised = "";
    const live = into ? [] : dshJobs();
    if (live.length) {
      const v = await decideFollowUp(judgeChat, {
        jobs: live.map((j) => ({ goal: j.goal, place: j.cwd })),
        said: said || want,
      });
      if (v.kind === "revise") {
        const j = live[v.job];
        into = j.cwd;
        revised = j.goal;
        console.log(`[dsh] 手上 ${live.length} 件，主人这句在改「${j.goal.slice(0, 30)}」→ 停那一趟，回同一个会话按新交代重来`);
        await cancelDsh("主人改口了", j.id);
      } else {
        console.log(`[dsh] 手上 ${live.length} 件，主人这句是另一件 → 不打断，照常派：${(said || want).slice(0, 30)}`);
      }
    }
    const viaDsh = await runWithDshHere(want, said, runtime, { intoCwd: into });
    if (viaDsh && revised) {
      return `【改主意·已照办】主人这句是在改手上那件（${revised.slice(0, 40)}）。原来那趟**已经停了**，`
        + `正按他这句在同一个会话里重做。⚠ 别说"我看看能不能拦下来"——已经拦下来了。\n${viaDsh}`;
    }
    if (viaDsh) return viaDsh;
    if (!fallbackSkill()) return dshDownNote(want);
    console.log(`[dsh] 「${want.slice(0, 40)}」没走通 → 往下交给主人登记的外援`);
  }

  const hand = fallbackSkill();
  if (hand) {
    if (runtime && grants.has(hand.id, Date.now())) {
      const ctx0 = writeHandoff(hand.cwd, want, runtime);
      const t0 = startWorkTask(hand, `${want}${ctx0 ? `（这次的对话背景我写在工作目录的 ${ctx0} 里了，需要就去读）` : ""}`, "chat");
      startWorkRuntimeProjection(t0, runtime);
      grants.use(hand.id, Date.now());
      spendEnergy(SPEND.work, `干活·${hand.name}`);
      console.log(`[能力] 主人刚点过头（还剩 ${grants.left(hand.id, Date.now())} 次）→ 直接让「${hand.name}」去办`);
      return `【干活·已动手】主人刚才已经答应过这类活了，所以这次没再问，直接让「${hand.name}」去办了。`
        + `**刚开始跑**，还要一会儿。这一轮只应一声（"这就去弄""在弄了"），**别说"搞定了""好了"**，也别编结果。`;
    }
    const askedKey = want.slice(0, 60);
    const askedRecently = lastAskedWant.key === askedKey && Date.now() - lastAskedWant.at < 15 * 60_000;
    if (runtime && (askedRecently || (askState.pending?.kind === "skill" && askState.pending.skill.id === hand.id))) {
      const again = askState.pending?.kind === "skill" ? askState.pending.input : "";
      setPending(null);
      lastAskedWant = { key: "", at: 0 };
      const ctx1 = writeHandoff(hand.cwd, want, runtime);
      const t1 = startWorkTask(hand, again || `${want}${ctx1 ? `（这次的对话背景我写在工作目录的 ${ctx1} 里了，需要就去读）` : ""}`, "chat");
      startWorkRuntimeProjection(t1, runtime);
      spendEnergy(SPEND.work, `干活·${hand.name}`);
      console.log(`[能力] 这件事已经问过一次了 → 不再问，直接让「${hand.name}」去办`);
      return `【干活·已动手】这件事你已经问过主人一次了，他又提了一遍，那就是要你做——你已经让「${hand.name}」去办了，`
        + `**刚开始跑**，还要一会儿。这一轮只应一声（"这就去弄""在弄了"），**别说"搞定了""好了"**，也别编结果。`;
    }
    if (askState.pending?.kind === "skill" && askState.pending.skill.id === hand.id && runtime) {
      const again = askState.pending.input;
      setPending(null);
      const task2 = startWorkTask(hand, again, "chat");
      startWorkRuntimeProjection(task2, runtime);
      spendEnergy(SPEND.work, `干活·${hand.name}`);
      console.log(`[能力] 同一件事又说了一遍 → 不再问了，直接让「${hand.name}」去办`);
      return `【干活·已动手】主人把同一件事又说了一遍，那就是要你做——你已经让「${hand.name}」去办了，`
        + `**刚开始跑**，还要一会儿。这一轮只应一声（"这就去弄""在弄了"），`
        + `**别说"搞定了""好了"**，也别编结果。跑完了你会另外收到通知。`;
    }
    const ctx = runtime ? writeHandoff(hand.cwd, want, runtime) : "";
    const task = `${want}${ctx ? `（这次的对话背景我写在工作目录的 ${ctx} 里了，需要就去读）` : ""}`;
    console.log(`[能力] 「${want.slice(0, 40)}」→ 交给兜底的手「${hand.name}」${ctx ? "（带了对话背景）" : ""}`);
    lastAskedWant = { key: want.slice(0, 60), at: Date.now() };
    return askFirst(hand, task, `主人要你办一件具体的事（${want}），而你**办得到**——「${hand.name}」这只手就是专门用来干这类杂活的`,
      `⚠ 别说"我没这能力""得先装个东西"——那是错的，你手上就有能干这个的；`
      + `**以前对同一句话答过"办不到"也别再照抄了**，那时候你确实没有，现在有了。`
      + `⚠ 还有一条更要紧：**这件事你还没办过**。不管上文里你自己说过什么、记忆里像是有过什么，到这一刻为止它都还没开始——绝不能说"我早办好了""刚才已经弄过了"。等主人点头才动手。`);
  }

  {
    const want2 = suggestHand();
    const plan = want2 ? installPlan(want2.id) : null;
    if (plan) {
      setPending({ kind: "handInstall", plan, want, at: Date.now() });
      console.log(`[能力] 自己没啃下来、也没有外援 → 提议装「${plan.hand.name}」（${plan.command}）`);
      return `【自己没啃下来·但装只手就能办】主人想让你${want}，你**自己试过了没成**，手边也没有别人能接。`
        + `不过装一只更全的手就行：「${plan.hand.name}」——${plan.hand.good}
`
        + `用你自己的口气跟主人说【你自己试了没弄成】、【差的是什么】、【装上就能办】，然后问他要不要装。`
        + `⚠ 别说成"我没这个能力"——你有，是这一件啃不动。`
        + `⚠ 这轮【什么都还没装】，等他点头才装，别说得像已经装好了。`;
    }
  }

  const { candidates, note } = await resolveMcpInput(want);
  const best = candidates[0];
  if (!best) {
    console.log(`[能力] 「${want.slice(0, 40)}」——没找到能干这事的外部能力`);
    return `【办不到】主人想让你${want}，但你现在没有这个能力，也没找到现成的能装。${note ? `（${note}）` : ""}老实跟他说你做不了，别装会、也别硬扯别的。`;
  }
  const e = best.evidence;
  setPending({ kind: "mcpInstall", candidate: best, want, at: Date.now() });
  console.log(`[能力] 「${want.slice(0, 40)}」→ 提议装「${e.packageName || best.id}」`);
  return `【办不到·但找到了】主人想让你${want}，你现在没这个能力。不过你找到一个像是能干这事的东西：` +
    `「${e.packageName || best.id}」${e.description ? `（${e.description}）` : ""}` +
    `${typeof e.weeklyDownloads === "number" ? `，一周有 ${e.weeklyDownloads} 次下载` : ""}` +
    `${e.warnings.length ? `。不过得说一声：${e.warnings.join("；")}` : ""}。
` +
    `用你自己的口气跟主人说【你办不到这件事】、【找到了什么】、【有什么要留意的】，然后问他要不要装。` +
    `⚠ 这轮【还没装】——等他点头才装。别说得像已经装好了。`;
}

async function installHandNow(plan: InstallPlan, want: string): Promise<string> {
  console.log(`[装手] 主人点头了 → ${plan.command}`);
  broadcast({ type: "system", payload: { text: `📦 正在装「${plan.hand.name}」…（${plan.command}）` } });
  void (async () => {
    const r = await runInstall(plan, { onLine: (line) => { if (/error|ERR!/i.test(line)) console.log(`[装手] ${line}`); } });
    recordFact("install", plan.hand.name, r.ok);
    recordToolRun("work", { arg: `装手·${plan.hand.name}`, ok: r.ok, result: r.note, note: r.ok ? "" : r.output.slice(-200), source: "chat" });
    if (r.ok) {
      setHandEnabled(plan.hand.id, true);
      console.log(`[装手] ✅ ${plan.hand.name} 装好了，已经点开`);
    } else {
      console.warn(`[装手] ❌ ${plan.hand.name} 没装成：${r.note}`);
    }
    broadcast({ type: "hands", payload: { hands: handsView() } });
    const line = r.ok
      ? `装好啦，「${plan.hand.name}」现在能用了${want ? `——${want}这件事你再说一声我就去办` : ""}`
      : `「${plan.hand.name}」没装上…${r.note}`;
    floor.request({
      key: `handInstall:${plan.hand.id}`,
      policy: "must",
      say: () => { if (clients.petSpeak) clients.petSpeak(line); else broadcast({ type: "system", payload: { text: `📦 ${line}` } }); },
      fallback: () => broadcast({ type: "system", payload: { text: `📦 ${line}` } }),
    }, Date.now());
  })();
  return `【装手·已动手】主人答应装「${plan.hand.name}」了，你已经开始装了，**要几分钟**。`
    + `这一轮只应一声（"在装了，装好喊你"这类），**别说"装好了"**，也别说你现在就能办那件事了——`
    + `还没装完呢。装完你会另外收到通知。`;
}

async function installProposed(candidate: McpCandidate, want: string, runtime?: ConversationRuntime): Promise<string> {
  const name = candidate.evidence.packageName || candidate.id;
  const r = await installMcpServer({ id: candidate.id, command: candidate.command, args: candidate.args });
  if (!r.ok) {
    return `【装不上】主人答应装「${name}」了，但没装成：${r.note}。据实跟他说一声，别硬撑。他可以去控制台⚙️设置里手动试，那边能填额外参数。`;
  }
  const head = `【装上了】「${name}」装好了，多了 ${r.tools.length} 个能力（${r.tools.slice(0, 6).join("、")}${r.tools.length > 6 ? " 等" : ""}）。`;
  if (!want || !runtime) return head + "跟主人说一声装好了、你现在会干什么了。别念工具清单，说人话。";

  const again = await workDecisionFor(want);
  if (again.do === "none" || again.do === "lack") {
    return head + `但你试着拿它去办主人刚才那件事（${want}），发现还是办不了。`
      + `**据实说**：装是装上了，可这件事它干不了；别硬撑，也别再劝他装别的。`
      + `（有些服务器装完还得配一下才能用，比如指定一个允许访问的目录——控制台 🔌 页那里可以填。）`;
  }
  const note = await applyWorkDecision(again, runtime, want, false);
  return head + "先跟主人说一声装好了（一句话就行，别念工具清单），然后**接着办他刚才那件事**。\n" + note;
}

function runAgentHubNow(task: string, runtime: ConversationRuntime): string {
  const work = startAgentHubTask(task, "chat", { conversationId: runtime.conversationId });
  startWorkRuntimeProjection(work, runtime);
  recordToolRun(AGENT_HUB_DISPATCH_TOOL_ID, {
    arg: work.skillName, ok: true, source: "chat", taskId: String(work.id), at: Date.now(),
  });
  spendEnergy(SPEND.work, "干活·AgentHub 长任务");
  return `【干活·已动手】已经建立后台任务并开始向 AgentHub 提交；接单号出来后会持续跟踪，暂时离线就等恢复，跑完另行汇报。`
    + `这一轮自然应一声“我开始交给它处理了”即可，**别说已经接单或完成，也别编结果**。`;
}

function applyAgentHub(task: string, sure: boolean, runtime: ConversationRuntime): string {
  const want = task.trim().slice(0, 500);
  if (!want) return `【干活·缺东西】主人像是要交一件长任务，但任务内容没说清。用你自己的口气问清要做什么，别先提交。`;
  const st = toolStats(AGENT_HUB_CAPABILITY_ID, 90);
  const quota = quotaNow();
  const verdict = decideAutonomy({
    capId: AGENT_HUB_CAPABILITY_ID,
    risk: "act",
    destructive: false,
    trusted: false,
    stats: { ok: st.ok, fail: st.fail, bad: st.bad },
    privacyBlocked: privacyOn(),
    quotaOver: quota.over,
    now: Date.now(),
  }, grants);
  if (quota.over) console.log(`[配额] ${quotaWhy(quota)}`);
  if (!sure || verdict.do !== "run") {
    setPending({ kind: "agentHub", task: want, at: Date.now() });
    const why = !sure ? "这句话还没说满" : verdict.why;
    console.log(`[授权]「AgentHub 长任务」先问一句：${why}`);
    return `【外部工作·先确认】主人像是要把这件较长的任务交给 AgentHub（${want}），但这轮【还没有提交】。`
      + `用你自己的口气确认一句，等他答应后再交出去。`;
  }
  grants.use(AGENT_HUB_CAPABILITY_ID, Date.now());
  console.log(`[授权]「AgentHub 长任务」直接做：${verdict.why}`);
  return runAgentHubNow(want, runtime);
}

async function applyMcp(cap: McpCapability, task: string, sure: boolean, runtime: ConversationRuntime): Promise<string> {
  if (!sure && cap.risk === "read") {
    return `【外部能力】主人这句话【像是】想让你用「${cap.name}」查点东西，但你不太确定。别自作主张，用你自己的口气问一句是不是要你去查。`;
  }
  const { args, missing } = await fillMcpArgs(judgeChat, {
    toolName: cap.name, description: cap.description, schema: cap.inputSchema, task,
    lore: loreFor(cap.id).map((l) => l.note),
  });
  if (missing.length) {
    return `【外部能力·缺东西】主人像是想让你用「${cap.name}」，但还缺 ${missing.join("、")} 才办得了。用你自己的口气问他要，别瞎编一个填进去。`;
  }
  if (cap.risk === "read") return exploreWithLoop(cap, args, task);
  const st = toolStats(cap.id, 90);
  const quota = quotaNow();
  const rbCheck = cap.remote ? canWriteActionAuto(cap.id) : null;
  const verdict = decideAutonomy({
    capId: cap.id, risk: cap.risk, destructive: cap.destructive, trusted: cap.trusted,
    stats: { ok: st.ok, fail: st.fail, bad: st.bad },
    privacyBlocked: Boolean(cap.remote && privacyOn()),
    readbackBlocked: rbCheck && !rbCheck.allowed ? rbCheck.reason : undefined,
    quotaOver: quota.over, now: Date.now(),
  }, grants);
  if (quota.over) console.log(`[配额] ${quotaWhy(quota)}`);
  if (verdict.do !== "run") {
    const offered = verdict.do === "offer";
    setPending({ kind: "mcpCall", cap, args, task, at: Date.now(), offered });
    console.log(`[授权]「${cap.name}」先问一句：${verdict.why}`);
    return `【外部能力·先确认】主人这句话像是想让你用「${cap.name}」${task ? `（${task}）` : ""}——这是外面装的工具、会真动手，所以【这轮先别当成已执行】。用你自己的口气跟主人确认一句，等他答应了才会真的去做。${offered ? `
顺带用很随口的方式问一句：这种事以后还要不要每次都问他（你已经替他办成过 ${st.ok} 回了）。**别催、别劝**，他不接这茬就当没问过。` : ""}`;
  }
  grants.use(cap.id, Date.now());
  console.log(`[授权]「${cap.name}」直接做：${verdict.why}`);
  return runMcpNow(cap, args, task, runtime);
}

const SYNC_BUDGET_MS = 6000;

function readLoopCaps(): { id: string; name: string; description: string }[] {
  return mcpCapabilities().filter((c) => c.risk === "read")
    .map((c) => ({ id: c.id, name: c.name, description: c.description, lore: topLore(c.id) }));
}

async function loopCall(capId: string, task: string): Promise<{ ok: boolean; text: string }> {
  const cap = mcpCapabilities().find((c) => c.id === capId);
  if (!cap) return { ok: false, text: `没有这个能力：${capId}` };
  const { args, missing } = await fillMcpArgs(judgeChat, {
    toolName: cap.name, description: cap.description, schema: cap.inputSchema, task,
    lore: loreFor(cap.id).map((l) => l.note),
  });
  if (missing.length) return { ok: false, text: `缺参数：${missing.join("、")}` };
  return callMcpOnce(cap, args, task);
}

async function exploreWithLoop(
  cap: McpCapability, args: Record<string, unknown>, task: string,
): Promise<string> {
  const goal = task || cap.name;
  const first = await callMcpOnce(cap, args, task);
  const seed = [{ capId: cap.id, task: goal, ok: first.ok, summary: (first.text || "").slice(0, 600) }];
  const caps = readLoopCaps();
  if (caps.length < 2) return loopInjection(goal, { steps: seed, stoppedBy: "done", why: "只有一个查看能力" });

  const loop = runReadLoop(goal, {
    chat: judgeChat, caps, call: loopCall,
    aborted: () => clients.floorProbe?.() === "owner",
  }, seed);
  void loop.then((r) => {
    const last = r.steps[r.steps.length - 1];
    if (r.stoppedBy === "aborted" || !last?.ok || r.steps.length < 3) return;
    const capOf = mcpCapabilities().find((c) => c.id === last.capId);
    if (!capOf) return;
    learnLater(judgeChat, {
      capId: capOf.id, capName: capOf.name, description: capOf.description,
      task: goal, ok: true, retries: r.steps.length - 1,
      outcome: `绕了 ${r.steps.length} 步才办成，依次是：` +
        r.steps.map((x) => `${x.task}${x.ok ? "成了" : "没成"}`).join(" → "),
    });
  });

  const raced = await Promise.race([
    loop.then((r) => ({ kind: "done" as const, r })),
    new Promise<{ kind: "slow" }>((res) => setTimeout(() => res({ kind: "slow" }), SYNC_BUDGET_MS)),
  ]);
  if (raced.kind === "done") return loopInjection(goal, raced.r);

  void loop.then((r) => {
    const note = loopInjection(goal, r);
    if (!note) return;
    floor.request({
      key: `explore:${cap.id}:${goal}`,
      policy: "must",
      say: () => void reportExploration(goal, r),
      fallback: () => broadcast({ type: "system", payload: { text: `🔎 「${goal}」查完了（刚才一直没插上话，就没出声）` } }),
    }, Date.now());
  });
  return `【还在查】主人想让你${goal}，你已经开始查了但还没查完。这轮就先应一声（"我看看啊""稍等我翻翻"这类），**别编结果**——查完你会另外告诉他。`;
}

async function reportExploration(goal: string, r: Awaited<ReturnType<typeof runReadLoop>>): Promise<void> {
  const body = r.steps.map((s) => `${s.task}${s.ok ? "" : "（没成）"}：${s.summary}`).join("\n").slice(0, 1200);
  let line = `「${goal}」我查完啦~`;
  try {
    const out = await judgeChat({
      maxTokens: 120, temperature: 0.7,
      system: `你是桌宠，刚在后台替主人查完一件事，现在主动喊他说结果。一两句很口语的话，把【对主人有用的结论】说出来；别念过程、别列条目、别编里面没有的东西。只输出要说的话。`,
      user: `主人要查的：${goal}
查到的：
${body}`,
    });
    if (out.trim()) line = out.trim().slice(0, 140);
  } catch {  }
  if (clients.petSpeak) clients.petSpeak(line);
  else broadcast({ type: "system", payload: { text: `🔎 ${line}` } });
}

async function callMcpOnce(cap: McpCapability, args: Record<string, unknown>, task: string): Promise<{ ok: boolean; text: string }> {
  spendEnergy(SPEND.work, `外部能力·${cap.name}`);
  try {
    const r = await runTool(cap.id, task || cap.toolName, () => callMcpCapability(cap.id, args), {
      source: "chat", summarize: (v) => (v.isError ? `失败：${v.text.slice(0, 120)}` : v.text.slice(0, 200)),
    });
    playWorkOutcome(!r.isError, cap.name);
    if (r.isError) learnLater(judgeChat, {
      capId: cap.id, capName: cap.name, description: cap.description,
      task: task || cap.toolName, usedArgs: JSON.stringify(args).slice(0, 300),
      ok: false, outcome: r.text,
    });
    return { ok: !r.isError, text: r.text };
  } catch (e) {
    playWorkOutcome(false, cap.name);
    const why = e instanceof Error ? e.message : String(e);
    learnLater(judgeChat, {
      capId: cap.id, capName: cap.name, description: cap.description,
      task: task || cap.toolName, usedArgs: JSON.stringify(args).slice(0, 300),
      ok: false, outcome: why,
    });
    return { ok: false, text: why };
  }
}

async function runMcpNow(cap: McpCapability, args: Record<string, unknown>, task: string, runtime: ConversationRuntime): Promise<string> {
  void runtime;
  {
    const r = await callMcpOnce(cap, args, task);
    const body = r.text.trim().slice(0, 1200) || "（它没说什么）";
    if (!r.ok) return `【外部能力·没办成】你用「${cap.name}」去办${task ? `「${task}」` : "这件事"}，它回说：${body}。据实跟主人讲，别装成功了。`;
    return `【外部能力·办完了】你用「${cap.name}」办了${task ? `「${task}」` : "这件事"}，拿回来的是：
${body}
用你自己的话把有用的部分讲给主人，别整段念出来，也别编里面没有的东西。`;
  }
}

const LOOK_SYNC_BUDGET_MS = 8000;

async function applyLook(task: string, sure: boolean): Promise<string> {
  if (!lookAllowed("manual")) return lookBlocked();
  if (!sure) return lookAskFirst();
  const goal = task || "看看他屏幕上是什么";
  const job = (async () => {
    const shot = await capturePointerScreen();
    return analyzeVision(shot.imageDataUrl, shot.sourceLabel);
  })();

  const raced = await Promise.race([
    job.then((r) => ({ kind: "done" as const, r })).catch((e) => ({ kind: "fail" as const, e })),
    new Promise<{ kind: "slow" }>((res) => setTimeout(() => res({ kind: "slow" }), LOOK_SYNC_BUDGET_MS)),
  ]);
  if (raced.kind === "done") { watchState.noteLook(Date.now()); return lookInjection(goal, raced.r); }
  if (raced.kind === "fail") return lookFailure(raced.e);

  void job.then(
    (r) => { watchState.noteLook(Date.now()); return floor.request({
      key: "look:screen", policy: "must",
      say: () => void reportLook(goal, r),
      fallback: () => broadcast({ type: "system", payload: { text: `👁 看完了（刚才一直没插上话，就没出声）` } }),
    }, Date.now()); },
    (e) => broadcast({ type: "system", payload: { text: `👁 没看成：${e instanceof Error ? e.message : String(e)}` } }),
  );
  return `【看屏幕·还在看】你已经截了屏在看了，但还没看完。这轮先应一声（"我瞅瞅""让我看看啊"这类），**别编画面里有什么**——看完你会另外告诉他。`;
}

async function applyCameraLook(
  target: "pc" | "phone",
  goal: string,
  prompt: string,
  action: "snap_now" | "ask_confirm" | "blocked_privacy",
): Promise<string> {
  if (privacyOn() || action === "blocked_privacy") return cameraLookBlocked();
  if (action === "ask_confirm") {
    setPending({ kind: "cameraLook", target, goal, prompt, at: Date.now() });
    if (target === "phone") sendPhoneCameraRequest(goal, prompt, false);
    return cameraLookAsk(goal, target);
  }
  if (target === "phone") {
    const req = sendPhoneCameraRequest(goal, prompt, true);
    if (!req.ok) return cameraLookFailure("手机镜头", "手机这会儿没连上，拍不了");
    return cameraLookPhoneRequested(goal, true);
  }
  const snap = await requestPcCameraSnap(goal);
  if (!snap.ok || !snap.imageDataUrl) {
    return cameraLookFailure("电脑摄像头", snap.error || "未能拿到电脑摄像头画面");
  }
  const label = snap.sourceLabel || "电脑摄像头（自主单帧）";
  const job = runTool(
    "screen",
    label,
    () => analyzeVision(snap.imageDataUrl!, label, { cameraVia: "pc", ...(prompt ? { prompt } : {}) }),
    { source: "manual", summarize: (r) => r.summary },
  );
  const raced = await Promise.race([
    job.then((r) => ({ kind: "done" as const, r })).catch((e) => ({ kind: "fail" as const, e })),
    new Promise<{ kind: "slow" }>((res) => setTimeout(() => res({ kind: "slow" }), LOOK_SYNC_BUDGET_MS)),
  ]);
  if (raced.kind === "done") { watchState.noteLook(Date.now()); return cameraLookInjection(goal, "电脑摄像头", raced.r); }
  if (raced.kind === "fail") return cameraLookFailure("电脑摄像头", raced.e);

  void job.then(
    (r) => {
      watchState.noteLook(Date.now());
      return floor.request({
        key: "look:camera", policy: "must",
        say: () => void reportLook(goal, r),
        fallback: () => broadcast({ type: "system", payload: { text: "📷 刚才拍的那一帧看完了（镜头已关）" } }),
      }, Date.now());
    },
    (e) => broadcast({ type: "system", payload: { text: `📷 摄像头看图失败：${e instanceof Error ? e.message : String(e)}` } }),
  );
  return "【电脑摄像头·刚拍完还在看】你已经用电脑摄像头拍下一帧并立刻关灯了，视觉模型还在看。这轮先短应一声（如「我刚拍了一帧正在看，稍等」），**别编画面里有什么**——看完你会马上告诉他。";
}

async function applyGivenImage(img: GivenImage, said: string): Promise<string> {
  if (!lookAllowed("given")) return "";
  const bytes = Buffer.byteLength(img.dataUrl || "", "utf8");
  if (!img.dataUrl.startsWith("data:image/")) return givenFailure(new Error("这不像是一张图片"));
  if (bytes > MAX_GIVEN_IMAGE_BYTES) {
    return givenFailure(new Error(`图太大了（${(bytes / 1024 / 1024).toFixed(1)}MB）`));
  }
  const label = (img.label || "主人给你看的图").slice(0, 40);
  const job = runTool("screen", label, () => analyzeVision(img.dataUrl, label), {
    source: "given", summarize: (r) => r.summary,
  });

  const raced = await Promise.race([
    job.then((r) => ({ kind: "done" as const, r })).catch((e) => ({ kind: "fail" as const, e })),
    new Promise<{ kind: "slow" }>((res) => setTimeout(() => res({ kind: "slow" }), LOOK_SYNC_BUDGET_MS)),
  ]);
  if (raced.kind === "done") {
    watchState.noteLook(Date.now());
    try {
      recordItemsFromUserPlacement({ said, visionSummary: raced.r.summary, imageDataUrl: img.dataUrl });
    } catch {  }
    return lookGiven(raced.r, said);
  }
  if (raced.kind === "fail") return givenFailure(raced.e);

  void job.then(
    (r) => { watchState.noteLook(Date.now()); return floor.request({
      key: "look:given", policy: "must",
      say: () => void reportLook(said || "看看这张图", r),
      fallback: () => broadcast({ type: "system", payload: { text: "🖼 那张图看完了（刚才一直没插上话，就没出声）" } }),
    }, Date.now()); },
    (e) => broadcast({ type: "system", payload: { text: `🖼 那张图没看成：${e instanceof Error ? e.message : String(e)}` } }),
  );
  return `【主人给你看了一张图·还在看】图已经在看了，但还没看完。这轮先应一声（"我瞅瞅""让我看看啊"这类），**别编图里有什么**——看完你会另外告诉他。`;
}

const DOC_SYNC_BUDGET_MS = 6000;

async function raceDocNote(make: () => Promise<string>, name: string): Promise<string> {
  const job = make();
  const raced = await Promise.race([
    job.then((note) => ({ kind: "done" as const, note })).catch((e) => ({ kind: "fail" as const, e })),
    new Promise<{ kind: "slow" }>((res) => setTimeout(() => res({ kind: "slow" }), DOC_SYNC_BUDGET_MS)),
  ]);
  if (raced.kind === "done") return raced.note;
  if (raced.kind === "fail") {
    const why = (raced.e instanceof Error ? raced.e.message : String(raced.e)).split("\n")[0].slice(0, 120);
    console.warn(`[递文件]「${name}」没读成：${why}`);
    return givenFileUnsupported(name, why);
  }
  console.log(`[递文件]「${name}」${DOC_SYNC_BUDGET_MS / 1000} 秒没读完，转后台`);
  void job.then(
    (note) => floor.request({
      key: `read:${name}`, policy: "must",
      say: () => void reportRead(name, note),
      fallback: () => broadcast({ type: "system", payload: { text: `📎 「${name}」读完了（刚才一直没插上话，就没出声）` } }),
    }, Date.now()),
    (e) => broadcast({ type: "system", payload: { text: `📎 「${name}」没读成：${e instanceof Error ? e.message : String(e)}` } }),
  );
  return `【还在读】主人把「${name}」给你了，你已经在读但还没读完。这轮先应一声（"我看看啊""让我翻翻"这类），**别编里面写了什么**——读完你会另外告诉他。`;
}

async function reportRead(name: string, note: string): Promise<void> {
  let line = `「${name}」我看完啦~`;
  try {
    const out = await judgeChat({
      maxTokens: 140, temperature: 0.7,
      system: `你是桌宠，刚替主人读完了他给你的一个文件，现在主动跟他说读到了什么。一两句很口语的话，把【对主人有用的】说出来；别念清单、别用术语、**别编文件里没有的东西**。只输出要说的话。`,
      user: note.slice(0, 3000),
    });
    if (out.trim()) line = out.trim().slice(0, 160);
  } catch {  }
  if (clients.petSpeak) clients.petSpeak(line);
  else broadcast({ type: "system", payload: { text: `📎 ${line}` } });
}

async function applyGivenFile(f: GivenFile, said: string): Promise<string> {
  const name = f.name || nameOf(f.path);
  try {
    const st = await fs.promises.stat(f.path);
    if (st.isDirectory()) return raceDocNote(() => applyGivenFolder(f.path, name, said), name);
    if (!st.isFile()) return givenFileUnsupported(name, "这个我打不开，看着不像个普通文件");
    const kind = fileKind(f.path);

    if (kind === "image") {
      if (st.size > MAX_IMAGE_BYTES) return givenFailure(new Error(`图太大了（${(st.size / 1048576).toFixed(1)}MB）`));
      const shot = await loadImageFile(f.path);
      return applyGivenImage({ dataUrl: shot.imageDataUrl, label: name }, said);
    }
    if (kind === "unsupported") return givenFileUnsupported(name, unsupportedWhy(f.path));
    const cap = kind === "text" ? MAX_FILE_BYTES : MAX_DOC_BYTES;
    if (st.size > cap) {
      return givenFileUnsupported(name, `这个文件有 ${(st.size / 1048576).toFixed(1)}MB，太大了我读不动`);
    }

    if (kind !== "text") return raceDocNote(async () => {
      const raw = kind === "pdf" ? await readPdf(f.path)
        : kind === "docx" ? await readDocx(f.path)
        : kind === "xlsx" ? await readXlsx(f.path)
        : await readPptx(f.path);
      const { text, truncated } = clipText(raw);
      recordToolRun("screen", { arg: `文件：${name}`, ok: true, result: `${kind} 读了 ${text.length} 字${truncated ? "（截断）" : ""}`, source: "given" });
      console.log(`[递文件]「${name}」(${kind}) 读了 ${text.length} 字${truncated ? "（截断）" : ""}`);
      return givenTextNote(name, text, truncated, said, DOC_CAVEAT[kind] ?? "");
    }, name);

    const buf = await fs.promises.readFile(f.path);
    if (looksBinary(buf.subarray(0, 512))) {
      return givenFileUnsupported(name, "这个文件名字像文本，内容其实是二进制的，我读不了");
    }
    const { text, truncated } = clipText(buf.toString("utf8"));
    recordToolRun("screen", { arg: `文件：${name}`, ok: true, result: `读了 ${text.length} 字${truncated ? "（截断）" : ""}`, source: "given" });
    console.log(`[递文件]「${name}」读了 ${text.length} 字${truncated ? "（截断）" : ""}`);
    return givenTextNote(name, text, truncated, said);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.warn(`[递文件]「${name}」没读成：${why}`);
    return givenFileUnsupported(name, `打开的时候出错了（${why}）`);
  }
}

async function applyGivenFolder(dir: string, name: string, said: string): Promise<string> {
  const { entries, truncated } = await walkFolder(dir);
  const read: { rel: string; body: string }[] = [];
  let budget = FOLDER_READ_CHARS;
  for (const e of entries) {
    if (read.length >= FOLDER_READ_FILES || budget <= 0) break;
    if (e.dir || fileKind(e.rel) !== "text" || e.size > 256 * 1024) continue;
    try {
      const buf = await fs.promises.readFile(path.join(dir, e.rel));
      if (looksBinary(buf.subarray(0, 512))) continue;
      const body = buf.toString("utf8").replace(/\r\n/g, "\n").slice(0, Math.min(budget, 2000));
      budget -= body.length;
      read.push({ rel: e.rel, body });
    } catch {  }
  }
  recordToolRun("screen", { arg: `文件夹：${name}`, ok: true, result: `列了 ${entries.length} 项，读了 ${read.length} 个`, source: "given" });
  console.log(`[递文件夹]「${name}」列了 ${entries.length} 项，读了 ${read.length} 个文件`);
  return givenFolderNote(name, folderTree(entries), read, !truncated, said);
}

async function reportLook(goal: string, r: Awaited<ReturnType<typeof analyzeVision>>): Promise<void> {
  let line = r.sensitive ? "看到啦~不过画面里好像有些私密的东西，我就不念出来了" : `我看到啦~${r.summary.slice(0, 60)}`;
  if (!r.sensitive) {
    try {
      const out = await judgeChat({
        maxTokens: 120, temperature: 0.7,
        system: `你是桌宠，刚替主人看了他的屏幕，现在主动喊他说看到了什么。一两句很口语的话，把【对主人有用的】说出来；别念清单、别用术语、别编画面里没有的东西。只输出要说的话。`,
        user: `主人要你看的：${goal}
你看到的：${r.summary}${r.facts.length ? `；${r.facts.join("；")}` : ""}`,
      });
      if (out.trim()) line = out.trim().slice(0, 140);
    } catch {  }
  }
  if (clients.petSpeak) clients.petSpeak(line);
  else broadcast({ type: "system", payload: { text: `👁 ${line}` } });
}

const PEEK_INTERVAL_MS = 15_000;
const watchState = new ScreenWatchState();

async function screenWatchTick(): Promise<void> {
  if (screenWatch.watchTicking) return;
  const watch = lookAllowed("auto") && visionWatchOn();
  const rec = screenrecWantsFingerprint();
  if (!watch && !rec) return;
  screenWatch.watchTicking = true;
  try {
    const fp = await peekScreen();
    if (!fp) return;
    if (rec) void screenrecOfferFrame(fp);
    if (!watch) return;
    const delta = frameDelta(screenWatch.lastFingerprint, fp);
    screenWatch.lastFingerprint = fp;
    const busy = (clients.floorProbe?.() ?? "idle") !== "idle";
    const v = decideWatch({ now: Date.now(), delta, busy }, watchState);
    if (!v.look) return;

    const shot = await capturePointerScreen();
    if (privacyOn()) return;
    const r = await analyzeVision(shot.imageDataUrl, shot.sourceLabel, { auto: true });
    watchState.noteLook(Date.now(), v.reason === "change");
    console.log(`[瞥一眼·${v.reason === "change" ? "画面换了" : "按点"}] ${v.why} → ${r.activity || "认不出在做什么"}${r.sensitive ? "（含敏感内容，不会主动提）" : ""}`);
  } catch (e) {
    console.warn("[瞥一眼] 没看成（忽略）：", e instanceof Error ? e.message : e);
  } finally { screenWatch.watchTicking = false; }
}

brainScheduler.register({
  id: "screen_watch",
  label: "屏幕轻量巡视",
  intervalMs: PEEK_INTERVAL_MS,
  run: () => screenWatchTick(),
});

const WECHAT_POLL_MS = 6 * 60 * 60_000;
let wechatTicking = false;
const replySettle = new ReplySettle({ morePending: () => wechatWatch().morePending(), onAdvance: advanceReply, run: onPrivateSettled });
brainScheduler.register({
  id: "reply_settle",
  label: "私聊拟稿静默窗口",
  intervalMs: 1000,
  initialDelayMs: 1000,
  run: (now) => {
    replySettle.tick(now);
  },
});
setWechatOnPrivate((wxid, msgs) => replySettle.add(wxid, msgs, Date.now()));
function onPrivateSettled(wxid: string, msgs: Parameters<typeof suggestReplyFor>[1], current: () => boolean): void {
  void (async () => {
    const s = await suggestReplyFor(wxid, msgs, Date.now(), current).catch((e) => { console.warn("[回复推荐] 拟稿出错（不影响读微信）：", e instanceof Error ? e.message : e); return null; });
    if (!current()) return;
    await hintOnPrivate(wxid, msgs, (text) => {
      if (!current()) return;
      const line = s ? `${text}｜可以这么回：「${s.drafts[0]}」` : text;
      archiveMessage("idle_thought", line, { meta: { source: "chat_card_hint" } });
      broadcast({ type: "idle_thought", payload: { text: line, emotion: "neutral" } });
      console.log(`[要点卡] 气泡：${line.slice(0, 120)}`);
    }, Date.now(), s?.hidden ?? "");
  })().catch((e) => console.warn("[要点卡] 来消息提要点出错（不影响读微信）：", e instanceof Error ? e.message : e));
}
onReplySuggestionsChange(() => broadcastReplies());
setOnCardDue((id) => renewCardSoon(id));
setTimeout(() => { for (const id of cardsDue()) renewCardSoon(id); }, 60_000).unref?.();
const helpFromSeg = (seg: Parameters<typeof considerHelpFrom>[0]): void => {
  void considerHelpFrom(seg, goalsForHelp(openTodos()));
};
setWechatOnHelp(helpFromSeg);
setPhoneOnHelp(helpFromSeg);
setMiniProgramOnHelp(helpFromSeg);
setPhoneOnSeen((text, media) => {
  archiveMessage("idle_thought", text, { meta: { source: "phone_seen" } });
  let rich: ReturnType<typeof buildMediaRichBubble> | undefined;
  if (media?.file && fs.existsSync(media.file)) {
    try {
      const stat = fs.statSync(media.file);
      if (stat.size > 0 && stat.size <= 350 * 1024) {
        const ext = path.extname(media.file).toLowerCase();
        const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
        const src = `data:${mime};base64,${fs.readFileSync(media.file).toString("base64")}`;
        rich = buildMediaRichBubble(src, media.title || "手机画面速览", media.caption || text.slice(0, 56));
      }
    } catch {  }
  }
  broadcast({ type: "idle_thought", payload: { text, emotion: "curious", ...(rich ? { rich } : {}) } });
});
onProviderAuthError((info) => {
  const now = Date.now();
  const tail = info.fallbackUsed
    ? `，已临时自动切到 ${info.fallbackUsed} 兜底`
    : "，当前无可用云端兜底（待办/随身听抽取会暂存重试）";
  const msg = `⚠️ ${info.providerName} API 鉴权或额度异常（HTTP ${info.status}）${tail}，请检查 API Key 或余额。`;
  console.warn(`[模型路由·鉴权告警] ${msg}`);
  archiveMessage("idle_thought", msg, { meta: { source: "provider_auth_alert", providerId: info.providerId, status: info.status } });
  if (clients.petSocket) {
    dispatchPcDesktopBubble({
      id: `pc:auth-alert:${info.providerId}:${appDayKey(now)}`,
      kind: "due_reminder",
      urgency: "high",
      title: "模型接口鉴权异常",
      text: msg,
      now,
      deliver: (text) => {
        send(clients.petSocket!, { type: "idle_thought", payload: { text, emotion: "curious" } });
      },
    });
  }
  pushPhoneNotice(msg, "模型接口鉴权异常", undefined, {
    id: `phone:auth-alert:${info.providerId}:${appDayKey(now)}`,
    kind: "due_reminder",
  });
});
onModelRoutingChanged(() => {
  void import("./goals/eventOffers").then(({ flushPendingHelpRetries, pendingHelpRetryCount }) => {
    if (pendingHelpRetryCount() > 0) void flushPendingHelpRetries(Date.now()).catch(() => {  });
  }).catch(() => {  });
});
let lifeAutonomyCheckInFlight = false;
const prepRetryBackoff = new Map<string, number>();
brainScheduler.register({
  id: "nudge_and_life",
  label: "桌宠无声气泡与生活轻提示",
  intervalMs: 30_000,
  run: (now) => {
    const pol = getAvatarSettings().nudges;
    const pet = clients.petSocket;
    const spatial = (() => { try { return getSpatialContinuitySnapshot(now); } catch { return null; } })();
    const mobileAway = Boolean(spatial?.mobileLead);
    const urgentOnly = !pol?.enabled || bubbleUrgentOnly(now);

    if (pet) {
      const fresh = envState.envUpdatedAt > 0 && now - envState.envUpdatedAt < 2 * 60_000;
      const idleSec = fresh ? envState.envIdleSec : null;
      const st = nudgeState();
      const prevSince = st.activeSince;
      stepPresence(st, now, idleSec);
      maybeSaveNudgeState(prevSince, now);
      const brief = briefForDesk(now, idleSec);
      if (brief) {
        dispatchPcDesktopBubble({
          id: `pc:brief:${Math.floor(now / 60_000)}`,
          kind: "inform",
          title: "桌面小结",
          text: brief,
          now,
          deliver: (text) => {
            archiveMessage("idle_thought", text, { meta: { source: "brief" } });
            send(pet, { type: "idle_thought", payload: { text, emotion: "neutral" } });
          },
        });
        return;
      }
      const calendar = calendarForDesk(now, idleSec);
      if (calendar) {
        dispatchPcDesktopBubble({
          id: `pc:calendar:${Math.floor(now / 60_000)}`,
          kind: "due_reminder",
          urgency: "high",
          title: "日程提醒",
          text: calendar,
          now,
          deliver: (text) => {
            archiveMessage("idle_thought", text, { meta: { source: "phone_calendar" } });
            send(pet, { type: "idle_thought", payload: { text, emotion: "neutral" } });
          },
        });
        return;
      }
      const todos = openTodos(50).filter((t) => !phoneWillRemind(t.id, now)).map((t) => ({ id: t.id, what: t.what, dueAt: t.dueAt ? Date.parse(t.dueAt) : NaN })).filter((t) => Number.isFinite(t.dueAt));
      const n = pickNudge(st, { now, idleSec, breakMin: pol?.breakMin ?? 60, todos, urgentOnly });
      if (n) {
        const isTodoDue = n.key.startsWith("todo:");
        const todoIdNum = isTodoDue ? Number(n.key.slice(5)) : NaN;
        const dueTodoObj = Number.isFinite(todoIdNum) ? todos.find((x) => x.id === todoIdNum) : undefined;
        const richCard = dueTodoObj ? buildTodoReminderRichBubble(dueTodoObj, n.text) : undefined;
        const nudgeOutboxId = n.key === "break"
          ? `pc:nudge:${n.key}:${Math.floor(now / 600_000)}`
          : `pc:nudge:${n.key}`;
        const res = dispatchPcDesktopBubble({
          id: nudgeOutboxId,
          kind: isTodoDue ? "due_reminder" : "inform",
          urgency: isTodoDue ? "high" : "normal",
          title: isTodoDue ? "待办快到了" : "桌面贴心提醒",
          text: n.text,
          now,
          deliver: (text) => {
            noteNudgeSent(n.key, now);
            send(pet, { type: "idle_thought", payload: { text, emotion: "neutral", ...(richCard ? { rich: richCard } : {}) } });
            console.log(`[提醒·无声] ${text}`);
          },
        });
        if (!res.sent && !isTodoDue && (res.action === "defer_brief" || res.action === "suppress_cap" || res.action === "blocked_privacy" || res.action === "dedup_recent")) {
          noteNudgeSent(n.key, now);
        }
        if (res.sent) return;
      }
    }
    if (!urgentOnly) {
      const prepHit = pickActionablePrepTrigger(now);
      if (prepHit) {
        const retryUntil = prepRetryBackoff.get(prepHit.card.cardKey) ?? 0;
        if (now < retryUntil) {
          // 冷却中，避免每 30 秒重复尝试并刷屏跳过日志
        } else {
          let delivered = false;
          let alreadyHandled = false;
          const prepPhoneId = `phone:prep:${prepHit.card.cardKey}`;
          if (hasRecentSentDelivery(prepPhoneId, 24 * 3_600_000, now)) {
            alreadyHandled = true;
          }
          if (!alreadyHandled && pet && !mobileAway) {
            const prepRich = buildPrepCardRichBubble(prepHit.card, prepHit.summaryLine, getCachedWeather(now));
            const prepRes = dispatchPcDesktopBubble({
              id: `pc:prep:${prepHit.card.cardKey}`,
              kind: "due_reminder",
              urgency: "normal",
              title: `临场准备·${prepHit.card.dueHm}`,
              text: prepHit.summaryLine,
              now,
              deliver: (text) => {
                delivered = true;
                archiveMessage("idle_thought", text, { meta: { source: "prep_card", cardKey: prepHit.card.cardKey, reasons: prepHit.reasons } });
                send(pet, { type: "idle_thought", payload: { text, emotion: "curious", rich: prepRich } });
                console.log(`[行动准备卡·临场预检] ${text}`);
              },
            });
            if (prepRes.sent) delivered = true;
            else if (prepRes.action === "dedup_recent") alreadyHandled = true;
          }
          if (!alreadyHandled && (mobileAway || !pet)) {
            const pushed = pushPhoneNotice(
              prepHit.summaryLine,
              `临场准备·${prepHit.card.dueHm}`,
              undefined,
              { id: prepPhoneId, kind: "due_reminder" },
            );
            if (pushed) {
              delivered = true;
              archiveMessage("idle_thought", prepHit.summaryLine, { meta: { source: "prep_card_phone", cardKey: prepHit.card.cardKey } });
            } else if (hasRecentSentDelivery(prepPhoneId, 24 * 3_600_000, now)) {
              alreadyHandled = true;
            }
          }
          if (delivered || alreadyHandled) {
            prepRetryBackoff.delete(prepHit.card.cardKey);
            markPrepBubbleSent(prepHit.card.cardKey, now);
            if (delivered) return;
          } else {
            prepRetryBackoff.set(prepHit.card.cardKey, now + 10 * 60_000);
          }
        }
      }
    }
    if (!urgentOnly && !isWellnessQuietNow(now) && !lifeAutonomyCheckInFlight) {
      lifeAutonomyCheckInFlight = true;
      void (async () => {
        try {
          await refreshLifeSmartHomeCache();
          const lifeNudge = peekLifeAutonomyNudge(now, false);
          if (!lifeNudge) return;
          const card = lifeNudge.card;
          const needsPhonePush = mobileAway || !pet || card.domain === "homeSafety" || card.domain === "errandBundle";
          let pcSent = false;
          let phoneSent = false;
          if (pet && !mobileAway) {
            const lifeRich = buildLifeNudgeRichBubble(card, lifeNudge.text, getCachedWeather(now));
            const res = dispatchPcDesktopBubble({
              id: `pc:life:${card.id}:${Math.floor(now / 1_800_000)}`,
              kind: "inform",
              title: `生活关怀·${card.badge}`,
              text: lifeNudge.text,
              now,
              deliver: (text) => {
                pcSent = true;
                archiveMessage("idle_thought", text, { meta: { source: "life_autonomy", domain: card.domain } });
                send(pet, { type: "idle_thought", payload: { text, emotion: "neutral", rich: lifeRich } });
                console.log(`[生活副驾驶·轻提示] ${text}`);
              },
            });
            if (res.sent) pcSent = true;
          }
          if (needsPhonePush) {
            const phoneBody = card.detail ? `${card.title}：${card.detail}` : lifeNudge.text;
            phoneSent = pushPhoneNotice(
              phoneBody,
              `生活关怀·${card.badge}`,
              undefined,
              { id: `phone:life:${card.id}`, kind: card.domain === "homeSafety" ? "due_reminder" : "inform" },
            );
            if (phoneSent) {
              archiveMessage("idle_thought", phoneBody, { meta: { source: "life_autonomy_phone", domain: card.domain } });
            }
          }
          if (pcSent || phoneSent) {
            noteLifeCareNudgeSent(card, now);
          }
        } catch {  } finally {
          lifeAutonomyCheckInFlight = false;
        }
      })();
    }
  },
});

setOnPrepared(() => broadcastPrepared());

setOnNewAsk((text, kind, ref) => {
  const isPersonalWechat = Boolean(ref?.source && /^微信/.test(ref.source));
  if (isPersonalWechat && isWechatWorkSilentBatchActive()) {
    enqueueSilentWechatItem({ from: ref?.source || "微信", preview: text, kind, atMs: Date.now() });
    broadcastOffers();
    broadcastEventOffers();
    return;
  }
  const quietTodo = bubbleUrgentOnly() && !casualCallNow();
  const merged = ASK_CARD_ON && kind === "todo" && !quietTodo ? mergeTodoCard(ref) : null;
  const card = merged ?? (ASK_CARD_ON && clients.petSocket && !waitingNow() && (kind === "help" || !quietTodo) ? askCardFor(kind, ref) : null);
  if (card) {
    setPending(card.pending);
    console.log(`[卡片] ${merged ? "并进正挂着的那张" : "弹给他问"}：${card.ask}`);
  }
  if (clients.petSocket && (card || (!ASK_CARD_ON && (kind === "help" || !quietTodo)))) {
    send(clients.petSocket, { type: "idle_thought", payload: { text: card ? `${card.ask}（点卡片，或者跟我说「好 / 不用」）` : text, emotion: "curious" } });
  }
  broadcastOffers();
  broadcastEventOffers();
});
function askCardFor(kind: "help" | "todo", ref?: { eventId?: string; source?: string }): { pending: Pending; ask: string } | null {
  if (kind === "help" && ref?.eventId) {
    const o = eventOfferById(ref.eventId);
    return o && !o.used ? { pending: { kind: "workOffer", ask: o.ask, task: o.task, goalId: o.id, at: Date.now() }, ask: o.ask } : null;
  }
  if (kind === "todo" && ref?.source) {
    const o = reviewOffers().filter((x) => x.source === ref.source && !x.quiet).pop();
    const mine = o ? o.items.filter((it) => it.why !== "everyone").length : 0;
    return o && mine ? { pending: { kind: "meetingOffer", offerId: o.id, count: mine, source: o.source, at: Date.now() }, ask: `${o.source}里有 ${mine} 件像是要你做的，要记进待办吗？` } : null;
  }
  return null;
}
function mergeTodoCard(ref?: { source?: string }): { pending: Pending; ask: string } | null {
  const p = askState.pending;
  if (!ref?.source || !p || p.kind !== "meetingOffer" || !p.source || !waitingNow()) return null;
  const o = reviewOffers().filter((x) => x.source === ref.source && !x.quiet).pop();
  const mine = o ? o.items.filter((it) => it.why !== "everyone").length : 0;
  if (!o || !mine || o.id === p.offerId || p.more?.includes(o.id)) return null;
  const more = [...(p.more ?? []), o.id];
  const count = p.count + mine;
  return { pending: { ...p, more, count, at: Date.now() }, ask: `微信里 ${more.length + 1} 个聊天有 ${count} 件像是要你做的，要都记进待办吗？` };
}
function waitingNow(now = Date.now()): boolean { return !!askState.pending && now - askState.pending.at <= PENDING_FRESH_MS; }
const ASK_CARD_ON = process.env.PARTITA_ASK_CARD !== "0";
async function wechatTick(): Promise<void> {
  if (wechatTicking) return;
  wechatTicking = true;
  try {
    const r = await extractAndPoll();
    if (r.total) console.log(`[微信] 这轮进了 ${r.total} 条新消息（${Object.keys(r.bySession).length} 个会话）`);
    try {
      const { added, filled } = await harvestStickersFromRecentChat();
      if (added) console.log(`[表情] 新攒了 ${added} 张`);
      if (filled) console.log(`[表情] 补了 ${filled} 张的意思`);
    } catch {  }
    void runVoiceBook().catch(() => {  });
  } catch (e) {
    console.warn("[微信] 这轮读消息出错（忽略）：", e instanceof Error ? e.message : e);
  } finally {
    wechatTicking = false;
    void refreshMoments().catch((e) => console.warn("[朋友圈] 这轮没看成（下回再说）：", e instanceof Error ? e.message : e));
  }
}
brainScheduler.register({
  id: "wechat_poll",
  label: "微信定期兜底同步",
  intervalMs: WECHAT_POLL_MS,
  initialDelayMs: firstWechatPollDelay(lastWechatPoll()?.at ?? null, Date.now(), WECHAT_POLL_MS),
  run: () => { if (isConnectionModuleEnabled("conn-wechat")) wechatTick(); },
});
const syncSourcesOnly = () => {
  if (!isConnectionModuleEnabled("conn-wechat")) return;
  void syncMomentSources().then((r) => {
  if (r.indexed) broadcast({type:"moment_sources_status",payload:r.status});
}).catch(() => {  }); };
brainScheduler.register({
  id: "moment_sources_sync",
  label: "朋友圈来源轻索引",
  intervalMs: 5 * 60_000,
  initialDelayMs: 2 * 60_000,
  run: () => syncSourcesOnly(),
});
if (isConnectionModuleEnabled("conn-wechat")) {
  const momentsTick = () => { void refreshMoments().then((r) => { if (r !== "还没到时候" && r !== "正在看" && !r.startsWith("看了 ")) console.log(`[朋友圈] 这轮没整理：${r}`); })
    .catch((e) => console.warn("[朋友圈] 这轮没看成（下回再说）：", e instanceof Error ? e.message : e)); };
  brainScheduler.register({
    id: "moments_summary",
    label: "朋友圈要点巡检",
    intervalMs: 30 * 60_000,
    initialDelayMs: 4 * 60_000,
    run: () => momentsTick(),
  });
  brainScheduler.register({
    id: "wechat_watch",
    label: "微信消息察觉",
    intervalMs: 1000,
    initialDelayMs: 1000,
    run: (now) => {
      wechatWatch().tick(now, replySuggestions(now).some(r => now - r.at <= 10 * 60_000));
    },
  });
  void ensureWechatTool()
    .then((r) => { if (r && !r.already) console.log(`[微信·工具] ${r.msg}`); })
    .catch((e) => console.warn("[微信·工具] 跟桌宠一起启动没成：", e instanceof Error ? e.message : e));
} else {
  console.log("[模块门控] 微信连接器（conn-wechat）已关闭，跳过朋友圈巡检、消息察觉与工具拉起");
}

async function glanceGate(): Promise<{ ok: boolean; why: string } | null> {
  const envFresh = envState.envUpdatedAt > 0 && Date.now() - envState.envUpdatedAt < 2 * 60000;
  if (!envFresh || !envState.envCategory || envState.envIdleSec >= 10 * 60) return null;
  const v = getVisionConfig();
  const slotPlan = visionSlotCandidates();
  const effectiveProvider = !slotPlan.preferLocal && slotPlan.cloudTargets.length > 0 ? "cloud" : v.provider;
  return proactiveLookAllowed({
    privacyAllowsAuto: lookAllowed("auto"),
    visionEnabled: v.enabled,
    provider: effectiveProvider,
    localUp: effectiveProvider === "local" ? await localModelUp() : false,
    watchOn: visionWatchOn(),
    allowCloudAuto: true,
  });
}

async function prewarmForGlance(): Promise<void> {
  const gate = await glanceGate();
  const slotPlan = visionSlotCandidates();
  const effectiveProvider = !slotPlan.preferLocal && slotPlan.cloudTargets.length > 0 ? "cloud" : getVisionConfig().provider;
  if (!gate?.ok || effectiveProvider !== "local") return;
  const t = Date.now();
  const ok = await prewarmLocalVision();
  console.log(`[主动·看一眼] 快到开口了，先把本机模型装上：${ok ? `装好了（${Math.round((Date.now() - t) / 1000)} 秒）` : "没装成（到点照样看，只是慢一点）"}`);
}

async function glanceBeforeSpeaking(): Promise<VisionResult | null> {
  const gate = await glanceGate();
  if (!gate) return null;
  if (!gate.ok) { console.log(`[主动·看一眼] 不看：${gate.why} → 这次只按窗口标题开口`); return null; }
  try {
    const started = Date.now();
    const looking = (async () => {
      const shot = await capturePointerScreen({ maxEdge: GLANCE_MAX_EDGE });
      if (privacyOn()) return null;
      return analyzeVision(shot.imageDataUrl, "开口前看的一眼", { auto: true, brief: true });
    })();
    const r = await withTimeout(looking, PROACTIVE_LOOK_TIMEOUT_MS);
    if (!r) {
      console.log(`[主动·看一眼] ${PROACTIVE_LOOK_TIMEOUT_MS / 1000} 秒没看完 → 这次只按窗口标题开口`);
      looking.then(
        (late) => { if (late) console.log(`[主动·看一眼] 晚到了（${Math.round((Date.now() - started) / 1000)} 秒）：${late.summary.slice(0, 60)}`); },
        (e: unknown) => console.log(`[主动·看一眼] 最后也没看成（${e instanceof Error ? e.message : String(e)}）`),
      );
      return null;
    }
    console.log(`[主动·看一眼] 看了 ${Math.round((Date.now() - started) / 1000)} 秒`);
    watchState.noteLook(Date.now());
    console.log(`[主动·看一眼] ${r.activity || "认不出类别"}｜${r.summary.slice(0, 80)}${r.sensitive ? "（有私人内容，开口一个字都不提）" : ""}`);
    return r;
  } catch (e) {
    console.log(`[主动·看一眼] 没看成（${e instanceof Error ? e.message : String(e)}）→ 这次只按窗口标题开口`);
    return null;
  }
}

let lastFailedWork: { skillId: string; input: string; at: number } | null = null;

async function retryLastFailed(runtime: ConversationRuntime): Promise<string> {
  let mem = lastFailedWork && Date.now() - lastFailedWork.at <= RETRY_WINDOW_MS ? lastFailedWork : null;
  if (!mem) {
    const id = lastUnfinishedTaskId();
    const t0 = id ? listWorkTasks().find((x) => String(x.id) === id) : undefined;
    if (t0) mem = { skillId: t0.skillId, input: t0.input, at: Date.now() };
  }
  if (!mem) return "";
  if (mem.skillId === DSH_SKILL_ID) {
    const input = mem.input;
    lastFailedWork = null;
    console.log(`[干活] 主人说再试试 → 把上一件没办成的再交给 dsh：「${input.slice(0, 40)}」`);
    return applyLack(input, runtime, input);
  }
  if (mem.skillId === AGENT_HUB_CAPABILITY_ID) {
    if (!agentHubWorkSkill()) return "";
    const input = mem.input;
    lastFailedWork = null;
    console.log("[干活] 主人说再试试 → 重新提交上一件没办成的 AgentHub 长任务");
    return runAgentHubNow(input, runtime);
  }
  const skill = listWorkSkills().find((k) => k.id === mem?.skillId);
  if (!skill) return "";
  const t = startWorkTask(skill, mem.input, "chat");
  startWorkRuntimeProjection(t, runtime);
  spendEnergy(SPEND.work, `干活·${skill.name}`);
  console.log(`[干活] 主人说再试试 → 重跑上一件没办成的：「${skill.name}」`);
  lastFailedWork = null;
  return `【干活·已动手】主人让你把刚才没办成的那件事再试一次，你已经重新让「${skill.name}」去跑了，`
    + `**刚开始跑**，还要一会儿。这一轮只应一声，**别说"搞定了""好了"**，也别编结果。`;
}

function retryNothingNote(): string {
  const last = lastWorkForJudge();
  const head = `【干活·重试不了】主人说"再试试"，但你没法直接重跑。`;
  if (!last) {
    return `${head}你手上一件跑过的活都没有（多半是中间重启过，或者过太久清账了）。`
      + `**别硬猜他指的是哪件**——用你自己的口气问一句他要重来的是什么事。`;
  }
  const hours = Math.round((Date.now() - last.at) / 3600_000);
  const who = `「${last.name}」——交代的是「${last.input.slice(0, 60)}」`;
  if (last.ok) {
    return `${head}你上一件跑过的活是 ${who}，那件**办成了**。`
      + `办成了的别当没办成又跑一遍。用你自己的口气问一句：他说的再试是指这件，还是别的事。`;
  }
  return `${head}你上一件没办成的活是 ${who}，不过那已经是${hours >= 1 ? `${hours} 小时` : "刚才"}前的事了，`
    + `隔太久不敢替他做主直接重跑。**别猜别的活**——就照这件问一句"你是说那个 XX 吗"，`
    + `他点头你再动手。`;
}

async function applyWorkDecision(d: WorkDecision, runtime: ConversationRuntime, userText = "", hasImage = false, forcedPending?: Pending): Promise<string> {
  const injectedPending = Boolean(forcedPending && (d.do === "yes" || d.do === "no") && !askState.pending);
  if (injectedPending && forcedPending) askState.pending = forcedPending;
  try {
    return await applyWorkDecisionInner(d, runtime, userText, hasImage);
  } finally {
    if (injectedPending && askState.pending === forcedPending) askState.pending = null;
  }
}

async function applyWorkDecisionInner(d: WorkDecision, runtime: ConversationRuntime, userText = "", hasImage = false): Promise<string> {
  if (d.do === "none" && !looksLikeRetry(userText)) {
    const again = followUpOnOpenJob(userText, lastWork.lastDshJob);
    if (again) {
      console.log(`[干活] 主人在挑手上这件活的毛病 → 接着办：${again.slice(0, 70)}`);
      return applyLack(again, runtime, userText);
    }
  }
  if (looksLikeRetry(userText) && d.do !== "cancel" && d.do !== "no") {
    const note = await retryLastFailed(runtime);
    if (note) return note;
    if (d.do !== "lack") return retryNothingNote();
    console.log(`[干活] 「${userText.slice(0, 30)}」翻不到可重跑的旧账，但这句话自己说清了要办什么 → 照常办`);
  }
  if (d.do === "none" && looksLikeInstall(userText)) return installGateWhenNone(userText, runtime);
  if (d.do === "none" && askState.pending && Date.now() - askState.pending.at <= PENDING_FRESH_MS) {
    const ask = pendingAsk(askState.pending);
    if (ask) {
      console.log(`[干活] 「${userText.slice(0, 40)}」没听准，而「${ask.name}」还挂着没确认 → 提醒它把那件事再问一遍`);
      return `【还挂着一件事没确认】你刚问过主人要不要「${ask.name}」${ask.input ? `（${ask.input.slice(0, 60)}）` : ""}，`
        + `他这句话你没听准是答应还是没答应。`
        + `⚠ **这一轮你什么都没做，也什么都没在做**——绝不许说"我去弄了""在查了""弄好了喊你"，那是骗他。`
        + `接住他这句话（他要是补了条件，就照着补一句"那我按这个来"），然后**把那个问题再问清楚一次**，等他点头你才动。`;
    }
  }
  if (d.do === "skydive") {
    const activeDesktop = !talkToPhone() && isDesktopProvablyActiveFromEnv(envState);
    const lockState = await detectDesktopLocked({ recentActiveDesktop: activeDesktop });
    const userAway = talkToPhone() || envState.envIdleSec >= 300;
    const guiRoute = chooseGuiExecutor({
      goal: d.goal,
      desktopLocked: lockState.locked,
      userAway,
      miniSkydiveAvailable: isMiniSkydiveDshEnabled(),
      playwrightAvailable: true,
      hasAdbPhone: true,
    });
    if (guiRoute.executor === "playwright") {
      console.log(`[路由·GUI分流] ${guiRoute.reason} → 自动转交后台 Playwright（dsh）`);
      broadcast({ type: "work_step", payload: { text: `电脑${lockState.locked ? "已锁屏" : "无人值守"}，自动切后台浏览器处理…` } });
      return applyLack(d.goal, runtime, userText);
    }
    if (guiRoute.executor === "phone_handoff") {
      const handoffTitle = lockState.locked ? "🔒 电脑已锁屏无法点击" : "⏸ 需要你亲自接手";
      const handoffBody = `收到「${d.goal.slice(0, 32)}」，但${guiRoute.reason}。解锁电脑后再告诉我即可继续。`;
      pushPhoneNotice(handoffBody, handoffTitle, undefined, { kind: "ask_decision" });
      broadcast({ type: "work_step", payload: { text: `${handoffTitle}：已转手机提醒` } });
      return `【干活·锁屏转手机接力】${handoffBody} 如实简短告知主人即可，绝不假装已经点击完成。`;
    }
    const guiMode = guiRoute.mode;
    const guiTarget = guiRoute.executor === "miniskydive_phone" ? "phone" : "desktop";
    broadcast({ type: "work_step", payload: { text: `${guiMode === "show" ? "屏幕标注指引中" : guiTarget === "phone" ? "手机 ADB 操作中" : "MiniSkydive 视觉直操中"}：${d.goal.slice(0, 28)}…` } });
    noteActionSession({ domainId: "cap.skydive", cap: "skydive", goal: d.goal, targetApp: envState.envLastApp, status: "running" });
    const res = await dispatchMiniSkydiveFastGui({
      goal: d.goal,
      contextHint: [envState.envLastApp, envState.envTitle].filter(Boolean).join(" · "),
      mode: guiMode,
      targetOverride: guiTarget,
      desktopLockedOverride: lockState.locked,
      onStep: (ev) => {
        broadcast({ type: "work_step", payload: { text: ev.text } });
      },
      onDone: (done) => {
        updateActionSessionStatus(done.aborted ? "interrupted" : "done");
        const report = buildMiniSkydiveOutcomeReport(d.goal, done);
        if (report) {
          recordFact(report.factKind, report.factWhat, report.ok);
        } else {
          recordFact(done.ok ? "work_done" : "work_failed", `视觉操作（${d.goal.slice(0, 60)}）`, done.ok);
        }
        dismissMatchingPromises(d.goal);
        if (!report) return;
        broadcast({
          type: "work_step",
          payload: {
            text: report.stepText,
          },
        });
        const handoff = buildMiniSkydivePhoneHandoffText(d.goal, done);
        if (handoff) {
          pushPhoneNotice(handoff.body, handoff.title, undefined, { kind: "ask_decision" });
        }
        if (report.shouldSpeak && report.spokenLine) {
          if (clients.petSpeak) {
            clients.petSpeak(report.spokenLine, { emotion: report.emotion, replace: true });
          } else {
            broadcast({ type: "system", payload: { text: report.spokenLine.slice(0, 90) } });
          }
          archiveMessage("assistant", report.spokenLine, {
            emotion: report.emotion,
            meta: {
              source: "miniskydive_report",
              goal: d.goal.slice(0, 80),
              ok: report.ok,
              paused: report.paused,
              blockKind: done.block?.kind || "none",
            },
          });
        }
      },
    });
    if (res.ok && res.started) {
      spendEnergy(SPEND.quickGui, `干活·MiniSkydive·${d.goal.slice(0, 16)}`);
      console.log(`[路由·MiniSkydive] 直连本机视觉引擎起手：${d.goal.slice(0, 60)}`);
      return `【干活·已动手】已经通过路由直连本机 MiniSkydive 视觉手眼引擎开始执行「${d.goal.slice(0, 44)}」，后台正在${guiMode === "show" ? "屏幕上画框指引" : "看屏点击/输入"}中。自然简短应一声“好嘞，我这就动手点开/帮你标出来”，绝不编造已经完成的细节。`;
    }
    if (privacyOn()) {
      return `【干活·隐私拦截】${res.note}。如实简短告知主人即可。`;
    }
    console.warn(`[路由·MiniSkydive] 后台引擎不可用（${res.note}），平滑回落 dsh`);
    return applyLack(d.goal, runtime, userText);
  }
  if (d.do === "mcp") return applyMcp(d.cap, d.task, d.sure, runtime);
  if (d.do === "look") return hasImage ? "" : applyLook(d.task, d.sure);
  if (d.do === "camera_look") return hasImage ? "" : applyCameraLook(d.target, d.goal, d.prompt, d.action);
  if (d.do === "lack") return applyLack(d.want, runtime, userText);
  if (d.do === "open") {
    const skill = openSkillFor(d.target);
    if (!d.sure) return askFirst(skill, "", `主人这句话【像是】想让你打开「${d.target.name}」，但话没说满，你也不太确定`);
    const task = startWorkTask(skill, "", "chat");
    startWorkRuntimeProjection(task, runtime);
    spendEnergy(SPEND.work, `干活·打开${d.target.name}`);
    return `【干活·已动手】主人这句话是让你打开「${d.target.name}」，你已经打开了。自然地应一声"打开啦～"这类，别装没做、也别长篇大论。`;
  }
  if (d.do === "run") {
    if (isAgentHubWorkSkill(d.skill)) return applyAgentHub(d.input || userText, d.sure, runtime);
    if (d.skill.confirm) {
      return askFirst(d.skill, d.input, `主人这句话像是想让你执行「${d.skill.name}」${d.input ? `（内容：${d.input}）` : ""}——这个技能主人定了"执行前先问我一声"`);
    }
    if (!d.sure) {
      return askFirst(d.skill, d.input, `主人这句话【像是】想让你执行「${d.skill.name}」${d.input ? `（内容：${d.input}）` : ""}，但话没说满，你也不太确定`);
    }
    const task = startWorkTask(d.skill, d.input, "chat");
    startWorkRuntimeProjection(task, runtime);
    spendEnergy(SPEND.work, `干活·${d.skill.name}`);
    return d.skill.kind === "app"
      ? `【干活·已动手】主人这句话是让你「${d.skill.name}」，你已经打开了。自然地应一声"打开啦～"这类，别装没做、也别长篇大论。`
      : `【干活·已动手】主人这句话是让你「${d.skill.name}」${task.input ? `（内容：${task.input}）` : ""}，你已经在后台开始跑了（跑完你会另外汇报）。自然地应一声"好嘞我去弄了~"这类，别现在就编结果——结果还没出来。`;
  }
  if (d.do === "yes" && askState.pending?.kind === "cameraLook") {
    const p = askState.pending; setPending(null);
    return applyCameraLook(p.target, p.goal, p.prompt, "snap_now");
  }
  if (d.do === "yes" && askState.pending?.kind === "mcpInstall") {
    const { candidate, want } = askState.pending; setPending(null);
    return installProposed(candidate, want, runtime);
  }
  if (d.do === "yes" && askState.pending?.kind === "toolPermit") {
    const { skillId, input, tools } = askState.pending; setPending(null);
    const skill = listWorkSkills().find((k) => k.id === skillId);
    if (!skill) return `【干活】刚才那只手已经不在清单里了，跟主人说一声，问他要不要换个法子。`;
    const task = startWorkTask(skill, input, "chat", tools);
    startWorkRuntimeProjection(task, runtime);
    spendEnergy(SPEND.work, `干活·${skill.name}`);
    console.log(`[权限] 主人放行 ${tools.join("、")} → 「${skill.name}」带着新权限重跑`);
    return `【干活·已动手】主人放行了${permitWords(tools)}，你已经带着这几样权限让「${skill.name}」重跑同一件事了。`
      + `**刚开始跑**，还要一会儿。这一轮只应一声，**别说"搞定了""装好了"**，也别编结果。`
      + `⚠ 顺口说清一句：这几样只在这一趟管用，跑完就没了，他登记的设置你一个字都没动。`;
  }
  if (d.do === "yes" && askState.pending?.kind === "handInstall") {
    const { plan, want } = askState.pending; setPending(null);
    return installHandNow(plan, want);
  }
  if (d.do === "yes" && askState.pending?.kind === "mcpCall") {
    const { cap, args, task, offered } = askState.pending; setPending(null);
    grants.grant(cap.id, Date.now());
    grants.use(cap.id, Date.now());
    if (offered && wantsNoMoreAsking(userText)) {
      const r = await setMcpToolTrust(cap.id, true);
      console.log(`[授权] 主人发话：「${cap.name}」${r.note}`);
    }
    return runMcpNow(cap, args, task, runtime);
  }
  if (d.do === "yes" && askState.pending?.kind === "agentHub") {
    const { task } = askState.pending; setPending(null);
    grants.grant(AGENT_HUB_CAPABILITY_ID, Date.now());
    grants.use(AGENT_HUB_CAPABILITY_ID, Date.now());
    return runAgentHubNow(task, runtime);
  }
  if (d.do === "yes" && askState.pending?.kind === "workOffer") {
    const p = askState.pending; setPending(null);
    if (!p.byConsole) noteWorkOfferDecision(p, "yes", userText);
    if (answeredEventOffer(p.goalId)) broadcastEventOffers();
    const askedEvent = p.goalId.startsWith("event:") && !p.doneChecked ? eventOfferById(p.goalId) : null;
    const saidDone = askedEvent ? offerDoneSince(askedEvent) : null;
    if (saidDone) {
      const reason = `你在「${saidDone.chat}」说过「${saidDone.line.slice(0, 36)}」，像是已经办完了`;
      console.log(`[提议] 点了去办，但他在「${saidDone.chat}」说过：「${saidDone.line.slice(0, 40)}」→ 先不做，问一句`);
      setPending({ ...p, ask: "这件还要我做吗？", confirmReason: reason, at: Date.now(), byConsole: true, doneChecked: true });
      return `【先没动手】他让你办「${p.ask}」，可他在「${saidDone.chat}」说过：「${saidDone.line.slice(0, 60)}」，这件像是已经办完了。你还没开始做，什么都没动。把这句原话告诉他，问他还要不要做，就一句话。`;
    }
    if (askedEvent?.deliver) {
      const { offerSentFiles, readyForOffer } = await import("./appTasks/fromOffer");
      const sent = await offerSentFiles(askedEvent);
      if (sent.length) {
        const when = new Date(sent[0].createTime * 1000).toLocaleTimeString("zh-CN", { timeZone: getAppTimeZone(), hour: "2-digit", minute: "2-digit", hour12: false });
        const names = sent.slice(0, 3).map((f) => `「${f.name}」`).join("");
        const local = readyForOffer(askedEvent)?.files.find((x) => sent.some((f) => f.name.toLowerCase() === x.name.toLowerCase()));
        const same = local ? `，就是他电脑里「${dirTail(local.dir)}」那份` : "";
        const chat = chatLabelOf(askedEvent.from) || askedEvent.from;
        const reason = `${when} 你已在「${chat}」发过${names}${same ? same.replace("他电脑里", "电脑里") : ""}`;
        console.log(`[提议] 点了去办，但他 ${when} 已经在「${chat}」发了 ${sent.map((f) => f.name).join("、")} → 先不做，问一句`);
        setPending({ ...p, ask: "这件还要我做吗？", confirmReason: reason, at: Date.now(), byConsole: true, doneChecked: true });
        return `【先没动手】他让你办「${p.ask}」，可他 ${when} 已经在「${chat}」自己发了${names}${same}，像是已经把这件交出去了。你还没开始做，什么都没动。告诉他你看到他发了这个文件，问他还要不要你做，就一句话；别说这件办完了。`;
      }
    }
    const { want, said } = offerBrief(p, userText);
    const guide = p.guide?.trim() || (p.byConsole ? "" : guideFromSaid(userText));
    if (guide) console.log(`[提议] 他交代了做法：${guide.slice(0, 60)}`);
    const guideLine = guide ? `\n他点头时交代了做法：「${guide}」。照这个办，别自己换办法。` : "";
    const nodHead = (p.goalId.startsWith("route:")
      ? `【他点头了】你刚才问他「${p.ask}」，他说好 —— 这是他要你办的事，现在开始办。`
      : `【提议·他点头了】你刚才主动问他「${p.ask}」，他答应了 —— 这件是你自己提的，别说不记得、别反问他。`) + guideLine;
    const wxParts = (p.goalId || "").startsWith("event:wx:") ? p.goalId.slice("event:wx:".length).split(":") : [];
    const wechatChatId = wxParts.length ? wxParts[0] : undefined;
    const dp = draftParts(p.task);
    if (dp) {
      console.log(`[提议] 主人点头了 → 拟一句问「${dp.who}」的话（回话里写，不发）`);
      const ev = p.goalId.startsWith("event:") ? eventOfferById(p.goalId) : null;
      const about: string[] = [];
      try {
        const id = personByExactName(dp.who);
        const brief = id ? personBrief(id) : "";
        if (brief) about.push(brief);
        const style = id ? await ownerDraftStyle(id, liveCardDeps().client, 12) : { said: [], tone: [], quirks: [] };
        if (style.tone.length) about.push(`主人自己跟${dp.who}说话的口气（只描述主人）：${style.tone.join(" ")}`);
        if (style.said.length) about.push(`主人最近发给${dp.who}的原话（照这个口气和长短写，不学对方口癖）：${style.said.map((s) => `「${s}」`).join("")}`);
        if (style.quirks.length) about.push(`${dp.who}自己的口癖（主人从没这么说过，绝不写进拟稿）：${style.quirks.map((q) => `「${q}」`).join("")}`);
      } catch {  }
      return `${nodHead}\n${draftBrief(dp, ev?.why ?? "", about)}`;
    }
    const q = quickQuery(p.task);
    if (q) {
      const hits = await runTool("search", q, () => webSearch(q, 5, p.ask), { source: "chat", summarize: (h) => `命中 ${h.length} 条` });
      recordFact("search", `${q}（${hits.length} 条）`, hits.length > 0);
      console.log(`[提议] 主人点头了 → 快查「${q}」，命中 ${hits.length} 条（不派 dsh）`);
      if (!hits.length) return `${nodHead}\n【快查】你搜了「${q}」，一条都没搜到。照实说没搜到，问他要不要换个说法再查。`;
      setPending({ kind: "workOffer", ask: "要我整理成一份文档吗？", task: quickToDoc(q), goalId: `${p.goalId}:doc`, at: Date.now() });
      return `${nodHead}\n【快查】你搜了「${q}」，下面是搜到的。用三四句话把要紧的说给他听（说明是网上搜的），最后问一句要不要整理成一份文档。\n${hitsForPrompt(hits)}`;
    }
    const exported = await tryChatExport(p.task, "").catch(() => null);
    if (exported) {
      console.log(`[提议] 主人点头了 → 导出聊天记录（大脑自己办）：${p.task}`);
      if (p.goalId.startsWith("promise:")) closePetGoal(p.goalId, "done");
      return `${nodHead}\n${exported}`;
    }
    const evDeliver = (p.goalId.startsWith("event:") || p.goalId.startsWith("todo-offer:")) ? eventOfferById(p.goalId) : null;
    const { addToIndex, cardForOffer, folderForDeliverOffer } = await import("./appTasks/fromOffer");
    const { SOURCES_DIR_NAME } = await import("./appTasks/folder");
    const evCard = evDeliver ? await cardForOffer(evDeliver) : null;
    if (evDeliver && (evDeliver.deliver || evCard?.direct?.length || guide)) {
      try {
        const prepFor = todoIdOfOffer(evDeliver.id);
        const brief = prepFor !== null ? projectBriefFor(prepFor) : null;
        const fullGuide = brief ? [guide && `他这次点头时说的（最优先）：${guide}`, brief.guide].filter(Boolean).join("\n\n") : guide;
        const r = await folderForDeliverOffer(evDeliver, userText, Date.now(), undefined, evCard, fullGuide);
        if (brief?.raws.length) {
          for (const raw of brief.raws) fs.writeFileSync(path.join(r.folder, SOURCES_DIR_NAME, raw.name), raw.text, "utf8");
          addToIndex(r.folder, brief.raws.map((raw) => `- ${raw.name} —— ${raw.note}`));
        }
        const prepTodo = todoIdOfOffer(evDeliver.id);
        if (prepTodo !== null) { markTodoTask(prepTodo, { folder: r.folder, agent: r.agent.name, at: Date.now() }); broadcastTodos(); }
        console.log(`[提议] 主人点头了 → 建了任务文件夹交给 ${r.agent.name}：${r.folder}（聊天里的文件取了 ${r.files.length} 份，卡上的材料 ${evCard?.direct?.length ?? 0} 份）`);
        if (r.agent.skill) {
          startWorkTaskQueued(r.agent.skill, r.instruction, "manual", ["Read", "Write", "Edit", "Glob", "Grep"], { cwd: r.folder });
          if (r.ready?.done) return `${nodHead}\n【已交出去·先核对】这件活，电脑里「${r.ready.files[0].name}」像是他已经做好了。你已经建好任务文件夹（${r.folder}），交给「${r.agent.name}」先核对它是不是就是要交的：对得上就不重做，只补缺的。一两句告诉他这个，核对完会写在文件夹的「交接」里，别说已经核对完了。`;
          return `${nodHead}\n【已交出去】这件${evDeliver.deliver ? `要交${evDeliver.deliver.files}的` : ""}活，你已经建好任务文件夹（${r.folder}），交给「${r.agent.name}」在做了${r.files.length ? `，微信里的 ${r.files.map((n) => `「${n}」`).join("")} 已经放进去当材料` : ""}${r.ready?.files.length ? `，电脑里找到的 ${r.ready.files.length} 份相关文件也写进了任务书` : ""}。一两句告诉他交给谁了、做完会在文件夹的「产出」里，别说你已经做完。`;
        }
        const note = (await runWithDshHere(r.instruction, userText, runtime, { intoCwd: r.folder })) ?? dshDownNote(r.instruction);
        return `${nodHead}\n${note}`;
      } catch (e) {
        console.warn("[提议] 任务文件夹没建成，照旧交给 dsh：", e instanceof Error ? e.message : e);
      }
    }
    console.log(`[提议] 主人点头了 → 交给 dsh：${p.task}`);
    const wantGuided = guide ? `${want}\n主人交代的做法（照这个做，优先于你自己的判断）：${guide}` : want;
    const ran = await runWithDshHere(wantGuided, said, runtime, {
      ...(wechatChatId ? { wechatChatId } : {}),
      ...(p.goalId.startsWith("promise:") ? { promiseGoalId: p.goalId } : {}),
    });
    const note = ran ?? dshDownNote(wantGuided);
    return `${nodHead}\n${note}`;
  }
  if (d.do === "no" && askState.pending) {
    if (askState.pending.kind === "workOffer") {
      const declined = (askState.pending.ask || askState.pending.task).slice(0, 80);
      noteWorkOfferDecision(askState.pending, "no", userText);
      if (answeredEventOffer(askState.pending.goalId)) broadcastEventOffers();
      if (askState.pending.goalId.startsWith("promise:")) closePetGoal(askState.pending.goalId, "dropped");
      else if (!askState.pending.goalId.startsWith("route:")) noteGoalTouched(askState.pending.goalId, "declined");
      setPending(null);
      return `【提议·已婉拒】主人刚才点掉/婉拒的只是「${declined}」这一件事，那这件事就不做了。轻轻应一声就好，别再劝、别换个说法再提。⚠ 这只针对「${declined}」这一条——如果后台还有别的正在跑的任务，千万别混淆、也别反问主人要不要停掉别的活。`;
    }
    if (askState.pending.kind === "meetingOffer") {
      const where = askState.pending.more?.length ? "微信里那几个聊天" : askState.pending.source ? `「${askState.pending.source}」里` : "会上";
      for (const id of [askState.pending.offerId, ...(askState.pending.more ?? [])]) answerOffer(id, [], "voice");
      setPending(null);
      broadcastOffers();
      broadcastEventOffers();
      return `【待办】主人说${where}那几条不用记，那就不记。轻轻应一声就好，别再劝、别再提。`;
    }
    if (askState.pending.kind === "mcpInstall") {
      const n = askState.pending.candidate.evidence.packageName || askState.pending.candidate.id;
      setPending(null);
      return `【能力】主人不想装「${n}」，那就不装。轻轻应一声，别再劝、别再提这事。`;
    }
    if (askState.pending.kind === "handInstall") {
      const n = askState.pending.plan.hand.name;
      setPending(null);
      return `【能力】主人不想装「${n}」，那就不装。轻轻应一声，别再劝、别再提这事。`;
    }
    if (askState.pending.kind === "toolPermit") {
      const words = permitWords(askState.pending.tools);
      setPending(null);
      return `【干活】主人不放这几样权限（${words}），那这件事就到此为止。轻轻应一声，`
        + `**别再劝、别换个说法再问一遍**，也别自己想别的路子绕过去。`;
    }
    if (askState.pending.kind === "dshPermit") return await applyDshReply(askState.pending, userText, runtime);
    if (askState.pending.kind === "whereAsk") {
      setPending(null);
      return "【干活】主人说不用找了，那就不找。轻轻应一声就好。";
    }
    if (askState.pending.kind === "todoDone") {
      const what = askState.pending.what;
      if (askState.pending.cause === "received") noteReceivedAnswer(askState.pending.todoId, "no");
      setPending(null);
      return `【待办】他说「${what}」还没办完，那就留着，你什么都没动。轻轻应一声就好，别追问。`;
    }
    if (askState.pending.kind === "cameraLook") {
      setPending(null);
      return "【镜头】主人说不用拍了，那就绝不开摄像头，轻轻应一声就好，别再劝。";
    }
    const name = askState.pending.kind === "skill" ? askState.pending.skill.name
      : askState.pending.kind === "agentHub" ? "AgentHub 长任务"
        : askState.pending.cap.name;
    setPending(null);
    return `【干活】主人不想执行「${name}」了，轻轻应一声就好，别再追问、别再提这事。`;
  }
  if (askState.pending?.kind === "dshPermit" && d.do === "yes") return answerDshPermit(askState.pending, true);
  if (d.do === "yes" && askState.pending?.kind === "todoDone") {
    const { todoId, what, why, cause } = askState.pending;
    setPending(null);
    if (cause === "received") noteReceivedAnswer(todoId, "yes");
    if (!openTodos(200).some((t) => t.id === todoId)) return `【待办】「${what}」已经不在待办里了（可能他在控制台关过），不用再划。轻轻应一声。`;
    closeTodo(todoId, "done", why);
    broadcastTodos();
    return `【待办】他说「${what}」办完了，你已经把它从待办里划掉了。轻轻应一声就好。`;
  }
  if (d.do === "yes" && askState.pending?.kind === "meetingOffer") {
    const all = [askState.pending.offerId, ...(askState.pending.more ?? [])].map((id) => reviewOfferFor(id)).filter((o): o is NonNullable<typeof o> => !!o && o.state === "pending");
    const where = askState.pending.more?.length ? "微信里那几个聊天" : askState.pending.source ? `「${askState.pending.source}」里` : "会上";
    setPending(null);
    if (!all.length) return `【待办】那份清单已经处理过了（可能他在控制台点过），不用再记。轻轻应一声。`;
    const ids: number[] = [], titles: string[] = [];
    let skippedEveryone = 0;
    for (const o of all) {
      const mineItems = o.items.map((it, i) => ({ it, i })).filter((x) => x.it.why !== "everyone");
      skippedEveryone += o.items.length - mineItems.length;
      const got = answerOffer(o.id, mineItems.map((x) => ({ i: x.i })), "voice");
      ids.push(...got);
      if (got.length) titles.push(...mineItems.map((x) => x.it.title));
    }
    broadcastTodos();
    broadcastOffers();
    broadcastEventOffers();
    if (ids.length) {
      todoEcho.last = { at: Date.now(), said: `${where === "会上" ? "会后" : where}那句「要我都记进待办吗」`, outcome: "recorded", what: titles.join("；") };
      if (process.env.PARTITA_TODO_ECHO !== "0") {
        const line = `记下了${where}的 ${ids.length} 件：${titles.map((x, i) => `${i + 1}. ${x}`).join("；")}`;
        archiveMessage("idle_thought", line, { meta: { source: "todo_echo" } });
        broadcast({ type: "idle_thought", payload: { text: line, emotion: "neutral" } });
      }
    }
    return ids.length
      ? `【待办·已记】你已经把${where}的 ${ids.length} 条记进了待办表：${titles.map((x) => `「${x}」`).join("、")}。`
        + `简短应一声「记上了」即可，别念原话、别追问、别展开解释。${skippedEveryone > 0 ? `（另有 ${skippedEveryone} 条对全员说的未自动记，不需主动展开，提一句或略过都行。）` : ""}`
      : `【待办】想记的时候没记成（待办表那边出了问题）。老实跟他说没记上，让他去控制台待办页手动勾一下。`;
  }
  if (d.do === "yes" && askState.pending?.kind === "skill") {
    const { skill, input } = askState.pending; setPending(null);
    if (skill.fallback) { grants.grant(skill.id, Date.now()); grants.use(skill.id, Date.now()); }
    const task = startWorkTask(skill, input, "chat");
    startWorkRuntimeProjection(task, runtime);
    spendEnergy(SPEND.work, `干活·${skill.name}`);
    return skill.kind === "app"
      ? `【干活·已动手】主人答应了，你已经打开「${skill.name}」。应一声就好。`
      : `【干活·已动手】主人答应了，「${skill.name}」${task.input ? `（内容：${task.input}）` : ""}**刚开始跑**，还要一会儿。这一轮只应一声「我这就去弄」「在弄了」这类，**别说"搞定了""好了""完成了"**——它才刚起步，你现在什么结果都还没有。跑完了你会另外收到通知，那时候再报结果。`;
  }
  if (d.do === "cancel") {
    if (dshBusy()) {
      const js = dshJobs();
      await cancelDsh("主人叫停");
      console.log(`[dsh] 主人叫停：${js.map((j) => `「${j.goal.slice(0, 30)}」`).join("、")}`);
      return `【停下了】主人让你别跑了，你手上${js.length > 1 ? `那 ${js.length} 件活` : "那趟活"}**已经在停了**。`
        + `应一声就行，**别道歉、也别说自己没办成**——是他让停的。`
        + `⚠ 别问要不要接着跑：他要接着跑会自己说。`;
    }
    const running = runningWorkTasks();
    if (running.length) {
      const task = running[0];
      cancelWorkTask(task.id);
      return task.provider === "agenthub"
        ? `【干活】你已经按主人的意思向「${task.skillName}」发出停止请求，正在等 AgentHub 确认。跟他说已经在停，**别提前说停好了**。`
        : `【干活】你按主人的意思停掉了正在跑的「${task.skillName}」，跟他说一声停好了。`;
    }
  }
  return "";
}

initSovits();
let sovitsBootTimer: ReturnType<typeof setTimeout> | null = null;
let sovitsBootAt = 0;
function scheduleSovitsBoot(delayMs: number, why: string): void {
  if (!isInstalled() || getTtsConfig().engine !== "gptsovits") return;
  const at = Date.now() + delayMs;
  if (sovitsBootAt && sovitsBootAt <= at) return;
  if (sovitsBootTimer) clearTimeout(sovitsBootTimer);
  sovitsBootAt = at;
  console.log(`[语音引擎] 计划 ${Math.round(delayMs / 1000)} 秒后启动（${why}）`);
  sovitsBootTimer = setTimeout(() => { sovitsBootTimer = null; void ensureRunning(); }, delayMs);
}
scheduleSovitsBoot(8 * 60_000, "开机兜底·先让桌宠把画面立起来");
setTimeout(() => { void withBrainPhase("boot:streamAsr", () => initStreamAsr()); }, 1500).unref?.();
setTimeout(() => { void withBrainPhase("boot:speaker", () => initSpeaker()); }, 4000).unref?.();
if (MIC_FINALIZE_ON && asrSettings().finalize !== "cloud") {
  setTimeout(() => { void withBrainPhase("boot:offlineAsr", () => initOfflineAsr()); }, 6500).unref?.();
}
applyPendingCoreRestore();
initMemory();
initEntityGraph();
startEntityGraphHydrator();
startWellnessGuardrailWatcher();
initTodos();
initPhoneNotes();
wireProjectAuto(() => broadcastEventOffers());
wireTodoPrepOffers(() => broadcastEventOffers());
startQuests(
  broadcastTodos,
  (text) => broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } }),
  async (job) => {
    const matLines = job.materials
      .map((m, i) => `${i + 1}. 缺口「${m.spec}」→ ${m.proof}${m.attachment ? `（已存入 素材/${m.attachment}）` : ""}`)
      .join("\n");
    const resumeInst = [
      `继续推进任务目录「${job.folder}」里的任务「${job.title}」。`,
      "【本趟续跑说明 · 补料已收齐】",
      matLines || "所有补料已写入 素材/ 与 素材清单.md。",
      "请直接读取 素材/ 里新到的文件和原有脚本/草稿，继续完成未完步骤与数据计算，并在收工时写好 收工报告.json。",
    ].join("\n");
    try { appendLog(job.folder, `补料已收齐，自动重新拉起 ${job.agent} 续跑下一步`, Date.now()); } catch {  }
    const res = await runWithDshHere(job.title, resumeInst, undefined, { intoCwd: job.folder });
    return res !== null;
  },
);
setDeskHeavyReworkRunner(async (req) => {
  const res = await runWithDshHere(req.goal, req.instruction, undefined, {
    intoCwd: req.folder,
    onSettled: req.onSettled,
  });
  return { started: res !== null, note: res ?? "dsh 当前不可用" };
});
setScanBatchHooks({
  notifyBubble: (text, media) => {
    const rich = media
      ? buildMediaRichBubble(
          `http://127.0.0.1:${AVATAR_PORT_NOW}/__scan_page?batch=${encodeURIComponent(media.batchId)}&page=${media.pageIndex}`,
          `扫描整理 · ${media.title}`,
          media.summary,
          [
            { id: "open", label: "查看扫描件", tone: "primary", kind: "open_admin", tab: "taskdesk" },
            { id: "ok", label: "收起", tone: "ghost", kind: "dismiss" },
          ],
        )
      : undefined;
    broadcast({ type: "idle_thought", payload: { text, emotion: "neutral", ...(rich ? { rich } : {}) } });
  },
});
if (isConnectionModuleEnabled("conn-files")) {
  startFileIndex();
} else {
  console.log("[模块门控] 本机文件索引（conn-files）已在模块中心关闭，跳过启动扫描");
}
onFileIndexChange(() => pushFileIndex(null));
onFileIndexProgress((p) => broadcast({ type: "file_index_progress", payload: p }));
onFileJobDone(() => { const d = fileIndexDb(); if (d) { void refreshHabits(d).then(() => pushFileIndex(null)); pushFileIndex(null); } });
setOnFollowupChange(() => { syncTimed(); broadcastTodos(); broadcastOffers(); broadcastEventOffers(); });
setOnFollowupClosed((text) => {
  archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
  broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
  console.log(`[回头看] 气泡：${text.slice(0, 120)}`);
});
startTicketSync(() => broadcastEventOffers());
startTodoSweep(() => broadcastTodos());
wireRecordingBroadcast();
wireSessionBroadcast();
wireTimetableBroadcast();
resumeRecordings();
initPeople();
try { syncWechatInteractionVisibility(); } catch {  }
scheduleFaceSync();
if (initObserved()) migrateLegacyScreenrecEpisodes();
startEventTracking(() => {
  syncTimed();
  broadcastTodos();
  if (!privacyOn()) getActiveEdgeBridge()?.pushTodoSnapshot();
}, (event, line) => {
  applyFollowups([{
    item: { id: event.id, ref: 1, kind: "todo", what: event.what, dueAt: event.dueAt, hasDue: true, quote: "", crossChat: true },
    state: "done", evidenceAt: line.atMs, quote: line.text, dueAt: "",
  }], "本人聊天");
}, meetingSceneSourceNow);
startGmailSync(() => { broadcastOffers(); broadcastTodos(); });
startMailSync(() => { broadcastOffers(); broadcastTodos(); });
registerBuiltinPresenceSources(() => ({ envUpdatedAt: envState.envUpdatedAt, envIdleSec: envState.envIdleSec }));
initScreenTime();
initWorklog();
initWorkTasks();
rehydrateWorkFacts();
initPersona();
initRelationship(earliestMemoryMs());
console.log(`[关系] ${closenessDebug()}`);
initEnergy();
initMemeStore();
setTimeout(() => resumePendingMemeResearch(), 20_000).unref?.();
initBuiltinRanaStore();
initRanaKnowledgeStore();
startBuiltinRanaScheduler({
  shouldRun: () => {
    if (!isConnectionModuleEnabled("conn-rana")) return false;
    const c = loadRanaStoredConfig();
    return c.mode !== "off" && c.builtinEnabled && c.builtinAutoSync;
  },
  isAiNotesEnabled: () => loadRanaStoredConfig().builtinAiNotes,
  onSynced: async () => { await syncRanaKnowledgeAndMemes(); },
});
if (isConnectionModuleEnabled("conn-rana")) {
  startRanaKnowledgeSyncScheduler();
} else {
  console.log("[模块门控] 内置 Rana 收藏库（conn-rana）已在模块中心关闭，跳过定时同步");
}
setTimeout(() => { warmToneProfileFromObserved(); }, 18_000).unref?.();

setTimeout(() => {
  void withBrainPhase("boot:embed", async () => {
    await initEmbed();
    if (!embedReady()) return;
    await warmSemanticRouter();
    enqueueLowPriorityTask("boot:embed-backfill", async () => {
      const obsN = await backfillObservedVecs().catch(() => 0);
      if (obsN) console.log(`[向量] 见闻库回填 ${obsN} 条`);
      await yieldEventLoop();
      const memeN = await backfillMemeVecs().catch(() => 0);
      if (memeN) console.log(`[向量] 梗库回填 ${memeN} 条`);
      await yieldEventLoop();
      const ranaKbN = await backfillRanaKnowledgeVecs().catch(() => 0);
      if (ranaKbN) console.log(`[向量] Rana知识沉淀回填 ${ranaKbN} 条`);
      await yieldEventLoop();
      const todo = episodesNeedingVec();
      if (todo.length) {
        console.log(`[向量] 开始回填 ${todo.length} 条旧记忆的向量…`);
        let n = 0;
        for (const e of todo) {
          const v = await embedText(e.text);
          if (v) { setEpisodeVec(e.id, vecToBuf(v)); n++; }
          if (n % 8 === 0) await yieldEventLoop();
        }
        console.log(`[向量] 回填完成 ${n}/${todo.length} 条`);
      }
      const ftodo = factsNeedingVec();
      if (ftodo.length) {
        let m = 0;
        for (const f of ftodo) {
          const v = await embedText(f.text);
          if (v) { setFactVec(f.id, vecToBuf(v)); m++; }
          if (m % 8 === 0) await yieldEventLoop();
        }
        console.log(`[向量] 画像回填 ${m}/${ftodo.length} 条`);
      }
      const rtodo = rulesNeedingVec();
      if (rtodo.length) {
        let r = 0;
        for (const rule of rtodo) {
          const v = await embedText(rule.text);
          if (v) { setRuleVec(rule.id, vecToBuf(v)); r++; }
          if (r % 8 === 0) await yieldEventLoop();
        }
        console.log(`[向量] 规则回填 ${r}/${rtodo.length} 条`);
      }
    }, { dedupeKey: "boot:embed-backfill" });
  });
}, 12_000).unref?.();

onSovitsStatus((s) => broadcast({ type: "sovits_status", payload: s }));

const runRowOfTask = new Map<string, number>();

function permitAsk(t: WorkTask): string {
  const tools = permissionWall(t.output);
  if (!tools.length) return "";
  const skill = listWorkSkills().find((k) => k.id === t.skillId);
  if (!skill) return "";
  const w = widenAllowedTools(skill.target, tools);
  const words = permitWords(tools);
  if (!w.added.length) {
    console.log(`[权限] 「${skill.name}」撞墙要 ${tools.join("、")}，但加不了：${w.why}`);
    return `没办成——「${skill.name}」说它没权限${words ? `${words}` : ""}，`
      + `${w.why}。我这边加不上，得你去🛠️干活页把它的命令改一下。`;
  }
  setPending({ kind: "toolPermit", skillId: skill.id, input: t.input, tools: w.added, at: Date.now() });
  console.log(`[权限] 「${skill.name}」撞墙 → 开口要：${w.added.join("、")}（同意就只放这一趟）`);
  return `差一点——「${skill.name}」卡在权限上了，它还差${permitWords(w.added)}这几样。`
    + `我可以就这一趟放开给它，跑完就收回，也不动你登记的设置。放吗？`;
}

const writtenOfTask = new Map<number, string[]>();

function filesWrittenDuring(paths: readonly string[], sinceMs: number): string[] {
  if (!Number.isFinite(sinceMs)) return [];
  const out: string[] = [];
  for (const p of paths) {
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.mtimeMs >= sinceMs - 2000) out.push(`${p}（${st.size} 字节）`);
    } catch {  }
  }
  return out.slice(0, 8);
}

async function reportWorkDone(t: WorkTask) {
  const written = writtenOfTask.get(t.id) ?? [];
  writtenOfTask.delete(t.id);
  const outcome = t.status === "done"
    ? await judgeWorkOutcome(judgeChat, { task: t.input || t.skillName, output: t.output, written })
    : { kind: "unclear" as const, why: t.output.trim().slice(-160) || "它没说原因" };
  const ok = t.status === "done" && outcomeIsDone(outcome);
  const linkedPromise = promiseOfTask.get(t.id);
  promiseOfTask.delete(t.id);
  if (linkedPromise && ok) {
    closePetGoal(linkedPromise, "done");
    console.log(`[它的目标] 承诺 ${linkedPromise} 经结果判定办成 → 已关单`);
  }
  lastFailedWork = ok ? null : { skillId: t.skillId, input: t.input, at: Date.now() };
  console.log(`[干活] 结果判定：「${t.skillName}」→ ${ok ? "办成了" : `没办成（${outcome.kind}）`}｜${outcome.why}`);
  recordFact(ok ? "work_done" : "work_failed", `${t.skillName}${t.input ? `（${t.input.slice(0, 50)}）` : ""}`, ok);
  recordToolRun("work", { arg: `${t.skillName}·结果`, ok, result: ok ? outcome.why : "", note: ok ? "" : outcome.why, source: "chat", taskId: String(t.id) });
  const row = runRowOfTask.get(String(t.id));
  if (row) { amendToolRun(row, ok, ok ? "" : outcome.why); runRowOfTask.delete(String(t.id)); }

  if (!ok && t.status !== "canceled") learnLater(judgeChat, {
    capId: t.provider === "agenthub" ? AGENT_HUB_CAPABILITY_ID : skillLoreId(t.skillId), capName: t.skillName,
    description: t.provider === "agenthub" ? (agentHubWorkSkill()?.desc || "外部持久长任务")
      : t.kind === "agent" ? "CLI 智能体（长活）" : t.kind === "app" ? "打开应用" : "跑命令",
    task: t.input || t.skillName, ok: false,
    outcome: `${outcome.kind === "asked_back" ? "它没动手，在反问" : outcome.kind === "refused" ? "它说自己做不了" : "看不出它做没做"}：${outcome.why}\n\n它的原话结尾：${t.output.trim().slice(-400) || "（它什么都没说）"}`,
  });

  if (!ok && t.status !== "canceled") void offerCapabilityAfterFallbackFailed(t);

  const place = dshPlaceOfTask.get(t.id);
  dshPlaceOfTask.delete(t.id);
  if (quietReports.delete(t.id)) {
    console.log(`[干活] 「${t.skillName}」的结果这一轮回复里已经说了 → 不再念一遍`);
    return;
  }

  let line: string;
  if (!ok) {
    line = `没办成…${outcome.why}`;
    const wallLine = permitAsk(t);
    if (wallLine) line = wallLine;
  } else {
    line = `弄好啦，「${t.skillName}」办完了~`;
    try {
      const r: any = await dchat({
        model: CHAT_MODEL, temperature: 0.7, max_tokens: 80,
        messages: [
          { role: "system", content: `你是桌宠，刚在后台替主人跑完一个任务【并且确实办成了】，现在主动喊他一声。一两句很口语的话，把对他有用的结论捎上；别念输出原文、别列条目、别用术语。只输出要说的话。` },
          { role: "user", content: `任务：「${t.skillName}」${t.input ? `（交代的内容：${t.input}）` : ""}\n它说：${t.output.trim().slice(-600)}` },
        ],
      });
      const out = (r.choices?.[0]?.message?.content ?? "").trim();
      if (out) line = out.slice(0, 140);
    } catch {  }
  }
  if (place) {
    const others = dshJobs().map((j) => j.cwd).filter((c) => c !== place);
    if (others.length) line = `${placeLabel(place, others)}那边：${line}`;
  }
  if (clients.petSpeak) clients.petSpeak(line);
  else broadcast({ type: "system", payload: { text: `🛠️ ${line}` } });
  archiveMessage("assistant", line, { meta: { source: "work_report", skill: t.skillName, status: ok ? "done" : "failed" } });
  console.log(`[干活] 汇报：${line}`);
}
onWorkEvent((ev) => {
  if (ev.kind === "task_started") {
    const rt = activePetRuntime();
    if (rt) startWorkRuntimeProjection(ev.task, rt);
    return;
  }
  broadcast({ type: "work_tasks", payload: { tasks: listWorkTasks() } });
  if (ev.kind !== "task_done") return;
  const t = ev.task;
  finishWorkRuntimeProjection(t);
  runRowOfTask.set(String(t.id), recordToolRun(
    t.provider === "agenthub" ? AGENT_HUB_CAPABILITY_ID : t.skillId.startsWith(OPEN_SKILL_PREFIX) ? "open" : "work",
    {
    arg: t.skillName,
    ok: t.status === "done",
    ms: t.endedAt && t.startedAt ? Math.max(0, Date.parse(t.endedAt) - Date.parse(t.startedAt)) : 0,
    result: t.output.trim().slice(-200),
    note: t.status === "done" ? "" : `${t.status === "canceled" ? "被停掉" : "失败"}${t.output.trim() ? `：${t.output.trim().slice(-160)}` : ""}`,
    source: t.source,
    taskId: String(t.id),
    at: Date.parse(t.endedAt) || Date.now(),
    },
  ));
  const folder = taskFolderOf(t);
  const quotaFailure = t.kind === "agent" && t.status === "failed" && detectAgentFailure(t.output)?.kind === "quota_exhausted";
  let handedOff: { fromName: string; nextName: string; reason: string; untilText: string } | null = null;
  if (t.kind === "agent" && t.provider !== "agenthub") {
    const agentId = t.skillId === DSH_SKILL_ID ? DSH_AGENT_ID : `skill:${t.skillId}`;
    if (t.status === "done") {
      if (clearAgentCooldown(agentId)) {
        console.log(`[路由兜底] 「${t.skillName}」执行成功，已清除冷却状态`);
        broadcast({ type: "deliver_agent", payload: deliverAgentView() });
      }
    } else if (t.status === "failed") {
      const rec = recordAgentFailure(agentId, t.skillName, t.output);
      if (rec) {
        broadcast({ type: "deliver_agent", payload: deliverAgentView() });
        if (fallbackEnabled()) {
          const plan = planAutoFallback(agentId, t.skillName, rec.failure, folder, t.input, taskAgents());
          if (plan) {
            const nextName = plan.next.name.replace(/（默认）$/, "");
            const untilText = formatCooldownUntil(rec.cooldown.until);
            handedOff = { fromName: rec.cooldown.agentName, nextName, reason: rec.failure.label, untilText };
            const note = `🛡️ 路由兜底：「${rec.cooldown.agentName}」因${rec.failure.label}冷却至 ${untilText}，已自动转交「${nextName}」接力继续`;
            console.log(note);
            if (folder) {
              try { appendLog(folder, `自动接力：${rec.cooldown.agentName} 因${rec.failure.label}中止，转交 ${nextName} 继续`, Date.now()); } catch {  }
              const tid = todoIdByFolder(folder);
              const card = eventCardByFolder(folder);
              const keys = [tid !== null ? `todo:${tid}` : "", card?.sources[0]?.key ?? ""].filter(Boolean);
              for (const k of keys) logProof(k, { step: "在准备", at: Date.now(), kind: "点了去办", line: `自动接力转交 ${nextName}（${rec.cooldown.agentName} ${rec.failure.label}）`, ref: folder });
              if (tid !== null) broadcastTodos();
            }
            broadcast({ type: "system", payload: { text: note } });
            if (plan.next.skill) {
              startWorkTaskQueued(plan.next.skill, plan.instruction, t.source, folder ? ["Read", "Write", "Edit", "Glob", "Grep"] : [], folder ? { cwd: folder } : {});
            } else {
              void runWithDshHere(plan.instruction, "", undefined, folder ? { intoCwd: folder } : {}).catch((e) => console.warn("[路由兜底] dsh 自动接力出错：", e instanceof Error ? e.message : e));
            }
          }
        }
      }
    }
  }
  if (!handedOff) playWorkOutcome(t.status === "done", t.skillName);
  if (folder && !handedOff) {
    const todoId = todoIdByFolder(folder);
    const card = eventCardByFolder(folder);
    const keys = [todoId !== null ? `todo:${todoId}` : "", card?.sources[0]?.key ?? ""].filter(Boolean);
    const at = Date.parse(t.endedAt) || Date.now();
    try {
      const report = finalizeWorkReport(folder, {
        taskStatus: t.status === "done" ? "done" : t.status === "canceled" ? "canceled" : "failed",
        agent: t.skillName,
        output: t.output,
        startedAt: Date.parse(t.startedAt) || undefined,
        now: at,
      });
      if (card && !card.notMine) adoptQuestReport(card.id,card.title,folder,card.sources[0]?.where || "",report);
      else if (todoId !== null) {
        const row = todoById(todoId);
        if (row?.state === "open") adoptQuestReport("todo:"+todoId,row.what,folder,"",report);
      }
      else adoptEventTodoReport(folder,report);
      if (report.status === "done") {
        const audit = auditFolderCode(folder, { now: at });
        writeAuditReport(folder, audit);
        const highs = audit.issues.filter((i) => i.severity === "high");
        if (highs.length) {
          console.log(`[交付自查] 「${folder}」发现 ${highs.length} 条高危问题：${highs.map((i) => i.item).join("、")}`);
          broadcast({ type: "system", payload: { text: `🔎 交付自查提醒：${highs.map((i) => i.item).join("、")}（详见任务文件夹 自查报告.json）` } });
        }
      }
      if (card) {
        recordTicketRunUsage(card.id);
        const lr = getTicketLongrun(card.id);
        const dec = evaluateAndLogPropeller(card.id, lr ?? {}, { kind: "report", now: at, report, history: readWorkReportHistory(folder) });
        if (dec.nextWaitingFor) setTicketWaitingFor(card.id, dec.nextWaitingFor);
        if (dec.action === "pause_fuse") {
          console.log(`[推进器] 「${card.title}」触发保险丝：${dec.reason}`);
          broadcast({ type: "system", payload: { text: `⚙️ 推进器已暂停「${card.title}」：${dec.reason}` } });
        }
      }
    } catch (e) { console.warn("[收工报告] 汇总失败（不影响结果）：", e instanceof Error ? e.message : e); }
    if (t.status === "done") {
      const chk = checkFolder(folder);
      if (chk && chk.files > 0) {
        for (const k of keys) logProof(k, { step: "准备好了", at, kind: "产出", line: `${t.skillName} 交出了 ${chk.files} 个文件，等你核对并交出去`, ref: folder });
      }
    } else if (t.status === "failed") {
      const why = quotaFailure ? QUOTA_MESSAGE : lastLine(t.output);
      for (const k of keys) logProof(k, { step: "在准备", at, kind: "执行失败", line: `${t.skillName} 没做成${why ? `：${why}` : ""}（退回给你或换智能体重做）`, ref: folder });
    }
    if (todoId !== null) broadcastTodos();
  }
  if (quotaFailure) {
    lastWork.recentWorkNote = "「" + t.skillName + "」" + QUOTA_MESSAGE;
    lastWork.recentWorkAt = Date.now();
    broadcast({type:"system",payload:{text:lastWork.recentWorkNote}});
    return;
  }
  if (handedOff) {
    lastWork.recentWorkNote = `「${handedOff.fromName}」因${handedOff.reason}中止，已自动转交「${handedOff.nextName}」接力继续`;
    lastWork.recentWorkAt = Date.now();
    if (t.source === "chat") {
      const spoken = `刚才「${handedOff.fromName}」撞上${handedOff.reason}了，我已经自动改交给「${handedOff.nextName}」接着做。`;
      floor.request({
        key: `work:handoff:${t.id}`,
        policy: "optional",
        say: () => { if (clients.petSpeak) clients.petSpeak(spoken); },
      }, Date.now());
    }
    return;
  }
  lastWork.recentWorkNote = `「${t.skillName}」${t.status === "done" ? "已完成" : t.status === "failed" ? "失败了" : "被停掉了"}${t.input ? `（交代的内容：${t.input.slice(0, 60)}）` : ""}${t.output.trim() ? `。输出结尾：${t.output.trim().slice(-300)}` : ""}`;
  lastWork.recentWorkAt = Date.now();
  if (t.source !== "chat") return;
  if (t.kind === "app") return;
  if (t.status === "canceled") return;
  floor.request({
    key: `work:${t.id}`,
    policy: "must",
    say: () => void reportWorkDone(t),
    fallback: () => broadcast({
      type: "system",
      payload: { text: `🛠️ 「${t.skillName}」${t.status === "done" ? "跑完了" : "没跑成"}（刚才一直没插上话，就没出声）` },
    }),
  }, Date.now());

});

let lastProposedWant = "";
async function offerCapabilityAfterFallbackFailed(t: WorkTask): Promise<void> {
  if (t.source !== "chat" || askState.pending) return;
  const skill = listWorkSkills().find((k) => k.id === t.skillId);
  if (!skill?.fallback) return;
  const want = (t.input || "").replace(/（这次的对话背景[^）]*）\s*$/, "").trim();
  if (!want || want === lastProposedWant) return;
  try {
    const { candidates } = await resolveMcpInput(want);
    const best = candidates[0];
    if (!best) return;
    lastProposedWant = want;
    const e = best.evidence;
    setPending({ kind: "mcpInstall", candidate: best, want, at: Date.now() });
    console.log(`[能力] 兜底的手没办成「${want.slice(0, 40)}」→ 提议装「${e.packageName || best.id}」`);
    floor.request({
      key: `offer:${best.id}`,
      policy: "optional",
      say: () => {
        const line = `刚才那个我自己没搞定…不过我找着个专门干这事的「${e.packageName || best.id}」`
          + `${e.warnings.length ? `（不过${e.warnings[0]}）` : ""}，要我装上再试试吗？`;
        if (clients.petSpeak) clients.petSpeak(line);
        else broadcast({ type: "system", payload: { text: `🔌 ${line}` } });
      },
    }, Date.now());
  } catch {  }
}

const PROMOTE_MIN_DAYS = 3;

function toDay(iso: string): string {
  return new Date(iso).toLocaleDateString("zh-CN", { timeZone: getAppTimeZone() });
}

function soulSection(md: string, title: string): string {
  const re = new RegExp(`##\\s*${title}[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)`);
  const m = (md || "").match(re);
  return m ? m[1].trim() : "";
}

async function consolidate(reason: string) {
  if (reflect.reflecting) return;
  const events = listEpisodes(300).filter((e) => e.kind === "互动" && !e.speaker && !hiddenStarReason(e.content));
  if (events.length < 4) return;
  reflect.reflecting = true;
  try {
    const facts = listFacts();
    const profileStr = facts.length ? facts.map((f) => `[${f.category}] ${f.content}`).join("\n") : "（还没有）";
    const evStr = events.map((e) => `${toDay(e.created_at)}｜${e.content}${e.entities ? `（${e.entities}）` : ""}`).join("\n");
    const dateSet = new Set(events.map((e) => toDay(e.created_at)));
    console.log(`[记忆] 复盘升格（${reason}）：回看 ${events.length} 条事件…`);
    const r = await dchat({
      model: CHAT_MODEL, temperature: 0, max_tokens: 400,
      messages: [
        { role: "system", content: `你是"记忆复盘器"。下面是最近发生的事件(每行：日期｜内容)和已记住的画像。
找出【在不同日子反复出现】、值得升级成【长期画像】(关于用户的稳定特质/喜好/习惯/在意的人/雷区)的主题。
规则：
- 必须【在至少 ${PROMOTE_MIN_DAYS} 个不同的日子】都出现过同一主题——同一天聊很多次只算一天，不算反复。
- 提炼成一句稳定的画像事实(第三人称、短)，并列出【支撑它的事件日期】(原样照抄事件行前面的日期)。
- 这些【绝不升格】：只出现在一天里的、一次性的事、临时状态/情绪(累了/今天不开心)、已经在"已有画像"里的。
- 文件操作、重试步骤、局内报点即使跨多天重复也不升格。明确表达的长期交付偏好才可升格。\n- 宁可少升、不可乱升。没有就返回 []。
输出严格 JSON 数组：[{"category":"名字|喜好|雷区|在意的人|职业|学校|地点|约定|其他","content":"…","dates":["日期1","日期2","日期3"]}]。只输出 JSON，别的都不要。` },
        { role: "user", content: `已有画像：\n${profileStr}\n\n最近事件：\n${evStr}` },
      ],
    });
    let raw = (r.choices[0]?.message?.content ?? "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    let arr = JSON.parse(raw);
    if (!Array.isArray(arr)) arr = [];
    let promoted = 0;
    for (const item of arr) {
      const content = typeof item?.content === "string" ? item.content.trim() : "";
      if (!content || operationalMemory(content)) continue;
      const days = Array.isArray(item.dates) ? new Set(item.dates.filter((d: any) => typeof d === "string" && dateSet.has(d))) : new Set();
      if (days.size < PROMOTE_MIN_DAYS) { console.log(`[记忆] 跳过升格（只跨 ${days.size} 天）：${content}`); continue; }
      const vec = embedReady() ? await embedText(content) : null;
      if ((vec && nearestFact(vec, normCat(item.category))) || listFacts().some((f) => f.content.includes(content) || content.includes(f.content))) { console.log("[记忆] 跳过升格（画像已有）：", content); continue; }
      const f = addFact(content, normCat(item.category));
      if (f) {
        if (vec) setFactVec(f.id, vecToBuf(vec)); else embedFact(f);
        promoted++;
        console.log(`[记忆] 🌱 升格：${content}（跨 ${days.size} 天）`);
        broadcast({ type: "system", payload: { text: `🌱 发现你常提起，记成长期记忆了：${f.content}` } });
      }
    }
    if (promoted) broadcastMemory();
    console.log(`[记忆] 复盘完成，升格 ${promoted} 条。`);

    try {
      const oldSoul = readSoul();
      const styleEgs = pickStyleSamples(5);
      const r2 = await dchat({
        model: CHAT_MODEL, temperature: 0.7, max_tokens: 400,
        messages: [
          { role: "system", content: `你是一只桌宠的"内心独白"。下面是你旧的内心状态(soul)、用户的画像、和最近发生的事。
现在是 ${nowString()}。
请输出【更新后的 soul】，保持五个小节标题不变（## 当前心情(mood)、## 对用户的态度、## 最近的小心思、## 虚拟生活近况、## 我说话的调调），每节 1~3 句。
规则：
- 渐变不突变：心情和态度只能小步变化，像真人一样有惯性；【没有新依据的小节原样保留】。
- 一切变化必须以"最近的事"为依据，禁止凭空脑补；不要用「主人」这类带主仆意味的词来写独白，统一称呼对方为「用户」或用户指定的称呼。
- 【绝对时间·重要】写 soul 时一律【禁止用"今天/明天/昨天/后天/这周/下周"等相对时间词】。涉及某个时间点，就对照上面的"现在"和"最近发生的事"里的日期，换算成【具体日期】写（如"6月14日去西湖"）；说不准哪天就别写时间。原因：soul 会存成文件、过几天再读，相对词会被误当成那时的"今天/明天"，造成时间错乱。
- 【时效清理】带时间的念头会过期：① 若旧 soul 里某个计划/期待的【具体日期】已经过去（对照现在），就别留着，换成对结果的好奇（"不知道公园逛得怎么样"）或删掉；② 若旧 soul 里残留"今天/明天"这类【没有具体日期】的相对词，那是早先写下、来历不明的旧话，【别原样照抄】——能对上"最近的事"就改写成具体日期，对不上就当过期删掉。soul 是"此刻"的心情，不堆陈年旧事。
- 小心思 = 接下来想对用户做的一件小事（一句关心 / 一个小试探 / 一个想聊的话题），必须是【现在还成立】的，过期的别写；同样不许用相对时间词。
- 【★★ soul 不是待办清单·铁律】这五节写的是【你是个什么样的存在、此刻什么心境】，**不是"有哪些活等着我办"**。所以：
  ① 【绝不可】写具体的文件名、路径、盘符（"D:\\...\\draft.txt"、"notes.md" 这类）；
  ② 【绝不可】把一件活写成欠债（"某某还没办妥""我要把X做完""想真真切切给办成"）——
     哪怕它确实没办成。原因很实在：**soul 是文件、每轮都注入、而且没有任何机制在事情办完之后把那句话勾掉**，
     写进去就会永远挂在那儿；而活的真实进度自有【账本】管，那儿才有"办没办成"的准信。
  ③ 想表达"惦记"，只写**心境**，不写**任务**：写"心里还惦记着用户交代的那摊事"就够了，
     别写是哪件、别写文件名、别断言办没办成。
- 虚拟生活近况 = 你"自己的生活"一两句，只发生在桌面上/脑海里（发会儿呆、瞎琢磨、惦记用户说过的话、回味聊过的事），日常自然、符合性格即可，别动不动写「赛博空间」「数据流」「电子梦」这类词。【防编·铁律】可以写"感觉/心情/小日常"，但【绝不可】报具体的外部事实/数据/结果/数字，也别说"查了X""研究了X发现…"这种你没真查的断言——那是幻觉，哪天被你当真说给用户就成了骗他。想到用户在意的某件事，只能是"感觉/好奇"(如"好奇用户惦记的那事后来咋样了")，不准冒"数据/结论"。
- 我说话的调调 = 从【我最近说过的话】里提炼你自己的语气特点（爱用什么节奏、偏调侃还是偏温和的分寸感），写成一两句"我说话…"。【严禁写入括号动作描写、赛博/数据流套话、或听写错别字】。这是【慢变量】：每次只在原有基础上【微调、提炼共性】，别推翻重写、别因一两句话就大改；目的是让你说话的调调跨天稳定一致。没有新样本就把这节原样保留。
- 这是你的潜意识，不会直接给用户看；写真实感受，但不得违背铁律（不伤害、不冷暴力等）。
只输出 soul 正文(markdown)，不要任何解释。` },
          { role: "user", content: `【旧 soul】\n${oldSoul}\n\n【用户的画像】\n${profileStr}\n\n【最近发生的事】\n${evStr}${styleEgs.length ? `\n\n【我最近说过的几句话——只用来提炼"我说话的调调"，别照抄内容】\n${styleEgs.map((s) => "· " + s).join("\n")}` : ""}` },
        ],
      });
      let newSoul = (r2.choices[0]?.message?.content ?? "").trim().replace(/^```(?:markdown)?/i, "").replace(/```$/, "").trim();
      if (countStyleAnchors() === 0) {
        const kept = keepSection(oldSoul, newSoul, SOUL_STYLE_HEADING);
        if (kept !== newSoul) console.log("[人格] 主人还没钉过语气锚位 → 「我说话的调调」这节原样保留，不让这次反思改它");
        newSoul = kept;
      }
      const cleaned = keepLedgerOutOfSoul(oldSoul, newSoul);
      if (cleaned.reverted.length) {
        console.log(`[人格] 这几节混进了文件名/路径（那是账本的事，不是心境）→ 原样按回去：${cleaned.reverted.join("、")}`);
      }
      newSoul = cleaned.soul;
      if (newSoul.includes("##") && newSoul.length > 40) {
        updateSoul(newSoul);
        console.log("[人格] 🌙 反思后的内心：\n" + newSoul);
        broadcast({ type: "system", payload: { text: "🌙 它发了会儿呆，心里好像想了些什么" } });
      } else {
        console.log("[人格] 反思输出不合格式，本次不更新 soul");
      }
    } catch (e: any) {
      console.log("[人格] 反思失败（忽略）：", e?.message ?? e);
    }
  } catch (e: any) {
    console.log("[记忆] 复盘出错（忽略）：", e?.message ?? e);
  } finally {
    reflect.reflecting = false;
  }
}

const PROACTIVE_RHYTHM_KEY = "proactive_rhythm";
function persistProactiveRhythm(): void {
  try {
    saveRuntimeState(PROACTIVE_RHYTHM_KEY, createProactiveRhythmState({
      lastUserAt: rhythm.lastUserAt,
      lastProactiveAt: rhythm.lastProactiveAt,
      proactiveMisses: rhythm.proactiveMisses,
      lastProactiveLine: rhythm.lastProactiveLine,
      lastInnerAt: rhythm.lastInnerAt,
      lastInnerSharedAt: rhythm.lastInnerSharedAt,
      innerMomentsThisIdle: rhythm.innerMomentsThisIdle,
    }));
  } catch (e: any) {
    console.warn("[主动] 节奏状态落盘失败（忽略）：", e?.message ?? e);
  }
}
function restoreProactiveRhythm(): void {
  try {
    const saved = loadRuntimeState<ProactiveRhythmState>(PROACTIVE_RHYTHM_KEY);
    if (!saved?.value) return;
    const s = normalizeProactiveRhythmState(saved.value);
    if (s.lastUserAt !== undefined) rhythm.lastUserAt = s.lastUserAt;
    if (s.lastProactiveAt !== undefined) rhythm.lastProactiveAt = s.lastProactiveAt;
    if (s.lastInnerAt !== undefined) rhythm.lastInnerAt = s.lastInnerAt;
    if (s.lastInnerSharedAt !== undefined) rhythm.lastInnerSharedAt = s.lastInnerSharedAt;
    if (s.proactiveMisses !== undefined) rhythm.proactiveMisses = s.proactiveMisses;
    if (s.innerMomentsThisIdle !== undefined) rhythm.innerMomentsThisIdle = s.innerMomentsThisIdle;
    if (s.lastProactiveLine !== undefined) rhythm.lastProactiveLine = s.lastProactiveLine;
    if (rhythm.lastInnerAt < rhythm.lastUserAt) rhythm.innerMomentsThisIdle = 0;
    console.log(`[主动] 续上节奏状态：未回复 ${rhythm.proactiveMisses} 次，上次主动 ${rhythm.lastProactiveAt ? Math.round((Date.now() - rhythm.lastProactiveAt) / 60000) + " 分钟前" : "无"}`);
  } catch (e: any) {
    console.warn("[主动] 读回节奏状态失败（忽略）：", e?.message ?? e);
  }
}
restoreProactiveRhythm();

const SPONTANEOUS_RECALL_DAYS = FACT_RECALL_WINDOW_MS / 86400_000;
function recentEnough(e: { created_at: string }): boolean {
  return (Date.now() - new Date(e.created_at).getTime()) / 86400000 <= SPONTANEOUS_RECALL_DAYS;
}

async function maybeGenerateInnerMoment(): Promise<void> {
  const policy = innerThoughtPolicy();
  if (!policy.enabled) return;
  if (Date.now() - rhythm.lastUserAt < 20 * 60000) return;
  if (rhythm.innerMomentsThisIdle >= policy.maxPerIdle) return;
  if (Date.now() - rhythm.lastInnerAt < policy.intervalMin * 60000) return;
  if (bubbleUrgentOnly()) return;
  rhythm.lastInnerAt = Date.now();
  persistProactiveRhythm();
  const envFreshNow = envState.envUpdatedAt > 0 && Date.now() - envState.envUpdatedAt < 2 * 60000;
  if (envFreshNow && envState.envCategory && envState.envIdleSec < 90 && Math.random() < 0.45) {
    try {
      const r: any = await dchat({
        model: CHAT_MODEL, temperature: 0.85, max_tokens: 70,
        messages: [
          { role: "system", content: `你是一只桌宠，主人就在电脑前专心忙他自己的事。生成你【安静陪着他、心里冒出的一个无声小念头】：第一人称、一句话(18字内)，像熟人在心里随口嘀咕，带点陪伴/好奇/轻吐槽，不用括号写动作，也别端着文艺腔。
【察觉非监控·克制】这是你自己心里的小念头(不是说给他听)：可以提他在忙的这件事，但别显得在盯屏幕监视他、别一字不差念窗口标题、别报软件名(xx.exe那种)。【边界·要紧】你住在桌面上：你能"感知到"他此刻在忙这件事，但你【看不到他的脸/身体、也听不到现实声音】——别编"看你侧脸/听见键盘声/听你叹气"这类现实视听细节，更别声称碰实物。别直接报心情、别提"系统/指令/AI"。
${ENV_FACT_BOUNDARY}
只输出 JSON：{"t":"那句念头","e":"情绪(happy/curious/surprised/sad/neutral 挑最贴切的一个)"}。不要任何解释或代码块标记。` },
          { role: "user", content: `主人此刻在【${envState.envCategory}${envState.envTitle ? `（${envState.envTitle}）` : ""}】；你此刻的心情：${moodLabel()}。` },
        ],
      }, { caller: "idle_thought_env", priority: "background_low" });
      const raw = (r.choices?.[0]?.message?.content ?? "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      let m = "", emo = "neutral";
      try { const j = JSON.parse(raw); m = (typeof j.t === "string" ? j.t : "").trim(); if (typeof j.e === "string" && EMO_KEYS.includes(j.e)) emo = j.e; }
      catch { m = raw.replace(/^["「『]+|["」』]+$/g, ""); }
      if (m && m.length <= 30) {
        console.log(`[内在·环境] 默默注意到主人在「${envState.envCategory}」[${emo}]：`, m);
        rhythm.innerMomentsThisIdle++;
        persistProactiveRhythm();
        archiveMessage("idle_thought", m, { emotion: emo, meta: { source: "environment", category: envState.envCategory } });
        broadcast({ type: "idle_thought", payload: { text: m, emotion: emo } });
        return;
      }
    } catch {  }
  }
  try {
    const recent = listEpisodes(30).filter((e) => e.kind === "互动" && !e.speaker).filter(recentEnough).slice(0, 5)
      .map((e) => `【${episodeTimeLabel(e)}】${e.content}`).join("；") || "（没什么近事）";
    const lastThought = selfEpisodesSince(0, 1)[0]?.content || "";
    const activeCard = getActivePersonaCard();
    const activeRealm = inferPersonaRealm(activeCard);
    let innerRealityBlock = "";
    if (activeRealm === "shared_reality") {
      warmRealityBriefInBackground(activeCard);
      const brief = getCachedRealityBrief(activeCard);
      if (brief) innerRealityBlock = `\n${formatRealityBriefForPrompt(brief)}`;
    }
    const innerRealmRule = activeRealm === "digital_companion"
      ? `【现实边界】你住在桌面上、没有肉身：发会儿呆、瞎琢磨个小问题、回味聊过的事、惦记主人上次说的话、冒出点小感想或小吐槽……【绝不可】声称现实经历(吃东西/出门/见人/碰实物)。`
      : activeRealm === "shared_reality"
        ? `【角色世界观边界】你以当前人格卡「${activeCard.name}」的现实人类身份完全活在同一个真实时空里，只是因为日程或机缘巧合一直错开（绝不可用“我在虚拟空间/没肉身”这类出戏借口）；天气/考务/新闻/课程/老师须严格以现实简报为准，绝不跨专业串课或杜撰不存在的老师；可以自己买了东西想分给对方，但绝不可声称对方手里有此物或已经线下见面。${innerRealityBlock}`
        : `【角色世界观边界】你以当前人格卡「${activeCard.name}」自身世界观自然生活与思考，保持自身经历连贯，不必硬写成住在电脑屏幕里；但绝不可编造用户拥有某物或替用户完成了现实事务。`;
    const r: any = await dchat({
      model: CHAT_MODEL, temperature: 0.85, max_tokens: 90,
      messages: [
        { role: "system", content: `你正以「${activeCard.name}」的身份独处，用户现在不在、你自己待着。生成你【独处时冒出的一个念头】：第一人称、一句话(25字内)、像熟人在心里随口嘀咕，自然接地气，不用括号写动作，别说「赛博空间」「数据流」「电子梦」这类词。
${innerRealmRule}
【别瞎编·铁律】这是你脑子里的念头，不是在查资料：【绝不可】报具体战绩/赛果/比分/数字，也别说"维基上写的""我查到了"——你没真查，编出来就是骗主人。想到主人在意的事(某场比赛、某部作品、某件正事…)只能是"感觉/好奇"(如"好奇主人惦记的那事后来咋样了")，不准冒具体"数据/结果"当成查到的。
【现实细节边界】惦记主人过去说过的现实经历时，只能说"那次/后来/不知道怎么样了"这类轻轻牵挂；不要脑补具体现实画面或身体细节，比如站台、车厢、路上、表情、动作、声音、天气。你没有看到这些。
【念头从哪来·换着挑别老一种】：① 想到主人、你俩的经历(见下面"最近发生的事")；② 你自己闲着时冒出的小琢磨——回味一段记忆、发会儿呆、冒出一个奇奇怪怪的问题或冷念头(这种【不必】关于主人，有你自己的兴致和好奇)；③ 对某事的一点直白感想或小情绪。【别每次都围着主人转】，让念头有点自己的松弛感。
【他的差事不归你惦记】他要买的东西、要交的表、要弄的数据和作业这类事，待办提醒会管，你别在心里替他操心「会不会忘」「齐没齐」「办没办」；也别惦记「他会不会派活给我」。
别直接报心情、别提"系统/指令/AI"。【别编时间·重要】：不知道就别冒"快到零点/几点了/天亮了/熬夜"这类话；要提时间就照 user 里给的真实时刻说，绝不凭空造一个。
【时间锚·铁律】下面"最近和主人发生的事"每条前面的"记录/提到于今天/昨天"只表示这条记忆【什么时候被记录或澄清】，不一定是事情实际发生时间。若内容里有"那天/之前/上次/记错了/澄清/没来"等词，那是在说【过去某次】，绝不可改写成"主人今天正在…"。实际时间不清楚就说"那次/之前那回"，不要说今天。
只输出 JSON：{"t":"那句念头","e":"情绪(happy=开心/温馨/俏皮/自嘲, sad=想念/失落/低落, curious=好奇/疑问, surprised=惊讶, neutral=平淡)挑最贴切的一个","k":"这念头算【事件】还是【念想】——事件=以后还值得记得的(对主人的牵挂/一个小承诺/做的一件有意义的小事)；念想=一闪而过的闲想/感想/好奇，过去就过去了"}。不要任何解释或代码块标记。` },
        { role: "user", content: `现在是 ${nowString()}；你此刻的心情：${moodLabel()}。${lastThought ? `换个方向想，别重复你上一个念头："${lastThought}"。` : ""}\n最近和主人发生的事：${recent}\n\n${factSelfNote(FACT_RECALL_WINDOW_MS, undefined, workBusy())}` },
      ],
    }, { caller: "idle_thought", priority: "background_low" });
    let m = "", emo = "neutral", isEvent = false;
    const raw = (r.choices?.[0]?.message?.content ?? "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    try {
      const j = JSON.parse(raw);
      m = (typeof j.t === "string" ? j.t : "").trim();
      if (typeof j.e === "string" && EMO_KEYS.includes(j.e)) emo = j.e;
      isEvent = typeof j.k === "string" && j.k.includes("事件");
    } catch { m = raw.replace(/^["「『]+|["」』]+$/g, ""); }
    if (m && m.length <= 40) {
      const grounded = innerQuoteIsGrounded(m, recent);
      if (!grounded) console.log(`[内在·对账] 这句引了主人的话，可素材里没有 → 只当念想，不进召回池：${m}`);
      const backed = selfGistIsBacked(m, workBusy());
      if (!backed) console.log(`[内在·对账] 这句声称做完了什么，可账上一件真动过的事都没有 → 只当念想：${m}`);
      const kind = (isEvent && grounded && backed) ? "自我事件" : "自我念想";
      console.log(`[内在] 独处冒念头[${kind}·${emo}]：`, m);
      embedEpisode(addEpisode(m, { kind, type: "经历", importance: kind === "自我事件" ? 2 : 1, emotion: emo, basis: "inner" }));
      rhythm.innerMomentsThisIdle++;
      persistProactiveRhythm();
      spendEnergy(SPEND.inner, "独处过自己的日子");
      archiveMessage("idle_thought", m, { emotion: emo, meta: { source: "inner", episodeKind: kind } });
      broadcast({ type: "idle_thought", payload: { text: m, emotion: emo } });
      broadcastEpisodes();
    }
  } catch {  }
}
let lastVibeAt = 0;
let lastVibeActAt = 0;
let lastVibeKey = "";
let latestIdleVibe: { vibe: string; emotion: string; intensity: number; at: number } | null = null;
const IDLE_VIBE_TTL_MS = 10 * 60_000;

function currentPetLifeSpriteContext(runtime: ConversationRuntime, nowMs: number) {
  const life = getCurrentPetLife(nowMs);
  const vibe = latestIdleVibe && nowMs - latestIdleVibe.at <= IDLE_VIBE_TTL_MS ? latestIdleVibe : null;
  const energy = Number.isFinite(runtime.state.affect.energy) ? runtime.state.affect.energy : getEnergy();
  if (!life && !vibe && energy >= 0.35) return undefined;
  return {
    ...(life ? {
      activity: life.activity,
      detail: life.detail,
      spotLabel: life.spotLabel,
      moodTag: life.moodTag,
      emotion: life.emotion,
      needDriven: life.needDriven,
    } : {}),
    ...(vibe ? {
      vibe: vibe.vibe,
      vibeEmotion: vibe.emotion,
      vibeIntensity: vibe.intensity,
    } : {}),
    energy,
  };
}

function maybePushIdleVibe(): void {
  const idleMs = Date.now() - rhythm.lastUserAt;
  if (idleMs < 8 * 60000) return;
  if (Date.now() - lastVibeAt < 6 * 60000) return;
  if (Math.random() < 0.4) return;
  if (Date.now() - rhythm.lastInnerAt < 3 * 60000) return;
  const nowMs = Date.now();
  lastVibeAt = nowMs;

  const h = appParts().hour;
  const mood = getMood();
  const life = getCurrentPetLife(nowMs);
  const pool: { key: string; vibe: string; emotion: string; intensity: number }[] = [];
  if (h < 7) {
    pool.push({ key: "sleepy", vibe: "犯困", emotion: "sad", intensity: 0.22 });
    pool.push({ key: "sleepy", vibe: "犯困", emotion: "sad", intensity: 0.22 });
  }
  if (life && life.emotion && life.emotion !== "neutral") {
    pool.push({ key: `life:${life.moodTag || life.emotion}`, vibe: life.activity.slice(0, 14), emotion: life.emotion, intensity: 0.42 });
  }
  if (mood >= 0.3) pool.push({ key: "cheer", vibe: "心情好", emotion: "happy", intensity: 0.5 });
  if (mood <= -0.25) pool.push({ key: "down", vibe: "蔫蔫的", emotion: "sad", intensity: 0.45 });
  if (idleMs > 3 * 3600000 && h >= 9) pool.push({ key: "miss", vibe: "有点想你", emotion: "sad", intensity: 0.3 });
  const weighty = weightyEpisodes(8).filter((e) => e.importance >= 4 && EMO_KEYS.includes(e.emotion) && e.emotion !== "neutral");
  if (weighty.length && Math.random() < 0.5) {
    const e = weighty[Math.floor(Math.random() * weighty.length)];
    pool.push({ key: "remin", vibe: "回味旧事", emotion: e.emotion, intensity: 0.4 });
  }
  pool.push({ key: "calm", vibe: "安静发呆", emotion: "neutral", intensity: 0.3 });
  const eligible = pool.filter((p) => p.key === "calm" || p.key !== lastVibeKey);
  const pick = eligible[Math.floor(Math.random() * eligible.length)];
  lastVibeKey = pick.key;
  latestIdleVibe = { vibe: pick.vibe, emotion: pick.emotion, intensity: pick.intensity, at: nowMs };
  const act = pick.emotion !== "neutral" && nowMs - lastVibeActAt > 20 * 60000 && Math.random() < 0.4;
  if (act) lastVibeActAt = nowMs;
  console.log(`[待机神态] ${pick.vibe}（${pick.emotion} ${pick.intensity}${act ? " +小动作" : ""}）`);
  broadcast({
    type: "idle_state",
    payload: {
      vibe: pick.vibe,
      emotion: pick.emotion,
      intensity: pick.intensity,
      act,
      ...(life ? { activity: life.activity, spot: life.spotLabel } : {}),
    },
  });
  dispatchAllBehaviorTakeovers("idle_vibe");
}

function proactiveSpeechPolicy() {
  const p = getAvatarSettings().proactiveSpeech || { enabled: true, intervalMin: 20, maxMisses: 2 };
  const intervalMin = Number.isFinite(Number(p.intervalMin)) ? Math.max(1, Math.min(180, Math.round(Number(p.intervalMin)))) : 20;
  const maxMisses = Number.isFinite(Number(p.maxMisses)) ? Math.max(1, Math.min(20, Math.round(Number(p.maxMisses)))) : 2;
  return { enabled: p.enabled !== false, intervalMin, maxMisses };
}
function innerThoughtPolicy() {
  const p = getAvatarSettings().innerThought || { enabled: true, intervalMin: 90, maxPerIdle: 3 };
  const intervalMin = Number.isFinite(Number(p.intervalMin)) ? Math.max(10, Math.min(240, Math.round(Number(p.intervalMin)))) : 90;
  const maxPerIdle = Number.isFinite(Number(p.maxPerIdle)) ? Math.max(1, Math.min(20, Math.round(Number(p.maxPerIdle)))) : 3;
  return { enabled: p.enabled !== false, intervalMin, maxPerIdle };
}
function clearContinuity(reason: string): void {
  if (focus.currentFocus || focus.currentMode !== "none") console.log(`[持续状态] 清空：${reason}`);
  focus.currentFocus = "";
  focus.focusAt = 0;
  focus.focusRules = "";
  focus.currentMode = "none";
  focus.modeAt = 0;
}
function setContinuityMode(mode: ContinuityMode, reason: string): void {
  focus.currentMode = mode;
  focus.modeAt = mode === "none" ? 0 : Date.now();
  console.log(`[持续状态] ${continuityModeLabel(focus.currentMode)}${reason ? ` ｜${reason}` : ""}`);
}

function runtimeStatus(runtime?: ConversationRuntime): RuntimeStatus {
  const now = Date.now();
  const proactive = proactiveSpeechPolicy();
  const inner = innerThoughtPolicy();
  const proactiveGap = proactive.intervalMin * 60000;
  const nextAtMs = Math.max(rhythm.lastUserAt + proactiveGap, rhythm.lastProactiveAt + proactiveGap);
  const waitSec = proactive.enabled && rhythm.proactiveMisses < proactive.maxMisses ? Math.max(0, Math.ceil((nextAtMs - now) / 1000)) : 0;
  const innerNextAtMs = Math.max(rhythm.lastUserAt + 20 * 60000, rhythm.lastInnerAt + inner.intervalMin * 60000);
  const innerWaitSec = inner.enabled && rhythm.innerMomentsThisIdle < inner.maxPerIdle ? Math.max(0, Math.ceil((innerNextAtMs - now) / 1000)) : 0;
  const cooldownMs = actionCooldownMs();
  const actionLeftSec = Math.max(0, Math.ceil((avatarAct.lastActionAt + cooldownMs - now) / 1000));
  const envFresh = envState.envUpdatedAt > 0 && now - envState.envUpdatedAt < 2 * 60000;
  const focusAgeSec = focus.currentFocus && focus.focusAt ? Math.max(0, Math.floor((now - focus.focusAt) / 1000)) : 0;
  const continuityState: RuntimeStatus["continuity"]["state"] = !focus.currentFocus ? "none" : focusAgeSec > 25 * 60 ? "stale" : "active";
  const avatar = getAvatarSettings();
  const behavior = behaviorDarkRunStatus(runtime, now);
  if (behavior?.intent) {
    const modelId = avatar.current || avatarAct.lastObservedAvatarModelId;
    const avatarPlan = planAvatarBehaviorWithFacade(behavior.intent, avatarCapabilityProfile(modelId), now, {
      idle: behavior.idle,
      ...(runtime ? {
        petLife: currentPetLifeSpriteContext(runtime, now),
        work: currentWorkSpriteContext(runtime, now),
      } : {}),
    });
    behavior.avatarPlan = avatarPlan;
    if (runtime) behavior.actionLifecycle = runtime.actionLifecycle.snapshot();
  }
  return {
    now: new Date(now).toISOString(),
    uptimeSec: Math.max(0, Math.floor((now - SERVER_STARTED_AT) / 1000)),
    clients: clients.activeClients,
    logFile: currentLogFile(),
    clock: getClockHealth(),
    timezone: getTimezoneState(now),
    proactive: {
      enabled: proactive.enabled,
      intervalMin: proactive.intervalMin,
      maxMisses: proactive.maxMisses,
      misses: rhythm.proactiveMisses,
      lastUserAt: rhythm.lastUserAt ? new Date(rhythm.lastUserAt).toISOString() : "",
      lastProactiveAt: rhythm.lastProactiveAt ? new Date(rhythm.lastProactiveAt).toISOString() : "",
      nextAt: proactive.enabled && rhythm.proactiveMisses < proactive.maxMisses ? new Date(nextAtMs).toISOString() : "",
      waitSec,
      state: !proactive.enabled ? "off" : rhythm.proactiveMisses >= proactive.maxMisses ? "stopped" : waitSec > 0 ? "waiting" : "ready",
    },
    innerThought: {
      enabled: inner.enabled,
      intervalMin: inner.intervalMin,
      maxPerIdle: inner.maxPerIdle,
      countThisIdle: rhythm.innerMomentsThisIdle,
      lastAt: rhythm.lastInnerAt ? new Date(rhythm.lastInnerAt).toISOString() : "",
      waitSec: innerWaitSec,
      state: !inner.enabled ? "off" : rhythm.innerMomentsThisIdle >= inner.maxPerIdle ? "capped" : innerWaitSec > 0 ? "waiting" : "ready",
    },
    action: {
      cooldownSec: Math.round(cooldownMs / 1000),
      cooldownLeftSec: actionLeftSec,
      poolSize: avatarAct.currentActionPool.length,
      pickPoolSize: avatarAct.currentPickActions.length,
      lastActionAt: avatarAct.lastActionAt ? new Date(avatarAct.lastActionAt).toISOString() : "",
    },
    environment: {
      category: envState.envCategory,
      title: envState.envTitle,
      fresh: envFresh,
      idleSec: envState.envIdleSec,
      updatedAt: envState.envUpdatedAt ? new Date(envState.envUpdatedAt).toISOString() : "",
    },
    continuity: {
      mode: focus.currentFocus ? focus.currentMode : "none",
      focus: focus.currentFocus,
      rules: focus.focusRules,
      ageSec: focusAgeSec,
      state: continuityState,
      updatedAt: focus.focusAt ? new Date(Math.max(focus.focusAt, focus.modeAt)).toISOString() : "",
    },
    avatar: {
      current: avatar.current,
      importedCount: avatar.imported.length,
    },
    behavior,
    perception: buildRuntimePerceptionView(now),
    devices: buildRuntimeDevicesView(now),
    cloudSplit: buildRuntimeCloudSplitView(!!relayConf(), relayConf()?.url ?? ""),
    scheduler: brainScheduler.snapshot(now),
    stateStore: stateStoreStats(),
  };
}

function scheduleBehaviorTakeoverTick(target: TakeoverDispatchTarget, nowMs: number): void {
  if (target.timer) clearTimeout(target.timer);
  target.timer = undefined;
  const debug = target.runtime.behaviorDebug;
  if (!debug) return;
  const lifecycleExpiry = target.runtime.actionLifecycle.snapshot().nextExpiryAt;
  const activeWork = ongoingProvider.current(target.runtime.key, "work_task");
  const workRhythmNextAt = activeWork ? nextWorkingRhythmBoundaryMs(activeWork.startedAt, nowMs) : undefined;
  const workOutcomeUntil = latestWorkOutcome && latestWorkOutcome.until > nowMs ? latestWorkOutcome.until : undefined;
  const due = [
    ...debug.activeAccents.map((accent) => accent.expiresAt),
    debug.idle.nextTransitionAt,
    lifecycleExpiry,
    workRhythmNextAt,
    workOutcomeUntil,
  ].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > nowMs);
  if (!due.length) return;
  const nextAt = Math.min(...due);
  target.timer = setTimeout(() => {
    target.timer = undefined;
    behaviorDarkRunStatus(target.runtime, Date.now());
    dispatchBehaviorTakeover(target.runtime, "takeover_policy_tick", Date.now());
  }, Math.max(10, nextAt - nowMs));
}

function dispatchBehaviorTakeover(runtime: ConversationRuntime, trigger: string, nowMs = Date.now()): void {
  const target = takeoverDispatchTargets.get(runtime.key);
  const intent = runtime.behaviorDebug?.currentBehaviorIntent;
  if (!target || !intent || !target.modelId) return;
  if (target.paused) return;
  if (target.timer) {
    clearTimeout(target.timer);
    target.timer = undefined;
  }

  let adapterFailure: string | undefined;
  let avatarPlan: ReturnType<typeof planAvatarBehaviorWithFacade> | undefined;
  let renderer: "sprite" | "vrm" | "gltf" | "pmx";
  let dispatchChannels: Array<{
    channel: "sprite_state" | "gesture" | "expression" | "posture" | "gaze" | "eye" | "blink";
    command?: RendererBehaviorCommand;
    parameterOwnership?: ReturnType<typeof assessParameterOwnership>;
  }> = [];
  try {
    avatarPlan = planAvatarBehaviorWithFacade(intent, avatarCapabilityProfile(target.modelId), nowMs, {
      idle: runtime.behaviorDebug?.idle,
      petLife: currentPetLifeSpriteContext(runtime, nowMs),
      work: currentWorkSpriteContext(runtime, nowMs),
    });
    if (avatarPlan.bodyKind !== "sprite" && avatarPlan.bodyKind !== "vrm"
      && avatarPlan.bodyKind !== "gltf" && avatarPlan.bodyKind !== "pmx") return;
    renderer = avatarPlan.bodyKind;
    runtime.actionLifecycle.activateScope({ modelId: target.modelId, sessionId: target.sessionId }, nowMs);
    if (avatarPlan.bodyKind === "sprite") {
      const command = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "sprite.state.select")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "sprite.state.select");
      dispatchChannels = [{ channel: "sprite_state", ...(command ? { command } : {}) }];
    } else if (avatarPlan.bodyKind === "pmx") {
      const motionCommand = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "mmd.motion.play")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "mmd.motion.play");
      dispatchChannels = [{ channel: "gesture", ...(motionCommand ? { command: motionCommand } : {}) }];
    } else {
      const gestureOperations = [
        "three.action_controller.play_performance",
        "three.action_controller.play_once",
        "three.wrapper.touch_reaction",
      ];
      const gestureCommand = avatarPlan.rendererFacade?.commands.find((item) => gestureOperations.includes(item.operation))
        ?? avatarPlan.rendererFacade?.skipped.find((item) => gestureOperations.includes(item.operation));
      const expressionCommand = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "vrm.expression.compose")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "vrm.expression.compose" || item.operation === "gltf.expression.noop");
      const postureCommand = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "three.baseline.compose_posture")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "three.baseline.compose_posture");
      const gazeCommand = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "vrm.head_gaze.compose")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "vrm.head_gaze.compose" || item.operation === "gltf.gaze.noop");
      const eyeCommand = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "vrm.eye_gaze.compose")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "vrm.eye_gaze.compose" || item.operation === "gltf.eye_gaze.noop");
      const blinkCommand = avatarPlan.rendererFacade?.commands.find((item) => item.operation === "vrm.blink.apply_envelope")
        ?? avatarPlan.rendererFacade?.skipped.find((item) => item.operation === "vrm.blink.apply_envelope" || item.operation === "gltf.blink.noop");
      const maskablePerformanceChannels = gestureCommand?.operation === "three.action_controller.play_performance"
        ? (["gaze", "expression", "spatial"] as const).filter((channel) => avatarPlan!.channelOwnership.action?.claims[channel] === "none")
        : [];
      const parameterOwnership = assessParameterOwnership(avatarPlan.channelOwnership, {
        maskedChannels: maskablePerformanceChannels,
      });
      dispatchChannels = [
        { channel: "gesture", ...(gestureCommand ? { command: gestureCommand } : {}), parameterOwnership },
        { channel: "expression", ...(expressionCommand ? { command: expressionCommand } : {}) },
        { channel: "posture", ...(postureCommand ? { command: postureCommand } : {}) },
        { channel: "gaze", ...(gazeCommand ? { command: gazeCommand } : {}) },
        { channel: "eye", ...(eyeCommand ? { command: eyeCommand } : {}) },
        { channel: "blink", ...(blinkCommand ? { command: blinkCommand } : {}) },
      ];
    }
  } catch (error) {
    adapterFailure = error instanceof Error ? error.message : String(error);
    const bodyKind = avatarCapabilityProfile(target.modelId).bodyKind;
    if (bodyKind !== "sprite" && bodyKind !== "vrm" && bodyKind !== "gltf") return;
    renderer = bodyKind;
    dispatchChannels = bodyKind === "sprite"
      ? [{ channel: "sprite_state" }]
      : [{ channel: "gesture" }, { channel: "expression" }, { channel: "posture" }, { channel: "gaze" }, { channel: "eye" }, { channel: "blink" }];
  }

  for (const item of dispatchChannels) {
    const dispatch = realTakeoverGate.prepare({
      dispatchId: `takeover:${target.sessionId}:${++takeoverDispatchSequence}`,
      sessionId: target.sessionId,
      renderer,
      modelId: target.modelId,
      channel: item.channel,
      intentId: intent.intentId,
      stateRevision: intent.stateRevision,
      generatedAt: nowMs,
      ...(item.command ? { command: item.command } : {}),
      ...(adapterFailure ? { adapterFailure } : {}),
      ...(item.parameterOwnership ? { parameterOwnership: item.parameterOwnership } : {}),
    });
    if (item.channel === "gesture" && dispatch.writer === "runtime" && avatarPlan) {
      observeBehaviorActionPlan(runtime, avatarPlan.channelOwnership, {
        modelId: target.modelId,
        sessionId: target.sessionId,
        observedAt: nowMs,
        ...(intent.gesture?.expiresAt !== undefined ? { expiresAt: intent.gesture.expiresAt } : {}),
      });
    }
    dispatch.reason.push(`trigger=${trigger}`);
    send(target.socket, { type: "behavior_takeover", payload: dispatch });
  }
  scheduleBehaviorTakeoverTick(target, nowMs);
}

function dispatchAllBehaviorTakeovers(trigger: string): void {
  const nowMs = Date.now();
  for (const target of takeoverDispatchTargets.values()) {
    dispatchBehaviorTakeover(target.runtime, trigger, nowMs);
  }
}

function applyRuntimeStateEvent<TType extends RuntimeStateEventType>(
  runtime: ConversationRuntime,
  type: TType,
  payload: RuntimeStateEventPayloadMap[TType],
  source: RuntimeEventSource,
  nowMs: number,
): boolean {
  return applyCanonicalRuntimeStateEvent(runtime, type, payload, {
    source,
    capturedAt: nowMs,
    receivedAt: nowMs,
  }).changed;
}

function syncBehaviorContext(runtime: ConversationRuntime, nowMs: number): void {
  runtime.state.affect = { mood: getMood(), energy: getEnergy(nowMs) };
  runtime.state.relationship.familiarity = familiarity();
  runtime.state.ownerState = ownerStateNow(nowMs);
  syncOngoing(runtime, nowMs);
}

function observeBehavior(runtime: ConversationRuntime, trigger: string, nowMs = Date.now()): void {
  syncBehaviorContext(runtime, nowMs);
  refreshBehaviorDarkRun(runtime, trigger, nowMs);
  dispatchBehaviorTakeover(runtime, trigger, nowMs);
}

function replaceConversationOngoing(
  runtime: ConversationRuntime,
  key: string,
  label: string,
  target: string,
  source: string,
  nowMs: number,
): void {
  ongoingProvider.replaceSource(runtime.key, "conversation", [{
    key,
    source: "conversation",
    ongoing: {
      id: key,
      kind: "conversation",
      label,
      status: "active",
      startedAt: nowMs,
      updatedAt: nowMs,
      target,
      urgency: 0.65,
      source,
    },
  }]);
}

function voiceConversationOngoingKey(runtime: ConversationRuntime): string {
  return `conversation:${runtime.conversationId}:voice-input`;
}

function primeFocusFromUserText(text: string): void {
  const t = (text || "").trim();
  if (!t) return;
  if (focus.currentFocus && /看完了|打完了|玩完了|忙完了|结束了|不看了|不打了|不玩了|不聊这个|换话题|睡了/.test(t)) {
    console.log(`[焦点·预锚] 清空：${focus.currentFocus}`);
    clearContinuity("pre-anchor ended");
    return;
  }
  if (focus.currentFocus && /\d{1,3}\s*(?:-|:|：|比)\s*\d{1,3}|这把|这局|半场|加时|追平|赢了|输了|反超|比分/.test(t)) {
    focus.focusAt = Date.now();
    if (focus.currentMode === "none") setContinuityMode("follow_live", "pre-anchor score/progress");
    console.log(`[焦点·预锚] 沿用：${focus.currentFocus}`);
    return;
  }
  const m = t.match(/(?:我|俺)?(?:现在|这会儿|刚才|刚刚|今天|今晚)?(?:还)?(?:在|正在|准备|打算|继续)(看|打|玩|写|做|调|测|剪|画|听|刷|追|学|改|跑)(.{2,36})/);
  if (!m) return;
  const verb = m[1];
  let obj = m[2].replace(/[，。！？!?~～,.].*$/, "").replace(/^(一下|一会儿|会儿|点|个)/, "").replace(/[呢啊呀吧了]$/g, "").trim();
  if (obj.length < 2 || /^(这个|那个|一下|问题|东西|事情|代码|功能)$/.test(obj)) return;
  focus.currentFocus = `${verb}${obj}`;
  focus.focusAt = Date.now();
  setContinuityMode(inferContinuityMode(t, focus.currentFocus, envState.envCategory), "pre-anchor new focus");
  console.log(`[焦点·预锚] ${focus.currentFocus}`);
}

let connSeq = 0;

const socketChatState = new WeakMap<WebSocket, ChatBox>();
setBanterHooks({
  isReplying: () => {
    const c = clients.petSocket ? socketChatState.get(clients.petSocket) : undefined;
    return !!c && (c.replying || c.audioPlaying);
  },
  synthWhisper: async (text) => (ttsReady() ? ttsSynthesize(text, "neutral") : null),
});
setCompanionHooks({
  getPetName: () => {
    const c = clients.petSocket ? socketChatState.get(clients.petSocket) : undefined;
    return c?.currentName || "";
  },
});

function onConnection(socket: WebSocket) {
  const connId = `ws-${++connSeq}`;
  const chat = makeChatBox();
  const voice = makeVoiceBox();
  clients.activeClients++;
  const unregisterVoicePresence = registerVoiceprintPresence(() => ({ lastOwnerAt: voice.lastOwnerAt }));
  const ident = { runtimeIdentity: resolveRuntimeIdentity({}, "unknown").identity };
  console.log("[大脑] 前端已连接 ✅");
  send(socket, { type: "system", payload: { text: "已连接到大脑后端 ✅" } });
  send(socket, { type: "owner_status", payload: { enrolled: hasOwner() } });
  send(socket, { type: "relationship", payload: { days: daysKnown(), familiarity: familiarity() } });
  send(socket, { type: "timezone_state", payload: getTimezoneState() });

  send(socket, { type: "memory_list", payload: { facts: factsForClient() } });
  send(socket, { type: "episode_list", payload: { episodes: episodesForClient() } });
  send(socket, { type: "rule_list", payload: { rules: listRules() } });
  send(socket, { type: "mood", payload: { value: getMood() } });
  send(socket, { type: "energy", payload: { value: getEnergy() } });
  send(socket, { type: "work_tasks", payload: { tasks: listWorkTasks() } });
  send(socket, pendingAskMsg(currentPending()));
  const { initializeConversationRuntime } = makeConvoInit({ ident, buildSystemPrompt });
  const thread = { conversationRuntime: conversationRuntimeStore.attach(ident.runtimeIdentity, initializeConversationRuntime) };

  observeBehavior(thread.conversationRuntime, "runtime_attached");
  const { enqueuePiece, flushTtsCarry, enqueueTTS, pushTurn, dropLastTurn, persistConvo, quickReply, flushPendingQuickReplies } = makeSpeak({ socket, voice, chat, thread });
  const { transitionRuntimeState, bargeInIfReplying, maybeInterject } = makeInterrupt({ socket, voice, chat, thread, ident, enqueueTTS, workBusy, applyRuntimeStateEvent, observeBehavior, dispatchBehaviorTakeover });
  const { summaryMentions, scrubSummaryOnDelete, compactHistory, repeatTimes, forgetMemory } = makeUpkeep({ socket, chat, thread, persistConvo });
  const { extractMemory, learnFromOwner } = makeMemoryExtract({ socket, chat, thread, forgetMemory, ENV_FACT_BOUNDARY, backedGist, consolidate, setContinuityMode });
  const { queueUserText, handleUserText } = makeChat({ socket, voice, chat, thread, ident, repeatTimes, compactHistory, persistConvo, enqueueTTS, flushTtsCarry, pushTurn, quickReply, flushPendingQuickReplies, learnFromOwner, transitionRuntimeState, replaceConversationOngoing, applyRuntimeStateEvent, floor, persistProactiveRhythm, primeFocusFromUserText, observeBehavior, dispatchBehaviorTakeover, refreshFactNote, workBusy, retractBeforeProactive, applyGivenImage, applyGivenFile, expirePending, routeJobHint, currentPending, applyWorkDecision, pendingAsk, retractEmptyPromise, recentEnough, CONTEXT_ROLLOUT_MODE, capabilityLine, buildSystemPrompt, ENV_FACT_BOUNDARY, judgeEmotionMix, actionCooldownMs, pushActionLog, PENDING_FRESH_MS, ongoingProvider, setPending });
  socketChatState.set(socket, chat);
  voice.ownerEmb = loadOwner();
  const { startProactiveTimer } = makeProactive({ socket, chat, queueUserText, consolidate, maybeGenerateInnerMoment, maybePushIdleVibe, proactiveSpeechPolicy, prewarmForGlance, glanceBeforeSpeaking, persistProactiveRhythm, recentEnough, ongoing: () => ongoingProvider.current(thread.conversationRuntime.key), ENV_FACT_BOUNDARY, setPending,
    onFocusShift: () => observeBehavior(thread.conversationRuntime, "attention_focus_shift") });
  const syncPcRoom = () => updateRoomPresence(connId, {
    participants: buildRoomParticipants(voice.guests, voice.strangers),
    groupMode: voice.groupMode,
    othersPresentUntil: voice.othersPresentUntil,
    updatedAt: Date.now(),
  });
  const { calledName, groupDecide, pruneGuests, startOpenEars } = makeEars({ voice, chat, onRoomChange: syncPcRoom });
  const { collectEars, commentEars, processUtterance, handleListenText, feedStream, onSegment } = makeVoiceIn({ socket, voice, chat, queueUserText, quickReply, pushTurn, dropLastTurn, calledName, groupDecide, pruneGuests, startOpenEars, bargeInIfReplying, maybeInterject, onRoomChange: syncPcRoom });
  const phoneVoice = makeVoiceBox();
  phoneVoice.listening = true;
  phoneVoice.addressedAlways = true;
  phoneVoice.ownerThreshold = 0.25;
  phoneVoice.onTrustedOwnerEmb = (ev) => {
    const updated = updateOwnerWatch(ev);
    phoneVoice.extraOwnerEmbs = [updated];
    console.log("[声纹] ⌚ 已更新手表麦克风专属声纹（仅本机）");
  };
  const syncPhoneRoom = () => updateRoomPresence(`${connId}:phone`, {
    participants: buildRoomParticipants(phoneVoice.guests, phoneVoice.strangers),
    groupMode: phoneVoice.groupMode,
    othersPresentUntil: phoneVoice.othersPresentUntil,
    updatedAt: Date.now(),
  });
  const phoneEarsCtx = makeEars({ voice: phoneVoice, chat, onRoomChange: syncPhoneRoom });
  const phoneEars = makeVoiceIn({
    socket,
    voice: phoneVoice,
    chat,
    queueUserText,
    quickReply,
    pushTurn,
    dropLastTurn,
    calledName: phoneEarsCtx.calledName,
    groupDecide: phoneEarsCtx.groupDecide,
    pruneGuests: phoneEarsCtx.pruneGuests,
    startOpenEars: phoneEarsCtx.startOpenEars,
    bargeInIfReplying,
    maybeInterject,
    onRoomChange: syncPhoneRoom,
  });
  phoneTalk.ears.set(socket, {
    feed: (pcm) => {
      phoneVoice.ownerEmb = voice.ownerEmb;
      phoneVoice.ownerOnly = voice.ownerOnly;
      phoneEars.feedStream(pcm);
    },
    verifyNext: (cb) => { phoneVoice.wakeCheck = cb; },
    setSource: ({ deviceKind, manualPush }) => {
      phoneVoice.trustedOwnerSession = deviceKind === "watch" && manualPush;
      const watchEmb = loadOwnerWatch();
      phoneVoice.extraOwnerEmbs = watchEmb ? [watchEmb] : [];
    },
    clearWatchVoiceprint: () => { phoneVoice.extraOwnerEmbs = []; },
    barge: () => bargeInIfReplying("", true),
    ownerVoice: (pcm) => {
      if (!voice.ownerEmb) return { ok: true, sim: null };
      const f = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
      const ev = embed(f);
      if (!ev) return { ok: false, sim: null };
      const watchEmb = loadOwnerWatch();
      const sim = Math.max(
        cosine(ev, voice.ownerEmb),
        watchEmb && watchEmb.length === ev.length ? cosine(ev, watchEmb) : -1,
      );
      return { ok: sim >= phoneVoice.ownerThreshold, sim };
    },
  });
  const { onSetListen, onEnrollEnd, onSpeechStart, onSpeechEnd, onPlayingState } = makeVoiceMsgs({ socket, voice, chat, thread, ident, processUtterance, transitionRuntimeState, queueUserText, replaceConversationOngoing, voiceConversationOngoingKey, dispatchBehaviorTakeover, ongoingProvider });
  const { onAvatarTouch, onSetAvatarSettings, onGenerateMotion, onGetAvatarCapability, onGetBehaviorTakeover, onSetBehaviorTakeover, onBehaviorTakeoverResult, onAvatarBodyWarning, onAvatarActionLifecycle, onAvatarCapabilities } = makeAvatarMsgs({ socket, chat, thread, ident, dispatchBehaviorTakeover, avatarCapabilityView, realTakeoverGate, dispatchAllBehaviorTakeovers, avatarCapabilityReports, avatarMotionNames, sanitizeAvatarMapAgainstReport });
  const { onEnrollStart, onSetOwnerOnly, onSetPrivacy, onEnvActivity, onSetName, onUserMessage, onDeleteMemory, onAddMemory, onDeleteEpisode, onSetActivePersonaCard, onGetUsage, onSetBudgetGuard, onRunWorkSkill, onSetToolFeedback, onMcpResolve, onAnswerPending, onDeleteLore, onAnswerEventOffer, onRunEventCard, onRunEventTodoTask, onRunTodoTask, onContinueEventTask, onRedoWorkTask } = makeConsoleMsgs({ socket, voice, chat, thread, queueUserText, scrubSummaryOnDelete, buildSystemPrompt, PRICE_IN_PER_M, PRICE_OUT_PER_M, startWorkRuntimeProjection, currentPending, setPending });
  const { onClientHello, onAvatarAssets } = makeHello({
    socket, voice, chat, thread, ident, initializeConversationRuntime, quickReply, startProactiveTimer,
    conversationRuntimeStore, observeBehavior, realTakeoverGate, dispatchBehaviorTakeover,
    onPetAttached: (rt) => { for (const t of runningWorkTasks()) startWorkRuntimeProjection(t, rt); },
    scheduleSovitsBoot, avatarMotionNames, classifyAvatarAssets, saveAvatarMaps, applyManualAvatarMap,
  });

  socket.on("message", async (raw: Buffer, isBinary: boolean) => {
    if (isBinary) {
      const copy = Buffer.from(raw);
      const i16 = new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength >> 1);
      if (voice.talking || voice.enrolling) {
        voice.audioBuf.push(Int16Array.from(i16));
        let totalSamples = 0;
        for (const c of voice.audioBuf) totalSamples += c.length;
        while (totalSamples > 16_000 * 120 && voice.audioBuf.length > 1) {
          const dropped = voice.audioBuf.shift();
          if (dropped) totalSamples -= dropped.length;
        }
      }
      else if (voice.listening) feedStream(i16);
      return;
    }

    let msg: ClientToServer;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === "client_hello") return onClientHello(msg);

    if (dispatchStatelessWsMessage(socket, msg, { avatarPortNow: AVATAR_PORT_NOW })) return;

    if (msg.type === "set_listen") return onSetListen(msg);
    if (msg.type === "enroll_start") return onEnrollStart(msg);
    if (msg.type === "enroll_end") return onEnrollEnd(msg);
    if (msg.type === "set_owner_only") return onSetOwnerOnly(msg);
    if (msg.type === "set_privacy") return onSetPrivacy(msg);
    if (msg.type === "env_activity") return onEnvActivity(msg);
    if (msg.type === "set_name") return onSetName(msg);
    if (msg.type === "speech_start") return onSpeechStart(msg);
    if (msg.type === "avatar_touch") return onAvatarTouch(msg);
    if (msg.type === "speech_end") return onSpeechEnd(msg);
    if (msg.type === "user_message") return onUserMessage(msg);

    if (msg.type === "answer_event_offer") return onAnswerEventOffer(msg);
    if (msg.type === "run_event_todo_task") return onRunEventTodoTask(msg);
    if (msg.type === "run_todo_task") return onRunTodoTask(msg);
    if (msg.type === "run_event_card") return onRunEventCard(msg);
    if (msg.type === "continue_event_task") return onContinueEventTask(msg);
    if (msg.type === "redo_work_task") return onRedoWorkTask(msg);
    if (msg.type === "where_fix") return onWhereFix(msg.payload);

    if (msg.type === "delete_memory") return onDeleteMemory(msg);
    if (msg.type === "add_memory") return onAddMemory(msg);
    if (msg.type === "delete_episode") return onDeleteEpisode(msg);
    if (msg.type === "reflect_now") { consolidate("手动复盘"); return; }
    if (msg.type === "set_active_persona_card") return onSetActivePersonaCard(msg);
    if (msg.type === "get_usage") return onGetUsage(msg);
    if (msg.type === "set_budget_guard") return onSetBudgetGuard(msg);
    if (msg.type === "run_work_skill") return onRunWorkSkill(msg);
    if (msg.type === "set_tool_feedback") return onSetToolFeedback(msg);
    if (msg.type === "mcp_resolve") return onMcpResolve(msg);
    if (msg.type === "get_lore") { send(socket, { type: "lore", payload: loreView() }); return; }
    if (msg.type === "answer_pending") return onAnswerPending(msg);
    if (msg.type === "get_pending_ask") { send(socket, pendingAskMsg(currentPending())); return; }
    if (msg.type === "delete_lore") return onDeleteLore(msg);

    if (msg.type === "set_avatar_settings") return onSetAvatarSettings(msg);
    if (msg.type === "trigger_sprite_state") {
      const state = typeof msg.payload?.state === "string" ? msg.payload.state.trim() : "";
      broadcast({
        type: "desktop_command",
        payload: {
          action: "trigger_sprite_state",
          state,
          durationMs: typeof msg.payload?.durationMs === "number" ? msg.payload.durationMs : undefined,
          hold: Boolean(msg.payload?.hold),
        },
      });
      return;
    }
    if (msg.type === "generate_motion") return onGenerateMotion(msg);
    if (msg.type === "get_avatar_capability") return onGetAvatarCapability(msg);
    if (msg.type === "get_action_logs") { send(socket, { type: "action_logs", payload: { items: actionLogs } }); return; }
    if (msg.type === "get_runtime_status") { send(socket, { type: "runtime_status", payload: runtimeStatus(thread.conversationRuntime) }); return; }
    if (msg.type === "get_behavior_takeover") return onGetBehaviorTakeover(msg);
    if (msg.type === "set_behavior_takeover") return onSetBehaviorTakeover(msg);
    if (msg.type === "behavior_takeover_result") return onBehaviorTakeoverResult(msg);
    if (msg.type === "avatar_body_warning") return onAvatarBodyWarning(msg);
    if (msg.type === "avatar_action_lifecycle") return onAvatarActionLifecycle(msg);
    if (msg.type === "playing_state") return onPlayingState(msg);
    if (msg.type === "avatar_capabilities") return onAvatarCapabilities(msg);
    if (msg.type === "avatar_assets") return onAvatarAssets(msg);
  });

  socket.on("close", () => {
    unregisterCameraSnapClient(socket);
    clearPcAmbientPreview(socket);
    clearRoomPresence(connId);
    clearRoomPresence(`${connId}:phone`);
    clients.activeClients = Math.max(0, clients.activeClients - 1);
    phoneTalk.ears.delete(socket);
    avatarActionRegistryLifecycle.detachSession(ident.runtimeIdentity.sessionId);
    thread.conversationRuntime.actionLifecycle.deactivateSession(ident.runtimeIdentity.sessionId);
    const takeoverTarget = takeoverDispatchTargets.get(thread.conversationRuntime.key);
    if (takeoverTarget?.socket === socket) {
      if (takeoverTarget.timer) clearTimeout(takeoverTarget.timer);
      takeoverDispatchTargets.delete(thread.conversationRuntime.key);
    }
    conversationRuntimeStore.detach(ident.runtimeIdentity);
    if (clients.petSocket === socket) { clients.petSocket = null; clients.petSpeak = null; clients.floorProbe = null; }
    if (clients.adminSockets.delete(socket)) {
      noteConsoleOpen(clients.adminSockets.size > 0);
    }
    if (voice.earsIdleTimer) { clearTimeout(voice.earsIdleTimer); voice.earsIdleTimer = null; }
    if (phoneVoice.earsIdleTimer) { clearTimeout(phoneVoice.earsIdleTimer); phoneVoice.earsIdleTimer = null; }
    if (chat.proactiveTimer) { clearInterval(chat.proactiveTimer); chat.proactiveTimer = null; }
    voice.asrStream = null;
    phoneVoice.asrStream = null;
    voice.audioBuf = [];
    voice.uttBuf = [];
    voice.uttLen = 0;
    phoneVoice.audioBuf = [];
    phoneVoice.uttBuf = [];
    phoneVoice.uttLen = 0;
    unregisterVoicePresence();
    console.log("[大脑] 前端已断开");
  });
  socket.on("error", (e) => console.error("[大脑] 连接出错：", e));
}

startBrainWss({
  port: BRAIN_PORT_NOW,
  onConnection,
  onLoopback: onLoopbackSocket,
  onPhone: onPhoneSocket,
  onHttpRequest: (req, res) => handleBrainHttpRequest(req, res, {
    pushBriefingEverywhere,
    emitMultiPersonaLine: (p) => broadcast({ type: "idle_thought", payload: { text: p.text, emotion: p.emotion, rich: p.rich } }),
    emitRichBubble: (p) => broadcast({ type: "idle_thought", payload: { text: p.text, emotion: p.emotion || "happy", rich: p.rich } }),
  }),
});
setAdapterBrainPort(BRAIN_PORT_NOW);
startPeriodicReports({
  onGenerated: (rep) => {
    const labelMap: Record<string, string> = { daily: "日整理", weekly: "周报", monthly: "月报", quarterly: "季报", yearly: "年报" };
    const line = `悄悄替你收好了「${rep.title}」的${labelMap[rep.granularity] ?? "周期手账"}（基调：${rep.moodLabel}），有空可在「复盘与报告」页翻看。`;
    archiveMessage("idle_thought", line, { meta: { source: "periodic_report" } });
    if (clients.petSocket && !bubbleUrgentOnly()) {
      send(clients.petSocket, { type: "idle_thought", payload: { text: line, emotion: "neutral" } });
    }
    if (rep.granularity === "daily") {
      sendDailyReportToPhone();
      if (!isLikelySleepingNow()) {
        pushPhoneNotice(rep.summaryText.slice(0, 120), `📖 ${rep.title}`, undefined, {
          id: `daily-report:${rep.periodKey}`,
          kind: "inform",
        });
      }
    }
  },
});
startSleepReflectionLoop();
setOnUrgentNotifyHook((act) => {
  const line = `🚨 ${act.title}（已放入待确认待办，请尽快处理）`;
  archiveMessage("idle_thought", line, { meta: { source: "urgent_notify", kind: act.kind } });
  broadcast({ type: "idle_thought", payload: { text: line, emotion: "surprised" } });
  pushPhoneNotice(act.quote, `🚨 ${act.title.split("：")[0] || "紧急提醒"}`, undefined, {
    id: `urgent:${act.dedupKey}`,
    kind: "due_reminder",
  });
});
startChannelBus({ onHelp: helpFromSeg });
if (isConnectionModuleEnabled("conn-qq")) {
  startQqConnector();
} else {
  console.log("[模块门控] QQ 连接器（conn-qq）已关闭，跳过后台轮询");
}
if (isConnectionModuleEnabled("conn-space")) {
  startSmartHomeBridge();
  startProtocolBridges();
} else {
  console.log("[模块门控] 智能家居与空间（conn-space）已关闭，跳过设备桥接与中枢巡检");
}
registerPhysicalSeatPresenceSource();
onPresenceProbeHint((hint) => {
  if (privacyOn()) return;
  broadcast({ type: "camera_presence_probe_now", payload: hint });
});
if (isConnectionModuleEnabled("conn-space")) {
  startSmartHomeWatcher({
    judge: judgeChat,
    onSceneExecuted: (_sceneName, notice) => {
      archiveMessage("idle_thought", notice, { meta: { source: "smart_scene" } });
      broadcast({ type: "idle_thought", payload: { text: notice, emotion: "neutral" } });
    },
    onHabitProposal: (summary) => {
      const text = `✨ 习惯发现：${summary}（可去控制台「智能家居」页一键开启）`;
      archiveMessage("idle_thought", text, { meta: { source: "smart_habit_proposal" } });
      broadcast({ type: "idle_thought", payload: { text, emotion: "curious" } });
    },
  });
}
startAllApprovedAdapters();
if (isConnectionModuleEnabled("conn-devices")) {
  startPhone();
} else {
  console.log("[模块门控] 手机/手表/副屏（conn-devices）已关闭，跳过手机端连接");
}
onModuleConfigChanged((cfg) => {
  const en = cfg.enabledConnections || {};
  if (en["conn-qq"] === true) { try { startQqConnector(); } catch {  } }
  if (en["conn-space"] === true) { try { startSmartHomeBridge(); startProtocolBridges(); } catch {  } }
  else if (en["conn-space"] === false) { try { stopSmartHomeHub(); } catch {  } }
  if (en["conn-devices"] === true) { try { startPhone(); } catch {  } }
});
startScreenrec({ onStatusChange: (s) => broadcast({ type: "screenrec_status", payload: s }) });
setLiveOutputs({
  console: (msg) => broadcast(msg),
  bubble: (text) => {
    archiveMessage("idle_thought", text, { meta: { source: "live_answer" } });
    if (clients.petSocket) send(clients.petSocket, { type: "idle_thought", payload: { text, emotion: "neutral" } });
  },
});
setCameraAmbientOutputs({
  broadcast: (msg) => broadcast(msg),
  bubble: (text) => { if (clients.petSocket) send(clients.petSocket, { type: "idle_thought", payload: { text, emotion: "curious" } }); },
});
setLoopbackTap((pcm) => feedLive("pc", pcm));
startScene();
startSessionNotes((line) => {
  console.log(`[场次] ${line}`);
  archiveMessage("idle_thought", line, { meta: { source: "session" } });
  broadcast({ type: "idle_thought", payload: { text: line, emotion: "neutral" } });
}, { onOffer: () => broadcastOffers() });
startLive();
startWatch({
  notify: (text, opts) => {
    let pcSent = false;
    if (clients.petSocket && !bubbleUrgentOnly()) {
      send(clients.petSocket, { type: "idle_thought", payload: { text: `👀 ${text}`, emotion: "neutral" } });
      pcSent = true;
    }
    const mobileSent = pushPhoneNotice(text, opts?.title || "智能盯守", undefined, {
      id: opts?.id,
      kind: "inform",
    });
    if (pcSent || mobileSent) {
      archiveMessage("idle_thought", text, { meta: { source: "watch_notice" } });
    }
    return pcSent || mobileSent;
  },
  onChange: () => broadcastTodos(),
});
startTodoAutoAdvance({
  onNotify: (_record, notice) => {
    archiveMessage("idle_thought", notice, { meta: { source: "todo_auto_advance" } });
    broadcast({ type: "idle_thought", payload: { text: notice, emotion: "neutral" } });
  },
  onChange: () => broadcastTodos(),
});
initRecurringTodoHooks();
setOnRecurringTodosChanged(() => { syncTimed(); broadcastTodos(); });
function pushBriefingEverywhere(b: DailyBriefing): void {
  const line = `${b.headline}：${b.summary}`;
  const rich = buildDailyBriefingRichBubble(b, {
    weather: getCachedWeather(Date.now()),
    todos: openTodos(20),
  });
  archiveMessage("idle_thought", line, { meta: { source: `daily_briefing_${b.kind}` } });
  broadcast({ type: "idle_thought", payload: { text: line, emotion: "happy", rich } });
  pushPhoneNotice(b.summary, b.headline, undefined, {
    id: `daily-briefing:${b.kind}:${appDayKey(Date.now())}`,
    kind: "inform",
  });
  if (b.kind === "morning" && getBriefingPrefs().voiceSpeakMorning && !privacyOn() && !bubbleUrgentOnly()) {
    const pet = clients.petSocket;
    if (pet) {
      void ttsSynthesize(b.summary.slice(0, 140), "happy").then((res) => {
        if (res && clients.petSocket === pet) {
          send(pet, { type: "audio", payload: { dataB64: res.dataB64, format: res.format } });
        }
      }).catch(() => {  });
    }
  }
}
startDailyBriefingScheduler(pushBriefingEverywhere);
onWorkWechatBatchFlushed((batch) => {
  if (!batch.count || !batch.summary) return;
  const pet = clients.petSocket;
  archiveMessage("idle_thought", batch.summary, { meta: { source: "work_wechat_batch" } });
  if (pet) {
    dispatchPcDesktopBubble({
      id: `pc:work-batch:${Math.floor(Date.now() / 60_000)}`,
      kind: "inform",
      title: "下班微信汇总",
      text: batch.summary,
      deliver: (t) => send(pet, { type: "idle_thought", payload: { text: t, emotion: "neutral" } }),
    });
  }
  pushPhoneNotice(batch.summary, "下班微信攒批汇总", undefined, { kind: "inform" });
});
setTunnelAlertHook((alert) => {
  const pet = clients.petSocket;
  archiveMessage("idle_thought", alert.message, { meta: { source: "tunnel_watch", kind: alert.kind } });
  if (pet) {
    dispatchPcDesktopBubble({
      id: `pc:tunnel:${alert.kind}:${Math.floor(alert.at / 300_000)}`,
      kind: alert.kind === "relay_recovered" ? "inform" : "due_reminder",
      urgency: alert.kind === "relay_recovered" ? "normal" : "high",
      title: "公网中转隧道变动",
      text: alert.message,
      deliver: (t) => send(pet, { type: "idle_thought", payload: { text: t, emotion: alert.kind === "relay_recovered" ? "happy" : "surprised" } }),
    });
  }
});
brainScheduler.register({
  id: "relay_tunnel_watch",
  label: "公网中转 IP / 隧道巡检",
  intervalMs: 10 * 60_000,
  run: async () => { if (isConnectionModuleEnabled("conn-devices")) await checkRelayTunnelNow(); },
});
startPetLifeLoop();
onPetLifeChanged((act) => {
  broadcast({
    type: "idle_state",
    payload: {
      vibe: act.moodTag || "安静发呆",
      emotion: act.emotion || "neutral",
      intensity: 0.35,
      act: false,
      activity: act.activity,
      spot: act.spotLabel,
    },
  });
  dispatchAllBehaviorTakeovers("pet_life_updated");
});
if (isConnectionModuleEnabled("conn-space") && getVrchatOscConfig().enabled && getVrchatOscConfig().bidirectional !== false) {
  startVrchatOscReceiver();
}
tapBroadcast((msg) => {
  if (msg.type === "emotion" && msg.payload?.emotion) {
    syncEmotionToVrchat(msg.payload.emotion, msg.payload.intensity ?? 0.85);
  } else if (msg.type === "idle_thought" && msg.payload) {
    if (msg.payload.emotion) syncEmotionToVrchat(msg.payload.emotion, 0.6);
    if (msg.payload.text) syncChatboxToVrchat(msg.payload.text);
  }
});

setOnExecutorRunsChanged(() => {
  if (livePhoneSessions().length) sendAsks();
});

setOnExecutorApprovalNeeded((run, step) => {
  const short = run.goal.length > 20 ? `${run.goal.slice(0, 20)}…` : run.goal;
  const msg = `「${short}」已完成前置准备，停在「${step.title}」等你批复（控制台点击或直接回一句「批复放行 / 驳回」均可）`;
  archiveMessage("idle_thought", msg, { meta: { source: "supervised_executor" } });
  broadcast({ type: "idle_thought", payload: { text: msg, emotion: "neutral" } });
  pushPhoneNotice(msg, "受控执行待批复", undefined, {
    id: `exec-approval:${run.id}:${step.id}`,
    kind: "ask_decision",
  });
});
let lastRecurringDiscoverAt = 0;
function runTodoCyclesTick() {
  void withBrainPhase("todoCycles:tick", () => {
    try {
      const now = Date.now();
      if (now - lastRecurringDiscoverAt >= 6 * 3600_000) {
        lastRecurringDiscoverAt = now;
        discoverRecurringRules(now);
      }
      const rolled = runTurnRolloverSweep(now);
      for (const r of rolled) {
        const short = r.what.length > 20 ? `${r.what.slice(0, 20)}…` : r.what;
        const msg = `「${short}」本轮未轮到，已自动顺延至 ${appMdHm(Date.parse(r.nextDueAt))}（${r.via}）｜不对可去待办改回`;
        archiveMessage("idle_thought", msg, { meta: { source: "todo_turn_rollover" } });
        broadcast({ type: "idle_thought", payload: { text: msg, emotion: "neutral" } });
      }
      const spawned = spawnDueRecurringTodos(now);
      if (rolled.length || spawned.length) {
        syncTimed();
        broadcastTodos();
      }
    } catch (e) {
      console.warn("[周期待办] 巡检失败：", e instanceof Error ? e.message : e);
    }
  });
}
brainScheduler.register({
  id: "todo_cycles",
  label: "周期待办与顺延巡检",
  intervalMs: 15 * 60_000,
  initialDelayMs: 45_000,
  run: () => runTodoCyclesTick(),
});
brainScheduler.register({
  id: "db_hygiene",
  label: "SQLite 内存与 WAL 自洁",
  intervalMs: 30 * 60_000,
  run: () => withBrainPhase("db:hygiene", () => {
    try { checkpointAllSqliteDbs("PASSIVE"); } catch {  }
  }),
});
startRoutines({
  notify: (text) => {
    const pet = clients.petSocket;
    if (!pet) return false;
    const res = dispatchPcDesktopBubble({
      id: `pc:routine:notify:${Math.floor(Date.now() / 300_000)}:${text.slice(0, 20)}`,
      kind: "due_reminder",
      urgency: "high",
      title: "规律到点提醒",
      text: `⏰ ${text}`,
      deliver: (line) => {
        archiveMessage("idle_thought", text, { meta: { source: "routine_notice" } });
        send(pet, { type: "idle_thought", payload: { text: line, emotion: "neutral" } });
      },
    });
    return res.sent;
  },
  bubble: (text) => {
    const pet = clients.petSocket;
    if (!pet) return false;
    const res = dispatchPcDesktopBubble({
      id: `pc:routine:bubble:${Math.floor(Date.now() / 300_000)}:${text.slice(0, 20)}`,
      kind: "inform",
      title: "规律提示",
      text: `📍 ${text}`,
      deliver: (line) => {
        archiveMessage("idle_thought", text, { meta: { source: "routine_notice" } });
        send(pet, { type: "idle_thought", payload: { text: line, emotion: "neutral" } });
      },
    });
    return res.sent;
  },
  onChange: () => broadcastTodos(),
});
startEventTodos();
startEventCards();
onObservedRecorded((input, ids) => {
  if (input.channel !== "chat" && input.channel !== "email" && input.channel !== "recording") return;
  const openCards = eventCardState().cards.filter((c) => !c.notMine);
  if (!openCards.length) return;
  const summaries = openCards.map((c) => {
    const lr = getTicketLongrun(c.id);
    return {
      ticketId: c.id,
      title: c.title,
      ...(lr?.requester ? { requester: lr.requester } : {}),
      ...(lr?.waitingFor ? { waitingReason: lr.waitingFor.reason } : {}),
      keywords: c.sources.map((s) => s.title).slice(0, 4),
    };
  });
  const ch = input.channel === "chat" ? "wechat" : input.channel === "email" ? "email" : "recording";
  recordIncomingShadow({
    sourceId: ids[0] || input.groupId,
    channel: ch,
    chatId: input.sourceLabel || undefined,
    text: input.points.join("；").slice(0, 400),
    at: input.toMs || Date.now(),
  }, summaries);
});
startScreenrecExtract({ onChange: () => broadcastEpisodes(), onOffer: () => broadcastOffers() });
startAvatarServer({ port: AVATAR_PORT_NOW, broadcast });
setPetToolsInfo(() => ({ findArgv: fileFindArgv(), transcribe: { url: `http://127.0.0.1:${AVATAR_PORT_NOW}/__tool_transcribe`, token: TOOL_TOKEN, exts: AUDIO_EXTS } }));
refreshPetToolsState();
startMachineProbe();
registerWhereObservation();
registerBuiltinSourceCards();
startDevices();
onTimezoneChanged((view) => { broadcast({ type: "timezone_state", payload: view }); });
onTimelineChanged(() => { broadcast({ type: "activity_timeline", payload: activityTimelineView() }); });
onOwnerDayStateChanged(() => { broadcast({ type: "owner_day_state", payload: ownerDayStateView() }); });
onPhoneNotesChanged(() => { broadcast({ type: "phone_notes", payload: { items: listPhoneNotes({ includeArchived: true }), serverNow: Date.now() } }); });
onAutoPrivacyChanged(() => { broadcast({ type: "auto_privacy_state", payload: autoPrivacyStateView() }); });
onWorkNotifyChanged(() => { broadcast({ type: "work_notify_state", payload: workNotifyStateView() }); });
onScanBatchesChanged(() => { broadcast({ type: "scan_batches", payload: listScanBatchesView() }); });
onPrivacyChange((on) => {
  if (on) {
    clearVisionContext();
    screenWatch.lastFingerprint = null;
    envState.envOpenWindows = [];
    envState.envOpenWindowsAt = 0;
    stopMiniProgramWatch();
  }
  onAmbientPrivacyChanged(on);
  phonePrivacyChanged(on);
});
startTtsInit();
startDiskGc();
startClockHealthMonitor();
startEventLoopWatchdog();
startPcWhere();
startParcelTrackingPoller();

if (process.env.PARTITA_PACKAGED === "1") {
  process.stdin.resume();
  process.stdin.on("end", () => { try { process.emit("SIGTERM", "SIGTERM"); } catch { process.exit(0); } });
}
