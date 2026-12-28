import fs from "node:fs";
import { dataPath } from "../paths";
import { getTicketLongrun, setTicketWaitingFor, type TicketRequester } from "./longrun";
import { evaluateAndLogPropeller, type PropellerDecision } from "./propeller";
import { eventCardState } from "../observed/eventCards";

export type IncomingRouteKind = "new_material" | "answer_waiting" | "revise_criteria" | "cancel" | "unrelated";

export interface IncomingItem {
  sourceId: string;
  channel: "wechat" | "email" | "recording" | "other";
  chatId?: string;
  senderWechatId?: string;
  senderEmail?: string;
  senderName?: string;
  text: string;
  hasAttachment?: boolean;
  at: number;
}

export interface OpenTicketSummary {
  ticketId: string;
  title: string;
  requester?: TicketRequester;
  waitingReason?: string;
  keywords?: readonly string[];
}

export interface ShadowRouteDecision {
  at: number;
  shadow: boolean;
  sourceId: string;
  channel: IncomingItem["channel"];
  ticketId: string | null;
  kind: IncomingRouteKind;
  confidence: number;
  lowConfidence: boolean;
  reason: string;
  appliedAction?: PropellerDecision["action"];
}

export const ROUTE_CONFIDENCE_BAR = 0.70;

const CANCEL_RE = /(不用做了|不用弄了|不用交了|取消了|不办了|作废了|先不做了|别做了)/;
const REVISE_RE = /(改一下要求|要求改|改成|改为|换成|调整一下|加一页|多加|删掉那部分|截止改|deadline\s*改|顺便把.*改)/i;
const MATERIAL_RE = /(发你|发群里|附件|表格|文档|资料|数据|模板|参考|截图|原件|ppt|word|excel|pdf)/i;

const STOP = new Set([
  "这个", "那个", "一下", "我们", "你们", "他们", "可以", "麻烦", "收到", "好的", "什么", "怎么", "今天", "明天", "老师", "同学",
  "聊天", "记录", "聊天记录", "文件", "微信", "微信文件", "消息", "附件", "语音", "图片", "视频", "链接", "发来", "发来文件", "转发", "截图", "主人", "自己", "主人自己", "群里",
  "txt", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "zip", "rar", "7z", "png", "jpg", "jpeg", "mp3", "mp4", "m4a", "wav",
]);

function tokensOf(text: string): Set<string> {
  const s = String(text || "").toLowerCase();
  const out = new Set<string>();
  for (const m of s.matchAll(/[a-z0-9]{2,20}/g)) {
    if (!STOP.has(m[0])) out.add(m[0]);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
    const seg = m[0];
    if (seg.length <= 4) {
      if (!STOP.has(seg)) out.add(seg);
    } else {
      for (let i = 0; i + 1 < seg.length; i++) {
        const bi = seg.slice(i, i + 2);
        if (!STOP.has(bi)) out.add(bi);
      }
    }
  }
  return out;
}

function overlapScore(msgTokens: ReadonlySet<string>, ticketTokens: ReadonlySet<string>): { hits: number; ratio: number } {
  if (!msgTokens.size || !ticketTokens.size) return { hits: 0, ratio: 0 };
  let hits = 0;
  for (const t of ticketTokens) if (msgTokens.has(t)) hits++;
  return { hits, ratio: hits / Math.min(ticketTokens.size, 8) };
}

export function classifyIncoming(
  incoming: IncomingItem,
  openTickets: readonly OpenTicketSummary[],
  now = incoming.at || Date.now(),
): ShadowRouteDecision {
  const base = { at: now, shadow: true as const, sourceId: incoming.sourceId, channel: incoming.channel };
  const text = String(incoming.text || "").trim();
  if (!text || !openTickets.length) {
    return { ...base, ticketId: null, kind: "unrelated", confidence: 0, lowConfidence: true, reason: "空消息或无开着的单" };
  }
  const msgTokens = tokensOf(text);
  let best: { t: OpenTicketSummary; score: number; cues: string[]; sameIdentity: boolean } | null = null;

  for (const t of openTickets) {
    let score = 0;
    const cues: string[] = [];
    let sameIdentity = false;
    const req = t.requester;
    if (req) {
      if (incoming.channel === "wechat" && req.wechatId && incoming.senderWechatId && req.wechatId === incoming.senderWechatId) {
        score += 0.35;
        sameIdentity = true;
        cues.push("同交办人微信号");
      } else if (incoming.channel === "email" && req.email && incoming.senderEmail && req.email.toLowerCase() === incoming.senderEmail.toLowerCase()) {
        score += 0.35;
        sameIdentity = true;
        cues.push("同交办人邮箱");
      }
      if (req.chatId && incoming.chatId && req.chatId === incoming.chatId) {
        score += 0.30;
        cues.push("同会话");
      }
    }
    const tTokens = tokensOf([t.title, t.waitingReason ?? "", ...(t.keywords ?? [])].join(" "));
    const ov = overlapScore(msgTokens, tTokens);
    if (ov.hits > 0) {
      const kwScore = Math.min(0.45, ov.hits * 0.14 + ov.ratio * 0.25);
      score += kwScore;
      cues.push(`命中${ov.hits}个词`);
    }
    if (score > (best?.score ?? 0)) best = { t, score: Math.min(0.99, Number(score.toFixed(2))), cues, sameIdentity };
  }

  if (!best || best.score < 0.35) {
    return { ...base, ticketId: null, kind: "unrelated", confidence: best?.score ?? 0, lowConfidence: true, reason: "与开着的单线索过弱" };
  }

  let kind: IncomingRouteKind = "unrelated";
  let kindCue = "";
  if (CANCEL_RE.test(text)) {
    kind = "cancel";
    kindCue = "提到不用做/取消";
  } else if (REVISE_RE.test(text)) {
    kind = "revise_criteria";
    kindCue = "提到改要求/调整内容";
  } else if (incoming.hasAttachment || MATERIAL_RE.test(text)) {
    kind = "new_material";
    kindCue = incoming.hasAttachment ? "带附件/新材料" : "提到材料/文件";
  } else if (best.t.waitingReason && (best.sameIdentity || best.score >= 0.55)) {
    kind = "answer_waiting";
    kindCue = "像在回应等待中的事项";
  } else {
    return {
      ...base,
      ticketId: best.t.ticketId,
      kind: "unrelated",
      confidence: Number((best.score * 0.6).toFixed(2)),
      lowConfidence: true,
      reason: `虽命中「${best.t.title}」（${best.cues.join("、")}），但看不出明确动作类型`,
    };
  }

  const confidence = Math.min(0.99, Number((best.score + (kindCue ? 0.1 : 0)).toFixed(2)));
  return {
    ...base,
    ticketId: best.t.ticketId,
    kind,
    confidence,
    lowConfidence: confidence < ROUTE_CONFIDENCE_BAR,
    reason: `归入「${best.t.title}」（${[...best.cues, kindCue].join("、")}）`,
  };
}

let shadowFileOverride: string | null = null;
export function _setRouteShadowFileForTest(p: string | null): void { shadowFileOverride = p; }
const shadowFile = () => shadowFileOverride ?? dataPath("ticket-route-shadow.jsonl");

export function recordIncomingShadow(
  incoming: IncomingItem,
  openTickets: readonly OpenTicketSummary[],
  now = incoming.at || Date.now(),
): ShadowRouteDecision {
  const decision = classifyIncoming(incoming, openTickets, now);
  if (process.env.PARTITA_TICKET_ROUTE_SHADOW === "0") return decision;
  try {
    fs.appendFileSync(shadowFile(), `${JSON.stringify(decision)}\n`, "utf8");
  } catch (e) {
    console.warn("[归单·影子] 日志没写上（不影响运行）：", e instanceof Error ? e.message : e);
  }
  return decision;
}

export function readShadowDecisions(limit = 50): ShadowRouteDecision[] {
  try {
    const lines = fs.readFileSync(shadowFile(), "utf8").split(/\r?\n/).filter((l) => l.trim());
    return lines.slice(-limit).flatMap((l) => {
      try { return [JSON.parse(l) as ShadowRouteDecision]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

export interface ActiveRouteOutcome {
  mode: "active" | "shadow";
  decision: ShadowRouteDecision;
  propeller?: PropellerDecision;
  applied: boolean;
}

export function routeIncomingToTickets(
  incoming: IncomingItem,
  openTickets: readonly OpenTicketSummary[],
  now = incoming.at || Date.now(),
): ActiveRouteOutcome {
  const shadowOnly = process.env.PARTITA_TICKET_ROUTE_SHADOW_ONLY === "1";
  const baseDecision = classifyIncoming(incoming, openTickets, now);
  if (shadowOnly) {
    const logged = recordIncomingShadow(incoming, openTickets, now);
    return { mode: "shadow", decision: logged, applied: false };
  }

  let propeller: PropellerDecision | undefined;
  let applied = false;
  if (!baseDecision.lowConfidence && baseDecision.ticketId && baseDecision.kind !== "unrelated") {
    const longrun = getTicketLongrun(baseDecision.ticketId);
    propeller = evaluateAndLogPropeller(
      baseDecision.ticketId,
      longrun ?? {},
      {
        kind: "incoming",
        now,
        event: baseDecision.kind,
        lowConfidence: false,
        revisionAccepted: false,
        summary: incoming.text.slice(0, 80),
      },
    );
    if (propeller.nextWaitingFor) {
      setTicketWaitingFor(baseDecision.ticketId, propeller.nextWaitingFor);
      applied = true;
    } else if (propeller.action === "run_again") {
      setTicketWaitingFor(baseDecision.ticketId, { who: "它", reason: propeller.reason });
      applied = true;
    }
  }

  const finalDecision: ShadowRouteDecision = {
    ...baseDecision,
    shadow: false,
    ...(propeller ? { appliedAction: propeller.action } : {}),
  };
  if (process.env.PARTITA_TICKET_ROUTE_SHADOW !== "0") {
    try {
      fs.appendFileSync(shadowFile(), `${JSON.stringify(finalDecision)}\n`, "utf8");
    } catch (e) {
      console.warn("[归单] 日志没写上（不影响运行）：", e instanceof Error ? e.message : e);
    }
  }
  return { mode: "active", decision: finalDecision, propeller, applied };
}

export function buildOpenTicketSummaries(): OpenTicketSummary[] {
  try {
    const cards = eventCardState().cards;
    return cards.map((card) => {
      const lr = getTicketLongrun(card.id);
      return {
        ticketId: card.id,
        title: card.title,
        ...(lr?.requester ? { requester: lr.requester } : {}),
        ...(lr?.waitingFor?.reason ? { waitingReason: lr.waitingFor.reason } : {}),
        keywords: card.sources?.slice(0, 6).map((s) => s.title).filter(Boolean),
      };
    });
  } catch {
    return [];
  }
}

export function routeIncomingMessage(incoming: IncomingItem): ActiveRouteOutcome | null {
  try {
    const open = buildOpenTicketSummaries();
    if (!open.length) return null;
    return routeIncomingToTickets(incoming, open, incoming.at || Date.now());
  } catch {
    return null;
  }
}
