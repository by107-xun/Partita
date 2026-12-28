import type http from "node:http";
import { isLoopback } from "../access";
import { mailConfigView, type MailInboxItem } from "../mail/qqMail";
import { listObserved, observedReady } from "../observed/store";
import { listParcels } from "../parcels/store";
import type { ParcelRecord } from "../parcels/types";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";
import { appDayKey, appMdHm, appParts, appStartOfDay, appWallToMs } from "../timezone";

export interface FinanceDigestItem {
  category: "stipend" | "receipt" | "notice";
  source: string;
  title: string;
  amount?: string;
  atMs: number;
}

export interface ParcelPeriodSummary {
  waiting: number;
  ready: number;
  pickedUp: number;
  items: string[];
}

export interface FinanceLogisticsDigest {
  startMs: number;
  endMs: number;
  hasAny: boolean;
  stipends: FinanceDigestItem[];
  receipts: FinanceDigestItem[];
  notices: FinanceDigestItem[];
  parcels: ParcelPeriodSummary;
  summaryLine: string;
}

export interface FinanceDigestDeps {
  mailItems?: readonly Pick<MailInboxItem, "from" | "subject" | "preview" | "at">[];
  emailObserved?: readonly { fromMs: number; sourceLabel: string; statement: string }[];
  chatObserved?: readonly { fromMs: number; sourceLabel: string; statement: string }[];
  parcels?: readonly ParcelRecord[];
  privacy?: boolean;
}

const STIPEND_RE = /(?:劳务(?:补贴|费)|科研补贴|助研(?:津贴|费)?|奖学金|助学金|补助|津贴|报销(?:款|进度|审批|已打|单)?|发放(?:相关)?(?:劳务|补贴|津贴|补助)|打款(?:成功|通知))/i;
const RECEIPT_RE = /(?:收据|消费账单|电子发票|发票已开|扣款成功|自动续费|订单确认|付款成功|支付成功|交易成功|账单明细|\breceipt\b|\binvoice\b|\bbilling statement\b)/i;
const NOTICE_RE = /(?:服务协议|隐私政策|条款(?:更新|变更)|仲裁争议|审核(?:已)?通过|缴费通知|学籍|录用通知|账号安全|异常登录)/i;
const AMOUNT_RE = /(?:[¥￥$]\s*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*(?:元|人民币|RMB|USD|美元))/i;

const FINANCE_QUERY_RE =
  /(?:补贴|劳务(?:费|补贴)?|报销|账单|收据|消费记录|消费汇总|发票|财务(?:汇总|收口|小结)|快递汇总|物流汇总|本月.*(?:钱|花销|快递|账)|这个月.*(?:补贴|账单|快递|劳务|报销)|上个?月.*(?:补贴|账单|快递|劳务|报销)|这周.*(?:账单|快递|补贴))/;

function extractAmount(text: string): string | undefined {
  const m = AMOUNT_RE.exec(text);
  return m ? m[0].replace(/\s+/g, "") : undefined;
}

function cleanText(raw: string, maxLen: number): string {
  return filterSecrets(String(raw || ""))
    .replace(/\b\d{16,19}\b/g, "[卡号已脱敏]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function classifyFinanceEntry(text: string): "stipend" | "receipt" | "notice" | null {
  if (STIPEND_RE.test(text)) return "stipend";
  if (RECEIPT_RE.test(text)) return "receipt";
  if (NOTICE_RE.test(text)) return "notice";
  return null;
}

export function collectFinanceLogisticsDigest(
  startMs: number,
  endMs: number,
  deps: FinanceDigestDeps = {},
): FinanceLogisticsDigest {
  const empty: FinanceLogisticsDigest = {
    startMs,
    endMs,
    hasAny: false,
    stipends: [],
    receipts: [],
    notices: [],
    parcels: { waiting: 0, ready: 0, pickedUp: 0, items: [] },
    summaryLine: "",
  };
  if (deps.privacy ?? privacyOn()) return empty;

  const stipends: FinanceDigestItem[] = [];
  const receipts: FinanceDigestItem[] = [];
  const notices: FinanceDigestItem[] = [];
  const seenKeys = new Set<string>();

  const pushItem = (cat: "stipend" | "receipt" | "notice", source: string, title: string, atMs: number, fullForAmount: string) => {
    const cleanTitle = cleanText(title, 72);
    if (cleanTitle.length < 3) return;
    const dedupKey = `${cat}:${cleanTitle.toLowerCase().replace(/\s+/g, "").slice(0, 26)}:${appDayKey(atMs)}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    const amount = extractAmount(fullForAmount);
    const entry: FinanceDigestItem = {
      category: cat,
      source: cleanText(source, 28) || "邮件",
      title: cleanTitle,
      ...(amount ? { amount } : {}),
      atMs,
    };
    if (cat === "stipend") stipends.push(entry);
    else if (cat === "receipt") receipts.push(entry);
    else notices.push(entry);
  };

  try {
    const mails = deps.mailItems ?? mailConfigView().inbox;
    for (const m of mails) {
      if (!Number.isFinite(m.at) || m.at < startMs || m.at > endMs) continue;
      const full = `${m.subject} ${m.preview}`;
      const cat = classifyFinanceEntry(full);
      if (!cat) continue;
      const sender = m.from.replace(/<[^>]+>/g, "").trim() || m.from;
      pushItem(cat, `邮箱·${sender}`, m.subject || m.preview, m.at, full);
    }
  } catch {  }

  try {
    const obsEmails = deps.emailObserved ?? (observedReady()
      ? listObserved({ channel: "email", sinceMs: startMs, untilMs: endMs, limit: 300 }).map((it) => ({
          fromMs: it.fromMs,
          sourceLabel: it.sourceLabel || "邮件",
          statement: it.statement,
        }))
      : []);
    for (const o of obsEmails) {
      if (o.fromMs < startMs || o.fromMs > endMs) continue;
      const cat = classifyFinanceEntry(o.statement);
      if (!cat) continue;
      const subj = /主题[：:]([^；;\n]{2,64})/.exec(o.statement)?.[1] || o.statement;
      pushItem(cat, o.sourceLabel, subj, o.fromMs, o.statement);
    }
  } catch {  }

  try {
    const obsChats = deps.chatObserved ?? (observedReady()
      ? listObserved({ channel: "chat", sinceMs: startMs, untilMs: endMs, limit: 400 }).map((it) => ({
          fromMs: it.fromMs,
          sourceLabel: it.sourceLabel || "微信",
          statement: it.statement,
        }))
      : []);
    for (const o of obsChats) {
      if (o.fromMs < startMs || o.fromMs > endMs) continue;
      if (!STIPEND_RE.test(o.statement)) continue;
      pushItem("stipend", o.sourceLabel, o.statement, o.fromMs, o.statement);
    }
  } catch {  }

  let waiting = 0;
  let ready = 0;
  let pickedUp = 0;
  const parcelItems: string[] = [];
  try {
    const allParcels = deps.parcels ?? listParcels(endMs);
    for (const p of allParcels) {
      const ts = p.pickedUpAt || p.arrivedAt || p.updatedAt || p.createdAt;
      const inRange = ts >= startMs && ts <= endMs;
      const stillActive = p.status !== "picked_up" && p.createdAt <= endMs;
      if (!inRange && !stillActive) continue;
      if (p.status === "waiting_arrival") waiting += 1;
      else if (p.status === "ready_for_pickup") ready += 1;
      else if (p.status === "picked_up" && inRange) pickedUp += 1;
      else continue;

      const name = p.itemSummary || p.carrier || "快递包裹";
      const statusCn = p.status === "ready_for_pickup"
        ? `待取${p.pickupCode ? `(${p.pickupCode})` : ""}`
        : p.status === "waiting_arrival"
          ? "在途"
          : "已签收";
      parcelItems.push(`${name}${p.station ? `@${p.station}` : ""} [${statusCn}]`);
    }
  } catch {  }

  stipends.sort((a, b) => b.atMs - a.atMs);
  receipts.sort((a, b) => b.atMs - a.atMs);
  notices.sort((a, b) => b.atMs - a.atMs);

  const sList = stipends.slice(0, 6);
  const rList = receipts.slice(0, 6);
  const nList = notices.slice(0, 4);
  const pList = parcelItems.slice(0, 6);
  const parcelTotal = waiting + ready + pickedUp;
  const hasAny = sList.length > 0 || rList.length > 0 || nList.length > 0 || parcelTotal > 0;

  const summaryBits: string[] = [];
  if (sList.length) summaryBits.push(`补贴/报销线索 ${sList.length} 条`);
  if (rList.length) summaryBits.push(`消费收据/账单 ${rList.length} 笔`);
  if (nList.length) summaryBits.push(`重要服务通知 ${nList.length} 封`);
  if (parcelTotal > 0) {
    const pBits = [
      ready ? `待取 ${ready}` : "",
      waiting ? `在途 ${waiting}` : "",
      pickedUp ? `已签收 ${pickedUp}` : "",
    ].filter(Boolean);
    summaryBits.push(`快递 ${pBits.join("/")}`);
  }

  return {
    startMs,
    endMs,
    hasAny,
    stipends: sList,
    receipts: rList,
    notices: nList,
    parcels: { waiting, ready, pickedUp, items: pList },
    summaryLine: summaryBits.join(" · "),
  };
}

export function renderFinanceLogisticsMarkdown(d: FinanceLogisticsDigest | undefined): string[] {
  if (!d?.hasAny) return [];
  const lines: string[] = ["## 财务、补贴与物流收口"];
  if (d.stipends.length) {
    lines.push("### 补贴与报销进展");
    for (const s of d.stipends) {
      lines.push(`- [${appDayKey(s.atMs)} · ${s.source}] ${s.title}${s.amount ? `（${s.amount}）` : ""}`);
    }
  }
  if (d.receipts.length) {
    lines.push("### 消费收据与账单");
    for (const r of d.receipts) {
      lines.push(`- [${appDayKey(r.atMs)} · ${r.source}] ${r.title}${r.amount ? `（${r.amount}）` : ""}`);
    }
  }
  if (d.notices.length) {
    lines.push("### 重要服务条款与通知");
    for (const n of d.notices) {
      lines.push(`- [${appDayKey(n.atMs)} · ${n.source}] ${n.title}`);
    }
  }
  if (d.parcels.waiting + d.parcels.ready + d.parcels.pickedUp > 0) {
    lines.push(
      `### 快递与物流（待取 ${d.parcels.ready} / 在途 ${d.parcels.waiting} / 已签收 ${d.parcels.pickedUp}）`,
    );
    for (const item of d.parcels.items) lines.push(`- ${item}`);
  }
  lines.push("");
  return lines;
}

export function resolveFinanceQueryRange(text: string, now = Date.now()): { startMs: number; endMs: number; label: string } {
  const q = String(text || "");
  if (/本周|这周|近一周|最近一周|这7天/.test(q)) {
    return { startMs: now - 7 * 86_400_000, endMs: now, label: "近 7 天" };
  }
  if (/上个?月/.test(q)) {
    const p = appParts(now);
    const prevY = p.month === 1 ? p.year - 1 : p.year;
    const prevM = p.month === 1 ? 12 : p.month - 1;
    const startMs = appWallToMs(prevY, prevM, 1, 0, 0, 0);
    const endMs = appWallToMs(p.year, p.month, 1, 0, 0, 0) - 1;
    return { startMs, endMs, label: `${prevY}年${prevM}月` };
  }
  if (/本月|这个月/.test(q)) {
    const p = appParts(now);
    const startMs = appWallToMs(p.year, p.month, 1, 0, 0, 0);
    return { startMs: Number.isFinite(startMs) ? startMs : appStartOfDay(now) - 30 * 86_400_000, endMs: now, label: `${p.month}月至今` };
  }
  return { startMs: now - 30 * 86_400_000, endMs: now, label: "近 30 天" };
}

export function queryFinanceLogisticsContext(
  userText: string,
  now = Date.now(),
  deps: FinanceDigestDeps = {},
): string {
  if (deps.privacy ?? privacyOn()) return "";
  const q = String(userText || "").trim();
  if (!q || !FINANCE_QUERY_RE.test(q)) return "";
  const range = resolveFinanceQueryRange(q, now);
  const d = collectFinanceLogisticsDigest(range.startMs, range.endMs, deps);
  if (!d.hasAny) return "";

  const lines: string[] = [`【跨源账单 / 补贴 / 物流收口（${range.label}，来自邮箱、微信见闻与快递管家；只报下列真实条目，不编数字）】`];
  if (d.stipends.length) {
    lines.push(`· 补贴/报销（${d.stipends.length}）：${d.stipends.slice(0, 4).map((x) => `${appMdHm(x.atMs)} [${x.source}] ${x.title}${x.amount ? `(${x.amount})` : ""}`).join("；")}`);
  }
  if (d.receipts.length) {
    lines.push(`· 消费收据/账单（${d.receipts.length}）：${d.receipts.slice(0, 4).map((x) => `${appMdHm(x.atMs)} [${x.source}] ${x.title}${x.amount ? `(${x.amount})` : ""}`).join("；")}`);
  }
  if (d.notices.length) {
    lines.push(`· 重要通知（${d.notices.length}）：${d.notices.slice(0, 3).map((x) => `${appMdHm(x.atMs)} ${x.title}`).join("；")}`);
  }
  if (d.parcels.waiting + d.parcels.ready + d.parcels.pickedUp > 0) {
    lines.push(`· 快递（待取 ${d.parcels.ready} / 在途 ${d.parcels.waiting} / 已签收 ${d.parcels.pickedUp}）：${d.parcels.items.slice(0, 4).join("、")}`);
  }
  return lines.join("\n");
}

export function handleFinanceLogisticsHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method !== "GET" || url.pathname !== "/api/reports/finance-logistics") return false;
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403).end("Forbidden");
    return true;
  }
  const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days")) || 30));
  const now = Date.now();
  const digest = collectFinanceLogisticsDigest(now - days * 86_400_000, now);
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ ok: true, privacyMasked: privacyOn(), days, digest }));
  return true;
}
