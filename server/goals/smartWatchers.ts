import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { isLoopback } from "../access";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";
import { writeFileAtomic } from "../system/atomicWrite";
import { appDayKey, appMdHm, appParts, getAppTimeZone } from "../timezone";

export type SmartWatcherKind = "stock" | "ticket_sale" | "price_drop";
export type SmartWatcherState = "active" | "triggered" | "fulfilled" | "stopped";

export interface PriceDropWatchRule {
  productName: string;
  targetPrice: number;
  currency: "CNY" | "USD";
  url?: string;
  baselinePrice?: number;
  lastPrice?: number;
  lastSource?: string;
  lastCheckedAt?: number;
  lastAlertAt?: number;
}

export interface StockWatchRule {
  symbol: string;
  displayName: string;
  market: "cn" | "hk" | "us";
  metric: "change_pct" | "price";
  comparator: "gte" | "lte" | "abs_gte";
  threshold: number;
  lastPrice?: number;
  lastChangePct?: number;
  lastCheckedAt?: number;
  lastAlertAt?: number;
}

export interface ConfirmedTripInfo {
  at: number;
  summary: string;
  carrierCode?: string;
  source: string;
}

export interface TicketSaleWatchRule {
  category: "train_12306" | "flight" | "event_ticket";
  label: string;
  travelDateIso?: string;
  travelDateMs?: number;
  flexibleAfter?: boolean;
  saleOpenMs?: number;
  saleOpenLabel?: string;
  destination?: string;
  firedStages: string[];
  autoCreated?: boolean;
  confirmedTrip?: ConfirmedTripInfo;
}

export interface SmartWatcherAlert {
  at: number;
  message: string;
  source: string;
}

export interface SmartWatcher {
  id: string;
  kind: SmartWatcherKind;
  title: string;
  rawText: string;
  state: SmartWatcherState;
  createdAt: number;
  updatedAt: number;
  stopWhy?: string;
  stock?: StockWatchRule;
  ticket?: TicketSaleWatchRule;
  priceDrop?: PriceDropWatchRule;
  alerts: SmartWatcherAlert[];
}

interface SmartWatcherStoreFile {
  version: 1;
  watchers: SmartWatcher[];
  autoDiscoveredKeys: Record<string, number>;
}

export interface StockQuoteSnapshot {
  symbol: string;
  name: string;
  price: number;
  prevClose: number;
  changePct: number;
}

export interface EvidenceSnippet {
  at: number;
  text: string;
  source: string;
}

export interface CalendarSnippet {
  title: string;
  start: number;
  end?: number;
  location?: string;
}

export interface SmartWatchersTickDeps {
  now?: number;
  fetchImpl?: typeof fetch;
  forceStockCheck?: boolean;
  forcePriceCheck?: boolean;
  search?: (q: string) => Promise<Array<{ title: string; snippet: string; site?: string; url?: string }>>;
  facts?: readonly string[];
  openTodos?: readonly { id: number; what: string; dueAt?: string; originNote?: string }[];
  observedLines?: readonly EvidenceSnippet[];
  calendarItems?: readonly CalendarSnippet[];
  parcelSummaries?: readonly string[];
  notify?: (text: string, watcher: SmartWatcher) => boolean;
  recordPrepared?: (title: string, detail: string, source: string, at: number) => void;
}

const MAX_WATCHERS = 60;
const STOCK_CHECK_INTERVAL_MS = 2 * 60_000;
const STOCK_ALERT_COOLDOWN_MS = 60 * 60_000;
const PRICE_CHECK_INTERVAL_MS = 12 * 3_600_000;
const PRICE_ALERT_COOLDOWN_MS = 12 * 3_600_000;

const STOCK_ALIAS_MAP: Record<string, { symbol: string; name: string; market: "cn" | "hk" | "us" }> = {
  "茅台": { symbol: "sh600519", name: "贵州茅台", market: "cn" },
  "贵州茅台": { symbol: "sh600519", name: "贵州茅台", market: "cn" },
  "宁德时代": { symbol: "sz300750", name: "宁德时代", market: "cn" },
  "比亚迪": { symbol: "sz002594", name: "比亚迪", market: "cn" },
  "五粮液": { symbol: "sz000858", name: "五粮液", market: "cn" },
  "招商银行": { symbol: "sh600036", name: "招商银行", market: "cn" },
  "中国平安": { symbol: "sh601318", name: "中国平安", market: "cn" },
  "中芯国际": { symbol: "sh688981", name: "中芯国际", market: "cn" },
  "寒武纪": { symbol: "sh688256", name: "寒武纪", market: "cn" },
  "上证指数": { symbol: "sh000001", name: "上证指数", market: "cn" },
  "大盘": { symbol: "sh000001", name: "上证指数", market: "cn" },
  "沪深300": { symbol: "sh000300", name: "沪深300", market: "cn" },
  "创业板指": { symbol: "sz399006", name: "创业板指", market: "cn" },
  "深证成指": { symbol: "sz399001", name: "深证成指", market: "cn" },
  "科创50": { symbol: "sh000688", name: "科创50", market: "cn" },
  "腾讯": { symbol: "hk00700", name: "腾讯控股", market: "hk" },
  "腾讯控股": { symbol: "hk00700", name: "腾讯控股", market: "hk" },
  "阿里": { symbol: "hk09988", name: "阿里巴巴-W", market: "hk" },
  "阿里巴巴": { symbol: "hk09988", name: "阿里巴巴-W", market: "hk" },
  "美团": { symbol: "hk03690", name: "美团-W", market: "hk" },
  "小米": { symbol: "hk01810", name: "小米集团-W", market: "hk" },
  "小米集团": { symbol: "hk01810", name: "小米集团-W", market: "hk" },
  "恒生指数": { symbol: "hkHSI", name: "恒生指数", market: "hk" },
  "恒生科技": { symbol: "hkHSTECH", name: "恒生科技指数", market: "hk" },
  "英伟达": { symbol: "usNVDA", name: "英伟达(NVDA)", market: "us" },
  "NVDA": { symbol: "usNVDA", name: "英伟达(NVDA)", market: "us" },
  "苹果": { symbol: "usAAPL", name: "苹果(AAPL)", market: "us" },
  "AAPL": { symbol: "usAAPL", name: "苹果(AAPL)", market: "us" },
  "特斯拉": { symbol: "usTSLA", name: "特斯拉(TSLA)", market: "us" },
  "TSLA": { symbol: "usTSLA", name: "特斯拉(TSLA)", market: "us" },
  "微软": { symbol: "usMSFT", name: "微软(MSFT)", market: "us" },
  "MSFT": { symbol: "usMSFT", name: "微软(MSFT)", market: "us" },
  "谷歌": { symbol: "usGOOGL", name: "谷歌(GOOGL)", market: "us" },
  "GOOGL": { symbol: "usGOOGL", name: "谷歌(GOOGL)", market: "us" },
  "GOOG": { symbol: "usGOOG", name: "谷歌(GOOG)", market: "us" },
  "META": { symbol: "usMETA", name: "Meta(META)", market: "us" },
  "AMZN": { symbol: "usAMZN", name: "亚马逊(AMZN)", market: "us" },
  "纳斯达克": { symbol: "usIXIC", name: "纳斯达克综合", market: "us" },
};

let fileOverride: string | null = null;
let cache: SmartWatcherStoreFile | null = null;

export function _setSmartWatchersFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("smart-watchers.json");
}

function loadStore(): SmartWatcherStoreFile {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<SmartWatcherStoreFile>;
    cache = {
      version: 1,
      watchers: Array.isArray(raw.watchers) ? raw.watchers : [],
      autoDiscoveredKeys: raw.autoDiscoveredKeys && typeof raw.autoDiscoveredKeys === "object" ? raw.autoDiscoveredKeys : {},
    };
  } catch {
    cache = { version: 1, watchers: [], autoDiscoveredKeys: {} };
  }
  return cache;
}

function saveStore(): void {
  if (!cache) return;
  if (cache.watchers.length > MAX_WATCHERS) {
    cache.watchers = cache.watchers.slice(-MAX_WATCHERS);
  }
  try {
    writeFileAtomic(storePath(), JSON.stringify(cache, null, 2));
  } catch (e) {
    console.warn("[智能盯守] 落盘失败：", e instanceof Error ? e.message : e);
  }
}

export function listSmartWatchers(opts?: { state?: SmartWatcherState | "all" }): SmartWatcher[] {
  const all = loadStore().watchers;
  if (!opts?.state || opts.state === "all") return [...all].reverse();
  return all.filter((w) => w.state === opts.state).reverse();
}

export function activeSmartWatchers(): SmartWatcher[] {
  return loadStore().watchers.filter((w) => w.state === "active");
}

export function recentConfirmedTrips(now = Date.now()): SmartWatcher[] {
  return loadStore().watchers.filter(
    (w) => w.kind === "ticket_sale" && w.state === "fulfilled" && w.ticket?.confirmedTrip
      && (!w.ticket.travelDateMs || w.ticket.travelDateMs >= now - 24 * 3_600_000),
  );
}

export function resolveUpcomingDateMs(text: string, nowMs = Date.now(), tz = getAppTimeZone()): {
  ms: number;
  isoDay: string;
  hasExplicitHour: boolean;
} | null {
  const p = appParts(nowMs, tz);
  let year = p.year;
  let month = 0;
  let day = 0;
  let hour = 9;
  let minute = 0;
  let hasExplicitHour = false;

  const isoM = /(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  const mdM = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(text);
  const bareDayM = /(?<!\d)(\d{1,2})\s*[号日]/.exec(text);

  if (isoM) {
    year = Number(isoM[1]);
    month = Number(isoM[2]);
    day = Number(isoM[3]);
  } else if (mdM) {
    month = Number(mdM[1]);
    day = Number(mdM[2]);
    const cand = Date.UTC(year, month - 1, day, 12, 0, 0) - 8 * 3_600_000;
    if (cand < nowMs - 5 * 86_400_000) year += 1;
  } else if (bareDayM) {
    day = Number(bareDayM[1]);
    month = p.month;
    if (day < 1 || day > 31) return null;
    if (day < p.day) {
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
  } else {
    return null;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const timeM = /(?:(上午|早上|早|中午|下午|晚上|晚))?\s*(\d{1,2})\s*(?:[:：点时]\s*(\d{1,2})?)/.exec(text);
  if (timeM) {
    let h = Number(timeM[2]);
    const min = timeM[3] ? Number(timeM[3]) : 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      const period = timeM[1] || "";
      if ((period === "下午" || period === "晚上" || period === "晚") && h < 12) h += 12;
      if (period === "中午" && h < 11) h += 12;
      hour = h;
      minute = min;
      hasExplicitHour = true;
    }
  }

  const ms = Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0);
  if (!Number.isFinite(ms)) return null;
  const isoDay = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { ms, isoDay, hasExplicitHour };
}

export function compute12306SaleOpenMs(travelDateMs: number): { saleOpenMs: number; saleOpenLabel: string } {
  const p = appParts(travelDateMs, "Asia/Shanghai");
  const openUtc = Date.UTC(p.year, p.month - 1, p.day - 14, 0, 0, 0, 0);
  const op = appParts(openUtc, "Asia/Shanghai");
  return {
    saleOpenMs: openUtc,
    saleOpenLabel: `${op.month}月${op.day}日 08:00 起售（12306 提前15天）`,
  };
}

export function normalizeStockSymbol(raw: string): { symbol: string; name: string; market: "cn" | "hk" | "us" } | null {
  const cleaned = raw.trim().replace(/^[$￥]/, "");
  if (!cleaned) return null;
  const upper = cleaned.toUpperCase();
  if (STOCK_ALIAS_MAP[cleaned]) return STOCK_ALIAS_MAP[cleaned];
  if (STOCK_ALIAS_MAP[upper]) return STOCK_ALIAS_MAP[upper];

  const prefixed = /^(sh|sz|hk|us)([A-Za-z0-9]{1,8})$/i.exec(cleaned);
  if (prefixed) {
    const pfx = prefixed[1].toLowerCase();
    const code = pfx === "us" ? prefixed[2].toUpperCase() : prefixed[2];
    const market = pfx === "hk" ? "hk" : pfx === "us" ? "us" : "cn";
    return { symbol: `${pfx}${code}`, name: `${pfx}${code}`, market };
  }

  if (/^\d{6}$/.test(cleaned)) {
    const pfx = cleaned.startsWith("6") || cleaned.startsWith("9") || cleaned.startsWith("5") ? "sh" : "sz";
    return { symbol: `${pfx}${cleaned}`, name: cleaned, market: "cn" };
  }
  if (/^\d{5}$/.test(cleaned)) {
    return { symbol: `hk${cleaned}`, name: `HK.${cleaned}`, market: "hk" };
  }
  if (/^[A-Z]{2,5}$/.test(upper)) {
    return { symbol: `us${upper}`, name: upper, market: "us" };
  }
  return null;
}

const STOCK_INTENT_RE = /(?:股票|股价|涨幅|跌幅|涨跌幅|涨超|跌超|涨到|跌到|涨破|跌破|大盘|沪深300|上证|创业板|恒生|纳斯达克|美股|港股|A股|\b(?:sh|sz)\d{6}\b|\b(?:AAPL|NVDA|TSLA|MSFT|GOOGL|META|AMZN)\b)/i;

export function parseStockWatchRequest(text: string): { title: string; rule: StockWatchRule } | null {
  const t = text.trim();
  if (!STOCK_INTENT_RE.test(t)) return null;

  let resolved: { symbol: string; name: string; market: "cn" | "hk" | "us" } | null = null;
  const aliasKeys = Object.keys(STOCK_ALIAS_MAP).sort((a, b) => b.length - a.length);
  for (const k of aliasKeys) {
    if (t.includes(k) || t.toUpperCase().includes(k)) {
      resolved = STOCK_ALIAS_MAP[k];
      break;
    }
  }
  if (!resolved) {
    const codeM = /\b((?:sh|sz)\d{6}|hk\d{5}|us[A-Z]{2,5}|\d{6})\b/i.exec(t)
      ?? /\b([A-Z]{2,5})\b/.exec(t);
    if (codeM) resolved = normalizeStockSymbol(codeM[1]);
  }
  if (!resolved) return null;

  let metric: "change_pct" | "price" = "change_pct";
  let comparator: "gte" | "lte" | "abs_gte" = "abs_gte";
  let threshold = 3;

  const pctUpM = /(?:涨超|涨幅超过|涨幅大于|涨过|大涨|涨到|涨幅达|涨幅)\s*[+]?\s*(\d+(?:\.\d+)?)\s*%/.exec(t);
  const pctDownM = /(?:跌超|跌幅超过|跌幅大于|跌过|大跌|跌破|跌幅达|跌幅)\s*[-]?\s*(\d+(?:\.\d+)?)\s*%/.exec(t);
  const pctAnyM = /(?:涨跌|波动|幅度)[^0-9]{0,4}(\d+(?:\.\d+)?)\s*%/.exec(t);
  const priceUpM = /(?:涨到|涨破|高于|突破|超过|达到)\s*(\d+(?:\.\d+)?)\s*(?:元|块|美元|港币)?(?!\s*%)/.exec(t);
  const priceDownM = /(?:跌到|跌破|低于|回落到)\s*(\d+(?:\.\d+)?)\s*(?:元|块|美元|港币)?(?!\s*%)/.exec(t);

  if (pctUpM) {
    metric = "change_pct";
    comparator = "gte";
    threshold = Math.abs(Number(pctUpM[1]));
  } else if (pctDownM) {
    metric = "change_pct";
    comparator = "lte";
    threshold = -Math.abs(Number(pctDownM[1]));
  } else if (pctAnyM) {
    metric = "change_pct";
    comparator = "abs_gte";
    threshold = Math.abs(Number(pctAnyM[1]));
  } else if (priceUpM && Number(priceUpM[1]) > 0) {
    metric = "price";
    comparator = "gte";
    threshold = Number(priceUpM[1]);
  } else if (priceDownM && Number(priceDownM[1]) > 0) {
    metric = "price";
    comparator = "lte";
    threshold = Number(priceDownM[1]);
  } else if (/跌/.test(t) && !/涨/.test(t)) {
    metric = "change_pct";
    comparator = "lte";
    threshold = -3;
  } else if (/涨/.test(t) && !/跌/.test(t)) {
    metric = "change_pct";
    comparator = "gte";
    threshold = 3;
  }

  const condLabel = metric === "change_pct"
    ? comparator === "gte"
      ? `涨超 +${threshold}%`
      : comparator === "lte"
        ? `跌超 ${threshold}%`
        : `涨跌波动 ≥ ${threshold}%`
    : comparator === "gte"
      ? `价格 ≥ ${threshold}`
      : `价格 ≤ ${threshold}`;

  return {
    title: `${resolved.name} ${condLabel}`,
    rule: {
      symbol: resolved.symbol,
      displayName: resolved.name,
      market: resolved.market,
      metric,
      comparator,
      threshold,
    },
  };
}

export function isMarketOpenNow(market: "cn" | "hk" | "us", nowMs = Date.now()): boolean {
  const bjt = appParts(nowMs, "Asia/Shanghai");
  const dow = bjt.weekday;
  const mins = bjt.hour * 60 + bjt.minute;
  if (market === "cn") {
    if (dow === 0 || dow === 6) return false;
    return (mins >= 9 * 60 + 25 && mins <= 11 * 60 + 35) || (mins >= 12 * 60 + 55 && mins <= 15 * 60 + 5);
  }
  if (market === "hk") {
    if (dow === 0 || dow === 6) return false;
    return (mins >= 9 * 60 + 25 && mins <= 12 * 60 + 5) || (mins >= 12 * 60 + 55 && mins <= 16 * 60 + 10);
  }
  if (dow === 0 || (dow === 6 && mins > 5 * 60 + 15)) return false;
  if (dow === 1 && mins < 21 * 60 + 25) return false;
  return mins >= 21 * 60 + 25 || mins <= 5 * 60 + 10;
}

export async function fetchStockQuote(symbol: string, fetchImpl: typeof fetch = fetch): Promise<StockQuoteSnapshot | null> {
  try {
    const r = await fetchImpl(`https://qt.gtimg.cn/q=${encodeURIComponent(symbol)}`, {
      headers: { Referer: "https://gu.qq.com/" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    const raw = ct.includes("utf-8") || ct.includes("utf8")
      ? new TextDecoder("utf-8").decode(buf)
      : new TextDecoder("gb18030").decode(buf);
    const m = /="([^"]+)"/.exec(raw);
    if (!m) return null;
    const f = m[1].split("~");
    if (f.length < 33) return null;
    const name = String(f[1] || symbol).trim();
    const price = Number(f[3]);
    const prevClose = Number(f[4]);
    let changePct = Number(f[32]);
    if (!Number.isFinite(price) || price <= 0) return null;
    if (!Number.isFinite(changePct) && Number.isFinite(prevClose) && prevClose > 0) {
      changePct = ((price - prevClose) / prevClose) * 100;
    }
    return {
      symbol,
      name,
      price,
      prevClose: Number.isFinite(prevClose) ? prevClose : price,
      changePct: Number.isFinite(changePct) ? Math.round(changePct * 100) / 100 : 0,
    };
  } catch {
    return null;
  }
}

export function evaluateStockCondition(rule: StockWatchRule, quote: StockQuoteSnapshot): { triggered: boolean; reason: string } {
  const val = rule.metric === "change_pct" ? quote.changePct : quote.price;
  const hit =
    rule.comparator === "gte"
      ? val >= rule.threshold
      : rule.comparator === "lte"
        ? val <= rule.threshold
        : Math.abs(val) >= Math.abs(rule.threshold);
  if (!hit) return { triggered: false, reason: "" };
  const sign = quote.changePct >= 0 ? "+" : "";
  const reason = `${quote.name} 现价 ${quote.price}（${sign}${quote.changePct.toFixed(2)}%），已触发你设的盯守条件`;
  return { triggered: true, reason };
}

const TICKET_INTENT_RE = /(?:车票|高铁票|动车票|火车票|12306|抢票|放票|售票|开票|开售|机票|回家.{0,8}票|返乡.{0,8}票|返程.{0,8}票)/;

export function parseTicketSaleWatchRequest(text: string, nowMs = Date.now()): { title: string; rule: TicketSaleWatchRule } | null {
  const t = text.trim();
  if (!TICKET_INTENT_RE.test(t)) return null;

  const isTrain = /(?:车票|高铁|动车|火车|12306|回家|返乡|返程)/.test(t);
  const isFlight = /(?:机票|航班|飞机票)/.test(t);
  const category: TicketSaleWatchRule["category"] = isTrain ? "train_12306" : isFlight ? "flight" : "event_ticket";
  const flexibleAfter = /(?:及以后|以后|之后|前后|起)/.test(t);
  const parsedDate = resolveUpcomingDateMs(t, nowMs);

  let saleOpenMs: number | undefined;
  let saleOpenLabel: string | undefined;
  let travelDateMs: number | undefined;
  let travelDateIso: string | undefined;

  if (category === "train_12306" && parsedDate) {
    travelDateMs = parsedDate.ms;
    travelDateIso = parsedDate.isoDay;
    const pre = compute12306SaleOpenMs(parsedDate.ms);
    saleOpenMs = pre.saleOpenMs;
    saleOpenLabel = pre.saleOpenLabel;
  } else if (parsedDate) {
    if (/(?:售票|开票|开售|抢票)/.test(t)) {
      saleOpenMs = parsedDate.ms;
      saleOpenLabel = `${appMdHm(parsedDate.ms)} 开售`;
    } else {
      travelDateMs = parsedDate.ms;
      travelDateIso = parsedDate.isoDay;
    }
  }

  const cleanLabel = t
    .replace(/^(?:你)?(?:帮我|替我|给我)?(?:提前)?(?:盯|留意|关注|看着)(?:一下|着点|着|住|紧)?/, "")
    .replace(/[。！!，,~～吧呀]+$/, "")
    .trim()
    .slice(0, 44) || (category === "train_12306" ? "返乡车票" : "售票日期");

  return {
    title: cleanLabel,
    rule: {
      category,
      label: cleanLabel,
      travelDateIso,
      travelDateMs,
      flexibleAfter,
      saleOpenMs,
      saleOpenLabel,
      firedStages: [],
      autoCreated: false,
    },
  };
}

const HOLIDAY_TRIP_CUE_RE = /(?:放假|回家|返乡|返程|寒假|暑假|国庆|春运|五一|端午|中秋|清明|出差|去.{1,6}(?:玩|旅游)).{0,24}/;

export function discoverProactiveTicketCues(
  texts: readonly string[],
  nowMs = Date.now(),
): Array<{ key: string; title: string; rule: TicketSaleWatchRule }> {
  const out: Array<{ key: string; title: string; rule: TicketSaleWatchRule }> = [];
  const seenDays = new Set<string>();

  for (const raw of texts) {
    const s = String(raw || "").trim();
    if (s.length < 4 || !HOLIDAY_TRIP_CUE_RE.test(s)) continue;
    if (/(?:已经回来|到家了|返校了|去年|前年|已买好|买好票|出票成功|购票成功)/.test(s)) continue;
    if (!/(?:放假|回家|返乡|寒假|春运|返程|火车|高铁|车票)/.test(s)) continue;
    const d = resolveUpcomingDateMs(s, nowMs);
    if (!d) continue;
    const daysAway = (d.ms - nowMs) / 86_400_000;
    if (daysAway < 1 || daysAway > 35) continue;
    if (seenDays.has(d.isoDay)) continue;
    seenDays.add(d.isoDay);

    const pre = compute12306SaleOpenMs(d.ms);
    const dp = appParts(d.ms, "Asia/Shanghai");
    out.push({
      key: `auto_ticket:${d.isoDay}`,
      title: `${dp.month}月${dp.day}日及以后回家车票`,
      rule: {
        category: "train_12306",
        label: `${dp.month}月${dp.day}日及以后回家车票`,
        travelDateIso: d.isoDay,
        travelDateMs: d.ms,
        flexibleAfter: true,
        saleOpenMs: pre.saleOpenMs,
        saleOpenLabel: pre.saleOpenLabel,
        firedStages: [],
        autoCreated: true,
      },
    });
  }
  return out;
}

const TRAIN_CODE_RE = /\b([GDCZTK]\d{1,4})\b/;
const FLIGHT_CODE_RE = /\b((?:CA|MU|CZ|HU|MF|ZH|3U|FM|HO|9C|SC|GS|KN|EU|TV)\d{3,4})\b/;
const STRONG_BOOKED_RE = /(?:购票成功|出票成功|已出票|订票成功|候补兑现成功|订单号\s*[Ee]\d{8,12}|已成功购买|抢票成功|出票通知)/;
const USER_BOOKED_RE = /(?:(?:车票|高铁票|火车票|动车票|机票|门票|回家.{0,4}票|返乡.{0,4}票|票).{0,8}(?:买好了|已经买|已买|抢到了|订好了|出票了|搞定了)|(?:已经|刚|刚刚)(?:买好|买了|抢到|订好|订了).{0,10}(?:票|车票|高铁|动车|火车|机票|[GDCZTK]\d{1,4}))/;
const NEGATIVE_BOOKED_RE = /(?:没买|还没买|没抢到|未出票|退票|取消订单|候补失败|抢不到)/;

export function matchTicketFulfillmentEvidence(
  watcher: SmartWatcher,
  evidences: readonly EvidenceSnippet[],
  calendars: readonly CalendarSnippet[],
): ConfirmedTripInfo | null {
  if (watcher.kind !== "ticket_sale" || !watcher.ticket) return null;
  const targetMs = watcher.ticket.travelDateMs;
  const targetDayParts = targetMs ? appParts(targetMs, "Asia/Shanghai") : null;

  if (targetMs) {
    const winStart = targetMs - 2 * 86_400_000;
    const winEnd = targetMs + (watcher.ticket.flexibleAfter ? 7 : 3) * 86_400_000;
    for (const cal of calendars) {
      if (cal.start < winStart || cal.start > winEnd) continue;
      const title = String(cal.title || "").trim();
      const trainM = TRAIN_CODE_RE.exec(title);
      const flightM = FLIGHT_CODE_RE.exec(title);
      const looksLikeTrip = Boolean(trainM || flightM || /(?:高铁|动车|火车|乘车|航班|起飞|出发回家|返乡车次|12306)/.test(title));
      if (!looksLikeTrip) continue;
      if (/(?:抢票|开售|提醒买票|盯票|买票)/.test(title)) continue;
      return {
        at: cal.start,
        summary: `日历行程「${title.slice(0, 48)}」（${appMdHm(cal.start)}）`,
        carrierCode: trainM?.[1] || flightM?.[1],
        source: "手机日历行程",
      };
    }
  }

  for (const ev of evidences) {
    if (ev.at < watcher.createdAt - 12 * 3_600_000) continue;
    const text = filterSecrets(String(ev.text || "").trim());
    if (text.length < 4 || NEGATIVE_BOOKED_RE.test(text)) continue;

    const strong = STRONG_BOOKED_RE.test(text);
    const spoken = USER_BOOKED_RE.test(text);
    if (!strong && !spoken) continue;

    if (watcher.ticket.category === "train_12306") {
      if (/(?:电影票|演唱会|门票|景区)/.test(text) && !/(?:12306|铁路|高铁|动车|火车|车票|[GDCZTK]\d{1,4})/.test(text)) continue;
    }

    if (targetDayParts) {
      const evDate = resolveUpcomingDateMs(text, ev.at);
      if (evDate) {
        const diffDays = (evDate.ms - targetMs!) / 86_400_000;
        if (diffDays < -2 || diffDays > (watcher.ticket.flexibleAfter ? 8 : 3)) continue;
      }
    }

    const trainM = TRAIN_CODE_RE.exec(text);
    const flightM = FLIGHT_CODE_RE.exec(text);
    return {
      at: ev.at,
      summary: text.slice(0, 80),
      carrierCode: trainM?.[1] || flightM?.[1],
      source: ev.source || "履约消息",
    };
  }

  return null;
}

const PRICE_INTENT_RE = /(?:降价|降到|跌破|低于|便宜到|好价|掉价|打折|凑单价|到手价|价格.{0,6}(?:低于|降到|跌破|不超过|以下))/;
const PRICE_BUY_WORDS_RE = /(?:买好了|已买|下单成功|已下单|支付成功|已发货|快递已签收|已经买了|买回来了)/;
const PRIVATE_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|172\.(?:1[6-9]|2\d|3[01])\.)/i;

export function isSafePublicProductUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (PRIVATE_HOST_RE.test(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function parsePriceDropWatchRequest(text: string): { title: string; rule: PriceDropWatchRule } | null {
  const t = text.trim();
  if (!PRICE_INTENT_RE.test(t)) return null;
  if (STOCK_INTENT_RE.test(t) || TICKET_INTENT_RE.test(t)) return null;

  const urlM = /(https?:\/\/[^\s"'<>，。]+)/i.exec(t);
  const rawUrl = urlM?.[1]?.replace(/[)）\]】.,，。]+$/, "");
  const url = rawUrl && isSafePublicProductUrl(rawUrl) ? rawUrl : undefined;

  const currency: "CNY" | "USD" = /(?:\$|USD|美元|美刀)/i.test(t) ? "USD" : "CNY";
  const targetM =
    /(?:降到|降价到|跌破|低于|便宜到|不超过|掉到|到)\s*[¥￥$]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块|rmb|美元|以下|以内)?/i.exec(t)
    ?? /[¥￥$]\s*(\d+(?:\.\d{1,2})?)\s*(?:以下|以内)/.exec(t);
  const targetPrice = targetM ? Number(targetM[1]) : 0;

  const baseM = /(?:原价|现在|目前)\s*[¥￥$]?\s*(\d+(?:\.\d{1,2})?)/.exec(t);
  const baselinePrice = baseM && Number(baseM[1]) > 0 ? Number(baseM[1]) : undefined;

  let product = t
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/^(?:你)?(?:帮我|替我|给我)?(?:提前)?(?:盯|留意|关注|看着|监控)(?:一下|着点|着|住|紧)?/, "")
    .replace(/(?:原价|现在|目前)\s*[¥￥$]?\s*\d+(?:\.\d{1,2})?\s*(?:元|块|美元)?/gi, "")
    .replace(/(?:价格)?(?:降价|降到|降价到|跌破|低于|便宜到|不超过|掉到|掉价|好价|打折).*$/i, "")
    .replace(/(?:通知我|告诉我|提醒我|喊我|叫我).*$/i, "")
    .replace(/[的之，,。！!~～]+$/g, "")
    .trim()
    .slice(0, 48);

  if (!product && url) {
    try { product = new URL(url).hostname.replace(/^www\./, ""); } catch { product = "网页商品"; }
  }
  if (!product || product.length < 2) return null;

  const unit = currency === "USD" ? "$" : "¥";
  const cond = targetPrice > 0 ? `降至 ${unit}${targetPrice} 以下` : "关注降价/好价";
  return {
    title: `${product} ${cond}`,
    rule: {
      productName: product,
      targetPrice: Number.isFinite(targetPrice) && targetPrice > 0 ? targetPrice : 0,
      currency,
      ...(url ? { url } : {}),
      ...(baselinePrice ? { baselinePrice } : {}),
    },
  };
}

export function extractPriceFromHtml(html: string, targetPrice = 0, baselinePrice?: number): number | null {
  const s = String(html || "");
  if (!s || /(?:captcha|verify you are human|人机验证|安全验证|请先登录|滑动验证)/i.test(s.slice(0, 8000))) {
    return null;
  }
  const ref = baselinePrice || targetPrice || 0;
  const plausible = (n: number) => Number.isFinite(n) && n > 0 && n < 1_000_000 && (ref <= 0 || (n >= ref * 0.25 && n <= ref * 5));

  for (const m of s.matchAll(/"price"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/gi)) {
    const v = Number(m[1]);
    if (plausible(v)) return v;
  }
  const metaM = /(?:product:price:amount|og:price:amount)["'][^>]{0,80}content=["'](\d+(?:\.\d{1,2})?)["']/i.exec(s)
    ?? /content=["'](\d+(?:\.\d{1,2})?)["'][^>]{0,80}(?:product:price:amount|og:price:amount)/i.exec(s);
  if (metaM) {
    const v = Number(metaM[1]);
    if (plausible(v)) return v;
  }
  for (const m of s.matchAll(/(?:到手价|现价|特价|促销价|秒杀价)[^0-9]{0,8}[¥￥$]?\s*(\d+(?:\.\d{1,2})?)/gi)) {
    const v = Number(m[1]);
    if (plausible(v)) return v;
  }
  return null;
}

export function extractPriceFromSearchHits(
  hits: readonly { title: string; snippet: string; site?: string }[],
  productName: string,
  targetPrice = 0,
  baselinePrice?: number,
): { price: number; source: string } | null {
  const ref = baselinePrice || targetPrice || 0;
  const prodKey = productName.toLowerCase().replace(/\s+/g, "").slice(0, 8);
  const cands: Array<{ price: number; source: string }> = [];

  for (const h of hits) {
    const combined = `${h.title} ${h.snippet}`;
    if (prodKey.length >= 2 && !combined.toLowerCase().replace(/\s+/g, "").includes(prodKey.slice(0, Math.min(4, prodKey.length)))) {
      continue;
    }
    for (const m of combined.matchAll(/(?:到手价|现价|低至|特价|促销价|好价|¥|￥)\s*(\d+(?:\.\d{1,2})?)\s*元?/g)) {
      const idx = m.index ?? 0;
      const around = combined.slice(Math.max(0, idx - 10), idx + 20);
      if (/(?:优惠券|满减|立减|定金|运费|分期|每月|保护壳|耳塞套|钢化膜|配件)/.test(around)) continue;
      const v = Number(m[1]);
      if (!Number.isFinite(v) || v <= 0) continue;
      if (ref > 0 && (v < ref * 0.35 || v > ref * 3.5)) continue;
      cands.push({ price: v, source: h.site || "公开比价" });
    }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.price - b.price);
  return cands[0];
}

export function matchPriceFulfillmentEvidence(
  watcher: SmartWatcher,
  evidences: readonly EvidenceSnippet[],
  parcelSummaries: readonly string[] = [],
): { at: number; summary: string; source: string } | null {
  if (watcher.kind !== "price_drop" || !watcher.priceDrop) return null;
  const prod = watcher.priceDrop.productName.trim().toLowerCase();
  const key = prod.replace(/\s+/g, "").slice(0, 6);
  if (key.length < 2) return null;

  for (const ps of parcelSummaries) {
    if (ps.toLowerCase().replace(/\s+/g, "").includes(key)) {
      return { at: Date.now(), summary: `快递包裹已记录「${ps.slice(0, 48)}」`, source: "快递台账" };
    }
  }
  for (const ev of evidences) {
    if (ev.at < watcher.createdAt - 12 * 3_600_000) continue;
    const text = filterSecrets(String(ev.text || "").trim());
    if (!text.toLowerCase().replace(/\s+/g, "").includes(key)) continue;
    if (!PRICE_BUY_WORDS_RE.test(text) || /(?:没买|还没买|取消订单|退款|太贵了没买)/.test(text)) continue;
    return { at: ev.at, summary: text.slice(0, 72), source: ev.source || "履约消息" };
  }
  return null;
}

export async function fetchPublicProductPagePrice(
  url: string,
  targetPrice: number,
  baselinePrice: number | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  if (!isSafePublicProductUrl(url)) return null;
  try {
    const r = await fetchImpl(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
      signal: AbortSignal.timeout(9_000),
    });
    if (!r.ok) return null;
    const html = (await r.text()).slice(0, 120_000);
    return extractPriceFromHtml(html, targetPrice, baselinePrice);
  } catch {
    return null;
  }
}

export function addSmartWatcher(input: {
  kind: SmartWatcherKind;
  title: string;
  rawText: string;
  stock?: StockWatchRule;
  ticket?: TicketSaleWatchRule;
  priceDrop?: PriceDropWatchRule;
  now?: number;
}): { watcher: SmartWatcher; created: boolean } {
  const store = loadStore();
  const now = input.now ?? Date.now();

  const existing = store.watchers.find((w) => {
    if (w.state !== "active" || w.kind !== input.kind) return false;
    if (input.kind === "stock" && w.stock && input.stock) {
      return w.stock.symbol === input.stock.symbol && w.stock.metric === input.stock.metric && w.stock.comparator === input.stock.comparator;
    }
    if (input.kind === "ticket_sale" && w.ticket && input.ticket) {
      return Boolean(input.ticket.travelDateIso && w.ticket.travelDateIso === input.ticket.travelDateIso && w.ticket.category === input.ticket.category);
    }
    if (input.kind === "price_drop" && w.priceDrop && input.priceDrop) {
      return w.priceDrop.productName.toLowerCase() === input.priceDrop.productName.toLowerCase();
    }
    return false;
  });
  if (existing) {
    if (input.stock && existing.stock) existing.stock.threshold = input.stock.threshold;
    if (input.priceDrop && existing.priceDrop) {
      existing.priceDrop.targetPrice = input.priceDrop.targetPrice;
      if (input.priceDrop.url) existing.priceDrop.url = input.priceDrop.url;
    }
    existing.title = input.title;
    existing.updatedAt = now;
    saveStore();
    return { watcher: existing, created: false };
  }

  const watcher: SmartWatcher = {
    id: `sw_${crypto.randomBytes(5).toString("hex")}`,
    kind: input.kind,
    title: input.title.slice(0, 60),
    rawText: filterSecrets(input.rawText).slice(0, 180),
    state: "active",
    createdAt: now,
    updatedAt: now,
    ...(input.stock ? { stock: input.stock } : {}),
    ...(input.ticket ? { ticket: input.ticket } : {}),
    ...(input.priceDrop ? { priceDrop: input.priceDrop } : {}),
    alerts: [],
  };
  store.watchers.push(watcher);
  saveStore();
  return { watcher, created: true };
}

export function stopSmartWatcher(id: string, why = "主人手动取消", state: SmartWatcherState = "stopped", now = Date.now()): SmartWatcher | null {
  const store = loadStore();
  const w = store.watchers.find((x) => x.id === id);
  if (!w) return null;
  w.state = state;
  w.stopWhy = why;
  w.updatedAt = now;
  saveStore();
  return w;
}

export function fulfillSmartWatcher(id: string, trip: ConfirmedTripInfo, now = Date.now()): SmartWatcher | null {
  const store = loadStore();
  const w = store.watchers.find((x) => x.id === id);
  if (!w) return null;
  w.state = "fulfilled";
  w.stopWhy = `检测到已购票/行程确认（${trip.carrierCode || trip.source}），已自动取消购票盯守`;
  w.updatedAt = now;
  if (w.ticket) w.ticket.confirmedTrip = trip;
  w.alerts.push({ at: now, message: w.stopWhy, source: trip.source });
  saveStore();
  return w;
}

const ASK_WATCH_PREFIX_RE = /^(?:你)?(?:帮我|替我|给我)?(?:提前)?(?:盯|留意|关注|看着|监控)(?:一下|着点|着|住|紧)?/;
const STOP_SMART_WATCH_RE = /(?:别|不用|不要|甭|不必|取消)(?:再|继续)?(?:帮我)?(?:盯|看着|留意|关注|监控)/;

export function smartWatcherStatusBrief(): string {
  const act = activeSmartWatchers();
  if (!act.length) return "";
  return act.map((w) => {
    if (w.kind === "stock" && w.stock) {
      const latest = typeof w.stock.lastPrice === "number"
        ? `（最新 ${w.stock.lastPrice} / ${(w.stock.lastChangePct ?? 0) >= 0 ? "+" : ""}${(w.stock.lastChangePct ?? 0).toFixed(2)}%）`
        : "（等待行情刷新）";
      return `「📈 ${w.title}」${latest}`;
    }
    if (w.kind === "ticket_sale" && w.ticket) {
      const tag = w.ticket.autoCreated ? "自动预推·" : "";
      const openHint = w.ticket.saleOpenLabel ? `，${w.ticket.saleOpenLabel}` : "";
      return `「🎫 ${tag}${w.title}」${openHint}`;
    }
    if (w.kind === "price_drop" && w.priceDrop) {
      const unit = w.priceDrop.currency === "USD" ? "$" : "¥";
      const cur = typeof w.priceDrop.lastPrice === "number" ? `（最近查到 ${unit}${w.priceDrop.lastPrice}）` : "（待查价）";
      return `「🏷️ ${w.title}」${cur}`;
    }
    return `「${w.title}」`;
  }).join("；");
}

export function tryHandleSmartWatcherChat(text: string, now = Date.now()): string | null {
  const t = text.trim();
  if (!t) return null;

  if (USER_BOOKED_RE.test(t) && !NEGATIVE_BOOKED_RE.test(t)) {
    const activeTickets = activeSmartWatchers().filter((w) => w.kind === "ticket_sale");
    if (activeTickets.length > 0) {
      const matched: SmartWatcher[] = [];
      for (const w of activeTickets) {
        const hit = matchTicketFulfillmentEvidence(w, [{ at: now, text: t, source: "主人对话确认" }], []);
        if (hit) {
          fulfillSmartWatcher(w.id, hit, now);
          matched.push(w);
        }
      }
      if (matched.length > 0) {
        return `（系统：已检测到主人买好票，自动取消了购票盯守「${matched.map((m) => m.title).join("、")}」，并已转入出行前准备提醒。简短轻快回应一声即可。）`;
      }
    }
  }

  if (PRICE_BUY_WORDS_RE.test(t) && !/(?:没买|还没买|取消订单|退款)/.test(t)) {
    const activePrices = activeSmartWatchers().filter((w) => w.kind === "price_drop");
    const matchedPrices: SmartWatcher[] = [];
    for (const w of activePrices) {
      const hit = matchPriceFulfillmentEvidence(w, [{ at: now, text: t, source: "主人对话确认" }]);
      if (hit) {
        stopSmartWatcher(w.id, `检测到已购买（${hit.source}），自动取消降价盯守`, "fulfilled", now);
        matchedPrices.push(w);
      }
    }
    if (matchedPrices.length > 0) {
      return `（系统：已检测到主人买好了「${matchedPrices.map((m) => m.priceDrop?.productName || m.title).join("、")}」，自动取消了对应的降价盯守。简短轻快回应一声即可。）`;
    }
  }

  if (STOP_SMART_WATCH_RE.test(t)) {
    const act = activeSmartWatchers();
    const hits = act.filter((w) =>
      t.includes(w.title)
      || (w.stock && (t.includes(w.stock.displayName) || t.includes(w.stock.symbol) || /股票|行情/.test(t)))
      || (w.ticket && (/(?:车票|高铁|火车|售票|抢票|票)/.test(t) || (w.ticket.travelDateIso && t.includes(w.ticket.travelDateIso))))
      || (w.priceDrop && (t.toLowerCase().includes(w.priceDrop.productName.toLowerCase()) || /降价|价格|好价/.test(t))),
    );
    if (hits.length > 0) {
      for (const h of hits) stopSmartWatcher(h.id, "主人说不用盯了", "stopped", now);
      return `（系统：已停止智能盯守「${hits.map((h) => h.title).join("、")}」，告诉他一声就行。）`;
    }
  }

  if (ASK_WATCH_PREFIX_RE.test(t)) {
    const stockParsed = parseStockWatchRequest(t);
    if (stockParsed) {
      const { watcher } = addSmartWatcher({
        kind: "stock",
        title: stockParsed.title,
        rawText: t,
        stock: stockParsed.rule,
        now,
      });
      return `（系统：已建立股票行情盯守「${watcher.title}」（代码 ${stockParsed.rule.symbol}），交易时段每 2 分钟轻量检查一次公开行情，触发条件就飘气泡通知你。简短确认即可，别说现在已经查到行情。）`;
    }
    const ticketParsed = parseTicketSaleWatchRequest(t, now);
    if (ticketParsed) {
      const { watcher } = addSmartWatcher({
        kind: "ticket_sale",
        title: ticketParsed.title,
        rawText: t,
        ticket: ticketParsed.rule,
        now,
      });
      const openHint = ticketParsed.rule.saleOpenLabel ? `（预计 ${ticketParsed.rule.saleOpenLabel}）` : "";
      return `（系统：已建立售票盯守「${watcher.title}」${openHint}，会提前提醒放票时间，并且一旦你在日历/短信/微信或对话里确认买好票会自动取消购票盯守、转为出发前提醒。简短告诉他一声。）`;
    }
    const priceParsed = parsePriceDropWatchRequest(t);
    if (priceParsed) {
      const { watcher } = addSmartWatcher({
        kind: "price_drop",
        title: priceParsed.title,
        rawText: t,
        priceDrop: priceParsed.rule,
        now,
      });
      return `（系统：已建立商品降价盯守「${watcher.title}」，会每 12 小时定期留意公开好价；降到目标价会立刻通知你，买好了或快递单出现也会自动取消盯守。简短确认即可。）`;
    }
  }

  return null;
}

export async function smartWatchersTick(deps: SmartWatchersTickDeps = {}): Promise<{
  changed: boolean;
  autoCreated: number;
  autoFulfilled: number;
  alertsFired: number;
}> {
  if (privacyOn()) return { changed: false, autoCreated: 0, autoFulfilled: 0, alertsFired: 0 };
  const now = deps.now ?? Date.now();
  const store = loadStore();
  let changed = false;
  let autoCreated = 0;
  let autoFulfilled = 0;
  let alertsFired = 0;

  const evidences = deps.observedLines ?? [];
  const calendars = deps.calendarItems ?? [];

  const cueTexts: string[] = [
    ...(deps.facts ?? []),
    ...(deps.openTodos ?? []).map((t) => `${t.what} ${t.dueAt || ""} ${t.originNote || ""}`),
    ...calendars.map((c) => `${c.title} ${appDayKey(c.start)}`),
    ...evidences.slice(-40).map((e) => e.text),
  ];
  const autoCues = discoverProactiveTicketCues(cueTexts, now);
  for (const cue of autoCues) {
    if (store.autoDiscoveredKeys[cue.key]) continue;
    const tempWatcher: SmartWatcher = {
      id: "probe",
      kind: "ticket_sale",
      title: cue.title,
      rawText: cue.title,
      state: "active",
      createdAt: now - 7 * 86_400_000,
      updatedAt: now,
      ticket: cue.rule,
      alerts: [],
    };
    const alreadyBooked = matchTicketFulfillmentEvidence(tempWatcher, evidences, calendars);
    store.autoDiscoveredKeys[cue.key] = now;
    changed = true;
    if (alreadyBooked) continue;
    const { created } = addSmartWatcher({
      kind: "ticket_sale",
      title: cue.title,
      rawText: `自动预推：${cue.title}`,
      ticket: cue.rule,
      now,
    });
    if (created) {
      autoCreated++;
      console.log(`[智能盯守] 无感前置预推车票盯守：「${cue.title}」（${cue.rule.saleOpenLabel || ""}）`);
    }
  }

  for (const w of activeSmartWatchers()) {
    if (w.kind !== "ticket_sale" || !w.ticket) continue;
    const trip = matchTicketFulfillmentEvidence(w, evidences, calendars);
    if (trip) {
      fulfillSmartWatcher(w.id, trip, now);
      autoFulfilled++;
      changed = true;
      const msg = `🎫✅ 检测到已购票/行程确认（${trip.carrierCode || trip.source}），已自动取消「${w.title}」购票盯守，后续转为出发前提醒`;
      deps.recordPrepared?.(w.title, msg, trip.source, now);
      deps.notify?.(msg, w);
      continue;
    }

    if (w.ticket.travelDateMs && now > w.ticket.travelDateMs + 2 * 86_400_000) {
      stopSmartWatcher(w.id, "已过目标出行日期", "stopped", now);
      changed = true;
      continue;
    }

    const stages = w.ticket.firedStages;
    const fireStage = (stageKey: string, msg: string) => {
      if (stages.includes(stageKey)) return;
      stages.push(stageKey);
      w.alerts.push({ at: now, message: msg, source: "售票倒计时" });
      w.updatedAt = now;
      changed = true;
      alertsFired++;
      deps.recordPrepared?.(w.title, msg, "售票倒计时", now);
      deps.notify?.(msg, w);
    };

    if (w.ticket.saleOpenMs) {
      const diffMs = w.ticket.saleOpenMs - now;
      if (diffMs <= 0 && diffMs >= -4 * 3_600_000) {
        fireStage("open_now", `🎫 放票了！「${w.title}」现已开售（${w.ticket.saleOpenLabel || ""}），快去购票或候补`);
      } else if (diffMs > 0 && diffMs <= 35 * 60_000) {
        fireStage("pre_30m", `🎫 还有约 ${Math.max(1, Math.round(diffMs / 60_000))} 分钟开售！「${w.title}」准备抢票`);
      } else if (diffMs > 35 * 60_000 && diffMs <= 26 * 3_600_000) {
        fireStage("pre_1d", `🎫 明天放票提醒：「${w.title}」预计 ${w.ticket.saleOpenLabel || "明日"} 开售，记得提前核对乘车人与备选车次`);
      } else if (diffMs > 26 * 3_600_000 && diffMs <= 3 * 86_400_000) {
        fireStage("pre_3d", `🎫 提前 3 天预热：「${w.title}」预计 ${w.ticket.saleOpenLabel || "3天后"} 开售`);
      }
    }
    if (w.ticket.travelDateMs) {
      const leftTravel = w.ticket.travelDateMs - now;
      if (leftTravel > 0 && leftTravel <= 3 * 86_400_000) {
        fireStage("travel_soon_unbought", `🎫 距离「${w.title}」出发不足 3 天且尚未检测到出票记录，记得核对是否已买票或开启候补`);
      }
    }
  }

  for (const w of activeSmartWatchers()) {
    if (w.kind !== "stock" || !w.stock) continue;
    const rule = w.stock;
    if (!deps.forceStockCheck) {
      if (!isMarketOpenNow(rule.market, now)) continue;
      if (rule.lastCheckedAt && now - rule.lastCheckedAt < STOCK_CHECK_INTERVAL_MS) continue;
    }
    const quote = await fetchStockQuote(rule.symbol, deps.fetchImpl);
    if (!quote) continue;
    rule.lastPrice = quote.price;
    rule.lastChangePct = quote.changePct;
    rule.lastCheckedAt = now;
    if (quote.name && rule.displayName === rule.symbol) rule.displayName = quote.name;
    w.updatedAt = now;
    changed = true;

    const evalRes = evaluateStockCondition(rule, quote);
    if (evalRes.triggered && (!rule.lastAlertAt || now - rule.lastAlertAt >= STOCK_ALERT_COOLDOWN_MS)) {
      rule.lastAlertAt = now;
      w.alerts.push({ at: now, message: evalRes.reason, source: "公开行情" });
      alertsFired++;
      const msg = `📈 ${evalRes.reason}`;
      deps.recordPrepared?.(w.title, msg, "公开行情", now);
      deps.notify?.(msg, w);
    }
  }

  const parcelSums = deps.parcelSummaries ?? [];
  for (const w of activeSmartWatchers()) {
    if (w.kind !== "price_drop" || !w.priceDrop) continue;
    const rule = w.priceDrop;
    const bought = matchPriceFulfillmentEvidence(w, evidences, parcelSums);
    if (bought) {
      stopSmartWatcher(w.id, `检测到已购买（${bought.source}），自动取消降价盯守`, "fulfilled", now);
      autoFulfilled++;
      changed = true;
      const msg = `🏷️✅ 检测到「${rule.productName}」已购买/发货（${bought.source}），已自动取消降价盯守`;
      deps.recordPrepared?.(w.title, msg, bought.source, now);
      deps.notify?.(msg, w);
      continue;
    }

    if (!deps.forcePriceCheck && rule.lastCheckedAt && now - rule.lastCheckedAt < PRICE_CHECK_INTERVAL_MS) continue;
    let observedPrice: number | null = null;
    let sourceLabel = "公开好价";
    if (rule.url) {
      observedPrice = await fetchPublicProductPagePrice(rule.url, rule.targetPrice, rule.baselinePrice, deps.fetchImpl);
      if (observedPrice !== null) {
        try { sourceLabel = new URL(rule.url).hostname.replace(/^www\./, ""); } catch { sourceLabel = "公开商品页"; }
      }
    }
    if (observedPrice === null && deps.search) {
      try {
        const hits = await deps.search(`${rule.productName} 价格 好价 促销`);
        const picked = extractPriceFromSearchHits(hits, rule.productName, rule.targetPrice, rule.baselinePrice);
        if (picked) {
          observedPrice = picked.price;
          sourceLabel = picked.source;
        }
      } catch {  }
    }
    rule.lastCheckedAt = now;
    w.updatedAt = now;
    changed = true;
    if (observedPrice === null) continue;

    const prevLowest = rule.lastPrice;
    rule.lastPrice = observedPrice;
    rule.lastSource = sourceLabel;

    const hitTarget = rule.targetPrice > 0
      ? observedPrice <= rule.targetPrice
      : (typeof prevLowest === "number" && observedPrice <= prevLowest * 0.92);
    if (hitTarget && (!rule.lastAlertAt || now - rule.lastAlertAt >= PRICE_ALERT_COOLDOWN_MS)) {
      rule.lastAlertAt = now;
      const unit = rule.currency === "USD" ? "$" : "¥";
      const msg = rule.targetPrice > 0
        ? `🏷️ 降价提醒：「${rule.productName}」查到 ${unit}${observedPrice}（已低于目标 ${unit}${rule.targetPrice}，来源 ${sourceLabel}）`
        : `🏷️ 好价提醒：「${rule.productName}」相比上次明显降价至 ${unit}${observedPrice}（来源 ${sourceLabel}）`;
      w.alerts.push({ at: now, message: msg, source: sourceLabel });
      alertsFired++;
      deps.recordPrepared?.(w.title, msg, sourceLabel, now);
      deps.notify?.(msg, w);
    }
  }

  if (changed) saveStore();
  return { changed, autoCreated, autoFulfilled, alertsFired };
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (raw.length > 32_768) break;
  }
  if (!raw.trim()) return {};
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
}

export async function handleSmartWatchersHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const urlPath = (req.url || "").split("?")[0];
  if (!urlPath.startsWith("/api/smart-watchers")) return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return true; }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问" }));
    return true;
  }

  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET" && urlPath === "/api/smart-watchers") {
    if (privacyOn()) {
      json(200, { ok: true, privacyMasked: true, watchers: [] });
      return true;
    }
    json(200, { ok: true, privacyMasked: false, watchers: listSmartWatchers() });
    return true;
  }

  if (req.method === "POST" && urlPath === "/api/smart-watchers") {
    if (privacyOn()) { json(423, { ok: false, error: "隐私模式开启中" }); return true; }
    const body = await readJsonBody(req);
    const text = String(body.text ?? "").trim();
    if (text) {
      const stock = parseStockWatchRequest(text);
      if (stock) {
        const out = addSmartWatcher({ kind: "stock", title: stock.title, rawText: text, stock: stock.rule });
        json(200, { ok: true, ...out });
        return true;
      }
      const ticket = parseTicketSaleWatchRequest(text);
      if (ticket) {
        const out = addSmartWatcher({ kind: "ticket_sale", title: ticket.title, rawText: text, ticket: ticket.rule });
        json(200, { ok: true, ...out });
        return true;
      }
      const price = parsePriceDropWatchRequest(text);
      if (price) {
        const out = addSmartWatcher({ kind: "price_drop", title: price.title, rawText: text, priceDrop: price.rule });
        json(200, { ok: true, ...out });
        return true;
      }
      json(400, { ok: false, error: "未识别出股票行情、售票/车票或商品降价盯守意图，示例：「茅台涨超3%」「24号及以后回家车票」「降噪耳机降到1800以下」" });
      return true;
    }
    json(400, { ok: false, error: "缺少 text 参数" });
    return true;
  }

  const stopM = /^\/api\/smart-watchers\/([a-zA-Z0-9_-]+)\/stop$/.exec(urlPath);
  if (req.method === "POST" && stopM) {
    const w = stopSmartWatcher(stopM[1], "控制台手动取消");
    json(w ? 200 : 404, w ? { ok: true, watcher: w } : { ok: false, error: "未找到该盯守" });
    return true;
  }

  const fulfillM = /^\/api\/smart-watchers\/([a-zA-Z0-9_-]+)\/fulfill$/.exec(urlPath);
  if (req.method === "POST" && fulfillM) {
    const body = await readJsonBody(req);
    const w = fulfillSmartWatcher(fulfillM[1], {
      at: Date.now(),
      summary: String(body.summary ?? "用户手动标记已购票").slice(0, 80),
      carrierCode: typeof body.carrierCode === "string" ? body.carrierCode.slice(0, 16) : undefined,
      source: "控制台确认",
    });
    json(w ? 200 : 404, w ? { ok: true, watcher: w } : { ok: false, error: "未找到该盯守" });
    return true;
  }

  return false;
}
