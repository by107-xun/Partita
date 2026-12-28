import fs from "node:fs";
import { CHANNELS } from "../observed/channels";
import { chatEvidence, listObserved, observedReady, recordObserved } from "../observed/store";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";
import { detectHealthAppSleepNotification, noteExternalSleepOnset } from "../devices/health";
import { getWorkNotifyConfig, isHiddenWorkNotification, isWorkPackage, noteWorkTrigger } from "./workNotify";
import { ingestParcelText } from "../parcels/store";
import { extractPickupCode, extractTrackingNumbers, isParcelAdNoise } from "../parcels/parser";
import { learnStationFromPickup } from "../parcels/geofence";
import { handleParcelScreenEvent, isParcelScreenMarkerTitle } from "./parcelScreen";
import { maybeOfferFromNotification, maybeOfferFromWorkNotification } from "./notifyAction";
import { ingestQqNotificationEnvelope } from "../channels/qqConnector";

export interface PhoneNotification { pkg: string; app: string; title?: string; text: string; at: number }

const SYSTEM_PKG = /^(android|com\.android\.systemui|com\.android\.providers\.downloads|com\.partita\.phone|com\.soullink\.phone)$/;
const NOISE_TEXT = /正在后台运行|正在运行|正在充电|已充满|USB|正在下载|下载中|正在更新|已连接到/;
const PRACTICAL_NOTIFY_RE = /取件码|取货码|提货码|签收通知|已签收|办理签收|取件成功|包裹到站啦|包裹待取|滞留通知|正在派送|派送中|已揽收|运输通知|您有新的快递|取餐|外送|骑手|航班|高铁|动车|列车|车次|登机|值机|检票|延误|停运|酒店|入住|挂号|预约|复诊|体检|停水|停电|物业|报修|账单|欠费|欠款|余额不足|停机|停服|扣款|续费失败|还款|到期提醒|逾期|面试|笔试|录取|日程|会议|上课/;
const PROMO_NOTIFY_RE = /(?:退订|回复\s*(?:TD|R|N)\b|拒收请回复|领(?:取)?(?:AI豆|积分|话费|流量|红包|好礼|福利|券|会员|京豆|金币|现金)|(?:登录|打开|点击).{0,14}(?:领|抽|抢|兑|享|省)|积分(?:兑换|清零|即将过期)|优惠券|满\d+减\d+|限时(?:特惠|秒杀|折扣|抢购|福利)|免费(?:领|抽|试听|体验)|邀你(?:瓜分|拼团|砍价)|抽奖|中奖|大促|狂欢节|专属福利|会员专享|充值(?:立减|送)|流量包特惠|(?:中国)?(?:移动|联通|电信)\s*APP.{0,12}(?:领|福利|活动|抽|兑))/i;

export function isPromoNotification(app: string, title: string, text: string): boolean {
  const body = `${title} ${text}`.replace(/\s+/g, " ").trim();
  const combined = `${app} ${body}`.trim();
  if (!combined) return false;
  if (extractTrackingNumbers(body).length > 0 || Boolean(extractPickupCode(body))) return false;
  if (isParcelAdNoise(body) && !/(?:已签收|签收成功|办理签收|取件成功|包裹到站啦)/.test(body)) return true;
  if (PRACTICAL_NOTIFY_RE.test(body)) return false;
  return PROMO_NOTIFY_RE.test(combined);
}
const CHAT_DEFAULT_SKIP = /^com\.tencent\.mm$/;
const CHAT_DEDUP_PKG = /^com\.tencent\.(?:mm|mobileqq|tim)$/;
const QQ_BRIDGE_PKG = /^com\.tencent\.(?:mobileqq|tim)$/;
const QQ_SUMMARY_STUB_RE = /^(?:\d+\s*(?:个联系人|位好友|条(?:新)?消息)|收到\s*\d+\s*条(?:新)?消息|发来\s*\d+\s*条消息|你有\s*\d+\s*条新消息)/;

export function buildQqNotifyEnvelope(m: Pick<PhoneNotification, "pkg" | "app" | "title" | "text" | "at">): Record<string, unknown> | null {
  const pkg = String(m.pkg ?? "").trim();
  if (!QQ_BRIDGE_PKG.test(pkg)) return null;
  const rawTitle = String(m.title ?? "").replace(/\s+/g, " ").trim();
  const rawText = String(m.text ?? "").replace(/\s+/g, " ").trim();
  if (!rawText || QQ_SUMMARY_STUB_RE.test(rawText) || QQ_SUMMARY_STUB_RE.test(rawTitle)) return null;
  const cleanTitle = rawTitle.replace(/[（(]\s*\d+\s*条(?:新)?消息\s*[）)]$/, "").trim();
  if (!cleanTitle || /^(?:QQ|TIM|腾讯QQ)$/i.test(cleanTitle)) return null;
  const strippedCountText = rawText.replace(/^\[\d+条\]\s*/, "").trim();
  const groupSpeakerMatch = /^([^：:\n]{1,20})[：:]\s*([\s\S]+)$/.exec(strippedCountText);
  const isGroup = Boolean(groupSpeakerMatch && groupSpeakerMatch[1].trim() !== cleanTitle);
  const senderName = isGroup ? groupSpeakerMatch![1].trim() : cleanTitle;
  const body = isGroup ? groupSpeakerMatch![2].trim() : strippedCountText;
  if (!body || body.length < 2) return null;
  return {
    platform: "qq",
    platformLabel: "QQ",
    conversationId: `${isGroup ? "grp" : "dm"}:${cleanTitle}`,
    conversationName: cleanTitle,
    conversationType: isGroup ? "group" : "dm",
    sender: { name: senderName, isSelf: false },
    text: body,
    sentAt: m.at,
    localOnly: false,
  };
}
const UTILITY_CLUTTER_PKG = /^(?:com\.iqoo\.(?:powersaving|secure)|com\.android\.vivo\.tws\.vivotws|com\.android\.nfc|com\.vivo\.(?:fileobserver|daemonService|abe|weather|ai\.copilot)|com\.android\.vending|com\.miui\.securitycenter|com\.coloros\.phonemanager|com\.huawei\.systemmanager)$/i;
const MEDIA_ONLY_STUB_RE = /^(?:[^：:\n]{1,20}[：:]\s*)?(?:\[\s*(?:图片|表情|动画表情|语音|视频|文件|位置|名片|通话|拍一拍|链接|小程序|转账|红包)\s*\]|发(?:来|送)了?(?:一条|一张|一个)?(?:图片|语音|视频|表情|文件)|撤回了一条消息)$/;
const SOCIAL_FEED_NOISE_RE = /QQ空间那年今日|那年今日[：:]|发了新动态|赞了你的?(?:说说|动态|照片)|访问了你的空间|开播啦|正在直播|来直播间|发来一条新消息$/;
const MONEY = /银行|支付|钱包|云闪付|证券|基金|理财|信用卡|借呗|花呗|微众|京东金融/;
const MONEY_PKG = /^com\.(eg\.android\.AlipayGphone|icbc|ccb|cmbchina|chinamworld|unionpay|android\.bankabc)/i;

export function isClutterNotification(app: string, title: string, text: string): boolean {
  const t = String(text ?? "").trim();
  const combined = `${title} ${t}`.replace(/\s+/g, " ").trim();
  if (!combined) return true;
  if (PRACTICAL_NOTIFY_RE.test(`${app} ${combined}`)) return false;
  if (t && MEDIA_ONLY_STUB_RE.test(t)) return true;
  if (SOCIAL_FEED_NOISE_RE.test(combined)) return true;
  return false;
}

export function isDuplicateChatNotice(
  m: Pick<PhoneNotification, "pkg" | "title" | "text" | "at">,
  recentChats: readonly { sourceLabel: string; text: string; atMs: number }[],
): boolean {
  if (!CHAT_DEDUP_PKG.test(String(m.pkg ?? "")) || !recentChats.length) return false;
  const norm = (s: string) => s.replace(/^[^：:\n]{1,24}[：:]\s*/, "").replace(/\s+/g, "").trim();
  const body = norm(String(m.text ?? ""));
  const titleNorm = String(m.title ?? "").replace(/\s+/g, "").trim();
  if (body.length < 4) return false;
  const probe = body.slice(0, 28);
  for (const c of recentChats) {
    if (Math.abs(c.atMs - m.at) > 3 * 60_000) continue;
    const cBody = norm(c.text);
    const cRaw = c.text.replace(/\s+/g, "");
    const textHit =
      cBody === body ||
      (probe.length >= 6 && (cBody.includes(probe) || cRaw.includes(probe))) ||
      (cBody.length >= 6 && body.includes(cBody.slice(0, 28)));
    if (!textHit) continue;
    if (!titleNorm || c.sourceLabel.includes(titleNorm) || cRaw.includes(titleNorm) || probe.length >= 8) {
      return true;
    }
  }
  return false;
}

export function defaultSkipWhy(pkg: string, app: string): string {
  if (CHAT_DEFAULT_SKIP.test(pkg)) return "微信按电脑那边勾的群读";
  if (isWorkPackage(pkg)) return "办公 App（由「办公通知保护」独立开关管理）";
  if (MONEY_PKG.test(pkg) || MONEY.test(app)) return "银行和支付类";
  if (UTILITY_CLUTTER_PKG.test(pkg)) return "系统工具/设备状态通知";
  return "";
}

export interface NotifySettings {
  skip: string[];
  allow: string[];
  seen: Record<string, { app: string; n: number; lastAt: number }>;
}
const empty = (): NotifySettings => ({ skip: [], allow: [], seen: {} });

export function appSkipped(pkg: string, app: string, s: Pick<NotifySettings, "skip" | "allow">): boolean {
  if (s.skip.includes(pkg)) return true;
  if (s.allow.includes(pkg)) return false;
  return !!defaultSkipWhy(pkg, app);
}

export function noticeLine(m: PhoneNotification, s: Pick<NotifySettings, "skip" | "allow">): string | null {
  const pkg = String(m.pkg ?? ""), app = String(m.app ?? "").trim().slice(0, 30) || pkg;
  const title = String(m.title ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  const text = String(m.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!pkg || SYSTEM_PKG.test(pkg) || (!text && !title) || appSkipped(pkg, app, s)) return null;
  if (NOISE_TEXT.test(`${title} ${text}`)) return null;
  if (isPromoNotification(app, title, text)) return null;
  if (isClutterNotification(app, title, text)) return null;
  const body = title && text && title !== text ? `${title}：${text}` : title || text;
  return filterSecrets(`${app}的通知：${body}`);
}

let cache: NotifySettings | null = null;
let fileOverride: string | null = null;
const file = (): string => fileOverride ?? dataPath("phone-notify.json");
function settings(): NotifySettings {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<NotifySettings>;
    cache = { skip: Array.isArray(j.skip) ? j.skip : [], allow: Array.isArray(j.allow) ? j.allow : [], seen: j.seen && typeof j.seen === "object" ? j.seen : {} };
  } catch { cache = empty(); }
  return cache;
}
function save(): void {
  try {
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(settings()), "utf8");
    fs.renameSync(tmp, file());
  } catch (e) { console.warn("[手机·通知] 设置存不上：", e instanceof Error ? e.message : e); }
}
export function _resetNotifyForTest(path: string | null): void { cache = null; fileOverride = path; recent.clear(); }

const REPEAT_MS = 60 * 60_000;
const recent = new Map<string, number>();
function repeated(key: string, at: number): boolean {
  for (const [k, t] of recent) if (at - t > REPEAT_MS) recent.delete(k);
  const last = recent.get(key);
  recent.set(key, at);
  return last !== undefined && at - last <= REPEAT_MS;
}

export function handlePhoneNotification(
  m: PhoneNotification,
  write: (line: string, m: PhoneNotification, sec?: { localOnly?: boolean; domain?: "life" | "work" }) => void = writeNotice,
): boolean {
  if (isParcelScreenMarkerTitle(m.title)) {
    handleParcelScreenEvent({ pkg: m.pkg, app: m.app, text: m.text, at: m.at });
    return false;
  }
  const s = settings();
  const pkg = String(m.pkg ?? ""), app = String(m.app ?? "").trim().slice(0, 30) || pkg;
  if (!pkg || SYSTEM_PKG.test(pkg)) return false;
  const seen = s.seen[pkg] ?? { app, n: 0, lastAt: 0 };
  s.seen[pkg] = { app, n: seen.n + 1, lastAt: m.at };

  if (!privacyOn()) {
    const sleepHit = detectHealthAppSleepNotification(pkg, app, m.title, m.text);
    if (sleepHit.matched) {
      noteExternalSleepOnset(app, m.at, sleepHit.detail);
      console.log(`[设备·健康] 😴 收到「${app}」系统入睡推送 → 实时切入睡眠态`);
    }
  }

  const workCfg = getWorkNotifyConfig();
  if (isWorkPackage(pkg, workCfg)) {
    save();
    if (!workCfg.enabled) return false;
    noteWorkTrigger(pkg, app, m.at);
    if (isHiddenWorkNotification(m.title, m.text)) {
      console.log(`[办公通知·模式B] 收到隐藏正文通知（${app}），已刷新 ${workCfg.windowMin} 分钟截图仅本机保护窗口`);
      return false;
    }
    const title = String(m.title ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    const text = String(m.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (NOISE_TEXT.test(`${title} ${text}`)) return false;
    const body = title && text && title !== text ? `${title}：${text}` : title || text;
    const line = filterSecrets(`${app}的通知：${body}`);
    const again = line ? repeated(`${pkg}|${line}`, m.at) : false;
    if (!line || again) return false;
    console.log(`[办公通知·模式A] 收到办公通知（${app}），已按 🔒仅本机 + 工作域 落盘`);
    write(line, m, { localOnly: true, domain: "work" });
    if (write === writeNotice && !privacyOn()) {
      maybeOfferFromWorkNotification(m);
    }
    return true;
  }

  const line = noticeLine(m, s);
  const again = line ? repeated(`${pkg}|${line}`, m.at) : false;
  save();
  if (!line || again) return false;
  if (CHAT_DEDUP_PKG.test(pkg) && observedReady()) {
    try {
      const chats = chatEvidence("", m.at - 3 * 60_000, m.at + 3 * 60_000, 30);
      if (isDuplicateChatNotice(m, chats)) return false;
    } catch {  }
  }
  write(line, m);
  if (write === writeNotice && !privacyOn()) {
    try {
      const pRes = ingestParcelText({
        text: `${m.title ?? ""}\n${m.text ?? ""}`,
        sourceLabel: app,
        origin: "notify",
        atMs: m.at,
      });
      if (pRes?.changed) {
        console.log(`[快递管家] 通知联动（${app}）：${pRes.summary}`);
        const picked = pRes.parcels.find((p) => p.status === "picked_up");
        if (picked) {
          learnStationFromPickup({ station: picked.station, appLabel: app, atMs: m.at });
        }
      }
    } catch {  }
    void maybeOfferFromNotification(m).catch(() => {});
    const qqEnv = buildQqNotifyEnvelope(m);
    if (qqEnv) {
      try {
        ingestQqNotificationEnvelope(qqEnv);
      } catch {  }
    }
  }
  return true;
}

function writeNotice(line: string, m: PhoneNotification, sec?: { localOnly?: boolean; domain?: "life" | "work" }): void {
  if (!observedReady()) return;
  try {
    const recentSaved = listObserved({ channel: "notify", limit: 25 });
    if (recentSaved.some((o) => o.statement === line && Math.abs(o.fromMs - m.at) <= 10 * 60_000)) {
      return;
    }
  } catch {  }
  recordObserved({
    channel: "notify",
    points: [line],
    sourceLabel: String(m.app ?? "").slice(0, 30),
    doing: sec?.domain === "work" ? "手机收到办公通知" : "手机收到通知",
    fromMs: m.at,
    toMs: m.at,
    groupId: `notify:${m.pkg}:${Math.floor(m.at / 3_600_000)}`,
    ...(sec?.localOnly ? { localOnly: true } : {}),
    ...(sec?.domain ? { domain: sec.domain } : {}),
  });
}

export interface PhoneNoticesView {
  apps: { pkg: string; app: string; n: number; lastAt: number; skipped: boolean; why: string }[];
  recent: { at: number; line: string }[];
}

export function phoneNoticesView(): PhoneNoticesView {
  const s = settings();
  const apps = Object.entries(s.seen).map(([pkg, v]) => ({
    pkg, app: v.app, n: v.n, lastAt: v.lastAt, skipped: appSkipped(pkg, v.app, s),
    why: s.skip.includes(pkg) ? "你点了不读" : s.allow.includes(pkg) ? "" : defaultSkipWhy(pkg, v.app),
  })).sort((a, b) => b.lastAt - a.lastAt);
  let rows: { at: number; line: string }[] = [];
  try { if (observedReady()) rows = listObserved({ channel: "notify", limit: 20 }).map((o) => ({ at: o.fromMs, line: o.statement })).sort((a, b) => b.at - a.at); } catch {  }
  return { apps, recent: rows };
}

export function setNoticeApp(pkg: string, read: boolean): void {
  const s = settings();
  s.skip = s.skip.filter((p) => p !== pkg);
  s.allow = s.allow.filter((p) => p !== pkg);
  const app = s.seen[pkg]?.app ?? "";
  if (read && defaultSkipWhy(pkg, app)) s.allow.push(pkg);
  if (!read && !defaultSkipWhy(pkg, app)) s.skip.push(pkg);
  save();
  console.log(`[手机·通知] ${app || pkg}：${read ? "读" : "不读"}`);
}

export const NOTIFY_PHRASE = CHANNELS.notify.phrase;
