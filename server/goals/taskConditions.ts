import { CONFERENCE_WORDS, SCHEDULE_WORDS } from "../attention/scheduleWindow";
import { currentReply } from "./ownLine";

export interface TaskText { what: string; original?: string; quote?: string; originNote?: string }
export type SessionKind = "meeting" | "class";
const PLATFORM = /\b(?:microsoft\s+teams|teams|zoom|webex|jitsi|whereby|classin|google\s*meet|voov(?:\s*meeting)?)\b|(?:腾讯|钉钉|飞书|企业微信|视频|语音|网络|电话|云)会议/i;
const CHANNEL = /线上|在线|远程|网课|直播课|视频会|视频连线|视频参会|视频面试|视频答辩|网上(?:报名|提交|上课|开会)/;
const ACCESS = /(?:入会|参会|进会|会议|听课|上课|直播|课堂)(?:号(?:码)?|[ \t]*ID|码|密码|口令|链接|网址|入口)|(?:点击|通过|使用|凭).{0,16}(?:入会|加入会议|进入直播间)|(?:https?:\/\/[^\s]+\/(?:join|meeting|meet|j|webinar|live)\/|meet\.google\.com\/|meeting\.tencent\.com\/|teams\.microsoft\.com\/)/i;
const CLASS = /上课|课程|讲座|听报告|实验课|网课|直播课|在线课/;
const OUTCOME = /提交|上交|递交|交作业|上传|发给|发送|发到|发至|交给|发出|报名(?!表)|缴费|付款|打卡|交付|(?:写|整理|做|发|交|补|撰写).{0,10}(?:纪要|笔记|报告|作业|文档|材料|讲稿|总结|记录|文件|表格)|答题|填写|填报|回复|回消息/;
const EXPLICIT_ATTEND = /参加|参与|参会|入会|听课|上课|开会|加入会议|听讲座|上网课/;
const FOLLOW = /(?:然后|之后|结束后|会后|课后|并且|并|同时|还要|还需|还得|再|以及|[，,；;、+＋&]|后(?=写|交|做|发|提|上|整理|补|把|将|需|要|完成|填|签|录|回|拍|递|付))\s*(.+)$/;
const EXTRA = /签到|写|整理|记录|制作|拍照|录制|汇报|带上|打印|盖章|做|交|发|总结|完成|准备|签字|领取|确认|纪要|笔记|材料|文档|讲稿|作业|PPT/i;

export function remoteTask(t: TaskText): boolean {
  const raw = currentReply((t.original || t.quote || t.originNote?.split("\n")[0] || "").trim());
  const indicated = (text: string) => PLATFORM.test(text) || CHANNEL.test(text) || ACCESS.test(text);
  if (indicated(t.what)) return true;
  if (/线下|现场参加|现场参会|到场参加/.test(t.what)) return false;
  return indicated(raw);
}

export function sameMeetingPlatform(t: TaskText, source: string): boolean {
  const platform = PLATFORM.exec(source)?.[0];
  if (!platform) return false;
  const label = PLATFORM.exec(t.what)?.[0] ?? PLATFORM.exec(currentReply(t.original ?? t.quote ?? ""))?.[0];
  const key = (s: string) => s.toLowerCase().replace(/^microsoft\s+/, "").replace(/\s+/g, "");
  return !label || key(label) === key(platform);
}

export function sessionKind(title: string): SessionKind | undefined {
  if (/考试|测验|答辩|笔试|面试|期中|期末/.test(title)) return;
  if (CLASS.test(title) || (/第.{1,5}节/.test(title) && SCHEDULE_WORDS.test(title))) return "class";
  if (CONFERENCE_WORDS.test(title) || /班会|早会|晚会|开.{1,6}会$|入会|线上会/.test(title) || PLATFORM.test(title) && EXPLICIT_ATTEND.test(title)) return "meeting";
}

export function taskConditions(t: TaskText) {
  const what = t.what.trim();
  const remote = remoteTask(t);
  const follow = FOLLOW.exec(what.replace(/[（(][^）)]*[）)]/g, s => " ".repeat(s.length)));
  const first = follow ? what.slice(0, follow.index + (/^[会课]后/.test(follow[0]) ? 1 : 0)) : what;
  const later = follow ? what.slice(what.length - follow[1].length).replace(/^(?:会后|课后|然后|再|并|还要|需要)\s*/, "").trim() : "";
  const candidate = sessionKind(first);
  const needsResult = OUTCOME.test(first) || /纪要|作业|录屏|报名表|回放|会议记录|课件|讲稿|文件|文档|会议链接|会议通知|会议录音|录像|回看|转写/.test(first);
  const attendance = candidate && (!needsResult || EXPLICIT_ATTEND.test(first) && !/^(?:线上|网上|在线|在网上)?(?:给|把|通知|转发|报名|提醒|提交|发送|整理)/.test(first))
    ? candidate : undefined;
  const extra = !!attendance && (!!later && (OUTCOME.test(later) || EXTRA.test(later) || !/^(?:记得)?(?:准时|按时|提前|别迟到|不要迟到)/.test(later)) || needsResult);
  return {
    remote, session: attendance,
    resultOnly: !attendance && (needsResult || OUTCOME.test(what)),
    remaining: extra ? (later || what) : "",
  };
}

export function noPhysicalEvidence(t: TaskText) {
  const plan = taskConditions(t);
  return plan.remote || plan.resultOnly || !!plan.remaining;
}
