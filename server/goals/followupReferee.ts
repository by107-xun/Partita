import { CHAT_MODEL, slotChat } from "../llm";
import type { ModelSlotId } from "../../shared/protocol";
import { chatEvidence } from "../observed/store";
import { appMdHm, appParts } from "../timezone";
import {
  parseFollowups,
  sharesConcreteTopic,
  type FollowItem,
  type Followup,
} from "./chatFollowup";
import { chatLabelOf } from "./ownDone";
import { taskConditions } from "./taskConditions";
import { checkTurnRolloverFromChat } from "./turnRollover";
import { confirmedPhotoDelivery, fileMilestoneUpdates, reviewedReceipt } from "./deliveryEvidence";
import { parseChatGroupId } from "../channels/protocol";
import { ownSentFiles } from "./sentDone";
import { effectiveOwnerAliases } from "../ownerAliases";
import { formatDivisionForPrompt } from "./taskDivision";

const SELF_PREFIX = /^我（主人自己）/;
const GROUP_SOURCE = /^(?:微信|飞书|钉钉|企微|企业微信)?群[「·]|群聊/;

const FOLLOWUP_TRIGGER = /发来文件[：:]|收到|已收|谢谢|多谢|感谢|辛苦|不用|取消|算了|别弄|别做|不考|不开|作废|不方便|不太方便|不是太方便|过不去|去不了|来不了|抽不开身|走不开|没空|没时间|时间冲突|撞时间|改天|下次再|先不了|保持线上|倾向线上|改期|改到|改为|改成|改在|换到|提前|推迟|延后|顺延|挪到|我来|我弄|我做|搞定|办完|办好|签完|签好|投完|填完|发完|交完|讲完|答辩完|展示完|演完|下台|熬过去|盖好|盖完|完成|提交|结束|截止|收齐|齐了|补上|没问题|可以了|行了|通过|批了|同意|地点|房间|教室|要求|公布|细则|选题|字数|格式|方案|汇报/;
const TIME_HINT = /明天|后天|今天|今晚|明早|上午|下午|中午|晚上|早饭|早餐|午饭|午餐|中饭|晚饭|晚餐|宵夜|夜宵|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{1,2}月\d{1,2}|\d{1,2}[:：点]|(?:十[一二]|[二两三四五六七八九十])点|一点(?:半|一刻|三刻|钟|整|前|后)|(?:半个?|[一二两三四五六七八九十\d]+个?)小时|[一二两三四五六七八九十\d]+分钟|一刻钟/;
const COLLECTION_TODO_RE = /学号|姓名|名单|收集|统计|汇总|信息|报名|接龙|分工|手机号|电话|后四位|尾号|身份证|证件|邮箱|微信号|地址|尺码|人数|单号|航班|车次|填表|填一下|报一下|发一下/;
const STRUCTURED_SUBMISSION_RE = /\d{4,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|^[^：:\n]{1,18}[：:]\s*[\u4e00-\u9fff]{2,4}[\s,，、·/-]+[\w\u4e00-\u9fff]{2,}/i;

export function isCollectionSubmission(items: readonly FollowItem[], points: readonly string[]): boolean {
  const hasCollection = items.some((it) => COLLECTION_TODO_RE.test(`${it.what} ${it.quote}`));
  if (!hasCollection) return false;
  return points.some((p) => {
    const trimmed = p.trim();
    const body = trimmed.replace(/^[^：:\n]{1,22}[：:]\s*/, "");
    return STRUCTURED_SUBMISSION_RE.test(trimmed) || /\d{4,}/.test(body);
  });
}

export interface RefereeChatFn {
  (slot: ModelSlotId, messages: { role: "system" | "user"; content: string }[], maxTokens: number): Promise<string>;
}

const defaultRefereeChat: RefereeChatFn = async (slot, messages, maxTokens) => {
  const r = await slotChat(
    slot,
    {
      model: CHAT_MODEL,
      temperature: 0,
      max_tokens: maxTokens,
      messages,
    },
    { caller: "followup_referee", priority: "background_core" },
  );
  return String(r.choices?.[0]?.message?.content ?? "");
};

export function shouldRunFollowupReferee(items: readonly FollowItem[], points: readonly string[]): boolean {
  if (!items.length || !points.length) return false;
  if (items.some(it => it.recipient)) return true;
  if (items.some(it => it.destination) && points.some(p => {
    const body = p.replace(/^[^：:]{1,30}[：:]/, "").trim();
    return body.length >= 18 || (TIME_HINT.test(body) && !/[?？]/.test(body) && /\d|[零〇一两二三四五六七八九十]点/.test(body));
  })) return true;
  if (points.some((p) => SELF_PREFIX.test(p.trim()))) return true;
  if (points.some((p) => FOLLOWUP_TRIGGER.test(p))) return true;
  if (items.some((it) => !it.hasDue || it.dayOnlyDue) && points.some((p) => TIME_HINT.test(p))) return true;
  if (isCollectionSubmission(items, points)) return true;
  if (items.some((it) => points.some((p) => sharesConcreteTopic(p, `${it.what} ${it.quote}`)))) return true;
  return false;
}

export function pickFollowupRefereeSlot(
  items: readonly FollowItem[],
  points: readonly string[],
  from: string,
): "fast_judge" | "social_todo" {
  const todoCount = items.filter((x) => x.kind === "todo").length;
  if (todoCount >= 2 || items.length >= 3) return "social_todo";
  if (items.some((x) => x.crossChat)) return "social_todo";
  if (ownSentFiles(points).length > 0) return "social_todo";
  if (points.length > 15) return "social_todo";
  if (GROUP_SOURCE.test(from.trim())) return "social_todo";
  return "fast_judge";
}

const sq = (s: string) => s.replace(/\s+/g, "");

export function buildRichFollowupContext(input: {
  points: readonly string[];
  before?: readonly string[];
  historyLines?: readonly string[];
  items: readonly FollowItem[];
}): { priorLines: string[]; batchLines: string[] } {
  const pointSet = new Set(input.points.map((p) => sq(p)));
  const priorRaw = [...(input.historyLines ?? []), ...(input.before ?? [])];
  const priorSeen = new Set<string>();
  const priorDedup: string[] = [];
  for (const ln of priorRaw) {
    const t = ln.trim();
    const k = sq(t);
    if (!t || k.length < 2 || pointSet.has(k) || priorSeen.has(k)) continue;
    priorSeen.add(k);
    priorDedup.push(t);
  }
  const priorLines = priorDedup.slice(-16);

  const pts = input.points.map((p) => p.trim()).filter(Boolean);
  if (pts.length <= 32) return { priorLines, batchLines: pts };

  const itemTexts = input.items.map((it) => `${it.what} ${it.quote}`);
  const anchors: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const ln = pts[i];
    const isHit =
      SELF_PREFIX.test(ln) ||
      /发来文件[：:]/.test(ln) ||
      FOLLOWUP_TRIGGER.test(ln) ||
      itemTexts.some((t) => sharesConcreteTopic(ln, t));
    if (isHit) anchors.push(i);
  }
  const ranges: [number, number][] = anchors.map((i) => [Math.max(0, i - 4), Math.min(pts.length - 1, i + 4)]);
  ranges.push([Math.max(0, pts.length - 10), pts.length - 1]);
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of ranges) {
    if (!merged.length || s > merged[merged.length - 1][1] + 1) merged.push([s, e]);
    else if (e > merged[merged.length - 1][1]) merged[merged.length - 1][1] = e;
  }
  const kept: [number, number][] = [];
  let count = 0;
  for (let i = merged.length - 1; i >= 0; i--) {
    const [s, e] = merged[i];
    const len = e - s + 1;
    if (kept.length > 0 && count + len > 60) break;
    kept.push([s, e]);
    count += len;
  }
  kept.reverse();
  const batchLines: string[] = [];
  let prevEnd = -1;
  for (const [s, e] of kept) {
    if (prevEnd >= 0 && s > prevEnd + 1) batchLines.push("……（省略无关闲聊）……");
    for (let i = s; i <= e; i++) batchLines.push(pts[i]);
    prevEnd = e;
  }
  return { priorLines, batchLines };
}

function loadPriorHistory(from: string, beforeCount: number, now: number): string[] {
  if (beforeCount >= 10) return [];
  const label = chatLabelOf(from);
  if (!label) return [];
  try {
    return chatEvidence(label, now - 48 * 3600_000, now + 1, 24).map((x) => x.text);
  } catch {
    return [];
  }
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
function clockBanner(now: number): string {
  const wd = WEEKDAYS[appParts(now).weekday] ?? "";
  return `${appMdHm(now)}（周${wd}）`;
}

export function buildFollowupRefereePrompt(input: {
  from: string;
  items: readonly FollowItem[];
  priorLines: readonly string[];
  batchLines: readonly string[];
  sentFiles: readonly string[];
  people?: readonly string[];
  aliases?: readonly string[];
  grounding?: string;
  now: number;
}): { system: string; user: string } {
  const group = GROUP_SOURCE.test(input.from.trim());
  const kindLabel = (k: FollowItem["kind"]) => (k === "todo" ? "待办" : k === "offerItem" ? "待确认清单" : "帮办提议");
  const candBlock = input.items
    .map((x) => {
      const tags = [
        kindLabel(x.kind),
        x.timeOnly ? "仅时间相邻，待核对" : x.crossChat ? "跨来源" : "同会话",
        x.dueAt ? (x.dayOnlyDue ? `原定 ${appMdHm(Date.parse(x.dueAt)).split(" ")[0]}（未定具体几点）` : `原定 ${appMdHm(Date.parse(x.dueAt))}`) : x.hasDue ? "有时间" : "未定时间",
        taskConditions(x).remote ? "线上，不需要地理到场" : "",
        x.sessionEndedAt ? "已参加，另核后续交付" : "",
        x.presenceAt ? "有本人到场或持续在场线索，只作佐证" : "",
        x.createdAt ? `记于 ${appMdHm(x.createdAt)}` : "",
      ].filter(Boolean).join("｜");
      const lines = [`[${x.ref}] ${x.what}（${tags}）`];
      if (x.requesters?.length) lines.push(`    原托办人/对象：${x.requesters.join("、")}`);
      const divStr = x.division ? formatDivisionForPrompt(x.division) : "";
      if (divStr) lines.push(`    已知分工归属：${divStr}（严禁未经主人同意接受将他人分工或他人时间改派给主人）`);
      if (x.quote) lines.push(`    原话：${x.quote.replace(/\s+/g, " ").slice(0, 160)}`);
      if (x.clue) lines.push(`    线索：${x.clue.replace(/\s+/g, " ").slice(0, 140)}`);
      return lines.join("\n");
    })
    .join("\n");

  const system = `你是严谨的「待办消账与进度裁判」。你只做这一件事：结合【此前上下文】和【本批新消息】，逐条核对候选清单里哪一条确实已经【办完 done / 取消 cancelled / 定了时间或明确改期 time / 补了具体内容 detail${group ? " / 被群友接走了 taken" : ""}】。

严格判定铁律（宁可漏判，绝不误关未做完的活）：
1. 【必须有本批新消息原话为证】：quote 必须一字不改照抄【本批新消息】里的原话（不能拿【此前上下文】里的旧话当新凭据）。
2. 【同类兄弟待办严禁株连 & 不同人的同类差事严禁串账】：
   · 同一个对象或同一个项目下常挂着多条相似任务（例如「数据汇总表」vs「回归模型分析结果」vs「行业报告检索」）。如果主人只交了其中一份文件或只完成了其中一项，只标对得上的那一条 done，必须在 why 里写清为什么排除其他兄弟项，绝不顺手把另一项也标 done。
   · 不同人各自托办的同类差事（如候选待办的原托办人是甲，而当前私聊对象乙在【此前上下文】里另托办了乙自己的同类物件，如「帮我把桌子上报销单送了吧 / 帮我取一下快递」）：主人在乙的私聊里说短回执（「交完了」「送完了」「拿到了」）只结算乙自己的那一件，绝不能拿去把甲的跨来源待办标成 done！除非主人亲口明确点出甲或甲那件事独有的经办细节。
3. 【文件交付规矩】：
   · 交付物可以是图片、文件、链接、语音或任意其他形式。先看请求、收件对象、主人实际发出的内容及后续回应。跨批次交付逐项核对，列在之前的证据只能佐证本批新增事实。图片占位符不能证明图像内容。
   · 任务有多个阶段时，若只完成其中一段必须用 detail 写出所有未完事项（保留项目、对象与时间），严禁 done。线索中已证实的群昵称与私聊身份可用于核对收件方。
   · 主人发了具体交付文件 + 伴随明确交付说明（如「这里是某某的表格/文档，有遗漏我再改」「整理好了麻烦查收」），且交付物明确对应其中一条 → 只标该条 done；
   · 孤立发了一个裸文件且没有任何前置交付闭环证据，或明说「草稿 / 先看个大概 / 还没做完」→ 不标 done（留给系统另行轻问）；
   · 例外（强组合闭环）：若【此前上下文】明确约定「收集成员信息/材料整理进某文档并发群里」+ 所需信息已收到 + 【跨渠道情境锚点】显示主人刚在本地编辑同名文档且本批刚往同会话发出对应成品文件，可视为筹备动作已完成（若整条待办仅此一项则标 done；若还含远期节点则用 detail 剥离已完成的筹备半截）。
   · 对仅时间相邻或跨来源口语改写，逐字摘出标题中的核心动作 subject 和本批主人原句中的对应动作 action，解释两者为何是同一件事。仅当到场线索与主人已完成的具体动作确实属于同一场活动、没有遗漏步骤时填写 sameEvent:true、complete:true。保留 quote 的说话人和完整原句。到达、旁人照片、时间接近、别人的完成情况均不能证明本人已经完成。
   · 分清参加活动、发出文件、对方验收、提交成功等不同条件。线上任务无需地理定位。入会、收到链接或群里宣布散会均不代表本人参加完毕。若会后还要交付，不可只凭出席结项。
4. 【这些明确算 done】：
   · 主人明确说做完/交了/发你了/签好了/签了/考完了/投完了/盖好了/买好了；
   · 跨聊天里主人明确说「给/帮某人干完活就回了 / 办完了 / 弄好了」且该人名下只有这一条近期未结事项；
   · 对方回复「收到 / 谢谢 / 已经盖好了 / 不用再弄了」（无修改或补交要求）；
   · 小组分工交接结项：当待办明确是主人在小组任务中负责的【特定部分】（如 Part3 / 第三部分 / 某模块），主人已在同群发出该部分文件（哪怕文件名带「初稿」，只要对方未提修改意见），且负责下游环节的群友回复了「收到 / 收到收到 / 谢谢 / 辛苦了」并接手后续整合/汇总/排版/提交（如「收到收到 我明天下午前整合好发在群里哦」），这说明主人负责的部分已交付完毕 → 标 **done**！绝不能把群友的下游工作（「待整合格式」）或群友自己的截止时间（「明天下午前」）当成 detail/time 套回给主人；
   · 要求报送具体信息（姓名学号/手机号/邮箱）时，主人已直接把该信息发出且无异议；
   · 要求查/问/确认某事，主人已给出明确结论或已问到结果；
   · 群聊协同的「到达后发定位/发位置/发房间号」类提醒（如原话针对「你们」到了发个定位）：本批同行群友或主人已发出具体位置/门口照片/楼层/房间号，且原提问人回复确认（如「ok / 收到 / 马上来」）或主人补发了房间号，即算 done；
   · 明确的下游因果事实反证前置短时待办已完成或线下活动已散场（例如原待办是「到达后发定位给某人」或刚进行的线下排练/聚会，新消息里原提问人已到场后离开并托主人帮忙拿落在现场桌上的物品，且主人回应已拿/正在回程，无同类歧义），前置待办与已散场的线下活动可标 done（但绝不把「只签到/只发草稿」误判为汇报、答辩或考试完成）。
5. 【这些明确算 cancelled】：
   · 主办方/对方宣布取消、停办、不用做了；
   · 主人明确拒绝或礼貌婉拒对方邀约/安排（如「过去不是太方便 / 距离太远过不去 / 抽不开身 / 时间冲突 / 这次先不了 / 改天再约 / 后续倾向保持线上合作」等，哪怕说得客气、或最后客套补一句「以后近一点再看时间过去」），无论该事项在「待办」还是「待确认清单」里都标 cancelled；
   · ★ 严防跨聊与他人私事误判 cancelled：标注为「跨来源」的待办（原记于别的群或别的私聊），对方在无关私聊里说【他自己组内/他公司/他老板/他那边的汇报、开会、活动取消了】，绝不是取消主人的待办！跨来源待办仅当主人本人明确说明自己的这件事取消了（有多条同类待办时须区分是哪一条）、或原发布人直接通知取消、或手机上传正式取消通知时，才能标 cancelled；
   · ★ 群聊里某群友说「我明天去不了 / 我请假 / 我撞时间了」，只是他个人缺席，绝不能把主人的待办标 cancelled；疑问句（「取消了吗？」）、否定句（「没取消」）、假设句（「要是取消就好了」）以及单纯延期/改期且仍要办的，均不算 cancelled。
6. 【这些绝不算 done】：
   · 只是「好的 / 嗯 / OK / 知道了」、还在商量、将来/条件句（「一会去」「明天交」「先给某人干完活再走」「等我做完」）、否定/疑问句（「还没签」「考完了吗」）；
   · 刚应约、刚出发或刚开局的短词（「来」「来了」「上号」「开吧」「出发了」「在路上」「我桌宠叫我了」）绝不算 done；若同一批积压消息里前面有开局词、后面有明确的打完/结束复盘原话，判 done 时 quote 必须照抄后面的结束或复盘原句，严禁摘抄前面的「来 / 上号 / 出发了」；
   · ${group ? "群聊里别的群友报他自己「签完了/已投」不算主人办完；未来活动报名回「1」不算办完；只有主人自己说的、点名对主人说的、或全员收齐结束才算 done。公共活被别人明确接走（「我来吧」「我弄好了」）才写 taken。" : "私聊里不算 taken。"}
7. 【time / detail（含复合待办剥离与事后补全）】：
   · 原本标有「未定具体几点」或「未定时间」的待办（含只写了上午/下午/晚上等粗时段的待办），若本批新消息补充了餐次/具体钟点或相对时长（如「晚饭吃」「五点后再说」「下午三点」「稍后半个小时左右」「半小时后再过去」「过20分钟去」），也应标 state="time"，when 照抄原话时间（如「晚饭」「五点」「稍后半个小时左右」「半小时后」）；
   · 已有具体钟点的待办只采纳明确改期（跳过试探「改到四点行吗」）；延期但仍要办不算 cancelled；若明确用新安排替代已有安排，time 条目另填 confirmedChange:true、subject:新消息和任务标题共同出现的连续主题原词、replacement:明确替代原安排的连续原句（含新时间）。只是询问、建议、转述旧时间、无关时间都不填；
   · ★ 四维一致性核对防误改（提出人/安排方、时间段、地点、工作内容）：仅当四维指向同一件事（或旧条目某维度留白而新消息在补全、或原文明确说「改期/改到/替换原安排」）时才用 time/detail 更新旧待办；只要任意已明确维度不同——例如旧待办已明确写明提出人或具体时段（如「下午14-16点（某某安排）」），而新消息来自另一安排方、落在同日另一不重叠时段（如「上午9-11点」）或工作内容不同且未说改期——这属于两件独立的事或需要主人另行确认的冲突，绝不能用 state="time" 静默覆盖旧待办！
   · 若待办属于信息收集/统计类，群友/对方陆续发来姓名、编号/学号/手机尾号等信息时，用 detail 持续更新已收集进度；
   · 若一条复合待办包含「近期筹备/收集 + 远期定点事项」，且筹备部分已明显完成（人选已定/材料收齐并发出成品文档），用 detail **直接删掉已完成的筹备半截**，**what 必填剥离后的精简新标题（≤28字，不要保留已完成的前半句，如原「某组：收集学号发汇总表并准备下周五汇报」→ 直接改写为「某组：准备下周五汇报」）**；
   · 若待办本身较笼统（如「整理会议材料 / 准备作业」），而本批新消息补充了具体的地点/房间号、要交的文档/清单内容、交付对象或具体课程/项目名，用 detail 补清内容，**what 必填补全后的精简新标题（≤28字，保留新增地点/房间号与核心交付物，只用原待办与本批新消息中真实出现的词）**；
   · ★ 严禁把他人分工改派或混入主人待办：若某环节/部分已明确归他人负责（如已知分工归属标明「他人负责：格式整合/摘要/Part1/Part2」，或群友以第一人称说「我明天下午前整合好」「我来做格式整理」），除非群里明确重新分工给主人【且】主人亲口回复同意接受，否则绝不能通过 detail / time 把他人环节或他人时间写进主人待办！若挂着某条待办本身就误记了他人分工、且群友本批明确澄清/认领归对方负责而主人未接手，可标 taken。

只输出合法 JSON（无多余文字）：
{"followups":[{"ref":编号,"state":"done|cancelled|time|detail${group ? "|taken" : ""}","what":"<state为detail时必填完整新标题且不能为空，其余留空>","when":"<仅time时照抄原话时间，否则空>","quote":"<本批新消息完整原行照抄，保留说话人前缀>","subject":"<待办动作原词>","action":"<完成动作原句，含完成语气>","why":"<一句话说明依据及为何排除其他同类项>"}]}
仅当已核实原群发布人与当前收件人身份、对方本批明确确认主人实际交付、全部义务已满足，可以另附顶层 "receipt":{"ref":编号,"sent":"主人交付原文整行含前缀","ack":"对方确认原文整行含前缀","requirement":"任务中交付要求原文","complete":true,"recipientConfirmed":true}。泛泛客套、与交付无关的答谢、收件对象另有其人或另有未完步骤时不填。
都没有变化时输出：{"followups":[]}`;

  const sections: string[] = [
    `当前时间：${clockBanner(input.now)}`,
    `消息来源：${input.from}`,
  ];
  const validAliases = [...new Set((input.aliases ?? []).map((a) => a.trim()).filter((a) => a.length >= 2))];
  if (validAliases.length) sections.push(`主人姓名与微信群昵称：${validAliases.join("、")}`);
  if (input.people?.length) sections.push(`相关人物：\n${input.people.join("\n")}`);
  if (input.grounding?.trim()) sections.push(input.grounding.trim());
  sections.push(`【候选未结事项（共 ${input.items.length} 条）】\n${candBlock}`);
  if (input.sentFiles.length) sections.push(`【本批主人发出的文件】\n${input.sentFiles.map((f) => `- ${f}`).join("\n")}`);
  if (input.priorLines.length) sections.push(`【此前上下文（仅用于理解指代、前因后果与任务区别，不可直接作为新凭据）】\n${input.priorLines.join("\n")}`);
  sections.push(`【本批新消息（quote 必须从这里照抄）】\n${input.batchLines.join("\n")}`);

  return { system, user: sections.join("\n\n") };
}

export async function runFollowupReferee(input: {
  from: string;
  points: readonly string[];
  pointTimes?: readonly number[];
  before?: readonly string[];
  people?: readonly string[];
  grounding?: string;
  items: readonly FollowItem[];
  saidAt: number;
  now?: number;
  historyLines?: readonly string[];
  aliases?: readonly string[];
  groupId?: string;
  chat?: RefereeChatFn;
}): Promise<{ followups: Followup[]; slot: ModelSlotId | "skipped" | "fallback_only"; raw: string }> {
  const now = input.now ?? Date.now();
  if (!input.items.length || !input.points.length) {
    return { followups: [], slot: "skipped", raw: "" };
  }
  if (!shouldRunFollowupReferee(input.items, input.points)) {
    return { followups: [], slot: "skipped", raw: "" };
  }

  const resolvedAliases = input.aliases ?? (await effectiveOwnerAliases().catch(() => []));
  const aliasObjs = resolvedAliases.map((alias) => ({ alias }));
  const historyLines = input.historyLines ?? loadPriorHistory(input.from, input.before?.length ?? 0, now);
  const { priorLines, batchLines } = buildRichFollowupContext({
    points: input.points,
    before: input.before,
    historyLines,
    items: input.items,
  });
  const sentFiles = ownSentFiles(input.points);
  const prompt = buildFollowupRefereePrompt({
    from: input.from,
    items: input.items,
    priorLines,
    batchLines,
    sentFiles,
    people: input.people,
    aliases: resolvedAliases,
    grounding: input.grounding,
    now,
  });

  const preferredSlot = pickFollowupRefereeSlot(input.items, input.points, input.from);
  const chatFn = input.chat ?? defaultRefereeChat;
  let usedSlot: ModelSlotId | "fallback_only" = preferredSlot;
  let raw = "";
  try {
    raw = await chatFn(
      preferredSlot,
      [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      550,
    );
    if (preferredSlot === "fast_judge" && (!raw.includes("{") || !raw.includes("followups"))) {
      usedSlot = "social_todo";
      raw = await chatFn(
        "social_todo",
        [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        550,
      );
    }
  } catch (e) {
    if (preferredSlot === "fast_judge") {
      try {
        usedSlot = "social_todo";
        raw = await chatFn(
          "social_todo",
          [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
          550,
        );
      } catch (e2) {
        usedSlot = "fallback_only";
        console.warn("[消账裁判] 模型调用失败，退回代码兜底：", e2 instanceof Error ? e2.message : e2);
      }
    } else {
      usedSlot = "fallback_only";
      console.warn("[消账裁判] 模型调用失败，退回代码兜底：", e instanceof Error ? e.message : e);
    }
  }

  const beforeForParse = input.before?.length ? input.before : priorLines.slice(-16);
  const peer = parseChatGroupId(input.groupId ?? "");
  const checked = input.items.filter(it => it.kind === "todo" && (it.recipient || it.destination));
  const proofs: Followup[] = [];
  if (checked.length && (peer?.platform === "wechat" || input.historyLines)) {
    const at = input.pointTimes?.[0] ?? input.saidAt;
    const prior = input.historyLines?.map(text => ({ text, atMs: at - 1 })) ??
      chatEvidence(chatLabelOf(input.from), at - 24 * 3600_000, at, 60, peer?.conversationId);
    const eligible = checked.filter(t => (t.createdAt ?? 0) <= at);
    const imageItems = eligible.filter(t => t.recipient);
    const imageStart = Math.max(at - 30 * 60_000, ...imageItems.map(t => t.createdAt ?? 0));
    const recent = prior.filter(p => p.atMs >= imageStart).map(p => p.text);
    const imageProof = confirmedPhotoDelivery(imageItems, input.points, recent)
      ?? reviewedReceipt(raw, imageItems, input.points, recent);
    if (imageProof) proofs.push(imageProof);
    proofs.push(...fileMilestoneUpdates(eligible, input.points, prior));
  }
  const followups = parseFollowups(
    raw || '{"followups":[]}',
    input.points,
    input.items,
    input.saidAt,
    now,
    input.from,
    beforeForParse,
    input.pointTimes,
    aliasObjs,
  );
  for (const proof of proofs) {
    if (proof.state === "done" && taskConditions(proof.item).remaining) continue;
    const existing = followups.findIndex(f => f.item.ref === proof.item.ref);
    if (existing < 0) followups.push(proof);
    else if (followups[existing].state === "done" || followups[existing].state === "detail") followups[existing] = proof;
  }
  if (followups.length) {
    console.log(`[消账裁判] ${input.from}（${usedSlot}｜候选 ${input.items.length} 条｜前文 ${priorLines.length} 句）→ 确认 ${followups.length} 项更新`);
  }
  try {
    const rolled = checkTurnRolloverFromChat([...beforeForParse, ...input.points], now);
    if (rolled.length) {
      console.log(`[轮转顺延] ${input.from}：自动顺延 ${rolled.length} 条未轮到汇报`);
    }
  } catch {  }
  return { followups, slot: usedSlot, raw };
}

export interface FileDisambigCandidate {
  id: number;
  what: string;
  dueAt?: string;
  originNote?: string;
}

export function buildFileDisambigPrompt(input: {
  from: string;
  files: readonly string[];
  candidates: readonly FileDisambigCandidate[];
  priorLines: readonly string[];
  batchLines: readonly string[];
  now: number;
}): { system: string; user: string } {
  const cands = input.candidates
    .map((c) => {
      const due = c.dueAt ? `（原定 ${appMdHm(Date.parse(c.dueAt))}）` : "";
      const note = c.originNote ? `\n    原委：${c.originNote.replace(/\s+/g, " ").slice(0, 140)}` : "";
      return `- id=${c.id}：${c.what}${due}${note}`;
    })
    .join("\n");

  const system = `你是严谨的「交付文件归属裁判」。主人刚刚在聊天里发出了文件，请结合完整上下文判断每个文件最可能对应下面哪一条待办的交付物。
硬规则：
1. 必须比对【具体交付物类型/分析方法】，绝不能只看共享的项目名或对象名就强行匹配（例如文件是「数据汇总表」，而待办要的是「回归模型分析结果」或「行业报告检索」→ 这不是同一份交付物，必须返回 todoId: null）。
2. 每个文件最多匹配 1 条待办；如果是草稿、参考素材、或与候选待办交付物明显不符，一律返回 todoId: null。
3. 拿不准宁可返回 null，绝不误挂到错的待办上。
只输出合法 JSON：{"matches":[{"file":"原文件名","todoId":数字或null,"reason":"一句话说明"}]}`;

  const sections = [
    `当前时间：${clockBanner(input.now)}｜来源：${input.from}`,
    `【本批主人发出的待判定文件】\n${input.files.map((f) => `- ${f}`).join("\n")}`,
    `【未结候选待办】\n${cands}`,
  ];
  if (input.priorLines.length) sections.push(`【此前上下文】\n${input.priorLines.join("\n")}`);
  if (input.batchLines.length) sections.push(`【本批消息】\n${input.batchLines.join("\n")}`);
  return { system, user: sections.join("\n\n") };
}

export function parseFileDisambigResult(
  raw: string,
  files: readonly string[],
  candidates: readonly { id: number }[],
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  let j: { matches?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { matches?: unknown }; }
  catch { return out; }
  if (!Array.isArray(j.matches)) return out;
  const validFiles = new Map(files.map((f) => [f.toLowerCase(), f]));
  const validIds = new Set(candidates.map((c) => c.id));
  for (const m of j.matches) {
    if (!m || typeof m !== "object") continue;
    const o = m as { file?: unknown; todoId?: unknown };
    const fKey = String(o.file ?? "").trim().toLowerCase();
    if (!fKey || !validFiles.has(fKey)) continue;
    if (o.todoId === null || o.todoId === undefined || o.todoId === "") {
      out.set(fKey, null);
      continue;
    }
    const id = Number(o.todoId);
    if (Number.isInteger(id) && validIds.has(id)) out.set(fKey, id);
  }
  return out;
}

export async function disambiguateSentFiles(input: {
  from: string;
  files: readonly string[];
  candidates: readonly FileDisambigCandidate[];
  points: readonly string[];
  before?: readonly string[];
  now?: number;
  historyLines?: readonly string[];
  chat?: RefereeChatFn;
}): Promise<Map<string, number | null>> {
  const now = input.now ?? Date.now();
  if (!input.files.length || input.candidates.length < 2) return new Map();
  const historyLines = input.historyLines ?? loadPriorHistory(input.from, input.before?.length ?? 0, now);
  const { priorLines, batchLines } = buildRichFollowupContext({
    points: input.points,
    before: input.before,
    historyLines,
    items: input.candidates.map((c, idx) => ({
      ref: idx + 1,
      kind: "todo" as const,
      id: c.id,
      what: c.what,
      quote: c.originNote ?? "",
      hasDue: !!c.dueAt,
      dueAt: c.dueAt,
    })),
  });
  const prompt = buildFileDisambigPrompt({
    from: input.from,
    files: input.files,
    candidates: input.candidates,
    priorLines: priorLines.slice(-12),
    batchLines: batchLines.slice(-20),
    now,
  });
  try {
    const raw = await (input.chat ?? defaultRefereeChat)(
      "social_todo",
      [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      300,
    );
    return parseFileDisambigResult(raw, input.files, input.candidates);
  } catch (e) {
    console.warn("[交付归属裁判] 调用失败，退回代码规则：", e instanceof Error ? e.message : e);
    return new Map();
  }
}
