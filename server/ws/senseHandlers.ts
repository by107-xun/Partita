import { WebSocket } from "ws";
import { getPcAmbientStatus, handleAmbientCameraFrame, labelAmbientNotePerson, listCameraAmbientNotes, requestPcAmbientForceSnap, setPcAmbientPreview } from "../cameraAmbient";
import { clearOwnerFace, enrollOwnerFace, getOwnerFaceStatus } from "../ownerFace";
import { resolvePcCameraSnap } from "../cameraCapture";
import { listCameraDecisions } from "../cameraDecision";
import { getActiveEdgeBridge } from "../edge/bridge";
import { localModelStatus, setAutostart, setPrivateViaCloud, setLocalJudgeOn, startLocalModel, stopLocalModel } from "../localModel";
import { modelRoutingView, syncSlotMode } from "../modelRouter";
import { privacyOn } from "../privacy";
import { screenTimeOverview, setScreenTimeDetail } from "../screentime";
import { runTool } from "../tools";
import { analyzeVision, capturePointerScreen, clearVisionContext, getVisionConfig, patchVisionConfig } from "../vision";
import { broadcast, type ClientMsg, send } from "./hub";

export async function onGetScreenTime(socket: WebSocket, msg: ClientMsg<"get_screen_time">) { send(socket, { type: "screen_time", payload: screenTimeOverview(7) }); return; }
export async function onSetScreenTimeDetail(socket: WebSocket, msg: ClientMsg<"set_screen_time_detail">) {
  setScreenTimeDetail(msg.payload.detailTitles);
  broadcast({ type: "screen_time", payload: screenTimeOverview(7) });
  return;
}
export async function onGetLocalModel(socket: WebSocket, msg: ClientMsg<"get_local_model">) { void localModelStatus().then((st) => send(socket, { type: "local_model", payload: st })); return; }
export async function onSetLocalModel(socket: WebSocket, msg: ClientMsg<"set_local_model">) {
  void (async () => {
    const p = msg.payload || {};
    if (typeof p.judgeOn === "boolean") {
      setLocalJudgeOn(p.judgeOn);
      syncSlotMode("fast_judge", p.judgeOn ? "local" : "cloud");
    }
    if (typeof p.privateViaCloud === "boolean") setPrivateViaCloud(p.privateViaCloud);
    if (typeof p.autostart === "boolean") {
      const r = await setAutostart(p.autostart);
      console.log(`[本机模型] 开机自启${p.autostart ? "开" : "关"}：${r.note}`);
    }
    if (p.action === "start" || p.action === "stop") {
      const r = p.action === "start" ? await startLocalModel() : await stopLocalModel();
      console.log(`[本机模型] ${p.action === "start" ? "启动" : "关闭"}：${r.note}`);
    }
    send(socket, { type: "local_model", payload: await localModelStatus() });
    broadcast({ type: "model_routing", payload: await modelRoutingView(p.action === "start" || p.action === "stop") });
  })();
  return;
}
export async function onGetVisionConfig(socket: WebSocket, msg: ClientMsg<"get_vision_config">) {
  send(socket, { type: "vision_config", payload: getVisionConfig() });
  send(socket, { type: "camera_ambient_status", payload: getPcAmbientStatus() });
  return;
}
export async function onSetVisionConfig(socket: WebSocket, msg: ClientMsg<"set_vision_config">) {
  try {
    const next = patchVisionConfig(msg.payload);
    broadcast({ type: "vision_config", payload: next });
    getActiveEdgeBridge()?.pushLocalSnapshot();
  }
  catch (error) { send(socket, { type: "vision_result", payload: { ok: false, error: error instanceof Error ? error.message : String(error) } }); }
  return;
}
export async function onVisionAnalyze(socket: WebSocket, msg: ClientMsg<"vision_analyze">) {
  try {
    const isCamera = msg.payload.camera === true || /摄像头/.test(msg.payload.sourceLabel || "");
    if (isCamera && privacyOn()) {
      send(socket, { type: "vision_result", payload: { ok: false, error: "隐私模式开着，已拦截摄像头画面（请在托盘关闭隐私模式后再试）。" } });
      return;
    }
    const label = msg.payload.sourceLabel || (isCamera ? "电脑摄像头（按需单帧）" : "手动截取的画面");
    const result = await runTool(
      "screen", label,
      () => analyzeVision(msg.payload.imageDataUrl, label, {
        ...(isCamera ? { cameraVia: "pc" as const } : {}),
        ...(msg.payload.prompt ? { prompt: msg.payload.prompt } : {}),
      }),
      { source: "manual", summarize: (r) => r.summary },
    );
    send(socket, { type: "vision_result", payload: { ok: true, result } });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[视觉] 分析失败：", detail);
    send(socket, { type: "vision_result", payload: { ok: false, error: detail } });
  }
  return;
}
export async function onVisionCaptureScreen(socket: WebSocket, msg: ClientMsg<"vision_capture_screen">) {
  try {
    const capture = await capturePointerScreen();
    send(socket, { type: "vision_capture", payload: { ok: true, ...capture } });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[视觉] 本地截图失败：", detail);
    send(socket, { type: "vision_capture", payload: { ok: false, error: detail } });
  }
  return;
}
export async function onClearVisionContext(socket: WebSocket, msg: ClientMsg<"clear_vision_context">) { clearVisionContext(); return; }
export async function onCameraCaptureReply(socket: WebSocket, msg: ClientMsg<"camera_capture_reply">) {
  void socket;
  resolvePcCameraSnap(msg.payload);
  return;
}
export async function onGetCameraDecisions(socket: WebSocket, msg: ClientMsg<"get_camera_decisions">) {
  void msg;
  send(socket, { type: "camera_decisions", payload: { items: listCameraDecisions(15) } });
  return;
}
export async function onCameraAmbientState(socket: WebSocket, msg: ClientMsg<"camera_ambient_state">) {
  setPcAmbientPreview(socket, msg.payload?.active === true, msg.payload?.scene ?? "auto", Date.now(), {
    host: msg.payload?.host,
    consolePreview: msg.payload?.consolePreview,
    error: msg.payload?.error,
  });
  return;
}
export async function onCameraAmbientSnap(socket: WebSocket, msg: ClientMsg<"camera_ambient_snap">) {
  const ok = requestPcAmbientForceSnap({
    prompt: msg.payload?.prompt,
    scene: msg.payload?.scene,
  });
  if (!ok) {
    send(socket, { type: "vision_result", payload: { ok: false, error: "当前没有正在运行的常驻摄像头会话（请先开启常驻桌前视觉或关闭隐私模式）。" } });
  }
  return;
}
export async function onCameraAmbientFrame(socket: WebSocket, msg: ClientMsg<"camera_ambient_frame">) {
  void socket;
  const p = msg.payload;
  if (!p?.imageDataUrl) return;
  void handleAmbientCameraFrame({
    imageDataUrl: p.imageDataUrl,
    via: "pc",
    sourceLabel: p.sourceLabel,
    trigger: p.trigger ?? "gaze_dwell",
    scene: p.scene ?? "auto",
    cueText: p.cueText,
    mandatory: p.mandatory === true,
    sensorSource: p.sensorSource ?? "visual_only",
  });
  return;
}
export async function onGetCameraAmbientNotes(socket: WebSocket, msg: ClientMsg<"get_camera_ambient_notes">) {
  void msg;
  send(socket, { type: "camera_ambient_notes", payload: { items: listCameraAmbientNotes(15) } });
  return;
}
export async function onGetOwnerFaceStatus(socket: WebSocket, msg: ClientMsg<"get_owner_face_status">) {
  void msg;
  send(socket, { type: "owner_face_status", payload: getOwnerFaceStatus() });
  return;
}
export async function onEnrollOwnerFace(socket: WebSocket, msg: ClientMsg<"enroll_owner_face">) {
  const imageDataUrl = msg.payload?.imageDataUrl || "";
  const r = await enrollOwnerFace(imageDataUrl, { replace: msg.payload?.replace === true });
  broadcast({
    type: "owner_face_status",
    payload: {
      ...r.status,
      ...(r.ok ? { notice: r.message } : { error: r.message }),
    },
  });
  void socket;
  return;
}
export async function onClearOwnerFace(socket: WebSocket, msg: ClientMsg<"clear_owner_face">) {
  void msg;
  void socket;
  const st = clearOwnerFace();
  broadcast({
    type: "owner_face_status",
    payload: { ...st, notice: "已彻底清除本机本人面部特征，视觉回到仅报「有人/无人」。" },
  });
  return;
}
export async function onLabelAmbientFace(socket: WebSocket, msg: ClientMsg<"label_ambient_face">) {
  void socket;
  const p = msg.payload;
  const r = await labelAmbientNotePerson({
    noteId: Number(p?.noteId),
    action: p?.action,
    personId: typeof p?.personId === "number" ? p.personId : undefined,
    newName: typeof p?.newName === "string" ? p.newName : undefined,
  });
  const st = getOwnerFaceStatus();
  broadcast({
    type: "owner_face_status",
    payload: { ...st, ...(r.ok ? { notice: r.message } : { error: r.message }) },
  });
  return;
}
