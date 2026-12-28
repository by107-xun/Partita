import { CHAT_MODEL, slotChat } from "../llm";
import { overlap } from "../observed/revise";
import { hitsForPrompt, webSearch, type SearchHit } from "../search";
import { rhetorical } from "../goals/prepared";

export interface LiveAnswer { q: string; a: string }

export function livePrompt(tail: string, context: string, scene: string, hits: readonly SearchHit[]): string {
  return `${scene}现场的实时语音转写（错字多、没标点）。
前面在说：${context || "（没有）"}
刚说完的一截：「${tail}」

结合前文补全省略的主语和专业词。老师要求解释、比较、举例，或请同学说明原因，也算内容题。只在前文能明确指向一个主题时补全指代，不要凭空添加对象。刚说完的这截是否向大家提出了有实际内容、可以回答的问题？
不算：口头禅（对不对 / 懂了吗 / 有没有问题）、问现场的人和事（在哪个教室 / 哪一组 / 找哪个老师 / 签到 / 几点下课）、问人的私事、听不出在问什么的。
是 → 一句话答（25 字以内，手机上一眼看完），依据下面搜到的；搜到的对不上时，只有公认的课本常识才能照常识答、末尾加「（不确定）」。
★ 不许编：现场才知道的事（教室号、人名、安排）网上不会有，一律回空。
只输出 JSON：{"q":"<改写通顺的问题>","a":"<答案>"}；不是就 {"q":"","a":""}
${hits.length ? `搜到的：\n${hitsForPrompt([...hits], 3, 160)}` : "（没搜到）"}`;
}

const NO_ANSWER = /无法确认|无法回答|无法判断|未涉及|没有提到|未提及|搜索结果|搜到的|不清楚|不知道/;

export function judgeLiveReply(raw: string, tail: string, context: string): { answer: LiveAnswer } | { why: string; q?: string } {
  let q = "", a = "";
  try {
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { q?: unknown; a?: unknown };
    q = String(j.q ?? "").trim().slice(0, 80); a = String(j.a ?? "").trim().slice(0, 80);
  } catch { return { why: "模型回的不是 JSON" }; }
  if (!q || !a) return { why: "模型判不是能答的提问" };
  if (NO_ANSWER.test(a)) return { why: "模型答不上来", q };
  if (rhetorical(q)) return { why: "只是口头禅", q };
  if (overlap(q, `${context}${tail}`) < 0.3 || overlap(q, tail) === 0) return { why: "模型改写的问题跟听到的对不上", q };
  return { answer: { q, a } };
}

export function parseLiveAnswer(raw: string, tail: string, context: string): LiveAnswer | null {
  const v = judgeLiveReply(raw, tail, context);
  return "answer" in v ? v.answer : null;
}

export const LIVE_CALLS_PER_HOUR = 240;
const calls: number[] = [];
export function underLiveFuse(now: number, log: number[] = calls): boolean {
  while (log.length && now - log[0] > 3600_000) log.shift();
  if (log.length >= LIVE_CALLS_PER_HOUR) return false;
  log.push(now);
  return true;
}

export async function answerLive(tail: string, context: string, scene: string, now = Date.now()): Promise<LiveAnswer | null> {
  if (!underLiveFuse(now)) { console.log("[实时答题] 没答：这一小时问模型的次数到上限了"); return null; }
  const hits = await webSearch(`${context.slice(-30)}${tail}`.slice(-60), 3, tail).catch(() => [] as SearchHit[]);
  const r = await slotChat("live_answer", { model: CHAT_MODEL, temperature: 0.2, max_tokens: 120, messages: [{ role: "user", content: livePrompt(tail, context, scene, hits) }] });
  const v = judgeLiveReply(String(r.choices?.[0]?.message?.content ?? ""), tail, context);
  if ("answer" in v) return v.answer;
  console.log(`[实时答题] 没答：${v.why}｜听到「${tail.slice(-40)}」${v.q ? `｜它改写成「${v.q}」` : ""}｜搜到 ${hits.length} 条`);
  return null;
}
