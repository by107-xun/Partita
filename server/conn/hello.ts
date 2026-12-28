import { WebSocket } from "ws";
import { asrPartial } from "../asr-stream";
import { getAvatarSettings } from "../avatarStore";
import { getCurrentPetLife } from "../life/petLife";
import { registerCameraSnapClient } from "../cameraCapture";
import { noteConsoleOpen } from "../devices/envState";
import { avatarActionRegistryLifecycle } from "../runtime/embodiment/AvatarCapabilityAdapter";
import { resolveRuntimeIdentity } from "../runtime/state/RuntimeIdentity";
import { conversationRuntimeKey } from "../runtime/state/RuntimeStateStore";
import { avatarAct } from "../state/avatarAct";
import { avatarMapState } from "../state/avatarMapState";
import { clients } from "../state/clients";
import { takeoverDispatchTargets } from "../state/takeoverTargets";
import { type ClientMsg, send } from "../ws/hub";
import type { RealTakeoverGate } from "../runtime/embodiment/takeover/RealTakeoverGate";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import type { RuntimeStateStore } from "../runtime/state/RuntimeStateStore";
import type { AvatarItem } from "../state/avatarItem";
import type { ChatBox, IdentBox, ThreadBox, VoiceBox } from "./boxes";
import type { makeConvoInit } from "./convo";
import type { makeProactive } from "./proactive";
import type { makeSpeak } from "./speak";

export function makeHello(ctx: { socket: WebSocket; voice: VoiceBox; chat: ChatBox; thread: ThreadBox; ident: IdentBox; initializeConversationRuntime: ReturnType<typeof makeConvoInit>["initializeConversationRuntime"]; quickReply: ReturnType<typeof makeSpeak>["quickReply"]; startProactiveTimer: ReturnType<typeof makeProactive>["startProactiveTimer"]; conversationRuntimeStore: RuntimeStateStore; observeBehavior: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; realTakeoverGate: RealTakeoverGate; dispatchBehaviorTakeover: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; onPetAttached?: (runtime: ConversationRuntime) => void; scheduleSovitsBoot: (delayMs: number, why: string) => void; avatarMotionNames: Map<string, string[]>; classifyAvatarAssets: (exps: { name: string; params?: { id: string; value: number; }[]; }[], mots: { name: string; group?: string; moved?: { id: string; peak: number; }[]; }[]) => Promise<AvatarItem[]>; saveAvatarMaps: () => void; applyManualAvatarMap: (modelId: string, items: AvatarItem[]) => AvatarItem[] }) {
  const { socket, voice, chat, thread, ident, initializeConversationRuntime, quickReply, startProactiveTimer, conversationRuntimeStore, observeBehavior, realTakeoverGate, dispatchBehaviorTakeover, onPetAttached, scheduleSovitsBoot, avatarMotionNames, classifyAvatarAssets, saveAvatarMaps, applyManualAvatarMap } = ctx;

  async function onClientHello(msg: ClientMsg<"client_hello">) {
    chat.clientRole = msg.payload.role;
    const previousIdentity = ident.runtimeIdentity;
    const resolvedIdentity = resolveRuntimeIdentity(
      { ...msg.payload.identity, sessionId: previousIdentity.sessionId },
      chat.clientRole,
      { acceptSessionId: true },
    );
    ident.runtimeIdentity = resolvedIdentity.identity;
    if (conversationRuntimeKey(previousIdentity) !== conversationRuntimeKey(ident.runtimeIdentity)) {
      conversationRuntimeStore.detach(previousIdentity);
      thread.conversationRuntime = conversationRuntimeStore.attach(ident.runtimeIdentity, initializeConversationRuntime);
    }
    thread.conversationRuntime.state.identity = ident.runtimeIdentity;
    observeBehavior(thread.conversationRuntime, "client_hello");
    if (resolvedIdentity.corrections.length) {
      console.warn("[大脑] 连接 identity 已校正：", resolvedIdentity.corrections);
    }
    chat.clientCanStream = Array.isArray(msg.payload.caps) && msg.payload.caps.includes("audio_stream");
    if (Array.isArray(msg.payload.caps) && msg.payload.caps.includes("camera_snap")) {
      registerCameraSnapClient(socket, chat.clientRole);
    }
    console.log("[大脑] 连接身份：", chat.clientRole === "pet" ? "桌宠" : "控制台", chat.clientCanStream ? "(支持流式语音)" : "");
    if (chat.clientRole === "pet") {
      const previousKey = conversationRuntimeKey(previousIdentity);
      const previousTarget = takeoverDispatchTargets.get(previousKey);
      if (previousTarget?.socket === socket && previousKey !== thread.conversationRuntime.key) {
        if (previousTarget.timer) clearTimeout(previousTarget.timer);
        takeoverDispatchTargets.delete(previousKey);
      }
      clients.petSocket = socket;
      clients.petSpeak = quickReply;
      clients.floorProbe = () => {
        if (chat.replying || chat.audioPlaying) return "pet";
        if (voice.asrStream && asrPartial(voice.asrStream).trim()) return "owner";
        return "idle";
      };
      const prevOnNewKey = takeoverDispatchTargets.get(thread.conversationRuntime.key);
      if (prevOnNewKey?.timer) clearTimeout(prevOnNewKey.timer);
      takeoverDispatchTargets.set(thread.conversationRuntime.key, {
        runtime: thread.conversationRuntime,
        socket,
        sessionId: ident.runtimeIdentity.sessionId,
        modelId: getAvatarSettings().current || avatarAct.lastObservedAvatarModelId,
      });
      onPetAttached?.(thread.conversationRuntime);
      send(socket, { type: "behavior_takeover_config", payload: realTakeoverGate.snapshot() });
      dispatchBehaviorTakeover(thread.conversationRuntime, "pet_renderer_attached");
      const currentLife = getCurrentPetLife();
      if (currentLife) {
        send(socket, {
          type: "idle_state",
          payload: {
            vibe: currentLife.moodTag || "安静发呆",
            emotion: currentLife.emotion || "neutral",
            intensity: 0.3,
            act: false,
            activity: currentLife.activity,
            spot: currentLife.spotLabel,
          },
        });
      }
      startProactiveTimer();
      scheduleSovitsBoot(8000, "桌宠已连接·画面立起来了");
    }
    if (chat.clientRole === "admin") {
      clients.adminSockets.add(socket);
      noteConsoleOpen(clients.adminSockets.size > 0);
      send(socket, { type: "behavior_takeover_config", payload: realTakeoverGate.snapshot() });
    }
    return;
  }

  async function onAvatarAssets(msg: ClientMsg<"avatar_assets">) {
    const { modelId, expressions, motions } = msg.payload;
    avatarActionRegistryLifecycle.invalidateAvatar(modelId);
    avatarActionRegistryLifecycle.attachSession(ident.runtimeIdentity.sessionId, modelId);
    avatarAct.lastObservedAvatarModelId = modelId;
    avatarMotionNames.set(modelId, motions.map((motion) => motion.name));
    let items = avatarMapState.avatarMaps[modelId];
    if (!items || items.some((i) => i.triggers === undefined)) {
      const oldItems = items;
      const nextItems = await classifyAvatarAssets(expressions, motions);
      items = nextItems.length ? nextItems : (oldItems || []);
      if (nextItems.length) { avatarMapState.avatarMaps[modelId] = nextItems; saveAvatarMaps(); }
      console.log(`[形象] 归类 ${modelId.split("/").pop()}：` + items.map((i) => i.name + "=" + i.kind + (i.emotion ? ":" + i.emotion : "")).join(" / "));
    }
    const effectiveItems = applyManualAvatarMap(modelId, items);
    const motionNames = new Set(motions.map((m) => m.name));
    avatarAct.currentActionPool = effectiveItems.filter((i) => i.kind === "action" || i.kind === "tap" || i.kind === "idle").map((i) => i.name);
    avatarAct.currentPickActions = effectiveItems
      .filter((i) => i.kind === "action" || i.kind === "tap" || (i.kind === "emotion" && motionNames.has(i.name)))
      .map((i) => ({ name: i.name, ...(i.triggers?.length ? { triggers: i.triggers } : {}) }));
    avatarAct.lastActionAt = 0;
    send(socket, { type: "avatar_map", payload: { modelId, items: effectiveItems } });
    return;
  }

  return { onClientHello, onAvatarAssets };
}
