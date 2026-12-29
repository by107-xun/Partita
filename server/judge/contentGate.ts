import { privacyOn } from "../privacy";
import { slotChat } from "../modelRouter";
import { appDayKey } from "../timezone";
import { isCollabMiniProgramText } from "../wechat/dashClient";

const STRONG_ACTION_OR_TIME_RE =
  /(?:明天|后天|大后天|下周|本周|下个月|月底|周末|明晚|下(?:一)?节课|下(?:一)?次课|(?:后面|之后|以后)的?课(?:程)?|周一|周二|周三|周四|周五|周六|周日|星期[一二三四五六日天]|礼拜[一二三四五六日天]|今天(?:上午|下午|晚上|中午|傍晚|几点|\d|前|要|得|去|有|交|发|开|上)|今晚|明早|上午|下午|晚上|凌晨|早饭|早餐|午饭|午餐|中饭|晚饭|晚餐|饭点|\d{1,2}\s*[:：点时]\s*\d{0,2}|(?:十[一二]|[二两三四五六七八九十])\s*点|一点(?:半|一刻|三刻|钟|整|前|后|见|开|来|走|集合)|\d{1,2}\s*[月/-]\s*\d{1,2}|(?<!\d)\d{1,2}[日号]|(?<!\d)\d{1,2}\s*(?:am|pm)\b|\bby\s+(?:mon|tue|wed|thu|fri|sat|sun)\b|\b(?:due|asap|eod)\b|@所有人|@全体成员|任务|截止|ddl|deadline|提交|上交|发我|发给我|发一下|发群里|发在群里|发到群里|打包|填表|填写|报名|签到|打卡|汇报|答辩|考试|测验|小测|随堂|考核|综述|携带|带电脑|自带|按时上课|准时上课|换教室|开会|例会|组会|上课|补课|调课|实验|作业|论文|报告|简历|面试|预约|挂号|取件|快递|外卖|买|带一下|帮我|麻烦|记得|别忘|提醒|确认|核对|修改|改一下|审核|审批|签字|转账|付款|报销|请假|值班|上班|出发|集合|约|一起去|几点|在哪|怎么|文件|附件|表格|文档|标注|标记|处理|整理|汇总|统计|起草|我来|我去|交给我|算我一个|带我一个|我报名|没问题|走起|上号|开黑|五排|双排|三排|\.(?:ppt|pptx|pdf|xls|xlsx|doc|docx|csv|txt|zip|rar|7z)\b|ppt|pdf|xlsx|docx|zip|完成了|做好了|弄好了|搞定了|发过去了|已经(?:交|发|完成|做好|弄好|搞定|报)|已交|已发|取消|改期|改到|改成|改在|挪到|顺延|推迟|延后|不用了|算了|[?？])/i;

const MEDIA_ACTION_LINE_RE = /(?:发来文件|发了文件|发了视频|发了图片|发了语音)[：:]/;

const CONTEXT_CONFIRM_RE = /^(?:好的?|好呀|好啊|好滴|好嘞|好哒|行|行啊|行吧|行嘞|都行|我都行|我也行|我也是|可以|可以啊|可以呀|可以的|收到|ok+|okay|yes|1|\+1|同上|我来|我去|来|走|走吧|去吧|出发吧|没问题|没毛病|妥|中|成|定了|就这么定了?|就这|[1-5]?\d)[。！!~～\s]*$/i;

const TRIVIAL_LINE_RE =
  /^(?:[\[【]?(?:表情|动画表情|图片|语音|视频|拍了拍|撤回了一条消息|系统消息|转发|链接)[\]】]?|嗯+|哦+|好+的?|行+|可以|收到|ok+|okay|yes|no|哈哈+|嘿嘿+|嘻嘻+|呵呵+|哇+|哎+|啊+|呜+|谢谢+|感谢+|辛苦了?|没事|没关系|不客气|早安?|晚安?|拜拜|再见|加油|牛+逼?|厉害|6+|1+|👍|👌|🙏|😂|🤣|😭|❤️|🔥|✨|\.{2,}|。+|！+|~+|\s)+$/i;

const SPEAKER_PREFIX_RE = /^(?:我（主人自己）|[^：:\n]{1,20})[：:]\s*/;

export interface GateStatsSnapshot {
  day: string;
  l0Skipped: number;
  l1Skipped: number;
  passed: number;
  fastTracked: number;
  failOpened: number;
}

let statsDay = appDayKey();
const stats = { l0Skipped: 0, l1Skipped: 0, passed: 0, fastTracked: 0, failOpened: 0 };

function touchDay(): void {
  const d = appDayKey();
  if (d !== statsDay) {
    statsDay = d;
    stats.l0Skipped = 0;
    stats.l1Skipped = 0;
    stats.passed = 0;
    stats.fastTracked = 0;
    stats.failOpened = 0;
  }
}

export function getContentGateStats(): GateStatsSnapshot {
  touchDay();
  return { day: statsDay, ...stats };
}

function stripSpeaker(line: string): string {
  return line.trim().replace(SPEAKER_PREFIX_RE, "").trim();
}

export function preScreenChatter(
  lines: readonly string[],
  opts: { hasContext?: boolean } = {},
): "skip" | "pass" | "check" {
  if (lines.some((l) => MEDIA_ACTION_LINE_RE.test(l) || isCollabMiniProgramText(l) || /@[^\s@]{2,20}/.test(l))) return "pass";
  const bodies = lines.map(stripSpeaker).filter(Boolean);
  if (!bodies.length) return "skip";
  const joined = bodies.join("\n");
  if (STRONG_ACTION_OR_TIME_RE.test(joined)) return "pass";
  if (opts.hasContext && bodies.some((b) => CONTEXT_CONFIRM_RE.test(b))) return "pass";
  if (bodies.every((b) => TRIVIAL_LINE_RE.test(b))) return "skip";
  const meaningful = joined.replace(/[\s，。,.！？!?、：:；;“”"'（）()【】\[\]~—\-…·]/g, "");
  if (meaningful.length < 6) return "skip";
  return "check";
}

const L1_GATE_SYSTEM = `你是高召回信息初筛门卫。判断下面这段对话/录音片段里，是否包含【任何】需要后续处理、提醒、核对、跟进或记住的实质线索（包括：待办、约定、时间地点变更、需要回复的实质请求、资料/文件线索、已有任务的完成或取消、明确求助）。
原则：宁可错放（YES），绝不漏掉真正的事。
只有在整段明显全是纯闲聊/吐槽/水群/寒暄/无实质后续事项时，才回 NO。
只输出一个词：YES 或 NO。`;

export interface GateOptions {
  tag?: string;
  skipL1?: boolean;
  hasContext?: boolean;
  l1Runner?: (text: string) => Promise<string>;
}

export async function shouldRunStrongExtract(lines: readonly string[], opts: GateOptions = {}): Promise<boolean> {
  touchDay();
  const verdict = preScreenChatter(lines, { hasContext: opts.hasContext });
  if (verdict === "skip") {
    stats.l0Skipped++;
    return false;
  }
  if (verdict === "pass") {
    stats.fastTracked++;
    return true;
  }
  if (opts.skipL1 || process.env.PARTITA_CONTENT_GATE === "0" || privacyOn()) {
    stats.passed++;
    return true;
  }

  const clipped = lines
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-18)
    .join("\n")
    .slice(0, 1400);

  try {
    let raw: string;
    if (opts.l1Runner) {
      raw = await opts.l1Runner(clipped);
    } else {
      const r: any = await slotChat(
        "fast_judge",
        {
          temperature: 0,
          max_tokens: 6,
          messages: [
            { role: "system", content: L1_GATE_SYSTEM },
            { role: "user", content: clipped },
          ],
        },
        {
          timeout: 10_000,
          maxRetries: 0,
          noFallback: true,
          skipUsage: true,
          priority: "background",
          caller: opts.tag ? `gate:${opts.tag}` : "gate:l1",
        },
      );
      raw = String(r?.choices?.[0]?.message?.content ?? "").trim();
    }
    const upper = raw.toUpperCase();
    if (/\bNO\b/.test(upper) && !/\bYES\b/.test(upper)) {
      stats.l1Skipped++;
      return false;
    }
    stats.passed++;
    return true;
  } catch {
    stats.failOpened++;
    return true;
  }
}
