import fs from "node:fs";
import path from "node:path";
import { onAmbientPrivacyChanged } from "../cameraAmbient";
import { phonePrivacyChanged } from "../phone/index";
import { clearPendingIf } from "../state/askState";
import { WebSocket } from "ws";
import { answerAsk } from "../dshAsk";
import { archiveMessage, loreView, onToolFeedback, resolveMcpInput } from "../consoleActions";
import { candidateView, toolRunViews } from "../consoleViews";
import { applyEnvCategory, cachedClass, classifyActivity, envClassCache, isSystemShell, llmClassifyApp, updateBrowserStuckCue } from "../envAwareness";
import { noteForegroundForMiniProgram } from "../wechat/miniProgramWatch";
import { nameOf } from "../givenFile";
import { addFact, listEpisodes, listFacts, loadConvo, personaConversationKey, removeEpisode, removeFact, saveConvo, usageByDay, usageByModuleToday, usageMonthCostCny, usageTodayCostCny, usageTotal } from "../memory";
import { RESTORE_WINDOW_MS } from "./convo";
import { budgetBlockedCount, budgetLevelOf, getBudgetGuardConfig, saveBudgetGuardConfig } from "../budgetGuard";
import { getContentGateStats } from "../judge/contentGate";
import { appDayKey } from "../timezone";
import { embedFact } from "../memoryVec";
import { activePersonaId, setActivePersonaCard } from "../persona";
import { envAllowed, notePrivacyReported, privacyOn, setPrivacy } from "../privacy";
import { screenTimeIngest } from "../screentime";
import { clients } from "../state/clients";
import { envState } from "../state/envState";
import { screenWatch } from "../state/screenWatch";
import { clearVisionContext } from "../vision";
import { DSH_SKILL_ID, lastLine, listWorkSkills, listWorkTasks, startWorkTask, startWorkTaskQueued, taskFolderOf } from "../work";
import { removeLore, setToolFeedback } from "../worklog";
import { broadcast, broadcastEpisodes, broadcastMemory, type ClientMsg, send } from "../ws/hub";
import type { WorkTask } from "../../shared/protocol";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import type { Pending } from "../state/askTypes";
import type { ChatBox, ThreadBox, VoiceBox } from "./boxes";
import type { makeChat } from "./chat";
import type { makeUpkeep } from "./upkeep";
import { answeredEventOffer, eventOfferById } from "../goals/eventOffers";
import { DRY_RUN_FLAG, noteDecision, offerDryRun, offerOrigin, resolveWorkOfferReply } from "../ownerDecisions";
import { noteGoalTouched } from "../goals/ownerGoals";
import { captureCorrectionSample } from "../review/feedbackCapture";
import { broadcastEventOffers } from "../ws/todoHandlers";
import { localModelStatus, privateViaCloudSetting } from "../localModel";
import { SOURCES_DIR_NAME, agentInstruction, createTaskFolder } from "../appTasks/folder";
import { addToIndex, stageCardMaterials } from "../appTasks/fromOffer";
import { markTodoTask, todoTaskInput, todoTaskOf } from "../appTasks/todoTasks";
import { projectBriefFor } from "../appTasks/projectAuto";
import { mailProgress } from "../google/progress";
import { closeTodo, listTodos, openTodos } from "../todos";
import { broadcastOffers, broadcastTodos } from "../ws/todoHandlers";
import { answerOffer, reviewOfferFor } from "../screenrec/offers";
import { sweepOpenDuplicates } from "../todoMerge";
import { todoEcho } from "../state/todoEcho";
import { noteReceivedAnswer } from "../tickets/received";
import { closePetGoal } from "../goals/petGoals";
import { appendLog, continueInstruction } from "../appTasks/asks";
import { DSH_AGENT_ID, pickAgent } from "../appTasks/agents";
import { formatCooldownUntil, resolveDeliverAgent } from "../appTasks/fallback";
import { cardsUsable, clearCardNew, ensureCardMaterials, eventCardById, eventCardForTodo, eventCardWithSource, markCardTask, matterOf } from "../observed/eventCards";
import { courseNamesOf } from "../observed/materials";
import { deliverLoreNotes } from "../lore";
import { findReadyFiles, looksDone } from "../readyFiles";
import { timetable } from "../schedule/store";
import { deliverAgentId, eventTodoBundle, eventTodoById, eventTodoRaw, eventTodoSources, markEventTodoTask } from "../observed/eventTodos";
import { quickTask, nodText } from "../goals/workOffer";
import { outputDir } from "../filePolicy";
import { todosView } from "../ws/eventHandlers";

export function formatPendingButtonText(pend: Pending, ok: boolean): string {
  const clean = (s: string) => s.replace(/[？?吗呢]+$/g, "").trim().slice(0, 60);
  if (pend.kind === "todoDone") {
    const what = clean(pend.what);
    return ok
      ? (what ? `好，把「${what}」这条待办划掉` : "好，划掉这条待办")
      : (what ? `不用，「${what}」还没办完` : "不用，还没办完");
  }
  const rawTarget = pend.kind === "workOffer"
    ? (pend.doneChecked ? pend.task : (pend.ask || pend.task))
    : pend.kind === "skill" ? pend.skill.name
    : pend.kind === "agentHub" ? pend.task
    : pend.kind === "meetingOffer" ? "记进待办那几条"
    : pend.kind === "dshPermit" ? pend.what
    : pend.kind === "cameraLook" ? pend.goal
    : "";
  const cleanTarget = clean(rawTarget);
  return ok
    ? (cleanTarget ? `好，继续「${cleanTarget}」` : "好")
    : (cleanTarget ? `不用了，「${cleanTarget}」这件事算了` : "算了");
}

export function makeConsoleMsgs(ctx: { socket: WebSocket; voice: VoiceBox; chat: ChatBox; thread: ThreadBox; queueUserText: ReturnType<typeof makeChat>["queueUserText"]; scrubSummaryOnDelete: ReturnType<typeof makeUpkeep>["scrubSummaryOnDelete"]; buildSystemPrompt: (name: string) => string; PRICE_IN_PER_M: number; PRICE_OUT_PER_M: number; startWorkRuntimeProjection: (task: WorkTask, runtime: ConversationRuntime, nowMs?: number) => void; currentPending: () => Pending | null; setPending: (p: Pending | null) => void }) {
  const { socket, voice, chat, thread, queueUserText, scrubSummaryOnDelete, buildSystemPrompt, PRICE_IN_PER_M, PRICE_OUT_PER_M, startWorkRuntimeProjection, currentPending, setPending } = ctx;

  async function onEnrollStart(msg: ClientMsg<"enroll_start">) {
    voice.enrolling = true;
    voice.audioBuf = [];
    return;
  }
  async function onSetOwnerOnly(msg: ClientMsg<"set_owner_only">) {
    voice.ownerOnly = msg.payload.on;
    console.log("[声纹] 只听我：", voice.ownerOnly ? "开" : "关");
    return;
  }

  async function onSetPrivacy(msg: ClientMsg<"set_privacy">) {
    const on = msg.payload.on === true;
    notePrivacyReported();
    if (on === privacyOn()) return;
    setPrivacy(on);
    console.log("[隐私] 隐私模式：", on ? "开（不看屏幕、不察觉窗口）" : "关");
    if (privateViaCloudSetting()) {
      console.log(`[隐私] 「隐私相关的也走云端」${on ? "被隐私模式压住，暂不生效" : "恢复生效"}`);
      void localModelStatus().then((st) => broadcast({ type: "local_model", payload: st })).catch(() => {  });
    }
    return;
  }

  async function onEnvActivity(msg: ClientMsg<"env_activity">) {
    if (!envAllowed()) return;
    const app = msg.payload.app || "", title = msg.payload.title || "";
    envState.envIdleSec = Math.max(0, Math.round(msg.payload.idleSec || 0));
    if (typeof msg.payload.keys === "number") envState.envKeysTotal = (envState.envKeysTotal ?? 0) + Math.max(0, Math.round(msg.payload.keys));
    envState.envTitle = title.slice(0, 50);
    envState.envUpdatedAt = Date.now();
    const isDeskOrSelfWin = /partita\s*desk|partita副屏/i.test(title) || /^partita(\.exe)?$/i.test(app);
    const isShellOverlay = /^(?:explorer|shellexperiencehost|searchhost|startmenuexperiencehost|lockapp)(\.exe)?$/i.test(app);
    envState.envFullscreen = msg.payload.fullscreen === true && !!title && !isDeskOrSelfWin && !isShellOverlay;
    const appKey = app.toLowerCase();
    envState.envLastApp = appKey;
    let cat = classifyActivity(app, title);
    if (!cat && app && !isSystemShell(app)) {
      const c = cachedClass(envClassCache[appKey], Date.now());
      if (c.cat) cat = c.cat;
      else if (c.ask) void llmClassifyApp(appKey, app, title);
    }
    const rawKey = `${app}||${title}`;
    if (rawKey !== envState.envLastRaw) {
      envState.envLastRaw = rawKey;
      console.log(`[环境·原始] 焦点窗口进程=${app || "(空)"} ｜ 标题=「${title.slice(0, 40) || "(空)"}」 ｜ 空闲${envState.envIdleSec}s → 归类:${cat || (app ? "认不出(已交大脑判)" : "认不出")}`);
    }
    applyEnvCategory(cat);
    if (cat && cat === envState.envCategory) envState.envStableTitle = envState.envTitle;
    screenTimeIngest(app, title, cat || "", envState.envIdleSec);
    updateBrowserStuckCue(app, title, envState.envIdleSec, envState.envUpdatedAt);
    noteForegroundForMiniProgram(app, title, envState.envUpdatedAt);
    return;
  }

  async function onSetName(msg: ClientMsg<"set_name">) {
    const name = (msg.payload.name || "").trim() || "Partita";
    chat.currentName = name;
    thread.conversationRuntime.history[0] = { role: "system", content: buildSystemPrompt(name) };
    console.log("[大脑] 名字已设为：", name);
    return;
  }

  async function onUserMessage(msg: ClientMsg<"user_message">) {
    const img = msg.payload.image, file = msg.payload.file, sticker = msg.payload.sticker;
    const givenName = img ? (img.label || "一张图") : file ? (file.name || nameOf(file.path)) : "";
    const stickerNote = sticker?.file ? `（发了表情包${sticker.meaning ? `：${sticker.meaning}` : ""}）` : "";
    const attached = givenName ? `（还递了${img ? "一张图" : "个文件"}：${givenName}）` : stickerNote;
    console.log(`[大脑] 收到用户消息：${msg.payload.text}${attached}`);
    const said = msg.payload.text || (givenName ? `（把「${givenName}」递给你看）` : (sticker?.file ? `（发了个表情包：${sticker.meaning || "表情"}）` : ""));
    queueUserText(
      said,
      undefined,
      true,
      undefined,
      false,
      img ? { image: img } : file ? { file } : sticker?.file ? { sticker } : {},
    );
    return;
  }
  async function onDeleteMemory(msg: ClientMsg<"delete_memory">) {
    const gone = listFacts().find((f) => f.id === msg.payload.id);
    removeFact(msg.payload.id);
    console.log("[记忆] 记忆本删除 #", msg.payload.id);
    if (gone) scrubSummaryOnDelete(gone.content, "画像删除");
    broadcastMemory();
    return;
  }
  async function onAddMemory(msg: ClientMsg<"add_memory">) {
    const f = addFact(msg.payload.content, msg.payload.category || "其他");
    if (f) { embedFact(f); chat.lastAddedFactId = f.id; console.log("[记忆] 记忆本新增", f.content); }
    broadcastMemory();
    return;
  }
  async function onDeleteEpisode(msg: ClientMsg<"delete_episode">) {
    const gone = listEpisodes(500).find((e) => e.id === msg.payload.id);
    removeEpisode(msg.payload.id);
    console.log("[记忆] 事件视图删除 #", msg.payload.id);
    if (gone) scrubSummaryOnDelete(gone.content, "事件删除");
    broadcastEpisodes();
    return;
  }
  async function onSetActivePersonaCard(msg: ClientMsg<"set_active_persona_card">) {
    const prevPersonaId = activePersonaId();
    const rt = thread.conversationRuntime;
    try {
      const prevTurns = rt.history.slice(1)
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
      saveConvo(prevTurns, rt.memSummary, personaConversationKey(rt.conversationId, prevPersonaId));
    } catch (e: any) {
      console.warn("[人格] 切换前存盘旧对话线失败（忽略）：", e?.message ?? e);
    }

    const res = setActivePersonaCard(msg.payload.id);
    if (res.activeId !== prevPersonaId) {
      const nextKey = personaConversationKey(rt.conversationId, res.activeId);
      const freshSys = { role: "system" as const, content: buildSystemPrompt(chat.currentName) };
      let nextHistory: { role: "system" | "user" | "assistant"; content: string }[] = [freshSys];
      let nextSummary = "";
      try {
        const saved = loadConvo(nextKey);
        if (saved && saved.ageMs < RESTORE_WINDOW_MS && (saved.turns.length || saved.summary)) {
          for (const turn of saved.turns) nextHistory.push({ role: turn.role, content: turn.content });
          nextSummary = saved.summary;
          console.log(`[人格] 续上「${res.activeId}」独立对话线：${saved.turns.length} 句原话 + 摘要 ${nextSummary.length} 字`);
        } else {
          console.log(`[人格] 开启「${res.activeId}」全新独立对话线`);
        }
      } catch (e: any) {
        console.warn("[人格] 读取目标人格对话线失败（开新一段）：", e?.message ?? e);
      }
      rt.history.splice(0, rt.history.length, ...nextHistory);
      rt.memSummary = nextSummary;
      voice.recentTurns = [];
    }
    broadcast({ type: "persona_cards", payload: res });
    const card = res.cards.find((c) => c.id === res.activeId);
    if (card?.avatarUrl) {
      broadcast({ type: "apply_avatar", payload: { url: card.avatarUrl } });
      console.log(`[人格] 卡片绑定形象→桌宠换装：${card.avatarUrl}`);
    }
    const greeting = card && card.id !== "default" ? (card.greeting || "").trim() : "";
    if (greeting && clients.petSpeak) {
      clients.petSpeak(greeting);
      archiveMessage("assistant", greeting, { meta: { source: "persona_greeting", card: card!.name }, personaId: res.activeId });
    } else {
      broadcast({ type: "system", payload: { text: "🎭 人格换好了，已切到对应独立对话线" } });
    }
    return;
  }
  function buildUsagePayload() {
    const cfg = getBudgetGuardConfig();
    const todayCostCny = usageTodayCostCny();
    const monthCostCny = usageMonthCostCny();
    const today = appDayKey();
    return {
      days: usageByDay(30),
      total: usageTotal(),
      priceInPerM: PRICE_IN_PER_M,
      priceOutPerM: PRICE_OUT_PER_M,
      byModule: usageByModuleToday(today, 20),
      budget: {
        ...cfg,
        todayCostCny,
        monthCostCny,
        level: budgetLevelOf(todayCostCny, cfg, monthCostCny),
        blockedToday: budgetBlockedCount(today),
      },
      gateStats: getContentGateStats(),
    };
  }
  async function onGetUsage(_msg: ClientMsg<"get_usage">) {
    send(socket, { type: "usage_stats", payload: buildUsagePayload() });
    return;
  }
  async function onSetBudgetGuard(msg: ClientMsg<"set_budget_guard">) {
    saveBudgetGuardConfig(msg.payload || {});
    broadcast({ type: "usage_stats", payload: buildUsagePayload() });
    return;
  }
  async function onRunWorkSkill(msg: ClientMsg<"run_work_skill">) {
    const skill = listWorkSkills().find((s) => s.id === msg.payload.id);
    if (skill) {
      const task = startWorkTask(skill, msg.payload.input || "", "manual");
      startWorkRuntimeProjection(task, thread.conversationRuntime);
    }
    return;
  }
  async function onSetToolFeedback(msg: ClientMsg<"set_tool_feedback">) {
    const fb = msg.payload?.feedback;
    if (fb === "" || fb === "good" || fb === "bad") {
      setToolFeedback(Number(msg.payload?.id), fb);
      void onToolFeedback(Number(msg.payload?.id), fb).then(() => {
        send(socket, { type: "tool_runs", payload: { runs: toolRunViews() } });
      });
    }
    return;
  }
  async function onMcpResolve(msg: ClientMsg<"mcp_resolve">) {
    void (async () => {
      const r = await resolveMcpInput(msg.payload?.input ?? "");
      send(socket, {
        type: "mcp_resolved",
        payload: { input: msg.payload?.input ?? "", note: r.note, candidates: r.candidates.map(candidateView) },
      });
    })();
    return;
  }
  async function onAnswerPending(msg: ClientMsg<"answer_pending">) {
    const alreadyDone = msg.payload?.alreadyDone === true;
    const ok = alreadyDone || msg.payload?.ok === true;
    const pend = currentPending();
    if (!pend) { console.log("[授权] 主人点了，可这会儿没有等着的事了"); return; }
    const guide = String(msg.payload?.guide ?? "").trim().slice(0, 500);
    if (ok && !alreadyDone && guide && pend.kind === "workOffer") pend.guide = guide;
    setPending(null);
    console.log(`[授权] 主人直接点了「${alreadyDone ? "我已做完" : ok ? "允许" : "不用了"}」→ 不再判，照办`);
    if (pend.kind === "dshPermit" && answerAsk(pend.askId, ok ? "allow" : "reject")) {
      console.log(`[dsh闸门] 主人${ok ? "放行" : "没放行"}（点的）：${pend.what}`);
      const ack = ok ? "好嘞" : "好，那就不动它";
      if (clients.petSpeak) clients.petSpeak(ack); else broadcast({ type: "system", payload: { text: ack } });
      return;
    }
    const quietFeedback = (text: string, source = "todo_echo") => {
      archiveMessage("idle_thought", text, { meta: { source } });
      broadcast({ type: "idle_thought", payload: { text, emotion: "neutral" } });
    };
    if (pend.kind === "meetingOffer") {
      const offerIds = [pend.offerId, ...(pend.more ?? [])];
      if (!ok) {
        for (const id of offerIds) answerOffer(id, [], "console");
        broadcastOffers();
        broadcastEventOffers();
        quietFeedback("好的，这几条先不记");
        return;
      }
      const all = offerIds.map((id) => reviewOfferFor(id)).filter((o): o is NonNullable<typeof o> => !!o && o.state === "pending");
      if (!all.length) {
        broadcastOffers();
        quietFeedback("这几条刚才已经处理过了");
        return;
      }
      const ids: number[] = [], titles: string[] = [];
      for (const o of all) {
        const mineItems = o.items.map((it, i) => ({ it, i })).filter((x) => x.it.why !== "everyone");
        const got = answerOffer(o.id, mineItems.map((x) => ({ i: x.i })), "console");
        ids.push(...got);
        if (got.length) titles.push(...mineItems.map((x) => x.it.title));
      }
      broadcastTodos();
      broadcastOffers();
      broadcastEventOffers();
      if (ids.length) {
        void sweepOpenDuplicates().then((n) => { if (n > 0) broadcastTodos(); }).catch(() => {});
        const where = pend.more?.length ? "微信里那几个聊天" : pend.source ? `「${pend.source}」` : "会上";
        todoEcho.last = { at: Date.now(), said: `${where}的待办确认`, outcome: "recorded", what: titles.join("；") };
        const preview = titles.length === 1 ? `已记进待办：${titles[0].slice(0, 32)}` : `已记进待办 ${ids.length} 件：${titles.map((x, i) => `${i + 1}. ${x.slice(0, 22)}`).join("；")}`;
        quietFeedback(preview);
      } else {
        quietFeedback("这条没能记进待办，可以去控制台待办页手动勾一下");
      }
      return;
    }
    if (pend.kind === "todoDone") {
      const { todoId, what, why, cause } = pend;
      const short = what.slice(0, 28);
      if (!ok) {
        if (cause === "received") noteReceivedAnswer(todoId, "no");
        quietFeedback(`好，「${short}」先留着`);
        return;
      }
      if (cause === "received") noteReceivedAnswer(todoId, "yes");
      if (!openTodos(200).some((t) => t.id === todoId)) {
        quietFeedback(`「${short}」已经在待办里划掉了`);
        return;
      }
      closeTodo(todoId, "done", why);
      broadcastTodos();
      quietFeedback(`已划掉待办：${short}`);
      return;
    }
    if (pend.kind === "workOffer" && alreadyDone) {
      const o = eventOfferById(pend.goalId);
      const res = resolveWorkOfferReply({ ok: true, alreadyDone: true });
      noteDecision({
        kind: "work_offer",
        via: "console",
        choice: res.choice,
        ask: pend.ask,
        task: pend.task,
        origin: offerOrigin(pend.goalId),
        from: o?.from,
        why: o?.why,
        offeredAt: new Date(o?.at ?? pend.at).toISOString(),
        id: pend.goalId,
        quote: res.quote,
        dryRun: true,
      });
      if (answeredEventOffer(pend.goalId)) broadcastEventOffers();
      if (pend.goalId.startsWith("promise:")) closePetGoal(pend.goalId, "done");
      else if (!pend.goalId.startsWith("route:")) noteGoalTouched(pend.goalId, "offered");
      console.log(`[提议] 主人点了「我已做完」（只记对账、不跑活）：${pend.task}`);
      quietFeedback("好，记下你已经做完啦", "offer_already_done");
      return;
    }
    if (pend.kind === "workOffer" && !ok) {
      const o = eventOfferById(pend.goalId);
      noteDecision({
        kind: "work_offer",
        via: "console",
        choice: "no",
        ask: pend.ask,
        task: pend.task,
        origin: offerOrigin(pend.goalId),
        from: o?.from,
        why: o?.why,
        offeredAt: new Date(o?.at ?? pend.at).toISOString(),
        id: pend.goalId,
      });
      if (answeredEventOffer(pend.goalId)) broadcastEventOffers();
      if (pend.goalId.startsWith("promise:")) closePetGoal(pend.goalId, "dropped");
      else if (!pend.goalId.startsWith("route:")) noteGoalTouched(pend.goalId, "declined");
      quietFeedback("好，这件事先不用了", "offer_decline");
      return;
    }
    const spoken = formatPendingButtonText(pend, ok);
    queueUserText(spoken, undefined, false, undefined, false, { forcedWork: { do: ok ? "yes" : "no" }, forcedPending: pend });
    return;
  }
  async function onAnswerEventOffer(msg: ClientMsg<"answer_event_offer">) {
    const o = eventOfferById(String(msg.payload?.id ?? ""));
    if (!o) return;
    if (clearPendingIf((p) => p.kind === "workOffer" && p.goalId === o.id)) console.log("[提议] 控制台答了，桌宠上等着点头的那张卡收起来");
    answeredEventOffer(o.id);
    const res = resolveWorkOfferReply(msg.payload, offerDryRun());
    noteDecision({
      kind: "work_offer",
      via: "console",
      choice: res.choice,
      ask: o.ask,
      task: o.task,
      origin: offerOrigin(o.id),
      from: o.from,
      why: o.why,
      offeredAt: new Date(o.at).toISOString(),
      id: o.id,
      ...(res.quote ? { quote: res.quote } : {}),
      ...(res.dryRun ? { dryRun: true as const } : {}),
    });
    if (res.mode === "already_done") {
      console.log(`[提议] 主人在控制台点了「我已做完」（只记对账、不跑活）：${o.task}`);
      noteGoalTouched(o.id, "offered");
    } else if (res.mode === "dry_run") {
      console.log(`[提议] 只记不办（${DRY_RUN_FLAG} 开着）：主人点了「去办」，只记账、没交给 dsh：${o.task}`);
    } else if (res.mode === "run") {
      console.log(`[提议] 主人在控制台点了「去办」：${o.task}`);
      queueUserText(nodText(o.ask), undefined, false, undefined, false, {
        forcedWork: { do: "yes" },
        beforeRun: () => setPending({ kind: "workOffer", ask: o.ask, task: o.task, goalId: o.id, at: Date.now(), byConsole: true, ...(String(msg.payload?.guide ?? "").trim() ? { guide: String(msg.payload.guide).trim().slice(0, 500) } : {}) }),
      });
    } else {
      console.log(`[提议] 主人在控制台点了「不用」：${o.ask}`);
      noteGoalTouched(o.id, "declined");
      captureCorrectionSample({
        kind: "work_offer_declined",
        text: o.ask,
        detail: o.task,
        origin: offerOrigin(o.id),
      });
    }
    broadcastEventOffers();
  }
  async function onRunEventTodoTask(msg: ClientMsg<"run_event_todo_task">) {
    const t = eventTodoById(String(msg.payload?.id ?? ""));
    if (!t || t.verdict !== "yes" || !t.appTask || t.task) { send(socket, { type: "event_todos", payload: todosView() }); return; }
    const now = Date.now();
    if (t.kind === "quick") {
      const q = t.query || t.appTask;
      markEventTodoTask(t.id, { folder: "", agent: "快查", agentId: "quick", at: now });
      noteDecision({ kind: "work_offer", via: "console", choice: "yes", ask: `让它先查：${q}`, task: quickTask(q), origin: "event_todo", from: t.where, offeredAt: new Date(t.createdAt).toISOString(), id: t.id });
      console.log(`[事件任务] 主人点了「让它先做」（快查）：${q}`);
      queueUserText(nodText(`要我先查一下「${q}」吗？`), undefined, false, undefined, false, {
        forcedWork: { do: "yes" },
        beforeRun: () => setPending({ kind: "workOffer", ask: `要我先查一下「${q}」吗？`, task: quickTask(q), goalId: `etodo:${t.id}`, at: Date.now(), byConsole: true }),
      });
      send(socket, { type: "event_todos", payload: todosView() });
      return;
    }
    const picked = msg.payload?.agent
      ? { agent: pickAgent(msg.payload.agent), skipped: [] as ReturnType<typeof resolveDeliverAgent>["skipped"] }
      : resolveDeliverAgent(deliverAgentId() || undefined, undefined, now);
    const agent = picked.agent;
    if (picked.skipped.length) {
      const note = `🛡️ 路由兜底：${picked.skipped.map((s) => `「${s.cooldown.agentName}」冷却中（${s.cooldown.reason}，至 ${formatCooldownUntil(s.cooldown.until, now)}）`).join("、")} → 本次自动改交「${agent.name.replace(/（默认）$/, "")}」`;
      console.log(note);
      broadcast({ type: "system", payload: { text: note } });
    }
    const bundle = eventTodoBundle(t);
    let folder: string;
    try {
      const raws = await eventTodoRaw(t).catch(() => []);
      const files = [...new Set(bundle.steps.map((x) => x.files).filter(Boolean))].join("、") || null;
      const onCard = eventCardWithSource(`event:${t.id}`);
      folder = createTaskFolder(outputDir(), { ...(onCard ? { matter: matterOf(onCard) } : {}), userTodo: t.userTodo, appTask: t.appTask, where: t.where, fromMs: t.at, toMs: t.endAt, sources: eventTodoSources(t), raws, files, steps: bundle.steps.map((x) => x.appTask!), mentioned: bundle.mentioned.map((x) => x.appTask!), quote: t.quote, agentName: agent.name, approvedAt: now });
    } catch (e) {
      console.warn("[事件任务] 任务文件夹没建成：", e instanceof Error ? e.message : e);
      broadcast({ type: "system", payload: { text: `🧵 任务文件夹没建成：${e instanceof Error ? e.message : e}` } });
      return;
    }
    for (const s of bundle.steps) markEventTodoTask(s.id, { folder, agent: agent.name, agentId: agent.id, at: now });
    const task = agentInstruction(bundle.steps.length > 1 ? `${t.appTask}（连同一次交代里的另外 ${bundle.steps.length - 1} 件，见任务书）` : t.appTask, folder);
    noteDecision({ kind: "work_offer", via: "console", choice: "yes", ask: `让它先做：${t.appTask}`, task, origin: "event_todo", from: t.where, offeredAt: new Date(t.createdAt).toISOString(), id: t.id });
    console.log(`[事件任务] 主人点了「让它先做」：${t.appTask} → ${agent.name}｜${folder}`);
    dispatchAppTask(agent, task, `要我先${t.appTask}吗？`, `etodo:${t.id}`, folder);
    send(socket, { type: "event_todos", payload: todosView() });
  }
  async function onRunTodoTask(msg: ClientMsg<"run_todo_task">) {
    await runTodoTask(Number(msg.payload?.id));
  }
  async function runTodoTask(id: number): Promise<boolean> {
    const auto = projectBriefFor(id);
    const t = listTodos(500).find((x) => x.id === id);
    if (!t || t.state !== "open" || todoTaskOf(id)) { broadcastTodos(); return false; }
    const now = Date.now();
    const picked = resolveDeliverAgent(deliverAgentId() || undefined, undefined, now);
    const agent = picked.agent;
    if (picked.skipped.length) {
      const note = `🛡️ 路由兜底：${picked.skipped.map((s) => `「${s.cooldown.agentName}」冷却中（${s.cooldown.reason}，至 ${formatCooldownUntil(s.cooldown.until, now)}）`).join("、")} → 本次自动改交「${agent.name.replace(/（默认）$/, "")}」`;
      console.log(note);
      broadcast({ type: "system", payload: { text: note } });
    }
    const card = eventCardForTodo(id);
    const courses = courseNamesOf(`${t.what} ${t.originNote ?? ""}`, timetable());
    const topic = [t.what, ...courses].join(" / ");
    const askAt = Date.parse(t.createdAt) || now;
    const readyFiles = findReadyFiles(topic, askAt, now, 5, { probeFresh: true });
    const ready = readyFiles.length ? { files: readyFiles, done: looksDone(readyFiles[0], askAt, t.what) } : null;
    const mailUpdates = mailProgress()?.updates(id) ?? [];
    const lore = deliverLoreNotes(`${t.what} ${t.originNote ?? ""}`);
    const { findMatchingTemplatePacks } = await import("../appTasks/templateStitch");
    const templatePacks = findMatchingTemplatePacks(`${t.what} ${t.originNote ?? ""}`);
    const input = todoTaskInput(t, agent.name, now, {
      ready,
      ...(card ? { matter: matterOf(card) } : {}),
      ...(mailUpdates.length ? { mailUpdates } : {}),
      ...(lore.length ? { lore } : {}),
      ...(auto ? { guide: auto.guide, raws: auto.raws } : {}),
      ...(templatePacks.length ? { templatePacks } : {}),
    });
    let folder: string;
    try {
      folder = createTaskFolder(outputDir(), input);
      if (ready?.files.length) {
        const { stageReadyFiles } = await import("../appTasks/fromOffer");
        stageReadyFiles(ready.files, folder);
      }
      if (card) {
        const got = await stageCardMaterials(card, folder).catch(() => ({ files: [] as string[], raw: null }));
        if (got.raw) fs.writeFileSync(path.join(folder, SOURCES_DIR_NAME, got.raw.name), got.raw.text, "utf8");
        addToIndex(folder, [...(got.raw ? [`- ${got.raw.name} —— ${got.raw.note}`] : []), ...got.files.map((n) => `- ${n} —— 从关联事件卡取下来的原件`)]);
        if (!card.task) markCardTask(card.id, { folder, agent: agent.name, agentId: agent.id, at: now, handed: [...(card.direct ?? []).map((d) => d.segId), ...card.sources.map((s) => s.key)] });
      }
    } catch (e) {
      console.warn("[待办·任务] 任务文件夹没建成：", e instanceof Error ? e.message : e);
      broadcast({ type: "system", payload: { text: `📋 任务文件夹没建成：${e instanceof Error ? e.message : e}` } });
      return false;
    }
    markTodoTask(id, { folder, agent: agent.name, at: now });
    const task = agentInstruction(input.appTask, folder);
    noteDecision({ kind: "work_offer", via: "console", choice: "yes", ask: `让它先做：${t.what}`, task, origin: "todo", from: "待办", offeredAt: new Date(now).toISOString() });
    console.log(`[待办·任务] 主人点了「让它先做」：#${id} → ${agent.name}｜${folder}${ready ? `（电脑已有 ${ready.files.length} 份）` : ""}${mailUpdates.length ? `（带 ${mailUpdates.length} 封后续邮件）` : ""}${auto ? "（作品 / 项目：带上先查规则、看是不是团队那套做法）" : ""}`);
    dispatchAppTask(agent, task, `要我先做「${t.what}」吗？`, `todo:${id}`, folder);
    broadcastTodos();
    return true;
  }
  async function onRunEventCard(msg: ClientMsg<"run_event_card">) {
    const c = eventCardById(String(msg.payload?.id ?? ""));
    const guide = String(msg.payload?.guide ?? "").trim().slice(0, 500);
    if (c?.task?.newCount) {
      const again = `任务文件夹「${c.task.folder}」开工后又来了新东西，在 素材/开工后新来的.txt 和 素材清单.md 里。读完看看已有的产出要不要改，该改就改，在 交接.md 写清改了什么；跟前面对不上的以新的为准。${guide ? `主人这次交代的做法（最优先，照这个做）：${guide}` : ""}`;
      clearCardNew(c.id);
      const picked = resolveDeliverAgent(c.task.agentId);
      if (picked.skipped.length) {
        const note = `🛡️ 路由兜底：「${picked.skipped[0].cooldown.agentName}」冷却中 → 接着做自动改交「${picked.agent.name.replace(/（默认）$/, "")}」`;
        console.log(note);
        broadcast({ type: "system", payload: { text: note } });
      }
      console.log(`[事件卡] 主人让接着做：「${c.title}」→ ${picked.agent.name}`);
      dispatchAppTask(picked.agent, again, `要我把新来的补进「${c.title}」吗？`, `card:${c.id}`, c.task.folder);
      send(socket, { type: "event_todos", payload: todosView() });
      return;
    }
    if (!c || c.task) { send(socket, { type: "event_todos", payload: todosView() }); return; }
    const now = Date.now();
    try {
      if (cardsUsable()) await ensureCardMaterials(c, undefined, now);
      const { folderForCard } = await import("../appTasks/fromOffer");
      const r = await folderForCard(c, now, undefined, guide);
      noteDecision({ kind: "work_offer", via: "console", choice: "yes", ask: `卡片上去办：${c.title}`, task: r.instruction, origin: "event_todo", from: c.sources[0]?.where ?? "", offeredAt: new Date(c.createdAt).toISOString(), id: c.id });
      console.log(`[事件卡] 主人点了去办：「${c.title}」→ ${r.agent.name}｜${r.folder}（材料 ${c.direct?.length ?? 0} 份，取到文件 ${r.files.length} 份）`);
      dispatchAppTask(r.agent, r.instruction, `要我先做「${c.title}」吗？`, `card:${c.id}`, r.folder);
    } catch (e) {
      console.warn("[事件卡] 任务文件夹没建成：", e instanceof Error ? e.message : e);
      broadcast({ type: "system", payload: { text: `🗂 任务文件夹没建成：${e instanceof Error ? e.message : e}` } });
    }
    send(socket, { type: "event_todos", payload: todosView() });
  }
  function dispatchAppTask(agent: ReturnType<typeof pickAgent>, task: string, ask: string, goalId: string, folder?: string): void {
    if (agent.id === DSH_AGENT_ID || !agent.skill) {
      queueUserText(nodText(ask), undefined, false, undefined, false, {
        forcedWork: { do: "yes" },
        beforeRun: () => setPending({ kind: "workOffer", ask, task, goalId, at: Date.now(), byConsole: true }),
      });
    } else {
      startWorkTaskQueued(agent.skill, task, "manual", folder ? ["Read", "Write", "Edit", "Glob", "Grep"] : [], folder ? { cwd: folder } : {});
    }
  }
  async function onContinueEventTask(msg: ClientMsg<"continue_event_task">) {
    const t = eventTodoById(String(msg.payload?.id ?? ""));
    if (!t?.task?.folder || !t.appTask) { send(socket, { type: "event_todos", payload: todosView() }); return; }
    const picked = resolveDeliverAgent(t.task.agentId);
    const agent = picked.agent;
    if (picked.skipped.length) {
      const note = `🛡️ 路由兜底：「${picked.skipped[0].cooldown.agentName}」冷却中 → 接着做自动改交「${agent.name.replace(/（默认）$/, "")}」`;
      console.log(note);
      broadcast({ type: "system", payload: { text: note } });
    }
    const answered = (t.task.asks ?? []).filter((a) => a.status === "answered");
    appendLog(t.task.folder, `主人让 ${agent.name} 接着做（补了 ${answered.length} 条）`, Date.now());
    console.log(`[事件任务] 接着做：${t.appTask} → ${agent.name}（补了 ${answered.length} 条）`);
    dispatchAppTask(agent, continueInstruction(t.appTask, t.task.folder, answered), `要我接着把「${t.appTask}」补完吗？`, `etodo:${t.id}:cont:${Date.now()}`, t.task.folder);
    send(socket, { type: "event_todos", payload: todosView() });
  }
  async function onRedoWorkTask(msg: ClientMsg<"redo_work_task">) {
    const t = listWorkTasks().find((x) => x.id === Number(msg.payload?.id));
    if (!t || t.status !== "failed") return;
    const agent = pickAgent(String(msg.payload?.agent ?? "") || undefined);
    const folder = taskFolderOf(t);
    const from = t.skillId === DSH_SKILL_ID ? "dsh" : `「${t.skillName}」`;
    const task = folder
      ? `接着办任务文件夹「${folder}」：上一趟交给${from}没做完（失败了，最后一句：${lastLine(t.output) || "没留下"}）。先读 任务书.md 和 交接.md 看做到哪，照任务书接着做完，要交的放进「产出」，在 交接.md 写清这趟做了什么。`
      : t.input;
    if (!task.trim()) return;
    console.log(`[干活] 主人让换给 ${agent.name} 重做：#${t.id}「${t.skillName}」${folder ? `｜${folder}` : ""}`);
    const who = agent.name.replace(/（默认）$/, "");
    dispatchAppTask(agent, task, folder ? `要我换${who}接着把这件做完吗？` : `要我换${who}再做一遍吗？`, `redo:${t.id}:${Date.now()}`, folder || undefined);
  }
  async function onDeleteLore(msg: ClientMsg<"delete_lore">) {
    removeLore(Number(msg.payload?.id) || 0);
    send(socket, { type: "lore", payload: loreView() });
    return;
  }

  return { onEnrollStart, onSetOwnerOnly, onSetPrivacy, onEnvActivity, onSetName, onUserMessage, onDeleteMemory, onAddMemory, onDeleteEpisode, onSetActivePersonaCard, onGetUsage, onSetBudgetGuard, onRunWorkSkill, onSetToolFeedback, onMcpResolve, onAnswerPending, onDeleteLore, onAnswerEventOffer, onRunEventCard, onRunEventTodoTask, onRunTodoTask, onContinueEventTask, onRedoWorkTask };
}
