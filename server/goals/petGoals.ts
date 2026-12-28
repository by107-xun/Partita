import fs from "node:fs";
import { FACT_RECALL_WINDOW_MS, recentFacts } from "../factLedger";
import { listEpisodes } from "../memory";
import { listTodos } from "../todos";
import { loadWorkTasks, recentOwnJobs, recentToolRuns } from "../worklog";
import { overlap } from "../observed/revise";
import { dataPath } from "../paths";
import { getAppOffsetMin } from "../timezone";

export type PetGoalSource = "答应他的" | "好奇的";

export interface PetGoal {
  id: string;
  statement: string;
  source: PetGoalSource;
  promiseKind?: "ask" | "do";
  question?: string;
  evidence: string;
  at: number;
}

export interface EpisodeLike { id: number; content: string; self_gist: string; kind: string; emotion: string; created_at: string }

export const PROMISE_WINDOW_MS = 7 * 86_400_000;
export const CURIOUS_WINDOW_MS = 3 * 86_400_000;
const PROMISE = /答应|承诺|说好|约好|保证会|说下次|说回头|说改天/;

export function isPromise(gist: string): boolean {
  return PROMISE.test(gist);
}

const PROMISE_KEPT_SUCCESS = /(?:已接入|通过自检|已生成|已推出|已完成|已配对|已绑定|已搞定|已解决|已处理|已发给|已发送|已办完|已开启|已关闭|扫码成功|接入成功|配对成功|配置完成)/;
const PROMISE_STOPPED_OR_CANCELLED = /(?:已停下|已停止|已取消|已结束|已放弃|已终止|不再需要|不用了|不用弄了|不用看了|不看了|算了|先不弄|先停下|停下来|停止标注|结束标注|结束引导|结束任务|别弄了|别查了|关掉了|放弃了)/;
const LATIN_TOKEN_RE = /[a-z][a-z0-9_-]{1,15}/gi;

export function promiseKept(promise: EpisodeLike, later: readonly EpisodeLike[]): EpisodeLike | null {
  const core = promise.self_gist.replace(PROMISE, "");
  const t0 = Date.parse(promise.created_at);
  const coreLatin = new Set((`${core} ${promise.content}`).toLowerCase().match(LATIN_TOKEN_RE) ?? []);
  return later.find((e) => {
    const dt = Date.parse(e.created_at) - t0;
    if (!(dt > 0)) return false;
    if (e.self_gist && !isPromise(e.self_gist) && overlap(core, e.self_gist) >= 0.5) return true;
    const hay = `${e.self_gist || ""} ${e.content || ""}`.trim();
    if (!hay) return false;
    if (dt <= 45 * 60_000 && e.kind === "互动" && (!e.self_gist || !isPromise(e.self_gist)) && PROMISE_KEPT_SUCCESS.test(hay)) {
      if (overlap(core, hay) >= 0.22) return true;
      if (coreLatin.size > 0) {
        const hayLatin = new Set(hay.toLowerCase().match(LATIN_TOKEN_RE) ?? []);
        for (const tk of coreLatin) if (hayLatin.has(tk)) return true;
      }
    }
    if (dt <= 24 * 3600_000 && e.kind === "互动" && PROMISE_STOPPED_OR_CANCELLED.test(hay)) {
      if (overlap(core, hay) >= 0.22 || curiousRelevant(core, hay)) return true;
      if (coreLatin.size > 0) {
        const hayLatin = new Set(hay.toLowerCase().match(LATIN_TOKEN_RE) ?? []);
        for (const tk of coreLatin) if (hayLatin.has(tk)) return true;
      }
      if (dt <= 15 * 60_000 && /(?:停下|停止|取消|不用了|算了|结束标注|结束引导|结束任务|不看了)/.test(hay)) {
        return true;
      }
    }
    return false;
  }) ?? null;
}

export function promiseTask(statement: string): string {
  return statement.trim()
    .replace(/^(之前|刚才)?(已经)?(答应|承诺|说好|约好|保证会)(了)?(要)?(帮|给|替)?(主人|用户|他|你)?/, "")
    .replace(/[，,]?\s*(正在执行|正在弄|在弄了?|在办了?)。?$/, "")
    .trim() || statement.trim();
}

const PROMISE_ASK = /追问|询问|问(一下|问)?(他|主人|用户|你)|(跟|向|和)(他|主人|用户|你)(确认|问)|^(?:再|并|顺便)?问(?!(?:一下|问)?(?:店里|商家|客服|前台|医生|老师|同学|朋友|同事|快递|物业|对方|别人)).{0,10}(?:叫什么|叫啥|什么名|归.{0,3}管|是否|要不要|行不行|好不好|哪个|哪种|怎么称呼)/;
const PROMISE_TODO = /待办|提醒(一下)?(他|主人|用户|你)|(?:记下来|记一下|记住|记着|记进备忘|记到备忘|列成清单|列个清单|整理成清单|列出来给(?:他|主人|用户|你))/;
const PROMISE_NON_WORK = /不再发呆|及时跟上|下次.{0,8}(?:跟上|注意|别忘|提醒|喊一声)|盯(?:住)?(?:另一侧|身后|屁股|中路|点位|后面|那边)|让(?:主人|用户|他)专心|让(?:主人|用户|他)别回头|(?:让|叫|提醒|告知|通知)(?:主人|用户|他|你)(?:先别|别再?|先|暂不|稍等|等一下|扫码|扫一扫|用.{0,12}扫|扫完.{0,8}说一声|回来说一声)|^(?:把)?(?:这些事|那些事|这几件事|那件事|这件事)(?:记下来|整理一下|处理一下|弄一下)?$/;
const PROMISE_LIVE_DEVICE = /(?:接入|配对|绑定|认领|扫描|重连|同步|添加|配置|推进).{0,10}(?:新设备|智能设备|设备|传感器|人体感应|感应器|pir|红外|雷达|门磁|温湿度|插座|开关|显示屏|充电站|台灯|床头灯|副屏|平板|手表|手环|家居|米家|涂鸦|tuya|ha|home\s*assistant)|(?:推|推送|生成|展示|弹出|出|发).{0,14}(?:二维码|配对码|接入码|授权码|扫码|的码)|二维码.{0,10}(?:发给|推给|交给|展示)|出码|(?:打开|开启|关闭|熄灭|点亮|切换|设置|调成|设为).{0,8}(?:副屏|极暗时钟|屏幕常亮|常亮|息屏|熄屏|暗屏|床头灯|台灯|灯光|亮度|充电站|设备规则|自动化规则)/i;
const PROMISE_EPHEMERAL_LIVE_ACTION = /(?:查看|看看|看一眼|检查|打开|开启|启动|切到|切换|关闭|最小化|最大化|调出|找一下|找到|引导|标注|代点|点击|点一下|双击|右键|翻页|滚动|滑动|拖到|拖动).{0,18}(?:蓝牙(?:设备|设置|连接|列表)?|系统设置|电脑设置|控制面板|任务管理器|设备管理器|声音设置|音频设备|耳机设置|显示设置|存储设置|网络连接|无线网络|计算器|截图工具|资源管理器|桌面标注|屏幕标注|视觉标注|当前页面|屏幕|任务栏|任务单|客户端|浏览器|窗口|标签页|桌面图标|托盘|音量|亮度|麦克风|静音|播放|暂停|b站|哔哩哔哩|bilibili|chrome|edge|谷歌浏览器|微信窗口|qq窗口|音乐播放器)|(?:把|将)?(?:音量|声音|亮度).{0,8}(?:调大|调小|调高|调低|调到|设为|降|升|静音|取消静音)|(?:停止|暂停|继续|恢复)(?:翻页|滚动|播放|操作|点击)/i;
const PROMISE_IN_GAME_ACTION = /(?:打理|清理|清|整理)农场|砍树|攒木头|撸木头|浇水|浇地|收菜|收获作物|清(?:理)?(?:杂草|石头|树枝|杂物)|薅(?:杂草|草)|下矿|挖矿|打史莱姆|打僵尸|打怪|拉怪|去?钓鱼|钓几条鱼|回小屋睡觉|挖铁矿|挖煤|挖钻石|建工作台|开星露谷|开我的世界|开\s*mc(?:\b|$)|接手.{0,6}存档/i;
const PROMISE_GAME_SESSION_CTX = /星露谷|stardew|我的世界|minecraft|麦块|联机游戏|游戏队友|游戏存档|\b2p\b|一起玩.{0,8}游戏/i;
const PROMISE_REAL_PC_TASK = /(?:查一下|搜一下|搜索|查攻略|找攻略|整理攻略|汇总攻略|写攻略|查资料|看源码|改代码|修\s*bug|修复|写脚本|打包|编译)/i;

export function isInGameActionPromise(statement: string, evidence = ""): boolean {
  const s = String(statement || "").trim();
  const ev = String(evidence || "").trim();
  if (!s) return false;
  if (PROMISE_REAL_PC_TASK.test(s)) return false;
  if (PROMISE_IN_GAME_ACTION.test(s)) return true;
  if (PROMISE_GAME_SESSION_CTX.test(`${s} ${ev}`)) return true;
  return false;
}

export interface PromisePart { kind: "ask" | "todo" | "do"; text: string; question?: string }

export function promiseParts(statement: string): PromisePart[] {
  return promiseTask(statement)
    .split(/[，,；;。]|并且|然后/)
    .map((s) => s.trim().replace(/^(并|再|还|也|顺便|同时|另外|回头)+/, "").trim())
    .filter(Boolean)
    .map((text): PromisePart => {
      if (PROMISE_ASK.test(text)) {
        const q = text
          .replace(/^.*?(追问|询问|问(一下|问)?(他|主人|用户|你)|(跟|向|和)(他|主人|用户|你)(确认|问)(一下)?|^(?:再|并|顺便)?问(?:一下|问)?)/, "")
          .replace(/^[一下：:，,\s]+/, "")
          .trim();
        return { kind: "ask", text, question: q || text };
      }
      if (
        PROMISE_TODO.test(text)
        || PROMISE_NON_WORK.test(text)
        || PROMISE_LIVE_DEVICE.test(text)
        || PROMISE_EPHEMERAL_LIVE_ACTION.test(text)
        || (!PROMISE_REAL_PC_TASK.test(text) && PROMISE_IN_GAME_ACTION.test(text))
      ) return { kind: "todo", text };
      return { kind: "do", text };
    });
}

export function promiseKindOf(statement: string, evidence = ""): { kind: "ask"; question: string } | { kind: "do" } | null {
  if (isInGameActionPromise(statement, evidence)) return null;
  const parts = promiseParts(statement);
  if (!parts.length || parts.some((p) => p.kind === "do")) return { kind: "do" };
  const asks = parts.filter((p) => p.kind === "ask");
  if (!asks.length) return null;
  return { kind: "ask", question: asks.map((p) => p.question).join("；") };
}

export interface DoneLike { what: string; at: number }

export function promiseDoneByWork(promise: EpisodeLike, done: readonly DoneLike[]): DoneLike | null {
  const core = promise.self_gist.replace(PROMISE, "");
  const t0 = Date.parse(promise.created_at);
  return done.find((d) => {
    const ov = overlap(core, d.what);
    if (d.at >= t0 - 6 * 3600_000 && d.at <= t0 + 30 * 60_000) return ov >= 0.15;
    return d.at > t0 && ov >= 0.3;
  }) ?? null;
}

export interface PetGoalMarks {
  closed: Record<string, { at: number; how: "done" | "dropped" | "kept" | "answered" }>;
  raised: Record<string, number>;
  asked?: { id: string; at: number; replied?: boolean };
  armed?: Record<string, number>;
  dismissedHints?: Array<{ hint: string; at: number }>;
}

export function promiseDismissedByHint(
  promise: EpisodeLike,
  hints: readonly { hint: string; at: number }[] = [],
): boolean {
  if (!hints.length) return false;
  const t0 = Date.parse(promise.created_at);
  if (!Number.isFinite(t0)) return false;
  const core = promiseTask(promise.self_gist);
  return hints.some(({ hint, at }) => {
    if (!Number.isFinite(at)) return false;
    if (at < t0 - 5 * 60_000 || at > t0 + 24 * 3600_000) return false;
    const h = String(hint || "").trim();
    if (!h) return Math.abs(at - t0) <= 2 * 60_000;
    return overlap(core, h) >= 0.22 || curiousRelevant(promise.self_gist, h) || curiousRelevant(core, h);
  });
}

const TODAYISH = /今晚|今天|今日|今早|今儿|今夜|刚才|刚刚|现在|这会儿?|待会儿?|等会儿?|一会儿/;
const TOMORROWISH = /明天|明早|明晚|明儿/;

function localDay(ms: number): number {
  return Math.floor((ms + getAppOffsetMin(ms) * 60_000) / 86_400_000);
}

export function curiousExpired(statement: string, at: number, now: number): boolean {
  const d = localDay(now) - localDay(at);
  if (TOMORROWISH.test(statement)) return d >= 2;
  if (TODAYISH.test(statement)) return d >= 1;
  return false;
}

const CURIOUS_LIVE_DEVICE = /(?:感应器|传感器|人体感应|门磁|pir|红外|雷达|温湿度|智能设备|新设备|设备|插座|开关|副屏|米家|涂鸦|tuya|home\s*assistant).{0,12}(?:二维码|配对码|接入码|授权码|的码|扫码|扫上|扫完|扫没|配对|接入|绑定|认领|上线|连上)|(?:二维码|配对码|接入码|授权码|的码).{0,12}(?:扫上|扫完|扫没|扫了没|能扫|出来|失效|配对|接入|绑定)/i;

export function isEphemeralDeviceCurious(content: string): boolean {
  return CURIOUS_LIVE_DEVICE.test(content);
}

export function curiousResolvedByLater(curious: EpisodeLike, later: readonly EpisodeLike[]): boolean {
  const t0 = Date.parse(curious.created_at);
  if (!Number.isFinite(t0)) return false;
  const cLatin = new Set((curious.content || "").toLowerCase().match(LATIN_TOKEN_RE) ?? []);
  return later.some((e) => {
    const dt = Date.parse(e.created_at) - t0;
    if (!(dt > 0) || e.kind !== "互动") return false;
    const hay = `${e.self_gist || ""} ${e.content || ""}`.trim();
    if (!hay || !PROMISE_KEPT_SUCCESS.test(hay)) return false;
    if (curiousRelevant(curious.content, hay)) return true;
    if (cLatin.size > 0) {
      const hLatin = new Set(hay.toLowerCase().match(LATIN_TOKEN_RE) ?? []);
      for (const tk of cLatin) if (hLatin.has(tk)) return true;
    }
    return false;
  });
}

export function staleCuriousEpisode(e: { emotion: string; content: string; created_at: string }, now = Date.now()): boolean {
  return e.emotion === "curious" && (curiousExpired(e.content, Date.parse(e.created_at), now) || isEphemeralDeviceCurious(e.content));
}

const FILLER = /[不是的了对吧呢啊呀嘛就也还都把被给跟和那这个吗你我他她它在有没么什怎样会要去想说看]/;
function contentBigrams(text: string): Set<string> {
  const s = text.replace(/[^\p{L}\p{N}]/gu, "");
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); if (!FILLER.test(g)) out.add(g.toLowerCase()); }
  return out;
}

export function curiousRelevant(statement: string, text: string): boolean {
  const A = contentBigrams(statement), B = contentBigrams(text);
  let n = 0;
  for (const g of A) if (B.has(g) && ++n >= 2) return true;
  return false;
}

export function aboutOwnerTodo(statement: string, todoWhats: readonly string[]): boolean {
  return todoWhats.some((w) => curiousRelevant(statement, w));
}

export function recentTodoWhats(now = Date.now(), windowMs = CURIOUS_WINDOW_MS): string[] {
  try {
    return listTodos(200).filter((t) => {
      const at = Date.parse(t.createdAt);
      return !Number.isFinite(at) || now - at < windowMs + 86_400_000;
    }).map((t) => t.what).filter(Boolean);
  } catch { return []; }
}

export type CuriousReply = "refused" | "pending" | "ack" | "answered";
const REFUSED = /别(再)?问|不要(再)?问|不用(再)?问|别提|不想(聊|说|提)|不关你|少管|别管|问这(个|干嘛)|烦不烦|别打听/;
const PENDING = /还在|还没|没定|不知道|不清楚|不确定|再说|回头|之后|以后|看情况|待定|说不准|不好说|忘了|在忙|没空/;
const ACK = /^(嗯+|哦+|噢+|喔+|好+|啊+|行|对|是|哈+|呵+|嘿+|ok|OK)$/;
const FOLLOWUP_ASK = /^(?:什么|啥|啥呀|啥事|啥玩意|哪句|哪个|哪条|哪件|哪段|怎么了|咋了|说啥|说啥呢|展开说说|具体说说|细说说|什么东西|翻着啥了|翻到啥了|怎么回事|啥意思)[？?！!呀啊呢吗嘛哈]*$/;

const HOLLOW_CUE = /(?:翻到|看到|想起|提到|聊到|发现|碰到)(?:过|了)?(?:的|个|些|点)?.{0,8}(?:东西|事|事情|内容|话|玩意)|那(?:次|回|个|条|段|句).{0,12}(?:东西|事|事情|玩意)/;
const HOLLOW_META = /(?:聊天记录|聊天|记录|记忆|往事|那次|那回|以前|之前|刚才|现在|想起来|想起|翻到|看到|发现|碰到|东西|事情|内容|玩意|还有点|有点|挺有意思|有意思|好奇|突然|忽然|顺手|感觉|觉得|不错|还行|挺好|有点意思|真有意思|挺好奇)/g;

export function isHollowCuriousStatement(content: string): boolean {
  const t = content.trim();
  if (!t) return true;
  if (/[「「『“"][^」』”"]{2,}[」』”"]/.test(t)) return false;
  if (!HOLLOW_CUE.test(t)) return false;
  const stripped = t.replace(HOLLOW_META, "").replace(/[^\p{L}\p{N}]/gu, "");
  return contentBigrams(stripped).size < 2;
}

export function classifyCuriousReply(text: string): CuriousReply {
  const t = text.trim();
  if (REFUSED.test(t)) return "refused";
  if (PENDING.test(t)) return "pending";
  const bare = t.replace(/[\s。，,！!？?~～…\.]/g, "");
  if (FOLLOWUP_ASK.test(t) || (bare.length <= 8 && /[？?]$/.test(t) && /什么|啥|哪|怎么|咋/.test(bare))) return "pending";
  if (bare.length <= 1 || ACK.test(bare)) return "ack";
  return "answered";
}

export const CURIOUS_REPLY_MS = 10 * 60_000;
export const CURIOUS_REFUSE_MS = 30 * 60_000;
export const CURIOUS_RAISE_MS = 86_400_000;
export const CURIOUS_RAISE_ANY_MS = 3 * 3600_000;

export function curiousTopicOn(): boolean {
  return process.env.PARTITA_CURIOUS_TOPIC !== "0";
}

export function petGoalsFrom(episodes: readonly EpisodeLike[], marks: PetGoalMarks, now: number, done: readonly DoneLike[] = [], todoWhats: readonly string[] = []): PetGoal[] {
  const promises: PetGoal[] = [];
  const curious: PetGoal[] = [];
  const recent = [...episodes].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const e of recent) {
    const at = Date.parse(e.created_at);
    if (!Number.isFinite(at)) continue;
    if (e.self_gist && isPromise(e.self_gist) && now - at < PROMISE_WINDOW_MS && promises.length < 3) {
      const id = `promise:${e.id}`;
      const pk = promiseKindOf(e.self_gist, e.content);
      if (!pk) continue;
      if (marks.closed[id]) continue;
      if (pk.kind === "ask") {
        if (localDay(now) !== localDay(at)) continue;
      } else if (promiseKept(e, recent) || promiseDoneByWork(e, done) || promiseDismissedByHint(e, marks.dismissedHints)) continue;
      if (promises.some((p) => overlap(p.statement, e.self_gist) >= 0.6)) continue;
      promises.push({ id, statement: e.self_gist.trim(), source: "答应他的", evidence: e.content.trim().slice(0, 120), at,
        promiseKind: pk.kind, ...(pk.kind === "ask" ? { question: pk.question } : {}) });
    } else if (e.kind.startsWith("自我") && e.emotion === "curious" && now - at < CURIOUS_WINDOW_MS && curious.length < 3) {
      const id = `curious:${e.id}`;
      if (marks.closed[id] || curiousExpired(e.content, at, now) || isHollowCuriousStatement(e.content) || isEphemeralDeviceCurious(e.content)) continue;
      if (curiousResolvedByLater(e, recent)) continue;
      if (aboutOwnerTodo(e.content, todoWhats)) continue;
      curious.push({ id, statement: e.content.trim().slice(0, 80), source: "好奇的", evidence: e.content.trim().slice(0, 120), at });
    }
  }
  return [...promises, ...curious];
}

export function petGoalsLine(goals: readonly PetGoal[], now: number): string {
  if (!goals.length) return "";
  const ago = (at: number) => { const d = Math.floor((now - at) / 86_400_000); return d <= 0 ? "今天" : d === 1 ? "昨天" : `${d} 天前`; };
  const parts = goals.map((g) => g.source !== "答应他的" ? `你好奇的「${g.statement}」`
    : g.promiseKind === "ask" ? `你${ago(g.at)}问过他「${g.question}」（他还没答）`
    : `你${ago(g.at)}答应他的「${g.statement}」（还没兑现）`);
  return `你自己惦记着的事：${parts.join("；")}。心里有数就行，聊到相关的再自然提；没兑现的绝不说成办好了`;
}

export function petGoalsForReply(goals: readonly PetGoal[], text: string | null): PetGoal[] {
  return goals.filter((g) => g.source === "答应他的" || (text !== null && curiousRelevant(g.statement, text)));
}

const file = () => dataPath("pet-goals.json");
let cache: PetGoalMarks | null = null;
let persist = true;

function load(): PetGoalMarks {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), "utf8")) as PetGoalMarks; } catch { cache = { closed: {}, raised: {} }; }
  cache.closed ??= {}; cache.raised ??= {};
  return cache;
}
function save(): void {
  if (!persist) return;
  const f = file();
  try { fs.writeFileSync(`${f}.tmp`, JSON.stringify(load(), null, 1), "utf8"); fs.renameSync(`${f}.tmp`, f); }
  catch (e) { console.warn("[它的目标] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

export function petGoalMarks(): PetGoalMarks { return load(); }

export function keptPromiseIdsFrom(episodes: readonly EpisodeLike[], marks: PetGoalMarks, now: number, done: readonly DoneLike[] = []): string[] {
  const recent = [...episodes].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const out: string[] = [];
  for (const e of recent) {
    const at = Date.parse(e.created_at);
    if (!Number.isFinite(at) || now - at >= PROMISE_WINDOW_MS) continue;
    if (!e.self_gist || !isPromise(e.self_gist)) continue;
    const id = `promise:${e.id}`;
    if (marks.closed[id]) continue;
    const pk = promiseKindOf(e.self_gist);
    if (!pk || pk.kind === "ask") continue;
    if (promiseKept(e, recent) || promiseDoneByWork(e, done) || promiseDismissedByHint(e, marks.dismissedHints)) out.push(id);
  }
  return out;
}

function recentCompletedWork(now: number): DoneLike[] {
  const out: DoneLike[] = [];
  const win = PROMISE_WINDOW_MS + 86_400_000;
  try {
    for (const f of recentFacts(FACT_RECALL_WINDOW_MS, now)) {
      if (f.kind === "work_done" && f.ok) out.push({ what: f.what, at: f.at });
    }
  } catch {  }
  try {
    const judgedByTask = new Map<string, boolean>();
    for (const r of recentToolRuns(200, "work")) {
      if (r.taskId && r.arg.endsWith("·结果") && !judgedByTask.has(r.taskId)) {
        judgedByTask.set(r.taskId, r.ok);
      }
    }
    for (const t of loadWorkTasks(200)) {
      const doneAt = Date.parse(t.endedAt || t.startedAt);
      if (t.status !== "done" || !Number.isFinite(doneAt) || now - doneAt > win) continue;
      if (judgedByTask.get(String(t.id)) === false) continue;
      out.push({ what: `${t.skillName}（${t.input}）`, at: doneAt });
    }
  } catch {  }
  try {
    for (const j of recentOwnJobs(win, now, 100)) {
      if (j.ok) out.push({ what: `自己动手（${j.goal}）`, at: j.at });
    }
  } catch {  }
  return out;
}

export function petGoalsNow(now = Date.now()): PetGoal[] {
  try {
    const episodes = listEpisodes(300);
    const marks = load();
    const done = recentCompletedWork(now);
    const newlyKept = keptPromiseIdsFrom(episodes, marks, now, done);
    if (newlyKept.length) {
      for (const id of newlyKept) marks.closed[id] = { at: now, how: "kept" };
      save();
      console.log(`[它的目标] 核出 ${newlyKept.length} 条答应的事已办成并永久归档：${newlyKept.join("、")}`);
    }
    return petGoalsFrom(episodes, marks, now, done, recentTodoWhats(now));
  } catch { return []; }
}

export function closePetGoal(id: string, how: "done" | "dropped", now = Date.now()): void {
  load().closed[id] = { at: now, how };
  save();
}

export function dismissMatchingPromises(hint: string, now = Date.now()): string[] {
  const cleanHint = String(hint || "").trim();
  const dismissed: string[] = [];
  try {
    const marks = load();
    const prevHints = Array.isArray(marks.dismissedHints) ? marks.dismissedHints : [];
    const pruned = prevHints.filter((x) => Number.isFinite(x.at) && now - x.at <= PROMISE_WINDOW_MS);
    pruned.push({ hint: cleanHint.slice(0, 80), at: now });
    marks.dismissedHints = pruned.slice(-40);

    const goals = petGoalsNow(now).filter((g) => g.source === "答应他的");
    for (const g of goals) {
      const matchedByText = cleanHint
        ? (overlap(promiseTask(g.statement), cleanHint) >= 0.22 || curiousRelevant(g.statement, cleanHint))
        : false;
      const veryRecent = now - g.at <= 20 * 60_000;
      if (matchedByText || (!cleanHint && veryRecent)) {
        marks.closed[g.id] = { at: now, how: "dropped" };
        dismissed.push(g.id);
      }
    }
    save();
    if (dismissed.length) {
      console.log(`[它的目标] 随任务终止自动销账 ${dismissed.length} 条承诺：${dismissed.join("、")}`);
    }
  } catch {  }
  return dismissed;
}

export const PROMISE_RAISE_MS = 86_400_000;
export const PROMISE_RAISE_ANY_MS = 4 * 3600_000;

export function promiseToRaise(goals: readonly PetGoal[], raised: Readonly<Record<string, number>>, now: number): PetGoal | null {
  const last = Math.max(0, ...Object.entries(raised).filter(([k]) => !k.startsWith("curious:")).map(([, v]) => v));
  if (now - last < PROMISE_RAISE_ANY_MS) return null;
  return goals.find((g) => g.source === "答应他的" && !(raised[g.id] && now - raised[g.id] < PROMISE_RAISE_MS)) ?? null;
}

export function curiousToRaise(goals: readonly PetGoal[], raised: Readonly<Record<string, number>>, now: number): PetGoal | null {
  const last = Math.max(0, ...Object.entries(raised).filter(([k]) => k.startsWith("curious:")).map(([, v]) => v));
  if (now - last < CURIOUS_RAISE_ANY_MS) return null;
  return goals.find((g) => g.source === "好奇的" && !(raised[g.id] && now - raised[g.id] < CURIOUS_RAISE_MS)) ?? null;
}

export function notePetGoalRaised(id: string, now = Date.now()): void {
  load().raised[id] = now;
  save();
}

export function noteCuriousIfAsked(petLine: string, now = Date.now()): string | null {
  if (!/[?？]|吗|呢|么|不\S{0,2}$/.test(petLine)) return null;
  const g = petGoalsNow(now).find((x) => x.source === "好奇的" && curiousRelevant(x.statement, petLine));
  if (!g) return null;
  const m = load();
  m.raised[g.id] = now;
  m.asked = { id: g.id, at: now };
  save();
  return g.id;
}

export function armFreshPromiseAsk(now = Date.now(), goals: readonly PetGoal[] = petGoalsNow(now)): string | null {
  const m = load();
  if (m.asked && !m.asked.replied && now - m.asked.at <= CURIOUS_REPLY_MS) return null;
  const g = goals.find((x) => x.promiseKind === "ask" && now - x.at <= CURIOUS_REPLY_MS && !m.armed?.[x.id]);
  if (!g) return null;
  m.armed = Object.fromEntries(Object.entries(m.armed ?? {}).filter(([, t]) => now - t < 86_400_000));
  m.armed[g.id] = now;
  m.asked = { id: g.id, at: now };
  save();
  return g.id;
}

export function notePromiseAsked(id: string, now = Date.now()): void {
  const m = load();
  m.raised[id] = now;
  m.asked = { id, at: now };
  save();
}

export function noteOwnerReplyForCurious(text: string, now = Date.now()): { id: string; reply: CuriousReply } | null {
  const m = load();
  const a = m.asked;
  if (!a) return null;
  if (now - a.at > CURIOUS_REFUSE_MS) { delete m.asked; save(); return null; }
  const reply = classifyCuriousReply(text);
  if (reply === "refused") {
    m.closed[a.id] = { at: now, how: "dropped" };
    delete m.asked; save();
    return { id: a.id, reply };
  }
  if (a.replied || now - a.at > CURIOUS_REPLY_MS) return null;
  a.replied = true;
  if (reply === "answered") m.closed[a.id] = { at: now, how: "answered" };
  save();
  return { id: a.id, reply };
}

export function resetPetGoalsForTest(m: PetGoalMarks = { closed: {}, raised: {} }): void { cache = m; persist = false; }
