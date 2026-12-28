import type { WebSocket } from "ws";
import type { ClientToServer } from "../../shared/protocol";
import { confirmScanBatch, deleteScanPage, discardScanBatch, finalizeScanBatch, listScanBatchesView, startScanBatch } from "../appTasks/scanBatch";
import { getAvatarSettings } from "../avatarStore";
import { activityTimelineView, clearActivityTimeline } from "../devices/activityTimeline";
import { callSmartHomeServiceDirect } from "../devices/smartHome";
import { noteOpenWindows } from "../envAwareness";
import { clearMetaPositionFlag, getMetaStatePayload, restoreMetaAmbientLight, setMetaSettings } from "../goals/metaAutonomy";
import { readBackendLogs } from "../logTee";
import { listMessageArchive } from "../memory";
import { addOwnerDayNote, clearOwnerDayNotes, ownerDayStateView, refreshOwnerDayState } from "../ownerDayState";
import { autoPrivacyStateView, overrideZonePrivacyFromConsole, saveAutoPrivacyConfig } from "../phone/autoPrivacy";
import { deleteNoteFromBrain, listPhoneNotes, upsertNoteFromBrain } from "../phone/notes";
import { setWorkNotifyConfig, workNotifyStateView } from "../phone/workNotify";
import { envAllowed } from "../privacy";
import { dismissTimezoneAlert, getTimezoneState, setTimezoneConfig } from "../timezone";
import { listRecentWechatFiles, stageWechatFileForDownload } from "../wechat/recentFiles";
import { wechatWatch } from "../wechat/watch";
import { onAuditTaskFolder, onClearAgentCooldown, onEventCardAct, onGetDeliverAgent, onGetEventLabelSheet, onGetEventTodos, onOpenEventTodoFolder, onRunEventTodos, onSetDeliverAgent, onSetEventNote, onSetEventTodoVerdict, onSetEventTodosMode, onSetSegmentLabel, onTaskAsk } from "./eventHandlers";
import { onGetFileIndex, onSetFileIndex } from "./fileIndexHandlers";
import { onClosePetGoal, onDismissOwnerGoal, onGetOwnerGoals } from "./goalHandlers";
import { broadcast, send } from "./hub";
import { onGetLive, onSetLive } from "./liveHandlers";
import { onAddRule, onDeleteRule, onEditMemory, onEditRule, onGetEpisodeBrief, onGetEpisodes, onGetMemory, onGetRelatedStars, onGetRules, onGetStarField } from "./memoryHandlers";
import { onApplyModelPreset, onCancelLocalSetup, onDeleteModelProvider, onGetModelRouting, onGetModelSetup, onSaveModelProvider, onSetApiKey, onSetAsrMode, onSetModelChoice, onSetModelSlot, onTestModelProvider } from "./modelSetupHandlers";
import { onGetMomentSources, onLoadMomentPreviews, onSyncMomentSources } from "./momentsHandlers";
import { onGetObserved, onGetProactiveReactions, onReviseObserved } from "./observedHandlers";
import { onAttachNames, onClearMyProfileCardMedia, onClearPersonAvatar, onClearPersonFace, onCreateOfflinePerson, onDeletePerson, onDeletePersonVoiceprint, onDeleteSharedMemory, onDigSharedMemories, onGetChatCard, onGetMyProfileCard, onGetNameCandidates, onGetOwnerAliases, onGetPeople, onGetPeopleGraph, onGetPersonDetail, onGetSharedMemories, onIgnoreNames, onImportProfileCard, onMarkAmbiguousName, onMergeNames, onMergePersons, onPersonCalled, onPersonLink, onPersonTag, onPreviewProfileCard, onPublishMyProfileCard, onRejectSame, onRenamePerson, onSaveMyProfileCard, onSetOwnerAliases, onSetPeopleGuess, onSetPersonRelation, onSetPersonStatus, onSetPersonVisibility, onSyncAddressBook, onSyncPeopleVisibility, onUnmarkAmbiguousName, onWipePeople } from "./peopleHandlers";
import { onDeletePersonaCard, onDeleteStyleSample, onGetPersonaCards, onGetStyleSamples, onSavePersonaCard, onSetStyleAnchor } from "./personaHandlers";
import { onReadPersonalSource } from "./personalSourcesHandlers";
import { onBindPhoneVoice, onBindScreenrecVoice, onClearWatchVoiceprint, onDeletePhoneHeard, onDeleteVoiceprintItem, onGetPhone, onGetPhoneHeard, onGetPhoneNotices, onGetPhoneVoices, onGetScreenrecVoices, onGetVoiceprintBook, onPhonePairNew, onPhoneRevoke, onRefreshVoiceBook, onSetPhone, onSetPhoneNoticeApp, onWatchPairUsb } from "./phoneHandlers";
import { onDeleteRecording, onGetAsrFixes, onGetRecordings, onGetRecordingTranscript, onRetryRecording, onSetAsrFixes, onSetRecordingFfmpeg } from "./recordingHandlers";
import { onDeleteTimetableEntry, onEditTimetableEntry, onGetTimetable, onLookupSchoolCalendar, onScheduleImport, onSetTermConfig } from "./scheduleHandlers";
import { onDeleteScreenrecNote, onGetScreenrec, onGetScreenrecLines, onGetScreenrecNotes, onSetScreenrec } from "./screenrecHandlers";
import { onCameraAmbientFrame, onCameraAmbientSnap, onCameraAmbientState, onCameraCaptureReply, onClearOwnerFace, onClearVisionContext, onEnrollOwnerFace, onGetCameraAmbientNotes, onGetCameraDecisions, onGetLocalModel, onGetOwnerFaceStatus, onGetScreenTime, onGetVisionConfig, onLabelAmbientFace, onSetLocalModel, onSetScreenTimeDetail, onSetVisionConfig, onVisionAnalyze, onVisionCaptureScreen } from "./senseHandlers";
import { onDeleteSession, onGetSessions, onGetSessionText, onRedoSession, onSetSessionCourse } from "./sessionHandlers";
import { onAddTodo, onAnswerMeetingOffer, onCloseTodo, onDismissPrepared, onDismissReply, onEditTodo, onGetEventOffers, onGetMeetingOffers, onGetPreparedAnswers, onGetReplySuggestions, onGetTodos, onQuestAction, onReopenTodo, onRevertTodoRefinement, onReviewTodoMail, onSetCloudChoice, onSetTodoSame, onStartWatch, onStopNoticeSource, onStopRoutine, onStopWatch, onTaskDesk } from "./todoHandlers";
import { onCalendarWriteCancel, onCalendarWriteConfirm, onCalendarWritePreview, onDeleteAgentSkill, onGetAgentSkills, onGetHands, onGetMailState, onGetMcp, onGetMiniSkydiveState, onGetPhoneCalendar, onGetRanaState, onGetToolRuns, onImportAgentSkill, onInstallOrUninstallHand, onMailWriteCancel, onMailWriteConfirm, onMailWritePreview, onMarkHandCooldown, onMcpInstall, onMcpReconnect, onMcpTrust, onMcpUninstall, onMiniSkydiveAction, onPreviewAgentSkill, onProbeHandsHealth, onRanaAuthAction, onSaveMailConfig, onSaveRanaConfig, onSetAgentSkillEnabled, onSetHandEnabled, onSetMiniSkydiveDeepLink, onSyncMailInbox, onSyncRanaKnowledge, onTestMailConnection, onTestRanaConnection } from "./toolHandlers";
import { onGetSovitsModels, onGetSovitsStatus, onGetTtsConfig, onOpenSovitsModelsDir, onSetSovitsWeights, onSetTtsCloud, onSetTtsEngine, onSetTtsLocalOpenAi, onSetTtsRef, onSetTtsSovits, onSetVoice, onSovitsCancelInstall, onSovitsInstall, onSovitsStart, onSovitsStop, onSovitsUninstall, onTtsHealth, onTtsPreview } from "./voiceHandlers";
import { onGetWechat, onSetWechat, onWechatDetectDbs, onWechatFfmpeg, onWechatReadNow, onWechatTool } from "./wechatHandlers";
import { onCancelWorkTask, onDeleteWorkSkill, onGetFilePolicy, onGetInstalledApps, onGetWorkGrants, onGetWorkSkills, onGetWorkTasks, onGrantWorkScope, onRevokeWorkGrant, onSaveWorkSkill, onSetAutoLevel, onSetBackup, onSetHandbookRules, onSetOutboundAsk } from "./workHandlers";

export function dispatchStatelessWsMessage(
  socket: WebSocket,
  msg: ClientToServer,
  opts: { avatarPortNow: number },
): boolean {
  switch (msg.type) {
    case "set_voice": void onSetVoice(socket, msg); return true;
    case "get_tts_config": void onGetTtsConfig(socket, msg); return true;
    case "set_tts_engine": void onSetTtsEngine(socket, msg); return true;
    case "set_tts_cloud": void onSetTtsCloud(socket, msg); return true;
    case "set_tts_sovits": void onSetTtsSovits(socket, msg); return true;
    case "set_tts_local_openai": void onSetTtsLocalOpenAi(socket, msg); return true;
    case "set_tts_ref": void onSetTtsRef(socket, msg); return true;
    case "tts_health": void onTtsHealth(socket, msg); return true;
    case "tts_preview": void onTtsPreview(socket, msg); return true;
    case "get_sovits_status": void onGetSovitsStatus(socket, msg); return true;
    case "sovits_install": void onSovitsInstall(socket, msg); return true;
    case "sovits_cancel_install": void onSovitsCancelInstall(socket, msg); return true;
    case "sovits_start": void onSovitsStart(socket, msg); return true;
    case "sovits_stop": void onSovitsStop(socket, msg); return true;
    case "sovits_uninstall": void onSovitsUninstall(socket, msg); return true;
    case "get_sovits_models": void onGetSovitsModels(socket, msg); return true;
    case "open_sovits_models_dir": void onOpenSovitsModelsDir(socket, msg); return true;
    case "set_sovits_weights": void onSetSovitsWeights(socket, msg); return true;

    case "env_windows": if (envAllowed()) noteOpenWindows(msg.payload?.windows ?? []); return true;
    case "wechat_sound": wechatWatch().onSound(Number(msg.payload?.durMs) || 0, Date.now()); return true;

    case "get_memory": void onGetMemory(socket, msg); return true;
    case "edit_memory": void onEditMemory(socket, msg); return true;
    case "get_episodes": void onGetEpisodes(socket, msg); return true;
    case "get_star_field": void onGetStarField(socket, msg); return true;
    case "get_episode_brief": void onGetEpisodeBrief(socket, msg); return true;
    case "get_related_stars": void onGetRelatedStars(socket, msg); return true;
    case "get_rules": void onGetRules(socket, msg); return true;
    case "add_rule": void onAddRule(socket, msg); return true;
    case "edit_rule": void onEditRule(socket, msg); return true;
    case "delete_rule": void onDeleteRule(socket, msg); return true;

    case "get_people": void onGetPeople(socket, msg); return true;
    case "get_owner_aliases": void onGetOwnerAliases(socket, msg); return true;
    case "set_owner_aliases": void onSetOwnerAliases(socket, msg); return true;
    case "get_name_candidates": void onGetNameCandidates(socket, msg); return true;
    case "merge_names": void onMergeNames(socket, msg); return true;
    case "ignore_names": void onIgnoreNames(socket, msg); return true;
    case "rename_person": void onRenamePerson(socket, msg); return true;
    case "get_person_detail": void onGetPersonDetail(socket, msg); return true;
    case "get_moment_sources": void onGetMomentSources(socket); return true;
    case "sync_moment_sources": void onSyncMomentSources(socket); return true;
    case "load_moment_previews": void onLoadMomentPreviews(socket, msg); return true;
    case "get_people_graph": void onGetPeopleGraph(socket, msg); return true;
    case "person_tag": void onPersonTag(socket, msg); return true;
    case "person_called": void onPersonCalled(socket, msg); return true;
    case "get_chat_card": void onGetChatCard(socket, msg); return true;
    case "get_shared_memories": void onGetSharedMemories(socket, msg); return true;
    case "dig_shared_memories": void onDigSharedMemories(socket, msg); return true;
    case "delete_shared_memory": void onDeleteSharedMemory(socket, msg); return true;
    case "set_person_relation": void onSetPersonRelation(socket, msg); return true;
    case "person_link": void onPersonLink(socket, msg); return true;
    case "merge_persons": void onMergePersons(socket, msg); return true;
    case "delete_person": void onDeletePerson(socket, msg); return true;
    case "clear_person_face": void onClearPersonFace(socket, msg); return true;
    case "clear_person_avatar": void onClearPersonAvatar(socket, msg); return true;
    case "get_my_profile_card": void onGetMyProfileCard(socket); return true;
    case "save_my_profile_card": void onSaveMyProfileCard(socket, msg); return true;
    case "clear_my_profile_card_media": void onClearMyProfileCardMedia(socket, msg); return true;
    case "publish_my_profile_card": void onPublishMyProfileCard(socket); return true;
    case "preview_profile_card": void onPreviewProfileCard(socket, msg); return true;
    case "import_profile_card": void onImportProfileCard(socket, msg); return true;
    case "delete_person_voiceprint": void onDeletePersonVoiceprint(socket, msg); return true;
    case "sync_address_book": void onSyncAddressBook(socket, msg); return true;
    case "set_people_guess": void onSetPeopleGuess(socket, msg); return true;
    case "attach_names": void onAttachNames(socket, msg); return true;
    case "reject_same": void onRejectSame(socket, msg); return true;
    case "set_person_status": void onSetPersonStatus(socket, msg); return true;
    case "set_person_visibility": void onSetPersonVisibility(socket, msg); return true;
    case "mark_ambiguous_name": void onMarkAmbiguousName(socket, msg); return true;
    case "unmark_ambiguous_name": void onUnmarkAmbiguousName(socket, msg); return true;
    case "create_offline_person": void onCreateOfflinePerson(socket, msg); return true;
    case "sync_people_visibility": void onSyncPeopleVisibility(socket, msg); return true;
    case "wipe_people": void onWipePeople(socket, msg); return true;

    case "get_model_setup": void onGetModelSetup(socket, msg); return true;
    case "set_model_choice": void onSetModelChoice(socket, msg); return true;
    case "cancel_local_setup": void onCancelLocalSetup(socket, msg); return true;
    case "set_api_key": void onSetApiKey(socket, msg); return true;
    case "set_asr_mode": void onSetAsrMode(socket, msg); return true;
    case "get_model_routing": void onGetModelRouting(socket, msg); return true;
    case "save_model_provider": void onSaveModelProvider(socket, msg); return true;
    case "delete_model_provider": void onDeleteModelProvider(socket, msg); return true;
    case "test_model_provider": void onTestModelProvider(socket, msg); return true;
    case "set_model_slot": void onSetModelSlot(socket, msg); return true;
    case "apply_model_preset": void onApplyModelPreset(socket, msg); return true;

    case "review_todo_mail": void onReviewTodoMail(socket, msg); return true;
    case "get_meeting_offers": void onGetMeetingOffers(socket, msg); return true;
    case "answer_meeting_offer": void onAnswerMeetingOffer(socket, msg); return true;
    case "get_event_offers": void onGetEventOffers(socket, msg); return true;
    case "get_reply_suggestions": void onGetReplySuggestions(socket, msg); return true;
    case "dismiss_reply": void onDismissReply(socket, msg); return true;
    case "get_prepared_answers": void onGetPreparedAnswers(socket, msg); return true;
    case "dismiss_prepared": void onDismissPrepared(socket, msg); return true;
    case "stop_watch": void onStopWatch(socket, msg); return true;
    case "start_watch": void onStartWatch(socket, msg); return true;
    case "stop_routine": void onStopRoutine(socket, msg); return true;
    case "stop_notice_source": void onStopNoticeSource(socket, msg); return true;
    case "task_desk": void onTaskDesk(socket, msg); return true;
    case "quest_action": void onQuestAction(socket, msg); return true;
    case "get_todos": void onGetTodos(socket, msg); return true;
    case "add_todo": void onAddTodo(socket, msg); return true;
    case "edit_todo": void onEditTodo(socket, msg); return true;
    case "close_todo": void onCloseTodo(socket, msg); return true;
    case "reopen_todo": void onReopenTodo(socket, msg); return true;
    case "revert_todo_refinement": void onRevertTodoRefinement(socket, msg); return true;
    case "set_todo_same": void onSetTodoSame(socket, msg); return true;
    case "set_cloud_choice": void onSetCloudChoice(socket, msg); return true;

    case "get_meta_state":
      send(socket, { type: "meta_state", payload: getMetaStatePayload() });
      return true;
    case "set_meta_settings": {
      const payload = setMetaSettings(msg.payload ?? {});
      broadcast({ type: "meta_state", payload });
      return true;
    }
    case "meta_restore": {
      const target = msg.payload?.target ?? "all";
      void (async () => {
        const parts: string[] = [];
        if (target === "all" || target === "light") {
          const r = await restoreMetaAmbientLight((d, s, data) => callSmartHomeServiceDirect(d, s, data));
          if (r.restored) parts.push(r.summary);
        }
        if (target === "all" || target === "position") {
          clearMetaPositionFlag();
          broadcast({ type: "desktop_command", payload: { action: "restore_position", notice: "已恢复原来的位置" } });
          parts.push("已恢复原位");
        }
        if (parts.length) {
          broadcast({ type: "idle_thought", payload: { text: `↩️ ${parts.join("；")}`, emotion: "neutral" } });
        }
        broadcast({ type: "meta_state", payload: getMetaStatePayload() });
      })();
      return true;
    }

    case "get_live": void onGetLive(socket, msg); return true;
    case "set_live": void onSetLive(socket, msg); return true;
    case "get_recordings": void onGetRecordings(socket, msg); return true;
    case "get_recording_transcript": void onGetRecordingTranscript(socket, msg); return true;
    case "delete_recording": void onDeleteRecording(socket, msg); return true;
    case "retry_recording": void onRetryRecording(socket, msg); return true;
    case "set_recording_ffmpeg": void onSetRecordingFfmpeg(socket, msg); return true;
    case "get_asr_fixes": void onGetAsrFixes(socket, msg); return true;
    case "set_asr_fixes": void onSetAsrFixes(socket, msg); return true;
    case "get_sessions": void onGetSessions(socket, msg); return true;
    case "get_session_text": void onGetSessionText(socket, msg); return true;
    case "set_session_course": void onSetSessionCourse(socket, msg); return true;
    case "delete_session": void onDeleteSession(socket, msg); return true;
    case "redo_session": void onRedoSession(socket, msg); return true;
    case "get_timetable": void onGetTimetable(socket, msg); return true;
    case "schedule_import": void onScheduleImport(socket, msg); return true;
    case "delete_timetable_entry": void onDeleteTimetableEntry(socket, msg); return true;
    case "edit_timetable_entry": void onEditTimetableEntry(socket, msg); return true;
    case "set_term_config": void onSetTermConfig(socket, msg); return true;
    case "lookup_school_calendar": void onLookupSchoolCalendar(socket, msg); return true;
    case "read_personal_source": void onReadPersonalSource(socket, msg); return true;
    case "get_event_label_sheet": void onGetEventLabelSheet(socket, msg); return true;
    case "set_segment_label": void onSetSegmentLabel(socket, msg); return true;
    case "set_event_note": void onSetEventNote(socket, msg); return true;
    case "get_event_todos": void onGetEventTodos(socket); return true;
    case "set_event_todos_mode": void onSetEventTodosMode(socket, msg); return true;
    case "run_event_todos": void onRunEventTodos(socket); return true;
    case "set_deliver_agent": void onSetDeliverAgent(socket, msg); return true;
    case "get_deliver_agent": void onGetDeliverAgent(socket); return true;
    case "clear_agent_cooldown": void onClearAgentCooldown(socket, msg); return true;
    case "set_event_todo_verdict": void onSetEventTodoVerdict(socket, msg); return true;
    case "event_card_act": void onEventCardAct(socket, msg); return true;
    case "open_event_todo_folder": void onOpenEventTodoFolder(socket, msg); return true;
    case "audit_task_folder": void onAuditTaskFolder(socket, msg); return true;
    case "task_ask": void onTaskAsk(socket, msg); return true;

    case "get_phone": void onGetPhone(socket, msg); return true;
    case "set_phone": void onSetPhone(socket, msg); return true;
    case "phone_pair_new": void onPhonePairNew(socket, msg); return true;
    case "phone_revoke": void onPhoneRevoke(socket, msg); return true;
    case "watch_pair_usb": void onWatchPairUsb(socket, msg); return true;
    case "clear_watch_voiceprint": void onClearWatchVoiceprint(socket, msg); return true;
    case "get_phone_heard": void onGetPhoneHeard(socket, msg); return true;
    case "get_phone_notices": void onGetPhoneNotices(socket, msg); return true;
    case "set_phone_notice_app": void onSetPhoneNoticeApp(socket, msg); return true;
    case "delete_phone_heard": void onDeletePhoneHeard(socket, msg); return true;
    case "get_phone_voices": void onGetPhoneVoices(socket, msg); return true;
    case "bind_phone_voice": void onBindPhoneVoice(socket, msg); return true;
    case "get_screenrec_voices": void onGetScreenrecVoices(socket, msg); return true;
    case "bind_screenrec_voice": void onBindScreenrecVoice(socket, msg); return true;
    case "get_voiceprint_book": void onGetVoiceprintBook(socket, msg); return true;
    case "delete_voiceprint_item": void onDeleteVoiceprintItem(socket, msg); return true;
    case "refresh_voice_book": void onRefreshVoiceBook(socket, msg); return true;
    case "get_observed": void onGetObserved(socket, msg); return true;
    case "revise_observed": void onReviseObserved(socket, msg); return true;
    case "get_proactive_reactions": void onGetProactiveReactions(socket, msg); return true;
    case "get_owner_goals": void onGetOwnerGoals(socket, msg); return true;
    case "dismiss_owner_goal": void onDismissOwnerGoal(socket, msg); return true;
    case "close_pet_goal": void onClosePetGoal(socket, msg); return true;
    case "get_screenrec": void onGetScreenrec(socket, msg); return true;
    case "set_screenrec": void onSetScreenrec(socket, msg); return true;
    case "get_screenrec_lines": void onGetScreenrecLines(socket, msg); return true;
    case "get_screenrec_notes": void onGetScreenrecNotes(socket, msg); return true;
    case "delete_screenrec_note": void onDeleteScreenrecNote(socket, msg); return true;

    case "get_persona_cards": void onGetPersonaCards(socket, msg); return true;
    case "save_persona_card": void onSavePersonaCard(socket, msg); return true;
    case "delete_persona_card": void onDeletePersonaCard(socket, msg); return true;
    case "get_style_samples": void onGetStyleSamples(socket, msg); return true;
    case "set_style_anchor": void onSetStyleAnchor(socket, msg); return true;
    case "delete_style_sample": void onDeleteStyleSample(socket, msg); return true;
    case "get_work_skills": void onGetWorkSkills(socket, msg); return true;
    case "save_work_skill": void onSaveWorkSkill(socket, msg); return true;
    case "delete_work_skill": void onDeleteWorkSkill(socket, msg); return true;
    case "get_work_tasks": void onGetWorkTasks(socket, msg); return true;
    case "cancel_work_task": void onCancelWorkTask(socket, msg); return true;
    case "get_installed_apps": void onGetInstalledApps(socket, msg); return true;
    case "get_file_policy": void onGetFilePolicy(socket, msg); return true;
    case "get_work_grants": void onGetWorkGrants(socket); return true;
    case "grant_work_scope": void onGrantWorkScope(socket, msg); return true;
    case "revoke_work_grant": void onRevokeWorkGrant(socket, msg); return true;
    case "set_backup": void onSetBackup(socket, msg); return true;
    case "set_auto_level": void onSetAutoLevel(socket, msg); return true;
    case "set_outbound_ask": void onSetOutboundAsk(socket, msg); return true;
    case "set_handbook_rules": void onSetHandbookRules(socket, msg); return true;
    case "get_tool_runs": void onGetToolRuns(socket, msg); return true;
    case "get_mcp": void onGetMcp(socket, msg); return true;
    case "mcp_install": void onMcpInstall(socket, msg); return true;
    case "mcp_trust": void onMcpTrust(socket, msg); return true;
    case "mcp_uninstall": void onMcpUninstall(socket, msg); return true;
    case "mcp_reconnect": void onMcpReconnect(socket, msg); return true;
    case "get_hands": void onGetHands(socket, msg); return true;
    case "probe_hands_health": void onProbeHandsHealth(socket, msg); return true;
    case "mark_hand_cooldown": void onMarkHandCooldown(socket, msg); return true;
    case "install_hand":
    case "uninstall_hand": void onInstallOrUninstallHand(socket, msg); return true;
    case "set_hand_enabled": void onSetHandEnabled(socket, msg); return true;
    case "get_agent_skills": void onGetAgentSkills(socket); return true;
    case "set_agent_skill_enabled": void onSetAgentSkillEnabled(socket, msg); return true;
    case "preview_agent_skill": void onPreviewAgentSkill(socket, msg); return true;
    case "import_agent_skill": void onImportAgentSkill(socket, msg); return true;
    case "delete_agent_skill": void onDeleteAgentSkill(socket, msg); return true;
    case "get_phone_calendar": void onGetPhoneCalendar(socket); return true;
    case "calendar_write_preview": void onCalendarWritePreview(socket, msg); return true;
    case "calendar_write_confirm": void onCalendarWriteConfirm(socket, msg); return true;
    case "calendar_write_cancel": void onCalendarWriteCancel(socket, msg); return true;
    case "get_mail_state": void onGetMailState(socket); return true;
    case "save_mail_config": void onSaveMailConfig(socket, msg); return true;
    case "test_mail_connection": void onTestMailConnection(socket); return true;
    case "sync_mail_inbox": void onSyncMailInbox(socket); return true;
    case "mail_write_preview": void onMailWritePreview(socket, msg); return true;
    case "mail_write_confirm": void onMailWriteConfirm(socket, msg); return true;
    case "mail_write_cancel": void onMailWriteCancel(socket, msg); return true;
    case "get_rana_state": void onGetRanaState(socket); return true;
    case "save_rana_config": void onSaveRanaConfig(socket, msg); return true;
    case "test_rana_connection": void onTestRanaConnection(socket); return true;
    case "sync_rana_knowledge": void onSyncRanaKnowledge(socket); return true;
    case "rana_auth_action": void onRanaAuthAction(socket, msg); return true;
    case "get_miniskydive_state": void onGetMiniSkydiveState(socket); return true;
    case "set_miniskydive_deep_link": void onSetMiniSkydiveDeepLink(socket, msg); return true;
    case "miniskydive_action": void onMiniSkydiveAction(socket, msg); return true;

    case "get_screen_time": void onGetScreenTime(socket, msg); return true;
    case "set_screen_time_detail": void onSetScreenTimeDetail(socket, msg); return true;
    case "get_file_index": void onGetFileIndex(socket, msg); return true;
    case "set_file_index": void onSetFileIndex(socket, msg); return true;
    case "get_wechat": void onGetWechat(socket, msg); return true;
    case "set_wechat": void onSetWechat(socket, msg); return true;
    case "wechat_read_now": void onWechatReadNow(socket, msg); return true;
    case "wechat_detect_dbs": void onWechatDetectDbs(socket, msg); return true;
    case "wechat_tool": void onWechatTool(socket, msg); return true;
    case "wechat_ffmpeg": void onWechatFfmpeg(socket, msg); return true;
    case "get_local_model": void onGetLocalModel(socket, msg); return true;
    case "set_local_model": void onSetLocalModel(socket, msg); return true;
    case "get_vision_config": void onGetVisionConfig(socket, msg); return true;
    case "set_vision_config": void onSetVisionConfig(socket, msg); return true;
    case "vision_analyze": void onVisionAnalyze(socket, msg); return true;
    case "vision_capture_screen": void onVisionCaptureScreen(socket, msg); return true;
    case "clear_vision_context": void onClearVisionContext(socket, msg); return true;
    case "camera_capture_reply": void onCameraCaptureReply(socket, msg); return true;
    case "camera_ambient_state": void onCameraAmbientState(socket, msg); return true;
    case "camera_ambient_snap": void onCameraAmbientSnap(socket, msg); return true;
    case "camera_ambient_frame": void onCameraAmbientFrame(socket, msg); return true;
    case "get_camera_ambient_notes": void onGetCameraAmbientNotes(socket, msg); return true;
    case "get_owner_face_status": void onGetOwnerFaceStatus(socket, msg); return true;
    case "enroll_owner_face": void onEnrollOwnerFace(socket, msg); return true;
    case "clear_owner_face": void onClearOwnerFace(socket, msg); return true;
    case "label_ambient_face": void onLabelAmbientFace(socket, msg); return true;
    case "get_camera_decisions": void onGetCameraDecisions(socket, msg); return true;

    case "get_avatar_settings":
      send(socket, { type: "avatar_settings", payload: getAvatarSettings() });
      return true;
    case "get_timezone":
      send(socket, { type: "timezone_state", payload: getTimezoneState() });
      return true;
    case "set_timezone":
      setTimezoneConfig(msg.payload);
      return true;
    case "dismiss_timezone_alert":
      dismissTimezoneAlert(msg.payload?.id);
      return true;
    case "get_activity_timeline":
      send(socket, { type: "activity_timeline", payload: activityTimelineView(msg.payload?.day) });
      return true;
    case "clear_activity_timeline":
      broadcast({ type: "activity_timeline", payload: clearActivityTimeline(msg.payload?.day) });
      return true;
    case "get_owner_day_state":
      send(socket, { type: "owner_day_state", payload: ownerDayStateView() });
      return true;
    case "refresh_owner_day_state":
      void refreshOwnerDayState(Date.now(), { force: true });
      return true;
    case "add_owner_day_note":
      addOwnerDayNote(String(msg.payload?.text ?? ""));
      void refreshOwnerDayState(Date.now(), { force: true });
      return true;
    case "clear_owner_day_notes":
      clearOwnerDayNotes();
      void refreshOwnerDayState(Date.now(), { force: true });
      return true;
    case "get_phone_notes":
      send(socket, { type: "phone_notes", payload: { items: listPhoneNotes({ includeArchived: msg.payload?.includeArchived === true }), serverNow: Date.now() } });
      return true;
    case "upsert_phone_note":
      upsertNoteFromBrain(msg.payload);
      return true;
    case "delete_phone_note":
      deleteNoteFromBrain(String(msg.payload?.id ?? ""));
      return true;
    case "get_auto_privacy":
      send(socket, { type: "auto_privacy_state", payload: autoPrivacyStateView() });
      return true;
    case "set_auto_privacy":
      saveAutoPrivacyConfig(msg.payload);
      return true;
    case "override_zone_privacy":
      overrideZonePrivacyFromConsole();
      return true;
    case "get_work_notify":
      send(socket, { type: "work_notify_state", payload: workNotifyStateView() });
      return true;
    case "set_work_notify":
      setWorkNotifyConfig(msg.payload);
      return true;
    case "get_scan_batches":
      send(socket, { type: "scan_batches", payload: listScanBatchesView() });
      return true;
    case "start_scan_batch":
      try { startScanBatch(msg.payload ?? {}); }
      catch (e) { send(socket, { type: "system", payload: { text: e instanceof Error ? e.message : "启动连拍失败" } }); }
      return true;
    case "scan_batch_delete_page":
      deleteScanPage(msg.payload.batchId, msg.payload.pageIndex);
      return true;
    case "scan_batch_finalize":
      void finalizeScanBatch(msg.payload.batchId, {
        mergePdf: msg.payload.mergePdf,
        questId: msg.payload.questId,
        askId: msg.payload.askId,
        requireConfirm: msg.payload.requireConfirm,
      }).catch((e) => {
        send(socket, { type: "system", payload: { text: e instanceof Error ? e.message : "合并扫描材料失败" } });
      });
      return true;
    case "scan_batch_confirm":
      void confirmScanBatch(msg.payload?.batchId).then((res) => {
        if (!res.ok) send(socket, { type: "system", payload: { text: res.summary } });
      }).catch((e) => {
        send(socket, { type: "system", payload: { text: e instanceof Error ? e.message : "确认交付扫描失败" } });
      });
      return true;
    case "scan_batch_discard":
      discardScanBatch(msg.payload.batchId);
      return true;
    case "get_wechat_recent_files":
      send(socket, { type: "wechat_recent_files", payload: listRecentWechatFiles(msg.payload) });
      return true;
    case "stage_wechat_file":
      void stageWechatFileForDownload(String(msg.payload?.chatId ?? ""), String(msg.payload?.name ?? "")).then((r) => {
        send(socket, {
          type: "wechat_file_staged",
          payload: r.ok && r.stagedName
            ? { ok: true, name: r.stagedName, bytes: r.bytes, downloadUrl: `http://localhost:${opts.avatarPortNow}/__wechat_file?name=${encodeURIComponent(r.stagedName)}` }
            : { ok: false, name: String(msg.payload?.name ?? ""), error: r.error || "拉取失败" },
        });
      });
      return true;
    case "get_backend_logs":
      send(socket, { type: "backend_logs", payload: readBackendLogs(msg.payload?.limit) });
      return true;
    case "get_message_archive":
      send(socket, { type: "message_archive", payload: { items: listMessageArchive(msg.payload?.limit, msg.payload?.personaId) } });
      return true;
    default:
      return false;
  }
}
