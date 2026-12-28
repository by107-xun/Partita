import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { writeFileAtomic } from "../system/atomicWrite";
import { appMdHm } from "../timezone";
import type { WeatherCode } from "../weather";

export type LifeWishKind = "food" | "media" | "place" | "buy";
export type LifeRecurringKind = "restock" | "return_window" | "renewal" | "routine_care";
export type LifeItemStatus = "active" | "done" | "dismissed";

export interface LifeWishItem {
  id: string;
  kind: LifeWishKind;
  title: string;
  tags: string[];
  note: string;
  source: "manual" | "chat";
  status: LifeItemStatus;
  createdAt: number;
  updatedAt: number;
}

export interface LifeRecurringItem {
  id: string;
  kind: LifeRecurringKind;
  title: string;
  placeHint: string;
  dueAtMs: number | null;
  source: "manual" | "chat";
  status: LifeItemStatus;
  createdAt: number;
  updatedAt: number;
}

interface LifeWishlistStoreFile {
  version: 1;
  wishes: LifeWishItem[];
  recurring: LifeRecurringItem[];
}

const MAX_WISHES = 120;
const MAX_RECURRING = 80;
const DAY_MS = 86_400_000;

let fileOverride: string | null = null;
let cache: LifeWishlistStoreFile | null = null;

function storePath(): string {
  return fileOverride ?? dataPath("life-wishlist.json");
}

export function _setLifeWishlistFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

function loadStore(): LifeWishlistStoreFile {
  if (cache) return cache;
  cache = { version: 1, wishes: [], recurring: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<LifeWishlistStoreFile>;
    if (Array.isArray(raw.wishes)) cache.wishes = raw.wishes;
    if (Array.isArray(raw.recurring)) cache.recurring = raw.recurring;
  } catch {  }
  return cache;
}

function saveStore(): void {
  if (!cache || privacyOn()) return;
  try {
    writeFileAtomic(storePath(), JSON.stringify(cache, null, 2));
  } catch {  }
}

function normKey(s: string): string {
  return String(s || "").trim().toLowerCase().replace(/[\s，。！？、,.!?~～]+/g, "");
}

function inferWishTags(kind: LifeWishKind, title: string): string[] {
  const tags: string[] = [];
  if (kind === "food") {
    if (/火锅|砂锅|羊肉|汤|拉面|米线|麻辣烫|粥|关东煮|炖|烤肉/.test(title)) tags.push("暖胃热食");
    if (/冰|冷面|甜品|奶茶|咖啡|冰淇淋|沙拉/.test(title)) tags.push("轻食饮品");
  }
  if (kind === "media") tags.push("宅家放松");
  if (kind === "place") {
    if (/博物馆|美术馆|书店|咖啡馆|商场|影院/.test(title)) tags.push("室内");
    else tags.push("户外散心");
  }
  return tags;
}

export function listLifeWishes(includeClosed = false): LifeWishItem[] {
  const st = loadStore();
  return st.wishes
    .filter((w) => includeClosed || w.status === "active")
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function listLifeRecurring(includeClosed = false): LifeRecurringItem[] {
  const st = loadStore();
  return st.recurring
    .filter((r) => includeClosed || r.status === "active")
    .sort((a, b) => {
      if (a.dueAtMs && b.dueAtMs) return a.dueAtMs - b.dueAtMs;
      if (a.dueAtMs) return -1;
      if (b.dueAtMs) return 1;
      return b.updatedAt - a.updatedAt;
    });
}

export function addLifeWish(input: {
  kind: LifeWishKind;
  title: string;
  note?: string;
  tags?: string[];
  source?: "manual" | "chat";
  now?: number;
}): LifeWishItem | null {
  const title = String(input.title || "").trim().slice(0, 48);
  if (title.length < 2) return null;
  const now = input.now ?? Date.now();
  const st = loadStore();
  const key = normKey(title);
  const existing = st.wishes.find((w) => w.status === "active" && normKey(w.title) === key);
  if (existing) {
    existing.updatedAt = now;
    if (input.note && !existing.note) existing.note = input.note.trim().slice(0, 120);
    saveStore();
    return existing;
  }
  const item: LifeWishItem = {
    id: `wish_${crypto.randomBytes(4).toString("hex")}`,
    kind: input.kind,
    title,
    tags: input.tags?.length ? input.tags.slice(0, 4) : inferWishTags(input.kind, title),
    note: String(input.note || "").trim().slice(0, 120),
    source: input.source ?? "manual",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  st.wishes.unshift(item);
  if (st.wishes.length > MAX_WISHES) st.wishes = st.wishes.slice(0, MAX_WISHES);
  saveStore();
  return item;
}

export function addLifeRecurring(input: {
  kind: LifeRecurringKind;
  title: string;
  placeHint?: string;
  dueAtMs?: number | null;
  source?: "manual" | "chat";
  now?: number;
}): LifeRecurringItem | null {
  const title = String(input.title || "").trim().slice(0, 48);
  if (title.length < 2) return null;
  const now = input.now ?? Date.now();
  const st = loadStore();
  const key = normKey(title);
  const existing = st.recurring.find((r) => r.status === "active" && normKey(r.title) === key);
  if (existing) {
    existing.updatedAt = now;
    if (typeof input.dueAtMs === "number" && Number.isFinite(input.dueAtMs)) existing.dueAtMs = input.dueAtMs;
    saveStore();
    return existing;
  }
  const item: LifeRecurringItem = {
    id: `care_${crypto.randomBytes(4).toString("hex")}`,
    kind: input.kind,
    title,
    placeHint: String(input.placeHint || "").trim().slice(0, 20),
    dueAtMs: typeof input.dueAtMs === "number" && Number.isFinite(input.dueAtMs) ? input.dueAtMs : null,
    source: input.source ?? "manual",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  st.recurring.unshift(item);
  if (st.recurring.length > MAX_RECURRING) st.recurring = st.recurring.slice(0, MAX_RECURRING);
  saveStore();
  return item;
}

export function updateLifeWishStatus(id: string, status: LifeItemStatus, now = Date.now()): boolean {
  const st = loadStore();
  const hit = st.wishes.find((w) => w.id === id);
  if (!hit) return false;
  hit.status = status;
  hit.updatedAt = now;
  saveStore();
  return true;
}

export function updateLifeRecurringStatus(id: string, status: LifeItemStatus, now = Date.now()): boolean {
  const st = loadStore();
  const hit = st.recurring.find((r) => r.id === id);
  if (!hit) return false;
  hit.status = status;
  hit.updatedAt = now;
  saveStore();
  return true;
}

export type CapturedLifeNote =
  | { bucket: "wish"; kind: LifeWishKind; title: string }
  | { bucket: "recurring"; kind: LifeRecurringKind; title: string; placeHint: string; dueAtMs: number | null };

const RESTOCK_NOUN_RE =
  /(牙膏|牙刷|抽纸|卷纸|纸巾|洗发水|沐浴露|洗面奶|洗衣液|垃圾袋|隐形眼镜|护理液|猫粮|猫砂|狗粮|电池|润唇膏|护手霜|化妆棉|卫生巾|湿巾|维生素|常用药|创可贴|咖啡豆|茶叶)/;

export function detectLifeNoteCandidate(rawText: string, now = Date.now()): CapturedLifeNote | null {
  const text = String(rawText || "").trim();
  if (text.length < 4 || text.length > 160) return null;
  if (/[？?]$/.test(text) && !/要不要/.test(text)) return null;

  if (/(?:退货|退掉|不合适想退|七天无理由|7天无理由)/.test(text) && !/已经退了|退完了|退掉了/.test(text)) {
    const itemMatch = /(?:这(?:个|件|双|套|条)|刚买的|买的)([\u4e00-\u9fffA-Za-z0-9]{1,12})/.exec(text);
    const title = itemMatch?.[1] ? `退货：${itemMatch[1]}` : "检查网购退货（7天无理由）";
    return { bucket: "recurring", kind: "return_window", title, placeHint: "快递", dueAtMs: now + 6 * DAY_MS };
  }

  const restockItem = RESTOCK_NOUN_RE.exec(text);
  if (restockItem && /(?:快没了|快用完了|用完了|见底了|快断货|该买了|要买点|补货|补点|只剩)/.test(text)) {
    return { bucket: "recurring", kind: "restock", title: `补货：${restockItem[1]}`, placeHint: "超市", dueAtMs: null };
  }

  const renewMatch = /([\u4e00-\u9fffA-Za-z0-9]{2,10}(?:会员|VIP|套餐|水电费|电费|水费|话费|宽带|网费|订阅))(?:.{0,8})(?:快到期|要到期|自动续费|记得续|准备取消)/i.exec(text);
  if (renewMatch?.[1]) {
    return { bucket: "recurring", kind: "renewal", title: `核对续费：${renewMatch[1]}`, placeHint: "", dueAtMs: now + 5 * DAY_MS };
  }

  const foodMatch = /(?:改天|下次|有空|周末|回头|过几天)(?:好想|很想|想|一定要)(?:去)?(?:吃|尝尝|试试)([\u4e00-\u9fffA-Za-z0-9·]{2,16})/.exec(text);
  if (foodMatch?.[1]) {
    const clean = foodMatch[1].replace(/[啊呀吧啦呢哦哈]+$/, "").trim();
    if (clean.length >= 2) return { bucket: "wish", kind: "food", title: clean };
  }

  const mediaMatch = /(?:改天|下次|有空|周末|回头|放假)(?:好想|很想|想)(?:看|追|补|玩)([\u4e00-\u9fffA-Za-z0-9《》:：·]{2,18})/.exec(text);
  if (mediaMatch?.[1]) {
    const clean = mediaMatch[1].replace(/[《》]|(?:啊|呀|吧|啦|呢|哦)+$/g, "").trim();
    if (clean.length >= 2) return { bucket: "wish", kind: "media", title: clean };
  }

  const placeMatch = /(?:改天|下次|有空|周末|回头)(?:好想|很想|想)去([\u4e00-\u9fffA-Za-z0-9]{2,14})(?:逛逛|逛一逛|玩玩|看看|打卡|转转)/.exec(text);
  if (placeMatch?.[1]) {
    return { bucket: "wish", kind: "place", title: placeMatch[1].trim() };
  }

  return null;
}

export function maybeCaptureLifeNoteFromChat(text: string, now = Date.now()): CapturedLifeNote | null {
  if (privacyOn()) return null;
  const hit = detectLifeNoteCandidate(text, now);
  if (!hit) return null;
  if (hit.bucket === "wish") {
    addLifeWish({ kind: hit.kind, title: hit.title, source: "chat", now });
  } else {
    addLifeRecurring({
      kind: hit.kind,
      title: hit.title,
      placeHint: hit.placeHint,
      dueAtMs: hit.dueAtMs,
      source: "chat",
      now,
    });
  }
  return hit;
}

export function recommendWishlistItems(
  wishes: readonly LifeWishItem[],
  ctx: { weatherCode?: WeatherCode | null; tempC?: number | null; intent: "meal" | "unwind" | "weekend"; limit?: number },
): LifeWishItem[] {
  const active = wishes.filter((w) => w.status === "active");
  if (!active.length) return [];
  const rainy = ctx.weatherCode === "rain" || ctx.weatherCode === "storm" || ctx.weatherCode === "snow";
  const cold = typeof ctx.tempC === "number" && ctx.tempC <= 12;

  const scored = active
    .filter((w) => {
      if (ctx.intent === "meal") return w.kind === "food";
      if (ctx.intent === "unwind") return w.kind === "media" || w.kind === "food";
      return true;
    })
    .map((w) => {
      let score = 10;
      if (ctx.intent === "meal" && w.kind === "food") score += 20;
      if (ctx.intent === "unwind" && w.kind === "media") score += 20;
      if (ctx.intent === "weekend" && w.kind === "place") score += rainy ? -10 : 18;
      if ((rainy || cold) && w.tags.includes("暖胃热食")) score += 14;
      if (rainy && w.tags.includes("室内")) score += 10;
      if (rainy && w.tags.includes("户外散心")) score -= 12;
      return { w, score };
    })
    .sort((a, b) => b.score - a.score || b.w.updatedAt - a.w.updatedAt);

  return scored.slice(0, ctx.limit ?? 3).map((x) => x.w);
}

const WISHLIST_QUERY_RE =
  /(?:愿望单|生活清单|攒的清单|想吃的(?:店|东西)?|想看的(?:片|剧|电影|番)?|想去哪|补货清单|买啥|有什么要补|要补什么|退货倒计时|续费提醒|有什么要退|快到期)/;

export function queryLifeWishlistContext(
  userText: string,
  now = Date.now(),
  deps: {
    privacy?: boolean;
    wishes?: readonly LifeWishItem[];
    recurring?: readonly LifeRecurringItem[];
  } = {},
): string {
  if (deps.privacy ?? privacyOn()) return "";
  const q = String(userText || "").trim();
  if (!q || !WISHLIST_QUERY_RE.test(q)) return "";
  const wishes = (deps.wishes ?? listLifeWishes()).filter((w) => w.status === "active");
  const recurring = (deps.recurring ?? listLifeRecurring()).filter((r) => r.status === "active");
  if (!wishes.length && !recurring.length) return "";

  const lines: string[] = ["【生活愿望单 & 补给倒计时（纯本机清单，只报下列真实条目，不编造）】"];
  const kindCn: Record<LifeWishKind, string> = { food: "想吃", media: "想看", place: "想去", buy: "想买" };
  if (wishes.length) {
    lines.push(
      `· 愿望单（${wishes.length} 项）：${wishes.slice(0, 6).map((w) => `[${kindCn[w.kind]}] ${w.title}${w.note ? `（${w.note}）` : ""}`).join("；")}`,
    );
  }
  if (recurring.length) {
    lines.push(
      `· 补货/退货/续费（${recurring.length} 项）：${recurring.slice(0, 6).map((r) => {
        const due = typeof r.dueAtMs === "number" && r.dueAtMs > 0
          ? `（截止 ${appMdHm(r.dueAtMs)}${r.dueAtMs <= now + 48 * 3_600_000 ? "·临近" : ""}）`
          : "";
        return `${r.title}${due}`;
      }).join("；")}`,
    );
  }
  return lines.join("\n");
}
