import { MEETING_WORDS as SHARED_MEETING_WORDS, SCHEDULE_AFTER_MS, SCHEDULE_LEAD_MS } from "../attention/scheduleWindow";
import { contentRulePurpose, type CallPurpose } from "./callPurpose";
import { KIND_LABEL } from "./sources";
import { localOnlyJudge } from "../llm";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { SAID_GONE_MS } from "../ownerState";
import { openTodos } from "../todos";
import { recentScreenrecLines } from "./recorder";

export type CallNature = "meeting" | "casual";
export interface NatureVerdict { nature: CallNature; why: string; layer: 1 | 2 }

export const CASUAL_VOICE = /oopz|discord|kook|kaiheila|teamspeak|ts3client|ts5client|\byy\b|歪歪|小黑盒|heybox|gamebar/i;
export const MEETING_WORDS = SHARED_MEETING_WORDS;
export const GAME_RECENT_MS = 5 * 60_000;
const TODO_BEFORE_MS = SCHEDULE_LEAD_MS, TODO_AFTER_MS = SCHEDULE_AFTER_MS;

export function decideByContext(i: {
  saidLabel: string; saidAt: number;
  todos: readonly { what: string; dueAt: string }[];
  lastGameAt: number; now: number;
}): NatureVerdict | null {
  if (i.saidLabel && i.now - i.saidAt < SAID_GONE_MS && MEETING_WORDS.test(i.saidLabel)) return { nature: "meeting", why: `你说过在「${i.saidLabel.slice(0, 20)}」`, layer: 1 };
  for (const t of i.todos) {
    const due = Date.parse(t.dueAt);
    if (Number.isFinite(due) && MEETING_WORDS.test(t.what) && i.now >= due - TODO_BEFORE_MS && i.now <= due + TODO_AFTER_MS) return { nature: "meeting", why: `待办「${t.what.slice(0, 20)}」到点了`, layer: 1 };
  }
  if (i.lastGameAt && i.now - i.lastGameAt < GAME_RECENT_MS) return { nature: "casual", why: "游戏在跑", layer: 2 };
  return null;
}

export const NATURE_SYS = `下面是主人电脑里一路语音通话最近几分钟的转写（别人说的话，转写可能有错字）。判断这通是在【开会】还是在【开黑 / 闲聊】：
- MEETING：在讨论工作、学习、项目、任务分工、汇报进度、安排时间，口气偏正式（「下面说一下」「这个方案」「大家看一下」「谁负责」）
- GAME：正在游戏里协作、报点、讨论关卡或操作。
- CASUAL：开玩笑、闲聊生活或提到以后的会
- UNSURE：太短、太乱、看不出来
只回 MEETING、GAME、CASUAL、UNSURE 之一。`;

export function parseNature(raw: string): CallPurpose | null {
  const token = raw.trim().replace(/[。.!！]+$/, "").toLowerCase();
  if (token === "meeting" || token === "casual" || token === "game") return token;
  return null;
}

const WINDOW_MS = 3 * 60_000, MIN_LINES = 4, REJUDGE_MS = 60_000;
function callLines(now: number, source: string, since: number): string[] {
  const callTag = KIND_LABEL.call + "·" + source;
  const meetTag = KIND_LABEL.meeting + "·" + source;
  return recentScreenrecLines(80)
    .filter((l) => !l.self && !l.music && (l.source === callTag || l.source === meetTag) && Date.parse(l.at) >= Math.max(since, now - WINDOW_MS) && Date.parse(l.at) <= now)
    .map((l) => l.text.replace(/\s+/g, " ").slice(0, 80))
    .reverse();
}

export function resolveCallPurpose(i: {
  ctx: NatureVerdict | null;
  contentRule: CallPurpose | null;
  contentModel: CallPurpose | null;
}): CallPurpose {
  if (i.contentModel && i.contentModel !== "unknown") return i.contentModel;
  if (i.contentRule && i.contentRule !== "unknown") return i.contentRule;
  if (i.ctx) return i.ctx.nature === "meeting" ? "meeting" : "game";
  return "unknown";
}

let cache: { key: string; at: number; modelPurpose: CallPurpose | null } | undefined;

export function contentPurposeNow(now: number, source: string, since: number): CallPurpose | null {
  if (!source) return null;
  const lines = callLines(now, source, since);
  const rule = lines.length ? contentRulePurpose(lines.join(" ")) : null;
  const key = JSON.stringify([source, since]);
  let model: CallPurpose | null = null;
  if (cache?.key === key && now >= cache.at && now - cache.at < REJUDGE_MS) {
    model = cache.modelPurpose;
  } else {
    const previous = cache?.key === key && Math.abs(now - cache.at) <= WINDOW_MS ? cache.modelPurpose : null;
    const entry = { key, at: now, modelPurpose: previous as CallPurpose | null };
    cache = entry;
    model = previous;
    if (lines.length >= MIN_LINES) {
      void localOnlyJudge({ system: NATURE_SYS, user: lines.slice(-30).join("\n"), maxTokens: 6, temperature: 0 })
        .then(raw => { entry.modelPurpose = parseNature(raw); })
        .catch(() => {  });
    }
  }
  if (model && model !== "unknown") return model;
  return rule;
}

export function callPurposeNow(now: number, source: string, since: number): CallPurpose {
  const ctx = decideByContext({
    saidLabel: focus.currentFocus, saidAt: focus.focusAt,
    todos: openTodos(30).map((t) => ({ what: t.what, dueAt: t.dueAt })),
    lastGameAt: envState.envLastGameAt, now,
  });
  const lines = source ? callLines(now, source, since) : [];
  const contentRule = lines.length ? contentRulePurpose(lines.join(" ")) : null;
  const contentModel = source ? contentPurposeNow(now, source, since) : null;
  return resolveCallPurpose({ ctx, contentRule, contentModel: contentModel === contentRule ? null : contentModel });
}
