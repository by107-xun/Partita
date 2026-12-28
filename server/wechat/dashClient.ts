import { filterSecrets } from "../secretFilter";
import { WX_TYPE, type PullClient, type WxMedia, type WxMessage, type WxSession } from "./pullClient";
import type { AddressBookContact } from "../peopleGraph";
import { solitaireTitle } from "./solitaire";

export const DASH_MAX_PER_PAGE = 200;

function xmlUnescape(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();
}
const REFER_KIND: Record<number, string> = { 3: "[图片]", 34: "[语音]", 43: "[视频]", 47: "[表情]", 48: "[位置]" };
function referNonText(kind: number, inner: string): string {
  if (REFER_KIND[kind]) return REFER_KIND[kind];
  if (kind !== 49) return "";
  const title = xmlUnescape(/<title>([\s\S]*?)<\/title>/.exec(inner)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const app = Number(/<appmsg[\s\S]*?<type>(\d+)<\/type>/.exec(inner)?.[1] ?? 0);
  if (app === 6) return `[文件] ${title}`;
  if (app === 57) return title;
  if (app === 53) return `[接龙] ${title.replace(/^#接龙\s*/, "")}`;
  if (app === 19) return `[聊天记录] ${title}`;
  if (app === 33 || app === 36 || inner.includes("<weappinfo>")) return title ? `[小程序] ${title}` : "[小程序]";
  return title ? `[链接] ${title}` : "[卡片]";
}

export function parseRefer(contentRaw: string): { name: string; text: string; wxid?: string; imgMd5?: string } | null {
  if (typeof contentRaw !== "string" || !contentRaw.includes("refermsg")) return null;
  const block = /<refermsg>([\s\S]*?)<\/refermsg>/.exec(contentRaw)?.[1] ?? "";
  if (!block) return null;
  const name = xmlUnescape(/<displayname>([\s\S]*?)<\/displayname>/.exec(block)?.[1] ?? "").slice(0, 40);
  const rawContent = /<content>([\s\S]*?)<\/content>/.exec(block)?.[1] ?? "";
  const kind = Number(/<type>(\d+)<\/type>/.exec(block.replace(/<content>[\s\S]*?<\/content>/, ""))?.[1] ?? 0);
  const inner = xmlUnescape(rawContent);
  const nested = /<[a-zA-Z]/.test(rawContent) || /^\s*<(\?xml|msg[\s>])/.test(inner) || (kind > 1 && kind !== 10000);
  const text = (nested ? referNonText(kind, inner) : inner.replace(/\s+/g, " ")).slice(0, 80);
  const imgMd5 = kind === 3 ? (/<img\b[^>]*\smd5="([0-9a-fA-F]{16,64})"/.exec(inner)?.[1] ?? "").toLowerCase() : "";
  if (!name && !text) return null;
  const wxid = xmlUnescape(/<chatusr>([\s\S]*?)<\/chatusr>/.exec(block)?.[1] ?? "").slice(0, 80);
  return { name, text, ...(wxid ? { wxid } : {}), ...(imgMd5 ? { imgMd5 } : {}) };
}

export const FORWARD_MAX_ITEMS = 15;
export const FORWARD_MAX_CHARS = 700;
export function parseForward(contentRaw: string): { title: string; lines: string[] } | null {
  if (typeof contentRaw !== "string" || !/recorditem/.test(contentRaw)) return null;
  const tag = (block: string, name: string) => xmlUnescape(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)?.[1] ?? "");
  const title = tag(contentRaw, "title").slice(0, 60);
  const inner = tag(contentRaw, "recorditem");
  if (!inner) return null;
  const lines: string[] = [];
  let used = 0;
  for (const it of inner.split(/<dataitem[\s>]/).slice(1)) {
    if (lines.length >= FORWARD_MAX_ITEMS || used >= FORWARD_MAX_CHARS) { lines.push("……（后面还有，没全列）"); break; }
    const dt = Number(/datatype="(\d+)"/.exec(it)?.[1] ?? 0);
    const who = tag(it, "sourcename").slice(0, 30);
    const desc = tag(it, "datadesc").replace(/\s+/g, " ").trim();
    const body = dt === 2 ? "[图片]" : dt === 8 ? `[文件] ${tag(it, "datatitle").slice(0, 60)}` : desc.slice(0, 200);
    if (!body) continue;
    const line = who ? `${who}：${body}` : body;
    lines.push(line);
    used += line.length;
  }
  return lines.length ? { title, lines } : null;
}

const LINK_HOSTS: [RegExp, string][] = [
  [/(^|\.)mp\.weixin\.qq\.com$/, "公众号文章"], [/(^|\.)docs\.qq\.com$/, "腾讯文档"], [/(^|\.)(wj\.qq\.com|wjx\.(cn|top|com))$/, "问卷"],
  [/(^|\.)meeting\.tencent\.com$/, "腾讯会议"], [/(^|\.)(xiaohongshu\.com|xhslink\.com)$/, "小红书"], [/(^|\.)(bilibili\.com|b23\.tv)$/, "B站"],
  [/(^|\.)(douyin\.com|iesdouyin\.com)$/, "抖音"], [/(^|\.)zhihu\.com$/, "知乎"], [/(^|\.)feishu\.cn$/, "飞书"], [/(^|\.)kdocs\.cn$/, "金山文档"],
];
export function linkSource(url: string): string {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return ""; }
  return LINK_HOSTS.find(([re]) => re.test(host))?.[1] ?? host.replace(/^www\./, "");
}

function safeDecode(s: string): string {
  let cur = s;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch { break; }
  }
  return cur;
}

function xmlTag(raw: string, tag: string): string {
  if (!raw) return "";
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(raw);
  return m ? xmlUnescape(m[1]).replace(/\s+/g, " ").trim() : "";
}

export interface MiniProgramMeta {
  appname: string;
  title: string;
  des: string;
  pagepath: string;
  fileName: string;
  webUrl: string;
}

const MINI_SHARE_URL_RE = /https?:\/\/(?:www\.)?(?:docs\.qq\.com|kdocs\.cn|wjx\.(?:cn|top|com)|wj\.qq\.com|[^/\s"'<>]*feishu\.cn|meeting\.tencent\.com|shimo\.im|jinshuju\.net|mikecrm\.com)\/[^\s"'<>）)\]]+/i;
const MINI_FILENAME_EXT_RE = /\.(?:docx?|xlsx?|pptx?|pdf|csv|txt|md)$/i;

export function miniProgramWebUrl(appname: string, pagepath: string): string {
  const decoded = safeDecode(pagepath || "").trim();
  if (!decoded) return "";
  const embedded = MINI_SHARE_URL_RE.exec(decoded)?.[0];
  if (embedded) return embedded.slice(0, 140);
  const query = decoded.includes("?") ? decoded.slice(decoded.indexOf("?") + 1) : "";
  if (!query) return "";
  let params: URLSearchParams;
  try { params = new URLSearchParams(query); } catch { return ""; }
  const sid = (params.get("sid") || "").trim();
  if (sid && /^[A-Za-z0-9_-]{6,40}$/.test(sid) && /金山文档|WPS/i.test(appname)) {
    return `https://www.kdocs.cn/l/${sid}`;
  }
  for (const k of ["url", "shareUrl", "link", "targetUrl"]) {
    const v = safeDecode(params.get(k) || "").trim();
    const hit = MINI_SHARE_URL_RE.exec(v)?.[0];
    if (hit) return hit.slice(0, 140);
  }
  return "";
}

export function parseMiniProgramMeta(xp: Record<string, unknown>, raw = ""): MiniProgramMeta {
  const clean = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  const weappBlock = /<weappinfo>([\s\S]*?)<\/weappinfo>/i.exec(raw)?.[1] ?? "";
  const appname = clean(xp.appname, 30)
    || xmlTag(raw, "sourcedisplayname").slice(0, 30)
    || xmlTag(weappBlock, "sourcedisplayname").slice(0, 30);
  const title = clean(xp.title, 80) || xmlTag(raw, "title").slice(0, 80);
  const des = clean(xp.des, 60) || xmlTag(raw, "des").slice(0, 60);
  const pagepath = xmlTag(weappBlock || raw, "pagepath").slice(0, 260);
  let fileName = "";
  if (pagepath.includes("?")) {
    try {
      const params = new URLSearchParams(pagepath.slice(pagepath.indexOf("?") + 1));
      for (const k of ["fname", "file_name", "filename", "fileName"]) {
        const val = safeDecode(params.get(k) || "").replace(/\s+/g, " ").trim();
        if (val && val.length >= 2) { fileName = val.slice(0, 80); break; }
      }
      if (!fileName) {
        for (const [, rawVal] of params.entries()) {
          const val = safeDecode(rawVal).replace(/\s+/g, " ").trim();
          if (MINI_FILENAME_EXT_RE.test(val) && val.length <= 80) { fileName = val; break; }
        }
      }
    } catch {  }
  }
  const webUrl = miniProgramWebUrl(appname, pagepath);
  return { appname, title, des, pagepath, fileName, webUrl };
}

const COLLAB_MINI_APP_RE = /(?:金山文档|WPS云文档|腾讯文档|腾讯收集表|腾讯问卷|问卷星|腾讯会议|飞书|钉钉|石墨文档|表单大师|金数据|麦客|学习通|超星|雨课堂|微助教|群投票|群接龙|接龙管家|报名工具|报名接龙|群抽签|抽签帮手|小打卡|微信接龙|收集表)/i;
const COLLAB_MINI_TITLE_RE = /(?:作业|汇报|分组|名单|统计|采集|收集|填表|填写|报名|问卷|投票|接龙|签到|打卡|抽签|排班|值班|日程|课表|考试|答辩|评审|打分|汇总|申报|材料|通知)/;
const PROMO_MINI_APP_RE = /(?:瑞幸|luckin|星巴克|美团|饿了么|拼多多|京东|淘宝|天猫|霸王茶姬|喜茶|奈雪|麦当劳|肯德基|海底捞|滴滴|高德|携程|去哪儿|同程|猫眼|淘票票|微信读书|小游戏|优惠|秒杀|拼团|外卖|商城|严选|福利)/i;

export function isCollabMiniProgramText(text: string): boolean {
  const s = String(text || "");
  if (!s.includes("[小程序")) return false;
  if (PROMO_MINI_APP_RE.test(s)) return false;
  if (COLLAB_MINI_APP_RE.test(s)) return true;
  return COLLAB_MINI_TITLE_RE.test(s);
}

export function linkText(app: number, xp: Record<string, unknown>, raw = ""): string {
  const clean = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  if (app === 33 || app === 36 || raw.includes("<weappinfo>")) {
    const meta = parseMiniProgramMeta(xp, raw);
    const appLabel = meta.appname.slice(0, 20);
    const title = meta.title || meta.fileName || meta.des || (appLabel ? `${appLabel}卡片` : "小程序卡片");
    const extras: string[] = [];
    if (meta.des && meta.des !== title && meta.des !== meta.appname) extras.push(meta.des);
    if (meta.fileName && !title.includes(meta.fileName)) extras.push(`文件：${meta.fileName}`);
    if (meta.webUrl) extras.push(`网页：${meta.webUrl}`);
    const tail = extras.length ? `（${extras.join("；")}）` : "";
    return `[小程序${appLabel ? `·${appLabel}` : ""}] ${title}${tail}`;
  }
  const title = clean(xp.title, 80), des = clean(xp.des, 60);
  const tail = des && des !== title ? `（${des}）` : "";
  if (app === 51) return `[视频号] ${title}${tail}`;
  const src = linkSource(typeof xp.url === "string" ? xp.url : "");
  return `[链接${src ? `·${src}` : ""}] ${title}${tail}`;
}

function appTypeOf(xp: Record<string, unknown>, raw: string): number {
  const t = Number(xp.type ?? xp.app_type);
  if (Number.isFinite(t) && t > 0) return t;
  return Number(/<appmsg[\s\S]*?<type>(\d+)<\/type>/.exec(raw)?.[1] ?? 0);
}

function mediaOf(kind: WxMedia["kind"], mi: Record<string, unknown>): WxMedia | undefined {
  const md5 = typeof mi.md5 === "string" ? mi.md5 : "";
  const localPath = typeof mi.local_path === "string" ? mi.local_path : "";
  if (!md5 && !localPath) return undefined;
  return { kind, md5, localPath, fileName: typeof mi.file_name === "string" ? mi.file_name : "" };
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? v as Record<string, unknown> : {};
}

export function mapDashMsg(m: unknown): WxMessage | null {
  if (!m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  const ts = Number(o.create_time) || 0;
  const self = o.is_sender === true;
  const sender = String(o.sender_wxid ?? o.real_sender_id ?? "");
  const name = self ? "我" : String(o.sender_name ?? "").trim();
  const mt = Number(o.msg_type);
  const content = typeof o.content === "string" ? o.content : "";
  const xp = obj(o.xml_parsed);
  const mi = obj(o.media_info);
  let type: number = WX_TYPE.OTHER;
  let text = "";
  let media: WxMedia | undefined;
  let replyTo: WxMessage["replyTo"];
  let referImg = "";
  let voice: WxMessage["voice"];
  const raw = typeof o.content_raw === "string" ? o.content_raw : "";
  switch (mt) {
    case 1: type = WX_TYPE.TEXT; text = content.trim(); break;
    case 3: {
      type = WX_TYPE.IMAGE; text = "[图片]"; media = mediaOf("image", mi);
      const xmlMd5 = (/<img\b[^>]*\smd5="([0-9a-fA-F]{16,64})"/.exec(content || raw)?.[1] ?? "").toLowerCase();
      if (media && xmlMd5) media = { ...media, xmlMd5 };
      break;
    }
    case 34: {
      type = WX_TYPE.VOICE; text = "[语音]";
      const vp = typeof xp.voice_path === "string" ? xp.voice_path : "";
      const ms = Number(xp.duration_ms) || Number(xp.duration) * 1000 || 0;
      if (vp) voice = { path: vp, localId: Number(o.id) || 0, ms };
      break;
    }
    case 43: type = WX_TYPE.VIDEO; text = "[视频]"; break;
    case 47: type = WX_TYPE.STICKER; text = "[表情]"; break;
    case 48: type = WX_TYPE.LOCATION; text = "[位置]"; break;
    case 10000: case 10002: type = WX_TYPE.SYSTEM; text = ""; break;
    case 49: {
      const ref = parseRefer(raw);
      const app = appTypeOf(xp, raw);
      const fwd = app === 19 ? parseForward(raw) : null;
      if (fwd) {
        type = WX_TYPE.FORWARD;
        text = `[聊天记录${fwd.title ? `「${fwd.title}」` : ""}] ${fwd.lines.join("；")}`;
      } else if (ref) {
        type = WX_TYPE.QUOTE;
        const reply = typeof xp.text === "string" ? xp.text.trim() : "";
        const head = ref.text ? `（回复${ref.name ? ` ${ref.name}` : ""}「${ref.text}」）` : `（回复了${ref.name || "某人"}的一条消息）`;
        text = `${head}${reply}`;
        replyTo = { name: ref.name, ...(ref.wxid ? { wxid: ref.wxid } : {}) };
        if (ref.imgMd5) referImg = ref.imgMd5;
      } else if (app === 53 && solitaireTitle(xp, raw)) {
        type = WX_TYPE.SOLITAIRE;
        text = `[接龙] ${solitaireTitle(xp, raw)}`;
      } else if (app === 6 || Number(mi.media_type) === 6) {
        type = WX_TYPE.FILE;
        text = `[文件] ${String(mi.file_name ?? xp.title ?? "一个文件").trim().slice(0, 120)}`;
        media = mediaOf("file", mi);
      } else if (app === 33 || app === 36 || raw.includes("<weappinfo>")) {
        type = WX_TYPE.LINK;
        text = linkText(app || 33, xp, raw);
      } else if (typeof xp.title === "string" && xp.title.trim()) {
        type = WX_TYPE.LINK;
        text = linkText(app, xp, raw);
      }
      break;
    }
  }
  return { id: String(o.id ?? `${sender}:${ts}`), sender, name, ts, type, content: filterSecrets(text), self, ...(media ? { media } : {}), ...(replyTo ? { replyTo } : {}), ...(referImg ? { referImg } : {}), ...(voice ? { voice } : {}) };
}

const CONTACTS_TTL_MS = 5 * 60_000;
const contactsCache = new Map<string, { at: number; list: WxSession[] }>();

export function parseContacts(j: unknown): WxSession[] {
  const arr = Array.isArray(obj(j).contacts) ? obj(j).contacts as unknown[] : [];
  const out: WxSession[] = [];
  for (const c of arr) {
    const o = obj(c);
    const id = typeof o.id === "string" ? o.id : "";
    if (!id) continue;
    const name = typeof o.name === "string" && o.name ? o.name : id;
    const lastAt = Number(o.last_msg_time);
    out.push({ id, name, isGroup: o.type === "group" || id.endsWith("@chatroom"), ...(Number.isFinite(lastAt) && lastAt > 0 ? { lastAt } : {}) });
  }
  return out;
}

export function httpDashClient(dashboardUrl: string, token?: string): PullClient {
  const root = dashboardUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  async function getJson(path: string, timeoutMs: number): Promise<unknown> {
    const r = await fetch(root + path, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  return {
    async health() {
      try { const r = await fetch(`${root}/api/pull/status`, { headers, signal: AbortSignal.timeout(4000) }); return r.ok; }
      catch { return false; }
    },
    async sessions() {
      const hit = contactsCache.get(root);
      if (hit && Date.now() - hit.at < CONTACTS_TTL_MS) return hit.list;
      const list = parseContacts(await getJson("/api/contacts", 30_000));
      contactsCache.set(root, { at: Date.now(), list });
      return list;
    },
    async messages(sessionId, sinceSec, limit = 2000) {
      const all: WxMessage[] = [];
      for (let page = 1; page <= 10 && all.length < limit; page++) {
        const j = obj(await getJson(`/api/messages?chat_id=${encodeURIComponent(sessionId)}&page=${page}&per_page=${DASH_MAX_PER_PAGE}`, 20_000));
        const arr = Array.isArray(j.messages) ? j.messages : [];
        if (!arr.length) break;
        let reachedOld = false;
        for (const m of arr) {
          const w = mapDashMsg(m);
          if (!w) continue;
          if (w.ts <= sinceSec) { reachedOld = true; continue; }
          all.push(w);
        }
        if (reachedOld || arr.length < DASH_MAX_PER_PAGE) break;
      }
      all.sort((a, b) => a.ts - b.ts);
      const kept = all.length > limit ? all.slice(-limit) : all;
      const nextSince = kept.reduce((mx, m) => Math.max(mx, m.ts), sinceSec);
      return { messages: kept, nextSince, hasMore: false };
    },
  };
}

export function resetContactsCache(): void { contactsCache.clear(); }

export async function fetchAddressBook(dashboardUrl: string, token?: string): Promise<AddressBookContact[]> {
  const root = dashboardUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const out: AddressBookContact[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await fetch(`${root}/api/address-book?kind=contacts&has_chat=1&per_page=500&page=${page}`, { headers, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`通讯录 HTTP ${r.status}`);
    const j = obj(await r.json());
    const arr = Array.isArray(j.contacts) ? j.contacts as unknown[] : [];
    for (const c of arr) {
      const o = obj(c);
      const wxid = typeof o.wxid === "string" ? o.wxid : "";
      if (!wxid) continue;
      out.push({
        wxid,
        remark: typeof o.remark === "string" ? o.remark : "",
        nick_name: typeof o.nick_name === "string" ? o.nick_name : "",
        display_name: typeof o.display_name === "string" ? o.display_name : "",
        labels: Array.isArray(o.labels) ? o.labels.filter((x): x is string => typeof x === "string") : [],
        msg_count: Number(o.msg_count) || 0,
        last_msg_time: (o.last_msg_time as number | string | null) ?? null,
        is_group: o.is_group === true,
      });
    }
    if (page >= Number(j.total_pages || 1) || !arr.length) break;
  }
  return out;
}
