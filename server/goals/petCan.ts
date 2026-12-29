import { ROUTE_CAPABILITIES } from "../router/capabilities";
import { TOOL_BRIEF } from "../dshTools.mjs";

type CapOn = Partial<Record<(typeof ROUTE_CAPABILITIES)[number]["cap"], boolean>>;

export function petCanLines(on: CapOn = {}): string[] {
  const caps = ROUTE_CAPABILITIES.filter((c) => c.offer && on[c.cap] !== false).map((c) => c.offer!);
  const tools = Object.values(TOOL_BRIEF);
  return tools.length ? [...caps, `动手的时候（不管是 dsh 还是 Claude Code）还能用桌宠自己的工具：${tools.join("、")}`] : caps;
}

export const PET_CANNOT = "【不许】碰他已有的文件（改、删、挪、重命名都不行）、不许装卸软件、不许替他发消息或提交东西、不许花钱、不许登录。";

export const OWN_WORK_NOTE = "★ 他自己做的东西（他自己的项目、代码、论文、作品）网上查不到，资料在他电脑里 —— 要帮这种，就从他电脑里找，别提上网查。";

export const petCanList = (on: CapOn = {}): string => petCanLines(on).map((l) => `· ${l}`).join("\n");

export const petCanShort = (): string => `能查资料、读他的微信、翻他电脑里的文件，用 dsh / Claude Code 在他电脑上动手（写文档做表格、写代码跑分析，电脑上能做的几乎都能做），还有${Object.values(TOOL_BRIEF).join("、")}`;

const SEND_LIKE = /发布|发到|发给|发送|群发|转发|回复|提交|上交|交上去|付款|支付|缴纳|购买|下单|登录|艾特|@全体|扫码(?:加|进)群|加入.{0,16}群聊|识别.{0,12}二维码.{0,12}(?:加|进)群/;
const DRAFT_LIKE = /拟|起草|草稿|写好|写一(条|句|段|份)|写个/;
export const OFFLINE_PHYSICAL = /盖(?:个)?章|用印|骑缝章|签字|手签|打印|复印|彩印|装订|代交|代为提交|代提交|贴(?:到|在|一下|上去)|张贴|公示栏|公告栏|磁吸|放.{0,4}桌上|办公桌上|拿去.{0,8}(?:盖|贴|交|给|送|放)|去.{0,8}(?:拿|取|领|送|盖|贴).{0,8}(?:章|材料|表|纸|文件|单|公示|快递|包裹)|跑腿|寄快递|取快递|现场拍|拍照(?:发|给|反馈|留底)/;
const SUBSTANTIVE_OFFLINE_ERRAND = /盖(?:个)?章|用印|骑缝章|签字|手签|公示栏|公告栏|公示|张贴|贴(?:到|在|一下|上去)|磁吸|打印|复印|寄快递|取快递|寄件|寄给|报销|审批|提交|归档|拍照.{0,8}(?:发|给|回|反馈|留底)|拿去.{0,8}(?:盖|贴|交|给|送|放)|放.{0,4}桌上|搬(?:东西|家具|设备|箱子|柜|桌|椅|运|一下)|打扫|清扫|布置场地|收拾|数据出错|报错|系统故障|调(?:一下|下)?(?:上课)?系统|排查(?:一下|下)?(?:故障|问题|报错|数据)|修复(?:一下|下)?(?:故障|问题|报错)|调试/;
const DIGITAL_PREP_CUE = /起草|写一份|写个|做个|做一份|修改|改一下|改编号|改落款|填一下|整理成|汇总|核对表|转写|PPT|Excel|Word|PDF|代码|表格|文档|初稿|海报|问卷/i;
const FAKE_LOOKUP_WRAPPER = /查(?:一下|下)?[^，。？?]{0,16}(?:在哪|位置|要求|内容|消息)|翻(?:一下)?微信|翻聊天记录|整理(?:成)?一份说明|确认位置|找[^，。？?]{0,20}(?:消息|文件)[^，。？?]{0,12}(?:说明|位置|内容)/;
const EXPLICIT_PHYSICAL_SPOT = /办公桌上|桌上|一楼|二楼|三楼|四楼|五楼|\d{3}(?:室|房|房间)?|公示栏|公告栏|门口|前台|楼上|楼下/;

export function isSubstantiveOfflineErrand(what: string, quote = ""): boolean {
  return SUBSTANTIVE_OFFLINE_ERRAND.test(`${what} ${quote}`);
}

export function petCantDo(task: string): string {
  const t = String(task || "").trim();
  if (!t) return "";
  if (/^(提醒|记得|按时)/.test(t)) return "只是提醒他，待办自己就会提醒，不用另做东西";
  if (OFFLINE_PHYSICAL.test(t) && !DRAFT_LIKE.test(t) && !DIGITAL_PREP_CUE.test(t)) {
    return "这是线下实物跑腿（盖章 / 张贴 / 拿放纸质件等），桌宠做不了，只记待办";
  }
  if (SEND_LIKE.test(t) && !DRAFT_LIKE.test(t)) return "要替他发出去 / 交上去 / 付钱 / 登录，它没有这双手";
  return "";
}

export function offlineErrandOfferBlocked(o: { ask: string; task: string }, use: string, quote: string): string {
  const direct = petCantDo(o.task) || petCantDo(o.ask);
  if (direct) return direct;
  const target = `${use} ${quote}`;
  const offerText = `${o.ask} ${o.task}`;
  if (OFFLINE_PHYSICAL.test(target) && !DIGITAL_PREP_CUE.test(target)) {
    if (FAKE_LOOKUP_WRAPPER.test(offerText)) {
      return "原事是纯线下实物跑腿（盖章 / 张贴 / 现场拿放等），无需电脑起草或翻聊天查位置，只记待办";
    }
  }
  if (FAKE_LOOKUP_WRAPPER.test(offerText) && EXPLICIT_PHYSICAL_SPOT.test(quote) && !DIGITAL_PREP_CUE.test(target)) {
    return "原话已写明物品位置，属于线下事务，不必翻聊天记录查位置";
  }
  return "";
}

const NOT_PRODUCIBLE = /视频|音频|录音|照片|相片|实物|纸质|打印件|签字|盖章|用印|手写/;
export function canProduceFile(file: string): boolean {
  return !!String(file || "").trim() && !NOT_PRODUCIBLE.test(file);
}
