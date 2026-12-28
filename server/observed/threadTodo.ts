import { critiquesAssistantOutput } from "./outputFeedback";
import type { JudgeChat } from "../judge/JudgeChat";
import {
  type CrossChatTask,
  formatCrossChatBlock,
  misattributedCrossChatRecipient,
  pickCrossChatHints,
} from "../goals/crossChatContext";
import { generalTeaching, explicitlyJoking, unclaimedInvitation, heardForOwner, isOwnLine, ownLineAboutOther, ownLineNotTodo, otherPartySummaryQuote, ephemeralImmediateTodo } from "../goals/ownLine";
import { offlineErrandOfferBlocked, petCanShort, petCantDo } from "../goals/petCan";
import { findQuote } from "../sessions/logic";
import { clipRaw } from "./segmentRaw";
import type { Episode, Thread } from "./threads";
import { appHm, appParts } from "../timezone";

export type AppTaskKind = "quick" | "deliver";
export interface ThreadTodo {
  threadId: string; userTodo: string | null; appTask: string | null; quote: string | null;
  kind?: AppTaskKind | null;
  files?: string | null;
  query?: string | null;
}

export const TODO_SYSTEM = `下面是主人经历里的一件事：名字，和这件事按时间排好的段落（微信聊天要点 / 随身听或会议录音的要点 / 屏幕或截图里看到的）。
录音来的段落下面可能跟着「原话」：机器转写的逐句原文，人名、专业词、药名常被听成别的字或一串字母。要点是从原话里摘的，摘的时候常漏掉要紧的交代 —— 要弄清他被交代了什么，以原话为准，要点只当目录；听歪的词按上下文猜出本来是什么词再写。
列出主人在这里要做的事（这些段落有时混着好几件，那就各列一条，最多 5 条；他什么都不用做就空列表）。每条：
- userTodo：他自己要做什么，一句话、20 个字以内、动词开头，写清是什么事（要做出什么东西、关于什么）。要去、要参加、要上的也算
- appTask：桌宠（他电脑上的助手，${petCanShort()}）能先替他做什么，一句话、30 个字以内。帮不上 → null。要替他发出去、交上去、付钱、登录、到场，或者只是提醒他 —— 它都做不了，也写 null（替他拟好让他自己发可以）
- kind：appTask 是哪一种 —— "quick"＝查一下、回他一句话就够；"deliver"＝要做成能交出去的文件（他被交代要交的东西，或者做这件事本来就要出的文件）。appTask 是 null 时写 null
- files：kind 是 deliver 时，要交哪几种文件（文档 / 表格 / 演示稿 / 代码 / 图，按这件事的需要写）；不是 deliver 写 null
- query：kind 是 quick 时，拿去搜的一句话；不是 quick 写 null
- quote：段落或原话里能看出他要做这件事的一句，照抄，不许改写
分清是谁的事：微信要点里「某某：……」是某某说的，那句里的「我」是某某、不是主人；主人自己说的标着「我（主人自己）」。别人要做的事不算他的；要点里写「对方说/对方要…」的是对方自己在办的事，主人替别人现场出主意或远程指点对方操作对方设备的，动作执行者是对方也不算主人的待办。如遇多人排班表、考场表、轮值表或分组名单，必须对照下方【主人姓名与常用称呼】，只抽取写有主人姓名/称呼的那一行对应的安排，绝不把别人的场次/房间/时间抽成主人的待办。
当场随口一说的即时休闲或过渡小动作（刚说完就顺手做完、事后不需要跟进的，比如趁等外卖顺手先玩一把、聊天里当场随手截个图发对方看）不要记成待办；只记事后仍需他去办、去赴约或跟进的事。
全员具体安排适用于主人时记入；课堂泛泛要求、说笑和征集志愿者留在笔记。有人接下邀请时引述主人的认领。
若下方附有【其他聊天里已挂着的关联事项】，当主人在当前聊天里只是顺口提起别处已有的任务且省略了交付对象（如「睡醒把结果发过去」「弄完交过去」）时，绝不要把当前聊天对象误写成收件人；如果当前对象并未另要一份，不要凭这句进度闲聊新造一条「发给当前对象」的待办。
对助手的错误回复、推荐或提醒提出质疑，是在反馈系统表现。只有原话另外明确委托核实或办理时才抽取该委托。只照段落和原话里有的说，不许编没有的事。只输出 JSON：{"todos": [{"userTodo": …, "appTask": …, "kind": …, "files": …, "query": …, "quote": …}]}`;

export const TODO_PROMPT_MAX = 14000;
export const RAW_BUDGET = 8000;
const RAW_MIN_PER_SEG = 400;
export function todoPrompt(
  t: Thread,
  eps: readonly Episode[],
  raw: ReadonlyMap<string, string> = new Map(),
  crossHints: readonly CrossChatTask[] = [],
  aliases: readonly string[] = [],
): string {
  const segs = eps.flatMap((e) => e.segs);
  const withRaw = segs.filter((s) => raw.has(s.id)).length;
  const per = withRaw ? Math.max(RAW_MIN_PER_SEG, Math.floor(RAW_BUDGET / withRaw)) : 0;
  const lines = segs.map((s) => {
    const head = `- ${md(s.at)} ${CH[s.channel] ?? s.channel}${s.label ? `·${s.label}` : ""}：${s.gist}`;
    const r = raw.get(s.id);
    return r ? `${head}\n  原话（机器转写）：\n${clipRaw(r, per).split("\n").map((x) => `    ${x}`).join("\n")}` : head;
  });
  let body = lines.join("\n");
  while (body.length > TODO_PROMPT_MAX && lines.length > 1) { lines.shift(); body = lines.join("\n"); }
  const cross = formatCrossChatBlock(crossHints);
  const validAliases = [...new Set(aliases.map((a) => a.trim()).filter((a) => a.length >= 2))];
  const aliasLine = validAliases.length
    ? `\n【主人姓名与常用称呼】${validAliases.join("、")}（多人排班表/考场表/分组名单里，只抽含上述姓名/称呼的那一行）`
    : "";
  return `这件事：${t.title}${aliasLine}\n\n${body}${cross ? `\n${cross}` : ""}`;
}
const md = (ms: number) => { const p = appParts(ms); return `${p.month}-${p.day} ${appHm(ms)}`; };
const CH: Record<string, string> = { email: "邮件主题和摘要", chat: "微信", recording: "随身听", phone: "手机截图", screen: "屏幕", ambient: "环境", world: "外界", media: "视频" };
const episodeSource = (eps: readonly Episode[]): string => {
  const e = eps[0];
  return e ? `${CH[e.channel] ?? e.channel}${e.label ? `·${e.label}` : ""}` : "";
};

const str = (v: unknown, n: number): string | null => (typeof v === "string" && v.trim() && !/^(null|无|没有)$/i.test(v.trim()) ? v.trim().slice(0, n) : null);

export const MAX_TODOS = 5;

const flat = (s: string) => s.replace(/[\s，。！？、,.!?：:]/g, "");
const HEARD_WHO = /^(主人说|主人问|旁边有人说|有人说|视频里|课上|会上|像是[^:：]{1,12}说)[:：]\s*/;
export function heardQuote(quote: string, eps: readonly Episode[], rawLines: ReadonlyMap<string, string>): { self: boolean; text: string; inClass: boolean } | null {
  const q = flat(quote);
  if (q.length < 4) return null;
  const segs = eps.flatMap((e) => e.segs);
  const has = (body: string) => { const b = flat(body); return b.length >= 4 && (b.includes(q) || q.includes(b)); };
  if (segs.some((s) => s.channel !== "recording" && s.gist.split(/\s\/\s/).some(has))) return null;
  for (const s of segs) {
    if (s.channel !== "recording") continue;
    const points = s.gist.split(/\s\/\s/);
    const inClass = points.some((p) => /^(课上|会上)[:：]/.test(p));
    const raw = (rawLines.get(s.id) ?? "").split("\n").map((l) => /^\S+ ([^：]*)：(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
    const line = raw.find((m) => has(m[2]));
    if (line) return { self: line[1] === "他说", text: line[2], inClass };
    const p = points.find((x) => has(x.replace(HEARD_WHO, "")));
    if (p) {
      const said = /^主人[说问][:：]/.test(p) && (!raw.length || raw.some((m) => m[1] === "他说"));
      return { self: said, text: p.replace(HEARD_WHO, ""), inClass };
    }
  }
  return null;
}

export function wrongRosterSlotForOwner(userTodo: string, quote: string, aliases: readonly string[]): boolean {
  const validAliases = aliases.map((a) => a.trim()).filter((a) => a.length >= 2);
  if (!validAliases.length || !quote || !userTodo) return false;
  if (!validAliases.some((a) => quote.includes(a))) return false;
  const chunks = quote
    .split(/(?=(?:\d{1,2}\s*[日号]|周[一二三四五六日天]|星期[一二三四五六日天]|第[一二三四五六七八九十\d]+(?:组|批|场))\s*(?:上午|下午|晚上|晚|早)?[：:])|[\n；;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  if (chunks.length < 2) return false;
  const roomRe = /\b[A-Za-z]\d{3,4}\b/g;
  const ownerRooms = new Set<string>();
  const otherRooms = new Set<string>();
  for (const ch of chunks) {
    const rooms = [...ch.matchAll(roomRe)].map((m) => m[0].toUpperCase());
    if (!rooms.length) continue;
    const hasOwner = validAliases.some((a) => ch.includes(a));
    for (const r of rooms) {
      if (hasOwner) ownerRooms.add(r);
      else otherRooms.add(r);
    }
  }
  if (!ownerRooms.size || !otherRooms.size) return false;
  const todoRooms = [...userTodo.matchAll(roomRe)].map((m) => m[0].toUpperCase());
  if (!todoRooms.length) return false;
  return todoRooms.some((r) => otherRooms.has(r) && !ownerRooms.has(r));
}

export function parseThreadTodo(
  raw: string,
  t: Thread,
  eps: readonly Episode[],
  rawLines: ReadonlyMap<string, string> = new Map(),
  aliases: readonly string[] = [],
  crossHints: readonly CrossChatTask[] = [],
): ThreadTodo[] | null {
  let j: Record<string, unknown>;
  try { j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; }
  if (!Array.isArray(j.todos)) return null;
  const said = (s: Episode["segs"][number]) => (rawLines.get(s.id) ?? "").split("\n").map((l) => l.replace(/^\S+ [^：]*：/, "")).filter(Boolean);
  const gistLines = eps.flatMap((e) => e.segs.flatMap((s) => s.gist.split(/\s\/\s/)));
  const src = eps.flatMap((e) => e.segs.flatMap((s) => [...s.gist.split(/\s\/\s/), ...said(s)])).join("\n");
  const curSource = episodeSource(eps);
  return (j.todos as Record<string, unknown>[]).slice(0, MAX_TODOS).map((x) => {
    const q = str(x?.quote, 200);
    const userTodo = str(x?.userTodo, 40);
    const resolvedQuote = q ? findQuote(q, src) : null;
    const offered = str(x?.appTask, 60);
    const appTask = offered && (petCantDo(offered) || !!offlineErrandOfferBlocked({ ask: "", task: offered }, userTodo ?? "", resolvedQuote ?? q ?? "")) ? null : offered;
    const kind: AppTaskKind | null = !appTask ? null : x?.kind === "deliver" ? "deliver" : x?.kind === "quick" ? "quick" : null;
    return {
      threadId: t.id, userTodo, appTask, quote: resolvedQuote, kind,
      files: kind === "deliver" ? str(x?.files, 60) : null,
      query: kind === "quick" ? str(x?.query, 60) ?? appTask : null,
    };
  }).filter((x) => x.userTodo
    && !critiquesAssistantOutput(x.quote ?? "")
    && !otherPartySummaryQuote(x.quote ?? "")
    && !ephemeralImmediateTodo(x.userTodo, x.quote ?? "")
    && !(x.quote && wrongRosterSlotForOwner(x.userTodo, x.quote, aliases))
    && !(x.quote && isOwnLine(x.quote) && (ownLineAboutOther(x.quote) || ownLineNotTodo(x.quote))))
    .filter((x) => {
      if (!crossHints.length || !x.userTodo || !x.quote) return true;
      const hit = misattributedCrossChatRecipient(x.userTodo, x.quote, curSource, crossHints, gistLines);
      if (hit) {
        console.log(`[事件待办·跨群护栏] 拦截误归属「${x.userTodo}」（${curSource}）：省略对象且该主题已挂在「${hit.source}」（${hit.what}）`);
        return false;
      }
      return true;
    })
    .filter((x) => { const h = x.quote ? heardQuote(x.quote, eps, rawLines) : null; if (!x.quote) return !eps.some(e => e.channel === "recording");
      if (explicitlyJoking(x.quote) || unclaimedInvitation(x.quote)) return false;
      if (!h) return !eps.every(e => e.channel === "recording");
      return !(h.inClass && generalTeaching(h.text)) && (h.self || heardForOwner(h.text, aliases, h.inClass)); });
}

export async function threadTodos(
  threads: readonly Thread[],
  episodes: readonly Episode[],
  judge: JudgeChat,
  failed?: { ids: string[]; error: string },
  raw: ReadonlyMap<string, string> = new Map(),
  aliases: readonly string[] = [],
  crossPool: readonly CrossChatTask[] = [],
  preGate?: (lines: readonly string[]) => Promise<boolean>,
): Promise<ThreadTodo[]> {
  const byId = new Map(episodes.map((e) => [e.id, e]));
  const out: ThreadTodo[] = [];
  const runningPool: CrossChatTask[] = [...crossPool];
  for (const t of threads) {
    const eps = t.episodeIds.map((id) => byId.get(id)).filter((e): e is Episode => !!e);
    const curSource = episodeSource(eps);
    const epText = eps.flatMap((e) => e.segs.map((s) => s.gist)).join("\n");
    const rawLines = eps.flatMap((e) => e.segs.flatMap((s) => {
      const r = raw.get(s.id);
      return r ? r.split("\n") : s.gist.split(/\n| \/ /);
    }));
    if (preGate && !(await preGate(rawLines))) continue;
    const crossHints = pickCrossChatHints(epText, curSource, runningPool);
    try {
      const r = parseThreadTodo(
        await judge({ system: TODO_SYSTEM, user: todoPrompt(t, eps, raw, crossHints, aliases), maxTokens: 900, json: true }),
        t,
        eps,
        raw,
        aliases,
        crossHints,
      );
      if (r) {
        out.push(...r);
        for (const item of r) {
          if (item.userTodo && curSource) {
            runningPool.push({ what: item.userTodo, source: curSource, ...(item.quote ? { quote: item.quote } : {}) });
          }
        }
      } else if (failed) { failed.ids.push(t.id); failed.error ||= "回答不是要的格式"; }
    } catch (e) { if (failed) { failed.ids.push(t.id); failed.error ||= e instanceof Error ? e.message : String(e); } }
  }
  return out;
}

export function matchThreads(goldSegs: ReadonlyMap<string, string | null>, threads: readonly Thread[]): Map<string, { threadId: string; overlap: number }[]> {
  const out = new Map<string, { threadId: string; overlap: number }[]>();
  for (const t of threads) {
    const n = new Map<string, number>();
    for (const id of t.segIds) { const g = goldSegs.get(id); if (g) n.set(g, (n.get(g) ?? 0) + 1); }
    for (const [g, k] of n) out.set(g, [...(out.get(g) ?? []), { threadId: t.id, overlap: k }]);
  }
  for (const v of out.values()) v.sort((a, b) => b.overlap - a.overlap);
  return out;
}

export const SAME_TODO_SYSTEM = `给你主人在某件事里要做的事：一句「标准答案」，和助手列的几条。判断助手哪几条说的就是标准答案那个要做的动作。
标准答案常常说得笼统（「交一份报告」「去参加比赛」），助手说得具体：只要那条就是在做标准答案说的那件事（具体的那份报告、那场比赛），就算对上；说法不同没关系。
只是同一件事里另一个不相干的动作，不算。
输出 {"same": [对上的条号, …]}，一条都没对上就 {"same": []}。只输出 JSON。`;

export const DEDUPE_SYSTEM = `下面是从主人这几天的经历里列出来的待办（编号、时间、出处、要做什么）。很多条说的是同一件要做的事（同一件事在几个时候、几个地方各被提了一次）。
把说的是同一件要做的事的合成一组；不同的事分开，只是同一批人、同一天、同一个群不算同一件。
每组写一句合并后的待办（12 个字以内，用最新、最具体的说法）。
输出 {"groups": [{"todo": "合并后的一句", "items": [编号, …]}]}。每个编号恰好出现一次（只有自己一条的也单独一组）。只输出 JSON。`;

export interface MergedTodo { todo: string; items: number[] }

export function parseDedupe(raw: string, n: number): MergedTodo[] {
  let j: Record<string, unknown> | null = null;
  try { j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch {  }
  const used = new Set<number>();
  const out: MergedTodo[] = [];
  for (const g of (Array.isArray(j?.groups) ? j!.groups : []) as { todo?: unknown; items?: unknown }[]) {
    const items: number[] = [];
    for (const k of (Array.isArray(g?.items) ? g.items : []).map(Number)) if (Number.isInteger(k) && k >= 1 && k <= n && !used.has(k)) { used.add(k); items.push(k); }
    if (!items.length) continue;
    out.push({ todo: str(g?.todo, 24) ?? "", items: items.map((k) => k - 1) });
  }
  for (let k = 1; k <= n; k++) if (!used.has(k)) out.push({ todo: "", items: [k - 1] });
  return out;
}

export async function dedupeTodos(todos: readonly ThreadTodo[], label: (t: ThreadTodo) => string, judge: JudgeChat): Promise<MergedTodo[]> {
  if (todos.length < 2) return todos.map((_, i) => ({ todo: "", items: [i] }));
  const raw = await judge({ system: DEDUPE_SYSTEM, user: todos.map((t, i) => `${i + 1}. ${label(t)}：${t.userTodo}`).join("\n"), maxTokens: 4000, json: true }).catch(() => "");
  return parseDedupe(raw, todos.length).map((g) => ({ ...g, todo: g.todo || todos[g.items[g.items.length - 1]].userTodo! }));
}
