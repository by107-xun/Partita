import { WebSocket } from "ws";
import { VOICES } from "../../shared/protocol";
import { cancelInstall, ensureRunning, getSovitsStatus, installSovits, openModelsDir, resolveModelPath, scanModels, startSovits, stopSovits, uninstallSovits } from "../sovitsManager";
import { applySovitsWeights, getTtsConfig, localTtsHealth, patchCloud, patchLocalOpenAiTts, patchSovits, type RefSlot, saveRefAudio, setSovitsRef, setSovitsWeights, setTtsEngine, sovitsHealth, ttsConfigPayload, ttsCurrentVoice, ttsPreview, ttsSetVoice } from "../tts";
import { broadcast, type ClientMsg, send } from "./hub";

export async function onSetVoice(socket: WebSocket, msg: ClientMsg<"set_voice">) {
  if (msg.payload.voiceId !== ttsCurrentVoice()) {
    await ttsSetVoice(msg.payload.voiceId);
    const label = VOICES.find((v) => v.id === ttsCurrentVoice())?.label ?? ttsCurrentVoice();
    send(socket, { type: "system", payload: { text: `音色已切换：${label} 🎵` } });
  }
  return;
}

export async function onGetTtsConfig(socket: WebSocket, msg: ClientMsg<"get_tts_config">) {
  send(socket, { type: "tts_config", payload: ttsConfigPayload() });
  return;
}
export async function onSetTtsEngine(socket: WebSocket, msg: ClientMsg<"set_tts_engine">) {
  setTtsEngine(msg.payload.engine);
  broadcast({ type: "tts_config", payload: ttsConfigPayload() });
  if (msg.payload.engine === "gptsovits") void ensureRunning();
  const label = {
    gptsovits: "本地克隆（GPT-SoVITS）🎙",
    cloud: "云端克隆 ☁",
    msedge: "微软在线 🎵",
    local_onnx: "本机离线 / Qwen3-TTS 🎙",
  }[getTtsConfig().engine];
  send(socket, { type: "system", payload: { text: `语音引擎：${label}` } });
  return;
}
export async function onSetTtsLocalOpenAi(_socket: WebSocket, msg: ClientMsg<"set_tts_local_openai">) {
  patchLocalOpenAiTts(msg.payload ?? {});
  broadcast({ type: "tts_config", payload: ttsConfigPayload() });
  return;
}
export async function onSetTtsCloud(socket: WebSocket, msg: ClientMsg<"set_tts_cloud">) {
  patchCloud(msg.payload ?? {});
  broadcast({ type: "tts_config", payload: ttsConfigPayload() });
  return;
}
export async function onSetTtsSovits(socket: WebSocket, msg: ClientMsg<"set_tts_sovits">) {
  patchSovits(msg.payload);
  broadcast({ type: "tts_config", payload: ttsConfigPayload() });
  return;
}
export async function onSetTtsRef(socket: WebSocket, msg: ClientMsg<"set_tts_ref">) {
  const { slot, clear, promptText, promptLang, audioB64, audioName } = msg.payload;
  if (clear) {
    setSovitsRef(slot as RefSlot, null);
  } else {
    const cur = getTtsConfig().sovits.refs[slot as RefSlot];
    const audioPath = audioB64 ? saveRefAudio(audioName || `${slot}.wav`, audioB64) : (cur?.audioPath ?? "");
    if (audioPath) setSovitsRef(slot as RefSlot, { audioPath, promptText: promptText ?? cur?.promptText ?? "", promptLang: promptLang ?? cur?.promptLang ?? "zh" });
  }
  broadcast({ type: "tts_config", payload: ttsConfigPayload() });
  return;
}
export async function onTtsHealth(socket: WebSocket, _msg: ClientMsg<"tts_health">) {
  const payload = getTtsConfig().engine === "local_onnx" ? await localTtsHealth() : await sovitsHealth();
  send(socket, { type: "tts_health_result", payload });
  return;
}
export async function onTtsPreview(socket: WebSocket, msg: ClientMsg<"tts_preview">) {
  try {
    const r = await ttsPreview(msg.payload.text ?? "", msg.payload.emotion ?? "neutral");
    send(socket, { type: "tts_preview_result", payload: r });
  } catch (e: any) {
    send(socket, { type: "system", payload: { text: "试听失败：" + (e?.message ?? e) } });
  }
  return;
}

export async function onGetSovitsStatus(socket: WebSocket, msg: ClientMsg<"get_sovits_status">) { send(socket, { type: "sovits_status", payload: getSovitsStatus() }); return; }
export async function onSovitsInstall(socket: WebSocket, msg: ClientMsg<"sovits_install">) { void installSovits(); return; }
export async function onSovitsCancelInstall(socket: WebSocket, msg: ClientMsg<"sovits_cancel_install">) { cancelInstall(); return; }
export async function onSovitsStart(socket: WebSocket, msg: ClientMsg<"sovits_start">) { void startSovits(); return; }
export async function onSovitsStop(socket: WebSocket, msg: ClientMsg<"sovits_stop">) { stopSovits(); return; }
export async function onSovitsUninstall(socket: WebSocket, msg: ClientMsg<"sovits_uninstall">) { void uninstallSovits(); return; }

export async function onGetSovitsModels(socket: WebSocket, msg: ClientMsg<"get_sovits_models">) { send(socket, { type: "sovits_models", payload: scanModels() }); return; }
export async function onOpenSovitsModelsDir(socket: WebSocket, msg: ClientMsg<"open_sovits_models_dir">) { openModelsDir(); return; }
export async function onSetSovitsWeights(socket: WebSocket, msg: ClientMsg<"set_sovits_weights">) {
  setSovitsWeights(resolveModelPath(msg.payload.gpt || ""), resolveModelPath(msg.payload.sovits || ""));
  broadcast({ type: "tts_config", payload: ttsConfigPayload() });
  const r = await applySovitsWeights();
  send(socket, { type: "system", payload: { text: r.ok ? "角色模型已加载 🎭" : ("角色模型稍后生效：" + r.detail) } });
  return;
}
