import { type Alias, validAlias } from "./nameUnify";
import { timetable } from "./schedule/store";
import { ownerGoalsNow } from "./goals/ownerGoals";
import { openTodos } from "./todos";
import { eventCardState } from "./observed/eventCards";

const CACHE_TTL_MS = 5 * 60_000;
const PARTICLE_CHAR = /[的了着过吧呢吗呀啊哦嗯哈]/;
const COLLOQUIAL_WORD = /今天|明天|后天|昨天|上午|下午|晚上|中午|刚才|已经|可以|觉得|知道|怎么|什么|哪里|哪个|自己|我们|你们|他们|大家|一下|看看|说说|做做|弄弄/;
const EDGE_VERB_PREP = /^(在|把|给|去|来|要|能|会|跟|和|但|让|叫|请|帮|从|往)|(去|来|给|把)$/;
const PURE_DIGITS = /^[0-9零〇一幺二两三四五六七八九\s]+$/;
const DATE_LIKE = /^(星期|礼拜|下周|上周|本周|这周|月初|月底|学期|第[一二三四五六七八九十\d]+)/;

export interface PersonalVocabInput {
  courses?: readonly { course: string; teacher?: string }[];
  goals?: readonly { statement: string }[];
  confirmedTitles?: readonly string[];
}

function cleanCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^[「『《【(（]+|[」』》】)）]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isSafeVocabTerm(raw: string): boolean {
  const s = cleanCandidate(raw);
  if (!validAlias(s)) return false;
  const compact = s.replace(/\s+/g, "");
  if ([...compact].length < 3 || [...compact].length > 10) return false;
  if (PURE_DIGITS.test(compact) || DATE_LIKE.test(compact)) return false;
  if (/^[一-龥]+$/.test(compact) && (PARTICLE_CHAR.test(compact) || COLLOQUIAL_WORD.test(compact) || EDGE_VERB_PREP.test(compact))) return false;
  return true;
}

export function buildPersonalVocab(input: PersonalVocabInput): Alias[] {
  const seen = new Set<string>();
  const out: Alias[] = [];
  const push = (raw: string) => {
    const term = cleanCandidate(raw);
    if (!isSafeVocabTerm(term)) return;
    const key = term.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ alias: term, strict: false });
  };

  for (const c of input.courses ?? []) {
    if (c.course) {
      push(c.course);
      const base = c.course.split(/[（(【\-\s]/)[0] ?? "";
      if (base && base !== c.course) push(base);
    }
    if (c.teacher) {
      const t = c.teacher.trim().replace(/(老师|教授|副教授|讲师)$/, "").trim();
      if ([...t].length >= 3) push(t);
      if ([...t].length >= 2) push(`${t}老师`);
    }
  }

  for (const g of input.goals ?? []) {
    for (const m of g.statement.matchAll(/[「《]([^」》]{3,12})[」》]/g)) push(m[1]);
  }

  const freq = new Map<string, number>();
  for (const text of input.confirmedTitles ?? []) {
    for (const m of text.matchAll(/[「《【]([^」》】]{3,10})[」》】]/g)) push(m[1]);
    const localSeen = new Set<string>();
    for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]{3,11}/g)) localSeen.add(m[0]);
    for (const tok of localSeen) freq.set(tok, (freq.get(tok) ?? 0) + 1);
  }
  for (const [tok, count] of freq) {
    if (count >= 2) push(tok);
  }

  return out;
}

let vocabCache: { at: number; list: Alias[] } | null = null;

export function personalVocabAliases(now = Date.now()): Alias[] {
  if (vocabCache && now - vocabCache.at < CACHE_TTL_MS) return vocabCache.list;
  const courses = (() => { try { return timetable(); } catch { return []; } })();
  const todos = (() => { try { return openTodos(40); } catch { return []; } })();
  const goals = (() => { try { return ownerGoalsNow(todos, now); } catch { return []; } })();
  const cardTitles = (() => {
    try {
      return eventCardState().cards
        .filter((c) => !c.notMine && c.verdict !== "wrong")
        .map((c) => c.title);
    } catch { return []; }
  })();
  const list = buildPersonalVocab({
    courses,
    goals,
    confirmedTitles: [...todos.map((t) => t.what), ...cardTitles],
  });
  vocabCache = { at: now, list };
  return list;
}

export function _resetVocabCacheForTest(): void { vocabCache = null; }
