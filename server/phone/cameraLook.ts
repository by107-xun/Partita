import crypto from "node:crypto";
import type { VisionResult } from "../../shared/protocol";
import { getActiveEdgeBridge } from "../edge/bridge";
import { privacyOn } from "../privacy";
import { runTool } from "../tools";
import { analyzeVision } from "../vision";
import { recordItemsFromVisualObservation } from "../vision/itemLocationMemory";
import { livePhoneSessions, liveWatchSessions } from "./session";

const MAX_PHONE_CAMERA_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

export interface PhoneCameraLookInput {
  mime?: string;
  data: Buffer;
  prompt?: string;
  viaLabel?: string;
}

export function formatCameraLookReply(result: Pick<VisionResult, "summary" | "text" | "uncertainties">): string {
  const parts: string[] = [];
  const summary = String(result.summary || "").trim();
  if (summary) parts.push(summary);
  const text = String(result.text || "").trim();
  if (text && !summary.includes(text.slice(0, 16))) {
    parts.push(`画面上的字：${text.slice(0, 220)}${text.length > 220 ? "…" : ""}`);
  }
  const unc = (result.uncertainties ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 2);
  if (unc.length) parts.push(`拿不准：${unc.join("；")}`);
  return parts.join("\n") || "已看到这一帧画面。";
}

export async function handlePhoneCameraLook(
  input: PhoneCameraLookInput,
  reply: (text: string) => void,
  deps: {
    analyze?: (dataUrl: string, sourceLabel: string, opts: { cameraVia: "phone"; prompt?: string }) => Promise<VisionResult>;
  } = {},
): Promise<{ ok: boolean; reply: string }> {
  if (privacyOn()) {
    const msg = "隐私模式开着，手机摄像头画面已拦截（请在电脑托盘关闭隐私模式后再试）。";
    reply(msg);
    return { ok: false, reply: msg };
  }
  const buf = input.data;
  if (!buf || buf.length === 0) {
    const msg = "没收到画面内容，请重新拍一帧试试。";
    reply(msg);
    return { ok: false, reply: msg };
  }
  if (buf.length > MAX_PHONE_CAMERA_BYTES) {
    const msg = "这张照片太大了（超过 2MB），请重试。";
    reply(msg);
    return { ok: false, reply: msg };
  }
  const rawMime = String(input.mime || "image/jpeg").toLowerCase().trim();
  const mime = ALLOWED_MIME.has(rawMime) ? (rawMime === "image/jpg" ? "image/jpeg" : rawMime) : "image/jpeg";
  const prompt = String(input.prompt || "").trim().slice(0, 240);
  const label = `手机摄像头（按需单帧${input.viaLabel ? `·${input.viaLabel}` : ""}）`;
  const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;

  try {
    const analyzeFn = deps.analyze ?? analyzeVision;
    const result = await runTool(
      "screen",
      label,
      () => analyzeFn(dataUrl, label, { cameraVia: "phone", ...(prompt ? { prompt } : {}) }),
      { source: "manual", summarize: (r) => r.summary },
    );
    if (result.sensitive) {
      const msg = "这一帧画面包含敏感隐私内容，已自动跳过外推与记录。";
      reply(msg);
      return { ok: true, reply: msg };
    }
    const text = formatCameraLookReply(result);
    reply(text);
    const now = Date.now();
    try {
      recordItemsFromVisualObservation({
        title: prompt || undefined,
        summary: result.summary,
        text: result.text,
        via: "phone",
        imageDataUrl: dataUrl,
        nowMs: now,
      });
    } catch {  }
    for (const w of liveWatchSessions()) {
      w.send({
        type: "camera_ambient_note",
        id: Math.floor(now % 1_000_000_000),
        at: now,
        title: prompt ? prompt.slice(0, 16) : "手机镜头结果",
        summary: result.summary.slice(0, 260),
        ...(result.text ? { text: result.text.slice(0, 200) } : {}),
        scene: "auto",
        trigger: "command",
        mandatory: true,
      });
    }
    return { ok: true, reply: text };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    console.warn("[手机·镜头] 画面分析失败：", detail);
    const msg = `没能看清这一帧：${detail}`;
    reply(msg);
    return { ok: false, reply: msg };
  }
}

export function sendPhoneCameraRequest(goal: string, prompt: string, auto: boolean): { ok: boolean; via?: "lan" | "relay" | "cloud"; id?: string } {
  if (privacyOn()) return { ok: false };
  const id = `camreq_${crypto.randomBytes(6).toString("hex")}`;
  const cleanGoal = String(goal || "眼前画面").trim().slice(0, 80);
  const cleanPrompt = String(prompt || "").trim().slice(0, 240);
  const live = livePhoneSessions().filter((s) => !s.closed && s.deviceKind !== "watch");
  if (live.length) {
    const target = live.reduce((a, b) => (b.lastSeenAt > a.lastSeenAt ? b : a));
    target.send({ type: "camera_request", id, goal: cleanGoal, ...(cleanPrompt ? { prompt: cleanPrompt } : {}), auto });
    return { ok: true, via: target.via, id };
  }
  const bridge = getActiveEdgeBridge();
  if (bridge && bridge.cloudOnlinePhones().length) {
    const sent = bridge.sendPhoneCameraRequest({ id, goal: cleanGoal, ...(cleanPrompt ? { prompt: cleanPrompt } : {}), auto });
    if (sent) return { ok: true, via: "cloud", id };
  }
  return { ok: false };
}
