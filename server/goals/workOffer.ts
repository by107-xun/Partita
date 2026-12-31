import { CHAT_MODEL, dchat } from "../llm";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import type { OwnerGoal } from "./ownerGoals";
import { judgeOfferWorth, offerWorthOn, routeOffer } from "./offerWorth";
import { OWN_WORK_NOTE, PET_CANNOT, petCanList } from "./petCan";
import { appDayKey, appHms } from "../timezone";

export function workOfferOn(): boolean {
  return process.env.PARTITA_WORK_OFFER !== "0";
}

export const OFFER_ANY_MS = 86_400_000;

const HARD_RISKY = /删|清空|清理|卸载|安装|装上|覆盖|替换|移动|挪到|重命名|改名|推送|push|commit|转发给|转发到|转发一下|帮.{0,3}转发|付款|购买|下单|充值|登录|注册|订阅|格式化|重启|关机/i;
const ACADEMIC_PAYMENT_TERM_RE = /(?:医保支付|医疗支付|支付机制|支付方式|支付改革|支付体系|支付标准|支付政策|支付制度|支付目录|支付比例|支付水平|支付能力|支付方|支付大会|按病种支付|按项目支付|DRG支付|DIP支付)/gi;
const PAYMENT_EXEC_RE = /支付/i;
const EXISTING_FILE_WRITE_RE = /(?:补进|填进|填入|写进|写入|插入到?|塞进|加进|合并进|改写|覆写|直接改).{0,10}(?:你(?:的)?|原(?:有|来)?|那份|这份|现有)?(?:PPT|ppt|文档|表格|Excel|Word|PDF|文件|报告|讲稿|简历|作业|网页|问卷)/i;
const SOFT_RISKY = /修改|改动|改一下|改掉|编辑|提交|发送|发给|发到|发她|发他|发过去|发出去|回复|回他|回她|补进|填进|写进|写入/i;
const PASSIVE_OR_QUERY_MENTION_RE = /(?:(?:有没有|是否|到底|要不要|没|未|刚|已|已经)?(?:发来|发过|发了|提交过|改好|改完|修改过|回复过|回没回)|(?:交不交|要不要交|发没发|改没改|有没有.{0,6}发过.{0,6}(?:给他|给她|给对方))|发给.{0,6}的|发来的|发过的|修改过的|提交的)/g;
const READONLY_HELPER_ASK_RE = /(?:查一下|查一查|查查|搜一下|搜一搜|找一下|找找|转成?文字|转写|整理成|整理出|梳理出|汇总成|提取.{0,12}要点|速查表|核对一下|确认一下|看看有没有|查微信)/;
const ACTIVE_OUTBOUND_IN_TASK_RE = /(?:^|[，,；;。并然后再直接]|替他|帮他|代他|给他|去)(?:发送|发给|发到|发她|发他|发过去|发出去|回复|回他|回她|提交|修改|改掉|编辑)/;
const DRAFT_SAFE_RE = /(?:起草|拟(?:一?句|一?份|个|好)?|初稿|草稿|修改建议|优化建议|只拟不发|只产出|只准备|不替他发送|不替他提交|不发送|不提交|放到任务目录|任务目录)/;
const IN_GAME_WORK_OFFER = /(?:打理农场|清理农场|砍树|攒木头|撸木头|浇水|浇地|收菜|下矿|挖矿|打史莱姆|打僵尸|去钓鱼|开星露谷|玩星露谷|玩我的世界|玩\s*mc(?:\b|$))/i;
const EPHEMERAL_DESKTOP_WORK_OFFER = /(?:桌面标注|屏幕标注|视觉标注|标注.{0,10}(?:设备管理器|蓝牙|系统设置|控制面板|任务管理器|声音设置|显示设置|按钮|图标)|(?:打开|查看|检查).{0,8}(?:设备管理器|蓝牙设置|蓝牙设备|控制面板|系统设置|任务管理器|声音设置|显示设置|网络连接|计算器))/i;
const GUIDE_LOOKUP_ALLOW = /(?:查|搜|找|整理|汇总|看).{0,8}(?:攻略|资料|wiki|配方|图鉴|教程)/i;

export interface WorkOffer {
  ask: string;
  task: string;
}

export function nodText(ask: string): string {
  const core = String(ask || "").replace(/[？?吗\s]+$/g, "").replace(/^(要不要我先|要不要|要我先|要我|需要我先|需要我)/, "").replace(/^(帮你|替你|给你)/, "").trim().slice(0, 30);
  return core ? `好，${core}吧` : "好，去办吧";
}

const NOD_WORD = /^(好的?|好啊|好吧|行|行吧|可以|嗯+|去吧|去办吧?|办吧|做吧|就这样|ok)[，,。！!~\s]*/i;
export function guideFromSaid(said: string): string {
  let t = String(said || "").trim();
  for (let i = 0; i < 3; i++) t = t.replace(NOD_WORD, "");
  return t.length >= 6 ? t.slice(0, 500) : "";
}

export function offerSafeReason(o: WorkOffer): string {
  const ask = o.ask.trim(), task = o.task.trim();
  if (ask.length < 6 || task.length < 6) return "问法或任务过短";
  if (ask.length > 64) return `问法过长（${ask.length}字）`;
  if (task.length > 200) return `任务描述过长（${task.length}字）`;
  if (!/[？?]$|吗$/.test(ask)) return "不是问句";
  const blob = `${ask} ${task}`;
  const blobNoAcademicPay = blob.replace(ACADEMIC_PAYMENT_TERM_RE, "");
  if (HARD_RISKY.test(blob) || PAYMENT_EXEC_RE.test(blobNoAcademicPay)) return "命中高风险动作红线";
  if (EXISTING_FILE_WRITE_RE.test(blob)) return "试图直接写入已有文件";
  const askActive = ask.replace(PASSIVE_OR_QUERY_MENTION_RE, "");
  const taskActive = task.replace(PASSIVE_OR_QUERY_MENTION_RE, "");
  const blobActive = `${askActive} ${taskActive}`;
  const isReadOnlyLookup = READONLY_HELPER_ASK_RE.test(ask) && !SOFT_RISKY.test(askActive) && !ACTIVE_OUTBOUND_IN_TASK_RE.test(taskActive);
  if (SOFT_RISKY.test(blobActive) && !DRAFT_SAFE_RE.test(blob) && !isReadOnlyLookup) return "涉及外发或直接修改且未声明只拟不发";
  if (IN_GAME_WORK_OFFER.test(blob) && !GUIDE_LOOKUP_ALLOW.test(blob)) return "属于游戏局内操作";
  if (EPHEMERAL_DESKTOP_WORK_OFFER.test(blob)) return "属于即时桌面交互操作";
  return "";
}

export function offerSafe(o: WorkOffer): boolean {
  return offerSafeReason(o) === "";
}

export function parseOffer(raw: string): WorkOffer | null {
  try {
    const j = parseJudgeJson<{ ask?: unknown; task?: unknown }>(raw);
    const o = { ask: String(j?.ask ?? "").trim(), task: String(j?.task ?? "").trim() };
    return o.ask && o.task && offerSafe(o) ? o : null;
  } catch { return null; }
}

export const DRAFT_MARK = "【只拟不发】";
export function isDraftTask(task: string): boolean { return task.startsWith(DRAFT_MARK); }
export function draftOfferFor(who: string, q: string): WorkOffer {
  return { ask: `要我帮你拟一句问${who}的话吗？`, task: `${DRAFT_MARK}拟一句问${who}的话：${q}` };
}
export function draftParts(task: string): { who: string; q: string } | null {
  const m = /^【只拟不发】拟一句问(.+?)的话：(.+)$/.exec(task);
  return m ? { who: m[1], q: m[2] } : null;
}

export const QUICK_MARK = "【快查】";
export function quickTask(q: string): string { return `${QUICK_MARK}${q}`; }
export function quickQuery(task: string): string { return task.startsWith(QUICK_MARK) ? task.slice(QUICK_MARK.length).trim() : ""; }
export function quickToDoc(q: string): string { return `上网查「${q}」，整理成一份新文档放到工作目录`; }

export function draftBrief(d: { who: string; q: string }, why: string, about: readonly string[]): string {
  return `【拟一句话】这件不用交给谁去办：现在就在这句回话里，替他写好一句问「${d.who}」的话 —— 要问的是：${d.q}。`
    + `${why ? `（你想到这件是因为：${why}）` : ""}${about.length ? `\n关于${d.who}：${about.join("；")}` : ""}`
    + "\n写成他能直接复制去发的一两句，用「」框起来，口气照他们平时说话的样子（对老师、长辈客气，对熟人随意）；前面最多一句引子。"
    + "\n★ 只写不发：你没法替他发消息，别说「我发过去了」「已经问了」；也别编对方会怎么回。"
    + "\n★ 只问不断言：句子里别预设对方手里有、知道、答应过什么（写「你那边知道 X 吗」，别写「你把 X 发我一下」）；"
    + "他自己做没做过、具体时间地点这些你不知道的，用【】空着让他填，别编。";
}

export async function reachOrDraft<T extends WorkOffer & { why?: string }>(o: T, tag: string, material: readonly string[] = []): Promise<T | null> {
  if (process.env.PARTITA_OFFER_REACH === "0") return o;
  const { cloudJudge } = await import("../llm");
  const { judgeReach, REACHABLE, whoGrounded } = await import("../judge/reachJudge");
  const g = await judgeReach(cloudJudge, o, material);
  if (g && REACHABLE.has(g.src)) return o;
  if (g?.who && g.q && !whoGrounded(g, material)) {
    console.log(`[${tag}] 不提「${o.ask}」：看着该问「${g.who}」，但原话里没凭据说他手里有这条信息（${g.whoQuote ? `凭的「${g.whoQuote}」对不上 / 是他自己在要` : "没给凭据"}），不拟`);
    return null;
  }
  if (g?.who && g.q) {
    const d = draftOfferFor(g.who, g.q);
    console.log(`[${tag}] 「${o.ask}」要的信息在别人手里（${g.why}）→ 改成提议：${d.ask}`);
    return { ...o, ...d };
  }
  console.log(`[${tag}] 不提「${o.ask}」：${g ? `要的信息在${g.src === "people" ? "别人手里 / 线下 / 要登录的地方" : g.src}，它拿不到（${g.why}）` : "没判出它拿不拿得到，宁可不提"}`);
  return null;
}

export async function draftOffer(goal: Pick<OwnerGoal, "statement" | "evidence" | "dueAt">, doingNow: string): Promise<WorkOffer | null> {
  const due = goal.dueAt ? `；截止 ${appDayKey(goal.dueAt).replace(/-0?/g, "/")} ${appHms(goal.dueAt)}` : "";
  const prompt = `你是主人的桌面伙伴，会用电脑帮他干活。他这阵子在使劲的事：「${goal.statement}」（你凭什么这么觉得：${goal.evidence}${due}）。他此刻在：${doingNow || "不知道"}。

想【一件】你能主动帮上这件事的小活，问他要不要。只许是这几类：
${petCanList()}
${PET_CANNOT}
${OWN_WORK_NOTE}
要具体到他一听就知道你要干嘛；拿不准他要什么、或者想不出真有用的，就别硬想。没人要他交、他也用不上的整理和汇总，不算有用。

只输出 JSON：{"ask":"<问他的那句，20字左右，以问号结尾>","task":"<他点头后你要做的事，一句话>"}
想不出来就输出 {"ask":"","task":""}`;
  try {
    const r = await dchat({ model: CHAT_MODEL, temperature: 0.4, max_tokens: 160, messages: [{ role: "user", content: prompt }] });
    const o = parseOffer(String(r.choices?.[0]?.message?.content ?? ""));
    if (!o) return null;
    if (offerWorthOn()) {
      const { cloudJudge } = await import("../llm");
      const worth = await judgeOfferWorth(cloudJudge, { ask: o.ask, task: o.task, why: goal.evidence, from: `他最近在做的：${goal.statement}` }).catch(() => null);
      const route = routeOffer(worth, "", o.ask);
      if (route.do === "search") {
        console.log(`[提议] 为「${goal.statement}」想到「${o.ask}」，不问，转去后台查：${route.q}`);
        const { answerNow } = await import("./prepared");
        void answerNow(route.q, `他最近在做的：${goal.statement}`, "顺手查的", Date.now(), true);
        return null;
      }
      if (route.do === "drop") { console.log(`[提议] 为「${goal.statement}」想到「${o.ask}」，没提（判的是${worth ?? "判不出来"}）`); return null; }
    }
    return await reachOrDraft(o, "提议");
  } catch (e) {
    console.warn("[提议] 想提议的时候出错了（这次就不提）：", e instanceof Error ? e.message : e);
    return null;
  }
}

export function offerBrief(o: WorkOffer, ownerReply: string): { want: string; said: string } {
  return {
    want: o.task,
    said: `（你主动问他「${o.ask}」，他回「${ownerReply.trim().slice(0, 300)}」）要做的是：${o.task}`,
  };
}
