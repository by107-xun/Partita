import { obviouslyNoSearch } from "../judge/smallTalk";
import { looksLikeNo, looksLikeYes, petJustOffered } from "./decision";
import type { RouteResult } from "./route";

export interface GateInput { userText: string; pending?: string; running?: boolean; recentCtx?: string; activeGame?: boolean; hasRecentJob?: boolean }

const STOP_PREFIX = /^(?:算了|好了|好啦|行了|等等|不对|你?可以|你?先|请|帮我|把(?:这个|那个|它)?)+/;
const STOP_WORDS = /^(?:停|停下|停停|停一下|停下来|暂停|暂停一下|先停|先停下|先停一下|收手|别跑了?|不跑了?|取消|中断|中止|停止|别做了?|不做了?|别弄了?|不弄了?|别干了?|不干了?|别动了?|不动了?|不用做了?|不用弄了?)(?:一下|一会儿|吧|了|啦|啊|呀|哦|呗)*$/;
export function looksLikeStop(text: string): boolean {
  const t = (text || "").replace(/[\s，。！!、~～,.]/g, "");
  if (!t || t.length > 16) return false;
  if (STOP_WORDS.test(t)) return true;
  const stripped = t.replace(STOP_PREFIX, "");
  if (stripped && STOP_WORDS.test(stripped)) return true;
  if (stripped.startsWith("停") && STOP_WORDS.test(stripped.slice(1))) return true;
  return false;
}

const result = (r: Partial<RouteResult> & Pick<RouteResult, "decision">, why: string): RouteResult =>
  ({ reads: [], act: null, ask: "", ok: true, ...r, why, via: "gate" });

const QUESTION_CUE_RE = /[？?]|(?:吗|呢|么|吧|没)[。！!~～\s]*$|(?:啥|有啥|什么|怎么|咋|哪[里儿个边]?|谁|几[点个号天周月次]|多少|有没有|有没|是不是|能不能|可不可以|可以吗|要不要|行不行|好不好|对不对|为什么|为啥|如何|请问)/;
const CAPABILITY_CUE_RE = /(?:帮|给我|替我|请|麻烦|把|让|叫|查|搜|找|翻|看|读|写|改|建|删|存|记|发|传|导|开|关|切|换|调|设|停|撤|销|重做|重新|再试|继续|接着|跑|启|运|放|播|暂|拍|录|扫|画|算|买|订|点(?:击|开|一?下|进去|掉|选|外|餐|登录|确定|确认|关闭|取消|播)|输|填|滑|滚|退|最小化|最大化|还原|分屏|全屏|译|总结|复盘|整理|通知|联系|告诉|不对|不是|错了|隐藏|隐身|显示|现身|微信|群|私聊|消息|聊天|记录|邮件|邮箱|文件|文档|资料|目录|路径|[A-Za-z]\s*盘|桌面|下载|屏幕|截图|电脑|手机|手表|浏览器|页面|网页|链接|网址|任务栏|图标|按钮|弹窗|标签|搜索栏|输入框|视频|录音|笔记|便签|日历|日程|课表|课程|天气|新闻|热点|股价|汇率|快递|待办|任务|提醒|闹钟|定时|音乐|歌|音量|亮度|灯|空调|风扇|窗帘|插座|窗口|栖息|探头|控制台|管理台|设置|形象|角色|模型|皮肤|立绘|人格|音色|语速|静音|隐私|相机|镜头|手势|备份|预算|索引|副屏|随身听|skydive|skydrive|playwright|chrome|edge|browser|刚才|上次|之前|当前|里面|上面|下面|左边|右边|那[个件事条份张]|这[个件事条份张]|他|她|它|坐|趴)/i;
const RECENT_ACTION_CTX_RE = /(?:被打断|我去点|我这就去|搜索栏|点开|重新搜|改成|正在执行|MiniSkydive)/;

export function hasQuestionCue(text: string): boolean {
  return QUESTION_CUE_RE.test(String(text || "").trim());
}

export function hasCapabilityCue(text: string): boolean {
  return CAPABILITY_CUE_RE.test(String(text || "").trim());
}

export function looksLikePureCasualChat(text: string): boolean {
  const t = String(text || "").trim();
  if (t.length < 2 || t.length > 24) return false;
  if (QUESTION_CUE_RE.test(t)) return false;
  if (CAPABILITY_CUE_RE.test(t)) return false;
  return true;
}

export function gateRoute(i: GateInput): RouteResult | null {
  const t = (i.userText || "").trim();
  if (!t) return result({ decision: "none" }, "空话");
  if (/（还(拖了|递了)/.test(t)) return result({ decision: "none" }, "拖文件/递图，另有管道");
  if (i.pending) {
    if (looksLikeYes(t)) return result({ decision: "use", act: { cap: "confirm", arg: "", sure: true } }, "答应等点头的事");
    if (looksLikeNo(t)) return result({ decision: "use", act: { cap: "deny", arg: "", sure: true } }, "拒绝等点头的事");
  }
  if (i.running && looksLikeStop(t)) {
    return result({ decision: "use", act: { cap: "cancel", arg: "", sure: true } }, "喊停");
  }
  const pureFillerInGame = /^(?:嗯+|哦+|噢+|额+|哈+|呵+|嘿+|嘻+|好的?|行|ok+|okay|牛|厉害|可爱|草|笑死)[。！!~～\s]*$/i.test(t);
  if (!i.pending && !i.running && obviouslyNoSearch(t) && !petJustOffered(i.recentCtx ?? "") && (!i.activeGame || pureFillerInGame)) return result({ decision: "none" }, "寒暄应答");
  if (!i.pending && !i.running && !i.activeGame && !i.hasRecentJob && !petJustOffered(i.recentCtx ?? "") && !RECENT_ACTION_CTX_RE.test(i.recentCtx ?? "") && looksLikePureCasualChat(t)) {
    return result({ decision: "none" }, "日常闲聊直通");
  }
  if (/^(再|你|给我)?(做|摆|来)(个|一个|一下)?.{0,8}(表情|动作|姿势)(吧|呗|嘛|呀)?[。！!~～]?$/.test(t)) return result({ decision: "none" }, "做表情动作");
  return null;
}
