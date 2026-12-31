import { dueFromQuote } from "../judge/todoJudge";
import { addChatTodoOffer, offersView } from "../screenrec/offers";
import { keepNewChatPicks } from "../todoMerge";
import { broadcast } from "../ws/hub";
import type { PhoneNotification } from "./notifications";

export interface ExtractedNotifyAction {
  kind: "course" | "meeting" | "travel" | "medical" | "bill" | "deadline" | "work" | "alert";
  title: string;
  quote: string;
  dueAt?: string;
  source: string;
  dedupKey: string;
  urgent?: boolean;
}

const COURSE_PKG_RE = /chaoxing|yuketang|zhihuishu|xuexitong|rainclassroom/i;
const COURSE_APP_RE = /学习通|超星|雨课堂|智慧树|教务|课堂派/;
const COURSE_ACTION_RE = /作业|测验|考试|签到|提交|截止|ddl|补交|调课|停课|补课|实验报告|互评/i;

const MEETING_PKG_RE = /wemeet|zoom|tencent\.meeting/i;
const MEETING_APP_RE = /腾讯会议|Zoom|飞书会议|钉钉会议/i;
const MEETING_ACTION_RE = /即将开始|会议提醒|邀请你参加|预约了会议|会议号|入会/;

const TRAVEL_ACTION_RE = /(?:航班|高铁|动车|列车|车次|CA\d{3,4}|MU\d{3,4}|CZ\d{3,4}|HU\d{3,4}|[GDZKT]\d{1,4}).{0,24}(?:起飞|发车|检票|值机|登机|开检|出发)/i;
const TRAVEL_DISRUPT_RE = /(?:航班|高铁|动车|列车|车次|CA\d{3,4}|MU\d{3,4}|CZ\d{3,4}|HU\d{3,4}|[GDZKT]\d{1,4}).{0,24}(?:取消|延误|停运|改签|变更登机口|提前停止检票)/i;
const MEDICAL_ACTION_RE = /(?:预约|挂号|复诊|体检).{0,18}(?:成功|提醒|就诊|签到|门诊|科室|医院)/;
const BILL_ACTION_RE = /(?:账单|信用卡|花呗|水费|电费|燃气费|宽带|话费).{0,14}(?:到期|最后还款|请于|欠费|将于.{0,8}扣款)/;
const URGENT_ARREARS_RE = /(?:账户|账号|余额|云服务|云账户|服务器|实例|域名|套餐|宽带|手机号|水费|电费|燃气费|话费|账单|信用卡|花呗|借呗|房租|物业).{0,18}(?:欠费|欠款|余额不足|已停机|即将停机|即将停服|将停止服务|停止服务|即将释放|资源释放|逾期|到期未缴|续费失败|扣款失败)|(?:欠费|欠款|余额不足|即将停服|即将停机).{0,18}(?:充值|缴费|续费|还款|补缴|以免影响|停服|停机)/;
const DEADLINE_ACTION_RE = /(?:面试|复试|笔试|答辩|评审|宣讲会|体测|补考|考试).{0,18}(?:通知|邀请|安排|时间|地点|准时|签到|参加|开始|将于)|(?:教务|学工|研究生院|学院|课题组|审批|报销|奖学金|论文|材料|问卷|报名|选课).{0,18}(?:截止|到期|前提交|前完成|请于|尽快处理|待审批|需确认)/;
const WORK_ACTION_RE = /(?:待审批|审批提醒|请审批|会议邀请|日程提醒|任务指派|指派给你|截止时间|请于.{0,12}(?:提交|回复|确认|完成|签字|盖章|参加)|麻烦.{0,12}(?:提交|发给我|确认|审批|签字|核对))/;

const VERIFY_OR_PROMO_RE = /验证码|校验码|动态码|退订|回复\s*TD\b|优惠券|满\d+减\d+|限时特惠|领红包|积分兑换|会员专享|充值立减|充值返|充\d+送\d+|领券充值|特惠续费|续费立减|大促|狂欢节/i;
const PUBLIC_BROADCAST_SMS_RE = /(?:汽车报废更新|以旧换新|补贴政策|补贴申领|消费补贴|购车补贴|家电补贴|详情可拨打12345|反恐怖|反诈|防诈骗|谨防诈骗|国家反诈|公益短信|文明交通|森林防火|安全生产宣传|消防宣传|防溺水宣传|谨防电信)/;
const CARRIER_GOV_PROMO_SENDER_RE = /(?:中国移动|中国联通|中国电信|10086|10010|10000|商务厅|应急管理厅|公安厅|政务服务|宣传部|反诈中心)/;

function cleanSnippet(s: string, max = 44): string {
  const c = String(s || "").replace(/\s+/g, " ").trim();
  return c.length > max ? `${c.slice(0, max - 1)}…` : c;
}

export function extractActionableNotification(
  m: Pick<PhoneNotification, "pkg" | "app" | "title" | "text" | "at">,
  now = Date.now(),
): ExtractedNotifyAction | null {
  const pkg = String(m.pkg ?? "");
  const app = String(m.app ?? "").trim() || pkg;
  const title = String(m.title ?? "").replace(/\s+/g, " ").trim();
  const text = String(m.text ?? "").replace(/\s+/g, " ").trim();
  const body = title && text && title !== text ? `${title}：${text}` : title || text;
  if (!body || VERIFY_OR_PROMO_RE.test(body) || PUBLIC_BROADCAST_SMS_RE.test(body)) return null;
  if (
    CARRIER_GOV_PROMO_SENDER_RE.test(body)
    && !URGENT_ARREARS_RE.test(body)
    && !BILL_ACTION_RE.test(body)
    && /(?:补贴|宣传|公益|倒计时|申领|政策|关注.{0,8}公众号|活动)/.test(body)
  ) {
    return null;
  }

  let kind: ExtractedNotifyAction["kind"] | null = null;
  let prefix = "";
  let urgent = false;

  if ((COURSE_PKG_RE.test(pkg) || COURSE_APP_RE.test(app)) && COURSE_ACTION_RE.test(body)) {
    kind = "course";
    prefix = app.slice(0, 8);
  } else if ((MEETING_PKG_RE.test(pkg) || MEETING_APP_RE.test(app)) && MEETING_ACTION_RE.test(body)) {
    kind = "meeting";
    prefix = app.slice(0, 8);
  } else if (TRAVEL_DISRUPT_RE.test(body)) {
    kind = "alert";
    prefix = "出行异动";
    urgent = true;
  } else if (URGENT_ARREARS_RE.test(body)) {
    kind = "alert";
    prefix = /停机|停服|释放|欠费|欠款|余额不足/.test(body) ? "欠费/停服提醒" : "账单紧急提醒";
    urgent = true;
  } else if (TRAVEL_ACTION_RE.test(body)) {
    kind = "travel";
    prefix = "出行提醒";
  } else if (MEDICAL_ACTION_RE.test(body)) {
    kind = "medical";
    prefix = "就诊预约";
  } else if (BILL_ACTION_RE.test(body)) {
    kind = "bill";
    prefix = "账单到期";
    urgent = /欠费|逾期|扣款失败/.test(body);
  } else if (DEADLINE_ACTION_RE.test(body)) {
    kind = "deadline";
    prefix = /面试|复试|笔试|答辩/.test(body) ? "面试/答辩" : "重要通知";
  }

  if (!kind) return null;

  const dueAt = dueFromQuote(body, m.at, now) || undefined;
  const actionTitle = cleanSnippet(`${prefix}：${body}`, 48);
  const dedupKey = `${kind}|${body.replace(/\s+/g, "").slice(0, 36)}`;

  return {
    kind,
    title: actionTitle,
    quote: cleanSnippet(body, 140),
    ...(dueAt ? { dueAt } : {}),
    source: `手机通知·${app.slice(0, 14)}`,
    dedupKey,
    ...(urgent ? { urgent: true } : {}),
  };
}

let onUrgentNotifyHook: ((act: ExtractedNotifyAction) => void) | null = null;
export function setOnUrgentNotifyHook(fn: ((act: ExtractedNotifyAction) => void) | null): void {
  onUrgentNotifyHook = fn;
}

const recentOfferKeys = new Map<string, number>();
const OFFER_DEDUP_MS = 12 * 3_600_000;

export function _resetNotifyActionDedupForTest(): void {
  recentOfferKeys.clear();
}

export async function maybeOfferFromNotification(
  m: PhoneNotification,
  now = Date.now(),
): Promise<ExtractedNotifyAction | null> {
  const act = extractActionableNotification(m, now);
  if (!act) return null;
  for (const [k, t] of recentOfferKeys) if (now - t > OFFER_DEDUP_MS) recentOfferKeys.delete(k);
  if (recentOfferKeys.has(act.dedupKey)) return null;
  recentOfferKeys.set(act.dedupKey, now);
  try {
    const rawPicks = [
      {
        what: act.title,
        quote: act.quote,
        mine: true,
        atMs: m.at,
        ...(act.dueAt ? { dueAt: act.dueAt } : {}),
      },
    ];
    const kept = await keepNewChatPicks(act.source, rawPicks, m.at, undefined, act.quote).catch(() => rawPicks);
    if (!kept.length) {
      console.log(`[通知·待办] 「${act.title}」已并入已有待办/待确认，不重复建卡`);
      return act;
    }
    const added = addChatTodoOffer(
      act.source,
      kept,
      m.at,
      true,
    );
    if (added > 0) {
      try { broadcast({ type: "meeting_offers", payload: { offers: offersView() } }); } catch {  }
      console.log(`[通知·待办] 已从「${act.source}」收进待确认：${act.title}${act.dueAt ? `（${act.dueAt}）` : ""}`);
      if (act.urgent && onUrgentNotifyHook) {
        try { onUrgentNotifyHook(act); } catch {  }
      }
    }
  } catch (e) {
    console.warn("[通知·待办] 写入待确认失败：", e instanceof Error ? e.message : e);
  }
  return act;
}

export function extractWorkNotificationAction(
  m: Pick<PhoneNotification, "pkg" | "app" | "title" | "text" | "at">,
  now = Date.now(),
): ExtractedNotifyAction | null {
  const app = String(m.app ?? "").trim() || String(m.pkg ?? "");
  const title = String(m.title ?? "").replace(/\s+/g, " ").trim();
  const text = String(m.text ?? "").replace(/\s+/g, " ").trim();
  const body = title && text && title !== text ? `${title}：${text}` : title || text;
  if (!body || VERIFY_OR_PROMO_RE.test(body)) return null;
  if (!MEETING_ACTION_RE.test(body) && !DEADLINE_ACTION_RE.test(body) && !WORK_ACTION_RE.test(body)) return null;
  const dueAt = dueFromQuote(body, m.at, now) || undefined;
  const prefix = app.slice(0, 8);
  return {
    kind: "work",
    title: cleanSnippet(`${prefix}：${body}`, 48),
    quote: cleanSnippet(body, 140),
    ...(dueAt ? { dueAt } : {}),
    source: `办公通知·${app.slice(0, 14)}（仅本机）`,
    dedupKey: `work|${body.replace(/\s+/g, "").slice(0, 36)}`,
  };
}

export function maybeOfferFromWorkNotification(
  m: PhoneNotification,
  now = Date.now(),
): ExtractedNotifyAction | null {
  const act = extractWorkNotificationAction(m, now);
  if (!act) return null;
  for (const [k, t] of recentOfferKeys) if (now - t > OFFER_DEDUP_MS) recentOfferKeys.delete(k);
  if (recentOfferKeys.has(act.dedupKey)) return null;
  recentOfferKeys.set(act.dedupKey, now);
  try {
    const added = addChatTodoOffer(
      act.source,
      [{ what: act.title, quote: act.quote, mine: true, atMs: m.at, ...(act.dueAt ? { dueAt: act.dueAt } : {}) }],
      m.at,
      true,
    );
    if (added > 0) {
      try { broadcast({ type: "meeting_offers", payload: { offers: offersView() } }); } catch {  }
      console.log(`[办公通知·本机待办] 已从「${act.source}」收进静默待确认：${act.title}${act.dueAt ? `（${act.dueAt}）` : ""}`);
    }
  } catch (e) {
    console.warn("[办公通知·本机待办] 写入待确认失败：", e instanceof Error ? e.message : e);
  }
  return act;
}
