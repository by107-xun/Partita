import type { JudgeChat } from "../judge/JudgeChat";
import { WHY_LABEL } from "../screenrec/ownerQuotes";
import { appMdHm, appParts } from "../timezone";
import { isOwnLine } from "./ownLine";
import { timeThread } from "./threadContext";

export interface TodoForWorth { what: string; quote: string; why?: string; from?: string; groupContext?: string; context?: readonly string[]; saidAt?: number }

export function saidLabel(ms: number): string {
  return `${appMdHm(ms)}（周${"日一二三四五六"[appParts(ms).weekday]}）`;
}

export const WORTH_CONTEXT_LINES = 8;
const WORTH_CONTEXT_CHARS = 120;
const WORTH_HEAD_ANCHORS_MAX = 3;

const WORTH_STOP_TERMS = new Set([
  "今天", "明天", "后天", "昨天", "今晚", "明早", "上午", "下午", "中午", "晚上", "早上",
  "本周", "下周", "这周", "周一", "周二", "周三", "周四", "周五", "周六", "周日", "周天",
  "参加", "准备", "安排", "确认", "一下", "进行", "需要", "记得", "一起", "我们", "大家",
  "时间", "地点", "通知", "提醒", "消息", "活动", "相关", "事项", "计划", "具体",
]);

function worthTopicTerms(what: string): string[] {
  const s = String(what || "").toLowerCase();
  const out = new Set<string>();
  for (const m of s.matchAll(/[a-z0-9]{2,}/g)) {
    if (!/^\d{1,4}$/.test(m[0])) out.add(m[0]);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    if (run.length <= 4 && !WORTH_STOP_TERMS.has(run)) out.add(run);
    for (let i = 0; i + 2 <= run.length; i++) {
      const bg = run.slice(i, i + 2);
      if (!WORTH_STOP_TERMS.has(bg)) out.add(bg);
    }
  }
  return [...out];
}

function pickWorthContextLines(context: readonly string[], what: string): string[] {
  if (context.length <= WORTH_CONTEXT_LINES) return [...context];
  const tail = context.slice(-WORTH_CONTEXT_LINES);
  const head = context.slice(0, -WORTH_CONTEXT_LINES);
  const terms = worthTopicTerms(what);
  const chosenIdx = new Set<number>();

  if (terms.length) {
    const scored: Array<{ idx: number; score: number }> = [];
    for (let i = 0; i < head.length; i++) {
      const low = head[i].toLowerCase();
      let hits = 0;
      for (const t of terms) if (low.includes(t)) hits++;
      if (!hits) continue;
      const fileBonus = /发来文件[：:]/.test(head[i]) ? 2 : 0;
      scored.push({ idx: i, score: hits + fileBonus });
    }
    scored.sort((a, b) => b.score - a.score || b.idx - a.idx);
    for (const s of scored.slice(0, 2)) chosenIdx.add(s.idx);
  }

  const hasOwnerAlready = tail.some(isOwnLine) || [...chosenIdx].some((i) => isOwnLine(head[i]));
  if (!hasOwnerAlready && chosenIdx.size < WORTH_HEAD_ANCHORS_MAX) {
    for (let i = head.length - 1; i >= 0; i--) {
      if (isOwnLine(head[i])) {
        chosenIdx.add(i);
        break;
      }
    }
  }

  if (!chosenIdx.size) return tail;
  const anchors = [...chosenIdx].sort((a, b) => a - b).slice(0, WORTH_HEAD_ANCHORS_MAX).map((i) => head[i]);
  return [...anchors, ...tail];
}

export const TODO_WORTH_SYSTEM = `从主人的聊天或他身边的话里挑出了一句，准备问他要不要记进待办。判断这句是不是【他自己之后要办的事】，只输出 JSON：{"keep":true} 或 {"keep":false}。若纯属背景、礼仪、行为规范、注意事项，没有能独立完成的后续动作，输出 {"keep":false,"reference":true}，只留见闻。具体交付、到场、办理仍属动作。
给了「前后的话」时，只用它看清这句在说谁、这件事是不是已经办完了；里面别的事不用判。
给了「说的时候」时，原话里的「明天」「下周三」「12点」都按那时候算。

keep=true：点名让他做、他自己答应或约好的、明确要他交或要他到场的事。他自己说要去做的，哪怕是小事，也算；办完要告诉别人、或者要等别人来取东西的，也算；主人回复「拿到了，一会去送 / 刚拿到，稍后去交」属于已领到物件但核心送交动作还没做完，仍算 keep=true；不同人各自托办的同类小事（如各托送一份报销单/快递）各自独立，均 keep=true；主人回答同学/同事打听刚上的课或刚开的会时，顺口说出接下来的统一安排（如对方问「刚才那节课讲啥了」，主人回「下节课汇报 / 下周小测」），属于主人本人也要完成的任务，均 keep=true；**课程群（尤其「群归属」提示匹配主人课表）、班级群、小组/课题/部门/工作群里的 @所有人 / 各位同学 / 全体成员 / 大家 硬要求**——只要是每人都须完成的具体动作或课前/会前必备准备（如**携带电脑/证件/材料、随堂作业/考核/小测、交作业/发群里、按时上课/到场、领取分工、填表核对、调课/换教室、放假购票报备**）——即使主人没在群里说话、也没单独点名主人，都直接适用主人，一律 keep=true。
  例：让他下周一把报销单交到财务；他答应晚上把钥匙送过去；他说回头查一下那笔账；对方说修好了回我一声；快递下午上门，让他在家等；课程群 @所有人 通知下次课完成随堂作业并携带电脑。
keep=false：
  · 对方只是在说自己的安排、进度或打算。多人商量时间时，别人报告的时间冲突只属背景；只要求选少数人或自愿报名的通知（如「招募3名志愿者，有意向私聊」「每组派1人」），主人未被选中或未认领也只作背景。这两种输出 {"keep":false,"reference":true}。主人确认的共同安排、主人已参与排期或在分工名单中且群内敲定/确认时间的集体活动（如排练、开会、聚餐），以及全员须执行的具体行动保留（keep=true）。
  · 只是问他一句，或者随口提个建议，没有定下来要他做（问他吃了没、说他可以换个颜色试试）
  · 长期适用的日常卫生、礼仪、物业常识、安全守则、使用说明（如「卫生纸别冲入马桶」「注意用电安全」，没有具体即将到来的截止或场次）只留见闻（{"keep":false,"reference":true}）。全员通知中若含主人也须完成的一次具体行动或课前携带要求（如「后面的课程均携带电脑」），保留那项行动（keep=true）。
  · 听写不通顺时用相邻原话还原指代；只剩模糊动词，不能确定要办的事情则不记。
  · 兴趣/粉丝/水友/二手/推广/游戏大群里的 @全体成员/@所有人 广告、求关注、抢票、福利抽奖、生日/节日祝福、玩梗喊话或未应下的游戏约局（如「打不打内战」）；或仅针对他人、完全看不出有具体行动的泛泛群通知 → keep=false
  · 通知某活动 / 会议 / 课程 / 仪式取消、停办、暂停且只需关注后续通知，没有新的具体待办行动（但若要求他主动去取消/退订某预约或订单则 keep=true）
  · 玩笑、反讽、损友互坑/恶搞/调侃、假设，或只邀请自愿者、主人尚未接下（例如熟人之间嘴上打趣「我帮你跟老师说你旷课 / 帮你把号注销 / 转一份收费500」，就算带「我帮你」，明显是反着坑人、拆台或离谱玩笑，一律 keep=false）；以及**顺着前文笑点一本正经演下去的冷面玩笑**（例如前文刚有 😄/😂/哈哈哈 或在微信里打趣「没微信，我都留纸条/飞鸽传书联系的」，接着主人顺着梗继续演「我去放个纸条，看啥时候他看见了写完我再去拿」，虽带第一人称动作词，结合前后的话明显是在演段子，一律 keep=false）。全员须执行的一次具体安排仍算；课堂泛泛要求只记笔记。
  · 只是聊到、可能、再说，没有定下来要做什么（聊到以后去旅行、等有空再说）
  · 几分钟内就过去的事（我到楼下了、稍等）
  · 前后的话看得出已经办完了

拿不准就 keep=true。`;

export function todoWorthUser(t: TodoForWorth): string {
  const lines = [
    `来自：${t.from || "不清楚"}`,
    ...(t.groupContext ? [`群归属：${t.groupContext}`] : []),
    ...(t.saidAt ? [`说的时候：${saidLabel(t.saidAt)}`] : []),
    `准备记成：${t.what}`,
    `原话：${t.quote || "（没有）"}`,
    `挑它的理由：${t.why || "（没写）"}`,
  ];
  const context = t.context ?? [];
  const focused = timeThread(context, t.quote);
  const picked = focused?.lines ? focused.lines.slice(-WORTH_CONTEXT_LINES) : pickWorthContextLines(context, t.what);
  const near = picked.map((l) => `  ${l.slice(0, WORTH_CONTEXT_CHARS)}`);
  if (near.length) lines.push("前后的话：", ...near);
  return lines.join("\n");
}

export function parseTodoWorth(raw: string): boolean | null {
  try {
    const k = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { keep?: unknown }).keep;
    return typeof k === "boolean" ? k : null;
  } catch { return null; }
}

async function disposition(chat: JudgeChat, t: TodoForWorth) {
  const raw = await chat({ system: TODO_WORTH_SYSTEM, user: todoWorthUser(t), maxTokens: 48, temperature: 0, json: true });
  const keep = parseTodoWorth(raw);
  if (keep === false && JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)).reference === true) return "reference";
  return keep;
}

export async function judgeTodoWorth(chat: JudgeChat, t: TodoForWorth): Promise<boolean | null> {
  const v = await disposition(chat, t);
  return v === "reference" ? false : v;
}

export const todoWorthOn = () => process.env.PARTITA_TODO_WORTH !== "0";

export async function splitByWorth<T extends { what: string; quote: string; mine?: boolean; atMs?: number }>(
  chat: JudgeChat,
  picks: readonly T[],
  from: string,
  context: readonly string[] = [],
  opts?: { onReference?: (item: T) => void; groupContext?: string },
): Promise<{ keep: T[]; doubt: T[] }> {
  if (!todoWorthOn()) return { keep: [...picks], doubt: [] };
  const keep: T[] = [], doubt: T[] = [];
  for (const p of picks) {
    const why = p.mine === undefined ? "" : p.mine ? WHY_LABEL.named : WHY_LABEL.everyone;
    const v = await disposition(chat, {
      what: p.what,
      quote: p.quote,
      from,
      ...(opts?.groupContext ? { groupContext: opts.groupContext } : {}),
      why,
      context,
      ...(p.atMs ? { saidAt: p.atMs } : {}),
    }).catch(() => null);
    if (v === "reference") {
      opts?.onReference?.(p);
      continue;
    }
    (v === false ? doubt : keep).push(p);
  }
  return { keep, doubt };
}
