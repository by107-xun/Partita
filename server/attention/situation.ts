import type { JudgeChat } from "../judge/JudgeChat";
import type { Allow } from "./interruption";

export interface Evidence {
  source: string;
  device: "电脑" | "手机" | "手表" | "云端" | "—";
  claim: string;
  at: number;
  note?: string;
}

export interface Situation {
  verdict: "quiet" | "hold" | "free";
  doing: string;
  basis: string[];
  why: string;
  at: number;
}

export function evidenceLine(e: Evidence, now: number): string {
  const ago = Math.max(0, Math.round((now - e.at) / 1000));
  const agoText = ago < 90 ? `${ago} 秒前` : `${Math.round(ago / 60)} 分钟前`;
  return `[出处：${e.source}｜${e.device}｜${agoText}] ${e.claim}${e.note ? `（${e.note}）` : ""}`;
}

export const SITUATION_SYS = `你是桌面伙伴，要决定这会儿能不能【出声】说话（主人的麦克风可能开着、身边可能有人）。
下面是你手上关于主人此刻的全部信息，每行开头写着【出处】（哪一路来的、哪台设备、多久以前）。各路可能互相矛盾、也可能过时，你要自己掂量：
- 待办 / 日程只说明【计划】，不代表他真去了；要有别的出处印证（比如键鼠很久没动、前台是会议 / 网课 / 课件、他自己说了在开会）
- 麦克风听到别人说话，可能是开会上课，也可能是室友聊天、外放视频；要跟别的出处一起看。★ 电脑正在放视频 / 直播时，麦克风听到的多半就是视频的声音
- 键鼠一直在动、前台在玩游戏 / 看视频，通常说明他在电脑前做自己的事
回答 JSON：{"quiet":"yes|no|unsure","doing":"<他此刻多半在做什么，一句>","basis":["<你凭的出处名，照抄每行【出处：】后面第一段>"]}
quiet=yes：多半在上课 / 开会 / 身边有人正经说事，先别出声；no：没理由不出声；unsure：信息不够或互相打架。`;

export function parseSituation(raw: string, sources: ReadonlySet<string>, now: number): Situation | null {
  let j: { quiet?: unknown; doing?: unknown; basis?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return null; }
  const q = String(j.quiet ?? "").toLowerCase();
  const said = Array.isArray(j.basis) ? j.basis.map((b) => String(b)).filter((b) => b.trim()) : [];
  const named = said.map((b) => [...sources].filter((s) => b.includes(s)));
  const basis = [...new Set(named.flat())];
  const doing = String(j.doing ?? "").trim().slice(0, 40);
  if (q === "yes" || q === "no") {
    if (!said.length || named.some((n) => !n.length)) return { verdict: "hold", doing, basis, why: "说不清凭的是哪几条", at: now };
    return { verdict: q === "yes" ? "quiet" : "free", doing, basis, why: `凭 ${basis.join("、")}`, at: now };
  }
  if (q === "unsure") return { verdict: "hold", doing, basis, why: "拿不准", at: now };
  return null;
}

export function situationAllow(s: Situation): Allow | null {
  if (s.verdict === "quiet") return { speak: "no", bubble: "urgent", idleAct: "light" };
  if (s.verdict === "hold") return { speak: "no", bubble: "all", idleAct: "yes" };
  return null;
}

const RANK = { speak: { no: 0, short: 1, yes: 2 }, bubble: { urgent: 0, all: 1 }, idleAct: { no: 0, light: 1, yes: 2 } } as const;
export function stricter(a: Allow | null, b: Allow | null): Allow | null {
  if (!a) return b;
  if (!b) return a;
  return {
    speak: RANK.speak[a.speak] <= RANK.speak[b.speak] ? a.speak : b.speak,
    bubble: RANK.bubble[a.bubble] <= RANK.bubble[b.bubble] ? a.bubble : b.bubble,
    idleAct: RANK.idleAct[a.idleAct] <= RANK.idleAct[b.idleAct] ? a.idleAct : b.idleAct,
  };
}

export function needsJudge(i: { scheduleNow: boolean; activityKnown: boolean; othersHeard: number; fullscreenOther?: boolean }): string[] {
  const why: string[] = [];
  if (i.scheduleNow) why.push("待办里有会 / 课正在点上");
  if (!i.activityKnown) why.push("认不出他在干嘛");
  if (i.othersHeard >= 3) why.push("麦克风最近听到别人说话");
  if (i.fullscreenOther) why.push("全屏、又不是看片打游戏");
  return why;
}

export async function judgeSituation(chat: JudgeChat, evidence: readonly Evidence[], now: number): Promise<Situation> {
  const sources = new Set(evidence.map((e) => e.source));
  try {
    const raw = await chat({ system: SITUATION_SYS, user: evidence.map((e) => evidenceLine(e, now)).join("\n"), maxTokens: 120, temperature: 0, json: true });
    return parseSituation(raw, sources, now) ?? { verdict: "hold", doing: "", basis: [], why: "判断器的回答认不出", at: now };
  } catch (e) {
    return { verdict: "hold", doing: "", basis: [], why: `判断器没答上来（${e instanceof Error ? e.message : e}）`, at: now };
  }
}

const external: { e: Evidence; until: number }[] = [];
export function reportEvidence(e: Evidence, ttlMs = 10 * 60_000): void {
  const now = Date.now();
  for (let i = external.length - 1; i >= 0; i--) if (external[i].until < now || (external[i].e.source === e.source && external[i].e.device === e.device)) external.splice(i, 1);
  external.push({ e, until: e.at + ttlMs });
}
export function externalEvidence(now = Date.now()): Evidence[] {
  return external.filter((x) => x.until >= now).map((x) => x.e);
}
