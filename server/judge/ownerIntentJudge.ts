import type { OwnerStateView } from "../../shared/behavior/BehaviorTypes";
import type { LocalPicker } from "./LocalJudge";
import type { JudgeChat } from "./JudgeChat";

export const INTENT_MIN_CONFIDENCE = 0.6;

export const GUESS_COOLDOWN_MS = 10 * 60_000;

const MIN_CLUE_CHARS = 20;

export interface IntentClues {
  ownerState: OwnerStateView;
  recentOwnerLines: string[];
}

export function worthGuessingIntent(c: IntentClues, lastGuessAt: number, now: number): boolean {
  if (now - lastGuessAt < GUESS_COOLDOWN_MS) return false;
  if (c.ownerState.basis === "none" || !c.ownerState.label) return false;
  const text = c.recentOwnerLines.join("").trim();
  return text.length >= MIN_CLUE_CHARS;
}

export function cluesText(c: IntentClues): string {
  const how = c.ownerState.basis === "said" ? "他自己说的"
    : c.ownerState.basis === "heard" ? "从他电脑里放出来的声音听出来的（哪个程序在出声）"
    : "从他电脑上探到的（只有粗类别）";
  return [
    `【他此刻在做什么】${c.ownerState.label}（${how}）`,
    "【他最近说过的话】",
    ...c.recentOwnerLines.map((l) => `· ${l}`),
  ].join("\n");
}

const norm = (s: string): string => s.replace(/[\s，。、,.!！?？"'「」『』（）()【】·•\-—:：]/g, "");

export function evidenceHolds(evidence: unknown, clues: string): boolean {
  const e = typeof evidence === "string" ? norm(evidence) : "";
  if (e.length < 4) return false;
  return norm(clues).includes(e);
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export const INTENT_MAX_EVIDENCE_CHARS = envInt("PARTITA_INTENT_MAX_EVIDENCE_CHARS", 48, 0, 400);

export function cleanGuess(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = raw.trim().replace(/^["'「『]|["'」』]$/g, "").trim();
  if (s.length < 2 || s.length > 30) return "";
  return s;
}

const HAS_SYS = `你在帮一个桌面虚拟伙伴判一件事：**从下面这些线索，看得出主人在朝某个目标使劲吗？**
只回一个词。

YES —— 线索里有**具体的迹象**，能看出他在做的这件事是为了达成什么
· 他说过要交报告 / 要做个 PPT / 在准备某件事，而现在做的事跟那个对得上

NO —— **其余全部**（拿不准就选这个）
· 只知道他在用什么软件，看不出为了什么
· 他在闲聊、在娱乐、在休息
· 他确实在做事，但线索里**没有任何**东西指向更高一层的目的
· 你说不上来

⚠ **猜不出来是常态，不是失败。** 宁可回 NO，也别为了"给个答案"去编。
只回 YES 或 NO，别的都不要。`;

const OPTIONS = ["YES", "NO"] as const;

const GUESS_SYS = `你在帮一个桌面虚拟伙伴，从线索里推两件事：

- attention：主人**此刻扑在哪一件具体的事**上（比中层的"在做什么"更具体）
- goal：他**想达成什么**（更高一层，是这件事的目的）

例：他在浏览器上（状态）→ 在搜集图片（attention）→ 是为了做 PPT（goal）

只输出一行 JSON：
{"attention":"…","goal":"…","evidence":"…"}

⚠⚠ **evidence 必须是上面线索里【原样抄下来】的一小段**（四个字以上）。
  它是你这个推断的出处。**抄不出出处，说明你是在编** —— 那就把三个字段全留空。
- attention 和 goal 都写短，各不超过 15 个字。
- 别把"他在做什么"原样复述成 goal —— 那不是目的，是状态。
- 只输出那一行 JSON，别解释。`;

export interface OwnerIntentGuess {
  attention: string;
  goal: string;
  evidence: string;
  confidence: number | null;
}

export interface IntentResult {
  guess: OwnerIntentGuess | null;
  why: string;
}

export function makeOwnerIntentJudge(picker: LocalPicker, chat: JudgeChat) {
  return async function guessOwnerIntent(c: IntentClues): Promise<IntentResult> {
    const clues = cluesText(c);
    try {
      const got = await picker({ system: HAS_SYS, user: clues, options: OPTIONS, fallback: "NO" });
      if (got.best !== "YES") {
        return { guess: null, why: `看不出朝着什么使劲（把握 ${got.confidence?.toFixed(2) ?? "不知道"}）` };
      }
      if (got.confidence === null) return { guess: null, why: "判了 YES 但拿不到把握 —— 拿不准就丢" };
      if (got.confidence < INTENT_MIN_CONFIDENCE) {
        return { guess: null, why: `判了 YES 但只有 ${got.confidence.toFixed(2)} 的把握，连问都不值得问` };
      }

      const raw = await chat({ maxTokens: 160, temperature: 0, json: true, system: GUESS_SYS, user: clues });
      const j = JSON.parse(raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim()) as Record<string, unknown>;
      const attention = cleanGuess(j.attention);
      const goal = cleanGuess(j.goal);
      if (!attention || !goal) return { guess: null, why: "attention / goal 抠不出像样的一句" };
      if (!evidenceHolds(j.evidence, clues)) {
        return { guess: null, why: `指不出出处（evidence「${String(j.evidence).slice(0, 20)}」不在线索里）—— 当它是编的` };
      }
      const evLen = String(j.evidence).trim().length;
      if (INTENT_MAX_EVIDENCE_CHARS > 0 && evLen > INTENT_MAX_EVIDENCE_CHARS) {
        return { guess: null, why: `出处 ${evLen} 字太长（>${INTENT_MAX_EVIDENCE_CHARS}），像是把整段抄了一遍，不算锚` };
      }
      return {
        guess: { attention, goal, evidence: String(j.evidence).trim(), confidence: got.confidence },
        why: "",
      };
    } catch (e) {
      return { guess: null, why: `猜意图出错：${e instanceof Error ? e.message : String(e)}` };
    }
  };
}
