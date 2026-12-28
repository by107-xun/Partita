import { CHAT_MODEL, dchat, slotChat } from "../llm";
import { embedReady, embedText, vecToBuf } from "../embed";
import { ownerAliases } from "../ownerAliases";
import { peopleAliasTable } from "../people";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";
import { searchEnabled, webSearch, type SearchHit } from "../search";
import { matchHeardMemes } from "./retrieve";
import {
  bumpKnownCircleCandidatesInText,
  consumeDailyMemeSearch,
  countMemeSpeechSpool,
  deleteMemeSpeechSpool,
  enqueueMemeProbe,
  getDailyMemeSearchUsed,
  isNegativeCached,
  listCircleCandidatesReadyForInfer,
  listPendingMemeProbes,
  markCircleCandidateStatus,
  markNegativeMeme,
  memeEmbedDoc,
  peekMemeSpeechSpool,
  recentAskedCircleCandidate,
  recordCircleCandidate,
  removeMemeProbe,
  spoolMemeSpeech,
  touchMemeProbeAttempt,
  upsertExpression,
  upsertMeme,
  type CircleCandidateRow,
  type MemeProbeCandidate,
} from "./store";

export type SpeechLearnChannel = "pet_chat" | "ambient_voice" | "wechat" | "rana_video";

export interface LearnUtterance {
  text: string;
  who?: string;
  self?: boolean;
  channel?: SpeechLearnChannel;
}

export interface MemeLearnerDeps {
  chat: (system: string, user: string, maxTokens?: number) => Promise<string>;
  search: (query: string, count?: number) => Promise<SearchHit[]>;
  searchAvailable: () => boolean;
  sleep: (ms: number) => Promise<void>;
}

const BLOCKED_SCENES = new Set(["上课", "开会", "考试"]);
export const BATCH_FLUSH_LINES = 28;
export const BATCH_TAKE_MAX = 32;
export const IDLE_FLUSH_LINES = 3;
export const IDLE_FLUSH_MS = 10 * 60_000;
export const MIN_EXTRACT_GAP_MS = 15 * 60_000;
export const MAX_SEARCH_ROUNDS_PER_TERM = 3;
const MAX_PROBES_PER_BATCH = 3;

const MUNDANE_FILLER_RE =
  /^(?:嗯+|哦+|噢+|啊+|呃+|诶+|好|好的|好呀|好哒|行|行吧|可以|收到|没事|没啥|谢谢|谢谢你|拜拜|再见|早安|晚安|哈哈+|嘿嘿+|呵呵+|嘻嘻+|ok|okay|yes|no|kk|嗯嗯|是的|对的|对呀|知道|知道了|明白|没问题|来了|走了|回来了|吃饭了吗|去哪吃|在吗|干嘛呢|好的呢|辛苦了|麻烦了)[。！？!?~～…、，,\s]*$/i;

const PROFANITY_RE = /卧槽|我操|我草|握草|沃日|我日|我靠|妈的|他妈|tmd|特么|尼玛|你妈|草泥马|操你|傻逼|傻b|煞笔|沙比|sb|nmsl|cnm|狗日|滚蛋|去死|死全家|垃圾东西|狗东西|废物/i;
const VENTING_RE = /会不会玩|你在干(什么|嘛|啥)|是不是(傻|瞎|有病|脑子)|有病吧|脑子(有|进)|找死|气死(我|了)|烦死(我|了)|服了(你|这)|搞什么(飞机|鬼)|什么(鬼|玩意)/;
const VENTING_STYLE_RE = /脏话|爆粗|粗口|骂人|骂队友|喷队友|国骂|口头禅式骂|情绪发泄|发泄情绪|宣泄/;
const GAME_CALLOUT_RE = /报点|对局|队友|打游戏|开黑|排位|残血|架枪|补枪|拉枪|下包|拆包|[ABC]点|进点|回防/i;

export function isProfanityOrVenting(text: string): boolean {
  const s = (text || "").trim();
  if (!s) return false;
  return PROFANITY_RE.test(s) || VENTING_RE.test(s) || VENTING_STYLE_RE.test(s);
}

export function isLearnableExpression(situation: string, style: string): boolean {
  if (isProfanityOrVenting(situation) || isProfanityOrVenting(style)) return false;
  if (GAME_CALLOUT_RE.test(situation)) return false;
  return true;
}

const COMMON_TWO_CHAR = new Set([
  "就是", "然后", "感觉", "这个", "那个", "什么", "怎么", "已经", "可能", "应该", "直接", "还是", "但是", "因为", "所以",
  "其实", "反正", "不是", "没有", "知道", "觉得", "一下", "一个", "过来", "过去", "上来", "下来", "起来", "出来", "回来",
  "进去", "出去", "快点", "等等", "等下", "马上", "赶紧", "小心", "注意", "看看", "试试", "走了", "来了", "好了", "完了",
  "对面", "这边", "那边", "左边", "右边", "后面", "前面", "上面", "下面", "里面", "外面", "一起", "先走", "别动",
]);

export function isCommonTwoCharWord(term: string): boolean {
  const core = (term || "").replace(/[^\p{L}\p{N}]+/gu, "");
  return core.length <= 2 && COMMON_TWO_CHAR.has(core);
}

export const AMBIENT_SHORT_MIN_SEEN = 5;
export const AMBIENT_SHORT_MIN_SPAN_MS = 12 * 3600_000;
export function circleCandidateEvidenceEnough(c: { term: string; seenCount: number; sourceChannel: string; createdAt: number; lastSeenAt: number }): boolean {
  const core = (c.term || "").replace(/[^\p{L}\p{N}]+/gu, "");
  if (c.sourceChannel !== "ambient_voice" || core.length > 2) return true;
  return c.seenCount >= AMBIENT_SHORT_MIN_SEEN && c.lastSeenAt - c.createdAt >= AMBIENT_SHORT_MIN_SPAN_MS;
}

export function dailyMemeSearchLimit(): number {
  const n = Number(process.env.PARTITA_MEME_DAILY_SEARCHES);
  return Number.isFinite(n) && n >= 0 ? Math.min(100, Math.floor(n)) : 12;
}

export function isWorthSpoolingForMeme(rawText: string): boolean {
  const clean = rawText.trim();
  const core = clean.replace(/[^\p{L}\p{N}]+/gu, "");
  if (core.length < 2) return false;
  if (/^\d+$/.test(core)) return false;
  if (MUNDANE_FILLER_RE.test(clean)) return false;
  if (core.length <= 6) {
    const known = matchHeardMemes(clean, { limit: 1, recordHits: false });
    if (known.length && known[0].matchKind === "exact" && core.length <= known[0].entry.term.length + 2) {
      return false;
    }
  }
  return true;
}

const defaultDeps: MemeLearnerDeps = {
  chat: async (system, user, maxTokens = 420) => {
    const resp = await dchat({
      model: CHAT_MODEL,
      temperature: 0.2,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    });
    return resp.choices?.[0]?.message?.content ?? "";
  },
  search: (q, count = 4) => webSearch(q, count),
  searchAvailable: () => searchEnabled(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

let deps: MemeLearnerDeps = defaultDeps;

export function setMemeLearnerDepsForTest(override?: Partial<MemeLearnerDeps>): void {
  deps = override ? { ...defaultDeps, ...override } : defaultDeps;
}

let lastExtractAt = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushTimerTargetAt = 0;
let learnQueue: Promise<unknown> = Promise.resolve();

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const m = raw.trim().match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[0]);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function sanitizeMemeSearchQuery(raw: string): string {
  let q = raw
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ")
    .replace(/\b1[3-9]\d{9}\b/g, " ")
    .replace(/\d{6,}/g, " ")
    .replace(/[「」『』“”"<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const privateNames = (() => {
    try {
      const a = ownerAliases().map((x) => x.alias);
      const b = peopleAliasTable().map((x) => x.alias);
      return [...new Set([...a, ...b])].filter((x) => x.length >= 2);
    } catch {
      return [];
    }
  })();
  for (const name of privateNames) {
    if (q.includes(name)) q = q.split(name).join(" ");
  }
  return q.replace(/\s+/g, " ").trim().slice(0, 48);
}

function isSafeCandidateTerm(term: string): boolean {
  const s = term.trim();
  if (s.length < 2 || s.length > 16) return false;
  if (/^\d+$/.test(s)) return false;
  if (/https?:\/\/|@/.test(s)) return false;
  if (isProfanityOrVenting(s) || isCommonTwoCharWord(s)) return false;
  try {
    const priv = new Set([
      ...ownerAliases().map((x) => x.alias.toLowerCase()),
      ...peopleAliasTable().map((x) => x.alias.toLowerCase()),
    ]);
    if (priv.has(s.toLowerCase())) return false;
  } catch {  }
  return true;
}

export function extractAskedMemeTerm(userText: string): string {
  const s = userText.trim();
  const patterns = [
    /[「“"《]([^」”"》]{1,18})[」”"》]\s*(?:是什么梗|是啥梗|是什么意思|是啥意思|什么梗|啥梗|什么意思|啥意思|啥叫|出处|怎么来的)/,
    /(?:请问|那个|这个|说的|网上说的|最近火的)?\s*([^\s，。！？,?!]{1,14}?)\s*(?:是什么梗|是啥梗|是什么意思|是啥意思|什么梗|啥梗|什么意思|啥意思)/,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    const cand = (m?.[1] ?? "").replace(/^(?:那个|这个|什么叫|啥叫|到底|究竟|说的)+/, "").trim();
    if (cand.length >= 2 && cand.length <= 16 && !/^(?:这个|那个|这句|那句|它|他|她|你|我)$/.test(cand)) {
      return cand;
    }
  }
  return "";
}

export function observeCircleSpeech(
  lines: readonly LearnUtterance[],
  scene?: string | null,
  defaultChannel: SpeechLearnChannel = "ambient_voice",
  opts?: { schedule?: boolean; now?: number },
): number {
  if (process.env.PARTITA_MEME_LEARN === "0") return 0;
  if (privacyOn() || (scene && BLOCKED_SCENES.has(scene))) return 0;

  const toSpool: { text: string; who?: string; self?: boolean; channel: SpeechLearnChannel }[] = [];
  for (const l of lines) {
    const clean = l.text.trim();
    if (!isWorthSpoolingForMeme(clean)) continue;
    toSpool.push({
      text: clean.slice(0, 120),
      who: l.who,
      self: l.self,
      channel: l.channel ?? defaultChannel,
    });
  }
  if (!toSpool.length) return 0;

  const now = opts?.now ?? Date.now();
  for (const it of toSpool) {
    bumpKnownCircleCandidatesInText(it.text, it.channel, now);
  }
  const added = spoolMemeSpeech(toSpool, now);
  if (added > 0 && opts?.schedule !== false) {
    scheduleSpoolCheck(now);
  }
  return added;
}

function armFlushTimer(delayMs: number, now: number): void {
  const targetAt = now + Math.max(0, delayMs);
  if (flushTimer && flushTimerTargetAt <= targetAt) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimerTargetAt = targetAt;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushTimerTargetAt = 0;
    queueDrainSpool();
  }, Math.max(0, delayMs));
  flushTimer.unref?.();
}

function scheduleSpoolCheck(now = Date.now()): void {
  const pending = countMemeSpeechSpool();
  if (pending < IDLE_FLUSH_LINES) return;
  const remCooldown = lastExtractAt ? Math.max(0, lastExtractAt + MIN_EXTRACT_GAP_MS - now) : 0;

  if (pending >= BATCH_FLUSH_LINES) {
    if (remCooldown === 0) {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; flushTimerTargetAt = 0; }
      queueDrainSpool();
    } else {
      armFlushTimer(remCooldown, now);
    }
    return;
  }

  armFlushTimer(Math.max(remCooldown, IDLE_FLUSH_MS), now);
}

function queueDrainSpool(): void {
  learnQueue = learnQueue
    .then(async () => {
      await drainSpoolBatch();
      if (countMemeSpeechSpool() >= IDLE_FLUSH_LINES) scheduleSpoolCheck();
    })
    .catch(() => {  });
}

export async function drainSpoolBatch(opts?: { limit?: number; maxProbes?: number; now?: number }) {
  if (privacyOn()) return null;
  const now = opts?.now ?? Date.now();
  const rows = peekMemeSpeechSpool(opts?.limit ?? BATCH_TAKE_MAX);
  if (!rows.length) return null;
  lastExtractAt = now;
  const lines = rows.map((r) => ({
    text: r.text,
    who: r.who || undefined,
    self: r.self,
    channel: (r.channel as SpeechLearnChannel) || "ambient_voice",
  }));
  const res = await runLearnBatch(lines, { maxProbes: opts?.maxProbes, now });
  deleteMemeSpeechSpool(rows.map((r) => r.id));
  return res;
}

export function resumePendingMemeResearch(): void {
  if (process.env.PARTITA_MEME_LEARN === "0" || privacyOn()) return;
  const hasSpool = countMemeSpeechSpool() >= IDLE_FLUSH_LINES;
  const hasProbes = deps.searchAvailable() && listPendingMemeProbes(1).length > 0;
  const hasCircle = listCircleCandidatesReadyForInfer(2, 1).length > 0;
  if (!hasSpool && !hasProbes && !hasCircle) return;
  learnQueue = learnQueue
    .then(async () => {
      if (hasSpool) await drainSpoolBatch();
      else {
        if (hasProbes) await processMemeProbeQueue(MAX_PROBES_PER_BATCH);
        if (hasCircle) await inferReadyCircleCandidates();
      }
      if (countMemeSpeechSpool() >= IDLE_FLUSH_LINES) scheduleSpoolCheck();
    })
    .catch(() => {  });
}

export async function runLearnBatch(
  lines: readonly { text: string; who?: string; self?: boolean; channel: SpeechLearnChannel }[],
  opts?: { maxProbes?: number; now?: number },
): Promise<{
  enqueued: string[];
  learnedWeb: string[];
  learnedPersonal: string[];
  learnedRanaVideo: string[];
  learnedExpressions: number;
}> {
  const result = {
    enqueued: [] as string[],
    learnedWeb: [] as string[],
    learnedPersonal: [] as string[],
    learnedRanaVideo: [] as string[],
    learnedExpressions: 0,
  };
  if (privacyOn() || !lines.length) return result;
  const now = opts?.now ?? Date.now();

  const joined = lines.map((l) => l.text).join(" ");
  const alreadyKnown = matchHeardMemes(joined, { limit: 16, recordHits: false }).map((h) => h.entry.term);
  const hasRanaVideo = lines.some((l) => l.channel === "rana_video");
  const formatted = lines.map((l) => {
    const ch = l.channel === "pet_chat"
      ? "和桌宠聊"
      : l.channel === "wechat"
        ? "微信"
        : l.channel === "rana_video"
          ? "B站/抖音收藏视频"
          : "语音旁听";
    const who = l.channel === "rana_video" ? (l.who || "视频") : l.self ? "主人" : l.who ? "朋友" : "身边人";
    return `[${ch}·${who}] ${filterSecrets(l.text)}`;
  }).join("\n");

  const system = `你在帮主人的随身虚拟伙伴「主动学懂流行梗与小圈子黑话」。
下面是一批主人跟桌宠、朋友/舍友之间的真实对话片段${hasRanaVideo ? "以及主人最近在 Rana 收藏的 B站/抖音视频标题与笔记摘录" : ""}（语音旁听可能存在 ASR 同音错字）。

请做 ${hasRanaVideo ? 5 : 4} 件事（严格宁缺毋滥，没有就留空数组）：
1. web_candidates（最多 5 条）：对话或视频里出现、但不在【本地已认识词条】里且**摘录里尚未解释清楚意思**的「疑似公网网络流行语、热梗、谐音梗、二次元/游戏/校园黑话、缩写、或者语音听歪了的同音梗」（如听成「鸿文」怀疑是「红温」）。
   - 严禁提取真实人名、地名、普通课程名、普通日常词！
   - 为每个词拟 2 条干净的搜索词（只包含梗词与“什么梗/网络用语/出处/用法”，绝不带聊天原句和人名）。
2. circle_jargon（最多 2 条）：只属于主人和身边熟人的小圈子暗号/自造词，且**从这批对话上下文里已经完全看懂明确意思**（不需要联网搜）。
3. circle_candidates（最多 3 条）：看着像主人小圈子私下暗号/外号/内部梗，但**目前只出现一两次还拿不准具体意思**（不乱猜也不浪费联网搜索，先记进本地观察池攒语境）。
4. expressions（最多 2 条）：极有特色的「情境 → 接话/吐槽调调」习惯。${hasRanaVideo ? `
5. video_memes（最多 4 条，仅从 [B站/抖音收藏视频] 片段提取）：视频标题或 AI 笔记里**已经交代清楚含义与语境**的互联网热梗、弹幕高频词、ACG/游戏/生活名场面梗（直接沉淀，无需再浪费联网搜；普通教程名词/专业术语不要放进来）。` : ""}

★ 严禁把以下内容提取为任何一类（宁可全留空）：打游戏报点和对局里的喊话、脏话爆粗、情绪发泄式的反问或骂人、疑似语音转错的零碎双字词、普通高频词。

只输出严格 JSON：
{"web_candidates":[{"term":"原词","asrGuess":"若疑为语音同音错字填正字否则空","hint":"游戏/校园/谐音/日常","context":"含该词的简短原句","queries":["搜索词1","搜索词2"]}],"circle_jargon":[{"term":"词条","meaning":"18字内释义","usage":"接梗方式","situations":"氛围关键词"}],"circle_candidates":[{"term":"暗号词","context":"含该词的简短原句"}],"expressions":[{"situation":"什么情境","style":"什么口吻/句式"}]${hasRanaVideo ? `,"video_memes":[{"term":"热梗词","aliases":["常见变体"],"meaning":"20字内释义","usage":"怎么自然接梗/调侃","origin":"B站/抖音视频语境简述","situations":"适用氛围关键词"}]` : ""}}`;

  const user = [
    `【对话片段（共 ${lines.length} 句）】\n${formatted}`,
    alreadyKnown.length ? `【本地已认识词条（别再重复提）】${alreadyKnown.join("、")}` : "",
  ].filter(Boolean).join("\n\n");

  const raw = await deps.chat(system, user, 460);
  const obj = extractJsonObject(raw);
  if (!obj) return result;

  const jargon = Array.isArray(obj.circle_jargon) ? obj.circle_jargon.slice(0, 2) : [];
  for (const item of jargon) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const term = String(r.term ?? "").trim();
    const meaning = String(r.meaning ?? "").trim();
    const usage = String(r.usage ?? "").trim();
    const situations = String(r.situations ?? meaning).trim();
    if (!isSafeCandidateTerm(term) || meaning.length < 3) continue;
    if (isProfanityOrVenting(usage) || GAME_CALLOUT_RE.test(situations)) continue;
    const vec = await maybeEmbed(memeEmbedDoc({ term, meaning, usage, situations, tags: ["小圈子"] }));
    if (upsertMeme({ term, source: "personal", meaning, usage, situations, tags: ["小圈子"], vec })) {
      markCircleCandidateStatus(term, "promoted", now);
      result.learnedPersonal.push(term);
      console.log(`[梗库·自学习] 记下小圈子黑话「${term}」：${meaning}`);
    }
  }

  const circleCands = Array.isArray(obj.circle_candidates) ? obj.circle_candidates.slice(0, 3) : [];
  const primaryChannel = lines[lines.length - 1]?.channel ?? "ambient_voice";
  const channelOf = (term: string): SpeechLearnChannel => lines.find((l) => l.text.includes(term))?.channel ?? primaryChannel;
  for (const item of circleCands) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const term = String(r.term ?? "").trim();
    if (!isSafeCandidateTerm(term)) continue;
    const ctxLine = String(r.context ?? "").trim()
      || lines.find((l) => l.text.includes(term))?.text
      || "";
    if (isProfanityOrVenting(ctxLine) && ctxLine.replace(/[^\p{L}\p{N}]+/gu, "").length <= term.length + 4) continue;
    recordCircleCandidate(term, ctxLine, channelOf(term), now);
  }

  if (hasRanaVideo) {
    const videoMemes = Array.isArray(obj.video_memes) ? obj.video_memes.slice(0, 4) : [];
    for (const item of videoMemes) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const term = String(r.term ?? "").trim();
      const meaning = String(r.meaning ?? "").trim();
      const usage = String(r.usage ?? "").trim();
      const origin = String(r.origin ?? "").trim();
      const situations = String(r.situations ?? meaning).trim();
      const aliases = Array.isArray(r.aliases)
        ? r.aliases.map((x) => String(x ?? "").trim()).filter((x) => x.length >= 2 && x.length <= 16 && x !== term && !isProfanityOrVenting(x))
        : [];
      if (!isSafeCandidateTerm(term) || meaning.length < 3) continue;
      if (isProfanityOrVenting(meaning) || isProfanityOrVenting(usage) || GAME_CALLOUT_RE.test(situations)) continue;
      const vec = await maybeEmbed(memeEmbedDoc({ term, meaning, usage, situations, tags: ["Rana视频热梗"] }));
      if (upsertMeme({
        term,
        source: "rana_video",
        aliases,
        meaning,
        usage,
        origin: origin || "Rana 收藏视频",
        situations,
        tags: ["Rana视频热梗"],
        vec,
      })) {
        result.learnedRanaVideo.push(term);
        console.log(`[梗库·Rana视频] 学到视频热梗「${term}」：${meaning}`);
      }
    }
  }

  const exprs = Array.isArray(obj.expressions) ? obj.expressions.slice(0, 2) : [];
  for (const item of exprs) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const situation = String(r.situation ?? "").trim();
    const style = String(r.style ?? "").trim();
    if (situation.length < 3 || style.length < 3) continue;
    if (!isLearnableExpression(situation, style)) {
      console.log(`[梗库·自学习] 这条表达是脏话宣泄 / 打游戏报点，不学：当「${situation.slice(0, 20)}」`);
      continue;
    }
    const vec = await maybeEmbed(`${situation} ${style}`.slice(0, 200));
    if (upsertExpression(situation, style, "personal", vec)) {
      result.learnedExpressions++;
      console.log(`[梗库·自学习] 记下圈内表达：当「${situation}」→ ${style}`);
    }
  }

  const webCands = Array.isArray(obj.web_candidates) ? obj.web_candidates.slice(0, 5) : [];
  for (const item of webCands) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const term = String(r.term ?? "").trim();
    if (!isSafeCandidateTerm(term) || isNegativeCached(term, now)) continue;
    const asrGuess = String(r.asrGuess ?? "").trim();
    const hint = String(r.hint ?? "").trim();
    const sampleContext = String(r.context ?? "").trim()
      || lines.find((l) => l.text.includes(term))?.text
      || "";
    const queries = Array.isArray(r.queries)
      ? r.queries.map((q) => sanitizeMemeSearchQuery(String(q ?? ""))).filter(Boolean)
      : [];
    const channel = channelOf(term);
    if (channel === "ambient_voice" && term.replace(/[^\p{L}\p{N}]+/gu, "").length <= 2) {
      const row = recordCircleCandidate(term, sampleContext, channel, now);
      if (!row || !circleCandidateEvidenceEnough(row)) continue;
    }
    if (enqueueMemeProbe({ term, asrGuess, hint, sourceChannel: channel, sampleContext, queries, now })) {
      result.enqueued.push(term);
    }
  }

  const learned = await processMemeProbeQueue(opts?.maxProbes ?? MAX_PROBES_PER_BATCH, now);
  result.learnedWeb.push(...learned);

  const inferredCircle = await inferReadyCircleCandidates(now);
  result.learnedPersonal.push(...inferredCircle);
  return result;
}

async function maybeEmbed(doc: string): Promise<Buffer | null> {
  if (!embedReady()) return null;
  const v = await embedText(doc);
  return v ? vecToBuf(v) : null;
}

export async function processMemeProbeQueue(maxProbes = MAX_PROBES_PER_BATCH, now = Date.now()): Promise<string[]> {
  if (privacyOn() || !deps.searchAvailable()) return [];
  const learned: string[] = [];
  const probes = listPendingMemeProbes(maxProbes);
  for (const probe of probes) {
    if (privacyOn()) break;
    if (getDailyMemeSearchUsed(now) >= dailyMemeSearchLimit()) {
      console.log(`[梗库·联网自学习] 今日搜索配额已满（${dailyMemeSearchLimit()} 次），剩余候选明天续查`);
      break;
    }
    const saved = await researchCandidateMultiRound(probe, now);
    if (saved) learned.push(saved);
  }
  return learned;
}

export async function researchCandidateMultiRound(
  probe: MemeProbeCandidate,
  now = Date.now(),
): Promise<string | null> {
  const limit = dailyMemeSearchLimit();
  const baseQueries = buildInitialQueries(probe);
  const usedQueries = new Set<string>();
  const evidenceLog: string[] = [];
  let nextQuery = baseQueries[0] || "";
  let round = 0;

  while (round < MAX_SEARCH_ROUNDS_PER_TERM && nextQuery) {
    const cleanQ = sanitizeMemeSearchQuery(nextQuery);
    if (!cleanQ || usedQueries.has(cleanQ)) {
      const fallback = baseQueries.find((q) => {
        const c = sanitizeMemeSearchQuery(q);
        return c && !usedQueries.has(c);
      });
      if (!fallback) break;
      nextQuery = fallback;
      continue;
    }
    if (!consumeDailyMemeSearch(limit, now)) {
      touchMemeProbeAttempt(probe.id, now);
      return null;
    }

    if (round > 0) await deps.sleep(900);
    usedQueries.add(cleanQ);
    round++;

    const hits = await deps.search(cleanQ, 4);
    if (hits.length) {
      const block = hits.slice(0, 3).map((h) => `· ${h.title}：${h.snippet.slice(0, 140)}`).join("\n");
      evidenceLog.push(`【第 ${round} 轮搜索：${cleanQ}】\n${block}`);
    } else {
      evidenceLog.push(`【第 ${round} 轮搜索：${cleanQ}】未返回结果`);
    }

    const canContinue = round < MAX_SEARCH_ROUNDS_PER_TERM && getDailyMemeSearchUsed(now) < limit;
    const judge = await judgeMultiRoundEvidence(probe, evidenceLog, round, canContinue);
    if (!judge) break;

    if (judge.status === "confirmed") {
      const aliases = [...new Set([...judge.aliases, ...(judge.term !== probe.term ? [probe.term] : [])])];
      const vec = await maybeEmbed(memeEmbedDoc({
        term: judge.term,
        meaning: judge.meaning,
        usage: judge.usage,
        situations: judge.situations,
        tags: judge.tags,
      }));
      upsertMeme({
        term: judge.term,
        source: "web_learned",
        aliases,
        meaning: judge.meaning,
        usage: judge.usage,
        origin: judge.origin,
        situations: judge.situations,
        tags: judge.tags.length ? judge.tags : ["联网新学"],
        vec,
      });
      removeMemeProbe(probe.id);
      console.log(`[梗库·多轮查证成功] 第 ${round} 轮学懂「${judge.term}」${aliases.length ? `（别名:${aliases.join("/")}）` : ""}：${judge.meaning}`);
      return judge.term;
    }

    if (judge.status === "maybe_circle") {
      recordCircleCandidate(probe.term, probe.sampleContext || probe.term, probe.sourceChannel, now);
      removeMemeProbe(probe.id);
      console.log(`[梗库·转圈内观察] 「${probe.term}」网上无公网梗义，已转入本机圈内私梗观察池`);
      return null;
    }

    if (judge.status === "not_meme") {
      markNegativeMeme(probe.term, judge.reason || "非网络梗", now);
      removeMemeProbe(probe.id);
      return null;
    }

    if (!canContinue) break;
    nextQuery = judge.nextQuery || baseQueries.find((q) => !usedQueries.has(sanitizeMemeSearchQuery(q))) || "";
  }

  if (probe.sampleContext) {
    recordCircleCandidate(probe.term, probe.sampleContext, probe.sourceChannel, now);
  } else {
    markNegativeMeme(probe.term, "多轮查证无确切梗义", now);
  }
  removeMemeProbe(probe.id);
  return null;
}

function buildInitialQueries(probe: MemeProbeCandidate): string[] {
  const out: string[] = [];
  for (const q of probe.queries) {
    const clean = sanitizeMemeSearchQuery(q);
    if (clean) out.push(clean);
  }
  const term = sanitizeMemeSearchQuery(probe.term);
  const guess = sanitizeMemeSearchQuery(probe.asrGuess);
  const hint = sanitizeMemeSearchQuery(probe.hint);
  if (term) out.push(`${term} 是什么梗 网络用语`);
  if (guess && guess !== term) out.push(`${guess} 是什么梗 用法 出处`);
  if (term && hint) out.push(`${term} ${hint} 什么意思 梗`);
  return [...new Set(out)].slice(0, 4);
}

type MultiRoundVerdict =
  | {
    status: "confirmed";
    term: string;
    aliases: string[];
    meaning: string;
    usage: string;
    origin: string;
    situations: string;
    tags: string[];
  }
  | { status: "need_more"; nextQuery: string; reason: string }
  | { status: "maybe_circle"; reason: string }
  | { status: "not_meme"; reason: string };

async function judgeMultiRoundEvidence(
  probe: MemeProbeCandidate,
  evidenceLog: readonly string[],
  round: number,
  canContinue: boolean,
): Promise<MultiRoundVerdict | null> {
  const system = `你在做中文网络热梗 / 谐音梗 / 圈层黑话的多轮联网查证裁判（当前第 ${round}/${MAX_SEARCH_ROUNDS_PER_TERM} 轮）。
候选词来自主人的日常对话或语音旁听（语音可能有同音错字，如把正字听成同音字）。

请严格依据下方真实搜索摘要判断，**绝不编造没查到的意思**：
- confirmed：已确定是真实公网热梗/黑话/谐音梗，且清楚释义与聊天怎么接梗；
- need_more（仅当 canContinue=${canContinue}）：结果模糊、撞上普通词典义、疑似语音同音写错字，需换词再搜一轮；
- maybe_circle：网上根本搜不到对应网络梗，但它明显不是普通日常词/教材名词，看着像主人宿舍或朋友圈私下自造的暗号/内部梗（转本机圈内观察池攒语境，不封杀）；
- not_meme：明确只是普通日常词、教材专业术语、地名或人名。

只输出一行严格 JSON：
- confirmed：{"status":"confirmed","term":"规范正字","aliases":["原语音错字或常见变体"],"meaning":"20字内大白话释义","usage":"聊天吐槽怎么自然接梗","origin":"35字内出处","situations":"触发氛围关键词","tags":["游戏/校园/谐音/日常"]}
- need_more：{"status":"need_more","nextQuery":"下一轮精准短搜索词","reason":"为什么还要再搜一轮"}
- maybe_circle：{"status":"maybe_circle","reason":"像是私人圈子暗号，网上搜不到"}
- not_meme：{"status":"not_meme","reason":"为什么不是梗"}`;

  const user = [
    `候选词：${probe.term}${probe.asrGuess ? `（疑为语音同音：${probe.asrGuess}）` : ""}${probe.hint ? `（线索：${probe.hint}）` : ""}`,
    evidenceLog.join("\n\n"),
  ].join("\n\n");

  const raw = await deps.chat(system, user, 260);
  const obj = extractJsonObject(raw);
  if (!obj) return null;
  const status = String(obj.status ?? "");
  if (status === "confirmed") {
    const term = String(obj.term ?? probe.term).trim();
    const meaning = String(obj.meaning ?? "").trim();
    if (!term || meaning.length < 3) return null;
    const aliases = Array.isArray(obj.aliases) ? obj.aliases.map((x) => String(x || "").trim()).filter(Boolean) : [];
    const tags = Array.isArray(obj.tags) ? obj.tags.map((x) => String(x || "").trim()).filter(Boolean) : [];
    return {
      status: "confirmed",
      term,
      aliases,
      meaning,
      usage: String(obj.usage ?? "").trim(),
      origin: String(obj.origin ?? "").trim(),
      situations: String(obj.situations ?? meaning).trim(),
      tags,
    };
  }
  if (status === "need_more" && canContinue) {
    return {
      status: "need_more",
      nextQuery: sanitizeMemeSearchQuery(String(obj.nextQuery ?? "")),
      reason: String(obj.reason ?? "").trim(),
    };
  }
  if (status === "maybe_circle") {
    return { status: "maybe_circle", reason: String(obj.reason ?? "").trim() };
  }
  return { status: "not_meme", reason: String(obj.reason ?? "").trim() };
}

export async function inferReadyCircleCandidates(now = Date.now()): Promise<string[]> {
  if (privacyOn()) return [];
  const ready = listCircleCandidatesReadyForInfer(2, 12).filter(circleCandidateEvidenceEnough).slice(0, 3);
  const promoted: string[] = [];
  for (const cand of ready) {
    if (privacyOn()) break;
    const system = `你在帮主人的随身虚拟伙伴读懂「网上搜不到、只存在于主人和身边人之间的小圈子暗号/私梗」。
下面是同一个词「${cand.term}」在不同场合累计出现 ${cand.seenCount} 次的真实原话片段。

请极其诚实地判断，**绝不瞎编**：
- confirmed：结合这几次不同上下文，已经能高把握（confidence>=0.75）确定它在他们圈子里的意思和怎么自然接梗；
- need_ask：已经出现 >=3 次，但暗号太隐晦实在猜不透，适合下次闲聊时顺口好奇问主人一句；
- need_more：目前语境还不够，先继续观望等下次再出现；
- dismiss：结合上下文发现只是普通无梗日常词或噪音，以后不用再管。

只输出一行严格 JSON：
- confirmed：{"status":"confirmed","confidence":0.85,"meaning":"20字内大白话释义","usage":"以后怎么顺手接梗/吐槽","situations":"触发氛围关键词"}
- need_ask：{"status":"need_ask","reason":"为什么猜不透"}
- need_more：{"status":"need_more"}
- dismiss：{"status":"dismiss"}`;

    const user = [
      `候选圈内词：${cand.term}（累计出现 ${cand.seenCount} 次）`,
      cand.contexts.length ? `【历次上下文】\n${cand.contexts.map((c, i) => `${i + 1}. ${c}`).join("\n")}` : "（暂无完整上下文）",
    ].join("\n\n");

    let raw = "";
    if (deps.chat === defaultDeps.chat) {
      try {
        const resp = await slotChat("extract", {
          model: CHAT_MODEL,
          temperature: 0.2,
          max_tokens: 220,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }, { localOnly: true });
        raw = String(resp.choices?.[0]?.message?.content ?? "");
      } catch {
        continue;
      }
    } else {
      raw = await deps.chat(system, user, 220);
    }
    const obj = extractJsonObject(raw);
    if (!obj) continue;
    const st = String(obj.status ?? "");
    if (st === "confirmed") {
      const conf = Number(obj.confidence ?? 0.8);
      const meaning = String(obj.meaning ?? "").trim();
      const usage = String(obj.usage ?? "").trim();
      const situations = String(obj.situations ?? meaning).trim();
      if (conf >= 0.75 && meaning.length >= 3) {
        const vec = await maybeEmbed(memeEmbedDoc({ term: cand.term, meaning, usage, situations, tags: ["小圈子"] }));
        if (upsertMeme({ term: cand.term, source: "personal", meaning, usage, situations, tags: ["小圈子"], vec })) {
          markCircleCandidateStatus(cand.term, "promoted", now);
          promoted.push(cand.term);
          console.log(`[梗库·圈内转正] 结合 ${cand.seenCount} 次语境读懂圈内梗「${cand.term}」：${meaning}`);
        }
        continue;
      }
    }
    if (st === "need_ask" || (st === "need_more" && cand.seenCount >= 4)) {
      if (cand.seenCount >= 3) {
        markCircleCandidateStatus(cand.term, "ask_owner", now);
        console.log(`[梗库·待顺口问] 「${cand.term}」出现 ${cand.seenCount} 次仍猜不透，留到下次闲聊顺口问主人一嘴`);
      }
    } else if (st === "dismiss") {
      markCircleCandidateStatus(cand.term, "dismissed", now);
      markNegativeMeme(cand.term, "圈内多语境核实非梗", now);
    }
  }
  return promoted;
}

export function parseDirectMemeTeach(userText: string): { term: string; meaning: string } | null {
  const s = userText.trim();
  if (s.length < 6 || s.length > 140) return null;
  const mCall = /我们(?:平时|一般|宿舍|寝室|群里|这边|私下|都){0,3}管[「“"『]?([^」”"』叫，。！？]{2,20})[」”"』]?叫[「“"『]?([^」”"』，。！？\s]{2,14})[」”"』]?/.exec(s);
  if (mCall) {
    const what = mCall[1].trim();
    const term = mCall[2].trim();
    if (isSafeCandidateTerm(term) && what.length >= 2) {
      return { term, meaning: `圈内对「${what}」的称呼` };
    }
  }
  const mDef = /(?:以后听到|记住|对了|其实)?[「“"『]?([^\s「」“”"『』，。！？]{2,14})[」”"』]?(?:在我们(?:这|宿舍|寝室|群|圈子)(?:里)?(?:就是|指|意思是)|就是指|指的是|其实就是指|在我们这就是)(.{3,60})/.exec(s);
  if (mDef) {
    const term = mDef[1].replace(/^(?:那个|这个|所谓|说的)+/, "").trim();
    const meaning = mDef[2].replace(/[。！？!?\s]+$/, "").trim();
    if (isSafeCandidateTerm(term) && meaning.length >= 3 && !/^(?:这个|那个|它|他|她|我|你)$/.test(term)) {
      return { term, meaning };
    }
  }
  return null;
}

export function handleOwnerCircleMemeTeach(userText: string, now = Date.now()): string | null {
  if (process.env.PARTITA_MEME_LEARN === "0" || privacyOn()) return null;

  const direct = parseDirectMemeTeach(userText);
  if (direct) {
    const usage = `你们小圈子自己的叫法，聊到「${direct.meaning}」时自然听懂并顺手接话`;
    upsertMeme({
      term: direct.term,
      source: "personal",
      meaning: direct.meaning,
      usage,
      situations: `${direct.term} ${direct.meaning}`,
      tags: ["小圈子", "主人教的"],
    });
    markCircleCandidateStatus(direct.term, "promoted", now);
    void maybeEmbed(memeEmbedDoc({ term: direct.term, meaning: direct.meaning, usage, situations: direct.meaning, tags: ["小圈子"] }))
      .then((vec) => {
        if (vec) upsertMeme({ term: direct.term, source: "personal", meaning: direct.meaning, usage, situations: direct.meaning, tags: ["小圈子", "主人教的"], vec });
      })
      .catch(() => {});
    console.log(`[梗库·主人亲授] 立刻记住圈内梗「${direct.term}」：${direct.meaning}`);
    return direct.term;
  }

  const asked = recentAskedCircleCandidate(now);
  if (asked && userText.trim().length >= 3) {
    learnQueue = learnQueue
      .then(() => absorbOwnerAnswerForCircleCandidate(asked, userText, now))
      .catch(() => {});
  }
  return null;
}

export async function absorbOwnerAnswerForCircleCandidate(
  cand: CircleCandidateRow,
  ownerReply: string,
  now = Date.now(),
): Promise<boolean> {
  if (privacyOn()) return false;
  const system = `桌宠刚才顺口问了主人圈内词「${cand.term}」是什么意思。下面是主人的下一句回复。
判断主人有没有解释清楚「${cand.term}」的意思：
- answered：主人解释了含义 → 提取 meaning / usage / situations；
- dismissed：主人明确说不是梗、听错了、不想说或岔开话题 → 以后不再追问；
- unrelated：这句完全是在说别的事，先不管。

只输出一行严格 JSON：
- answered：{"status":"answered","meaning":"20字内释义","usage":"聊天怎么自然接梗","situations":"氛围关键词"}
- dismissed：{"status":"dismissed"}
- unrelated：{"status":"unrelated"}`;

  const raw = await deps.chat(system, `被问的词：${cand.term}\n主人回复：${ownerReply.trim().slice(0, 160)}`, 180);
  const obj = extractJsonObject(raw);
  if (!obj) return false;
  const st = String(obj.status ?? "");
  if (st === "answered") {
    const meaning = String(obj.meaning ?? "").trim();
    if (meaning.length < 2) return false;
    const usage = String(obj.usage ?? "").trim() || `听懂「${cand.term}」在你们圈子里指${meaning}`;
    const situations = String(obj.situations ?? meaning).trim();
    const vec = await maybeEmbed(memeEmbedDoc({ term: cand.term, meaning, usage, situations, tags: ["小圈子", "主人教的"] }));
    upsertMeme({ term: cand.term, source: "personal", meaning, usage, situations, tags: ["小圈子", "主人教的"], vec });
    markCircleCandidateStatus(cand.term, "promoted", now);
    console.log(`[梗库·问明白了] 主人解释了圈内梗「${cand.term}」：${meaning}`);
    return true;
  }
  if (st === "dismissed") {
    markCircleCandidateStatus(cand.term, "dismissed", now);
    markNegativeMeme(cand.term, "主人表示非梗/跳过", now);
  }
  return false;
}

export function learnMemeFromWebSearch(userText: string, hits: readonly SearchHit[]): void {
  if (process.env.PARTITA_MEME_LEARN === "0") return;
  if (privacyOn() || !hits.length) return;
  const term = extractAskedMemeTerm(userText);
  if (!term || !isSafeCandidateTerm(term)) return;
  const snippets = hits.slice(0, 3).map((h) => `· ${h.title}：${h.snippet.slice(0, 140)}`).join("\n");
  learnQueue = learnQueue
    .then(async () => {
      if (privacyOn()) return;
      const fakeProbe: MemeProbeCandidate = {
        id: 0,
        term,
        asrGuess: "",
        hint: "用户主动询问",
        sourceChannel: "pet_chat",
        sampleContext: userText.trim().slice(0, 96),
        queries: [],
        attempts: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const v = await judgeMultiRoundEvidence(fakeProbe, [`【主对话首轮搜索】\n${snippets}`], 1, true);
      if (v?.status === "confirmed") {
        const aliases = [...new Set([...v.aliases, ...(v.term !== term ? [term] : [])])];
        const vec = await maybeEmbed(memeEmbedDoc({ term: v.term, meaning: v.meaning, usage: v.usage, situations: v.situations, tags: v.tags }));
        if (upsertMeme({ term: v.term, source: "web_learned", aliases, meaning: v.meaning, usage: v.usage, origin: v.origin, situations: v.situations, tags: v.tags.length ? v.tags : ["联网新学"], vec })) {
          console.log(`[梗库·新词沉淀] 已缓存网络新梗「${v.term}」：${v.meaning}`);
        }
      } else if (v?.status === "need_more" && v.nextQuery) {
        enqueueMemeProbe({ term, sourceChannel: "pet_chat", queries: [v.nextQuery] });
        await processMemeProbeQueue(1);
      }
    })
    .catch(() => {  });
}

export function _resetMemeLearnerForTest(): void {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  flushTimerTargetAt = 0;
  lastExtractAt = 0;
  learnQueue = Promise.resolve();
  deps = defaultDeps;
}
