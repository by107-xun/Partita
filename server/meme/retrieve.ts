import { dotUnit } from "../vecMath";
import { bigramOverlap, charBigrams, matchSyllableSequence, textToSyllables } from "./phonetic";
import {
  bumpMemeHit,
  listActiveMemes,
  listExpressions,
  pickCircleCandidateToAsk,
  type ExpressionEntry,
  type MemeEntry,
} from "./store";

export type MemeMatchKind = "exact" | "alias" | "phonetic";

export interface HeardMemeHit {
  entry: MemeEntry;
  matchKind: MemeMatchKind;
  matchedText: string;
}

export interface SituationalMemeHit {
  entry: MemeEntry;
  score: number;
}

export interface SituationalExprHit {
  entry: ExpressionEntry;
  score: number;
}

export const MIN_MEME_VEC_SIM = 0.64;
export const MIN_EXPR_VEC_SIM = 0.64;
export const MIN_MEME_BIGRAM_SIM = 0.24;
export const RECENT_MEME_COOLDOWN_MS = 20 * 60_000;

const ASK_MEANING_RE = /什么意思|啥意思|什么梗|啥梗|啥叫|什么叫|出处|起源|怎么来的|科普一下|解释一下/;
const WORK_TASK_RE = /(?:帮我|请你|给我)(?:写|改|查|发|做|跑|整理|总结|打开|关掉|搜|下载|删|新建)|PPT|Excel|Word|PDF|代码|报错|日程|提醒我|设个闹钟/i;

const recentSuggestedAt = new Map<string, number>();
const ASK_SURFACE_COOLDOWN_MS = 30 * 60_000;
let lastSurfacedAskAt = 0;

export function isAskingMeaning(text: string): boolean {
  return ASK_MEANING_RE.test(text);
}

function matchesSubstringSafe(lowerText: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (!n) return false;
  if (/^[a-z0-9]+$/.test(n) && n.length <= 2) {
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(lowerText);
  }
  return lowerText.includes(n);
}

export function matchHeardMemes(
  text: string,
  opts?: { limit?: number; recordHits?: boolean },
): HeardMemeHit[] {
  const clean = text.trim();
  if (clean.length < 2) return [];
  const lower = clean.toLowerCase();
  const memes = listActiveMemes();
  if (!memes.length) return [];

  const limit = opts?.limit ?? 3;
  const zhCount = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
  let textSyls: string[] | null = null;

  const hits: HeardMemeHit[] = [];
  for (const m of memes) {
    if (matchesSubstringSafe(lower, m.term)) {
      hits.push({ entry: m, matchKind: "exact", matchedText: m.term });
      continue;
    }
    let aliasHit = "";
    for (const a of m.aliases) {
      if (matchesSubstringSafe(lower, a)) {
        aliasHit = a;
        break;
      }
    }
    if (aliasHit) {
      hits.push({ entry: m, matchKind: "alias", matchedText: aliasHit });
      continue;
    }
    if (m.allowPhonetic && m.phoneticKey && zhCount >= 2) {
      if (!textSyls) textSyls = textToSyllables(clean);
      const termSyls = m.phoneticKey.split("|");
      if (matchSyllableSequence(textSyls, termSyls)) {
        hits.push({ entry: m, matchKind: "phonetic", matchedText: m.term });
      }
    }
  }

  const kindRank: Record<MemeMatchKind, number> = { exact: 3, alias: 2, phonetic: 1 };
  hits.sort((a, b) => {
    const pa = a.entry.source === "personal" ? 1 : 0;
    const pb = b.entry.source === "personal" ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (kindRank[a.matchKind] !== kindRank[b.matchKind]) return kindRank[b.matchKind] - kindRank[a.matchKind];
    return b.entry.term.length - a.entry.term.length;
  });

  const picked = hits.slice(0, limit);
  if (opts?.recordHits !== false) {
    for (const h of picked) bumpMemeHit(h.entry.id);
  }
  return picked;
}

export function recallSituationalMemes(
  queryText: string,
  queryVec: Float32Array | null,
  opts?: {
    limit?: number;
    exprLimit?: number;
    excludeTerms?: ReadonlySet<string>;
    now?: number;
    markSuggested?: boolean;
  },
): { memes: SituationalMemeHit[]; expressions: SituationalExprHit[] } {
  const clean = queryText.trim();
  if (clean.length < 4) return { memes: [], expressions: [] };
  const now = opts?.now ?? Date.now();
  const limit = opts?.limit ?? 2;
  const exprLimit = opts?.exprLimit ?? 2;
  const exclude = opts?.excludeTerms ?? new Set<string>();
  const qBigrams = queryVec ? null : charBigrams(clean);

  const memeScored: SituationalMemeHit[] = [];
  for (const m of listActiveMemes()) {
    if (!m.usage || exclude.has(m.term)) continue;
    const lastAt = recentSuggestedAt.get(m.term) ?? 0;
    if (lastAt && now - lastAt < RECENT_MEME_COOLDOWN_MS) continue;

    let score = 0;
    if (queryVec && m.vec && m.vec.length === queryVec.length) {
      score = dotUnit(queryVec, m.vec);
      if (score < MIN_MEME_VEC_SIM) continue;
    } else if (qBigrams) {
      const doc = `${m.situations} ${m.meaning} ${m.usage}`;
      score = bigramOverlap(qBigrams, charBigrams(doc));
      if (score < MIN_MEME_BIGRAM_SIM) continue;
    } else {
      continue;
    }
    const boost = m.source === "personal" ? 0.04 : 0;
    memeScored.push({ entry: m, score: score + boost });
  }
  memeScored.sort((a, b) => b.score - a.score);
  const pickedMemes = memeScored.slice(0, limit);

  const exprScored: SituationalExprHit[] = [];
  for (const ex of listExpressions()) {
    let score = 0;
    if (queryVec && ex.vec && ex.vec.length === queryVec.length) {
      score = dotUnit(queryVec, ex.vec);
      if (score < MIN_EXPR_VEC_SIM) continue;
    } else if (qBigrams) {
      score = bigramOverlap(qBigrams, charBigrams(`${ex.situation} ${ex.style}`));
      if (score < MIN_MEME_BIGRAM_SIM) continue;
    } else {
      continue;
    }
    exprScored.push({ entry: ex, score });
  }
  exprScored.sort((a, b) => b.score - a.score);
  const pickedExprs = exprScored.slice(0, exprLimit);

  if (opts?.markSuggested !== false) {
    for (const h of pickedMemes) recentSuggestedAt.set(h.entry.term, now);
  }
  return { memes: pickedMemes, expressions: pickedExprs };
}

export function buildBanterMemeContext(
  transcriptText: string,
  queryVec: Float32Array | null,
  now = Date.now(),
): string {
  const heard = matchHeardMemes(transcriptText, { limit: 3 });
  const exclude = new Set(heard.map((h) => h.entry.term));
  const sit = recallSituationalMemes(transcriptText, queryVec, {
    limit: 2,
    exprLimit: 2,
    excludeTerms: exclude,
    now,
  });

  const sections: string[] = [];
  if (heard.length) {
    const lines = heard.map((h) => {
      const tag = h.matchKind === "phonetic" ? "（语音同音疑似）" : "";
      const tip = h.entry.usage ? `；接梗参考：${h.entry.usage}` : "";
      return `· ${h.entry.term}${tag}：${h.entry.meaning}${tip}`;
    });
    sections.push(`【话里出现的黑话/热梗（看懂意思直接接，别科普词条）】\n${lines.join("\n")}`);
  }
  if (sit.memes.length) {
    const lines = sit.memes.map((s) => `· ${s.entry.term}：${s.entry.usage}`);
    sections.push(`【顺手可借的接梗/谐音灵感（仅当极其贴合时自然化用，不贴合绝不硬玩梗）】\n${lines.join("\n")}`);
  }
  if (sit.expressions.length) {
    const lines = sit.expressions.map((e) => `· 当「${e.entry.situation}」时 → ${e.entry.style}`);
    sections.push(`【你们小圈子常用的说话调调（可顺手参考）】\n${lines.join("\n")}`);
  }
  return sections.join("\n\n");
}

export function buildChatMemeContext(
  userText: string,
  queryVec: Float32Array | null,
  now = Date.now(),
): { text: string; heardCount: number; askedMeaning: boolean; askCandidateTerm: string } {
  const askedMeaning = isAskingMeaning(userText);
  const heard = matchHeardMemes(userText, { limit: 3 });
  const exclude = new Set(heard.map((h) => h.entry.term));

  const isWork = WORK_TASK_RE.test(userText);
  const allowSituational = !askedMeaning && !isWork && userText.trim().length >= 6;
  const sit = allowSituational
    ? recallSituationalMemes(userText, queryVec, { limit: 1, exprLimit: 1, excludeTerms: exclude, now })
    : { memes: [], expressions: [] };

  const parts: string[] = [];
  if (heard.length) {
    if (askedMeaning) {
      const lines = heard.map((h) => {
        const ori = h.entry.origin ? `；出处：${h.entry.origin}` : "";
        const use = h.entry.usage ? `；常见用法：${h.entry.usage}` : "";
        return `·「${h.entry.term}」：${h.entry.meaning}${ori}${use}`;
      });
      parts.push(`主人正在问这些网络梗/黑话的意思（用你平时的口吻简短说清即可，别像背百科）：\n${lines.join("\n")}`);
    } else {
      const lines = heard.map((h) => {
        const tag = h.matchKind === "phonetic" ? "（语音可能听成同音字）" : "";
        const use = h.entry.usage ? `；接梗方向：${h.entry.usage}` : "";
        return `·「${h.entry.term}」${tag}：${h.entry.meaning}${use}`;
      });
      parts.push(`主人这句话里可能用到了以下热梗/黑话（听懂意思自然接话即可，绝不要主动科普定义）：\n${lines.join("\n")}`);
    }
  }
  if (sit.memes.length) {
    parts.push(`当前聊天氛围刚好贴合的接梗灵感（顺手才用，不贴合别硬玩）：\n· ${sit.memes[0].entry.term}：${sit.memes[0].entry.usage}`);
  }
  if (sit.expressions.length) {
    parts.push(`小圈子表达习惯参考（可选）：当「${sit.expressions[0].entry.situation}」时 → ${sit.expressions[0].entry.style}`);
  }

  let askCandidateTerm = "";
  if (!askedMeaning && !isWork && userText.trim().length >= 4 && (!lastSurfacedAskAt || now - lastSurfacedAskAt >= ASK_SURFACE_COOLDOWN_MS)) {
    const askCand = pickCircleCandidateToAsk(now);
    if (askCand) {
      askCandidateTerm = askCand.term;
      lastSurfacedAskAt = now;
      parts.push(
        `【可选·顺口好奇一嘴】最近在对话里反复听到「${askCand.term}」但猜不透你们的意思。仅当这轮是轻松闲聊、语气自然时才可以在回完正题后顺嘴轻问一句（比如「对了，老听你们提『${askCand.term}』，这是啥暗号呀？」）；如果主人在忙正事或情绪不好就别提。`,
      );
    }
  }

  return {
    text: parts.join("\n"),
    heardCount: heard.length,
    askedMeaning,
    askCandidateTerm,
  };
}

export function _resetMemeRetrievalForTest(): void {
  recentSuggestedAt.clear();
  lastSurfacedAskAt = 0;
}
