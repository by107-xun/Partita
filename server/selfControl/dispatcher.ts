import type { JudgeChat } from "../judge/JudgeChat";
import { isHypotheticalOrNarrativeCommand } from "../systemHotwords";
import {
  buildRegistryPromptCatalog,
  createLiveSelfControlDeps,
  FORBIDDEN_CONTROL_IDS,
  FORBIDDEN_SELF_CONTROL_RE,
  listAllAvatars,
  resolveAvatarByQuery,
  SELF_CONTROL_MAP,
  type SelfControlDeps,
  type SelfControlUndoOp,
} from "./registry";

export interface PlannedAction {
  id: string;
  params: Record<string, unknown>;
}

export interface SelfControlTurnResult {
  handled: boolean;
  mutating: boolean;
  systemNote: string;
  executedIds: string[];
  fastAck?: string;
}

interface UndoTurnEntry {
  at: number;
  summary: string;
  ops: SelfControlUndoOp[];
}

const MAX_UNDO_STACK = 5;
const MAX_ACTIONS_PER_TURN = 5;
const undoStack: UndoTurnEntry[] = [];

export function clearSelfControlUndoStackForTest(): void {
  undoStack.length = 0;
}

export function selfControlUndoDepth(): number {
  return undoStack.length;
}

const UNDO_RE = /^(?:帮我|给我|请|麻烦)?(?:把)?(?:刚才|刚刚|上一次|上次|上一轮)(?:改的|调的|做的|换的)?(?:设置|改动|变化|形象|活跃度|调整)?(?:都|全|全部)?(?:撤销|撤回|改回去|换回去|恢复|还原)(?:吧|一下|呗)?$|(?:撤销|撤回)(?:刚才|刚刚|上一次|上次)(?:的)?(?:改动|设置|调整|操作)|^(?:算了|不对)?(?:还是)?(?:改回去|换回去|撤销刚才的改动)(?:吧)?$/;

const COMPOUND_CONNECTOR_RE = /[，,；;、]|(?:并且|顺便|然后|同时|另外|还有|再把|再帮我|再给我|并把|也把)/;

const SELF_CONTROL_KEYWORD_RE =
  /(?:形象|角色|模型|皮肤|立绘|换装|隐藏(?:形象|角色|人物|桌宠)|开启(?:形象|角色|人物|桌宠)|显示(?:形象|角色|人物|桌宠)|现实(?:形象|角色)|隐身|现身|活跃度|动作频率|主动(?:度|程度|频率|一点)|安静(?:一点|点)|活泼(?:一点|点)|放大|缩小|变大|变小|全身|半身|大头|贴边|置顶|名字栏|栖息|窗顶|窗口(?:上|顶|边|边缘)|趴(?:在|到)窗口|坐(?:在|到)窗口|蹲(?:在|到)窗口|跳到窗口|顶边(?:探头|坐|趴)?|下来(?:吧|回)?|静音|出声|一直听|只听我|音色|语速|语音引擎|微软语音|本地克隆|云端克隆|语音识别|人格|人设|随身吐槽|meta|随心|打断|隐私模式|自主拍照|常驻视觉|桌前视觉|隔空手势|实时答题|每日预算|预算上限|预算|控制台|主题|深色模式|浅色模式|暗黑模式|亮色模式|暗色|亮色|跟随系统|屏幕时间|详细标题|详细窗口标题|录屏|自动备份|放手档|外发询问|外发前|云端看图|图片云端|自动勾群|文件索引|重新扫描|重扫|自主学动作|生活关怀|生活主动|qq邮箱|邮箱同步|邮箱读取|邮箱开关|接入邮箱|办公通知|企业微信通知|企微通知|飞书通知|钉钉通知|当前设置|设置状态|撤销|改回去|换回去)/i;

const ABOUT_OTHER_CONTROL_RE =
  /(?:他|她|别人|同学|室友|朋友|老师).{0,6}(?:形象|角色|活跃度|人格|皮肤|声音|音色|语速|主题)|(?:游戏里|王者荣耀|原神|星穹铁道|瓦罗兰特|微信里|手机系统|windows).{0,6}(?:角色|皮肤|换装|活跃度|主题|静音|录屏)/i;

const AVATAR_SWITCH_VERB_RE = /(?:换成|切换成|切到|切换到|换为|改为|用|变回|变成|换回|换上|切回|换一个|换成)/;

function dynamicNameHit(text: string, deps: SelfControlDeps): boolean {
  const low = text.toLowerCase();
  if (!AVATAR_SWITCH_VERB_RE.test(text)) return false;
  const avatars = listAllAvatars(deps.getAvatarSettings());
  for (const a of avatars) {
    const short = a.label.replace(/[（(][^）)]*[）)]/g, "").replace(/📁/g, "").trim().toLowerCase();
    if (short.length >= 2 && low.includes(short)) return true;
    for (const seg of short.split(/[·•\-_/|]+/).map((s) => s.trim())) {
      if (seg.length >= 2 && low.includes(seg)) return true;
    }
  }
  const personas = deps.listPersonaCards().cards;
  for (const p of personas) {
    const n = p.name.trim().toLowerCase();
    if (n.length >= 2 && low.includes(n)) return true;
  }
  return false;
}

export function looksLikeSelfControlCandidate(raw: string, deps: SelfControlDeps = createLiveSelfControlDeps()): boolean {
  const t = String(raw || "").trim();
  if (!t || t.length > 96) return false;
  if (UNDO_RE.test(t)) return true;
  if (FORBIDDEN_SELF_CONTROL_RE.test(t)) return true;
  if (ABOUT_OTHER_CONTROL_RE.test(t) || isHypotheticalOrNarrativeCommand(t)) return false;
  if (SELF_CONTROL_KEYWORD_RE.test(t)) return true;
  return dynamicNameHit(t, deps);
}

export function looksLikeCompoundSelfControl(raw: string, deps: SelfControlDeps = createLiveSelfControlDeps()): boolean {
  const t = String(raw || "").trim();
  if (!t || t.length > 96 || !COMPOUND_CONNECTOR_RE.test(t)) return false;
  if (ABOUT_OTHER_CONTROL_RE.test(t) || isHypotheticalOrNarrativeCommand(t)) return false;
  const parts = t.split(COMPOUND_CONNECTOR_RE).map((s) => s.trim()).filter((s) => s.length >= 2);
  if (parts.length < 2) return false;
  let hits = 0;
  for (const p of parts) {
    if (SELF_CONTROL_KEYWORD_RE.test(p) || dynamicNameHit(p, deps) || /(?:大一点|小一点|高一点|低一点|快一点|慢一点|关了|打开|开启|关闭)/.test(p)) {
      hits++;
    }
  }
  return hits >= 2;
}

export function isUndoSelfControlUtterance(raw: string): boolean {
  return UNDO_RE.test(String(raw || "").trim());
}

export function parseFastSelfControl(raw: string, deps: SelfControlDeps): PlannedAction[] | null {
  const t = String(raw || "").trim();
  if (!t || t.length > 64) return null;
  if (ABOUT_OTHER_CONTROL_RE.test(t) || isHypotheticalOrNarrativeCommand(t)) return null;

  if (looksLikeCompoundSelfControl(t, deps)) return null;

  if (/(?:你)?(?:有哪些|有什么|几个|看看|列出)(?:桌宠)?(?:形象|模型|皮肤)/.test(t)) {
    return [{ id: "avatar.list", params: {} }];
  }
  if (/(?:你现在|当前|看看|查一下|查看)(?:一下)?(?:当前|现在)?(?:的)?(?:核心)?(?:设置|配置|参数)(?:状态|情况|总览|都是什么|怎么样)?$/.test(t)) {
    return [{ id: "settings.status", params: {} }];
  }

  const cleanVis = t.replace(/^(?:呃|嗯|那个|请|帮我|给我|先|现在|把)+[，,\s]*/g, "").replace(/[。！!？?~～\s]+$/g, "");
  if (
    (/(?:彻底)?(?:隐藏|隐身|关掉|关闭|收掉|藏起(?:来)?)(?:一下)?(?:桌宠)?(?:形象|角色|人物|模型|立绘)|^(?:桌宠)?(?:形象|角色|人物|模型|立绘)(?:隐藏|隐身|关掉|关闭|藏起来)|^(?:隐藏形象|形象隐藏|隐藏角色|角色隐藏|隐身吧)$/.test(cleanVis))
    && !/(?:开启|显示|打开|恢复|出来|现身)/.test(cleanVis)
  ) {
    return [{ id: "avatar.visible", params: { visible: false } }];
  }
  if (/(?:开启|打开|显示|现实|现示|恢复|重新显示|切出|召出)(?:一下)?(?:桌宠)?(?:形象|角色|人物|模型|立绘)|^(?:桌宠)?(?:形象|角色|人物|模型|立绘)(?:开启|打开|显示|恢复|出来|现身)|^(?:开启形象|显示形象|显示角色|现实角色|开启角色|现身吧|把形象打开|把角色打开)$/.test(cleanVis)) {
    return [{ id: "avatar.visible", params: { visible: true } }];
  }

  if (/(?:调高|提高|增加|升高|拉高|调大).{0,3}活跃度|活跃度.{0,3}(?:调高|提高|高一点|高些|拉满|最高|大一点)|(?:更|太)?活跃(?:一点|些)/.test(t)) {
    const toMax = /拉满|最高|最活跃/.test(t);
    return [{ id: "activity.level", params: { level: toMax ? "lively" : "up" } }];
  }
  if (/(?:调低|降低|减少|降一点|调小).{0,3}活跃度|活跃度.{0,3}(?:调低|降低|低一点|低些|小一点|最低)|动作(?:频率)?(?:调低|少一点|安静一点)/.test(t)) {
    return [{ id: "activity.level", params: { level: "down" } }];
  }
  if (/(?:关闭|关掉).{0,3}活跃度|活跃度(?:关掉|关闭|设为0|归零)/.test(t)) {
    return [{ id: "activity.level", params: { level: "off" } }];
  }
  if (/(?:恢复|调回|回到)(?:默认|正常).{0,3}活跃度|活跃度(?:恢复|回到|调回)(?:默认|正常)/.test(t)) {
    return [{ id: "activity.level", params: { level: "normal" } }];
  }

  const avatarMatch =
    /(?:把)?(?:桌宠)?(?:形象|模型|皮肤|立绘|外观)?(?:帮我|给我)?(?:换成|换为|换上|换回|切换成|切换到|切到|切回|改成|改为|变回|变成)\s*([^\s，。！？,!?]{1,24})/.exec(t)
    ?? /^(?:换|切)(?:个|一下)?\s*([^\s，。！？,!?]{2,20})(?:形象|模型|皮肤)?$/.exec(t);
  if (avatarMatch) {
    const rawTarget = avatarMatch[1].replace(/[吧呀啊呢哦啦~～]+$/g, "").replace(/(?:的)?(?:形象|模型|皮肤|立绘)$/, "").trim();
    if (rawTarget && !/(?:深色|浅色|暗色|亮色|暗黑|护眼|系统|静音|云端|本机|微软|中文|英文|大一点|小一点|全身|半身|大头)/.test(rawTarget)) {
      const avatars = listAllAvatars(deps.getAvatarSettings());
      const resolved = resolveAvatarByQuery(rawTarget, avatars);
      if (resolved.status !== "none" || /(?:形象|模型|皮肤|立绘|换装)/.test(t)) {
        return [{ id: "avatar.switch", params: { query: rawTarget } }];
      }
    }
  }

  if (/(?:控制台|管理台|界面|网页|主题)?(?:切|换|改|调)(?:成|到|为)?(?:浅色|亮色|白天|白色)(?:模式|主题)?/.test(t)) {
    return [{ id: "console.theme", params: { mode: "light" } }];
  }
  if (/(?:控制台|管理台|界面|网页|主题)?(?:切|换|改|调)(?:成|到|为)?(?:深色|暗色|暗黑|夜间|黑色)(?:模式|主题)?/.test(t)) {
    return [{ id: "console.theme", params: { mode: "dark" } }];
  }
  if (/(?:控制台|管理台|界面|主题).{0,4}(?:跟随系统|自动主题|自动模式)|(?:主题|深浅色)跟随系统/.test(t)) {
    return [{ id: "console.theme", params: { mode: "auto" } }];
  }

  if (/(?:退出|关闭|取消|别|不要|停止)(?:窗口|边缘|顶边|窗顶)?(?:栖息|探头)|(?:从|离开)(?:窗口|窗顶|顶边|上面)(?:上|边)?下来|(?:别|不要)(?:坐|趴|蹲)在?(?:窗口|顶边|窗顶)上|^(?:从窗口)?下来(?:吧|回原位)?[。！!~～]*$/.test(t)) {
    return [{ id: "window.perch", params: { on: false } }];
  }
  if (/(?:开启|打开|进入)?(?:窗口|边缘|顶边|窗顶)(?:边缘)?(?:栖息|探头)(?:模式)?|(?:去|坐|趴|蹲|跳|挂)(?:到|在)?(?:当前)?(?:这个)?(?:窗口|浏览器|编辑器|软件)?(?:的)?(?:顶边|上边|上面|上沿|顶上|窗口上|窗顶)(?:坐着|趴着|待着|陪我|探头|看我)?|(?:坐|趴|蹲|跳)(?:到|在)窗口上/.test(t)) {
    return [{ id: "window.perch", params: { on: true } }];
  }

  if (/(?:语音识别|听写|转写|asr)(?:切|改|换|设)(?:到|成|为)?云端/i.test(t)) {
    return [{ id: "asr.mode", params: { mode: "cloud" } }];
  }
  if (/(?:语音识别|听写|转写|asr)(?:切|改|换|设)(?:到|成|为)?(?:本机|本地)/i.test(t)) {
    return [{ id: "asr.mode", params: { mode: "local" } }];
  }
  if (/(?:语音|tts|声音|播报)(?:引擎|合成)?(?:切|换|改|用|设)(?:成|到|为)?(?:微软|msedge|edge)/i.test(t) || /^用微软语音/.test(t)) {
    return [{ id: "tts.engine", params: { engine: "msedge" } }];
  }
  if (/(?:语音|tts|声音|播报)(?:引擎|合成)?(?:切|换|改|用|设)(?:成|到|为)?(?:(?:本地|本机)(?:克隆|语音)?|gpt-?sovits|sovits)/i.test(t) || /^用(?:本地|本机)克隆/.test(t)) {
    return [{ id: "tts.engine", params: { engine: "gptsovits" } }];
  }
  if (/(?:语音|tts|声音|播报)(?:引擎|合成)?(?:切|换|改|用|设)(?:成|到|为)?(?:云端(?:克隆|语音)?|小米|mimo)/i.test(t) || /^用云端(?:克隆|语音)/.test(t)) {
    return [{ id: "tts.engine", params: { engine: "cloud" } }];
  }
  const voiceM = /(?:音色|声音)(?:帮我)?(?:换成|换为|切换成|切换到|改成|改为|用)\s*([^\s，。！？,!?]{2,14})/.exec(t);
  if (voiceM) {
    const q = voiceM[1].replace(/[吧呀啊呢哦啦~～]+$/g, "").replace(/(?:的)?(?:音色|声音)$/, "").trim();
    if (q && !/(?:静音|关闭|打开|小一点|大一点|快一点|慢一点|本机|本地|云端|微软)/.test(q)) {
      return [{ id: "tts.voice", params: { query: q } }];
    }
  }

  if (/(?:说话|语音|语速)(?:调)?(?:快一点|快些|加速)|语速(?:调高|加快)/.test(t)) {
    return [{ id: "tts.speed", params: { delta: "faster" } }];
  }
  if (/(?:说话|语音|语速)(?:调)?(?:慢一点|慢些|减速)|语速(?:调低|放慢)/.test(t)) {
    return [{ id: "tts.speed", params: { delta: "slower" } }];
  }
  if (/(?:恢复|重置|调回)(?:默认|正常)?语速|语速(?:恢复|重置|调回)(?:默认|正常)/.test(t)) {
    return [{ id: "tts.speed", params: { delta: "reset" } }];
  }

  if (/(?:有哪些|有什么|看看|列出)(?:全部)?(?:人格|人设)(?:卡)?/.test(t)) {
    return [{ id: "persona.list", params: {} }];
  }
  const personaM = /(?:把)?(?:人格|人设)(?:卡)?(?:帮我)?(?:换成|换为|切换成|切换到|切到|改成|改为|用)\s*([^\s，。！？,!?]{1,20})/.exec(t)
    ?? /(?:切换|切|换)(?:成|到|为)?\s*([^\s，。！？,!?]{1,18})(?:的)?(?:人格|人设)(?:卡)?/.exec(t);
  if (personaM) {
    const q = personaM[1].replace(/[吧呀啊呢哦啦~～]+$/g, "").trim();
    if (q) return [{ id: "persona.switch", params: { query: q } }];
  }

  const onOff = (re: RegExp): boolean | null => {
    if (!re.test(t)) return null;
    const isOff = /(?:关闭|关掉|停用|暂停|取消|别开|不用开|关了)/.test(t);
    const isOn = /(?:开启|打开|启用|恢复|开一下|打开一下)/.test(t);
    if (isOff === isOn) return null;
    return isOn;
  };
  {
    const v = onOff(/(?:后台)?录屏(?:记录)?/);
    if (v !== null) return [{ id: "screenrec.toggle", params: { on: v } }];
  }
  {
    const v = onOff(/实时答题/);
    if (v !== null) return [{ id: "live_answer.toggle", params: { on: v } }];
  }
  {
    const v = onOff(/(?:屏幕时间)?详细(?:窗口)?标题/);
    if (v !== null) return [{ id: "screen_time.detail_titles", params: { on: v } }];
  }
  {
    const v = onOff(/(?:干活前)?自动备份/);
    if (v !== null) return [{ id: "work.auto_backup", params: { on: v } }];
  }
  {
    const v = onOff(/外发(?:前先问|询问|确认)/);
    if (v !== null) return [{ id: "work.outbound_ask", params: { on: v } }];
  }
  {
    const v = onOff(/(?:微信)?自动勾群/);
    if (v !== null) return [{ id: "wechat.auto_groups", params: { on: v } }];
  }
  {
    const v = onOff(/微信(?:图片)?云端(?:识别|看图)/);
    if (v !== null) return [{ id: "wechat.image_cloud", params: { on: v } }];
  }
  {
    const v = onOff(/手机(?:图片)?云端(?:识别|看图)/);
    if (v !== null) return [{ id: "phone.image_cloud", params: { on: v } }];
  }
  {
    const v = onOff(/自主学动作/);
    if (v !== null) return [{ id: "motion_learn.prefs", params: { enabled: v } }];
  }
  {
    const v = onOff(/生活(?:主动)?关怀/);
    if (v !== null) return [{ id: "life.autonomy", params: { enabled: v } }];
  }
  if (!/(?:怎么|如何|官网|网页|网站|写邮件|发邮件)/.test(t)) {
    const mailOnOff = onOff(/(?:qq|imap)?邮箱(?:同步|读取|接收|开关|待办)?|邮件同步/i);
    if (mailOnOff !== null) return [{ id: "mail.enabled", params: { on: mailOnOff } }];
    if (/(?:接入|接通|连上|绑定)(?:一下)?(?:qq)?邮箱/i.test(t)) {
      return [{ id: "mail.enabled", params: { on: true } }];
    }
    const workNotifyOnOff = onOff(/办公(?:app)?通知(?:保护)?|(?:企业微信|企微|飞书|钉钉)通知(?:保护|读取)?/i);
    if (workNotifyOnOff !== null) return [{ id: "work_notify.enabled", params: { on: workNotifyOnOff } }];
    if (/(?:接入|接通|打开|开启)(?:一下)?(?:企业微信|企微|飞书|钉钉)(?:的)?(?:消息|通知)/i.test(t)) {
      return [{ id: "work_notify.enabled", params: { on: true } }];
    }
  }
  if (/(?:立刻|马上)?(?:重新扫描|重扫|刷新)(?:一下)?(?:本机)?文件(?:索引)?/.test(t)) {
    return [{ id: "file_index.rescan", params: {} }];
  }
  const budgetM = /(?:每日|每天)?(?:AI)?预算(?:上限)?(?:设为|设成|调到|调成|改成|改为)?\s*(\d{1,3}(?:\.\d+)?)\s*(?:元|块)/.exec(t);
  if (budgetM) {
    const yuan = Number(budgetM[1]);
    if (Number.isFinite(yuan) && yuan >= 0 && yuan <= 500) {
      return [{ id: "budget.set", params: { yuan } }];
    }
  }
  if (/放手档/.test(t)) {
    if (/每次问|每步问|保守/.test(t)) return [{ id: "work.auto_level", params: { level: "ask_each" } }];
    if (/单任务|按任务/.test(t)) return [{ id: "work.auto_level", params: { level: "per_job" } }];
    if (/全自动|放手|免问/.test(t)) return [{ id: "work.auto_level", params: { level: "hands_off" } }];
  }

  return null;
}

export async function undoLastSelfControl(): Promise<SelfControlTurnResult> {
  const entry = undoStack.pop();
  if (!entry || !entry.ops.length) {
    return {
      handled: true,
      mutating: false,
      executedIds: ["self_control.undo"],
      systemNote: "（系统：查了本轮会话的设置改动记录，目前没有可以撤销的最近改动。简短自然告诉用户即可。）",
      fastAck: "刚才还没有可撤销的设置改动哦。",
    };
  }
  const results: string[] = [];
  for (let i = entry.ops.length - 1; i >= 0; i--) {
    try {
      const msg = await entry.ops[i].run();
      results.push(msg);
    } catch (e) {
      results.push(`未能撤销「${entry.ops[i].label}」：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    handled: true,
    mutating: true,
    executedIds: ["self_control.undo"],
    systemNote: `（系统：已按顺序撤销刚才的设置改动——${results.join("；")}。直接简短自然告诉用户已改回去了就行。）`,
    fastAck: `好啦，已帮你改回去：${results.join("；")}。`,
  };
}

export async function planSelfControlWithLlm(
  userText: string,
  deps: SelfControlDeps,
  judge: JudgeChat,
): Promise<PlannedAction[]> {
  const catalog = buildRegistryPromptCatalog(deps);
  const system = [
    "你是桌面宠物 Partita 的【自我操控参数规划器】。",
    "判断用户的这句话是不是在要求你修改/查看桌宠自身的设置（如换形象、显隐形象、调活跃度、调窗口大小位置、换人格/音色/语速、开关功能、控制台主题等）。",
    "只输出严格 JSON：{\"actions\":[{\"id\":\"...\",\"params\":{...}}]}。",
    "硬规则：",
    "1. 如果这句话只是普通闲聊、在聊别人/游戏里的皮肤、问常识、或是让你干外部电脑任务（写文档/发微信/控制房间灯光），必须返回 {\"actions\":[]}。",
    "2. 只能使用下面列出的控制项 id，绝不能编造 id，最多返回 5 个动作。",
    "3. 区分「彻底隐藏形象」(avatar.visible: false) 与「贴边收起」(window.docked: true)。用户说「隐藏形象/隐身/把形象关了」用 avatar.visible；说「贴边收起/藏边上」用 window.docked。",
    "4. 用户说一句多改（如「换成云团子，稍微放大一点，活跃度调高点」）时，把每个动作按顺序全部放进 actions 数组。",
    "5. 绝对不要触碰 API Key、删联系人、清记忆、解绑设备、卸载引擎等高危项（它们不在列表中，遇到直接返回空数组）。",
    "",
    catalog,
  ].join("\n");

  try {
    const raw = await judge({
      system,
      user: userText,
      maxTokens: 320,
      temperature: 0,
      json: true,
    });
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return [];
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { actions?: unknown };
    if (!Array.isArray(parsed.actions)) return [];
    const out: PlannedAction[] = [];
    for (const item of parsed.actions.slice(0, MAX_ACTIONS_PER_TURN)) {
      if (!item || typeof item !== "object") continue;
      const id = String((item as { id?: unknown }).id ?? "").trim();
      if (!id || FORBIDDEN_CONTROL_IDS.has(id) || !SELF_CONTROL_MAP.has(id)) continue;
      const params = (item as { params?: unknown }).params;
      out.push({
        id,
        params: params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {},
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function executeSelfControlTurn(
  rawText: string,
  opts: {
    isOwnerConfirmed: boolean;
    gateAllows?: () => Promise<boolean>;
    judge?: JudgeChat;
    deps?: SelfControlDeps;
    bypassCandidateFilter?: boolean;
    preplannedActions?: PlannedAction[];
  },
): Promise<SelfControlTurnResult> {
  const text = String(rawText || "").trim();
  const deps = opts.deps ?? createLiveSelfControlDeps();
  if (!text) return { handled: false, mutating: false, systemNote: "", executedIds: [] };

  if (FORBIDDEN_SELF_CONTROL_RE.test(text)) {
    return {
      handled: true,
      mutating: false,
      executedIds: [],
      systemNote:
        "（系统：用户请求的属于高危/敏感系统操作（如 API Key 密钥、微信密钥、删联系人/清记忆库、解绑设备、卸载本地大引擎或全盘根目录写权限），出于安全边界禁止通过对话自动修改。请温和、明确地告诉用户为了防误触和安全，这项需要本人去网页控制台手动操作。）",
      fastAck: "这项属于敏感高危设置，为了安全防误触需要你自己在网页控制台手动操作哦。",
    };
  }

  const hasPreplanned = Array.isArray(opts.preplannedActions) && opts.preplannedActions.length > 0;
  if (!opts.bypassCandidateFilter && !hasPreplanned && !looksLikeSelfControlCandidate(text, deps)) {
    return { handled: false, mutating: false, systemNote: "", executedIds: [] };
  }

  if (!hasPreplanned && isUndoSelfControlUtterance(text)) {
    if (!opts.isOwnerConfirmed) {
      return {
        handled: true,
        mutating: false,
        executedIds: [],
        systemNote: "（系统：检测到撤销设置请求，但当前说话人未确认为本人，已安全拦截未执行。）",
      };
    }
    if (opts.gateAllows && !(await opts.gateAllows())) {
      return { handled: false, mutating: false, systemNote: "", executedIds: [] };
    }
    return undoLastSelfControl();
  }

  const fastActions = hasPreplanned
    ? opts.preplannedActions!.filter((a) => !FORBIDDEN_CONTROL_IDS.has(a.id) && SELF_CONTROL_MAP.has(a.id))
    : parseFastSelfControl(text, deps);
  let actions = fastActions && fastActions.length ? fastActions : null;
  if (!actions && opts.judge) {
    actions = await planSelfControlWithLlm(text, deps, opts.judge);
  }
  if (!actions || !actions.length) {
    return { handled: false, mutating: false, systemNote: "", executedIds: [] };
  }

  const hasWrite = actions.some((a) => SELF_CONTROL_MAP.get(a.id)?.safety !== "read");
  if (hasWrite && !opts.isOwnerConfirmed) {
    return {
      handled: true,
      mutating: false,
      executedIds: [],
      systemNote: "（系统：检测到桌宠设置修改指令，但当前说话人未确认为本人，已安全拦截未执行。）",
    };
  }
  if (hasWrite && opts.gateAllows && !(await opts.gateAllows())) {
    return { handled: false, mutating: false, systemNote: "", executedIds: [] };
  }

  const details: string[] = [];
  const executedIds: string[] = [];
  const undoOps: SelfControlUndoOp[] = [];
  let anyMutated = false;

  for (const act of actions) {
    if (FORBIDDEN_CONTROL_IDS.has(act.id)) continue;
    const spec = SELF_CONTROL_MAP.get(act.id);
    if (!spec) continue;
    try {
      const res = await spec.execute(act.params, deps);
      executedIds.push(act.id);
      details.push(res.detail);
      if (res.mutated) anyMutated = true;
      if (res.ok && res.undo) undoOps.push(res.undo);
    } catch (e) {
      details.push(`${spec.title}执行失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (!executedIds.length) {
    return { handled: false, mutating: false, systemNote: "", executedIds: [] };
  }

  if (undoOps.length) {
    undoStack.push({
      at: Date.now(),
      summary: details.join("；"),
      ops: undoOps,
    });
    while (undoStack.length > MAX_UNDO_STACK) undoStack.shift();
  }

  const hint = anyMutated
    ? "以上操作已真实执行并同步生效（如用户不满意，说一句「撤销刚才的改动」即可一键还原）。直接自然简洁告诉用户结果就行，别说「这就去」。"
    : "以上为实时读取到的真实设置状态，直接照实自然告诉用户即可。";

  const compactDetail = details.join("；");
  const fastAck = fastActions
    ? (anyMutated ? `好呀，${compactDetail}。` : compactDetail)
    : undefined;

  return {
    handled: true,
    mutating: anyMutated,
    executedIds,
    systemNote: `（系统：${compactDetail}。${hint}）`,
    ...(fastAck ? { fastAck } : {}),
  };
}
