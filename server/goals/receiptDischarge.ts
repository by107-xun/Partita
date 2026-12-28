import { evaluateCrossSourceEvidence } from "./evidenceAccumulator";

export interface ReceiptTodo {
  id: number;
  what: string;
  dueAt?: string;
  createdAt?: string;
  protectedUntil?: number;
}

export interface NotifyEvidence {
  atMs: number;
  sourceLabel?: string;
  statement: string;
}

export interface AmbientAudioEvidence {
  atMs: number;
  text: string;
}

export interface ReceiptDischargeVerdict {
  category: "parcel_pickup" | "parcel_send" | "utility_pay" | "food_pickup" | "online_submit";
  why: string;
  summary: string;
  evidenceAt: number;
}

const PARCEL_PICKUP_TODO_RE = /(?:取|拿|领).{0,8}(?:快递|包裹|快件|驿站|丰巢|菜鸟)/;
const PARCEL_SEND_TODO_RE = /(?:寄|发).{0,6}(?:快递|包裹|快件)/;
const UTILITY_PAY_TODO_RE = /(?:交|缴|充).{0,6}(话费|电费|水费|网费|燃气费|物业费|宽带)/;
const FOOD_PICKUP_TODO_RE = /(?:取|拿).{0,6}(?:外卖|餐|奶茶|咖啡)/;

const HANDOFF_OR_OTHER_RE = /送给|交给|带给|送到|送去|转交|搬到|搬去|给.{1,8}送|帮(?!自己)[\u4e00-\u9fffA-Za-z]{1,8}(?:取|拿|领)/;

const LOGISTICS_SOURCE_RE = /菜鸟|丰巢|驿站|快递|包裹|顺丰|京东物流|中通|圆通|申通|韵达|极兔|EMS|邮政|近邻宝|兔喜/i;
const PARCEL_DONE_NOTIFY_RE = /签收通知|已签收|您签收了|取件成功|已取件|已出库|已领取包裹|包裹已取出/;
const PARCEL_PENDING_NOTIFY_RE = /待取|滞留|请尽快取件|请及时取件|已到达|派送中|正在派送|即将派送|未取|取件码/;
const PARCEL_DONE_AUDIO_RE = /取件成功|取见成功|已取件|包裹已取出|柜门已开.{0,10}取件|签收成功|出库成功/;

const PARCEL_SEND_DONE_RE = /已揽收|揽件成功|寄件成功|已寄出|快递员已取件/;
const UTILITY_DONE_RE = /缴费成功|充值成功|已到账|扣费成功|交费成功/;
const FOOD_DONE_RE = /已取餐|已取货|取餐成功|已完成取餐/;

const MAX_RECEIPT_AGE_MS = 18 * 3_600_000;
const FUTURE_DUE_GUARD_MS = 18 * 3_600_000;

function trimQuote(s: string, max = 46): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function serviceReceiptVerdict(
  todo: ReceiptTodo,
  now: number,
  notifyItems: readonly NotifyEvidence[],
  audioItems: readonly AmbientAudioEvidence[] = [],
  chatItems: readonly { atMs: number; text: string }[] = [],
): ReceiptDischargeVerdict | null {
  const what = String(todo.what || "").trim();
  if (!what) return null;

  const createdMs = todo.createdAt ? Date.parse(todo.createdAt) : NaN;
  const dueMs = todo.dueAt ? Date.parse(todo.dueAt) : NaN;
  if (Number.isFinite(dueMs) && dueMs > now + FUTURE_DUE_GUARD_MS) return null;

  const floorMs = Math.max(
    Number.isFinite(createdMs) ? createdMs - 5 * 60_000 : 0,
    todo.protectedUntil ?? 0,
    now - MAX_RECEIPT_AGE_MS,
  );
  const inWin = (atMs: number) => Number.isFinite(atMs) && atMs >= floorMs && atMs <= now + 60_000;

  if (PARCEL_PICKUP_TODO_RE.test(what) && !HANDOFF_OR_OTHER_RE.test(what)) {
    const notifyHit = notifyItems
      .filter((n) => inWin(n.atMs))
      .filter((n) => {
        const full = `${n.sourceLabel || ""} ${n.statement}`;
        return LOGISTICS_SOURCE_RE.test(full) && PARCEL_DONE_NOTIFY_RE.test(full) && !PARCEL_PENDING_NOTIFY_RE.test(full);
      })
      .sort((a, b) => b.atMs - a.atMs)[0];

    const audioHit = audioItems
      .filter((a) => inWin(a.atMs) && PARCEL_DONE_AUDIO_RE.test(a.text))
      .sort((a, b) => b.atMs - a.atMs)[0];

    if (notifyHit || audioHit) {
      const parts: string[] = [];
      if (notifyHit) parts.push(`手机通知「${trimQuote(notifyHit.statement)}」`);
      if (audioHit) parts.push(`随身听播报「${trimQuote(audioHit.text, 32)}」`);
      const evidenceAt = Math.max(notifyHit?.atMs ?? 0, audioHit?.atMs ?? 0);
      return {
        category: "parcel_pickup",
        why: `收到取件完成回执（${parts.join(" + ")}）`,
        summary: notifyHit && audioHit ? "手机签收通知和驿站取件播报都对上了" : notifyHit ? "收到物流签收通知了" : "听到驿站取件成功播报了",
        evidenceAt,
      };
    }
  }

  if (PARCEL_SEND_TODO_RE.test(what)) {
    const hit = notifyItems
      .filter((n) => inWin(n.atMs))
      .filter((n) => {
        const full = `${n.sourceLabel || ""} ${n.statement}`;
        return LOGISTICS_SOURCE_RE.test(full) && PARCEL_SEND_DONE_RE.test(full);
      })
      .sort((a, b) => b.atMs - a.atMs)[0];
    if (hit) {
      return {
        category: "parcel_send",
        why: `收到寄件揽收回执（手机通知「${trimQuote(hit.statement)}」）`,
        summary: "收到快递揽收回执了",
        evidenceAt: hit.atMs,
      };
    }
    return null;
  }

  const utilMatch = UTILITY_PAY_TODO_RE.exec(what);
  if (utilMatch) {
    const noun = utilMatch[1];
    const hit = notifyItems
      .filter((n) => inWin(n.atMs) && n.statement.includes(noun) && UTILITY_DONE_RE.test(n.statement))
      .sort((a, b) => b.atMs - a.atMs)[0];
    if (hit) {
      return {
        category: "utility_pay",
        why: `收到${noun}缴费回执（手机通知「${trimQuote(hit.statement)}」）`,
        summary: `收到${noun}缴费成功通知了`,
        evidenceAt: hit.atMs,
      };
    }
  }

  if (FOOD_PICKUP_TODO_RE.test(what) && !HANDOFF_OR_OTHER_RE.test(what)) {
    const hit = notifyItems
      .filter((n) => inWin(n.atMs) && FOOD_DONE_RE.test(n.statement))
      .sort((a, b) => b.atMs - a.atMs)[0];
    if (hit) {
      return {
        category: "food_pickup",
        why: `收到取餐回执（手机通知「${trimQuote(hit.statement)}」）`,
        summary: "收到已取餐通知了",
        evidenceAt: hit.atMs,
      };
    }
  }

  const cross = evaluateCrossSourceEvidence(todo, now, { notify: notifyItems, audio: audioItems, chat: chatItems });
  if (cross) {
    return {
      category: cross.category,
      why: cross.why,
      summary: cross.summary,
      evidenceAt: cross.evidenceAt,
    };
  }

  return null;
}

export function receiptDischargeBubble(what: string, summary: string): string {
  return `「${what.slice(0, 20)}」${summary}，我先划掉了；要是还有没取完的，控制台待办页一天内能恢复`;
}
