import fs from "node:fs";
import { WebSocket } from "ws";
import { dataPath } from "../paths";
import type { ModelSetupView } from "../../shared/protocol";
import { localModelStatus, setLocalJudgeOn } from "../localModel";
import { applyPreset, deleteCustomProvider, modelRoutingView, saveProvider, setSlotConfig, syncSlotMode, testModelProvider } from "../modelRouter";
import { probeHardware, recommend, type Hardware } from "../modelSetup/hardware";
import { keyViews, saveKey, type KeyProvider } from "../modelSetup/apiKeys";
import { cancelLocalSetup, installStatus, onInstallStatus, startLocalSetup } from "../modelSetup/localInstall";
import { asrSettings, CLOUD_ASR_MODELS, finalizeRoute, setAsrSettings } from "../asrCloud";
import { initOfflineAsr } from "../asr-offline";
import { ttsConfigPayload } from "../tts";
import { broadcast, type ClientMsg, send } from "./hub";

const CHOICE_FILE = () => dataPath("model-setup.json");
type Choice = ModelSetupView["choice"];
function readChoice(): Choice {
  try { const c = (JSON.parse(fs.readFileSync(CHOICE_FILE(), "utf8")) as { choice?: string }).choice; return c === "local" || c === "cloud" ? c : ""; }
  catch { return ""; }
}
function saveChoice(choice: Choice): void {
  try { fs.writeFileSync(`${CHOICE_FILE()}.tmp`, JSON.stringify({ choice, at: new Date().toISOString() }, null, 2), "utf8"); fs.renameSync(`${CHOICE_FILE()}.tmp`, CHOICE_FILE()); }
  catch (e) { console.warn("[模型] 选择没存上：", e instanceof Error ? e.message : e); }
}

let hw: { at: number; v: Hardware } | null = null;
async function hardware(refresh: boolean): Promise<Hardware> {
  const st = await localModelStatus();
  if (!refresh && hw && Date.now() - hw.at < 10 * 60_000) return { ...hw.v, ollamaInstalled: st.installed };
  hw = { at: Date.now(), v: await probeHardware(st.installed) };
  return hw.v;
}

export async function modelSetupView(refresh = false): Promise<ModelSetupView> {
  const h = await hardware(refresh);
  const st = await localModelStatus();
  return {
    hardware: h,
    recommendation: recommend(h),
    choice: readChoice(),
    install: installStatus(),
    local: { installed: st.installed, running: st.running, modelReady: st.modelReady, onGpu: st.onGpu, model: st.model, judgeOn: st.judgeOn },
    keys: keyViews(),
    asr: (() => { const s = asrSettings(), r = finalizeRoute(); return { ...s, models: CLOUD_ASR_MODELS.map((m) => ({ ...m })), effective: r.mode, why: r.why }; })(),
    probedAt: new Date(hw?.at ?? Date.now()).toISOString(),
  };
}

export async function onSetAsrMode(_socket: WebSocket, msg: ClientMsg<"set_asr_mode">) {
  const s = setAsrSettings({ ...(msg.payload?.finalize ? { finalize: msg.payload.finalize } : {}), ...(msg.payload?.cloudModel ? { cloudModel: msg.payload.cloudModel } : {}) });
  if (s.finalize === "local") initOfflineAsr();
  broadcast({ type: "model_setup", payload: await modelSetupView() });
}

onInstallStatus(() => { void modelSetupView().then((v) => broadcast({ type: "model_setup", payload: v })).catch(() => {  }); });

export async function onGetModelSetup(socket: WebSocket, msg: ClientMsg<"get_model_setup">) {
  send(socket, { type: "model_setup", payload: await modelSetupView(msg.payload?.refresh === true) });
}

export async function onSetModelChoice(socket: WebSocket, msg: ClientMsg<"set_model_choice">) {
  const choice = msg.payload?.choice;
  if (choice !== "local" && choice !== "cloud") return;
  saveChoice(choice);
  if (choice === "cloud") {
    setLocalJudgeOn(false);
    syncSlotMode("fast_judge", "cloud");
    console.log("[模型] 主人选了云端：判断走 API");
  } else {
    const rec = recommend(await hardware(false));
    console.log(`[模型] 主人选了本机：开始装 ${rec.local.model}${rec.local.ok ? "" : `（⚠ 推荐里说不太合适：${rec.local.why}）`}`);
    startLocalSetup(rec.local.model);
  }
  broadcast({ type: "model_setup", payload: await modelSetupView() });
  broadcast({ type: "model_routing", payload: await modelRoutingView() });
}

export async function onCancelLocalSetup(_socket: WebSocket, _msg: ClientMsg<"cancel_local_setup">) {
  cancelLocalSetup();
}

export async function onSetApiKey(socket: WebSocket, msg: ClientMsg<"set_api_key">) {
  const p = msg.payload?.provider as KeyProvider;
  const r = await saveKey(p, String(msg.payload?.key ?? ""));
  send(socket, { type: "api_key_result", payload: { provider: String(p), ...r } });
  if (r.ok) {
    broadcast({ type: "tts_config", payload: ttsConfigPayload() });
    broadcast({ type: "model_setup", payload: await modelSetupView() });
    broadcast({ type: "model_routing", payload: await modelRoutingView() });
  }
}

export async function onGetModelRouting(socket: WebSocket, msg: ClientMsg<"get_model_routing">) {
  send(socket, { type: "model_routing", payload: await modelRoutingView(msg.payload?.refreshLocal === true) });
}

export async function onSaveModelProvider(socket: WebSocket, msg: ClientMsg<"save_model_provider">) {
  const r = saveProvider(msg.payload);
  send(socket, { type: "model_provider_test_result", payload: { id: r.id || msg.payload.id, ok: r.ok, note: r.note } });
  if (r.ok) {
    broadcast({ type: "model_routing", payload: await modelRoutingView() });
    broadcast({ type: "tts_config", payload: ttsConfigPayload() });
    broadcast({ type: "model_setup", payload: await modelSetupView() });
  }
}

export async function onDeleteModelProvider(socket: WebSocket, msg: ClientMsg<"delete_model_provider">) {
  const r = deleteCustomProvider(String(msg.payload?.id ?? ""));
  send(socket, { type: "model_provider_test_result", payload: { id: String(msg.payload?.id ?? ""), ok: r.ok, note: r.note } });
  if (r.ok) broadcast({ type: "model_routing", payload: await modelRoutingView() });
}

export async function onTestModelProvider(socket: WebSocket, msg: ClientMsg<"test_model_provider">) {
  const id = String(msg.payload?.id ?? "");
  const r = await testModelProvider(msg.payload);
  send(socket, { type: "model_provider_test_result", payload: { id, ...r } });
  if (r.ok && r.models?.length) {
    saveProvider({ id, suggestedModels: r.models });
    broadcast({ type: "model_routing", payload: await modelRoutingView() });
  }
}

export async function onSetModelSlot(socket: WebSocket, msg: ClientMsg<"set_model_slot">) {
  try {
    const saved = setSlotConfig(msg.payload);
    if (saved.id === "fast_judge") {
      setLocalJudgeOn(saved.mode === "local");
      broadcast({ type: "local_model", payload: await localModelStatus() });
    }
    broadcast({ type: "model_routing", payload: await modelRoutingView() });
  } catch (e) {
    send(socket, { type: "system", payload: { text: `保存模型路由失败：${e instanceof Error ? e.message : String(e)}` } });
  }
}

export async function onApplyModelPreset(socket: WebSocket, msg: ClientMsg<"apply_model_preset">) {
  const preset = msg.payload?.preset;
  if (!preset) return;
  const slots = applyPreset(preset);
  setLocalJudgeOn(slots.fast_judge.mode === "local");
  broadcast({ type: "local_model", payload: await localModelStatus() });
  broadcast({ type: "model_routing", payload: await modelRoutingView() });
  broadcast({ type: "model_setup", payload: await modelSetupView() });
  send(socket, { type: "model_provider_test_result", payload: { id: "__preset__", ok: true, note: "已应用推荐路由套餐" } });
}

export async function logModelSetupHint(): Promise<void> {
  if (readChoice()) return;
  try {
    const v = await modelSetupView(true);
    if (v.local.judgeOn && v.local.running && v.local.modelReady) return;
    console.log(`[模型] 还没选判断用本机还是云端 —— ${v.recommendation.summary}`);
  }
  catch {  }
}
