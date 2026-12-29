import { explicitlyJoking, forwardedChat } from "./ownLine";
import { attendScene, hasFurtherWork } from "./attended";
import { taskConditions, type TaskText } from "./taskConditions";
import { resultMatches, sessionClaim } from "./resultReceipt";

export interface EventTarget extends TaskText {
  sessionEndedAt?: number;
  dueAt?: string;
  createdAt?: number;
  protectedUntil?: number;
  presenceAt?: number;
}
const MIN = 60_000;
const SELF = /^我（主人自己）[：:]\s*/;
const NEGATIVE = /[?？吗]|(?:没|未|不曾|不是|没有|别说|并非|还差|差点|差一点|尚未|可能|听说|据说|以为|好像|如果|要是|假如|等我|打算|准备|回头|一会|等下|马上|快了|明天|昨天|上次|下次|上周|下周|计划|之后再|以后再|了再|的话|开玩笑|假的|说错|骗你|才怪)/;
const INDIRECT = /[他她你您谁]|别人|大家|他们|同学们|转述|[「」“”"]|[：:]|\[引用\]|（回复/;
const PARTS = /[、+＋&]|以及|并且|并(?:在|去|完成|带|把|提交|负责)|同时|还需|然后|之后|顺便|再去|后[要需做交发写传]|[，,；;](?!提前|准时)/;
const SELF_PREFIX = /^(?:今天|刚刚|刚才|刚|才|终于|我|已经|已|也|刚好|总算|都|刚刚才|现已|这边|现在|上午|下午|早上|晚上|这会儿|一下子|，|,|\s)+/;
const FINISHED = /^([\p{Script=Han}a-zA-Z0-9]{1,12}?)(?:完|好)([\p{Script=Han}a-zA-Z0-9]{0,12}?)(?:了|啦|咯|喽)/u;
const ENDED = /^(?:完成了|参加完了|参加了)([\p{Script=Han}a-zA-Z0-9]{2,16})|^([\p{Script=Han}a-zA-Z0-9]{2,16}?)(?:搞定|完成|完毕|办妥)(?:了|啦|咯|喽)?/u;

export function nearEvent(t: EventTarget, at: number, leadMin = 30, pastMin = 360): boolean {
  const due = Date.parse(t.dueAt ?? "");
  return Number.isFinite(due) && at >= Math.max(t.createdAt ?? 0, t.protectedUntil ?? 0, due - leadMin * MIN)
    && at <= due + pastMin * MIN;
}

export function ownerCorrection(line: string): boolean {
  return SELF.test(line.trim()) && !forwardedChat(line) && /说错了|开玩笑的|骗你的|搞错了|其实没|还没去|我没参加|我没去|其实还没|刚才发错|提交失败|发错人|传错了|撤回了/.test(line);
}

export function partialAttendance(what: string, action: string): boolean {
  return !!action && what.includes(action) && !simpleAttendance(what)
    && (PARTS.test(what) || hasFurtherWork(what)) && !hasFurtherWork(action);
}

const CORE_OBLIGATION_RE = /汇报|答辩|演讲|上台|展示|宣讲|路演|试讲|讲课|说课|考试|笔试|机试|测验|期中|期末|面试|复试|评审|验收|比赛|竞赛|演出|表演|主持|开题|预答辩|中期检查/;
const CORE_DONE_RE = /(?:汇报|演讲|上台|展示|演示|宣讲|路演|试讲|讲课|说课|答辩|考试|测验|面试|评审|验收|比赛|竞赛|演出|表演|主持|开题)(?:已经?|刚|总算|终于)?(?:做|讲|展|考|面|评|比|演|弄)?(?:完|好|过|结束|搞定|(?:熬|挺|扛|度)过去)|(?:讲|展|演|考|面|上台)完[了啦]|下台[了啦]|轮到(?:我|我们).{0,8}(?:完|结束|搞定)|(?:全部|都)(?:汇报|答辩|讲|考|面)完/;
const AUX_ONLY_DONE_RE = /^(?:我)?(?:也|已经?|刚|刚刚)?(?:签(?:到|字|名|完|好)?|手签|代签|帮签|补签|打卡|到场|到|来|进场|进教室|坐下|拿表|领表)(?:完|好)?了?[啦呀吧呢哈]?$|(?:签(?:到|字|名)|手签|代签|帮签|补签|打卡|到场|进教室|拿表|领表|发群|发到群|传群|(?:ppt|讲稿|课件|材料)(?:已经?|刚)?发(?:完|好|群|到群|出去)?了)/i;
const TURN_DEFERRED_RE = /(?:这周|本周|今天|今日|本节|这次)?(?:应该|可能|大概率)?(?:轮不到|没轮到|还没轮到|未轮到|排不到)|(?:只|仅|才)(?:讲|汇报|答辩|展|排|轮)?到第\s*[0-9一二两三四五六七八九十百]+|(?:下周|下次|下节)(?:再|继续)?(?:汇报|讲|答辩|展示|轮|从第)/;
const BARE_SIGN_DONE_RE = /^(?:我)?(?:已经?|刚|刚刚)?(?:签|代签|帮签)(?:完|好)?了[啦呀吧呢哈]?$/;
const PROXY_SIGN_ASK_RE = /(?:帮|替)(?:我|他|她).{0,6}签|代签/;

export function auxiliaryStepCannotDischargeCore(
  what: string,
  quote: string,
  ctxLines: readonly string[] = [],
): boolean {
  const body = quote.trim().replace(/^[^：:\n]{1,20}[：:]\s*/, "").trim();
  if (!body) return false;
  const hasCore = CORE_OBLIGATION_RE.test(what);
  const coreDone = CORE_DONE_RE.test(body);
  if (hasCore && !coreDone) {
    if (AUX_ONLY_DONE_RE.test(body)) return true;
    if (ctxLines.some((ln) => TURN_DEFERRED_RE.test(ln))) return true;
  }
  if (BARE_SIGN_DONE_RE.test(body) && !/(?:帮|替).{0,6}签|代签/.test(what) && !/都签|我也签|两个都签/.test(body)) {
    const peerAskedProxySign = ctxLines.some((ln) => {
      const t = ln.trim();
      return !t.startsWith("我（主人自己）") && PROXY_SIGN_ASK_RE.test(t);
    });
    if (peerAskedProxySign) return true;
  }
  return false;
}

export function simpleAttendance(what: string): boolean {
  return !!attendScene(what) && !hasFurtherWork(what) && !PARTS.test(what)
    && !/准备|安排|组织|通知|提醒|报名|代替|协助|确认是否|负责|统计|拍照|打卡|记录|制作|填写|带上|带好/.test(what);
}

export function ownAssertion(line: string): string {
  const full = line.trim();
  if (!SELF.test(full) || forwardedChat(full) || explicitlyJoking(full)) return "";
  const body = full.replace(SELF, "").trim();
  if (body.length > 180 || NEGATIVE.test(body) || INDIRECT.test(body)) return "";
  return body;
}

export function ownerScheduleChange(line: string): boolean {
  if (!SELF.test(line.trim()) || forwardedChat(line) || explicitlyJoking(line)) return false;
  const body = line.trim().replace(SELF, "").replace(/\d[：:]\d/g, "");
  return !INDIRECT.test(body) && !/听说|据说|转发|好像|似乎|原来|上次|昨天说/.test(body);
}

export function reportedAction(line: string): string {
  const text = ownAssertion(line).replace(SELF_PREFIX, "");
  const hit = FINISHED.exec(text);
  const ended = hit ? null : ENDED.exec(text);
  if (!hit && !ended) return "";
  const rest = text.slice((hit ?? ended)![0].length);
  if (/^(?:再|才|就去|之后|以后|的话|但|才能|一半|部分|一点|一部分|还|没|一段)/.test(rest)
    || /还要|还得|还需|剩下|一半|部分|没完|撤回|重做|没去/.test(text)) return "";
  const action = (hit ? hit[1] + hit[2] : (ended![1] || ended![2])).replace(/^参加(?=.{2})/, "");
  return action.length >= 2 && !/^(?:工作|任务|事情|东西|活动|参加|搞定|全部|流程|结束|完成|处理|弄好|今天)$/.test(action) ? action : "";
}

export function actionFits(t: EventTarget, action: string): boolean {
  if (action.length < 2 || hasFurtherWork(t.what) || PARTS.test(t.what)) return false;
  const core = t.what.replace(/[（(](?:提前|准时|按时)[^）)]*[）)]/g, "").replace(/^(?:去|到场|参与|参加|今天|上午|下午|晚上|准时|按时)+/, "").trim();
  if (core === action) return true;
  if (!simpleAttendance(t.what)) return false;
  const i = core.indexOf(action);
  if (i < 0) return false;
  const tail = core.slice(i + action.length).replace(/[（(][^）)]*[）)]/g, "").trim();
  return /^(?:仪式|活动|安排|任务|工作|大会|会议|比赛|训练|课程|现场|值勤|提前到场)*$/.test(tail)
    && !/(?:关于|有关|准备|学习|参观|观看|培训|讨论|介绍|观摩|模拟|练习|报名|组织)/.test(core.slice(0, i));
}

export function sessionFor<T extends EventTarget>(targets: readonly T[], line: string, at: number) {
  const claim = sessionClaim(ownAssertion(line));
  if (!claim) return;
  const matches = targets.filter(t => {
    if (!nearEvent(t, at, claim.stage === "joined" ? 45 : 0, 360)) return false;
    const plan = taskConditions(t);
    return plan.session === claim.kind && (!claim.name || t.what.toLowerCase().replace(/\s+/g, "").includes(claim.name));
  });
  if (matches.length === 1) return { target: matches[0], stage: claim.stage };
}

export function resultFor<T extends EventTarget>(targets: readonly T[], line: string, at: number) {
  const body = ownAssertion(line);
  if (!body || body.length < 4) return;
  const matches = targets.filter(t => {
    if (!Number.isFinite(at) || at < Math.max(t.createdAt ?? 0, t.protectedUntil ?? 0)) return false;
    if (t.dueAt && !nearEvent(t, at, 7 * 1440, 720)) return false;
    if (!t.dueAt && (!t.createdAt || at - t.createdAt > 7 * 1440 * MIN)) return false;
    const plan = taskConditions(t);
    return resultMatches(plan.remaining || t.what, body);
  });
  if (matches.length === 1) return matches[0];
}

export function combinedReport<T extends EventTarget>(targets: readonly T[], line: string, at: number): T | undefined {
  const body = ownAssertion(line);
  if (!body || /还得|还要|还需|等会|稍后|晚点|之后再|再交|再发|的话|但|只完成|先别/.test(body)) return;
  const parts = body.split(/[，,；;。]/).map(s => s.trim()).filter(Boolean);
  if (parts.length !== 2) return;
  const session = sessionFor(targets, "我（主人自己）：" + parts[0], at);
  if (session?.stage !== "ended" || !taskConditions(session.target).remaining) return;
  const receipt = resultFor(targets, "我（主人自己）：" + parts[1], at);
  if (receipt === session.target) return receipt;
}

export function uniqueReport<T extends EventTarget>(targets: readonly T[], line: string, at: number): T | undefined {
  const pair = combinedReport(targets, line, at);
  if (pair) return pair;
  const session = sessionFor(targets, line, at);
  if (sessionClaim(ownAssertion(line))) {
    if (session?.stage !== "ended") return;
    const t = session.target;
    const plan = taskConditions(t);
    if (plan.remaining || hasFurtherWork(t.what) || /准备|组织|通知|提醒|安排|预约|筹备|报名|统计|协调|负责|打卡|签到|转发|录制|观看回放/.test(t.what)) return;
    return t;
  }
  const result = resultFor(targets, line, at);
  if (result) {
    const pending = taskConditions(result).remaining;
    if (!pending || (result.sessionEndedAt && result.sessionEndedAt < at)) return result;
    return;
  }
  const action = reportedAction(line);
  if (!action) return;
  const matches = targets.filter(t => nearEvent(t, at, 10) && !taskConditions(t).remaining && actionFits(t, action));
  if (matches.length === 1) return matches[0];
}

export function supportedParaphrase(t: EventTarget, line: string, at: number, subject: unknown, action: unknown, independentlyConfirmed = false): boolean {
  if (typeof subject !== "string" || typeof action !== "string" || subject.length < 2 || action.length < 2
    || subject.length > 16 || action.length > 16 || !t.what.includes(subject) || !ownAssertion(line).includes(action)
    || !nearEvent(t, at, 10, 180) || !simpleAttendance(t.what)) return false;
  const report = reportedAction(line);
  if (!report || !actionFits(t, subject) || !action.includes(report[0]) || !action.includes(report.at(-1)!)) return false;
  if (independentlyConfirmed && t.presenceAt && t.presenceAt <= at && at - t.presenceAt <= 90 * MIN
    && reportedAction("我（主人自己）：" + action) === report && !hasFurtherWork(report)) return true;
  const [short, long] = report.length < subject.length ? [report, subject] : [subject, report];
  if (short.length < 2 || short[0] !== long[0] || short.at(-1) !== long.at(-1) || long.length - short.length > 2) return false;
  let pos = 0;
  for (const c of long) if (c === short[pos]) pos++;
  return pos === short.length;
}
