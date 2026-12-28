import OpenAI from "openai";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import { visionSlotCandidates } from "../modelRouter";
import { privacyOn } from "../privacy";
import { parseRichPlannedAction } from "./stepLedger";
import type {
  GuideAnnotation,
  PlannedGuiAction,
  ResumeHandoffBriefing,
  ScreenRect,
  UiaSnapshot,
  WindowCaptureResult,
} from "./types";

export const UIA_SPARSE_THRESHOLD = 5;

export interface VlmLocateOutput {
  done: boolean;
  summary?: string;
  annotation?: Omit<GuideAnnotation, "id" | "stepIndex" | "createdAt">;
  providerTag?: string;
}

export type VlmCallFn = (params: {
  system: string;
  user: string;
  jpegBase64: string;
}) => Promise<{ raw: string; tag: string } | null>;

export function countWindowInteractiveControls(snap: UiaSnapshot): number {
  return snap.controls.filter(
    (c) =>
      c.role !== "taskbar_button"
      && c.role !== "document"
      && c.rect.w >= 8
      && c.rect.h >= 8
      && Boolean(c.name || c.automationId),
  ).length;
}

export function shouldTriggerVisualFallback(params: {
  snap: UiaSnapshot | null;
  uiaPicked: boolean;
  previousUiaNoEffect?: boolean;
}): { trigger: boolean; reason: string } {
  const { snap, uiaPicked, previousUiaNoEffect } = params;
  if (!snap || snap.skippedOwnWindow) return { trigger: false, reason: "no_target_window" };
  if (snap.sensitiveReason) return { trigger: false, reason: "sensitive_window_blocked" };
  if (snap.focused?.isPassword) return { trigger: false, reason: "password_focus_blocked" };
  if (previousUiaNoEffect) return { trigger: true, reason: "previous_uia_no_effect" };
  const inWindowCount = countWindowInteractiveControls(snap);
  if (!uiaPicked) {
    return { trigger: true, reason: inWindowCount < UIA_SPARSE_THRESHOLD ? "uia_sparse_and_unmatched" : "uia_unmatched" };
  }
  if (inWindowCount < UIA_SPARSE_THRESHOLD) {
    return { trigger: true, reason: `uia_sparse_${inWindowCount}` };
  }
  return { trigger: false, reason: "uia_sufficient" };
}

export function mapNormalizedCoordsToScreen(
  origRect: ScreenRect,
  coords: { box?: readonly number[]; point?: readonly number[] },
): ScreenRect | null {
  if (origRect.w < 24 || origRect.h < 24) return null;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const normVal = (v: number) => (v > 1 ? v / 1000 : v);

  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;

  if (Array.isArray(coords.box) && coords.box.length === 4 && coords.box.every((n) => Number.isFinite(Number(n)))) {
    const [bx1, by1, bx2, by2] = coords.box.map((n) => clamp01(normVal(Number(n))));
    x1 = origRect.x + Math.round(Math.min(bx1, bx2) * origRect.w);
    y1 = origRect.y + Math.round(Math.min(by1, by2) * origRect.h);
    x2 = origRect.x + Math.round(Math.max(bx1, bx2) * origRect.w);
    y2 = origRect.y + Math.round(Math.max(by1, by2) * origRect.h);
  } else if (Array.isArray(coords.point) && coords.point.length === 2 && coords.point.every((n) => Number.isFinite(Number(n)))) {
    const [px, py] = coords.point.map((n) => clamp01(normVal(Number(n))));
    const cx = origRect.x + Math.round(px * origRect.w);
    const cy = origRect.y + Math.round(py * origRect.h);
    x1 = cx - 28;
    y1 = cy - 18;
    x2 = cx + 28;
    y2 = cy + 18;
  } else {
    return null;
  }

  let w = Math.max(32, x2 - x1);
  let h = Math.max(26, y2 - y1);
  if (w > origRect.w * 0.85 && h > origRect.h * 0.85) {
    const cx = Math.round((x1 + x2) / 2);
    const cy = Math.round((y1 + y2) / 2);
    w = 64;
    h = 36;
    x1 = cx - 32;
    y1 = cy - 18;
  }
  const left = Math.max(origRect.x, Math.min(origRect.x + origRect.w - w, x1));
  const top = Math.max(origRect.y, Math.min(origRect.y + origRect.h - h, y1));
  return { x: left, y: top, w, h };
}

async function defaultVlmCall(params: {
  system: string;
  user: string;
  jpegBase64: string;
}): Promise<{ raw: string; tag: string } | null> {
  if (privacyOn()) return null;
  const plan = visionSlotCandidates();
  const targets = [...plan.cloudTargets];
  if (!targets.length && process.env.SILICONFLOW_API_KEY?.trim()) {
    targets.push({
      baseUrl: (process.env.SILICONFLOW_BASE_URL?.trim() || "https://api.siliconflow.cn/v1").replace(/\/+$/, ""),
      apiKey: process.env.SILICONFLOW_API_KEY.trim(),
      model: process.env.PARTITA_VISION_SF_MODEL?.trim() || "Qwen/Qwen3-VL-30B-A3B-Instruct",
      tag: "硅基流动·VLM",
    });
  }
  const dataUrl = `data:image/jpeg;base64,${params.jpegBase64}`;
  for (const t of targets) {
    try {
      const client = new OpenAI({ apiKey: t.apiKey, baseURL: t.baseUrl, timeout: 14_000 });
      const res = await client.chat.completions.create({
        model: t.model,
        temperature: 0,
        max_tokens: 240,
        messages: [
          { role: "system", content: params.system },
          {
            role: "user",
            content: [
              { type: "text", text: params.user },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
      });
      const raw = String(res.choices?.[0]?.message?.content ?? "").trim();
      if (raw) return { raw, tag: t.tag };
    } catch (e) {
      console.warn(`[桌面视觉兜底] ${t.tag} 调用失败：`, e instanceof Error ? e.message : e);
    }
  }
  return null;
}

export async function locateTargetWithVlm(params: {
  goal: string;
  snap: UiaSnapshot;
  capture: WindowCaptureResult;
  briefing: ResumeHandoffBriefing | null;
  stepHistoryPrompt?: string;
  vlmCall?: VlmCallFn;
}): Promise<VlmLocateOutput | null> {
  const { goal, snap, capture, briefing, stepHistoryPrompt } = params;
  if (!capture.ok || !capture.jpegBase64 || !capture.origRect) return null;
  if (snap.sensitiveReason || snap.focused?.isPassword) return null;

  const system = `你是 Windows 桌面界面视觉定位器（L2 视觉兜底）。你会收到当前活动窗口的裁剪截图。
请找到完成用户目标所需的【最关键的下一步按钮/输入框/入口】在这张截图里的归一化位置（左上角为 [0,0]，右下角为 [1000,1000]）。
规则：
1. 若截图显示用户目标已经完成，返回 {"done":true,"summary":"一句话说明已完成"}；
2. 否则返回精确的目标边界框 box（[x1,y1,x2,y2]，整数 0~1000）或中心点 point（[x,y]），绝不要框选整张截图；
3. 如果目标入口可能在长页面下方/上方，可返回 action="scroll" 与 delta(-480向下/480向上)；如需输入后回车，写 pressEnter:true；如需快捷键，写 action="key" 与 key(如 ctrl+f/ctrl+l/enter/escape)；
4. 如果画面里确实看不到目标入口且滚动也无助于发现，返回 {"done":false,"found":false}；
5. 严格遵守【本轮已执行步骤】里的未生效记录，绝对不要重复点击刚失败的原区域；
6. 只输出合法 JSON，不要 Markdown：
{"done":false,"found":true,"box":[x1,y1,x2,y2],"action":"click|double_click|right_click|type|key|scroll","text":"仅type时填写","pressEnter":false,"key":"仅key时填写","delta":-480,"label":"按钮简短名(<=14字)","hint":"一句话指引(<=28字)"}`;

  const user = [
    `目标：${goal}`,
    `当前窗口：${snap.app}｜${snap.title}`,
    stepHistoryPrompt || "",
    briefing ? briefing.promptSummary : "",
    "请仅依据这张窗口截图与步骤记录定位下一步目标。",
  ].filter(Boolean).join("\n");

  const call = params.vlmCall ?? defaultVlmCall;
  const resp = await call({ system, user, jpegBase64: capture.jpegBase64 });
  if (!resp?.raw) return null;

  const parsed = parseJudgeJson<{
    done?: boolean;
    found?: boolean;
    summary?: string;
    box?: number[];
    point?: number[];
    action?: string;
    text?: string;
    pressEnter?: boolean;
    key?: string;
    delta?: number;
    label?: string;
    hint?: string;
  }>(resp.raw);

  if (parsed.done === true) {
    return { done: true, summary: String(parsed.summary || "目标已完成").trim().slice(0, 40), providerTag: resp.tag };
  }
  if (parsed.found === false) return null;

  const rawAct = String(parsed.action || "click").toLowerCase();
  const mappedRect = mapNormalizedCoordsToScreen(capture.origRect, { box: parsed.box, point: parsed.point });
  const fallbackCenterRect: ScreenRect = {
    x: capture.origRect.x + Math.round(capture.origRect.w / 2) - 40,
    y: capture.origRect.y + Math.round(capture.origRect.h / 2) - 24,
    w: 80,
    h: 48,
  };
  const rect = mappedRect ?? (rawAct === "scroll" || rawAct === "key" ? fallbackCenterRect : null);
  if (!rect) return null;

  const plannedAction: PlannedGuiAction = parseRichPlannedAction({
    rawAction: parsed.action,
    rect,
    text: parsed.text,
    pressEnter: parsed.pressEnter,
    key: parsed.key,
    delta: parsed.delta,
  });

  return {
    done: false,
    providerTag: resp.tag,
    annotation: {
      label: String(parsed.label || "目标入口").trim().slice(0, 18),
      hint: String(parsed.hint || "视觉定位到此区域，可点击或操作").trim().slice(0, 36),
      role: "vlm_target",
      rect,
      monitorRect: snap.monitorRect,
      style: "ring",
      source: "vlm_l2",
      plannedAction,
      execPhase: "idle",
    },
  };
}
