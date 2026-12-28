import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { gmailMessageUrl, type GoogleInboxItem } from "../../shared/protocol";
import { observedDb, recordObserved } from "../observed/store";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { addChatTodoOffer, pendingOffers } from "../screenrec/offers";
import { dueFromQuote } from "../judge/todoJudge";
import { reconcilePendingMailOffers } from "../todoMerge";
import { filterSecrets } from "../secretFilter";
import { readGrant } from "./oauth";
import { readGoogleSource } from "./read";
import { mailProgress } from "./progress";
import { routeIncomingMessage } from "../tickets/routeShadow";

const DAY = 86_400_000;
const EVERY_MS = 5 * 60_000;
const MAX_AGE = 14 * DAY;
const OFFER_AGE = 3 * DAY;
const snapshotFile = () => dataPath("google", "inbox.json");
interface Snapshot { at: number; items: GoogleInboxItem[] }
export interface GmailSyncResult { source: "gmail"; items: GoogleInboxItem[]; syncedAt: number; ingested: number; offered: number }

function clean(s: string, n: number): string {
  return filterSecrets(s).replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, n);
}

export function emailRequest(item: GoogleInboxItem): string | null {
  const body = `${item.subject}。${item.preview}`;
  if (/验证码|校验码|重置密码|验证.{0,6}(身份|邮箱)|安全提醒|\b(verification|one.time|password|security alert|sign.in|discount|sale)\b|优惠|促销|限时抢购/i.test(body)) return null;
  const request = /(?:请(?:您|你)?|烦请|麻烦(?:您|你)?|劳烦|务必|需要(?:您|你)).{0,55}(?:提交|回复|确认|填写|补充|提供|发送|审核|检查|参加|出席|缴费|报名)|(?:作业|论文|报告|材料|问卷|报名|缴费|选课|提交).{0,16}(?:截止|到期|提醒|通知)|(?:面试|复试|笔试|会议|答辩|评审).{0,10}(?:邀请|通知|安排)|(?:please|kindly|could you|can you|you (?:need to|must)|action required).{0,60}\b(?:submit|reply|confirm|complete|send|review|provide|attend)\b|\b(?:deadline|interview\s+invitation|meeting\s+invitation|due\s+date)\b/i;
  const negative = /(?:无需|不必|不要|不用|请勿).{0,12}(?:回复|提交|确认|填写|发送|提供)|\b(?:do not|don't|no need to)\b/i;
  return body.split(/[。！？!?\n]/).map((s) => s.trim()).find((s) => !negative.test(s) && request.test(s))?.slice(0, 60) ?? null;
}

export function ingestGmail(items: readonly GoogleInboxItem[], now = Date.now()): { ingested: number; offered: number } {
  if (privacyOn()) throw new Error("隐私模式已开启。");
  const db = observedDb();
  if (!db) throw new Error("见闻库还没就绪，请稍后再试。");
  mailProgress()?.observe(items, now);
  db.exec("CREATE TABLE IF NOT EXISTS gmail_ingested (message_id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  const seen = db.prepare("SELECT 1 FROM gmail_ingested WHERE message_id=?");
  const mark = db.prepare("INSERT INTO gmail_ingested(message_id, at) VALUES(?,?)");
  let ingested = 0, offered = 0;
  for (const raw of items) {
    if (!gmailMessageUrl(raw.id) || !Number.isFinite(raw.at) || raw.at > now || now - raw.at > MAX_AGE || seen.get(raw.id)) continue;
    const item = { ...raw, subject: clean(raw.subject, 200), from: clean(raw.from, 160), preview: clean(raw.preview, 200) };
    const source = `Gmail · ${item.from} · ${gmailMessageUrl(item.id)}`;
    const quote = `主题：${item.subject}；摘要（可能截断）：${item.preview}`;
    db.transaction(() => {
      recordObserved({ channel: "email", points: [quote], sourceLabel: source, doing: "收到邮件（仅主题和摘要）",
        fromMs: item.at, toMs: item.at, groupId: `gmail:${item.id}` });
      const request = item.unread && now - item.at < OFFER_AGE ? emailRequest(item) : null;
      if (request) {
        const dueAt = dueFromQuote(`${item.subject}。${item.preview}`, item.at, now);
        offered += addChatTodoOffer(
          source,
          [{ what: request, quote, mine: true, ...(dueAt ? { dueAt } : {}) }],
          item.at,
          false,
          { messageId: item.id, ...(item.threadId ? { threadId: item.threadId } : {}), at: item.at },
        );
      }
      mark.run(item.id, item.at);
    })();
    const fromEmail = item.from.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)?.[0];
    routeIncomingMessage({
      sourceId: `gmail:${item.id}`,
      channel: "email",
      chatId: item.threadId || undefined,
      senderEmail: fromEmail,
      senderName: item.from,
      text: quote,
      at: item.at,
    });
    ingested++;
  }
  db.prepare("DELETE FROM gmail_ingested WHERE at < ?").run(now - 30 * DAY);
  return { ingested, offered };
}

let running: Promise<GmailSyncResult | null> | null = null;
let onChanged: () => void = () => {};
let lastSyncError = "";
let lastSyncErrorAt = 0;

export function getGmailConnectorHealth(): { granted: boolean; lastSnapshotAt: number; lastError: string; lastErrorAt: number } {
  return {
    granted: Boolean(readGrant("gmail")),
    lastSnapshotAt: gmailSnapshotAt(),
    lastError: lastSyncError,
    lastErrorAt: lastSyncErrorAt,
  };
}
export function syncGmail(): Promise<GmailSyncResult | null> {
  if (running) return running;
  running = refresh().finally(() => { running = null; });
  return running;
}
async function refresh(): Promise<GmailSyncResult | null> {
  if (privacyOn()) throw new Error("隐私模式已开启。");
  const read = await readGoogleSource("gmail");
  if (privacyOn()) throw new Error("隐私模式已开启。");
  if (!readGrant("gmail")) return null;
  if (!read) return null;
  const at = Date.now();
  const counts = ingestGmail(read.items, at);
  if (counts.offered > 0) {
    try { await reconcilePendingMailOffers("Gmail · "); } catch {  }
  }
  const tmp = `${snapshotFile()}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ at, items: read.items } satisfies Snapshot), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, snapshotFile());
  } finally { fs.rmSync(tmp, { force: true }); }
  onChanged();
  lastSyncError = "";
  lastSyncErrorAt = 0;
  return { ...read, ...counts, syncedAt: at };
}

export function gmailBriefTitles(at = Date.now()): string[] {
  if (privacyOn() || !readGrant("gmail")) return [];
  let snapshot: Snapshot;
  try { snapshot = JSON.parse(fs.readFileSync(snapshotFile(), "utf8")) as Snapshot; } catch { return []; }
  if (!Number.isFinite(snapshot.at) || at - snapshot.at > DAY) return [];
  return pendingOffers().filter((o) => o.source.startsWith("Gmail · ") && !o.quiet && o.fromMs <= at && at - o.fromMs < OFFER_AGE)
    .flatMap((o) => o.items.map((it) => it.title));
}

export function gmailProgressTitles(at = Date.now()): string[] {
  if (privacyOn() || !readGrant("gmail")) return [];
  try {
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile(), "utf8")) as Snapshot;
    if (!Number.isFinite(snapshot.at) || at - snapshot.at > DAY) return [];
  } catch { return []; }
  return mailProgress()?.briefTitles(at) ?? [];
}

export function gmailSnapshotAt(): number {
  if (!readGrant("gmail")) return 0;
  try {
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile(), "utf8")) as Partial<Snapshot>;
    return Number.isFinite(snapshot.at) ? Number(snapshot.at) : 0;
  } catch { return 0; }
}

export function startGmailSync(changed: () => void): () => void {
  onChanged = changed;
  let retryAt = 0, failures = 0;
  const tick = async () => {
    if (process.env.PARTITA_GMAIL_SYNC === "0" || privacyOn() || !readGrant("gmail") || Date.now() < retryAt) return;
    try { await syncGmail(); failures = 0; retryAt = 0; }
    catch (e) {
      failures++;
      retryAt = Date.now() + Math.min(6 * 3_600_000, EVERY_MS * 2 ** Math.min(failures, 7));
      lastSyncError = e instanceof Error ? e.message : "读取失败";
      lastSyncErrorAt = Date.now();
      console.warn("[Gmail] 同步未完成：", lastSyncError);
    }
  };
  const first = setTimeout(() => void tick(), 10_000);
  const timer = setInterval(() => void tick(), EVERY_MS);
  first.unref?.(); timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); onChanged = () => {}; };
}
