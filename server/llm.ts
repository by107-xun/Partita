import OpenAI from "openai";
import type { JudgeChat } from "./judge/JudgeChat";
import { type LocalPicker, localJudgeConfig, makeLocalJudge, makeLocalPicker, withFallback } from "./judge/LocalJudge";
import { privateViaCloudOn, localJudgeOn } from "./localModel";
import { privacyOn } from "./privacy";
import { type Pick as JudgePick, textOnly } from "./judge/pick";
import { recordJudgeConfidenceSample } from "./judge/calibration";
import { recordUsage } from "./memory";
import { getProviderApiKey, onModelRoutingChanged, resolveSlotPlan, slotChat, type SlotChatOptions } from "./modelRouter";
import { neutralizeMasterWordForLLM } from "./userAddressing";
export { slotChat };

export let apiKey = process.env.DEEPSEEK_API_KEY;
export const CHAT_BASE_URL = "https://api.deepseek.com";
export const CHAT_MODEL = process.env.CHAT_MODEL ?? "deepseek-chat";

export async function dchat(
  params: any,
  options?: Pick<SlotChatOptions, "maxRetries" | "timeout" | "caller" | "priority" | "noFallback" | "skipUsage">,
): Promise<any> {
  const safeParams = Array.isArray(params?.messages)
    ? {
        ...params,
        messages: params.messages.map((m: any) =>
          m && m.role === "system" && typeof m.content === "string"
            ? { ...m, content: neutralizeMasterWordForLLM(m.content) }
            : m,
        ),
      }
    : params;
  return slotChat("chat", safeParams, options as SlotChatOptions);
}
export const cloudJudge: JudgeChat = async (req) => {
  const r: any = await dchat({
    model: CHAT_MODEL,
    temperature: req.temperature ?? 0,
    max_tokens: req.maxTokens,
    ...(req.json ? { response_format: { type: "json_object" } } : {}),
    messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
  }, {
    caller: req.interactive ? "cloud_judge_interactive" : "cloud_judge",
    priority: req.interactive ? "interactive" : "background_core",
    ...(req.timeoutMs !== undefined ? { timeout: req.timeoutMs } : req.interactive ? { timeout: 4500 } : {}),
    ...(req.interactive ? { maxRetries: 0 } : {}),
  });
  return (r.choices?.[0]?.message?.content ?? "").trim();
};

export const fastRouteJudge: JudgeChat = async (req) => {
  const plan = resolveSlotPlan("fast_judge");
  const isSilicon = plan.primary.providerId === "siliconflow";
  if (plan.primary.mode === "cloud" && plan.primary.apiKey && !(isSilicon && siliconResting())) {
    try {
      const r: any = await slotChat("fast_judge", {
        temperature: req.temperature ?? 0,
        max_tokens: req.maxTokens,
        ...(req.json ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
      }, { caller: "route_fast_judge", priority: "interactive", timeout: req.timeoutMs ?? 2200, maxRetries: 0, noFallback: true });
      const text = (r.choices?.[0]?.message?.content ?? "").trim();
      if (text) {
        if (isSilicon) noteSiliconResult(true);
        return text;
      }
    } catch {
      if (isSilicon) {
        const tripped = noteSiliconResult(false);
        if (tripped) console.warn(`[判断器] 硅基流动连续 ${SILICON_FAILS_TO_REST} 次失败/超时，自动熔断 ${SILICON_REST_MS / 60000} 分钟（期间路由 0ms 直走主模型）`);
      }
    }
  }
  const r: any = await dchat({
    model: CHAT_MODEL,
    temperature: req.temperature ?? 0,
    max_tokens: req.maxTokens,
    ...(req.json ? { response_format: { type: "json_object" } } : {}),
    messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
  }, { caller: "route_cloud_fallback", priority: "interactive", timeout: 3600, maxRetries: 0 });
  return (r.choices?.[0]?.message?.content ?? "").trim();
};

export const bgFastJudge: JudgeChat = async (req) => {
  const r: any = await slotChat("fast_judge", {
    temperature: req.temperature ?? 0,
    max_tokens: req.maxTokens,
    ...(req.json ? { response_format: { type: "json_object" } } : {}),
    messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
  }, { timeout: 10_000, maxRetries: 0, noFallback: true, priority: "background_low", caller: "bg_fast_judge" });
  return (r.choices?.[0]?.message?.content ?? "").trim();
};

export function makeSlotJudge(
  slotId: "fast_judge" | "extract" | "social_todo" | "quest_review" | "live_answer",
  caller?: string,
  priority?: SlotChatOptions["priority"],
): JudgeChat {
  return async (req) => {
    const r: any = await slotChat(slotId, {
      model: CHAT_MODEL,
      temperature: req.temperature ?? 0,
      max_tokens: req.maxTokens,
      ...(req.json ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
    }, { caller: caller || slotId, ...(priority ? { priority } : {}) });
    return (r.choices?.[0]?.message?.content ?? "").trim();
  };
}
export const SILICON_JUDGE_MODEL = process.env.PARTITA_SILICON_JUDGE_MODEL?.trim() || "Qwen/Qwen3.5-4B";
export const SILICON_JUDGE_TIMEOUT_MS = 2200;
export const SILICON_FAILS_TO_REST = 2;
export const SILICON_REST_MS = 5 * 60_000;
let siliconFails = 0;
let siliconRestUntil = 0;
export function siliconResting(now = Date.now()): boolean { return now < siliconRestUntil; }
export function noteSiliconResult(ok: boolean, now = Date.now()): boolean {
  if (ok) { siliconFails = 0; return false; }
  if (++siliconFails < SILICON_FAILS_TO_REST) return false;
  siliconFails = 0;
  siliconRestUntil = now + SILICON_REST_MS;
  return true;
}
export function resetSiliconRest(): void { siliconFails = 0; siliconRestUntil = 0; }
function makeSilicon(): OpenAI | null {
  const key = process.env.SILICONFLOW_API_KEY?.trim();
  return key && process.env.PARTITA_SILICON_JUDGE !== "0"
    ? new OpenAI({ apiKey: key, baseURL: "https://api.siliconflow.cn/v1", timeout: SILICON_JUDGE_TIMEOUT_MS, maxRetries: 0 })
    : null;
}
let silicon = makeSilicon();
export function siliconOn(): boolean { return !!silicon; }
export function reloadLlmKeys(): void {
  apiKey = getProviderApiKey("deepseek") || process.env.DEEPSEEK_API_KEY;
  silicon = makeSilicon();
  siliconWarned = false;
  resetSiliconRest();
}
onModelRoutingChanged(() => reloadLlmKeys());
export const siliconJudge: JudgeChat = async (req) => {
  if (!silicon) throw new Error("没配硅基流动");
  if (siliconResting()) throw new Error("硅基流动熔断冷却中，直走主模型");
  try {
    const r: any = await silicon.chat.completions.create({
      model: SILICON_JUDGE_MODEL, temperature: req.temperature ?? 0, max_tokens: req.maxTokens,
      enable_thinking: false,
      ...(req.json ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
    } as any);
    noteSiliconResult(true);
    return (r.choices?.[0]?.message?.content ?? "").trim();
  } catch (e) {
    const tripped = noteSiliconResult(false);
    if (tripped) console.warn(`[判断器] 硅基流动连续 ${SILICON_FAILS_TO_REST} 次失败/超时，自动熔断 ${SILICON_REST_MS / 60000} 分钟（期间 0ms 直走 DeepSeek）`);
    throw e;
  }
};
let siliconWarned = false;
const siliconThenDeepseek = withFallback(siliconJudge, cloudJudge, (e) => {
  if (siliconWarned) return;
  siliconWarned = true;
  console.warn(`[判断器] 硅基流动没答上来，这次交给 DeepSeek：${e instanceof Error ? e.message : String(e)}`);
});
const cloudChain: JudgeChat = async (req) => {
  const plan = resolveSlotPlan("fast_judge");
  const cloudTarget = plan.primary.mode === "cloud" && plan.primary.apiKey
    ? plan.primary
    : (plan.fallback?.mode === "cloud" && plan.fallback.apiKey ? plan.fallback : null);
  if (cloudTarget && cloudTarget.providerId !== "deepseek" && cloudTarget.providerId !== "siliconflow") {
    try {
      const r: any = await slotChat("fast_judge", {
        model: cloudTarget.model,
        temperature: req.temperature ?? 0,
        max_tokens: req.maxTokens,
        ...(req.json ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
      });
      return (r.choices?.[0]?.message?.content ?? "").trim();
    } catch {  }
  }
  return (silicon ? siliconThenDeepseek : cloudJudge)(req);
};

const localCfg = localJudgeConfig();
let localJudgeWarned = false;
function liveLocalJudge(modelOverride?: string, baseUrlOverride?: string): JudgeChat {
  const base = localJudgeConfig();
  const host = baseUrlOverride ? baseUrlOverride.replace(/\/v1\/?$/i, "") : base.host;
  return makeLocalJudge({
    ...base,
    ...(modelOverride ? { model: modelOverride } : {}),
    ...(host ? { host } : {}),
  });
}
export const judgeChat: JudgeChat = async (req) => {
  const plan = resolveSlotPlan("fast_judge");
  const lockedLocal = plan.lockedLocal || privacyOn();
  if (lockedLocal) {
    const m = plan.primary.mode === "local" ? plan.primary.model : undefined;
    const h = plan.primary.mode === "local" ? plan.primary.baseUrl : undefined;
    return liveLocalJudge(m, h)(req);
  }
  if (plan.primary.mode === "local") {
    const local = liveLocalJudge(plan.primary.model, plan.primary.baseUrl);
    if (!plan.fallback) return local(req);
    return withFallback(local, cloudChain, (e) => {
      if (localJudgeWarned) return;
      localJudgeWarned = true;
      console.warn(`[判断器] 本机小模型没答上来，这次回退云端：${e instanceof Error ? e.message : String(e)}`);
    })(req);
  }
  if (plan.primary.mode === "cloud" && plan.primary.apiKey) {
    const isSilicon = plan.primary.providerId === "siliconflow";
    if (isSilicon && siliconResting()) {
      return cloudJudge(req);
    }
    const timeout = req.timeoutMs ?? (req.interactive ? 2400 : 6000);
    return slotChat("fast_judge", {
      model: plan.primary.model,
      temperature: req.temperature ?? 0,
      max_tokens: req.maxTokens,
      ...(req.json ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
    }, {
      caller: req.interactive ? "interactive_judge" : "judge_chat",
      priority: req.interactive ? "interactive" : "background_core",
      timeout,
      maxRetries: 0,
      noFallback: !localJudgeOn(),
    }).then((r: any) => {
      if (isSilicon) noteSiliconResult(true);
      return String(r?.choices?.[0]?.message?.content ?? "").trim();
    }).catch((err) => {
      if (isSilicon) {
        const tripped = noteSiliconResult(false);
        if (tripped) console.warn(`[判断器] 硅基流动连续 ${SILICON_FAILS_TO_REST} 次失败/超时，自动熔断 ${SILICON_REST_MS / 60000} 分钟（期间 0ms 直走 DeepSeek）`);
        if (!siliconWarned) {
          siliconWarned = true;
          console.warn(`[判断器] 硅基流动没答上来，这次交给 DeepSeek：${err instanceof Error ? err.message : String(err)}`);
        }
        return cloudJudge(req);
      }
      return cloudChain(req);
    });
  }
  if (localJudgeOn()) {
    return withFallback(liveLocalJudge(), cloudChain, (e) => {
      if (localJudgeWarned) return;
      localJudgeWarned = true;
      console.warn(`[判断器] 本机小模型没答上来，这次回退云端：${e instanceof Error ? e.message : String(e)}`);
    })(req);
  }
  return cloudChain(req);
};

export const interactiveJudgeChat: JudgeChat = (req) => judgeChat({ ...req, interactive: true });

export const localOnlyJudge: JudgeChat = (req) => {
  const plan = resolveSlotPlan("fast_judge", { localOnly: true });
  return liveLocalJudge(plan.primary.mode === "local" ? plan.primary.model : undefined, plan.primary.mode === "local" ? plan.primary.baseUrl : undefined)(req);
};

export function judgeChatFor(othersAround: boolean): JudgeChat {
  return othersAround ? privateJudge : judgeChat;
}

export const privateJudge: JudgeChat = privateJudgeOf(cloudChain, localOnlyJudge, privateViaCloudOn);

export function privateJudgeOf(cloud: JudgeChat, local: JudgeChat, viaCloud: () => boolean): JudgeChat {
  return async (req) => (viaCloud() ? withFallback(cloud, local)(req) : local(req));
}

export const JUDGE_CONFIDENCE_ON = process.env.PARTITA_JUDGE_CONFIDENCE !== "0";

export const localPicker: LocalPicker = makeLocalPicker(localCfg);

export async function pickerWithCloud<T extends string>(
  req: { system: string; user: string; options: readonly T[]; fallback: T; topK?: number },
): Promise<JudgePick<T>> {
  const plan = resolveSlotPlan("fast_judge");
  const lockedLocal = plan.lockedLocal || privacyOn();
  if (lockedLocal || localJudgeOn()) {
    try { return await localPicker(req); } catch {
      if (lockedLocal) return textOnly(req.fallback);
    }
  }
  if (lockedLocal) return textOnly(req.fallback);
  const said = (await cloudChain({ system: req.system, user: req.user, maxTokens: 8, temperature: 0 })).trim().toUpperCase();
  const hit = req.options.find((o) => said.includes(o.toUpperCase()));
  return textOnly(hit ?? req.fallback);
}

export function logJudgeConfidence<T extends string>(
  tag: string, system: string, user: string, options: readonly T[], fallback: T, textVerdict: string,
): void {
  if (!JUDGE_CONFIDENCE_ON || !localCfg.enabled) return;
  void localPicker({ system, user, options, fallback })
    .then((g) => {
      const agree = g.best === textVerdict ? "＝" : "≠";
      const conf = g.confidence === null ? "不知道" : g.confidence.toFixed(3);
      const dist = g.p ? Object.entries(g.p).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(" ") : "—";
      recordJudgeConfidenceSample({
        tag,
        textVerdict,
        distBest: g.best,
        agree: g.best === textVerdict,
        confidence: g.confidence,
        mass: g.mass,
        from: g.from,
      });
      console.log(`[把握·${tag}] 「${user.slice(-40)}」 文字=${textVerdict} ${agree} 分布=${g.best}`
        + `｜把握 ${conf}（${g.from}）｜${dist}`);
    })
    .catch(() => {  });
}
