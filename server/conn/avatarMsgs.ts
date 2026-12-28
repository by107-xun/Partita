import { WebSocket } from "ws";
import type { AvatarCapabilityReportPayload } from "../../shared/protocol";
import { patchAvatarSettings } from "../avatarStore";
import { notifyPhonesAvatarChanged } from "../phone/arSync";
import { CHAT_MODEL, dchat } from "../llm";
import { MMD_IDLE_SYSTEM_PROMPT, MOTION_GEN_SYSTEM_PROMPT, validateMotionSpec, validateVmdIdleSpec } from "../motionGen";
import { recordBehaviorActionLifecycleEvent, recordBehaviorTransientEvent } from "../runtime/behavior/BehaviorRuntime";
import { avatarActionRegistryLifecycle } from "../runtime/embodiment/AvatarCapabilityAdapter";
import { avatarAct } from "../state/avatarAct";
import { takeoverDispatchTargets } from "../state/takeoverTargets";
import { saveTakeoverPolicy } from "../takeoverStore";
import { broadcast, type ClientMsg, send } from "../ws/hub";
import type { AvatarCapabilityViewMsg } from "../../shared/protocol";
import type { RealTakeoverGate } from "../runtime/embodiment/takeover/RealTakeoverGate";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";
import type { ChatBox, IdentBox, ThreadBox } from "./boxes";

export function makeAvatarMsgs(ctx: { socket: WebSocket; chat: ChatBox; thread: ThreadBox; ident: IdentBox; dispatchBehaviorTakeover: (runtime: ConversationRuntime, trigger: string, nowMs?: number) => void; avatarCapabilityView: (modelId: string) => AvatarCapabilityViewMsg["payload"]; realTakeoverGate: RealTakeoverGate; dispatchAllBehaviorTakeovers: (trigger: string) => void; avatarCapabilityReports: Map<string, AvatarCapabilityReportPayload>; avatarMotionNames: Map<string, string[]>; sanitizeAvatarMapAgainstReport: (report: AvatarCapabilityReportPayload) => void }) {
  const { socket, chat, thread, ident, dispatchBehaviorTakeover, avatarCapabilityView, realTakeoverGate, dispatchAllBehaviorTakeovers, avatarCapabilityReports, avatarMotionNames, sanitizeAvatarMapAgainstReport } = ctx;

  async function onAvatarTouch(msg: ClientMsg<"avatar_touch">) {
    const nowMs = Date.now();
    const region = msg.payload.region ?? "head";
    const emotion = region === "body" ? "surprised" : "happy";
    recordBehaviorTransientEvent(thread.conversationRuntime, {
      type: "avatar.touch",
      source: { kind: "avatar", deviceId: ident.runtimeIdentity.deviceId },
      capturedAt: msg.payload.capturedAt,
      payload: {
        region,
        emotion,
        semanticAction: "touch_reaction",
        intensity: msg.payload.intensity ?? 0.8,
      },
    }, { receivedAt: nowMs });
    dispatchBehaviorTakeover(thread.conversationRuntime, "avatar_touch", nowMs);
    return;
  }
  async function onSetAvatarSettings(msg: ClientMsg<"set_avatar_settings">) {
    const settings = patchAvatarSettings(msg.payload);
    if (msg.payload.assetMap?.url) avatarActionRegistryLifecycle.invalidateAvatar(msg.payload.assetMap.url);
    if (typeof msg.payload.current === "string") {
      if (msg.payload.current) avatarActionRegistryLifecycle.attachSession(ident.runtimeIdentity.sessionId, msg.payload.current);
      else avatarActionRegistryLifecycle.detachSession(ident.runtimeIdentity.sessionId);
      notifyPhonesAvatarChanged();
      if (msg.payload.current && chat.clientRole !== "pet") {
        broadcast({ type: "apply_avatar", payload: { url: settings.current || msg.payload.current } });
      }
    }
    broadcast({ type: "avatar_settings", payload: settings });
    if (msg.payload.assetMap?.url) {
      broadcast({ type: "avatar_capability", payload: avatarCapabilityView(msg.payload.assetMap.url) });
    }
    return;
  }
  async function onGenerateMotion(msg: ClientMsg<"generate_motion">) {
    const prompt = msg.payload?.prompt?.trim();
    const count = Math.max(1, Math.min(8, Math.round(msg.payload?.count ?? 1)));
    const bodyKind = msg.payload?.bodyKind === "pmx" ? "pmx" : "vrm";
    if (!prompt) return;
    void (async () => {
      for (let i = 0; i < count; i++) {
        const requestId = `motion:${Date.now()}:${i}`;
        try {
          const res = await dchat({
            model: CHAT_MODEL,
            temperature: count > 1 ? 1.0 : 0.7,
            max_tokens: 4000,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: bodyKind === "pmx" ? MMD_IDLE_SYSTEM_PROMPT : MOTION_GEN_SYSTEM_PROMPT },
              { role: "user", content: count > 1 ? `${prompt}（这是第 ${i + 1} 个变体，要和其他变体明显不同）` : prompt },
            ],
          });
          const parsed = JSON.parse(res.choices[0]?.message?.content ?? "{}");
          const { spec, issues } = bodyKind === "pmx" ? validateVmdIdleSpec(parsed) : validateMotionSpec(parsed);
          const rejected = issues.filter((x) => x.level === "reject");
          if (!spec || rejected.length) {
            send(socket, { type: "motion_spec", payload: { requestId, bodyKind, spec: null, prompt, error: rejected.map((x) => x.message).join("；") || "spec 校验不通过" } });
            continue;
          }
          const warnings = issues.filter((x) => x.level === "warn").map((x) => x.message);
          const len = "duration" in spec ? `${spec.duration}s` : `${((spec as { durationFrames: number }).durationFrames / 30).toFixed(1)}s`;
          console.log(`[动作生成] ${bodyKind} 「${prompt}」#${i + 1}：${len} / ${Object.keys(spec.tracks).length} 骨骼${warnings.length ? `（${warnings.length} 处已修正）` : ""}`);
          send(socket, { type: "motion_spec", payload: { requestId, bodyKind, spec, prompt, ...(warnings.length ? { warnings } : {}) } });
        } catch (error) {
          send(socket, { type: "motion_spec", payload: { requestId, bodyKind, spec: null, prompt, error: error instanceof Error ? error.message : String(error) } });
        }
      }
    })();
    return;
  }
  async function onGetAvatarCapability(msg: ClientMsg<"get_avatar_capability">) {
    const modelId = msg.payload?.modelId?.trim();
    if (modelId) send(socket, { type: "avatar_capability", payload: avatarCapabilityView(modelId) });
    return;
  }
  async function onGetBehaviorTakeover(msg: ClientMsg<"get_behavior_takeover">) {
    send(socket, { type: "behavior_takeover_config", payload: realTakeoverGate.snapshot() });
    return;
  }
  async function onSetBehaviorTakeover(msg: ClientMsg<"set_behavior_takeover">) {
    try {
      const policy = realTakeoverGate.update(msg.payload);
      saveTakeoverPolicy(policy);
      broadcast({ type: "behavior_takeover_config", payload: policy });
      dispatchAllBehaviorTakeovers("takeover_policy_changed");
      console.log(`[表现接管] 策略热更新 revision=${policy.revision}`);
    } catch (error) {
      send(socket, { type: "system", payload: { text: `表现接管设置无效：${error instanceof Error ? error.message : String(error)}` } });
    }
    return;
  }
  async function onBehaviorTakeoverResult(msg: ClientMsg<"behavior_takeover_result">) {
    const target = takeoverDispatchTargets.get(thread.conversationRuntime.key);
    const stale = chat.clientRole !== "pet"
      || target?.socket !== socket
      || target.sessionId !== msg.payload.sessionId
      || target.modelId !== msg.payload.modelId;
    console.log(`[表现接管] ${stale ? "忽略过期回执" : msg.payload.result} ${msg.payload.renderer}/${msg.payload.channel} ${msg.payload.modelId.split("/").pop()}${msg.payload.actualTarget ? ` 演「${msg.payload.actualTarget}」` : ""}：${msg.payload.reason}`);
    if (!stale && msg.payload.result === "stale" && target && !target.paused) {
      target.paused = true;
      if (target.timer) { clearTimeout(target.timer); target.timer = undefined; }
      console.log(`[表现接管] 桌宠正在换形象，暂停派发（等新形象报上能力）`);
    }
    return;
  }
  async function onAvatarBodyWarning(msg: ClientMsg<"avatar_body_warning">) {
    if (chat.clientRole !== "pet") return;
    if (msg.payload.bone === "MMD物理") { console.warn(`[MMD物理] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD静止姿势") { console.warn(`[MMD静止] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD注视") { console.log(`[MMD注视] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD脸") { console.log(`[MMD脸] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD表情") { console.log(`[MMD表情] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD跳变") { console.warn(`[MMD跳变] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD过渡") { console.log(`[MMD过渡] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "MMD巡检") { console.log(`[MMD巡检] ${msg.payload.context}`); return; }
    if (msg.payload.bone === "心跳") console.log(`[身体] ${msg.payload.context}`);
    else console.warn(`[身体异常] ${msg.payload.bone} 转到 ${msg.payload.degrees}°｜${msg.payload.context}`);
    return;
  }
  async function onAvatarActionLifecycle(msg: ClientMsg<"avatar_action_lifecycle">) {
    if (chat.clientRole !== "pet") return;
    const { eventType, capturedAt, ...payload } = msg.payload;
    try {
      const result = recordBehaviorActionLifecycleEvent(thread.conversationRuntime, {
        type: eventType,
        source: { kind: "avatar", deviceId: ident.runtimeIdentity.deviceId },
        capturedAt,
        payload,
      });
      const target = payload.resolvedResource ?? payload.requestedResource;
      const verb = eventType === "avatar.action.started" ? "起播"
        : eventType === "avatar.action.completed" ? "播完"
          : eventType === "avatar.action.interrupted" ? "被打断"
            : "失败";
      console.log(`[动作] ${verb} ${target}${payload.reason ? `（${payload.reason}）` : ""}`);
      if (result.accepted && result.reduction.changed) {
        dispatchBehaviorTakeover(thread.conversationRuntime, `action_lifecycle:${eventType}`, result.event.receivedAt);
      }
    } catch (error) {
      console.warn(`[表现接管] 忽略无效动作生命周期：${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }

  async function onAvatarCapabilities(msg: ClientMsg<"avatar_capabilities">) {
    const report: AvatarCapabilityReportPayload = {
      modelId: msg.payload.modelId,
      bodyKind: msg.payload.bodyKind,
      expressions: [...new Set(msg.payload.expressions ?? [])].filter(Boolean),
      animations: [...new Set(msg.payload.animations ?? [])].filter(Boolean),
      states: [...new Set(msg.payload.states ?? [])].filter(Boolean),
      ...(msg.payload.capabilityManifest ? { capabilityManifest: msg.payload.capabilityManifest } : {}),
      ...(msg.payload.animationProfiles ? { animationProfiles: msg.payload.animationProfiles } : {}),
      ...(msg.payload.idleBase ? { idleBase: msg.payload.idleBase } : {}),
      ...(msg.payload.loadMs ? { loadMs: msg.payload.loadMs } : {}),
    };
    if (chat.clientRole === "pet" && msg.payload.idleBase) {
      const base = msg.payload.idleBase;
      const label = base.source === "library" ? "动作库"
        : base.source === "procedural" ? "兜底合成"
          : "❌ 没有底座（动作播完会露出绑定姿态）";
      const pool = base.poolSize === undefined ? "" : base.poolSize >= 2 ? ` ｜ ${base.poolSize} 条轮换` : " ｜ 只有 1 条，不轮换";
      console.log(`[3D待机] ${report.bodyKind} ${report.modelId.split("/").pop()}：底座=${label}${base.clip ? ` ${base.clip}(${base.durationSec}s)` : ""}${pool}`);
    }
    avatarActionRegistryLifecycle.invalidateAvatar(report.modelId);
    avatarActionRegistryLifecycle.attachSession(ident.runtimeIdentity.sessionId, report.modelId);
    avatarCapabilityReports.set(report.modelId, report);
    avatarMotionNames.set(report.modelId, report.animations ?? []);
    sanitizeAvatarMapAgainstReport(report);
    if (chat.clientRole === "pet") avatarAct.lastObservedAvatarModelId = report.modelId;
    broadcast({ type: "avatar_capability", payload: avatarCapabilityView(report.modelId) });
    if (chat.clientRole === "pet") {
      const target = takeoverDispatchTargets.get(thread.conversationRuntime.key);
      if (target?.socket === socket) {
        if (target.paused) console.log(`[表现接管] 新形象已就绪，恢复派发：${report.modelId.split("/").pop()}`);
        target.paused = false;
        target.modelId = report.modelId;
        target.sessionId = ident.runtimeIdentity.sessionId;
        thread.conversationRuntime.actionLifecycle.activateScope({
          modelId: report.modelId,
          sessionId: ident.runtimeIdentity.sessionId,
        });
        dispatchBehaviorTakeover(thread.conversationRuntime, "avatar_capabilities_reported");
      }
    }
    console.log(`[形象能力] ${report.bodyKind} ${report.modelId.split("/").pop()}：表情${report.expressions?.length ?? 0} / 动画${report.animations?.length ?? 0} / 状态${report.states?.length ?? 0}${report.loadMs ? ` ｜ 加载耗时 ${(report.loadMs / 1000).toFixed(1)}s` : ""}`);
    for (const profile of report.animationProfiles ?? []) {
      if (profile.motionClass !== "authored_performance") continue;
      const missing = (["torso", "armsHands", "headNeck", "legs"] as const).filter((key) => !profile.writes[key]);
      if (!missing.length) continue;
      const zh: Record<string, string> = { torso: "躯干", armsHands: "手臂手", headNeck: "头颈", legs: "腿" };
      console.log(`[形象能力·缺口] ${profile.sourceLabel ?? profile.clipName}（${profile.durationSec.toFixed(1)}s）不驱动：${missing.map((k) => zh[k]).join("、")} → 演它的时候这些部位会回落到绑定姿态`);
    }
    return;
  }

  return { onAvatarTouch, onSetAvatarSettings, onGenerateMotion, onGetAvatarCapability, onGetBehaviorTakeover, onSetBehaviorTakeover, onBehaviorTakeoverResult, onAvatarBodyWarning, onAvatarActionLifecycle, onAvatarCapabilities };
}
