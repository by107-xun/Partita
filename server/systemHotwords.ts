export interface SystemHotwordHit {
  from: string;
  to: string;
  feature: string;
  highImpact: boolean;
}

export interface SystemHotwordResult {
  text: string;
  changed: boolean;
  hits: SystemHotwordHit[];
  hasHighImpactFix: boolean;
}

const MAX_COMMAND_LEN = 34;

const CONDITIONAL_OR_RULE_RE =
  /(?:如果|要是|假如|每当|每次|以后|的时候|就会|就进入|就切到|就切换|就自动|规则|场景|自动化|没有打开|没打开|未打开)/;

const QUESTION_OR_META_RE =
  /(?:什么意思|是什么|干嘛用|干啥用|怎么回事|为什么|算不算|有没有|是不是|叫做|叫作|这个词|几个字|怎么用|好用吗|在哪儿)/;

const THIRD_PARTY_OR_NARRATIVE_RE =
  /(?:别人|室友|同学|朋友|老师|老板|新闻|广告|视频里|电影里|刚才说|听说|别人说|微信的|手机的|浏览器的|电脑系统的|游戏的|电视的|空调的|买了|戴了|送了|吃了|去了)/;

interface HotwordRule {
  feature: string;
  highImpact: boolean;
  pattern: RegExp;
  replaceWith: string;
  antiContext?: RegExp;
  standaloneOnly?: boolean;
  allowQuestion?: boolean;
}

const ON_OFF_V = "(?:开启|打开|启动|进入|切到|切换到|开一下|打开一下|恢复|关闭|关掉|暂停|停止|退出|解除|取消|关一下)";
const OPEN_ONLY_V = "(?:打开|开一下|进一下|跳到|给我开|帮我开|打开一下)";
const PREFIX_OPT = "(?:请|帮我|给我|麻烦|先|现在|把|你)?";
const FILLER_OPT = "(?:一下|那个|这个)?";
const TAIL_OPT = "(?:模式|了)?(?:吧|啊|呀|哦|呗|嘛)?[。！!.,，]?";

const RULES: readonly HotwordRule[] = [
  {
    feature: "air_gesture",
    highImpact: true,
    pattern: new RegExp(`(?:${ON_OFF_V}|别用|用)${FILLER_OPT}(格空手势|个空手势|割空手势|阁空手势|隔空首饰|隔空收视|隔空授时|隔空手事|隔空受试|隔空手市)`),
    replaceWith: "隔空手势",
    antiContext: /项链|耳环|戒指|黄金|珠宝|手链|银饰|收视率|电视台|授时/,
  },
  {
    feature: "air_gesture",
    highImpact: true,
    pattern: new RegExp(`(?:${ON_OFF_V}|别用|用)${FILLER_OPT}(格空遥控|个空遥控|割空遥控|阁空遥控|隔空摇控|隔空要控|隔空遥空)`),
    replaceWith: "隔空遥控",
    antiContext: /电视|空调|投影|遥控器坏|换电池/,
  },
  {
    feature: "air_gesture",
    highImpact: true,
    pattern: new RegExp(`(?:${ON_OFF_V}|别用|用)${FILLER_OPT}(格空操控|个空操控|隔空操空)`),
    replaceWith: "隔空操控",
  },
  {
    feature: "air_gesture",
    highImpact: true,
    pattern: new RegExp(`(?:${ON_OFF_V}|别用|用)${FILLER_OPT}(格空鼠标|个空鼠标)`),
    replaceWith: "隔空鼠标",
  },
  {
    feature: "air_gesture",
    highImpact: true,
    pattern: new RegExp(`(?:${ON_OFF_V}|别用|用)${FILLER_OPT}(手势摇控|首饰遥控|手事遥控|首饰操控)`),
    replaceWith: "手势遥控",
    antiContext: /项链|耳环|戒指|黄金|珠宝/,
  },

  {
    feature: "privacy",
    highImpact: true,
    pattern: new RegExp(`${ON_OFF_V}${FILLER_OPT}(隐身模式|隐思模式|引思模式|音私模式|隐司模式|因私模式)`),
    replaceWith: "隐私模式",
    antiContext: /游戏|英雄|刺客|技能|隐身衣|QQ|微信|浏览器|无痕/,
  },
  {
    feature: "privacy",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:开启|打开|进入|切到|启动|关闭|关掉|退出|解除|取消)${FILLER_OPT}(饮食模式)${TAIL_OPT}$`),
    replaceWith: "隐私模式",
    antiContext: /减肥|健康|营养|控糖|轻断食|健身|食谱|吃饭|热量|卡路里|胃|医生|医院|减脂|蛋白/,
  },
  {
    feature: "privacy",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:进|开|关|退)(?:一下)?(隐身)${TAIL_OPT}$`),
    replaceWith: "隐私",
    antiContext: /游戏|英雄|刺客|技能|隐身衣|QQ|微信/,
  },

  {
    feature: "listen",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:开启|打开|恢复|启动|关闭|关掉|暂停|停止|别)${FILLER_OPT}(一直停|一只听|一只停|一直接听|一直挺|一职听|一值听|遗直听)${TAIL_OPT}$`),
    replaceWith: "一直听",
    antiContext: /路边|停车|停电|停水|停课|红灯|车|堵车|下雨|雨|机器|音乐|视频|电话|来电|客服|播放/,
  },

  {
    feature: "owner_only",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:开启|打开|启动|关闭|关掉|取消|退出)${FILLER_OPT}(只停我|指听我|执听我|纸听我|直听我|只听窝|只听我的)${TAIL_OPT}$`),
    replaceWith: "只听我",
  },

  {
    feature: "open_admin",
    highImpact: true,
    pattern: new RegExp(`${OPEN_ONLY_V}${FILLER_OPT}(?:网页)?(控制太|控制泰|控制胎|控智台|控置台|控治台|空置台|管理太)`),
    replaceWith: "控制台",
    antiContext: /浏览器|开发者|F12|终端|命令行|游戏/,
  },
  {
    feature: "open_admin",
    highImpact: true,
    pattern: new RegExp(`${OPEN_ONLY_V}${FILLER_OPT}(设置面版)`),
    replaceWith: "设置面板",
  },

  {
    feature: "banter",
    highImpact: false,
    pattern: new RegExp(`(?:开启|打开|恢复|关闭|关掉|停掉|别再|别)${FILLER_OPT}(随声吐槽|水身吐槽|随身土槽|随身图槽|碎声吐槽)`),
    replaceWith: "随身吐槽",
  },
  {
    feature: "banter",
    highImpact: false,
    pattern: /(随声吐槽|水身吐槽|随身土槽|随身图槽|碎声吐槽)(?=.{0,4}(?:少一点|安静点|克制点|低一点|活跃点|多一点|话痨点|高一点))/,
    replaceWith: "随身吐槽",
  },

  {
    feature: "ambient_camera",
    highImpact: true,
    pattern: new RegExp(`${ON_OFF_V}${FILLER_OPT}(长住视觉|常住视觉|常驻世界|长住世界|常驻视角|长住视角)`),
    replaceWith: "常驻视觉",
    antiContext: /旅游|定居|移民|异世界|游戏|小说/,
  },
  {
    feature: "ambient_camera",
    highImpact: true,
    pattern: new RegExp(`${ON_OFF_V}${FILLER_OPT}(桌前世界|桌前视角)`),
    replaceWith: "桌前视觉",
  },
  {
    feature: "camera_auto",
    highImpact: true,
    pattern: new RegExp(`(?:开启|打开|恢复|关闭|关掉|暂停|别再?)${FILLER_OPT}(自主排照|自动排照|自主牌照|自动牌照)`),
    replaceWith: "自主拍照",
    antiContext: /车牌|上牌|驾照|交警|汽车|摇号/,
  },

  {
    feature: "meta_toggle",
    highImpact: true,
    pattern: new RegExp(`(?:开启|打开|启动|关闭|关掉|停止|退出)${FILLER_OPT}(美塔模式|麦塔模式|卖塔模式|没他模式|梅塔模式)`),
    replaceWith: "Meta模式",
    antiContext: /塔防|推塔|游戏|防御塔/,
  },
  {
    feature: "meta_toggle",
    highImpact: true,
    pattern: new RegExp(`(?:开启|打开|启动|关闭|关掉|停止|退出)${FILLER_OPT}(随心默示|随心魔式|随新模式)`),
    replaceWith: "随心模式",
  },

  {
    feature: "mute",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:开启|打开|取消|解除|关闭|关掉|恢复)${FILLER_OPT}(净音|静因|进音)${TAIL_OPT}$`),
    replaceWith: "静音",
    antiContext: /净水|净化|空气|过滤|耳机|手机|电视|微信|电脑系统/,
  },

  {
    feature: "docked",
    highImpact: false,
    pattern: new RegExp(`(?:先|帮我|给我|你)?(贴编收起|铁边收起|贴边手起)`),
    replaceWith: "贴边收起",
  },
  {
    feature: "always_on_top",
    highImpact: false,
    pattern: new RegExp(`(?:开启|打开|恢复|取消|关掉)${FILLER_OPT}(至顶|置定|志顶)`),
    replaceWith: "置顶",
  },
  {
    feature: "caption",
    highImpact: false,
    pattern: new RegExp(`(?:隐藏|关掉|显示|打开)${FILLER_OPT}(名字蓝|名子栏|明字栏)`),
    replaceWith: "名字栏",
  },

  {
    feature: "scan_material",
    highImpact: true,
    pattern: new RegExp(`(?:开始|开启|打开|帮我|给我|我要|准备|来)${FILLER_OPT}(拍才料|拍彩料|连拍才料|拍财料)`),
    replaceWith: "拍材料",
  },
  {
    feature: "live_mode",
    highImpact: true,
    pattern: new RegExp(`(?:开始|开启|打开|启动|关闭|关掉|停止|退出)${FILLER_OPT}(实时大题|实时打题|实时达题)`),
    replaceWith: "实时答题",
  },
  {
    feature: "desktop_guide",
    highImpact: true,
    pattern: new RegExp(`(?:开启|打开|启动|继续|接着|恢复|暂停|退出|结束|关闭|关掉)${FILLER_OPT}(桌面标准|桌面表注|桌面标柱|桌面标助|桌面标住)`),
    replaceWith: "桌面标注",
    antiContext: /尺寸|规范|分辨率|壁纸/,
  },
  {
    feature: "desktop_guide",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:继续|接着|恢复|退出|结束|暂停)${FILLER_OPT}(标柱|标助|标住)${TAIL_OPT}$`),
    replaceWith: "标注",
    antiContext: /论文|数据|训练集|打标|语料/,
  },
  {
    feature: "desktop_guide",
    highImpact: true,
    pattern: new RegExp(`${ON_OFF_V}${FILLER_OPT}(半岁操作|伴随草作|板随操作)`),
    replaceWith: "伴随操作",
  },
  {
    feature: "desktop_guide",
    highImpact: true,
    standaloneOnly: true,
    pattern: new RegExp(`^${PREFIX_OPT}(?:帮我|替我|开启|打开|关闭|退出)?(带点|戴点|待点)(?:这步|这一步|一下|模式)${TAIL_OPT}$`),
    replaceWith: "代点",
    antiContext: /吃|菜|辣|甜|水|风|雨|东西|饭|喝/,
  },

  {
    feature: "deskscreen",
    highImpact: true,
    pattern: new RegExp(`(?:打开|开启|关闭|关掉|切到|切换|设置)${FILLER_OPT}(复评|付平|副平|负屏|附屏)(?=.{0,6}(?:暗屏|亮屏|显示|熄屏|模式|页面|时钟|界面)?)`),
    replaceWith: "副屏",
    antiContext: /报告|成绩|论文|评审|考试|分数|作业|复盘/,
  },
  {
    feature: "boot_anim",
    highImpact: false,
    pattern: new RegExp(`(?:打开|开启|关闭|关掉|跳过|重放|设置|播放)${FILLER_OPT}(开机动话|开机冻画|开鸡动画)`),
    replaceWith: "开机动画",
  },

  {
    feature: "parcel",
    highImpact: false,
    allowQuestion: true,
    pattern: /(?:查|看|问|有|发我|给我|快递|包裹|到了|驿站|菜鸟|的|一下).{0,6}(去见码|曲件码|取件马|去件码|取见码)/,
    replaceWith: "取件码",
    antiContext: /码农|程序员|见面|代码/,
  },
  {
    feature: "parcel",
    highImpact: false,
    allowQuestion: true,
    pattern: /(?:查|看|问|有|都有|发我|给我|快递|包裹|到了|驿站|菜鸟|的|一下).{0,6}(去件号|曲件号|取见号)/,
    replaceWith: "取件号",
    antiContext: /码农|程序员|见面|代码/,
  },

  {
    feature: "game_teammate",
    highImpact: false,
    allowQuestion: true,
    pattern: /(?:队友|陪我|联机|开黑|玩|帮忙|一起|种地|浇水|挖矿|钓鱼|来|进|开).{0,6}(星路谷|兴路谷|心路谷|星鹿谷)/,
    replaceWith: "星露谷",
  },
  {
    feature: "game_teammate",
    highImpact: false,
    allowQuestion: true,
    pattern: /(星路谷|兴路谷|心路谷|星鹿谷)(?=.{0,8}(?:队友|陪我|联机|开黑|玩|帮忙|一起|种地|浇水|挖矿|钓鱼))/,
    replaceWith: "星露谷",
  },
  {
    feature: "game_teammate",
    highImpact: false,
    allowQuestion: true,
    pattern: /(?:队友|陪我|联机|开黑|玩|一起|来|开).{0,6}(麦快|卖块|我的世届|我的事界)/,
    replaceWith: "我的世界",
  },
  {
    feature: "avatar_visible",
    highImpact: false,
    standaloneOnly: true,
    pattern: new RegExp(`^(?:呃|嗯|那个)?[，,\\s]*${PREFIX_OPT}(现实|现示|县市)(?:一下)?(?:桌宠)?(?:角色|形象|人物|模型|立绘)${TAIL_OPT}$`),
    replaceWith: "显示",
    antiContext: /生活|世界|游戏|电影|小说|动漫|剧情|二次元/,
  },
  {
    feature: "taskbar",
    highImpact: false,
    allowQuestion: true,
    pattern: /(任务单)(?=(?:里|里面|里边|上|中|最左|最右|底部|左边|右边|图标|那个))/,
    replaceWith: "任务栏",
    antiContext: /游戏|工单|快递|打印|导出/,
  },
];

const HYPOTHETICAL_OR_NARRATIVE_RE =
  /(?:昨天|前天|刚才|刚刚|上次|之前|以前|试了试|试了一下|感觉|觉得|好像|听说|介绍|讲讲|什么是|啥是|干嘛的|干嘛用|怎么用|会怎么|怎么样|怎么回事|有什么用|好不好用|会不会|能不能|可以吗|吗[？?]?$|是不是|如果|假如|要是|万一|写了个|做了个|研究一下|看了一下|测试了一下)/;
const THIRD_PARTY_SPEAK_RE = /(?:别人|朋友|室友|同学|老师|视频里|教程里|别人家)/;

export function isHypotheticalOrNarrativeCommand(raw: string): boolean {
  const t = String(raw || "").trim();
  if (!t) return false;
  if (/^(?:请|麻烦|帮我|替我)?(?:恢复|还原|变回)(?:刚才的|之前的|原来的)?(?:灯|灯光|亮度|色温|原位|位置|设置)/.test(t)) {
    return false;
  }
  if (THIRD_PARTY_SPEAK_RE.test(t)) return true;
  if (HYPOTHETICAL_OR_NARRATIVE_RE.test(t)) return true;
  return false;
}

const DANGLING_TAIL_RE =
  /(?:因为|所以|但是|然后|如果|假如|就是|而且|或者|不过|但是呢|我感觉|我觉得|我想|我要|帮我|给我|请问|那个|这个|就是说|等于|还有|以及|关于|的|了呢|啊这)$/;
const COMPLETE_SHORT_UTTERANCE_RE =
  /(?:^(?:请|帮我|给我|替我)?(?:开启|打开|启动|关闭|关掉|退出|暂停|停止|取消|恢复|继续|切到|切换).{2,14}$|(?:吗|呢|吧|呀|啊|嘛|多少|几个|在哪|到了没|到没到|取件码|取件号|别闹了|回到原位|静音|藏起来|出来吧|代点这步)$)/;

export function isFastEndpointReady(partialText: string, silenceMs: number, stableMs: number): boolean {
  const t = String(partialText || "").trim();
  if (t.length < 3 || t.length > 22) return false;
  if (silenceMs < 550 || stableMs < 420) return false;
  if (DANGLING_TAIL_RE.test(t)) return false;
  return COMPLETE_SHORT_UTTERANCE_RE.test(t);
}

export function normalizeSystemFeatureHotwords(
  raw: string,
  opts?: { recentContext?: string; lowImpactOnly?: boolean },
): SystemHotwordResult {
  const original = String(raw ?? "");
  const trimmed = original.trim();
  const none: SystemHotwordResult = { text: original, changed: false, hits: [], hasHighImpactFix: false };
  if (!trimmed) return none;

  const core = trimmed.replace(/[。！？!?.,，\s]+$/g, "");
  if (!core || core.length > MAX_COMMAND_LEN) return none;
  if (CONDITIONAL_OR_RULE_RE.test(trimmed)) return none;
  if (THIRD_PARTY_OR_NARRATIVE_RE.test(trimmed)) return none;
  const isQuestionOrMeta = QUESTION_OR_META_RE.test(trimmed);

  const recent = String(opts?.recentContext ?? "");
  const combinedCtx = `${recent}\n${trimmed}`;

  let current = trimmed;
  const hits: SystemHotwordHit[] = [];

  for (const rule of RULES) {
    if (opts?.lowImpactOnly && rule.highImpact) continue;
    if (isQuestionOrMeta && !rule.allowQuestion) continue;
    if (rule.antiContext && rule.antiContext.test(combinedCtx)) continue;
    const m = rule.pattern.exec(current);
    if (!m || !m[1]) continue;
    const wrong = m[1];
    if (wrong === rule.replaceWith) continue;
    const matchStart = m.index;
    const wrongRelIdx = m[0].lastIndexOf(wrong);
    if (wrongRelIdx < 0) continue;
    const absStart = matchStart + wrongRelIdx;
    current = current.slice(0, absStart) + rule.replaceWith + current.slice(absStart + wrong.length);
    hits.push({
      from: wrong,
      to: rule.replaceWith,
      feature: rule.feature,
      highImpact: rule.highImpact,
    });
  }

  if (!hits.length) return none;
  return {
    text: current,
    changed: current !== trimmed,
    hits,
    hasHighImpactFix: hits.some((h) => h.highImpact),
  };
}
