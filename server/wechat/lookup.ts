import { WX_TYPE, type PullClient, type WxMessage, type WxSession } from "./pullClient";
import { mediaLine, noteImageAlias, queueSense, senseOf, senseWithin, withQuotedImage } from "./mediaSense";
import { voiceLine } from "./voiceText";
import { DASH_MAX_PER_PAGE, httpDashClient, mapDashMsg } from "./dashClient";
import { chatContextAround, ensureSenseDeps, wechatConfig, wechatOn } from "./source";
import { privacyOn } from "../privacy";
import { peopleMentioned, wechatIdsOf } from "../peopleGraph";
import { isSafeHomophoneNameMatch } from "../nameCandidates";
import { appDayDiff, appDayKey, appHm } from "../timezone";

const QUERY_INTENT = /(问|聊|说|发|找|提|讲|联系|回|冒泡|艾特|@).{0,6}(我|过|最近|什么|啥|没有|吗|嘛|没)|(最近|今天|这几天|什么|啥|有没有|谁).{0,8}(问|聊|说|发|找|提|讲|消息|群里|私聊)/;
const GROUP_ASK = /群/;
const GROUP_ASK2 = /有|什么|谁|要办|待办|找|问|事|回复|处理|需要|消息|最近|看看|汇总|哪些/;

export { parseRefer } from "./dashClient";

export function stamp(tsSec: number, now: number): string {
  if (!tsSec) return "时间不详";
  const at = tsSec * 1000;
  const hm = appHm(at);
  const dayDiff = appDayDiff(now, at);
  if (dayDiff === 0) return `今天 ${hm}`;
  if (dayDiff === 1) return `昨天 ${hm}`;
  if (dayDiff === 2) return `前天 ${hm}`;
  const key = appDayKey(at);
  if (key.slice(0, 4) === appDayKey(now).slice(0, 4)) return `${key.slice(5)} ${hm}`;
  return `${key} ${hm}`;
}

export function resolveSessionByName(sessions: readonly WxSession[], text: string): WxSession | null {
  const t = text || "";
  let best: WxSession | null = null;
  for (const s of sessions) {
    const name = (s.name || "").trim();
    if (name.length < 2 || !t.includes(name)) continue;
    if (!best || name.length > best.name.length) best = s;
  }
  if (best) return best;

  for (const L of [3, 2] as const) {
    const cands = sessions.filter((s) => !s.isGroup && /^[\u4e00-\u9fff]+$/.test((s.name || "").trim()) && (s.name || "").trim().length === L);
    if (!cands.length) continue;
    const hits = new Map<string, WxSession>();
    for (let i = 0; i + L <= t.length; i++) {
      const span = t.slice(i, i + L);
      if (!/^[\u4e00-\u9fff]+$/.test(span)) continue;
      for (const s of cands) {
        if (isSafeHomophoneNameMatch(span, s.name.trim())) hits.set(s.id, s);
      }
    }
    if (hits.size === 1) return [...hits.values()][0];
  }
  return null;
}

export function formatDashMsg(m: unknown, now: number, onlyIncoming: boolean, sinceSec: number): string {
  const w = mapDashMsg(m);
  if (w) noteImageAlias(w.media);
  return w ? formatWx(w, now, onlyIncoming, sinceSec) : "";
}

const READABLE: number[] = [WX_TYPE.TEXT, WX_TYPE.QUOTE, WX_TYPE.FILE, WX_TYPE.LINK, WX_TYPE.IMAGE, WX_TYPE.FORWARD, WX_TYPE.SOLITAIRE, WX_TYPE.VOICE];

export function formatWx(w: WxMessage, now: number, onlyIncoming: boolean, sinceSec: number, look?: Parameters<typeof mediaLine>[1]): string {
  if (sinceSec && w.ts && w.ts < sinceSec) return "";
  if (onlyIncoming && w.self) return "";
  if (!READABLE.includes(w.type) || !w.content) return "";
  const who = w.self ? "我" : (w.name || "对方");
  let text: string;
  let cap = 160;
  if (w.type === WX_TYPE.FILE || w.type === WX_TYPE.IMAGE) {
    text = mediaLine(w, look).replace(/^\[文件\]\s*/, "发来文件：");
    cap = 1600;
  } else if (w.type === WX_TYPE.FORWARD || w.type === WX_TYPE.SOLITAIRE) {
    text = w.content;
    cap = 800;
  } else if (w.type === WX_TYPE.VOICE) {
    text = `发了语音：${voiceLine(w)}`;
    cap = 400;
  } else text = w.type === WX_TYPE.QUOTE ? withQuotedImage(w) : w.content;
  return `${stamp(w.ts, now)} ${who}：${text.replace(/\s+/g, " ").slice(0, cap)}`;
}

export const LOOKUP_FILE_WAIT_MS = 8_000;

export type RecentFetcher = (chatId: string, o: { sinceSec: number; limit: number; onlyIncoming: boolean; now: number }) => Promise<string[] | { lines: string[]; attach: string[] }>;

export const LOOKUP_ATTACH_MAX = 8;
function isAttachment(w: WxMessage): boolean { return w.type === WX_TYPE.IMAGE || w.type === WX_TYPE.FILE || w.type === WX_TYPE.FORWARD; }

export function composeLookupBody(r: string[] | { lines: string[]; attach: string[] }, maxChars: number): string {
  const { lines, attach } = Array.isArray(r) ? { lines: r, attach: [] as string[] } : r;
  const head = attach.length ? ["（更早一些、在下面这段之前发的附件：）", ...attach, "（……中间的聊天略……）"] : [];
  let att = [...head];
  while (att.length > 3 && att.join("\n").length > maxChars * 0.6) att = [att[0], ...att.slice(2)];
  const rest = [...lines];
  let cut = false;
  while (rest.length > 1 && [...att, ...rest].join("\n").length > maxChars) { rest.shift(); cut = true; }
  return [...att, ...(cut ? ["…（更早的聊天略）"] : []), ...rest].join("\n");
}

function linesOf(r: string[] | { lines: string[]; attach: string[] }): string[] { return Array.isArray(r) ? r : [...r.attach, ...r.lines]; }

function httpDashRecent(cfg: { dashboardUrl: string; token?: string }): RecentFetcher {
  const root = cfg.dashboardUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {};
  return async (chatId, { sinceSec, limit, onlyIncoming, now }) => {
    const perPage = DASH_MAX_PER_PAGE;
    let arr: unknown[];
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12_000);
      const r = await fetch(`${root}/api/messages?chat_id=${encodeURIComponent(chatId)}&page=1&per_page=${perPage}`, { headers, signal: ctl.signal });
      clearTimeout(timer);
      if (!r.ok) return [];
      const j = await r.json() as { messages?: unknown };
      arr = Array.isArray(j.messages) ? j.messages : [];
    } catch { return []; }
    const all = arr.map(mapDashMsg).filter((w): w is WxMessage => !!w && !!formatWx(w, now, onlyIncoming, sinceSec));
    const picked = all.slice(-limit);
    const attachMsgs = all.slice(0, -limit).filter(isAttachment).slice(-LOOKUP_ATTACH_MAX);
    const media = [...attachMsgs, ...picked].filter((w) => w.media && !senseOf(w.media));
    if (media.length) {
      ensureSenseDeps();
      const deadline = Date.now() + LOOKUP_FILE_WAIT_MS;
      for (const w of media) {
        if (w.media!.kind === "file" && Date.now() < deadline) await senseWithin(w.media!, deadline - Date.now());
        else void queueSense(w.media!, undefined, chatContextAround(all, all.indexOf(w)));
      }
    }
    const lines = picked.map((w) => formatWx(w, now, onlyIncoming, sinceSec));
    const attach = attachMsgs.map((w) => formatWx(w, now, onlyIncoming, sinceSec));
    const unseen = [...attachMsgs, ...picked].filter((w) => w.media && !senseOf(w.media)).length;
    if (unseen) lines.push(`（这里还有 ${unseen} 张图片 / 文件我还没看完，已经在看了，过一两分钟再问就有；没看完的别猜里面写了什么）`);
    return { lines, attach };
  };
}

function freshnessNote(sessions: readonly WxSession[], now: number): string {
  const newest = sessions.reduce((mx, s) => Math.max(mx, s.lastAt ?? 0), 0);
  return newest ? `⏱ 我这边的微信数据最新到 ${stamp(newest, now)}（上次备份时的样子），这之后的消息还没进来——别假装知道更新的。` : "";
}

export interface ChatLookupOpts {
  windowDays?: number;
  maxLines?: number;
  maxChars?: number;
  now?: number;
  client?: PullClient;
  recent?: RecentFetcher;
  triggered?: boolean;
}

export async function chatLookupBriefLine(text: string, opts: ChatLookupOpts = {}): Promise<string> {
  if (!wechatOn() || privacyOn()) return "";
  const t = text || "";
  const triggered = opts.triggered === true;
  const groupAsk = GROUP_ASK.test(t) && (GROUP_ASK2.test(t) || t.trim().length <= 8);
  if (!triggered && !QUERY_INTENT.test(t) && !groupAsk) return "";

  const cfg = wechatConfig();
  const client = opts.client ?? httpDashClient(cfg.dashboardUrl, cfg.token);
  const recent = opts.recent ?? httpDashRecent(cfg);

  let sessions: WxSession[];
  try { sessions = await client.sessions(); } catch { return ""; }

  const now = opts.now ?? Date.now();
  const windowDays = opts.windowDays ?? cfg.lookbackDays;
  const maxLines = opts.maxLines ?? cfg.lookupLines;
  const maxChars = opts.maxChars ?? 4400;
  const snap = freshnessNote(sessions, now);

  const hit = resolveSessionByName(sessions, t) ?? sessionOfPersonMentioned(sessions, t);
  if (hit) {
    const sinceSec = Math.floor(now / 1000) - windowDays * 24 * 3600;
    const got = await recent(hit.id, { sinceSec, limit: maxLines, onlyIncoming: false, now });
    if (!linesOf(got).length) {
      return `【微信·按需查】主人问起和「${hit.name}」的聊天，但最近 ${windowDays} 天没查到有内容的消息（可能更早，或都是语音这类）。如实说没查到，别编内容。`;
    }
    const body = composeLookupBody(got, maxChars);
    const scope = hit.isGroup ? `群「${hit.name}」` : `和「${hit.name}」`;
    return `【微信·按需查】主人问起${scope}的聊天。${snap}\n` +
      `先回答他问的，再可以结合原话【分析】：为什么会来（在回应什么、对方想要什么）、急不急、要不要回、建议怎么回——分析只能扣着下面真有的话，看不出来就说看不出来。\n` +
      `最近 ${windowDays} 天的原话（每条前面是发送时间，是消息当时发的；"我"=主人本人）：\n${body}`;
  }

  if (!triggered && !groupAsk) return "";

  const groups = sessions.filter((s) => s.isGroup && cfg.groups.includes(s.id));
  if (!groups.length) {
    return `【微信】主人问群里的事，但目前【一个要读的群都没勾选】（控制台→💬微信→群聊里勾上要读的群）。如实告诉他去勾选，别凭空编群消息。`;
  }
  const scanDays = Math.min(windowDays, 7);
  const since = Math.floor(now / 1000) - scanDays * 24 * 3600;
  const perGroup = Math.min(maxLines, 18);
  const blocks: string[] = [];
  for (const g of groups.slice(0, 6)) {
    const got = await recent(g.id, { sinceSec: since, limit: perGroup, onlyIncoming: false, now });
    if (linesOf(got).length) blocks.push(`▸ 群「${g.name}」：\n${composeLookupBody(got, Math.floor(maxChars / Math.min(groups.length, 6)))}`);
  }
  if (!blocks.length) {
    return `【微信】主人问群里的事，但勾选的 ${groups.length} 个群最近 ${scanDays} 天没有能读的消息。${snap}如实说最近群里没动静，别编。`;
  }
  let body = blocks.join("\n");
  if (body.length > maxChars) body = `${body.slice(0, maxChars)}\n…（更多略）`;
  return `【微信·群里最近 ${scanDays} 天的聊天】他没指明哪个群，这是所有勾选群的汇总。${snap}\n` +
    `从别人发的话里挑出像在【找他、要他处理/回复/确认】的，按群分开列给他；哪个群没有要办的就说那个群没有。` +
    `标「我」的是主人自己发的——问到「那条是不是我发的」就看这个标记答。\n` +
    `（每条前面是发送时间，是消息当时发的）\n${body}`;
}

export function sessionOfPersonMentioned(sessions: readonly WxSession[], text: string): WxSession | null {
  try {
    for (const p of peopleMentioned(text, 3)) {
      if (p.others.length) continue;
      const ids = wechatIdsOf(p.id);
      const s = sessions.find((x) => !x.isGroup && ids.includes(x.id));
      if (s) return s;
    }
  } catch {  }
  return null;
}
