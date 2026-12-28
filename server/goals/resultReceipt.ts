import { taskConditions, type SessionKind, type TaskText } from "./taskConditions";

const BAD = /还要|还得|还差|还需|只交|正在|计划|准备|试着|等到|再去|再说|退回|被退|驳回|失败|撤回|撤销|部分|一半|一份就|不全|草稿|初稿|暂存|待审|重交|重发|稍后|等会|开玩笑|了再|的话|之后|然后|之后再|[？?]|[,，。；;].+/;
const compact = (s: string) => s.toLowerCase().replace(/\s+/g, "").replace(/[。！!~～]+$/, "");
const cleanOwner = (s: string) => compact(s).replace(/^(?:我|今天|刚刚?|也|已经?|才|终于|总算|现已|都)+/, "");
const taskCore = (s: string) => compact(s)
  .replace(/^(?:请|记得|需要|在网上|线上|在线|网上|今天|明天|上午|下午|今晚|晚上|本周|周[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|\d{1,2}[:：点]\d{0,2}分?前?)+/, "")
  .replace(/^(?:把|将)/, "");

const SUBMIT = /^(?:提交|上交|递交|交)(.+)$|^(.+?)(?:提交|上交|递交)$/;
const SEND = /^(.+?)(?:发送|发|转发|交)(?:给|到|至)(.+)$/;
const SEND_FIRST = /^(?:发送|发|转发)(.+?)(?:给|到|至)(.+)$/;
const ORDERED = /^(?:上传|报名(?!表)|缴纳|缴费|支付|填写|填报|联系)/;
const MULTIPLE = /[、，,；;。+＋&]|以及|并|之后|然后|还要|还需|同时|分别|签字|盖章|确认收到|等回复|再发|再交|纸质|和.{1,12}(?:表|稿|文件|报告|材料)/;
const GENERIC = /^(?:东西|文件|资料|作品|文档|材料|表格|表单|作业|任务|这个|那个|事情|附件|报名|申请|活动|会议|图片|照片)$/;
type Outcome = { verb: string; object: string; recipient?: string };

function outcome(task: string): Outcome | undefined {
  const core = taskCore(task);
  if (core.length > 120 || MULTIPLE.test(core)) return;
  const sent = SEND.exec(core) ?? SEND_FIRST.exec(core);
  if (sent) return { verb: core.includes("交给") ? "交" : "发", object: sent[1], recipient: sent[2] };
  const submitted = SUBMIT.exec(core);
  if (submitted) return { verb: "提交", object: submitted[1] || submitted[2] };
  const verb = ORDERED.exec(core)?.[0];
  if (verb) return { verb, object: core.slice(verb.length) };
  const suffix = /^(.*?)(报名|缴费|打卡|签到)$/.exec(core);
  if (suffix) return { verb: suffix[2], object: suffix[1] };
}

export function resultMatches(what: string, body: string): boolean {
  if (!body || BAD.test(body)) return false;
  const target = outcome(what);
  if (!target || target.object.length < 2 || GENERIC.test(target.object)) return false;
  const { object, recipient, verb } = target;
  const text = cleanOwner(body).replace(/^(?:把|将)/, "");
  if (!text.includes(object)) return false;
  const rest = text.replace(object, "");
  if (!text.startsWith(object) && !text.endsWith(object)) return false;
  const said = rest.replace(/^(?:我|刚刚?|已经?|都|也|终于|总算)+/, "");
  const past = /^(?:我|今天|刚刚?|终于|总算|都)*(?:已经?|现已)/.test(compact(body)) || /^也?(?:已经?|现已)/.test(rest);
  if (recipient) {
    if (recipient.length < 2 || !text.startsWith(object)) return false;
    const sent = /^(?:转发|发送|发|交)(?:给|到|至)(.+?)(了|啦|了哦|了哈)?$/.exec(said);
    return !!sent && (said.startsWith("交") === (verb === "交")) && sent[1] === recipient && (!!sent[2] || past);
  }
  const verbs = verb === "提交" ? ["提交", "上交", "递交", "交"] : [verb];
  return verbs.some(v => (past && said === v) || ["了", "啦", "好了", "完了", "成功", "成功了", "完毕"].some(end => said === v + end));
}

export function conflictsWithResult(what: string, line: string): boolean {
  const target = outcome(what);
  if (!target || !/^我（主人自己）[：:]/.test(line.trim())) return false;
  const text = compact(line.trim().replace(/^我（主人自己）[：:]/, ""));
  if (BAD.test(text) && /失败|草稿|初稿|撤|退回|驳回|只交|部分|不全|暂存|重发|重交|一半/.test(text)) return true;
  const recipient = /(?:发送|发|交)(?:给|到|至)([^,，。；;]{1,16}?)(?:了|啦|$)/.exec(text)?.[1];
  if (recipient && target.recipient && !/^(你|您)$/.test(recipient) && recipient !== target.recipient) return true;
  if (target.object.length < 2 || GENERIC.test(target.object)) return false;
  const stated = /^(.{1,32}?)(?:已经?|刚刚?)?(?:提交|上交|上传|递交|报名|填报|发给|发到)(?:成功|完毕|了|啦|$|.{1,12}了$)/.exec(cleanOwner(text))?.[1];
  return !!stated && !text.includes(target.object) && !/^(?:这边|这个|那个|全部|刚才|都)$/.test(stated);
}

export interface SessionClaim { kind: SessionKind; stage: "joined" | "ended"; name: string }

export function sessionClaim(body: string): SessionClaim | undefined {
  if (!body || BAD.test(body)) return;
  const s = cleanOwner(body);
  if (/^(?:进会了|入会了|进会议了|加入会议了|进入会议了|在开会|开着会呢|进会议室了)$/.test(s))
    return { kind: "meeting", stage: "joined", name: "" };
  if (/^(?:进入直播间了|在上网课|进课堂了|进直播间了|开始听课了)$/.test(s))
    return { kind: "class", stage: "joined", name: "" };
  const meeting = /^(?:开完|参加完)(.{0,18}?会(?:议)?)(?:了|啦|了呀|了哈)$/.exec(s)
    ?? /^(.{0,18}?会(?:议)?)开完(?:了|啦)$/.exec(s);
  if (meeting) return { kind: "meeting", stage: "ended", name: meeting[1].replace(/^(?:会|会议)$/, "") };
  const lesson = /^(?:上完|听完)(.{0,18}?(?:课|讲座))(?:了|啦)$/.exec(s)
    ?? /^(.{0,18}?课)上完(?:了|啦)$/.exec(s);
  if (lesson) return { kind: "class", stage: "ended", name: lesson[1].replace(/^(?:课|网课)$/, "") };
}

export function insufficientSessionEvidence(task: TaskText, quote: string): boolean {
  const plan = taskConditions(task);
  if (!plan.session || (!plan.remote && !plan.remaining)) return false;
  const body = quote.trim().replace(/^[^：:\n]{1,32}[：:]\s*/, "");
  const claim = sessionClaim(body);
  if (claim?.stage === "joined") return true;
  if (/^(?:本次|今天的|这次|现在|线上)?(?:课程|会议|例会|组会|周会|网课|直播)?(?:已经?)?(?:结束了?|散会了?|下课了?|开始了?)[。！!~～]*$/.test(body)) return true;
  return !!plan.remaining && claim?.stage === "ended";
}
