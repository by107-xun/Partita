export const CONFERENCE_WORDS = /开会|会议|参会|会场|例会|组会|周会|晨会|站会|碰头|讨论会|对接会|汇报会|研讨|研讨会|评审|复盘|复盘会|大会|峰会|年会|论坛|报告会|协同会|协调会|座谈会|交流会|沟通会|发布会|宣讲会|专题会|启动会|总结会|圆桌会|沙龙|培训会/;

export const MEETING_WORDS = new RegExp(`${CONFERENCE_WORDS.source}|汇报|答辩|面试|讲座|上课`);

export const SCHEDULE_WORDS = new RegExp(`${MEETING_WORDS.source}|课程|第[一二三四五六七八九十\\d]+节|实验课|考试|听报告`);

export const SCHEDULE_LEAD_MS = 15 * 60_000;

export const SCHEDULE_AFTER_MS = 90 * 60_000;

export const EXAM_AFTER_MS = 120 * 60_000;

const DELIVERABLE_PREP_RE = /交付|上传|发出|发群|撰写|拍摄|制作|提交|写完|领取|收集|录制|整理|下载|打印|填表|登记|封面|标明分工|分工|材料|文档|文件|讲稿|PPT|报告书|负责.{0,8}(?:第|部分|章节|PPT|讲稿|文档|材料)/i;
const LIVE_ATTEND_VERB_RE = /上台|参加|出席|参会|到场|去听|去上|旁听|入场|主讲|宣讲/;

/** True when a todo's dueAt is a prep/submission deadline (e.g. PPT hand-in) rather than a live meeting/class. */
export function isDeliverablePrepTodo(what: string): boolean {
  if (!what) return false;
  return DELIVERABLE_PREP_RE.test(what) && !LIVE_ATTEND_VERB_RE.test(what);
}
