import type { WebSocket } from "ws";
import type { OngoingView } from "../../shared/behavior/BehaviorTypes";
import type { VisionResult } from "../../shared/protocol";
import { createAttentionShadow } from "../attention/run";
import { getEnergy, tickAwake } from "../energy";
import { listEpisodes, selfEpisodesSince, weightyEpisodes } from "../memory";
import { getMood, nudgeMood } from "../mood";
import { soulAgeDays } from "../persona";
import { activeSceneLine, shouldPrewarm } from "../proactiveLook";
import { daysKnown, familiarity } from "../relationship";
import { judgeRest, restWords, silenceOpener } from "../restWindow";
import { routeNote } from "../goals/routeLead";
import { dropSentDone, sentDoneBrief, sentDoneFor } from "../goals/sentDone";
import { markReceivedAsked, receivedBrief, receivedFor } from "../tickets/received";
import { livePhoneSessions } from "../phone/session";
import { phoneWillRemind } from "../phone/timed";
import { phoneUsageNow, SCREEN_FRESH_MS } from "../phone/usage";
import { recentActivityContextLine, screenTimeContextLine } from "../screentime";
import { WATCH_LIVE_FRESH_MS, healthContextLine, healthSummaryView, isLikelySleepingNow, watchCareCues } from "../devices/health";
import { clients } from "../state/clients";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { ownerStateNow } from "../ownerNow";
import { maybeRefreshOwnerDayState, ownerDayProactiveGuard } from "../ownerDayState";
import { heardBusy } from "../ownerState";
import { endedMeeting, heardInput, heardMentioned, markHeardMentioned, meetingSoundingNow } from "../screenrec/recorder";
import { screenrecPointsBetween } from "../screenrec/extract";
import { offerFor } from "../screenrec/offers";
import { runningWorkTasks } from "../work";
import type { Pending } from "../state/askTypes";

let loggedBusySince = 0;
let loggedFocusHold = false;
let loggedNeedQuiet = false;
let loggedWorth = { kind: "", cost: -1 };
let lastCallbackAt = 0;
const CALLBACK_GAP_MS = 6 * 3600_000;
const watchCareAt = new Map<string, number>();

const AWAY_IDLE_S = 5 * 60;

let lastKeysTotal: number | null = null;
setEditedDaysSource(editedDaysByKey);

async function recordPcResidue(left: LeftThing, now: { away: boolean; activity?: string; detail?: string; offPc?: string }): Promise<void> {
  if (!resumeOn()) return;
  try {
    const trail = left.activity === "敲命令行" || left.activity === "写代码" ? repoTrail(repoDirOf(left.key)) : null;
    const fresh = Date.now() - envState.envOpenWindowsAt < 3 * 60_000;
    const stillOpen = (fresh && windowStillOpen(left.detail, envState.envOpenWindows)) || windowStillOpen(left.detail, [{ title: envState.envStableTitle ?? "" }]);
    const docPath = docKind(left.detail) ? docPathFor(left.key) : "";
    const doc = docPath ? await docSessionEnd(docPath).catch(() => null) : null;
    if (doc?.changed.length) console.log(`[改到哪了] 「${left.detail}」这一趟改了 ${doc.changed.length} ${doc.unit ?? "部分"}、${doc.untouched.length} ${doc.unit ?? "部分"}没动；没处理的批注 ${doc.openComments} 条`);
    const trip = await tripEnd(left.key).catch(() => null);
    const unsaved = trip && trip.saved !== null ? trip.typedTicks >= EDITING_TICKS && !trip.saved : undefined;
    if (trip?.typedTicks) console.log(`[分几趟] 「${left.detail}」这一趟打字 ${trip.typedTicks} 个半分钟，${trip.saved === null ? "找不到文件" : trip.saved ? "存过盘" : "没存盘"}`);
    const r = residueFromLeft(left, {
      ...(trail ? { uncommitted: trail.uncommitted } : {}), stillOpen,
      ...(doc ? { openComments: doc.openComments, revisions: doc.revisions } : {}),
      ...(unsaved !== undefined ? { unsaved } : {}), weakMinMs: weakMinFor(left.detail, DOC_MIN_STRETCH_MS),
      ...(doc && trip && edited(trip) ? { empty: { parts: doc.emptyParts?.length ?? 0, unit: doc.unit ?? "部分", placeholders: doc.placeholders ?? 0 } } : {}),
      ...(trail && trail.uncommitted === 0 ? { planPending: repoPlan(repoDirOf(left.key), left.leftAt - left.stretchMs - 10 * 60_000).flatMap((p) => p.pending) } : {}),
    });
    const mins = Math.round(left.stretchMs / 60_000);
    if (!r) { if (WORK_ACTIVITIES.has(left.activity) && mins >= 20) console.log(`[待办·残留] 离开了「${left.detail}」（做了 ${mins} 分钟），没找到停在半路的证据，不记`); return; }
    if (openTodos().some((t) => t.origin === "residue" && sameThing(t.what, left.detail))) { markTripResidue(left.key); return; }
    const id = addTodo({ what: r.what, origin: "residue", originNote: interrupterOf(now), confidence: r.confidence, discharge: "on_resume" });
    if (id) { markTripResidue(left.key); console.log(`[待办·残留] 电脑上：「${left.detail}」做了 ${mins} 分钟，离开时停在半路 → 记一条（#${id}）`); broadcastTodos(); }
  } catch (e) { console.warn("[待办·残留] 判电脑上那件事时出错（不记）：", e instanceof Error ? e.message : e); }
}
import { reflect } from "../state/reflect";
import { rhythm } from "../state/rhythm";
import { episodeTimeLabel, nowString } from "../timeText";
import { ROUNDUP_COOLDOWN_MS, askBrief, dueCheck, remindBrief, residueBrief, residueCheck, roundupBrief, roundupPick, sameThing } from "../todoLogic";
import { addTodo, closeTodo, markAsked, markReminded, openTodos, reopenedByOwner } from "../todos";
import { broadcastEventOffers, broadcastTodos } from "../ws/todoHandlers";
import { broadcast } from "../ws/hub";
import { privacyOn } from "../privacy";
import { readRoomPresence } from "../perception/roomPresence";
import { currentWhere, latestKnownPhoneFix } from "../whereNow";
import { hasKnownHomePlace, listSemanticPlaces, resolveSemanticPlace } from "../whereSemantic";
import { trailSince } from "../whereTrail";
import { getEnvironmentState, noteEnvActivityMode, noteHomePresence, noteInputActivity } from "../devices/envState";
import { callSmartHomeServiceDirect, pickMetaAmbientLightCandidate } from "../devices/smartHome";
import { getMetaStatePayload, runMetaAutonomyTick } from "../goals/metaAutonomy";
import { holdDeparture, progressFor } from "../goals/eventTracking";
import { ambientActivityBubble, ambientActivityVerdict, attendedBubble, attendedVerdict, ephemeralArrivalPingBubble, ephemeralArrivalPingVerdict, personCoPresenceBubble, personCoPresenceVerdict, placeArrivedBubble, placeArrivedVerdict, recordedClassVerdict, visualActivityBubble, visualActivityVerdict, type VisualPhotoEvidence } from "../goals/attended";
import { receiptDischargeBubble, serviceReceiptVerdict, type AmbientAudioEvidence, type NotifyEvidence } from "../goals/receiptDischarge";
import { listObserved, observedReady } from "../observed/store";
import { heardLinesIn } from "../phone/mic";
import { lastTaskChangeAt } from "../todos";
import { listSegments } from "../observed/segments";
import { peopleDb } from "../people";
import { floorNow } from "../devices/floorTrack";
import { CHAT_MODEL, dchat } from "../llm";
import { archiveMessage } from "../consoleActions";
import type { ChatBox } from "./boxes";
import { ATTENTION_FRESH_MS, FOCUS_BLOCK_AT, allowNow, attentionIdleOn, attentionNow, bubbleUrgentOnly, focusForRenderer, freshFocus, holdSpeechForFocus, sceneNow, speakShortOnly } from "../state/attentionNow";
import { ALLOW, MODE_LABEL, adjustFocus, noteActivity, workModeOf } from "../attention/interruption";
import { terminalAgentWorking, terminalProject, terminalRepoDir } from "../terminalProject";
import { RESUME_GAP_MS, repoTrail, resumeFor, resumeOn } from "../goals/resume";
import { docClause, docKind, docPathFor, docSessionEnd, docSessionStart, filePathOf, lastProgress, rememberDocPath } from "../goals/docProgress";
import { repoPlan } from "../goals/planDoc";
import { EDITING_TICKS, edited, editedDaysByKey, extOf, markTripResidue, prevEndOf, tripEnd, tripFile, tripTick, weakMinFor } from "../goals/fileTrips";
import { refreshSituation } from "../attention/situationRun";
import { fuseOwnerActivity, stepOwnerFocus } from "../perception/ownerFusion";
import { readObservations } from "../perception/observations";
import { FOLLOW_ACTIVITIES, GOAL_COOLDOWN, type LeftThing, goalDetailOf, goalCoolOk, goalTouch, isRealThing, lastGoalMentionAt, lastOfferAt, noteGoalTouched, noteSustainTick, ownerGoalsNow, pickOwnerGoalExits, setEditedDaysSource, takeLeft } from "../goals/ownerGoals";
import { takePossibleStuckCue } from "../envAwareness";
import { DOC_MIN_STRETCH_MS, WORK_ACTIVITIES, interrupterOf, offPcDoing, rememberRepoDir, repoDirOf, residueFromLeft, windowStillOpen } from "../goals/pcResidue";
import { FOLLOWUP_VALUE, MARGIN, type SpeakDecision, type Topic, TOPIC_LABEL, TOPIC_VALUE, checkinValue, decideSpeak, interruptCost, proactiveWorthOn, topicsFromAttention } from "../proactiveWorth";
import { NEED_TO_TALK, checkinFromNeed, needNow, petNeedOn, tickNeed, wantsToTalk } from "../drive/socialNeed";
import { enqueueDeferredExpression } from "../character/expressionQueue";
import { addGoalOffer, eventOfferById, eventOfferNow, markEventOfferSpoken, openEventOffers } from "../goals/eventOffers";
import { readPresence } from "../attention/signals";
import { formatUnifiedBriefForProactive, readUnifiedContext } from "../context/contextHub";
import { lastAnnoyedAt, noteProactiveSaid, tagNextProactive } from "../proactiveReactions";
import { OFFER_ANY_MS, type WorkOffer, draftOffer, workOfferOn } from "../goals/workOffer";
import { askState } from "../state/askState";
import { aboutOwnerTodo, curiousToRaise, curiousTopicOn, isHollowCuriousStatement, notePetGoalRaised, notePromiseAsked, petGoalMarks, petGoalsNow, promiseTask, promiseToRaise, recentTodoWhats, staleCuriousEpisode } from "../goals/petGoals";
import { NO_BURDEN_RULES } from "../proactiveTone";
import { getAppTimeZone } from "../timezone";

const TODO_MAX_GAP_MS = 20 * 60_000;
const SILENT_DISCHARGE_GAP_MS = 25_000;
let lastSilentDischargeAt = 0;

export function makeProactive(ctx: { socket: WebSocket; chat: ChatBox; queueUserText: (userText: string, speakerTag?: string, learnOwner?: boolean, gate?: Promise<boolean>, proactive?: boolean) => void; consolidate: (reason: string) => Promise<void>; maybeGenerateInnerMoment: () => Promise<void>; maybePushIdleVibe: () => void; proactiveSpeechPolicy: () => { enabled: boolean; intervalMin: number; maxMisses: number; }; prewarmForGlance: () => Promise<void>; glanceBeforeSpeaking: () => Promise<VisionResult | null>; persistProactiveRhythm: () => void; recentEnough: (e: { created_at: string; }) => boolean; ongoing: () => OngoingView | undefined; ENV_FACT_BOUNDARY: string; setPending: (p: Pending | null) => void; onFocusShift?: () => void }) {
  const { socket, chat, queueUserText, consolidate, maybeGenerateInnerMoment, maybePushIdleVibe, proactiveSpeechPolicy, prewarmForGlance, glanceBeforeSpeaking, persistProactiveRhythm, recentEnough, ongoing, ENV_FACT_BOUNDARY, setPending, onFocusShift } = ctx;

  const attentionShadow = createAttentionShadow();

  function sweepSilentTodoDischarges(now = Date.now()): boolean {
    if (now - lastSilentDischargeAt < SILENT_DISCHARGE_GAP_MS) return false;
    lastSilentDischargeAt = now;
    if (privacyOn()) return false;
    let touched = false;
    try {
      const todos = openTodos();
      if (!todos.length) return false;
      let recentStaysCache: ReturnType<typeof trailSince> | null = null;
      let recentRecSegsCache: ReturnType<typeof listSegments> | null = null;
      let knownNamesCache: string[] | null = null;
      let recentNotifiesCache: NotifyEvidence[] | null = null;
      let recentAudioCache: AmbientAudioEvidence[] | null = null;
      let recentChatEvidenceCache: { atMs: number; text: string }[] | null = null;
      let recentPhotosCache: VisualPhotoEvidence[] | null = null;
      const getRecentStays = () => (recentStaysCache ??= trailSince(now - 18 * 3600_000));
      const getRecentRecSegs = () => (recentRecSegsCache ??= listSegments(now - 18 * 3600_000, now + 1));
      const getKnownNames = () => (knownNamesCache ??= ((peopleDb()?.prepare("select label from people where is_owner = 0").all() ?? []) as { label: string }[]).map((r) => r.label));
      const getRecentPhotos = (): VisualPhotoEvidence[] => {
        if (recentPhotosCache) return recentPhotosCache;
        try {
          if (!observedReady()) return (recentPhotosCache = []);
          const cutoff = now - 18 * 3600_000;
          const phoneObs = listObserved({ channel: "phone", sinceMs: cutoff, limit: 80 })
            .filter((o) => o.fromMs >= cutoff && /^照片[：:]/.test(o.statement.trim()))
            .map((o) => ({ atMs: o.fromMs, statement: o.statement, source: "phone" as const }));
          const chatObs = listObserved({ channel: "chat", sinceMs: cutoff, limit: 160 })
            .filter((o) => o.fromMs >= cutoff && /^我（主人自己）\s*发了图片/.test(o.statement.trim()))
            .map((o) => ({ atMs: o.fromMs, statement: o.statement, source: "chat" as const }));
          recentPhotosCache = [...phoneObs, ...chatObs];
        } catch {
          recentPhotosCache = [];
        }
        return recentPhotosCache;
      };
      const getRecentNotifies = (): NotifyEvidence[] => {
        if (recentNotifiesCache) return recentNotifiesCache;
        try {
          const notifyCutoff = now - 18 * 3600_000;
          recentNotifiesCache = observedReady()
            ? listObserved({ channel: "notify", sinceMs: notifyCutoff, limit: 80 })
                .filter((o) => o.fromMs >= notifyCutoff)
                .map((o) => ({
                  atMs: o.fromMs,
                  sourceLabel: o.sourceLabel,
                  statement: o.statement,
                }))
            : [];
        } catch {
          recentNotifiesCache = [];
        }
        return recentNotifiesCache;
      };
      const getRecentChatEvidence = (): { atMs: number; text: string }[] => {
        if (recentChatEvidenceCache) return recentChatEvidenceCache;
        try {
          const chatCutoff = now - 18 * 3600_000;
          recentChatEvidenceCache = observedReady()
            ? listObserved({ channel: "chat", sinceMs: chatCutoff, limit: 160 })
                .filter((o) => o.fromMs >= chatCutoff && !o.localOnly)
                .map((o) => ({ atMs: o.fromMs, text: o.statement }))
            : [];
        } catch {
          recentChatEvidenceCache = [];
        }
        return recentChatEvidenceCache;
      };
      const getRecentAudio = (): AmbientAudioEvidence[] => {
        if (recentAudioCache) return recentAudioCache;
        try {
          recentAudioCache = heardLinesIn(now - 6 * 3600_000, now).map((p) => ({ atMs: p.atMs, text: p.text }));
        } catch {
          recentAudioCache = [];
        }
        return recentAudioCache;
      };
      for (const t of todos) {
        if (t.origin === "residue") continue;
        if (reopenedByOwner(t.id)) continue;
        const progress = progressFor(t, now);
        if (!progress?.conflict && !progress?.remote) {
          const att = attendedVerdict(t, now, sceneNow(now), floorNow(now)) ?? recordedClassVerdict(t, now, getRecentRecSegs());
          if (att) {
            closeTodo(t.id, "done", att.why); touched = true;
            console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${att.why}`);
            const text = attendedBubble(t.what);
            archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
            broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
            continue;
          }
          const fixNow = currentWhere(now) ?? latestKnownPhoneFix(now);
          const semanticPlaces = listSemanticPlaces(now, false);
          const placeAtt = placeArrivedVerdict(
            t,
            now,
            semanticPlaces,
            getRecentStays(),
            fixNow,
          );
          if (placeAtt) {
            closeTodo(t.id, "done", placeAtt.why); touched = true;
            console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${placeAtt.why}`);
            const text = placeArrivedBubble(t.what, placeAtt.placeLabel);
            archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
            broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
            continue;
          }
          const coAtt = personCoPresenceVerdict(
            t,
            now,
            getRecentRecSegs(),
            getRecentStays(),
            getKnownNames(),
            fixNow ? { ...fixNow, acc: fixNow.accuracyM } : null,
            semanticPlaces,
          );
          if (coAtt) {
            closeTodo(t.id, "done", coAtt.why); touched = true;
            console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${coAtt.why}`);
            const text = personCoPresenceBubble(t.what, coAtt.person, coAtt.spanMin, coAtt.meetupArrived);
            archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
            broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
            continue;
          }
          const visAtt = visualActivityVerdict(
            t,
            now,
            getRecentPhotos(),
            getRecentStays(),
            semanticPlaces,
            todos,
            fixNow ? { ...fixNow, acc: fixNow.accuracyM } : null,
          );
          if (visAtt) {
            closeTodo(t.id, "done", visAtt.why); touched = true;
            console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${visAtt.why}`);
            const text = visualActivityBubble(t.what, visAtt.awayPlace);
            archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
            broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
            continue;
          }
          const ambAtt = ambientActivityVerdict(
            t,
            now,
            getRecentRecSegs(),
            getRecentStays(),
            semanticPlaces,
            todos,
            fixNow ? { ...fixNow, acc: fixNow.accuracyM } : null,
          );
          if (ambAtt) {
            closeTodo(t.id, "done", ambAtt.why); touched = true;
            console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${ambAtt.why}`);
            const text = ambientActivityBubble(t.what, ambAtt.awayPlace, ambAtt.dwellMin);
            archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
            broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
            continue;
          }
          const pingAtt = ephemeralArrivalPingVerdict(
            t,
            now,
            semanticPlaces,
            getRecentStays(),
            fixNow ? { ...fixNow, acc: fixNow.accuracyM } : null,
          );
          if (pingAtt) {
            closeTodo(t.id, "done", pingAtt.why); touched = true;
            console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${pingAtt.why}`);
            const text = ephemeralArrivalPingBubble(t.what);
            archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
            broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
            continue;
          }
        }
        const recHit = serviceReceiptVerdict(
          {
            id: t.id,
            what: t.what,
            dueAt: t.dueAt,
            createdAt: t.createdAt,
            protectedUntil: lastTaskChangeAt(t.originNote),
          },
          now,
          getRecentNotifies(),
          getRecentAudio(),
          getRecentChatEvidence(),
        );
        if (recHit) {
          closeTodo(t.id, "done", recHit.why); touched = true;
          console.log(`[待办·自动销账] #${t.id}「${t.what.slice(0, 24)}」→ ${recHit.why}`);
          const text = receiptDischargeBubble(t.what, recHit.summary);
          archiveMessage("idle_thought", text, { meta: { source: "todo_auto_closed" } });
          broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
          continue;
        }
      }
    } catch (e) { console.error("[待办·自动销账] 检查出错（不影响别的）：", e); }
    if (touched) broadcastTodos();
    return touched;
  }

  function fireDueTodo(): boolean {
    let acted = false;
    let touched = false;
    try {
      const now = Date.now();
      for (const t of openTodos()) {
        if (t.origin === "residue") {
          const pc = goalDetailOf(ownerStateNow(now)) ?? "";
          const v = residueCheck(t, pc && (sameThing(pc, t.what) || (t.originNote ?? "").includes(pc)) ? pc : focus.currentFocus, now);
          if (v.act === "discharge") { closeTodo(t.id, "done", v.why); touched = true; continue; }
          if (v.act === "expire") { closeTodo(t.id, "dropped", v.why); touched = true; continue; }
          if (v.act !== "ask" || acted) continue;
          const offPc = envState.envIdleSec >= AWAY_IDLE_S ? offPcDoing(readObservations(now, { subject: "owner", kind: "activity" })) : "";
          if (offPc) { console.log(`[待办] #${t.id} ${v.why}，但他这会儿${offPc}、不在电脑前 → 等他回来`); continue; }
          const restNow = judgeRest(now - 30 * 60000, now);
          if (restNow.verdict === "rest") { console.log(`[待办] #${t.id} ${v.why}，但这会儿他在休息 → 不打扰`); continue; }
          markAsked(t.id); touched = true;
          rhythm.lastProactiveAt = now;
          rhythm.proactiveMisses++;
          persistProactiveRhythm();
          console.log(`[待办] #${t.id}「${t.what.slice(0, 24)}」${v.why} → 残留提醒（口气：${v.tone}）`);
          tagNextProactive("待办提醒");
          queueUserText(residueBrief(t, v.tone), undefined, false, undefined, true);
          acted = true;
          continue;
        }
        const sent = sentDoneFor(t.id);
        if (sent) {
          if (t.askedAt) { dropSentDone(t.id); }
          else if (!acted && !askState.pending) {
            const rest = judgeRest(now - 30 * 60000, now);
            if (rest.verdict === "rest") { console.log(`[待办] #${t.id} 像是办完了，但这会儿他在休息 → 不打扰`); continue; }
            markAsked(t.id); dropSentDone(t.id); touched = true;
            setPending({ kind: "todoDone", todoId: t.id, what: t.what, why: `他说办完了（看到他在「${sent.from}」发了「${sent.name}」${sent.local ? `，就是电脑里「${sent.local}」那份` : ""}）`, at: now });
            rhythm.lastProactiveAt = now;
            rhythm.proactiveMisses++;
            persistProactiveRhythm();
            console.log(`[待办] #${t.id}「${t.what.slice(0, 24)}」他发了「${sent.name}」→ 问一句是不是办完了`);
            tagNextProactive("待办提醒");
            queueUserText(sentDoneBrief(t.what, sent), undefined, false, undefined, true);
            acted = true;
            continue;
          }
        }
        const got = sent ? undefined : receivedFor(t.id);
        if (got && !acted && !askState.pending) {
          const rest = judgeRest(now - 30 * 60000, now);
          if (rest.verdict === "rest") { console.log(`[待办] #${t.id} 对方回了收到，但这会儿他在休息 → 不打扰`); continue; }
          markReceivedAsked(t.id, now); touched = true;
          setPending({ kind: "todoDone", todoId: t.id, what: t.what, why: `他说办完了（对方在「${got.from}」回了「${got.quote.slice(0, 30)}」）`, at: now, cause: "received" });
          rhythm.lastProactiveAt = now;
          rhythm.proactiveMisses++;
          persistProactiveRhythm();
          console.log(`[待办] #${t.id}「${t.what.slice(0, 24)}」对方回了收到 → 问一句是不是办完了`);
          tagNextProactive("待办提醒");
          queueUserText(receivedBrief(t.what, got), undefined, false, undefined, true);
          acted = true;
          continue;
        }
        const progress = progressFor(t, now);
        if (holdDeparture(t, now)) continue;
        const d = dueCheck(t, now);
        if (d.act === "expire") { closeTodo(t.id, "dropped", d.why); touched = true; continue; }
        if ((d.act !== "ask" && d.act !== "remind") || acted) continue;
        if (d.act === "remind" && phoneWillRemind(t.id, now)) continue;
        const rest = judgeRest(now - 30 * 60000, now);
        if (rest.verdict === "rest") { console.log(`[待办] #${t.id} ${d.why}，但这会儿他在休息 → 不打扰`); continue; }
        if (d.act === "remind") markReminded(t.id); else markAsked(t.id);
        touched = true;
        rhythm.lastProactiveAt = now;
        rhythm.proactiveMisses++;
        persistProactiveRhythm();
        const brief = d.act === "remind"
          ? remindBrief(t, d.tone, d.leftMin, routeNote(`todo:${t.id}`))
          : progress?.stage === "awaitingResult"
            ? `（「${t.what}」${progress.reason}。只提醒尚未完成的部分，不重复提醒参会或上课。）`
          : progress?.stage === "awaiting"
            ? `（「${t.what}」已到过附近，尚未确认完成。不要催出发，不要声称已参加，只轻声提示可以标记进度。）`
            : askBrief(t, d.tone);
        console.log(`[待办] #${t.id}「${t.what.slice(0, 24)}」${d.why} → ${d.act === "remind" ? "提前提醒" : "到点追问"}（口气：${d.tone}）`);
        tagNextProactive("待办提醒");
        queueUserText(brief, undefined, false, undefined, true);
        acted = true;
      }
    } catch (e) { console.error("[待办] 到期检查出错（不影响别的）：", e); }
    if (touched) broadcastTodos();
    return acted;
  }

  async function maybeRoundupTodos(): Promise<void> {
    const now = Date.now();
    if (now - rhythm.lastRoundupAt < ROUNDUP_COOLDOWN_MS) return;
    if (chat.replying || chat.audioPlaying) return;
    const owner = ownerStateNow(now);
    if (owner.basis === "said" && owner.freshness === "active") return;
    if (allowNow(now) ? bubbleUrgentOnly(now) : holdSpeechForFocus(now)) return;
    if (heardBusy(heardInput(now)) || meetingSoundingNow(now)) return;
    let picked: ReturnType<typeof openTodos>;
    try {
      const activeWork = runningWorkTasks().map((t) => t.input);
      picked = roundupPick(openTodos(), now, Date.parse, activeWork);
    } catch { return; }
    if (!picked.length) return;
    rhythm.lastRoundupAt = now;
    persistProactiveRhythm();
    try {
      const r = await dchat({
        model: CHAT_MODEL, temperature: 0.7, max_tokens: 90,
        messages: [{ role: "system", content: roundupBrief(picked, now) }],
      });
      const text = (r.choices?.[0]?.message?.content ?? "").trim().replace(/^["「『(（]+|["」』)）]+$/g, "").trim();
      const meaningfulChars = (text.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length;
      if (!text || text.length < 6 || text.length > 60 || meaningfulChars < 4) return;
      for (const t of picked) markAsked(t.id);
      broadcastTodos();
      console.log(`[待办·汇总] 闲着，把 ${picked.length} 条没时间点的凑一块儿飘了个气泡：${text}`);
      archiveMessage("idle_thought", text, { meta: { source: "todo_roundup", count: picked.length } });
      broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
    } catch (e) { console.error("[待办·汇总] 生成失败（不影响别的）：", e); }
  }

  function weightyPool() {
    return weightyEpisodes(10).filter((e) => e.importance >= 4 && !["neutral", "calm", "curious", ""].includes(e.emotion));
  }

  function gatherTopics(now: number, gapMs: number): Topic[] {
    const out: Topic[] = [];
    const hv = heardInput();
    if (endedMeeting(hv) && !heardMentioned(hv.since)) {
      out.push({ kind: "meeting", value: TOPIC_VALUE.meeting, note: `会后问一句（${hv.label}）` });
    }
    const hasRunningWork = runningWorkTasks().length > 0;
    const casualLeisure = envState.envCategory === "打游戏" || envState.envCategory === "看视频" || envState.envCategory === "聊天";
    const allowGoalOffer = workOfferOn() && !askState.pending && !hasRunningWork && !casualLeisure && !(envState.envIdleSec >= 10 * 60);
    try {
      const exits = pickOwnerGoalExits(ownerGoalsNow(openTodos(), now), now, {
        allowOffer: allowGoalOffer,
        touchOf: goalTouch,
        lastAnyMentionAt: lastGoalMentionAt(),
        lastAnyOfferAt: lastOfferAt(),
        offerAnyGapMs: OFFER_ANY_MS,
      });
      if (exits.mention) {
        out.push({ kind: "goal", value: TOPIC_VALUE.goal, note: exits.mention.goal.statement, goalId: exits.mention.goal.id });
      }
      if (exits.offer) {
        out.push({ kind: "offer", value: TOPIC_VALUE.offer, note: `提议帮忙：${exits.offer.goal.statement}`, goalId: exits.offer.goal.id });
      }
    } catch {  }
    if (!hasRunningWork) {
      try {
        const p = promiseToRaise(petGoalsNow(now), petGoalMarks().raised, now);
        if (p) out.push({ kind: "promise", value: TOPIC_VALUE.promise, note: `答应过的「${p.statement}」`, goalId: p.id });
      } catch {  }
    }
    if (!askState.pending && !(envState.envIdleSec >= 10 * 60)) {
      try {
        const e = eventOfferNow(now);
        if (e && goalCoolOk(goalTouch(e.id), "offer", now)) out.push({ kind: "offer", value: TOPIC_VALUE.offer, note: `提议帮忙：${e.ask}`, goalId: e.id });
      } catch {  }
    }
    if (curiousTopicOn()) {
      try {
        const c = curiousToRaise(petGoalsNow(now), petGoalMarks().raised, now);
        if (c) out.push({ kind: "inner", value: TOPIC_VALUE.inner, note: `好奇的「${c.statement.slice(0, 30)}」`, goalId: c.id });
      } catch {  }
    }
    const todoWhats = recentTodoWhats(now);
    if (selfEpisodesSince(rhythm.lastInnerSharedAt, 3).filter((e) => !staleCuriousEpisode(e, now) && !aboutOwnerTodo(e.content, todoWhats)).some(recentEnough)) out.push({ kind: "inner", value: TOPIC_VALUE.inner, note: "它独处时冒的念头" });
    try {
      const cue = watchCareCues(now).find((c) => now - (watchCareAt.get(c.kind) ?? 0) >= c.cooldownMs);
      if (cue) {
        out.push({ kind: "care", value: TOPIC_VALUE.care, note: cue.note, goalId: cue.kind });
      }
    } catch {  }
    try {
      const stuck = takePossibleStuckCue(now);
      if (stuck) {
        out.push({ kind: "care", value: TOPIC_VALUE.care, note: `轻提示：${stuck.topicHint}，可以轻声问一句要不要歇会儿或帮忙查查`, goalId: "browser_stuck" });
      }
    } catch {  }
    if (now - lastCallbackAt >= CALLBACK_GAP_MS && weightyPool().length) out.push({ kind: "callback", value: TOPIC_VALUE.callback, note: "一件有分量的旧事" });
    for (const attTopic of topicsFromAttention({
      winnerSource: attentionNow.winnerSource,
      winnerLabel: attentionNow.label,
      winnerScore: attentionNow.winnerScore,
      topObligations: attentionNow.topObligations,
    })) {
      if (!out.some((x) => x.goalId && x.goalId === attTopic.goalId)) out.push(attTopic);
    }
    out.push({ kind: "checkin", value: petNeedOn() ? checkinFromNeed(needNow(now)) : checkinValue(now - rhythm.lastUserAt, gapMs), note: "没什么事，只是想他了" });
    return out;
  }

  function startProactiveTimer(): void {
    if (chat.proactiveTimer) return;
    chat.proactiveTimer = setInterval(() => {
      if (chat.clientRole !== "pet" || clients.petSocket !== socket) return;
      if (chat.replying || chat.audioPlaying) return;
    if (!reflect.reflecting && soulAgeDays() >= 1.5) { consolidate("内心放太久·定期清理时效"); return; }
    maybeGenerateInnerMoment();
    maybePushIdleVibe();
    void maybeRoundupTodos();
    tickAwake();
    try {
      const g = ongoing();
      const ownerNowForShadow = ownerStateNow(Date.now());
      const sustainDetail = goalDetailOf(ownerNowForShadow);
      const awayFromPc = ownerNowForShadow.basis === "probed" && envState.envIdleSec >= AWAY_IDLE_S && !FOLLOW_ACTIVITIES.has(ownerNowForShadow.activity ?? "");
      const switchedIn = noteSustainTick({ activity: ownerNowForShadow.activity, detail: awayFromPc ? undefined : sustainDetail }, 0.5);
      const keysTotal = envState.envKeysTotal;
      const keysDelta = keysTotal === null ? null : keysTotal - (lastKeysTotal ?? keysTotal);
      lastKeysTotal = keysTotal;
      const act = ownerNowForShadow.activity ?? "";
      if (resumeOn() && !awayFromPc && WORK_ACTIVITIES.has(act) && isRealThing(sustainDetail)) {
        const key = `${act}：${sustainDetail}`;
        const prevEnd = prevEndOf(key);
        if (tripTick(key, keysDelta)) console.log(`[分几趟] 回到「${sustainDetail}」接着改了${prevEnd ? `（上一趟 ${new Date(prevEnd).toLocaleString("zh-CN", { hour12: false, timeZone: getAppTimeZone() })} 停下）` : ""} → 这天算改过，进目标表`);
      }
      if (switchedIn) {
        const now = Date.now();
        const dir = terminalProject(now) === switchedIn.detail ? terminalRepoDir(now) : "";
        if (dir) rememberRepoDir(switchedIn.key, dir);
        const sw = switchedIn;
        const todos = openTodos().filter((t) => !(dir && t.origin === "residue" && sameThing(t.what, sw.detail)));
        const say = (doc = ""): void => {
          const line = bubbleUrgentOnly(Date.now()) ? "" : resumeFor(sw, todos, dir, Date.now(), doc);
          if (!line) return;
          console.log(`[接着办] ${line}`);
          archiveMessage("idle_thought", line, { meta: { source: "resume" } });
          broadcast({ type: "idle_thought", payload: { text: line, emotion: "neutral" } });
        };
        if (resumeOn() && extOf(sw.detail) && WORK_ACTIVITIES.has(sw.activity)) {
          void filePathOf(sw.detail).then(async (p) => {
            const unsaved = p ? await tripFile(sw.key, p) : "";
            const isDoc = !!p && !!docKind(p);
            say([isDoc ? docClause(lastProgress(p), Date.now()) : "", unsaved].filter(Boolean).join("；"));
            if (!isDoc) return;
            rememberDocPath(sw.key, p);
            await docSessionStart(p, sw.gapMs === null || sw.gapMs >= RESUME_GAP_MS);
          }).catch((e) => console.warn("[改到哪了] 读文件时出错（这次不看）：", e instanceof Error ? e.message : e));
        } else say();
      }
      const offPc = awayFromPc ? offPcDoing(readObservations(Date.now(), { subject: "owner", kind: "activity" })) : "";
      for (const left of takeLeft(Date.now())) void recordPcResidue(left, { away: awayFromPc, activity: ownerNowForShadow.activity, detail: sustainDetail, offPc });
      const attNowMs = Date.now();
      const unifiedSnap = readUnifiedContext(attNowMs, { includeTimeline: false, includeObserved: false });
      const urgentTodosForAtt = openTodos(30)
        .filter((t) => t.dueAt && Number.isFinite(Date.parse(t.dueAt)))
        .map((t) => ({ id: t.id, what: t.what, dueMs: Date.parse(t.dueAt) }))
        .filter((t) => t.dueMs - attNowMs <= 2 * 3_600_000 && t.dueMs - attNowMs >= -6 * 3_600_000);
      const pendingOffersForAtt = openEventOffers(attNowMs).slice(0, 4).map((o) => ({
        id: o.id, label: o.ask.slice(0, 40), atMs: o.at, source: o.from,
      }));
      attentionShadow.tick(attNowMs, {
        lastOwnerSpokeAt: rhythm.lastOwnerSpokeAt,
        pendingFollowUp: rhythm.pendingFollowUp,
        ownerState: ownerNowForShadow,
        envCategory: envState.envCategory,
        envFresh: envState.envUpdatedAt > 0 && attNowMs - envState.envUpdatedAt < 2 * 60000,
        ongoing: g ? { id: g.id, label: g.label, urgency: g.urgency, status: g.status, updatedAt: g.updatedAt } : null,
        goals: ownerGoalsNow(openTodos()),
        petGoals: petGoalsNow(),
        urgentTodos: urgentTodosForAtt,
        pendingOffers: pendingOffersForAtt,
        ambient: unifiedSnap.privacyOn ? undefined : {
          scene: unifiedSnap.present.snapshot.scene?.scene ?? null,
          wherePlace: unifiedSnap.present.snapshot.where?.place || "",
          phoneApp: unifiedSnap.present.phoneApp || "",
          watchActivity: unifiedSnap.present.snapshot.health?.activityState || "",
          atMs: attNowMs,
        },
      });
      const before = freshFocus() ?? 0;
      const tickAt = Date.now();
      const prevFocus = attentionNow.at && tickAt - attentionNow.at <= ATTENTION_FRESH_MS ? attentionNow.ownerFocus : 0;
      const fused = fuseOwnerActivity(readObservations(tickAt), tickAt);
      const dom = fused.activities[0]?.activity ?? "";
      const led = noteActivity(dom, tickAt);
      const envFreshNow = envState.envUpdatedAt > 0 && tickAt - envState.envUpdatedAt < 2 * 60_000;
      const idleSecNow = envFreshNow ? envState.envIdleSec : null;
      const stableMs = Math.max(led.stableMs, dom && dom === envState.envCategory && envState.envSince ? tickAt - envState.envSince : 0);
      const adjusted = fused.known ? { ...fused, focusInstant: adjustFocus(fused.focusInstant, { activity: dom, stableMs, switches: led.switches, idleSec: idleSecNow }) } : fused;
      attentionNow.ownerFocus = stepOwnerFocus(prevFocus, adjusted);
      const prevMode = attentionNow.mode;
      attentionNow.mode = fused.known ? workModeOf(dom, attentionNow.ownerFocus, idleSecNow, dom === "敲命令行" && terminalAgentWorking(tickAt)) : "";
      refreshSituation(tickAt, dom, fused.known && !!dom);
      maybeRefreshOwnerDayState(tickAt);
      if (attentionNow.mode && attentionNow.mode !== prevMode) {
        const a = ALLOW[attentionNow.mode];
        const say = { no: "不出声", short: "只说短句", yes: "可以出声" }[a.speak];
        const act = { no: "不做小动作", light: "小动作轻一点", yes: "小动作照常" }[a.idleAct];
        console.log(`[注意力] 他在：${MODE_LABEL[attentionNow.mode]}（${dom || "说不出是哪类"}｜专注 ${attentionNow.ownerFocus.toFixed(2)}｜持续 ${Math.round(stableMs / 60_000)} 分钟｜10 分钟内切了 ${led.switches} 次｜${idleSecNow === null ? "键鼠不知道" : `键鼠 ${idleSecNow} 秒没动`}）→ ${say}、气泡${a.bubble === "urgent" ? "只放要紧的" : "照常"}、${act}`);
      }
      const attSum = attentionShadow.peekSummary();
      const inc = attSum.incumbent;
      attentionNow.depth = inc?.depth ?? 0;
      attentionNow.signature = inc?.signature ?? "";
      attentionNow.label = inc ? (inc.target.label ?? inc.target.id ?? "") : (attSum.winner?.target.label ?? "");
      attentionNow.winnerSource = attSum.winner?.source ?? "";
      attentionNow.winnerScore = attSum.winner?.finalScore ?? 0;
      attentionNow.topObligations = attSum.topObligations;
      attentionNow.presence = attSum.presence.presence;
      attentionNow.presenceWhy = attSum.presence.why;
      attentionNow.at = tickAt;
      if (attentionIdleOn() && (before >= FOCUS_BLOCK_AT) !== (attentionNow.ownerFocus >= FOCUS_BLOCK_AT)) {
        const share = fused.activities.slice(0, 2).map((a) => `${a.activity || "说不出是哪类"} ${Math.round(a.p * 100)}%`).join(" · ");
        console.log(`[注意力] 主人${attentionNow.ownerFocus >= FOCUS_BLOCK_AT ? "专注起来了" : "放松下来了"}（专注 ${before.toFixed(2)} → ${attentionNow.ownerFocus.toFixed(2)}｜${share || "不知道在做什么"}）→ 待机小动作${attentionNow.ownerFocus >= FOCUS_BLOCK_AT ? "停" : "恢复"}`);
        onFocusShift?.();
      }
    } catch (e) { console.error("[注意力·影子] 跑挂了（不影响别的）：", e); }
    broadcast({ type: "energy", payload: { value: getEnergy() } });
    broadcast({ type: "owner_focus", payload: { focus: focusForRenderer() } });
    {
      const metaNow = Date.now();
      const envFreshMeta = envState.envUpdatedAt > 0 && metaNow - envState.envUpdatedAt < 2 * 60_000;
      const idleSecMeta = envFreshMeta ? envState.envIdleSec : 999;
      const roomMeta = readRoomPresence(metaNow);
      const whereFix = currentWhere(metaNow);
      if (whereFix?.place || (whereFix && Number.isFinite(whereFix.lat) && Number.isFinite(whereFix.lon))) {
        const semPlace = resolveSemanticPlace(whereFix, metaNow);
        const phoneOnPcLan = livePhoneSessions().some((sess) => !sess.closed && sess.via === "lan" && sess.deviceKind !== "watch");
        if (phoneOnPcLan) {
          noteHomePresence("at_home", semPlace?.label || whereFix.place || "电脑局域网", metaNow);
        } else if (semPlace?.category === "home") {
          noteHomePresence("at_home", semPlace.label, metaNow);
        } else if (semPlace) {
          noteHomePresence("away", semPlace.label, metaNow);
        } else if (whereFix.place) {
          const isHomeLike = /(?:家|宿舍|寝室|卧室|住处|公寓|租房)/.test(whereFix.place);
          if (isHomeLike || hasKnownHomePlace(metaNow)) {
            noteHomePresence(isHomeLike ? "at_home" : "away", whereFix.place, metaNow);
          }
        }
      }
      const REMOTE_APP_RE = /(?:todesk|sunlogin|oray|向日葵|parsec|rustdesk|anydesk|teamviewer|mstsc|moonlight|远程桌面|向日葵远程)/i;
      const openWinText = `${envState.envLastApp || ""} ${envState.envTitle || ""} ${(envState.envOpenWindows || []).map((w) => `${w.app} ${w.title}`).join(" ")}`;
      const remoteAppActive = REMOTE_APP_RE.test(openWinText);
      noteInputActivity(idleSecMeta < 120, remoteAppActive, metaNow);
      const modeNow = attentionNow.mode;
      const inMeetingOrClass = modeNow === "meeting" || meetingSoundingNow(metaNow) || heardBusy(heardInput(metaNow)) || /上课|开会/.test(envState.envCategory || "");
      const inGameOrFocus = modeNow === "deepWork" || modeNow === "game" || /游戏|写代码|敲命令行/.test(envState.envCategory || "");
      const envSnapBefore = getEnvironmentState(metaNow);
      const pu = phoneUsageNow();
      const phoneActiveNow = pu.at > 0 && metaNow - pu.at <= SCREEN_FRESH_MS && pu.screenOn;
      const isSleeping = judgeRest(metaNow - 30 * 60_000, metaNow).verdict === "rest"
        || isLikelySleepingNow(metaNow, {
          pcInputActive: idleSecMeta < 180,
          phoneScreenOn: phoneActiveNow,
          seatState: envSnapBefore.seat.verifiedPhysical ? envSnapBefore.seat.state : "unknown",
        });
      noteEnvActivityMode(
        isSleeping ? "sleep"
          : inMeetingOrClass ? "meeting"
            : modeNow === "game" ? "game"
              : inGameOrFocus ? "focus"
                : idleSecMeta < 300 ? "relax" : "idle",
        metaNow,
      );
      const envSnap = getEnvironmentState(metaNow);
      void runMetaAutonomyTick({
        safety: {
          privacyOn: privacyOn(),
          othersPresent: roomMeta.othersPresent || envSnap.seat.state === "other",
          inMeetingOrClass,
          inGameOrFocus,
          isSleeping,
          petReplying: chat.replying,
          ownerSeated: (envSnap.seat.verifiedPhysical && envSnap.seat.state === "owner") || (!envSnap.seat.remoteSuspected && idleSecMeta < 300),
          atHome: envSnap.home.state === "unknown" ? undefined : envSnap.home.state === "at_home",
          now: metaNow,
        },
        sendDesktopCommand: (cmd) => broadcast({ type: "desktop_command", payload: cmd }),
        sendSilentNotice: (text, emotion = "playful") => {
          archiveMessage("idle_thought", text, { meta: { source: "meta_autonomy" } });
          broadcast({ type: "idle_thought", payload: { text, emotion } });
        },
        pickAmbientLight: (envSnap.seat.verifiedPhysical && envSnap.seat.state === "owner")
          ? () => pickMetaAmbientLightCandidate(metaNow)
          : undefined,
        callLightService: (entityId, params) => callSmartHomeServiceDirect("light", "turn_on", { entity_id: entityId, ...params }, metaNow),
      }).then((res) => {
        if (res.acted) broadcast({ type: "meta_state", payload: getMetaStatePayload() });
      }).catch(() => {});
    }
    broadcast({ type: "relationship", payload: { days: daysKnown(), familiarity: familiarity() } });
    const proactivePolicy = proactiveSpeechPolicy();
    const proactiveGap = proactivePolicy.intervalMin * 60000;
    const need = petNeedOn() ? tickNeed(Date.now(), getEnergy(), proactiveGap) : 0;
    const speechOff = !proactivePolicy.enabled;
    const missedOut = speechOff || rhythm.proactiveMisses >= proactivePolicy.maxMisses;
    if (!missedOut && shouldPrewarm({ now: Date.now(), lastUserAt: rhythm.lastUserAt, lastProactiveAt: rhythm.lastProactiveAt, gapMs: proactiveGap, lastPrewarmAt: rhythm.lastVisionPrewarmAt })) {
      rhythm.lastVisionPrewarmAt = Date.now();
      void prewarmForGlance();
    }
    sweepSilentTodoDischarges();
    const heardNow = heardInput();
    if ((heardNow && heardBusy(heardNow)) || meetingSoundingNow()) {
      const since = heardNow?.since ?? 1;
      if (loggedBusySince !== since) { loggedBusySince = since; console.log(`[主动] 听出来主人${heardNow?.label ?? "在开会 / 在通话（刚开始）"}，先不出声`); }
      return;
    }
    if (Date.now() - rhythm.lastProactiveAt >= Math.min(proactiveGap, TODO_MAX_GAP_MS) && fireDueTodo()) return;
    if (missedOut) return;
    if (holdSpeechForFocus()) {
      if (!loggedFocusHold) { loggedFocusHold = true; console.log(`[主动] 主人正专注（专注 ${attentionNow.ownerFocus.toFixed(2)}），先不找他说话（到点的待办照常）`); }
      return;
    }
    loggedFocusHold = false;

    {
      const hv = heardInput();
      if (rhythm.pendingFollowUp && endedMeeting(hv) && !heardMentioned(hv.since)) {
        console.log(`[追问] 「${rhythm.pendingFollowUp.line.slice(0, 20)}」没回，是因为他在开会 → 作废，让位给会后那句`);
        rhythm.pendingFollowUp = null;
      }
    }
    const pf = rhythm.pendingFollowUp;
    if (pf && Date.now() >= pf.dueAt && Date.now() - rhythm.lastProactiveAt >= proactiveGap) {
      rhythm.pendingFollowUp = null;
      if (rhythm.lastUserAt <= pf.askedAt) {
        if (proactiveWorthOn()) {
          const nowF = Date.now();
          const cost = interruptCost({ focus: freshFocus(nowF) ?? 0, lastAnnoyedAt: lastAnnoyedAt(), misses: rhythm.proactiveMisses, now: nowF });
          if (FOLLOWUP_VALUE - cost < MARGIN) {
            console.log(`[追问] 「${pf.line.slice(0, 20)}」没回，但他这会儿顾不上（打扰代价 ${cost.toFixed(2)}）→ 不追了`);
            return;
          }
        }
        const waitedMin = Math.max(1, Math.round((Date.now() - pf.askedAt) / 60000));
        const rest = judgeRest(pf.askedAt, Date.now());
        if (rest.verdict === "rest") {
          console.log(`[追问] 「${pf.line.slice(0, 20)}」没等到回答，但这段时间他在休息 → 不打扰`);
        } else {
          rhythm.lastProactiveAt = Date.now();
          rhythm.lastUserAt = Date.now();
          rhythm.proactiveMisses++;
          persistProactiveRhythm();
          console.log(`[追问] 「${pf.line.slice(0, 20)}」等了 ${waitedMin} 分钟没回应 → 交给模型自己决定`);
          tagNextProactive("追问");
          queueUserText(
            `（你刚才对用户说的是：「${pf.line}」，他一直没回你，已经过去约 ${waitedMin} 分钟。`
            + `这是【他的状态】不是催你追问——你可以接着自己往下说、换件事、或者干脆体谅地不提这茬。`
            + `【只说一句话、25字以内】，别复读刚才那句，别质问他为什么不回。）`,
            undefined, false, undefined, true,
          );
          return;
        }
      } else {
        console.log(`[追问] 「${pf.line.slice(0, 20)}」期间主人已经说过话了 → 作废`);
      }
    }
    if (petNeedOn()) {
      if (!wantsToTalk(need, Date.now(), rhythm.lastOwnerSpokeAt, proactiveGap)) {
        if (need >= NEED_TO_TALK && !loggedNeedQuiet) { loggedNeedQuiet = true; console.log(`[想说话的劲] ${need.toFixed(2)}，挺想找他，但他刚说完话没多久 → 先不抢话`); }
        return;
      }
      loggedNeedQuiet = false;
    } else if (Date.now() - rhythm.lastUserAt < proactiveGap) return;
    if (Date.now() - rhythm.lastProactiveAt < proactiveGap) return;
    {
      const hv = heardInput();
      if (endedMeeting(hv) && !heardMentioned(hv.since)
        && (!screenrecPointsBetween(hv.since, hv.updatedAt).ready || !offerFor(hv.since)) && Date.now() - hv.updatedAt < 6 * 60_000) return;
    }
    const presenceBeforeSpeak = readPresence(Date.now());
    if (presenceBeforeSpeak.presence === "idle") return;
    let worth: SpeakDecision | null = null;
    if (proactiveWorthOn()) {
      const nowW = Date.now();
      worth = decideSpeak(gatherTopics(nowW, proactiveGap), interruptCost({ focus: freshFocus(nowW) ?? 0, lastAnnoyedAt: lastAnnoyedAt(), misses: rhythm.proactiveMisses, now: nowW }));
      if (!worth.speak) {
        const kind = worth.topic?.kind ?? "";
        if (loggedWorth.kind !== kind || Math.abs(loggedWorth.cost - worth.cost) >= 0.1) { loggedWorth = { kind, cost: worth.cost }; console.log(`[主动·值不值] ${worth.why}`); }
        if (worth.topic && worth.cost >= 0.45 && (kind === "inner" || kind === "care" || kind === "goal")) {
          enqueueDeferredExpression({
            kind: kind === "care" ? "care" : kind === "goal" ? "curious" : "inner_share",
            text: worth.topic.note || "刚想到一件小事想跟你说",
            emotion: kind === "care" ? "sad" : kind === "goal" ? "curious" : "happy",
            suppressedBy: "正专心忙着",
            degradedTo: "motion_only",
            now: nowW,
          });
        }
        return;
      }
      loggedWorth = { kind: "", cost: -1 };
    }
    if (chat.proactiveLooking) return;
    chat.proactiveLooking = true;
    void (async () => {
    let seen: VisionResult | null = null;
    let offer: WorkOffer | null = null;
    const offerGoal = worth?.topic?.kind === "offer" ? ownerGoalsNow(openTodos()).find((x) => x.id === worth!.topic!.goalId) : undefined;
    const offerEvent = worth?.topic?.kind === "offer" && !offerGoal && worth.topic.goalId ? eventOfferById(worth.topic.goalId) : null;
    if (offerEvent) offer = { ask: offerEvent.ask, task: offerEvent.task };
    try {
      seen = await glanceBeforeSpeaking();
      if (offerGoal) { noteGoalTouched(offerGoal.id, "offered"); noteGoalTouched(offerGoal.id, "mentioned"); offer = await draftOffer(offerGoal, ownerStateNow().label); }
    } finally { chat.proactiveLooking = false; }
    if (offerGoal && !offer) { console.log(`[提议] 想不出能帮上「${offerGoal.statement}」的、又安全的小事 → 这次不开口，下一轮换别的话题`); return; }
    if (chat.clientRole !== "pet" || clients.petSocket !== socket || chat.replying || chat.audioPlaying) return;
    if (Date.now() - rhythm.lastProactiveAt < proactiveGap) return;
    if (petNeedOn() ? !wantsToTalk(needNow(), Date.now(), rhythm.lastOwnerSpokeAt, proactiveGap) : Date.now() - rhythm.lastUserAt < proactiveGap) return;
    const silentMin = Math.max(1, Math.round((Date.now() - rhythm.lastUserAt) / 60000));
    const rest = judgeRest(rhythm.lastUserAt, Date.now());
    const presenceAtSpeak = readPresence(Date.now());
    rhythm.lastProactiveAt = Date.now();
    rhythm.lastUserAt = Date.now();
    if (presenceAtSpeak.presence === "active") {
      rhythm.proactiveMisses++;
      nudgeMood(-0.04);
    }
    persistProactiveRhythm();
    broadcast({ type: "mood", payload: { value: getMood() } });
    if (offer && (offerGoal || offerEvent)) {
      const gid = offerGoal?.id ?? offerEvent!.id;
      setPending({ kind: "workOffer", ask: offer.ask, task: offer.task, goalId: gid, at: Date.now() });
      if (offerEvent) { markEventOfferSpoken(offerEvent.id); noteGoalTouched(offerEvent.id, "offered"); }
      if (offerGoal) { addGoalOffer({ id: gid, from: `你最近在做的：${offerGoal.statement}`, why: "", at: Date.now(), ask: offer.ask, task: offer.task }); broadcastEventOffers(); }
      console.log(offerGoal ? `[提议] 为「${offerGoal.statement}」提议：${offer.ask}（点头后做：${offer.task}）` : `[提议] 从「${offerEvent!.from}」想到的：${offer.ask}（点头后做：${offer.task}）`);
      tagNextProactive(TOPIC_LABEL.offer);
      noteProactiveSaid(offer.ask, { activity: ownerStateNow().activity ?? "", focus: attentionNow.ownerFocus });
      rhythm.lastProactiveLine = offer.ask.slice(0, 40);
      rhythm.lastProactiveContext = { at: Date.now(), kind: "offer", topic: `${offer.ask}（对应任务：${offer.task.slice(0, 60)}）`, spoken: offer.ask.slice(0, 120) };
      persistProactiveRhythm();
      clients.petSpeak?.(offer.ask);
      return;
    }
    if (worth?.topic?.kind === "promise" && worth.topic.goalId && !askState.pending && runningWorkTasks().length === 0) {
      const p = petGoalsNow().find((x) => x.id === worth.topic!.goalId);
      if (p && p.promiseKind !== "ask") {
        const task = promiseTask(p.statement);
        const ask = `之前答应你的「${task}」我还没弄，要现在弄吗？`;
        notePetGoalRaised(p.id);
        setPending({ kind: "workOffer", ask, task, goalId: p.id, at: Date.now() });
        console.log(`[主动·答应过的] ${ask}（点头后做：${task}）`);
        tagNextProactive(TOPIC_LABEL.promise);
        noteProactiveSaid(ask, { activity: ownerStateNow().activity ?? "", focus: attentionNow.ownerFocus });
        rhythm.lastProactiveLine = ask.slice(0, 40);
        rhythm.lastProactiveContext = { at: Date.now(), kind: "promise", topic: `之前答应的「${task}」`, spoken: ask.slice(0, 120) };
        persistProactiveRhythm();
        clients.petSpeak?.(ask);
        return;
      }
    }
    const recentInter = listEpisodes(20).filter((e) => e.kind === "互动" && !e.speaker).filter(recentEnough).slice(0, 5).map((e) => `【${episodeTimeLabel(e)}】${e.content}`).join("；") || "（没什么近事）";
    const topicNow = worth?.topic ?? null;
    const curiousTopic = topicNow?.kind === "inner" && topicNow.goalId?.startsWith("curious:") ? topicNow : null;
    const recentInnerEps = curiousTopic ? [] : selfEpisodesSince(rhythm.lastInnerSharedAt, 3).filter(recentEnough)
      .filter((e) => !staleCuriousEpisode(e) && !isHollowCuriousStatement(e.content) && !aboutOwnerTodo(e.content, recentTodoWhats()) && !(curiousTopicOn() && topicNow && topicNow.kind !== "inner" && e.emotion === "curious"));
    const recentInner = recentInnerEps.map((e) => "· " + e.content).join("\n");
    if (recentInnerEps.length) { rhythm.lastInnerSharedAt = Date.now(); persistProactiveRhythm(); }
    const weighty = weightyPool();
    const topic = worth?.topic ?? null;
    const callback = (!topic || topic.kind === "callback") && weighty.length ? weighty[Math.floor(Math.random() * weighty.length)] : null;
    if (topic?.kind === "callback" && callback) lastCallbackAt = Date.now();
    let goalLine = "";
    let proactiveSeedDetail = "";
    if (topic?.kind === "goal" && topic.goalId) {
      const g = ownerGoalsNow(openTodos()).find((x) => x.id === topic.goalId);
      if (g) {
        noteGoalTouched(g.id, "mentioned");
        proactiveSeedDetail = `他在忙的事：${g.statement}`;
        goalLine = `\n【他这阵子在使劲的事】${g.statement}（你凭什么这么觉得：${g.evidence}）。这次就从这件事开口：关心一句进展、或者给他鼓鼓劲。`
          + "⚠ 你不知道他具体做到哪了，别装知道、别编进度；别报天数分钟数；这是你自己感觉到的，别提「系统」「记录」「目标表」。";
      }
    }
    if (topic?.kind === "promise" && topic.goalId) {
      const p = petGoalsNow().find((x) => x.id === topic.goalId);
      if (p?.promiseKind === "ask") {
        notePromiseAsked(p.id);
        proactiveSeedDetail = `问过他还没答的：${p.question}`;
        goalLine += `\n【你问过他、他还没答的一个问题】「${p.question}」（那会儿在说的事：${p.evidence}）。这次就从这儿开口：把这个问题直接、自然地再问一句，问清楚就行。`
          + "⚠ 这是你要问他的话，不是你欠他的活：别说「答应过你」「还没弄」，别问「要不要现在弄」；也别自己替他把答案猜出来。";
      } else if (p) {
        notePetGoalRaised(p.id);
        proactiveSeedDetail = `之前答应他的事：${p.statement}`;
        goalLine += `\n【你欠着他的一件事】你之前答应过他「${p.statement}」，**还没兑现**。这次就从这件事开口：问问他还要不要、或者说说你打算什么时候弄。`
          + "⚠ 绝不说已经办好了；你现在就能动手的，也只问一句「要不要现在弄」，别自己先说「这就去」。";
      }
    }
    if (curiousTopic?.goalId) {
      const c = petGoalsNow().find((x) => x.id === curiousTopic.goalId);
      if (c) {
        notePetGoalRaised(c.id);
        proactiveSeedDetail = `你好奇的事：${c.statement}`;
        const d = Math.floor((Date.now() - c.at) / 86_400_000);
        goalLine += `\n【你自己好奇的一件事】「${c.statement}」（你${d <= 0 ? "今天" : d === 1 ? "昨天" : `${d} 天前`}独处时冒出来的）。这次就聊这件：把具体好奇的点直接说出来问他一句，或者说说你自己怎么想的。`
          + "⚠ 这是你自己的念头，不是他说过的事；你不知道答案就别装知道、别编他的情况；【严禁吊胃口/卖关子】绝不要说「你猜我翻着啥了」「我刚发现个有意思的东西」却不直接说清楚具体是什么。";
      }
    }
    let careLine = "";
    if (topic?.kind === "care") {
      const nowC = Date.now();
      const cues = watchCareCues(nowC);
      const cue = (topic.goalId ? cues.find((c) => c.kind === topic.goalId) : undefined)
        ?? cues.find((c) => nowC - (watchCareAt.get(c.kind) ?? 0) >= c.cooldownMs);
      if (cue) {
        watchCareAt.set(cue.kind, nowC);
        proactiveSeedDetail = `手表体征关心：${cue.note}`;
        careLine = `\n【真实信号·手表体征关心】${cue.prompt}这次就围绕这一点轻柔关心一句。`;
      }
    }
    if (!proactiveSeedDetail) {
      if (callback) proactiveSeedDetail = `想起的旧事：${callback.content.slice(0, 80)}`;
      else if (recentInnerEps.length) proactiveSeedDetail = `独处时的念头：${recentInnerEps[0].content.slice(0, 80)}`;
    }
    const PICK: Partial<Record<Topic["kind"], string>> = { checkin: "①", inner: "②", callback: "④" };
    const pickLine = topic && PICK[topic.kind] ? `\n【这次就用${PICK[topic.kind]}那种】别的几种这次先不用。` : "";
    if (topic) {
      tagNextProactive(TOPIC_LABEL[topic.kind]);
      console.log(`[主动·值不值] ${worth!.why}`);
    }
    let envLine = "";
    let envActive = false;
    const envFresh = envState.envUpdatedAt > 0 && Date.now() - envState.envUpdatedAt < 2 * 60000;
    if (envFresh && envState.envIdleSec >= 10 * 60) {
      envLine = `\n【真实信号】用户已经约 ${Math.round(envState.envIdleSec / 60)} 分钟没碰键盘鼠标了，很可能【离开座位、暂时不在电脑前】——别当成他在专心做事。【别脑补现实情景·要紧】你根本不知道他去干嘛了（回家/吃饭/睡了/出门 全是瞎猜，你是数字生命也看不到现实），【绝不可】编造他在现实里的场景；就温和地留一句不需要他回的话（"先忙你的，我在这儿"那种），别说"回来记得理我""等你回我"这类要他回应的话。`;
    } else if (envFresh && envState.envCategory) {
      const busyMin = Math.max(1, Math.round((Date.now() - envState.envSince) / 60000));
      envActive = envState.envIdleSec < 90;
      envLine = activeSceneLine({ category: envState.envCategory, title: envState.envTitle, busyMin, active: envActive, seen, boundary: ENV_FACT_BOUNDARY });
    }
    const stLine = screenTimeContextLine();
    const raLine = recentActivityContextLine();
    const recentActLine = raLine
      ? `\n【真实信号·他近期在电脑上】${raLine}。只当心里有数：别问出跟这相反的话（刚打完几小时游戏就别问「刚忙完工作？」），也别报时长、别像查岗。`
      : "";
    const shortLine = speakShortOnly() ? "\n【他这会儿在终端等东西跑】只说一句很短的（15 字以内），别问要他想半天才能答的问题。" : "";
    let heardLine = "";
    const hv = heardInput();
    if (endedMeeting(hv) && !heardMentioned(hv.since)) {
      const got = screenrecPointsBetween(hv.since, hv.updatedAt);
      markHeardMentioned(hv.since);
      const offer = offerFor(hv.since);
      const mine = offer && offer.state === "pending" ? offer.items.filter((it) => it.why !== "everyone").length : 0;
      if (mine > 0 && offer) setPending({ kind: "meetingOffer", offerId: offer.id, count: mine, at: Date.now() });
      heardLine = `\n【真实信号·刚才】从用户电脑里的声音听出来，他${hv.label}。`
        + (got.points.length ? `会上整理出来的要点（机器听写后总结的，可能听错）：${got.points.slice(0, 4).join("；")}。` : "")
        + (mine > 0
          ? `会上有 ${mine} 处跟他有关（叫到他的、他自己答应的），原话已经列在控制台待办页。这次开口就问这一句（越短越好）：「会上有 ${mine} 件像是你的事，要我都记进待办吗？」`
            + "别念原话、别列清单、别自己先说「记好了」—— 他说好，系统才会真记。"
          : "这次就从这件事开口：问问会开得怎么样。只说一句，别背要点清单，别编会上没有的事；"
            + "【别说要帮他记待办、记下来、记一笔】——这场会里没找到叫他的话，你没东西可记。");
      console.log(`[主动] 会后问一句：${hv.label}（要点 ${got.points.length} 条）`);
    }
    const screenLine = stLine ? `\n【真实信号·今天的屏幕时间】${stLine}。可以当背景关心他（如"今天写了好久代码了，眼睛还行吗"），但别报精确数字、别像在念报表记账。` : "";
    const nowHealth = Date.now();
    const hvWatch = healthSummaryView(nowHealth);
    const watchMovingNow = hvWatch.configured && hvWatch.onWrist === true && hvWatch.charging !== true
      && (hvWatch.activityState === "active" || hvWatch.activityState === "light")
      && hvWatch.at > 0 && nowHealth - hvWatch.at <= WATCH_LIVE_FRESH_MS;
    const watchBg = careLine ? "" : healthContextLine(nowHealth);
    const watchLine = (envFresh && envState.envIdleSec >= 10 * 60 && watchMovingNow
      ? "\n【真实信号·手表】手表显示用户正戴着表活动，人清醒着没睡着——绝对别猜他睡着了。"
      : "")
      + (watchBg ? `\n【真实信号·手表体征背景】${watchBg}（只当心里有数，绝不报精确数字、绝不拿常规健康标准说用户心率高、绝不下医疗诊断）。` : "");
    const dayGuard = ownerDayProactiveGuard(nowHealth);
    const dayStateLine = dayGuard ? `\n${dayGuard}` : "";
    const unifiedBrief = (() => {
      try { return formatUnifiedBriefForProactive(readUnifiedContext(nowHealth, { includeTimeline: false, includeObserved: false })); } catch { return ""; }
    })();
    const unifiedLine = unifiedBrief
      ? `\n【真实信号·统一此刻与日程背景（只作心里有数，绝不报精确数字或显得在监控）】\n${unifiedBrief}`
      : "";
    console.log(`[主动] 环境状态：${envFresh ? (envState.envCategory || `认不出(空闲${Math.round(envState.envIdleSec / 60)}分)`) : "无新鲜信号(>2分钟没收到/没开)"}${envLine ? " → 已注入开口" : " → 未注入(认不出且没离座→不瞎编)"}`);
    console.log(`[主动] 静默 ${silentMin} 分钟，它想开口找主人（未回应 ${rhythm.proactiveMisses}/${proactivePolicy.maxMisses}）｜那段沉默：${restWords(rest)}${callback ? `｜可回忆：${callback.content}` : ""}`);
    rhythm.pendingProactiveTopic = { kind: topic?.kind ?? "general", detail: proactiveSeedDetail };
    queueUserText(
      `（${silenceOpener({ silentMin, envActive, rest })}你现在是【重新开口】——不是接着刚才那句往下补充，别顺着上一轮的话题续写。从下面几种方式里挑【一种】最自然的，【只说一句话、25字以内、只围绕一件事】(顶多两件，别一口气罗列好几件)，像熟人忽然随口搭话，别提"系统/指令"这种词，【严禁用括号写动作描写、严禁提「赛博空间/数据流/电子梦」】：${envLine}${shortLine}${heardLine}${goalLine}${careLine}${watchLine}${dayStateLine}${unifiedLine}${recentActLine}${screenLine}
${envActive
  ? `① 他正在忙他自己的事（见上面真实信号）——轻轻关心他一句（像朋友路过说一声"喝口水""肩膀松一松"那种，说完他不回也完全没关系）；只有你对他手上这件事真有一句有用或有意思的话，才提这件事。【绝对别猜他睡着了/走开了/不在，他明明就在、刚还动着键鼠】；`
  : `① 轻轻关心他一句，或说句你此刻真心想说的话，说完他不回也完全没关系；别猜他为什么不说话，别用客服或查岗腔；`}
② 分享你刚才独处时冒出的具体念头（见下面"你刚才在想的"），直接把具体内容自然说出来，别卖关子、也别套固定开场白；
③ 偶尔也可以问问最近某件【他生活里的事】后来怎么样（那场会、那次出门、身体好点没）——只问他的经历和感受，不问他的差事办没办（买东西/交表/数据/作业这类有待办提醒管，你别追）；别每次都用这招。${callback ? `
④ 突然【想起】你俩之间一件【有分量、有情绪】的旧事，用【追忆的口吻】暖暖提一句（"欸…还记得那会儿…""突然想起那次…"）——只在真应景、能让人心头一暖时才用，别为提而提、别炫耀记性。
　那件旧事：${callback.content}${callback.self_gist ? `（当时你：${callback.self_gist}）` : ""}
　⏱【双时间戳·必看】${episodeTimeLabel(callback)}；而【现在是 ${nowString()}】——中间已经隔了这么久。所以：你是在【回忆过去】，必须用【过去式 + 回忆语气】说（"那时候…""还记得…"），把那件事当时的情绪也带出来（开心就笑着提、不舍就软软地提）。
　【绝不可】把它当成【现在正在发生】：旧事里若带"今天/明天/准备…/回家/在路上"，那都是【当时】的说法、早过去了，【别顺着脑补现在的场景】（旧事说"明天回家"，就【绝不能】现编"你是不是在收拾行李"——那是把陈年旧事错当眼前事）。` : ""}
${NO_BURDEN_RULES}
【务必短】就一句、一件事，别长篇大论、别罗列；别编记忆里没有的时间——下面每条事前面标了它真正发生在哪天，按那个说，拿不准就别提"今天/明天"。${rhythm.lastProactiveLine ? `
【别重复】你上次主动开口说的是：「${rhythm.lastProactiveLine}」——这次【换件事、换种说法】，别再说这句、也别绕回同一个话题。` : ""}
你俩最近一起经历的事：${recentInter}${recentInner ? `\n你刚才独处时在想的：\n${recentInner}` : ""}${pickLine}）`,
      undefined, false, undefined, true,
    );
    })();
    }, 30000);
  }

  return { startProactiveTimer };
}
