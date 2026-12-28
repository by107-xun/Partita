import type { JudgeChat } from "../judge/JudgeChat";

export type OfferWorth = "ask" | "quick" | "skip";
export interface OfferForWorth {
  ask: string;
  task: string;
  why?: string;
  from?: string;
  quote?: string;
  context?: readonly string[];
  goal?: string;
}

export const OFFER_WORTH_SYSTEM = `桌宠想主动替主人做一件事。判断该怎么处理，三选一，只输出 JSON：{"do":"ask"} 或 {"do":"quick"} 或 {"do":"skip"}。

ask：值得打扰他问一句。要同时满足：这件事是他自己确实要办的，而且桌宠要真动手、拿出具体的东西。
  例：从电脑里翻出去年的体检报告；把一批图片统一改名；把一个聊天里发过的文件都存下来；按别人要求做文献 / 临床 / 行业 / 政策数据的系统检索与整理（一两句快搜交不了差，需要汇总具体指标、数值和出处）。
quick：不用问他。只限答案就在公开网页上、查一下一两句话就说得清的单个事实：新闻、书和动画游戏这类作品、单条规范条款、单条政策或公开常识。视频或聊天里随口提到的这类话题也算。后台查好放着，他要用时自己看（不含别人明确派给他的系统文献 / 临床 / 数据检索任务）。
  例：某项规范里的某一条怎么写；某部作品什么时候出；某个公开活动的日期。
skip：不该做。下面这些都是 skip：
  · 强行脑补或跨题拉郎配（高优核查！）：如果提供了「触发原话 / 原始上下文」，必须先核对原话真实在聊什么——若原话只是聊游戏/福利/闲聊/旁人讨论别的工作名单，根本没提到所关联的课程、汇报、PPT 或材料，而是凭「领 / 送 / 学号 / 名单 / 资料」等泛词硬套到某个挂着的待办上，一律 skip！
  · 答案不在公开网页上，查了也白查：单位或学校内部的地点、某个人的联系方式、内部的日程和规定、要登录才看得到的内容
  · 查某个人是谁、跟他聊过什么；他的人情和私事（找谁、回谁、怎么处理跟某人的关系）；原话只是熟人随口问一句无关闲事，却要帮主人起草去问第三方的私聊话术
  · 把内容整理、汇总、起草成文档，但没有人要他交这份东西
  · 原事是纯线下实物跑腿（拿纸质件、盖章 / 用印、签字、贴公示栏、放桌上、现场拍照反馈），对方原话已说清地点与做法，却硬包装成「翻聊天记录查在哪 / 整理一份说明」
  · 他自己顺手就能做的小事；看一眼屏幕这种不用当成一件活

★ 先查是否跨题脑补（对照原话与上下文，牛头不对马嘴立刻 skip）；确认原话真实对应需求后，再看 ask：确实要找出或改动具体电子文件、表格或历史聊天证据，或按要求系统检索整理文献 / 临床 / 行业数据（且不是把纯线下实物跑腿强行包装成翻聊天查位置），就是 ask，不看后面的 skip。
拿不准 quick 还是 skip，选 skip。`;

export function offerWorthUser(o: OfferForWorth): string {
  const lines = [
    `来自：${o.from || "不清楚"}`,
    `它想问的话：${o.ask}`,
    `点头后要做的事：${o.task || "（没写）"}`,
    `它觉得他用得上的理由：${o.why || "（没写）"}`,
  ];
  if (o.goal) lines.push(`声称关联的挂着待办：${o.goal}`);
  if (o.quote) lines.push(`触发原话：${o.quote}`);
  if (o.context?.length) {
    lines.push("原始上下文（仅以这里真实说过的话为准，核对上面理由有没有硬凑/脑补）：");
    for (const c of o.context.slice(-8)) {
      const s = String(c || "").trim();
      if (s) lines.push(`  · ${s.slice(0, 180)}`);
    }
  }
  return lines.join("\n");
}

export function parseOfferWorth(raw: string): OfferWorth | null {
  try {
    const d = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { do?: unknown }).do;
    return d === "ask" || d === "quick" || d === "skip" ? d : null;
  } catch { return null; }
}

export async function judgeOfferWorth(chat: JudgeChat, o: OfferForWorth): Promise<OfferWorth | null> {
  return parseOfferWorth(await chat({ system: OFFER_WORTH_SYSTEM, user: offerWorthUser(o), maxTokens: 30, temperature: 0, json: true }));
}

export const offerWorthOn = () => process.env.PARTITA_OFFER_WORTH !== "0";

export function queryFromAsk(ask: string): string {
  return ask.trim().replace(/^要我(先)?(帮你)?(先)?(查一下|查下|搜一下|搜下|查查|查|搜|看一下|看看)?/, "").replace(/[吗呢]?[？?。]*$/, "").trim();
}

export type OfferRoute = { do: "ask" } | { do: "search"; q: string } | { do: "drop" };

const SIMPLE_FACT_LOOKUP = /(?:几点|什么时候|哪天|几号|开播|上映|地址|电话|官网|天气|股价|票价|汇率|怎么走|路线|放假|天气预报)/;
const DEEP_RESEARCH_DOMAIN = /(?:临床|疗效|安全性|三期|二期|一期|III期|II期|RCT|随机对照|Meta|系统评价|文献|论文|期刊|公共卫生|流行病学|竞品|行业数据|市场规模|政策梳理|数据汇总|证据检索|对比分析|基线指标|亚组)/i;
const DEEP_RESEARCH_VERB = /(?:检索|查|搜|找|收集|整理|梳理|汇总|对比|分析|调研|提取|核对)/;
const DEEP_RESEARCH_EXPLICIT = /(?:文献检索|系统检索|数据调研|资料汇总|临床.{0,8}数据|疗效数据|安全性数据|检索.{1,20}数据)/;

export function isDeepResearchTask(o: OfferForWorth, quote = ""): boolean {
  const joined = `${o.ask} ${o.task} ${o.why ?? ""} ${quote}`.trim();
  if (!joined) return false;
  if (DEEP_RESEARCH_EXPLICIT.test(joined)) return true;
  if (DEEP_RESEARCH_DOMAIN.test(joined) && DEEP_RESEARCH_VERB.test(joined)) return true;
  if (SIMPLE_FACT_LOOKUP.test(joined)) return false;
  return /检索/.test(joined) && /(?:数据|资料|文献|报告|结果|指标|人群|临床|案例|政策)/.test(joined);
}

export function routeOffer(worth: OfferWorth | null, quick: string | null | undefined, ask: string): OfferRoute {
  if (worth === "ask") return { do: "ask" };
  if (worth !== "quick") return { do: "drop" };
  const q = (quick ?? "").trim() || queryFromAsk(ask);
  return q.length >= 2 ? { do: "search", q } : { do: "drop" };
}
