export type FactKind =
  | "file_write"
  | "file_read"
  | "work_start"
  | "work_done"
  | "work_failed"
  | "install"
  | "open"
  | "search"
  | "device_act";

export interface Fact {
  kind: FactKind;
  what: string;
  ok: boolean;
  at: number;
}

export const MAX_FACTS = 40;
export const FACT_WINDOW_MS = 2 * 3600_000;
export const FACT_RECALL_WINDOW_MS = 2 * 86400_000;

const facts: Fact[] = [];

export function recordFact(kind: FactKind, what: string, ok = true, at = Date.now()): void {
  facts.push({ kind, what: String(what || "").slice(0, 160), ok, at });
  if (facts.length > MAX_FACTS) facts.splice(0, facts.length - MAX_FACTS);
}

export function recentFacts(windowMs = FACT_WINDOW_MS, now = Date.now()): Fact[] {
  return facts.filter((f) => now - f.at <= windowMs);
}

export function clearFactsForTest(): void { facts.length = 0; }

export function didAny(kind: FactKind, windowMs = FACT_WINDOW_MS, now = Date.now()): boolean {
  return recentFacts(windowMs, now).some((f) => f.kind === kind && f.ok);
}

const KIND_WORD: Record<FactKind, string> = {
  file_write: "写了文件", file_read: "读了", work_start: "起了任务",
  work_done: "办成了", work_failed: "没办成", install: "装东西",
  open: "打开了", search: "搜了", device_act: "操作了设备",
};

export const FACT_NOTE_HEAD = "（……我心里过一遍";

export function windowWords(ms: number): string {
  const m = Math.round(Math.max(0, ms) / 60_000);
  if (m < 60) return `${m} 分钟`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} 个小时`;
  return `${Math.round(h / 24)} 天`;
}

export function factSelfNote(windowMs = FACT_WINDOW_MS, now = Date.now(), busy = false): string {
  const rs = recentFacts(windowMs, now);
  const span = windowWords(windowMs);
  const tail = busy
    ? "手上这会儿【确实有一趟活在跑】，还没有结果。"
      + "所以现在既不能说「弄好了」（还没回来），也不能说「我什么都没做、得等谁来派活」（就是我自己在跑）。"
      + "老实说一句正在弄、等它回来就行。）"
    : `除此之外，这 ${span}里我没有真的做过别的事——没建过别的文件、没装过任何东西、没跑过别的活。`
      + "要是我心里冒出「我早就弄好了」这种念头，那是我编的，不是真的。"
      + "再早的事不在这张清单上——那时候办没办成我这会儿说不准，也别断定「还没做」。）";
  if (!rs.length) return `${FACT_NOTE_HEAD}：${busy ? "这一趟才刚开始跑，还没有结果" : `这 ${span}里我什么都还没动手做`}。${tail}`;
  const lines = rs.slice(-12).map((f) => `${agoWords(now - f.at)}${f.ok ? "" : "（没成）"}${KIND_WORD[f.kind]}：${f.what}`);
  return `${FACT_NOTE_HEAD}我实际做过的事：${lines.join("；")}。${tail}`;
}

export function agoWords(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return "刚刚：";
  if (m < 60) return `${m} 分钟前：`;
  const h = Math.floor(m / 60);
  return `${h} 小时前：`;
}

export function shouldInjectFacts(userText: string, windowMs = FACT_WINDOW_MS, now = Date.now(), busy = false): boolean {
  if (busy) return true;
  if (recentFacts(windowMs, now).length) return true;
  const t = String(userText || "").replace(/\s/g, "");
  return /(做好了吗|弄好了吗|好了没|成了吗|做完了吗|怎么样了|进度|结果呢|在哪|建好了|装好了|你做了什么|干了什么)/.test(t);
}

const SAID_STARTING =
  /(这就去|马上去|这就弄|这就查|这就改|这就写|我开工了|开工了|在弄了|正在弄|去弄了|去查了|我先去|先把.{0,12}(翻出来|查清楚|查一下|确认下|确认一下)|(弄|做|装|查|改|写)好了(就)?(喊|叫|告诉)你|等我(消息|好消息))/;

const WILL_DO = /(这就|马上|现在|我来|我去|重新|重|再|接下来|待会儿?|等下)[^。！？\n]{0,12}(写|改|弄|做|装|查|跑|试|排查|检查|处理)[一了]?(遍|下|次)?/;
const ASK_WAIT = /(你?稍等|等我一?下|等一下|马上好|一会儿?(就)?(告诉|喊|叫|给)你|回头(告诉|喊|叫)你|等着|等我)/;

export function looksLikeEmptyPromise(line: string): boolean {
  const t = String(line || "");
  if (!t) return false;
  if (SAID_STARTING.test(t)) return true;
  return WILL_DO.test(t) && ASK_WAIT.test(t);
}

const DO_VERB = "(写|改|弄|做|装|查|跑|试|排查|检查|处理|重写|修)";
const ACT_SHAPE = new RegExp(
  "(把|将)[^。！？\\n]{0,20}(修好|弄好|改好|写好|做好|办好|搞定|找出来|翻出来|重写|装上|建好|存好)"
  + `|(我|咱)[^。！？\\n]{0,8}(去|来)?${DO_VERB}`,
);
const NULL_SUBJECT_ACT = new RegExp(`(^|[，,、）)]|\\s)[^。！？\\n]{0,6}${DO_VERB}`);
const SECOND_PERSON = /[你他她它]/;
const FORWARD = new RegExp(
  "(这就|马上|现在|这回|这次|接下来|待会儿?|等下|稍等|回头|一会儿|重新|我来|我去)"
  + "|等(你|我)(的)?(好)?消息"
  + "|(好了|完了|弄好|修好|写好)(就)?(喊|叫|告诉)你",
);
const ASKING = /[？?]\s*$|(吗|呢|吧|么)[？?！!。]?\s*$|要不要|行不行|好不好|成不成|可以吗|用不用/;

export function looksLikePlannedAction(line: string): boolean {
  const t = String(line || "").trim();
  if (!t) return false;
  if (ASKING.test(t)) return false;
  if (SAID_STARTING.test(t)) return true;
  if (!FORWARD.test(t)) return false;
  if (ACT_SHAPE.test(t)) return true;
  return !SECOND_PERSON.test(t) && NULL_SUBJECT_ACT.test(t);
}

function cutSentences(text: string): string[] {
  return String(text || "").split(/(?<=[。！？!?\n])/).map((s) => s.trim()).filter(Boolean);
}

function meatOf(text: string): number {
  return text.replace(/（[^）]*）/g, "").replace(/\([^)]*\)/g, "").trim().length;
}

export function gateProactiveLine(full: string): { text: string; dropped: string[] } {
  const t = String(full || "").trim();
  if (!t) return { text: "", dropped: [] };
  const all = cutSentences(t);
  const dropped = all.filter((s) => looksLikePlannedAction(s));
  if (!dropped.length) return { text: t, dropped: [] };
  const out = all.filter((s) => !looksLikePlannedAction(s)).join("");
  return { text: meatOf(out) >= 12 ? out : "", dropped };
}

const CLAIMS_DONE = new RegExp(
  "(改|写|建|装|弄|修|做|办|存|删|搞)(好|定|完)了"
  + "|已经[^，。；]{0,10}(改|写|建|装|弄|修|做|办)了"
  + "|帮(他|她|主人|你)[^，。；]{0,10}(改|写|建|装|弄|修|做)(好|完)了"
  + "|(新建|创建|重写|修改|生成)了"
  + "|(改|写|建|装|弄|修|办|存|删|搞|整理|收拾)了(个|一个|一份|一遍|一下)",
);

const CLAIMS_DOING = /正在[^，。；]{0,8}(改|写|建|装|弄|修|做|办|重写|执行|处理|修复|整理|收拾|查|找)/;

export function gistClaimsDoing(gist: string): boolean {
  return CLAIMS_DOING.test(String(gist || ""));
}

const TOUCHING_KINDS: FactKind[] = ["file_write", "work_done", "install", "open", "device_act"];

export const TOUCH_WINDOW_MS = 3 * 60_000;

export function touchingFacts(windowMs = TOUCH_WINDOW_MS, now = Date.now()): Fact[] {
  return recentFacts(windowMs, now).filter((f) => f.ok && TOUCHING_KINDS.includes(f.kind));
}

export function didTouchAnything(windowMs = TOUCH_WINDOW_MS, now = Date.now()): boolean {
  return touchingFacts(windowMs, now).length > 0;
}

export function usedExternalThisTurn(windowMs = TOUCH_WINDOW_MS, now = Date.now()): boolean {
  return recentFacts(windowMs, now).some((f) => f.kind === "search");
}

export function selfGistIsBacked(
  gist: string, busy = false, windowMs = FACT_WINDOW_MS, now = Date.now(),
): boolean {
  const t = String(gist || "").trim();
  if (!t) return true;
  const touched = didTouchAnything(windowMs, now);
  if (CLAIMS_DOING.test(t)) return busy || touched;
  if (!CLAIMS_DONE.test(t)) return true;
  return touched;
}
