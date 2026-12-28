export type EvidenceChannel = "notify" | "audio" | "chat" | "pc";

export interface CorroboratedSignal {
  channel: EvidenceChannel;
  atMs: number;
  weight: number;
  snippet: string;
}

export interface CrossSourceTodoInput {
  id: number;
  what: string;
  dueAt?: string;
  createdAt?: string;
  protectedUntil?: number;
}

export interface CrossSourceEvidenceBundle {
  notify: ReadonlyArray<{ atMs: number; sourceLabel?: string; statement: string }>;
  audio: ReadonlyArray<{ atMs: number; text: string }>;
  chat?: ReadonlyArray<{ atMs: number; text: string }>;
}

export interface CrossSourceVerdict {
  category: "parcel_pickup" | "food_pickup" | "utility_pay" | "online_submit";
  score: number;
  signals: CorroboratedSignal[];
  why: string;
  summary: string;
  evidenceAt: number;
}

export const CORROBORATION_WINDOW_MS = 2 * 3_600_000;
const MAX_AGE_MS = 18 * 3_600_000;
const FUTURE_DUE_GUARD_MS = 18 * 3_600_000;

const HANDOFF_OR_OTHER_RE = /送给|交给|带给|送到|送去|转交|搬到|搬去|给.{1,8}送|帮(?!自己)[\u4e00-\u9fffA-Za-z]{1,8}(?:取|拿|领)/;

const PARCEL_TODO_RE = /(?:取|拿|领).{0,8}(?:快递|包裹|快件|驿站|丰巢|菜鸟)/;
const PARCEL_NOTIFY_CLUE_RE = /(?:菜鸟|丰巢|驿站|快递|包裹|顺丰|京东物流|中通|圆通|申通|韵达|极兔|近邻宝|兔喜).{0,30}(?:取件码|已到达|入柜|到站|已送达|已签收|取件|包裹)/i;
const PARCEL_AUDIO_DONE_RE = /(?:(?:快递|包裹|驿站|快件).{0,10}(?:拿完了|取完了|拿到了|取出来了|取好了|拿好了|拿回来了|取回来了|已经拿|已经取|签收了)|(?:拿完|取完|拿好|取好|拿了|取了).{0,6}(?:快递|包裹|快件))/;

const FOOD_TODO_RE = /(?:取|拿).{0,6}(?:外卖|餐|奶茶|咖啡)/;
const FOOD_NOTIFY_CLUE_RE = /(?:外卖|美团|饿了么|骑手|餐品|奶茶|咖啡).{0,24}(?:已送达|请取餐|已备好|制作完成|放到|已到达|已取餐)/i;
const FOOD_AUDIO_DONE_RE = /(?:(?:外卖|奶茶|咖啡|饭|餐).{0,10}(?:拿完了|拿到了|取完了|取到了|拿上来了|拿回来了|已经拿|已经取)|(?:拿完|取完|拿了|取了).{0,6}(?:外卖|奶茶|咖啡))/;

const UTILITY_TODO_RE = /(?:交|缴|充).{0,6}(话费|电费|水费|网费|燃气费|物业费|宽带)/;
const UTILITY_NOTIFY_CLUE_RE = /(?:账单|欠费|扣款|支付|缴费|充值|到账|成功)/;
const UTILITY_AUDIO_DONE_RE = /(?:交完了|缴完了|充好了|充完了|付完了|交好了|已经交|已经充)/;

const SUBMIT_TODO_RE = /(?:提交|交|完成|填).{0,10}(?:作业|报告|问卷|签到|雨课堂|学习通|超星|打卡|材料)/;
const SUBMIT_NOTIFY_CLUE_RE = /(?:雨课堂|学习通|超星|智慧树|问卷星|作业|报告|打卡).{0,20}(?:已提交|提交成功|已完成|已签|收到|已交)/i;
const SUBMIT_AUDIO_OR_CHAT_DONE_RE = /(?:(?:作业|报告|问卷|雨课堂|学习通|打卡|材料).{0,10}(?:交完了|交好了|提交完了|提交好了|交上去了|搞定了|发过去了)|(?:交完|提交完|交好|交了).{0,6}(?:作业|报告|问卷|雨课堂|学习通|材料))/;

function clip(s: string, max = 38): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function finalizeIfCorroborated(
  category: CrossSourceVerdict["category"],
  signals: CorroboratedSignal[],
  summary: string,
): CrossSourceVerdict | null {
  if (signals.length < 2) return null;
  const bestByChannel = new Map<EvidenceChannel, CorroboratedSignal>();
  for (const s of signals) {
    const prev = bestByChannel.get(s.channel);
    if (!prev || s.weight > prev.weight || (s.weight === prev.weight && s.atMs > prev.atMs)) {
      bestByChannel.set(s.channel, s);
    }
  }
  const picked = [...bestByChannel.values()];
  if (picked.length < 2) return null;
  const times = picked.map((x) => x.atMs);
  if (Math.max(...times) - Math.min(...times) > CORROBORATION_WINDOW_MS) return null;
  const score = picked.reduce((acc, x) => acc + x.weight, 0);
  if (score < 1.0) return null;
  const chName: Record<EvidenceChannel, string> = {
    notify: "手机通知",
    audio: "随身听",
    chat: "聊天记录",
    pc: "电脑记录",
  };
  const parts = picked.map((x) => `${chName[x.channel]}「${clip(x.snippet)}」`);
  return {
    category,
    score: Number(score.toFixed(2)),
    signals: picked,
    why: `跨渠道交叉印证已办结（${parts.join(" + ")}）`,
    summary,
    evidenceAt: Math.max(...times),
  };
}

export function evaluateCrossSourceEvidence(
  todo: CrossSourceTodoInput,
  now: number,
  bundle: CrossSourceEvidenceBundle,
): CrossSourceVerdict | null {
  const what = String(todo.what || "").trim();
  if (!what) return null;

  const createdMs = todo.createdAt ? Date.parse(todo.createdAt) : NaN;
  const dueMs = todo.dueAt ? Date.parse(todo.dueAt) : NaN;
  if (Number.isFinite(dueMs) && dueMs > now + FUTURE_DUE_GUARD_MS) return null;

  const floorMs = Math.max(
    Number.isFinite(createdMs) ? createdMs - 5 * 60_000 : 0,
    todo.protectedUntil ?? 0,
    now - MAX_AGE_MS,
  );
  const inWin = (atMs: number) => Number.isFinite(atMs) && atMs >= floorMs && atMs <= now + 60_000;

  if (PARCEL_TODO_RE.test(what) && !HANDOFF_OR_OTHER_RE.test(what)) {
    const signals: CorroboratedSignal[] = [];
    for (const n of bundle.notify) {
      if (!inWin(n.atMs)) continue;
      const full = `${n.sourceLabel || ""} ${n.statement}`;
      if (PARCEL_NOTIFY_CLUE_RE.test(full)) {
        signals.push({ channel: "notify", atMs: n.atMs, weight: 0.5, snippet: n.statement });
      }
    }
    for (const a of bundle.audio) {
      if (!inWin(a.atMs)) continue;
      if (PARCEL_AUDIO_DONE_RE.test(a.text)) {
        signals.push({ channel: "audio", atMs: a.atMs, weight: 0.55, snippet: a.text });
      }
    }
    for (const c of bundle.chat ?? []) {
      if (!inWin(c.atMs)) continue;
      if (PARCEL_AUDIO_DONE_RE.test(c.text)) {
        signals.push({ channel: "chat", atMs: c.atMs, weight: 0.55, snippet: c.text });
      }
    }
    return finalizeIfCorroborated("parcel_pickup", signals, "手机物流通知和随身听/聊天都对上已经取到快递了");
  }

  if (FOOD_TODO_RE.test(what) && !HANDOFF_OR_OTHER_RE.test(what)) {
    const signals: CorroboratedSignal[] = [];
    for (const n of bundle.notify) {
      if (!inWin(n.atMs)) continue;
      const full = `${n.sourceLabel || ""} ${n.statement}`;
      if (FOOD_NOTIFY_CLUE_RE.test(full)) {
        signals.push({ channel: "notify", atMs: n.atMs, weight: 0.5, snippet: n.statement });
      }
    }
    for (const a of bundle.audio) {
      if (!inWin(a.atMs)) continue;
      if (FOOD_AUDIO_DONE_RE.test(a.text)) {
        signals.push({ channel: "audio", atMs: a.atMs, weight: 0.55, snippet: a.text });
      }
    }
    return finalizeIfCorroborated("food_pickup", signals, "手机送达通知和随身听都对上已经取餐了");
  }

  const utilMatch = UTILITY_TODO_RE.exec(what);
  if (utilMatch) {
    const noun = utilMatch[1];
    const signals: CorroboratedSignal[] = [];
    for (const n of bundle.notify) {
      if (!inWin(n.atMs)) continue;
      const full = `${n.sourceLabel || ""} ${n.statement}`;
      if (full.includes(noun) && UTILITY_NOTIFY_CLUE_RE.test(full)) {
        signals.push({ channel: "notify", atMs: n.atMs, weight: 0.5, snippet: n.statement });
      }
    }
    for (const a of bundle.audio) {
      if (!inWin(a.atMs)) continue;
      if (a.text.includes(noun) && UTILITY_AUDIO_DONE_RE.test(a.text)) {
        signals.push({ channel: "audio", atMs: a.atMs, weight: 0.55, snippet: a.text });
      }
    }
    return finalizeIfCorroborated("utility_pay", signals, `手机通知和随身听都对上${noun}已经办完了`);
  }

  if (SUBMIT_TODO_RE.test(what)) {
    const signals: CorroboratedSignal[] = [];
    for (const n of bundle.notify) {
      if (!inWin(n.atMs)) continue;
      const full = `${n.sourceLabel || ""} ${n.statement}`;
      if (SUBMIT_NOTIFY_CLUE_RE.test(full)) {
        signals.push({ channel: "notify", atMs: n.atMs, weight: 0.55, snippet: n.statement });
      }
    }
    for (const a of bundle.audio) {
      if (!inWin(a.atMs)) continue;
      if (SUBMIT_AUDIO_OR_CHAT_DONE_RE.test(a.text)) {
        signals.push({ channel: "audio", atMs: a.atMs, weight: 0.55, snippet: a.text });
      }
    }
    for (const c of bundle.chat ?? []) {
      if (!inWin(c.atMs)) continue;
      if (SUBMIT_AUDIO_OR_CHAT_DONE_RE.test(c.text)) {
        signals.push({ channel: "chat", atMs: c.atMs, weight: 0.55, snippet: c.text });
      }
    }
    return finalizeIfCorroborated("online_submit", signals, "平台通知与口头/聊天记录交叉印证已经提交了");
  }

  return null;
}
