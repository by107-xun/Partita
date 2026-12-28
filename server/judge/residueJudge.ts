import type { LocalPicker } from "./LocalJudge";
import { sameThing } from "../todoLogic";

export const RESIDUE_MIN_MS = 10 * 60_000;

const MIN_WHAT_CHARS = 3;

export function worthResidue(prev: string, next: string, prevSince: number, now: number): boolean {
  const p = prev.trim();
  if (p.length < MIN_WHAT_CHARS) return false;
  if (sameThing(p, next)) return false;
  if (!prevSince || now - prevSince < RESIDUE_MIN_MS) return false;
  return true;
}

const SYS = `你在帮一个桌面虚拟伙伴判一件事。

主人刚才一直在做【A】这件事，现在他的话题/状态转到别处去了。
问题：**A 这件事，他是做完了，还是搁下了？**

只回一个词：

DONE —— 他把 A 做完了
· 「弄完了」「搞定」「终于写完」「交了」「修好了」
· 或者他在说 A 的结果、总结、感想

LEFT —— **他明说了 A 还没完，只是先去干别的**
· 「先去吃饭」「等会儿再弄」「有点事出去一下」「明天再说」「改不动了」
· ⚠ 必须是他**真说了**要走开 / 要推后 / 卡住了。光是换了个话题**不算**。

UNKNOWN —— **其余全部**（拿不准就选这个）
· A 本来就不是一件"能做完"的事：在听歌、看比赛、刷视频、发呆、休息
· 这句话跟 A 没关系，他既没说做完、也没说要搁下
· 你说不上来

只回 DONE、LEFT 或 UNKNOWN，别的都不要。`;

const OPTIONS = ["DONE", "LEFT", "UNKNOWN"] as const;

function envResidueConf(): number {
  const raw = process.env.PARTITA_RESIDUE_MIN_CONFIDENCE;
  if (raw === undefined || raw === "") return 0.9;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.9;
}

export const RESIDUE_MIN_CONFIDENCE = envResidueConf();

export interface ResidueVerdictOut {
  leftUnfinished: boolean;
  confidence: number | null;
  why: string;
}

export function makeResidueJudge(picker: LocalPicker) {
  return async function judgeResidue(prev: string, userText: string): Promise<ResidueVerdictOut> {
    try {
      const got = await picker({
        system: SYS,
        user: `A ＝「${prev}」\n\n他现在说：${userText}`,
        options: OPTIONS,
        fallback: "UNKNOWN",
      });
      const c = got.confidence;
      if (got.best !== "LEFT") {
        return { leftUnfinished: false, confidence: c, why: `判了 ${got.best}（把握 ${c?.toFixed(2) ?? "不知道"}）` };
      }
      if (c === null) {
        return { leftUnfinished: false, confidence: null, why: "判了 LEFT 但拿不到把握（没走本机？）—— 拿不准就丢" };
      }
      if (c < RESIDUE_MIN_CONFIDENCE) {
        return { leftUnfinished: false, confidence: c, why: `判了 LEFT 但只有 ${c.toFixed(2)} 的把握（< ${RESIDUE_MIN_CONFIDENCE}）—— 宁可漏` };
      }
      return { leftUnfinished: true, confidence: c, why: "" };
    } catch (e) {
      return { leftUnfinished: false, confidence: null, why: `判残留出错：${e instanceof Error ? e.message : String(e)}` };
    }
  };
}
