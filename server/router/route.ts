import type { JudgeChat } from "../judge/JudgeChat";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import type { RouteCapability } from "./capabilities";
import { type ActCap, type ReadCap, type RouteDecision, type RouteLabel, ROUTE_DECISIONS, isActCap, isReadCap } from "./vocab";
import { gateRoute } from "./gate";

export interface RouteInput {
  userText: string;
  recentCtx?: string;
  caps: readonly RouteCapability[];
  pending?: string;
  running?: readonly string[];
  skills?: readonly string[];
  mcpTools?: readonly string[];
  job?: string;
  activeGame?: string;
  othersAround?: boolean;
}

export interface RouteRead { cap: ReadCap; arg: string }
export interface RouteAct { cap: ActCap; arg: string; sure: boolean }
export interface RouteResult {
  decision: RouteDecision;
  reads: RouteRead[];
  act: RouteAct | null;
  ask: string;
  why: string;
  ok: boolean;
  via?: "gate" | "model";
}

const CONTROL_ACTS: readonly ActCap[] = ["confirm", "deny", "cancel"];

function capLine(c: RouteCapability): string {
  const yes = c.yes.length ? `\n  例·要用我：${c.yes.map((x) => `「${x}」`).join(" ")}` : "";
  const no = c.no.length ? `\n  例·别用我：${c.no.map((x) => `「${x}」`).join(" ")}` : "";
  return `[${c.cap}] ${c.name}（${c.kind === "read" ? "读" : "做"}）：${c.when}\n  arg 填：${c.arg}${yes}${no}`;
}

export function buildRoutePrompt(input: RouteInput): { system: string; user: string } {
  const system = `你是桌宠的「路由器」：结合最近对话读懂主人【这句话】，决定这一轮要不要动用能力、用哪些。
只输出 JSON，越短越好：{"d":"none|use|ask|lack","r":[["能力","要查的"]],"a":["能力","任务",1]或null,"q":"要问他的话"}
r＝读（可以好几个）；a＝做（最多一件，第三位 1＝口气明确的指令，0＝话没说满、系统会先问他一句）；q 只在 d=ask 时写。

四档怎么选：
- none：不用任何能力，直接聊天。闲聊、情绪、【陈述/报告】一件事（没在请你做、也没在问）、问你的看法、常识题、问你们以前聊过的事（你的记忆会自动带上）、「做个某某表情/动作」（那是你自己的身体）、消息里带「（还拖了个文件：…）」「（还递了一张图…）」（另有专门处理）、「提醒我/记一下」（待办另有专门处理），都是 none。
- use：要用下面清单里的能力。
- ask：主人要你【做】事，但关键的东西没说、最近对话里也补不出来（「把它删了」「转一下格式」「发给他」却不知道是哪个、给谁）。上文补得出来就不算 ask。⚠ 问微信、见闻、做事记录里的内容（谁找我、会上说了啥、群里有什么、装好没）去读了就知道，【不算】缺信息，别 ask，直接用对应的读。
- lack：要做的事清单里【一个都】办不了：现实世界里的动作、没接上的设备（灯/空调）、打电话、付钱。⚠ 本机电脑上的活（建/改/读文件、跑命令、下载、安装、整理资料）dsh 办得了，不是 lack。

能力清单（只能从这里挑，能力名用方括号里的英文）：
${input.caps.map(capLine).join("\n")}

另外三种「做」是回答等点头 / 正在跑的那件事，不在清单里：
- confirm：有事在等主人点头（下面写着，或你上一句刚问过「要我去弄吗」这类），他说好/嗯/对/可以/搞吧/动手吧。⚠ 这时写 "a":["confirm","",1]，不是再派一次 dsh。
- deny：同上，他说不用/算了/先别。
- cancel：有活正在跑，他喊停。

动手的分寸（都是真机撞出来的）：
- 最近对话里只有主人的话算吩咐。你自己说过的「这就去弄」、旁人说的，都不算，除非他这句明确答应。
- 第三位填 1：明确的指令。填 0：像在请你做但话没说满（「这个PDF好长」「要不看看磁盘」）。只是聊到、问它是什么、问你会不会：none。拿不准就用 0 别用 none：问一句的代价是他回个不用，把真指令丢掉他只会以为你坏了。
- 语气软不等于不是指令：「帮我建个文件吧」「顺手导出来呗」照样是做。分界只有一条：他是让你去做，还是在说这件事。
- 同一件事又说一遍还是指令，通常是上次没办成或他没看到结果；催你重做（「刚才没成，再跑一次」「权限批了，再来」）也是，别答应一声就完。
- 冲着【手上或上一件活】的结果来的（「乱码了」「打不开」「是空的」「检查一下什么问题」「换个编码」）是让你接着办，用 dsh；只是道谢、闲扯、说别弄了，不算。
- 打趣拌嘴、夸张到办不到（「把我电脑炸了哈哈」）、把要不要做说反了（「帮我删了……算了别删」）是 none。边说边补充是哪个东西（「帮我装个某某，就是那个做表格的」）不算反悔，照常做。
- 「帮我装个 XX」「下个 XX」是活，用 dsh，别因为听着像系统操作就 none。
- 同一件事有登记技能就优先用技能，没有才 open 或 dsh。技能后面的【经验】是撞出来的，写 arg 时照着来；【战绩】差的、主人说过不对的别当首选。

其它规则：
- 他说「再试试」「再来一遍」「接着弄」「这个有问题你看看」，句子里没有任务，指的是【手上或上一件活】：用 dsh（上一件是登记技能就用那条技能），arg 写成离开这段对话也看得懂的一句活，带上路径和文件名，别照抄他的原话。
- 「提醒我」「记一下」是记待办，none，不是要你动手；除非他明确说写进某个文件。
- 问客观事实（赛程比分、谁打谁、某某是谁/是什么、最近的活动新番、天气价格）宁可搜，别凭印象答。
- 问之前替他办的活「做完没 / 装好没 / 放哪了」是 worklog_read（翻记录），不是让你再做一遍。
- 追问或质疑刚才聊到的微信消息细节（谁发的、几点、原话、记录到哪了），要 wechat_read 重查，别凭前面说过的话答。
- 上文在聊微信/群里的事时，他说的「记录」「消息」指聊天记录，用 wechat_read，不是 worklog_read；让你「看一下他们说的是啥」也是 wechat_read，不是 search。
- 【联机游戏陪玩对象三态判定（重要）】：用户说「一起来玩星露谷 / MC / 某游戏吧」「走去种地」「陪我开荒」等模糊邀约时，先结合【当前说话环境】和【最近对话】判断【陪玩对象是不是你（桌宠）】：
  ① 明确在叫你一起玩（如独处时冲你说「一起来玩MC吧 / 走去种地吧 / 陪我挖矿」，或明确叫了桌宠名字/让你当队友）→ game_teammate 且第三位填 1（立刻开始准备并拉起游戏）；
  ② 拿不准是不是在叫你（如房间里有旁人且没点名说「一起来玩MC吧」，或只是随口念叨「好无聊啊好想玩星露谷」「要不开一把MC？」）→ game_teammate 且第三位填 0（先轻声问一句是在叫你陪玩吗，绝不贸然启动）；
  ③ 明显不是在叫你（如在叫室友/朋友/老王/小陈「哎老王一起来玩MC」「晚上跟同学玩星露谷」「朋友拉我开黑」、或在讲过去玩过/问攻略/看视频）→ 必须选 none（完全不动、不启动、不打扰）。
- 【当前联机游戏队友状态】为进行中时，凡是给游戏里队友的任何模糊指令、分工建议、目标调整、叫停歇会儿、退出队友，都选 game_teammate（不要误判成 dsh，也不要因为措辞模糊漏成 none）；但纯闲聊/夸赞/吐槽或查游戏外的事情（查天气/读微信/找文件）照常走 none 或对应读能力。`;
  const user = [
    `【当前说话环境】${input.othersAround ? "房间里有旁人或多人对话（未点名时注意区分是否在叫桌宠）" : "用户与桌宠独处"}`,
    `【等你点头的事】${input.pending || "无"}`,
    `【正在跑的活】${input.running?.length ? input.running.join("；") : "无"}`,
    `【当前联机游戏队友状态】${input.activeGame || "未开启"}`,
    `【登记过的技能】${input.skills?.length ? input.skills.join("、") : "无"}`,
    `【接入的外部工具】${input.mcpTools?.length ? input.mcpTools.join("；") : "无"}`,
    `【手上或上一件活】${input.job || "无"}`,
    `【最近对话】\n${input.recentCtx || "（无）"}`,
    `【这句话】${input.userText}`,
  ].join("\n");
  return { system, user };
}

const NONE = (ok: boolean, why = ""): RouteResult => ({ decision: "none", reads: [], act: null, ask: "", why, ok });

export function parseRoute(raw: string, caps: readonly RouteCapability[]): RouteResult {
  let j: Record<string, unknown>;
  try { j = parseJudgeJson<Record<string, unknown>>(raw); } catch { return NONE(false, "输出解析不了"); }
  if (!j || typeof j !== "object") return NONE(false, "输出不是对象");
  const allowed = new Set<string>(caps.map((c) => c.cap));
  const str = (v: unknown, n = 120) => (typeof v === "string" ? v.trim().slice(0, n) : "");

  const pair = (v: unknown): [unknown, unknown, unknown] => Array.isArray(v) ? [v[0], v[1], v[2]]
    : v && typeof v === "object" ? [(v as Record<string, unknown>).cap, (v as Record<string, unknown>).arg, (v as Record<string, unknown>).sure] : [undefined, undefined, undefined];
  const reads: RouteRead[] = [];
  const rawReads = j.r ?? j.reads;
  for (const r of Array.isArray(rawReads) ? rawReads : []) {
    const [cap, a1] = pair(r);
    if (isReadCap(cap) && allowed.has(cap) && !reads.some((x) => x.cap === cap)) reads.push({ cap, arg: str(a1) });
  }
  let act: RouteAct | null = null;
  const rawAct = j.a !== undefined ? j.a : j.act;
  if (rawAct) {
    const [cap, a1, sure] = pair(rawAct);
    if (isActCap(cap) && (allowed.has(cap) || CONTROL_ACTS.includes(cap))) {
      act = { cap, arg: str(a1, 300), sure: !(sure === 0 || sure === false || sure === "0") };
    }
  }
  const d = j.d ?? j.decision;
  let decision: RouteDecision = (ROUTE_DECISIONS as readonly string[]).includes(String(d)) ? d as RouteDecision : "none";
  const why = str(j.why, 40);
  const ask = str(j.q ?? j.ask, 120);
  if (decision === "use" && !reads.length && !act) return NONE(true, why || "说要用却没给能力");
  if (decision === "none" && (reads.length || act)) decision = "use";
  if (decision === "ask" || decision === "lack") return { decision, reads: [], act: null, ask: decision === "ask" ? ask : "", why, ok: true };
  return { decision, reads, act, ask: "", why, ok: true };
}

const CHAT_CUE = /微信|群里|群消息|群记录|聊天记录|@你|发的消息|那条消息/;
const WORK_CUE = /装|解压|生成|下载|文件|做完|弄好|办好|表格|跑完|删|复制|放哪|整理|改好/;

export function fixChatRecordRead(r: RouteResult, input: Pick<RouteInput, "userText" | "recentCtx" | "caps">): RouteResult {
  if (!r.reads.some((x) => x.cap === "worklog_read") || !input.caps.some((c) => c.cap === "wechat_read")) return r;
  const tail = (input.recentCtx ?? "").trim().split("\n").slice(-2).join("\n");
  if (!CHAT_CUE.test(tail) || WORK_CUE.test(input.userText)) return r;
  const reads: RouteRead[] = [];
  for (const x of r.reads) {
    const y = x.cap === "worklog_read" ? { cap: "wechat_read" as const, arg: x.arg } : x;
    if (!reads.some((z) => z.cap === y.cap)) reads.push(y);
  }
  return { ...r, reads };
}

const EXPLICIT_BROWSER_TOOL_RE = /playwright|用浏览器(?:直读|读|打开|看)|在(?:那个|刚才那个|调试)?浏览器里?(?:找|看|读|打开|查)|不是(?:直接)?截图|别(?:直接)?截图|不要(?:直接)?截图/i;
const BROWSER_STOP_OR_CHITCHAT_RE = /停下|不用了|算了|别弄了|什么是\s*playwright|playwright\s*是啥/i;

export function fixBrowserToolRoute(r: RouteResult, input: Pick<RouteInput, "userText" | "recentCtx" | "caps">): RouteResult {
  if (!input.caps.some((c) => c.cap === "dsh")) return r;
  if (r.act && (r.act.cap === "dsh" || CONTROL_ACTS.includes(r.act.cap))) return r;
  const text = (input.userText ?? "").trim();
  if (!text || BROWSER_STOP_OR_CHITCHAT_RE.test(text)) return r;
  if (!EXPLICIT_BROWSER_TOOL_RE.test(text)) return r;
  const reads = r.reads.filter((x) => x.cap !== "look");
  return {
    ...r,
    decision: "use",
    reads,
    act: { cap: "dsh", arg: text.slice(0, 300), sure: true },
    ask: "",
    why: r.why || "明确要求走浏览器直读工具而非截屏",
  };
}

export function toLabel(r: RouteResult): RouteLabel {
  return {
    decision: r.decision,
    reads: r.reads.map((x) => x.cap),
    act: r.act?.cap ?? null,
    ...(r.act && !r.act.sure && !CONTROL_ACTS.includes(r.act.cap) ? { actUnsure: true } : {}),
  };
}

export async function decideRoute(chat: JudgeChat, input: RouteInput): Promise<RouteResult> {
  const gated = gateRoute({ userText: input.userText, pending: input.pending, running: !!input.running?.length, recentCtx: input.recentCtx });
  if (gated) return gated;
  const { system, user } = buildRoutePrompt(input);
  try {
    const raw = await chat({ system, user, maxTokens: 200, temperature: 0, json: true });
    return { ...fixBrowserToolRoute(fixChatRecordRead(parseRoute(raw, input.caps), input), input), via: "model" };
  } catch (e) {
    return NONE(false, e instanceof Error ? e.message.slice(0, 40) : "调用失败");
  }
}
