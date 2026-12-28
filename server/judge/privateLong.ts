import type { JudgeChat, JudgeRequest } from "./JudgeChat";
import type { ModelSlotId } from "../../shared/protocol";
import { CHAT_MODEL } from "../llm";
import { localJudgeOn, privateViaCloudOn } from "../localModel";
import { ollamaNativeChat, resolveSlotPlan, slotChat } from "../modelRouter";
import { privacyOn } from "../privacy";

export async function localLongJudgeForSlot(slot: ModelSlotId, req: JudgeRequest): Promise<string> {
  return ollamaNativeChat({
    slot,
    localOnly: true,
    format: "json",
    temperature: 0,
    maxTokens: req.maxTokens,
    timeoutMs: 120_000,
    messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
  });
}

export const localLongJudge: JudgeChat = (req) => localLongJudgeForSlot("extract", req);

export const privateLongJudge: JudgeChat = async (req) => {
  const local = () => localLongJudge(req);
  if (privacyOn() || !privateViaCloudOn()) return local();
  const plan = resolveSlotPlan("extract");
  if (plan.lockedLocal) return local();
  if (plan.primary.mode === "local") {
    try { return await local(); }
    catch (e) {
      if (!plan.fallback || plan.fallback.mode !== "cloud" || !plan.fallback.apiKey) throw e;
    }
  }
  try {
    const system = /\bJSON\b/i.test(req.system) ? req.system : req.system + "\n只返回一个 JSON 对象。";
    const r = await slotChat("extract", {
      model: CHAT_MODEL, temperature: 0, max_tokens: req.maxTokens, response_format: { type: "json_object" },
      messages: [{ role: "system", content: system }, { role: "user", content: req.user }],
    });
    return String(r.choices?.[0]?.message?.content ?? "").trim();
  } catch (e) { if (localJudgeOn()) return local(); throw e; }
};
