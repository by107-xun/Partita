const REQUEST = /帮我|给我|替我|帮忙|麻烦你|你(去|帮|给|查|搜|找|整理|看看|记)|(查|搜|找|整理|记|看|算|翻)一下|提醒我/;
const ANSWER = /^(好|好的|好啊|好呀|好嘞|行|行啊|可以|嗯嗯?|要|要的|去吧|去办|办吧|弄吧|不用|不用了|不要|算了|别了|不了)[吧啊呀的了，。！!～~]*$/;

export const GAME_RECENT_MS = 3 * 60_000;
export const GAME_FOLLOW_MS = 25_000;
export const GAME_TALK_CAP_MS = 90_000;
const GAME_REQUEST = /提醒我|(帮我|帮忙|替我|给我|麻烦你|你帮我|你去)(查|搜|找|记|整理|算|翻|打开|关掉|订|设|写)|(查|搜|记)一下/;

export interface GameTalkInput {
  waitingAnswer: boolean;
  answerLike?: (t: string) => boolean;
  sincePetSpokeMs: number;
  sinceAnchorMs: number;
}

export function gameTalkTo(text: string, i: GameTalkInput): "answer" | "request" | "follow" | "" {
  const t = (text || "").trim();
  if (i.waitingAnswer && (i.answerLike ?? isShortAnswer)(t)) return "answer";
  if (GAME_REQUEST.test(t)) return "request";
  if (i.sincePetSpokeMs < GAME_FOLLOW_MS && i.sinceAnchorMs < GAME_TALK_CAP_MS) return "follow";
  return "";
}

export function isShortAnswer(text: string): boolean {
  const t = (text || "").trim();
  return t.length <= 8 && ANSWER.test(t);
}

export function letThroughInCall(text: string, waitingAnswer: boolean, answerLike: (t: string) => boolean = isShortAnswer): "request" | "answer" | "" {
  const t = (text || "").trim();
  if (waitingAnswer && answerLike(t)) return "answer";
  if (REQUEST.test(t)) return "request";
  return "";
}
