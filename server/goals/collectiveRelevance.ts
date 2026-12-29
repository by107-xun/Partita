import type { TimetableEntry } from "../schedule/logic";
import { isGroupChatSource, parseChatSource } from "../channels/protocol";
import { unclaimedInvitation } from "./ownLine";

export type GroupCollectiveTier =
  | "course_timetable"
  | "org_work_class"
  | "community_promo_hobby"
  | "neutral";

/** 绝对的粉丝/福利/二手/推广/物管大群（绝不会是课程群） */
export const HARD_PROMO_OR_FAN_GROUP_RE =
  /(?:粉丝|福利|优惠|秒杀|拼单|代购|特惠|主播|水友|直播|会员群|拼车|二手|闲置|家教群|招聘|茶话会|特价|团购|外卖|返利|拼团|羊毛|吃喝玩乐|出行|逛逛|物管|物业|业主|住户|租房|相亲|车友|吃瓜)/i;

/** 兴趣社区/二次元/贴吧/游戏大群（群内 @全体成员 默认不是主人待办） */
export const COMMUNITY_OR_PROMO_GROUP_RE =
  /(?:粉丝|福利|优惠|秒杀|拼单|代购|特惠|主播|水友|直播|会员群|拼车|二手|闲置|家教群|招聘|茶话会|特价|团购|外卖|返利|拼团|羊毛|吃喝玩乐|出行|逛逛|交流\d+群|研究中心|高层组织|贩卖|二次元|炼丹|贴吧|吧\/|物管|物业|业主|住户|租房|相亲|车友|游戏群|开黑群|吃瓜)/i;

/** 明确的课程/班级/课题/小组/部门/工作群（群内全员硬通知默认适用主人） */
export const ORG_WORK_CLASS_GROUP_RE =
  /(?:小组|作业|组长|课题|项目|调研|答辩|汇报|实训|课程|教学|班$|班级|专硕|研[一二三]|博士|大[一二三四]|\d{2}级小?群|骨干|学生会|团委|实验室|实验组|助理|导员|辅导员|教务|部门|工作群|通知群|团队|学委|班委|组会|实务|评估|政策|统计|英语|写作|实验课|ppt)/i;

export const COLLECTIVE_ADDRESS_RE =
  /@(?:所有人|全体成员|全体|all\b)|\[有全体消息\]|各位(?:同学|同事|老师|伙伴|成员|组员)|全体(?:同学|成员|人员|师生|研[一二三]|博士)|全班|全员|请大家|麻烦大家|大家(?:记得|务必|均|都需|都要|必须|统一|按时|准时|请|携带|带好|带齐|发到|发在|发群|提交|上交|领取|填写|核对|注意)|同学们/i;

/** 明确的课前/会前/工作全员硬行动（携带物品、随堂/当堂作业或测试、结课考核、提交、到场、分工、调课、报备等） */
export const MANDATORY_COLLECTIVE_ACTION_RE =
  /(?:携带(?:电脑|笔记本|证件|校园卡|身份证|准考证|纸质|材料|实验服|文具)|(?:请|记得|务必|均|都|统一|自带|自备).{0,8}(?:带|携带)(?:好|齐)?(?:电脑|笔记本|证件|校园卡|身份证|准考证|纸质|材料|实验服|计算器|文具|笔|本子)|(?:随堂|当堂)(?:作业|测|测试|测验|考核|考)|结课(?:考|考试|测试|测验|考核|答辩|汇报)|课程考核|综述撰写|手写作业|按时上课|准时上课|按时到场|准时到场|按时参加|准时参加|按时出席|准时出席|调课|补课|换教室|改到.{0,8}教室|领取(?:一下)?分工|抽签分组|分组名单|提交(?:作业|报告|材料|论文|表格|PPT)|上交|交作业|交一下|发到?群里?|发在群里?|群里发|填写|填表|核对(?:一下)?(?:信息|名单|学号|成绩)|汇总|上报|签到|打卡|点名|考勤|放假通知|离校|返校|报备|购票|买票|开会|组会|例会|答辩|汇报|小测|测验|期中|期末|考试|笔试|机试)/i;

/** 广告/求关注/抢票/福利抽奖/二手交易 */
const COLLECTIVE_PROMO_AD_RE =
  /(?:领券|下单|折扣|开播|直播间|秒杀|抽奖|满减|包邮|拼团|立减|抢购|福利|进店|优惠券|限量|免单|砍价|团购价|报价|家教|接彩印|出.{1,10}(?:知识点|教材|二手)|点点关注|求关注|帮(?:忙)?点.?关注|分享.{0,10}(?:资讯|动态|就业指导)|大麦开抢|音乐会.{0,12}开抢|演唱会.{0,12}(?:开抢|报销名额)|抽取规则|戳帖|买一送一|拼单)/i;

/** 节日/生日/纯祝福寒暄 */
const COLLECTIVE_GREETING_RE =
  /(?:圣诞节?快乐|新年快乐|元旦快乐|春节快乐|中秋快乐|端午安康|国庆快乐|生日快乐|今天是我们.{0,14}生日|祝大家.{0,10}(?:快乐|开心|顺心|安康|愉快)|早安各位|晚安各位)/;

/** 物业/宿舍/日常长期卫生礼仪安全守则（无具体场次/截止/交付动作） */
const STANDING_ETIQUETTE_OR_PROPERTY_RE =
  /(?:温馨提示.{0,40}(?:卫生纸|垃圾桶|马桶|下水道|垃圾分类|随手关门|随手关灯|请勿高空抛物|禁止吸烟|切勿在楼道|电瓶车|电动车|节约用水|节约用电|保持安静|保持整洁)|(?:请勿|不要|切勿|严禁).{0,10}(?:冲入马桶|丢入下水道|高空抛物|乱丢垃圾|楼道充电|在宿舍吸烟|使用违规电器)|(?:将卫生纸投入垃圾桶|爱护公共环境|文明居住|安全用电提示))/;

/** 无具体截止/会议/作业/携带要求的纯闲聊/打趣/玩梗/拉游戏内战 */
const CASUAL_GAME_OR_BANTER_PING_RE =
  /(?:打不打(?:内战|排位|匹配|自定义|瓦|游戏)|开不开黑|来不来(?:一把|五排|内战)|(?:你们|大家)快骂[他她它]|我家猫|笑死|哈哈+|整活|吃瓜|水群)/;

const HARD_EVENT_OR_DELIVERABLE_ANCHOR_RE =
  /(?:截止|ddl|提交|上交|交作业|随堂|当堂|结课|携带|带电脑|填表|报名表|核对|报备|开会|上课|考试|答辩|汇报|签到|点名|体检|停水|停电|断网|检修|缴费|发放到账|领取)/i;

/** 从「微信群「xxx」」「QQ群「xxx」」或纯群名提取干净群名 */
export function extractGroupLabel(from: string): string {
  const s = String(from || "").trim();
  if (!s) return "";
  const parsed = parseChatSource(s);
  if (parsed?.label) return parsed.label.trim();
  const quoted = /[「『]([^」』]+)[」』]/.exec(s)?.[1];
  if (quoted) return quoted.trim();
  return s.replace(/^(?:微信|QQ|飞书|钉钉|企微|企业微信)(?:群聊?|·)[·：:\s]*/i, "").trim();
}

export function normCourseGroupToken(s: string): string {
  let out = String(s || "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/[\s\-—_·:：,，。！？!?/\\]+/g, "")
    .toLowerCase()
    .trim();
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/(?:第?[一二三四五六七八九十\d]+(?:班|小组|组)|小组作业|组长群|课程群|通知群|作业群|答疑群|交流群|讨论群|小组|群|ppt)$/i, "")
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

export function matchesCourseName(groupName: string, courseNames: readonly string[]): boolean {
  const raw = extractGroupLabel(groupName);
  if (!raw || HARD_PROMO_OR_FAN_GROUP_RE.test(raw)) return false;
  const g = normCourseGroupToken(raw);
  if (g.length < 3) return false;
  for (const rawCourse of courseNames) {
    const c = normCourseGroupToken(rawCourse);
    if (c.length < 3) continue;
    if (c.includes(g) || g.includes(c)) return true;
    if (g.length >= 4 && c.startsWith(g.slice(0, 4))) return true;
  }
  return false;
}

export function findMatchingTimetableCourse(
  from: string,
  entries: readonly TimetableEntry[],
): TimetableEntry | null {
  if (!from || !entries.length) return null;
  const raw = extractGroupLabel(from);
  if (!raw || HARD_PROMO_OR_FAN_GROUP_RE.test(raw)) return null;
  const g = normCourseGroupToken(raw);
  if (g.length < 3) return null;

  let best: { entry: TimetableEntry; score: number } | null = null;
  for (const e of entries) {
    const c = normCourseGroupToken(e.course);
    if (c.length < 3) continue;
    let score = 0;
    if (c === g) score = 100;
    else if (c.includes(g) || g.includes(c)) score = 80 - Math.abs(c.length - g.length);
    else if (g.length >= 4 && c.startsWith(g.slice(0, 4))) score = 60;
    if (score > 0 && (!best || score > best.score)) {
      best = { entry: e, score };
    }
  }
  return best?.entry ?? null;
}

/**
 * 从手机截图/转发文本的顶部标题行（如「页面标题：某课程(81)」「某课程(81)」「某课程1班」）中识别所属在修课程。
 * 仅检查前 5 条非空短标题行，排除带说话人冒号的正文消息，避免闲聊误挂。
 */
export function findTimetableCourseInLines(
  lines: readonly string[],
  entries: readonly TimetableEntry[],
): TimetableEntry | null {
  if (!lines.length || !entries.length) return null;
  let checked = 0;
  for (const rawLine of lines) {
    const line = String(rawLine || "").trim();
    if (!line) continue;
    checked++;
    if (checked > 5) break;
    const nav = /^页面标题[：:]\s*(.+)$/.exec(line);
    const candidate = (nav ? nav[1] : line).trim();
    if (!candidate || candidate.length > 32) continue;
    const isGroupHeader = /[（(]\d{2,4}[）)]$/.test(candidate);
    if (!nav && !isGroupHeader && /[：:。！？!?，,]/.test(candidate)) continue;
    const hit = findMatchingTimetableCourse(candidate, entries);
    if (hit) return hit;
  }
  return null;
}

export function classifyGroupTier(
  from: string,
  courseNames: readonly string[] = [],
): GroupCollectiveTier {
  const raw = extractGroupLabel(from);
  if (!raw) return "neutral";
  if (HARD_PROMO_OR_FAN_GROUP_RE.test(raw)) return "community_promo_hobby";
  if (courseNames.length && matchesCourseName(raw, courseNames)) return "course_timetable";
  if (COMMUNITY_OR_PROMO_GROUP_RE.test(raw)) return "community_promo_hobby";
  if (ORG_WORK_CLASS_GROUP_RE.test(raw)) return "org_work_class";
  return "neutral";
}

function stripSpeakerAndMention(text: string): string {
  return String(text || "")
    .replace(/^\[有全体消息\]\s*/g, "")
    .replace(/^[^：:\n]{1,36}[：:]\s*/, "")
    .replace(/@(?:所有人|全体成员|全体|all\b)\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 判断一条面向全体的群消息是否属于低价值噪音（广告/求关注/抢票/祝福/日常物业卫生守则/空 @所有人/非工作群闲聊玩梗）。
 * 返回空字符串表示不是噪音；返回非空字符串为拦截原因。
 */
export function isLowValueCollectiveNoise(
  from: string,
  quote: string,
  courseNames: readonly string[] = [],
): string {
  const raw = String(quote || "").trim();
  if (!raw) return "";
  const tier = classifyGroupTier(from, courseNames);
  const body = stripSpeakerAndMention(raw);

  // 1. 仅 @所有人 / @全体成员 而无正文
  if (/@(?:所有人|全体成员|全体)/i.test(raw) && body.replace(/[\s，。！？,.!?~～🌹🎉❤️🔥]+/g, "").length < 3) {
    return "仅 @所有人 寒暄/空提醒，无具体待办内容";
  }

  // 2. 明显广告/促销/求关注/抢票抽奖
  if (COLLECTIVE_PROMO_AD_RE.test(raw) && !MANDATORY_COLLECTIVE_ACTION_RE.test(raw)) {
    return "群内广告/推广/求关注/抢票类全体消息，非主人待办";
  }

  // 3. 节日/生日纯祝福
  if (COLLECTIVE_GREETING_RE.test(body) && !HARD_EVENT_OR_DELIVERABLE_ANCHOR_RE.test(body)) {
    return "群内节日/生日祝福类全体消息，无待办动作";
  }

  // 4. 物业/宿舍日常卫生礼仪守则（无停水停电/缴费/截止等一次性硬事项）
  if (STANDING_ETIQUETTE_OR_PROPERTY_RE.test(raw) && !HARD_EVENT_OR_DELIVERABLE_ANCHOR_RE.test(body)) {
    return "长期卫生/礼仪/物业常识提示，只留见闻不建待办";
  }

  // 5. 社区/粉丝/兴趣/二手/物管大群里的 @全体成员：除非有明确停水停电/缴费等刚性事件，一律不建待办
  if (tier === "community_promo_hobby") {
    if (!/(?:停水|停电|断网|缴费|水电费|物业费|消杀|门禁|核酸|体检|核酸检测)/.test(body)) {
      return "兴趣/粉丝/二手/社区大群的全体通知，默认不归为主人待办";
    }
  }

  // 6. 非课程/非工作群里的纯玩梗/喊打内战
  if ((tier === "neutral" || tier === "community_promo_hobby") && CASUAL_GAME_OR_BANTER_PING_RE.test(raw) && !MANDATORY_COLLECTIVE_ACTION_RE.test(raw)) {
    return "休闲群内未应下的玩梗/约游戏全体喊话，非主人待办";
  }

  return "";
}

/**
 * 判断一条群消息是否属于明确的“全员硬行动/课前会前必备准备”（含 @所有人/各位同学/大家 + 携带物品/随堂作业/提交/按时到场/调课/分工等）。
 */
export function isMandatoryCollectiveAction(
  quote: string,
  from = "",
  courseNames: readonly string[] = [],
): boolean {
  const raw = String(quote || "").trim();
  if (!raw) return false;
  if (unclaimedInvitation(raw)) return false;
  if (isLowValueCollectiveNoise(from, raw, courseNames)) return false;
  if (!COLLECTIVE_ADDRESS_RE.test(raw)) return false;
  return MANDATORY_COLLECTIVE_ACTION_RE.test(raw);
}

/**
 * 为 todoWorth / prompt 生成一句简明可读的群归属背景提示。
 */
export function describeGroupMembershipContext(
  from: string,
  timetableEntries: readonly TimetableEntry[] = [],
  sampleLines?: readonly string[],
): string {
  if (!from) return "";
  const isGroup = isGroupChatSource(from);
  const isPhoneShot = !isGroup && /手机(?:截图|相册分享|拍的照片)/.test(from);
  if (!isGroup && !isPhoneShot) return "";
  const matched = isGroup
    ? findMatchingTimetableCourse(from, timetableEntries)
    : (sampleLines?.length ? findTimetableCourseInLines(sampleLines, timetableEntries) : null);
  if (matched) {
    const dow = ["日", "一", "二", "三", "四", "五", "六"][matched.weekday % 7] ?? "";
    const span = matched.start && matched.end ? `${matched.start}-${matched.end}` : matched.start || "";
    const meta = [
      dow ? `每周${dow}${span ? ` ${span}` : ""}` : span,
      matched.place ? `@${matched.place}` : "",
      matched.teacher ? `任课${matched.teacher}` : "",
    ].filter(Boolean).join("，");
    const subject = isGroup ? "该群" : "该截图内容";
    return `${subject}对应主人课表中的在修课程「${matched.course}」${meta ? `（${meta}）` : ""}；群内对所有人/各位同学发布的课程考核、随堂/当堂测试、结课安排、携带物品（如带电脑/材料）与上课要求均直接适用主人`;
  }
  if (!isGroup) return "";
  const tier = classifyGroupTier(from, timetableEntries.map((e) => e.course));
  if (tier === "community_promo_hobby") {
    return "该群属于兴趣/粉丝/二手/推广/物业类大群；群内 @全体成员 的广告、求关注、抢票、祝福、玩梗或日常卫生常识，除非主人明确回复参与，否则不算主人待办";
  }
  if (tier === "org_work_class") {
    return "该群属于课程/班级/小组/课题或工作群；群内面向全体成员的具体交付、携带物品、到场、分工或报备要求，若无限定少数人/自愿报名且非纯常识，均直接适用主人";
  }
  return "";
}
