import type { JudgeChat } from "./JudgeChat";

export type GroupReply = "RESPOND" | "BACKCHANNEL" | "SILENT";

export interface GroupJudgeInput {
  name: string;
  recentTurns: readonly { who: string; text: string }[];
  who: string;
  text: string;
}

export async function decideGroupReply(chat: JudgeChat, input: GroupJudgeInput): Promise<GroupReply> {
  const ctx = input.recentTurns.map((t) => `${t.who}：${t.text}`).join("\n") || "（无）";
  try {
    const out = await chat({
      maxTokens: 4, temperature: 0,
      system: `你是群聊里的虚拟伙伴，名字叫"${input.name}"。群里有"主人"和"访客"。
先判一件事：最新这句【是冲你说的，还是他们在互相说】？只回一个词。

【默认是 SILENT】群里大部分话都不是对你说的。只有明确符合下面 RESPOND 或
BACKCHANNEL 的才挑那两个，剩下一律 SILENT——少说一句没人怪你，硬插进别人
的对话很别扭。

RESPOND —— 这句是冲你来的，得正经接话
· 点你名字、直接问你、直接使唤你（"你觉得呢""帮我看看"）
· 主人发出明确的电脑/桌面/窗口/界面/智能家居操控指令（如点开/关掉/打开某个窗口、软件、直播间、按钮，或控灯/调音量）
· 刚被介绍给访客，对方在跟你打招呼
· 主人抛了个话题没人接，或在收回/改变刚才交代给你的事（"算了不用了"）
· 上下文里那个"你"指的就是你自己

BACKCHANNEL —— 他们在【说你】或聊得正热闹，你轻轻应一声就好，别抢话别长篇
· 有人在跟别人【夸你/评价你/介绍你】——那是在说你，不是在问你
· 有人在分享战绩、发感慨，附和一句更自然

SILENT —— 他们在【互相说】，没你的事，安静听着
· 上下文里那个"你"指的是对方（"这游戏你玩过没"之后的"那你带我一把"）
· 两人在约自己的事、敲定自己的安排、聊私人话题
· 一来一回已经接上了，你插进去是打断

【最容易错的一条】谁在说不重要，重要的是【在跟谁说】。主人说话不等于在跟你说
——他也可能正在跟访客聊。"她挺懂我的"是在跟访客夸你，那是 BACKCHANNEL 不是 RESPOND。

只回 RESPOND 或 BACKCHANNEL 或 SILENT。`,
      user: `最近对话：\n${ctx}\n\n最新一句（${input.who}说）：${input.text}`,
    });
    const v = out.toUpperCase();
    const r: GroupReply = v.includes("RESPOND") ? "RESPOND" : v.includes("BACKCHANNEL") ? "BACKCHANNEL" : "SILENT";
    console.log(`[群聊] 判断「${input.text.slice(0, 60)}」→ ${r}`);
    return r;
  } catch { return "SILENT"; }
}

export const NOISE_SYS = `你是语音输入过滤器，作用只是挡掉明显的噪音，请【绝大多数情况都回 OK】。用户的话来自语音识别。
只有当这句【明显】是下面这几种时才回 SKIP：
- 单个语气词或纯哼哼（例：“嗯”“啊哦”“哈哈”）
- 只有一两个字的无意义碎片
- 一长串前言不搭后语、完全不成句的乱码
任何像正常说话的内容——哪怕简短、口语、不完整、有错别字、只是一个词或短语（例：“专业”“我的专业”“明天的课”）——都回 OK。拿不准就回 OK。
只回 OK 或 SKIP，别的都不要。`;

export const NOISE_OPTIONS = ["OK", "SKIP"] as const;

export async function decideNoiseGate(chat: JudgeChat, text: string): Promise<boolean> {
  try {
    const out = await chat({
      maxTokens: 4, temperature: 0,
      system: NOISE_SYS,
      user: text,
    });
    const ok = !out.toUpperCase().includes("SKIP");
    console.log(`[闸门] 判断「${text.slice(0, 60)}」→ ${ok ? "OK" : "SKIP"}`);
    return ok;
  } catch { return true;  }
}

export interface AddressedGameScene {
  active: boolean;
  title?: string;
  voiceMode: "none" | "solo_game" | "multiplayer_voice";
  petIsTeammate?: boolean;
}

export interface AddressedSceneContext {
  media?: string;
  othersAround?: boolean;
  voiceCallApp?: string;
  game?: AddressedGameScene;
}

export interface ActiveVoiceChannelApp {
  kind: "meeting" | "voice_channel";
  appName: string;
}

const FORMAL_MEETING_PROC_RE = /^(?:wemeetapp|wemeet|tencentmeeting|voovmeeting|zoom|webex|ciscowebex)\.exe$/i;
const DEDICATED_VOICE_PROC_RE = /^(?:oopz|kook|kaiheila|teamspeak|ts3client_win64|ts3client_win32|ts5client|yy|yyexternal|heybox|xiaoheihe)\.exe$/i;
const DISCORD_PROC_RE = /^discord\.exe$/i;
const GAME_OR_LAUNCHER_RE = /(?:steam|wegame|epicgames|riotclient|valorant|league|cs2|dota|eldenring|stardew|minecraft|peak|overwatch|naraka|apex)/i;

function prettyVoiceAppName(proc: string): string {
  const low = proc.toLowerCase();
  if (low.includes("oopz")) return "Oopz";
  if (low.includes("kook") || low.includes("kaiheila")) return "KOOK";
  if (low.includes("discord")) return "Discord";
  if (low.includes("teamspeak") || low.includes("ts3") || low.includes("ts5")) return "TeamSpeak";
  if (low.startsWith("yy")) return "YY";
  if (low.includes("heybox") || low.includes("xiaoheihe")) return "小黑盒语音";
  if (low.includes("wemeet") || low.includes("tencentmeeting")) return "腾讯会议";
  if (low.includes("voov")) return "VooV Meeting";
  if (low.includes("zoom")) return "Zoom";
  if (low.includes("webex")) return "Webex";
  return proc.replace(/\.exe$/i, "");
}

const VOICE_IN_CALL_TITLE_RE = /(?:通话中|语音中|连麦中|语音频道|正在通话|In\s+Call|Voice\s+Connected)/i;

export function detectActiveVoiceChannelApp(input: {
  foregroundApp?: string;
  openWindows?: readonly { app: string; title?: string; minimized?: boolean; category?: string }[];
  openWindowsAt?: number;
  soundingApps?: readonly string[];
  audioTelemetryFresh?: boolean;
  now?: number;
}): ActiveVoiceChannelApp | null {
  const now = input.now ?? Date.now();
  const fg = String(input.foregroundApp || "").trim();
  const freshWins = input.openWindows && (!input.openWindowsAt || now - input.openWindowsAt <= 5 * 60_000)
    ? input.openWindows
    : [];
  const sounding = input.soundingApps ?? [];

  if (FORMAL_MEETING_PROC_RE.test(fg)) return { kind: "meeting", appName: prettyVoiceAppName(fg) };
  for (const app of sounding) {
    if (FORMAL_MEETING_PROC_RE.test(app)) return { kind: "meeting", appName: prettyVoiceAppName(app) };
  }
  for (const w of freshWins) {
    if (FORMAL_MEETING_PROC_RE.test(w.app || "")) return { kind: "meeting", appName: prettyVoiceAppName(w.app) };
  }

  for (const app of sounding) {
    if (DEDICATED_VOICE_PROC_RE.test(app)) return { kind: "voice_channel", appName: prettyVoiceAppName(app) };
  }
  if (input.audioTelemetryFresh) {
    for (const w of freshWins) {
      if (DEDICATED_VOICE_PROC_RE.test(w.app || "") && VOICE_IN_CALL_TITLE_RE.test(w.title || "")) {
        return { kind: "voice_channel", appName: prettyVoiceAppName(w.app) };
      }
    }
  } else {
    if (DEDICATED_VOICE_PROC_RE.test(fg)) return { kind: "voice_channel", appName: prettyVoiceAppName(fg) };
    for (const w of freshWins) {
      if (DEDICATED_VOICE_PROC_RE.test(w.app || "") && !w.minimized) {
        return { kind: "voice_channel", appName: prettyVoiceAppName(w.app) };
      }
    }
  }

  for (const app of sounding) {
    if (DISCORD_PROC_RE.test(app)) return { kind: "voice_channel", appName: "Discord" };
  }
  if (!input.audioTelemetryFresh) {
    if (DISCORD_PROC_RE.test(fg)) return { kind: "voice_channel", appName: "Discord" };
    const hasVisibleDiscord = freshWins.some((w) => DISCORD_PROC_RE.test(w.app || "") && !w.minimized);
    const hasGameOrLauncher = freshWins.some((w) => w.category === "打游戏" || GAME_OR_LAUNCHER_RE.test(`${w.app || ""} ${w.title || ""}`));
    if (hasVisibleDiscord && hasGameOrLauncher) return { kind: "voice_channel", appName: "Discord" };
  } else {
    for (const w of freshWins) {
      if (DISCORD_PROC_RE.test(w.app || "") && VOICE_IN_CALL_TITLE_RE.test(w.title || "")) {
        return { kind: "voice_channel", appName: "Discord" };
      }
    }
  }

  return null;
}

export interface AddressedInput {
  name: string;
  text: string;
  recentCtx: string;
  othersAround?: boolean;
  scene?: AddressedSceneContext;
}

export function formatAddressedSceneBlock(scene?: AddressedSceneContext): string {
  if (!scene) return "";
  const lines: string[] = [];
  if (scene.voiceCallApp) {
    lines.push(
      `· 语音通话软件：用户正开着「${scene.voiceCallApp}」在语音频道里和队友/朋友通话。默认对方是在跟语音频道里的人说话（如「你卡了」「确实卡」「别这么说」「等一下」），拿不准一律判 NO；只有明确叫你名字，或明确要求做只有桌宠能做的电脑/生活事务时才判 YES。`,
    );
  }
  if (scene.media) {
    lines.push(
      `· 后台媒体：${scene.media}。如果这句话明显是在吐槽、复述或评价视频/直播里的画面、台词或剧情（如「这波太秀了」「笑死我了」「原来是这样」），判 NO；如果内容与视频无关，是在问电脑/设备/日程/待办/生活问题或明确求助你，判 YES。`,
    );
  }
  if (scene.game?.active) {
    const title = scene.game.title ? `「${scene.game.title.slice(0, 36)}」` : "一款游戏";
    if (scene.game.petIsTeammate) {
      lines.push(`· 游戏状态：用户正和你一起联机玩${title}（你就是他的游戏队友），正常局内指挥或闲聊判 YES。`);
    } else if (scene.game.voiceMode === "multiplayer_voice") {
      lines.push(
        `· 游戏状态：用户正在打多人联机游戏${title}（有真人队友/队内语音），你此刻【不是】他的游戏队友。`,
        `· 【桌宠能做 vs 队友能做（核心判据，适用所有游戏类型）】：`,
        `  - 只有游戏队友能做 / 游戏世界内的协作、动作与资源分工（无论竞技报点架枪、补枪、扔枪、拉人、开团，还是联机沙盒/种田/合作游戏里的种田、浇水、收菜、整理箱子、挖矿、砍树、盖房、做菜、拿材料、跑图、分物资、对局内「你先去/你帮我弄下」）→ 在跟队友说 → 判 NO；`,
        `  - 只有桌宠能做 / 游戏之外的电脑与生活助手能力（例：看电脑蓝牙/系统设置/待办/课表/邮件/快递、控智能家居灯光插座、定提醒、搜攻略/查资料、桌面标注/打开软件、明确叫你名字）→ 在跟桌宠说 → 判 YES。`,
      );
    } else {
      lines.push(
        `· 游戏状态：用户正在玩单人游戏${title}（身边无真人队友、未开语音通话）。纯感叹/碎碎念（如「卧槽」「吓死我了」「这也能空」）判 NO；向你问攻略、聊天、或让你查电脑/设备/生活事务判 YES。`,
      );
    }
  }
  if (!lines.length) return "";
  return `\n【此刻实时场景】\n${lines.join("\n")}\n`;
}

export type AddressedVerdict = "YES" | "NO" | "WAIT";

export const ADDRESSED_SYS = (
  name: string,
  withCtx: boolean,
  othersAround = false,
  scene?: AddressedSceneContext,
) => {
  const realOthers = othersAround || Boolean(scene?.othersAround);
  const inVoiceCall = Boolean(scene?.voiceCallApp);
  const hasMultiplayerTeam = Boolean(scene?.game?.active && scene.game.voiceMode === "multiplayer_voice" && !scene.game.petIsTeammate);
  const sceneBlock = formatAddressedSceneBlock(scene);
  return `你是桌面上的虚拟伙伴，名字叫"${name}"，${realOthers ? "用户电脑旁刚刚听到有别人在说话（身边可能有朋友/同事），麦克风一直开着。" : inVoiceCall ? `用户正开着「${scene!.voiceCallApp}」语音频道跟朋友/队友通话，麦克风一直开着。` : "用户一个人在电脑前，麦克风一直开着。"}
判一件事：最新这句【是在跟你说话】，还是他在做别的（自言自语、跟别人打电话、跟身边人或游戏队友聊天/报点、介绍你、念屏幕上的字、对着视频接话），
还是【这句话根本没说完】。
${sceneBlock}
${realOthers
  ? "【身边有人时拿不准先判 NO】他正在跟别人聊天时硬插嘴很别扭；只有明确点你名字、直接使唤你或直接问你时才回 YES，其余一律 NO。"
  : inVoiceCall
    ? "【正在语音通话时拿不准先判 NO】用户正开着语音软件和队友/朋友说话，日常抱怨、带「你」的对话大多是说给语音里的人听；只有明确叫你名字或明确要求桌宠专属电脑/生活能力才回 YES。"
    : hasMultiplayerTeam
      ? "【多人游戏有队友时拿不准先判 NO】先按「这件事是游戏队友能做，还是桌宠能做」分清对象；局内报点/配合一律 NO，桌宠专属电脑/生活能力或明确叫你才回 YES。"
      : "【默认是 YES】他一个人时说的话大多就是冲你说的。**只有明确像下面几种才回 NO 或 WAIT**，\n拿不准一律 YES —— 你不吭声他是没有任何反馈的，不知道你是没听见还是不想理。"}

NO —— 明显不是跟你说
· 在打电话／跟屋里别人说（"喂？""你那边到了吗""妈我待会儿回"）
· 在向身边的朋友/同事介绍、演示或聊起你（用第三人称"他/它"说你，例："他不会听你的""他有声纹识别""这是我做的软件""这个是我要做的事情"），或一句话里明显是两人在一问一答（"你自己做的软件？哦对呀"）
· 在多人游戏里跟队友报点、指挥、资源分工或游戏内协作（无论射击架枪开团，还是双人种田/浇水/整理箱子/挖矿/盖房/做菜——凡是游戏世界内队友能做的事）
· 脱口而出的纯感叹/粗口吐槽，或对着视频/屋里别人随口接话（"我操真的假的""卧槽""这都十点了""这波太秀了"），没有点你也没有向你提明确需求
· 在念屏幕上的东西、读文档、跟着视频复述
· 明显的自言自语碎碎念（"哎呀这个怎么又报错了""完了完了"）——**注意：对你抱怨或向你求助也是跟你说，别搞混**
· 在哼歌、唱歌、拟声，或者是一串听不出意思的音节（"嘟嘟哒哩""啦啦咪哩""哒哒滴"）——字认出来了，连起来却不是一句话；
　 前面几句也是这种的，这句多半还是在哼。⚠ 回你话的"嗯""好""行"不算，那是 YES

WAIT —— 话【没说完】，他停下来想了一下，后半句还没说
· 断在半道上，单看这句不知道他要干嘛（"我在想要不要""那个，就是""所以我打算"）
· 结尾挂着连词或助词，后面明显还有（"然后""但是""因为""的话""要是"）
· ⚠ 只判【结构上没说完】。说完了的短句不算（"在吗""帮我看看""好累"都是 YES）；
　 抱怨、感叹、自言自语那几种归 NO，别混进来。

YES —— 其余全部
· 直接问你、使唤你、跟你聊天、跟你抱怨、叫你名字
· 明确要你做桌宠能做的事（查电脑蓝牙/系统设置/软件、桌面标注、查网页/攻略、控智能家居、查待办/日程/邮件/快递/天气/健康、设提醒等）
· 简短、口语、不完整、有错别字，但像在跟人搭话
${withCtx ? "· 接着上一轮你俩在聊的话题往下说（看下面最近对话）" : ""}

只回 YES 或 NO 或 WAIT，别的都不要。`;
};

export async function decideAddressedToMe(chat: JudgeChat, input: AddressedInput): Promise<AddressedVerdict> {
  try {
    const others = Boolean(input.othersAround || input.scene?.othersAround);
    const out = await chat({
      maxTokens: 4, temperature: 0,
      system: ADDRESSED_SYS(input.name, Boolean(input.recentCtx), others, input.scene),
      user: input.recentCtx
        ? `最近对话：\n${input.recentCtx}\n\n最新一句：${input.text}`
        : input.text,
    });
    const v = out.toUpperCase();
    if (v.includes("WAIT")) return "WAIT";
    return v.includes("NO") ? "NO" : "YES";
  } catch { return "YES"; }
}

export const MEDIA_REPLY_WINDOW_MS = 25_000;
const ADDRESS_MARK = /你|您|帮我|给我|替我|跟我说|告诉我/;

export const MEDIA_ECHO_WINDOW_MS = 3 * 60_000;
export function sharesWords(a: string, b: string): boolean {
  const grams = (s: string) => {
    const out = new Set<string>();
    for (const run of s.match(/[\u4e00-\u9fff]+/g) ?? []) for (let k = 0; k + 1 < run.length; k++) out.add(run.slice(k, k + 2));
    return out;
  };
  const B = grams(b);
  for (const g of grams(a)) if (B.has(g) && !COMMON_PAIR.test(g)) return true;
  return false;
}
const COMMON_PAIR = /[的了是在我你他她它这那个吗呢啊吧呀就也还都不有一]/;

const SMART_HOME_NOUN = /(?:台灯|桌灯|床头灯|吸顶灯|氛围灯|灯带|开关|插座|插排|充电站|空调|风扇|加湿器|净化器|智能家居|智能设备|新设备|灯)/;
const SMART_HOME_ACT = /(?:打开|开一下|开灯|关灯|熄灯|关掉|关闭|关一下|断电|通电|调亮|调暗|亮一点|暗一点|调暖|调冷|暖一点|冷一点|调到|调成|设为|设成|状态|开着吗|关着吗|亮度|色温|功率|多少瓦|几瓦|电量|在线吗|扫描|发现)/;
const LIGHT_SHORT_CMD = /^(?:请|麻烦|先|再)?(?:开灯|关灯|熄灯|把灯(?:打开|开一下|关了|关掉|关一下)|(?:把?灯|亮度|色温)?(?:调亮|调暗|亮一点|暗一点|调暖|调冷|暖一点|冷一点))(?:一点|一下)?(?:吧|呗|啊|呀)?[。！!？?]*$/;
const ASSISTANT_CMD = /(?:查(?:一?下)?|看(?:一?下|看)?|搜(?:一?下)?|翻(?:一?下)?|读(?:一?下)?|列(?:一?下)?|记(?:一?下)?|导(?:出|入)|扫描|打?开|启动|调出).{0,14}(?:待办|日程|课表|微信|聊天记录|邮件|提醒|便签|备忘|天气|屏幕时间|心率|睡眠|步数|快递|取件码|周报|月报|日报|复盘|功率|电量|状态|新设备|智能设备|智能家居|蓝牙(?:设备|设置|连接)?|系统设置|电脑设置|控制面板|任务管理器|设备管理器|声音设置|音频设备|显示设置|存储设置|网络连接|无线网络|计算器|截图工具|资源管理器|浏览器|控制台|攻略)/;
const PET_CAPABILITY_TARGET = /(?:蓝牙(?:设备|设置|连接|列表)?|系统设置|电脑设置|控制面板|任务管理器|设备管理器|声音设置|音频设备|耳机设置|显示设置|存储设置|网络连接|无线网络|计算器|截图工具|文件资源管理器|桌面标注|屏幕标注|指给我看|屏幕上|屏幕|屏目|页面上|页面里|网页版|网页里|浏览器|窗口上|窗顶|窗口|界面|客户端|任务栏|直播间|直播|投稿|标签页|弹窗|按钮|网易云|B站|哔哩哔哩|桌宠|形象|副屏|音量|亮度|录屏|隐私模式|实时答题|待办|日程|课表|有课|上课|微信消息|聊天记录|邮件|邮箱|快递|取件码|睡眠|心率|步数|周报|月报|日报|复盘|便签|备忘|天气|台灯|桌灯|床头灯|吸顶灯|氛围灯|灯带|充电站|插座|空调|智能家居)/i;
const PET_CAPABILITY_ACTION = /(?:我想|我要|想|帮我|给我|替我|请|麻烦|怎么|在哪|看(?:看|一下)?|查(?:查|一下)?|搜(?:搜|一下)?|找(?:找|一下)?|打?开|点(?:一下|开|击|掉)?|关(?:掉|闭|一下)?|调|设|换|切|坐|趴|隐藏|开启|退出|连了|有哪些|多少|几点|发了|到了没|记(?:一下|条)?|提醒)/;
const GAME_TEAMMATE_IN_GAME_RE = /(?:架(?:一?下|枪|住)|补枪|扔(?:把)?枪|拉我|救我|给(?:我)?(?:枪|雷|烟|闪|甲|血|蓝|点木头|点石头|点铁|材料)|A大|B大|中路|小道|包点|下包|拆包|开团|越塔|打龙|先锋|大龙|残血|丝血|漏了|点位|撤退|回防|转点|集合|跟我走|种田|种地|浇水|浇地|收菜|收获作物|整理箱子|放箱子|翻箱子|拿材料|砍树|撸树|挖矿|下矿|去矿洞|盖房|造房子|建家|做菜|切菜|上菜|洗盘子|钓鱼|喂鸡|挤奶|买种子|去镇上|一起睡|回家睡觉|分物资|缺木头|缺石头|缺铁)/;
const FUZZY_HOME_MEDIA_CUE = /(?:屋里|房间|桌上|这里|光线)?(?:太暗|好暗|有点暗|太黑|看不清|太亮|好亮|刺眼|晃眼)|(?:手机|电脑|平板|耳机)?(?:没电了|快没电|电量低|充一下电|充个电|开快充)|(?:准备睡|要睡了|去睡了)/;

export function looksLikePetOnlyCapability(text: string, deviceNames?: readonly string[]): boolean {
  const t = text.trim();
  if (!t || t.length > 48) return false;
  if (GAME_TEAMMATE_IN_GAME_RE.test(t)) return false;
  if (LIGHT_SHORT_CMD.test(t) || ASSISTANT_CMD.test(t)) return true;
  if (PET_CAPABILITY_TARGET.test(t) && PET_CAPABILITY_ACTION.test(t)) return true;
  if (SMART_HOME_ACT.test(t)) {
    if (SMART_HOME_NOUN.test(t)) return true;
    if (deviceNames?.some((n) => n.trim().length >= 2 && t.includes(n.trim()))) return true;
  }
  return false;
}

export function isMediaGuardCommand(text: string, deviceNames?: readonly string[]): boolean {
  const t = text.trim();
  if (!t || t.length > 48) return false;
  if (looksLikePetOnlyCapability(t, deviceNames)) return true;
  if (deviceNames?.length && FUZZY_HOME_MEDIA_CUE.test(t)) return true;
  return false;
}

const SOLO_EXCL_TOKEN = "(?:卧槽|我操|我去|靠|草|啊|呀|哎呀|哇|哇塞|牛逼|好家伙|笑死|完了|寄了|没了|空了|吓死我了|吓我一跳|真离谱|太离谱了|这也能空|差一点|好险|稳了|舒服|绝了)";
const SOLO_GAME_EXCLAMATION_RE = new RegExp(`^${SOLO_EXCL_TOKEN}(?:[，,、\\s]*${SOLO_EXCL_TOKEN})?[！!。~～啊呀哈嘿\\s]*$`);

export interface GameSpeechRouteInput {
  text: string;
  isOwner: boolean;
  gameVoiceMode: "none" | "solo_game" | "multiplayer_voice";
  gameTalkResult: "answer" | "request" | "follow" | "";
  deviceNames?: readonly string[];
}

export interface GameSpeechRouteDecision {
  route: "judge" | "banter" | "silent";
  refreshAnchor: boolean;
  why: string;
}

export function shouldRouteGameSpeechToJudge(input: GameSpeechRouteInput): GameSpeechRouteDecision {
  const t = (input.text || "").trim();
  if (!input.isOwner) {
    return { route: "silent", refreshAnchor: false, why: "非本人语音在游戏态静默" };
  }
  if (input.gameTalkResult) {
    return {
      route: "judge",
      refreshAnchor: input.gameTalkResult !== "follow",
      why: input.gameTalkResult === "answer" ? "在回它" : input.gameTalkResult === "request" ? "让它办事" : "接着跟它说",
    };
  }
  if (looksLikePetOnlyCapability(t, input.deviceNames)) {
    return {
      route: "judge",
      refreshAnchor: true,
      why: "命中桌宠专属能力（队友做不了）",
    };
  }
  if (input.gameVoiceMode === "solo_game") {
    const isShortExclaim = t.length <= 10 && !/[?？吗呢啥什么怎么哪几]/.test(t) && SOLO_GAME_EXCLAMATION_RE.test(t);
    if (isShortExclaim) {
      return { route: "banter", refreshAnchor: false, why: "单人游戏短促感叹，交随身吐槽看要不要接梗" };
    }
    return { route: "judge", refreshAnchor: false, why: "单人游戏无真人队友，交情境对象闸判断" };
  }
  return { route: "silent", refreshAnchor: false, why: "多人游戏且像在跟队友说" };
}

export function mediaGuard(
  v: AddressedVerdict,
  i: { media: string; text: string; name: string; sincePetSpokeMs: number; petLastLine?: string; deviceNames?: readonly string[]; soloGame?: boolean },
): { verdict: AddressedVerdict; why?: string } {
  if (!i.media || v !== "YES") return { verdict: v };
  if ((i.name && i.text.includes(i.name)) || ADDRESS_MARK.test(i.text) || isMediaGuardCommand(i.text, i.deviceNames)) return { verdict: v };
  if (i.soloGame && !SOLO_GAME_EXCLAMATION_RE.test(i.text.trim())) return { verdict: v };
  if (i.sincePetSpokeMs < MEDIA_REPLY_WINDOW_MS) return { verdict: v };
  if (i.petLastLine && i.sincePetSpokeMs < MEDIA_ECHO_WINDOW_MS && sharesWords(i.text, i.petLastLine)) return { verdict: v };
  const ago = Number.isFinite(i.sincePetSpokeMs) ? `离它上次开口 ${Math.round(i.sincePetSpokeMs / 1000)} 秒` : "它这阵子没开过口";
  return { verdict: "NO", why: `${i.media}，这句没冲着它、${ago}` };
}

export function groupMediaHush(d: GroupReply, i: { isOwner: boolean; media: string }): GroupReply {
  return d === "BACKCHANNEL" && !i.isOwner && !!i.media ? "SILENT" : d;
}

export const BARGE_IN_STREAK_LIMIT = 2;
export const BARGE_IN_WINDOW_MS = 90_000;

const THIRD_PERSON_ABOUT_PET = /(?:他|它)(?:不会|不|能|会|有|在|只|就是).{0,10}(?:听你|声纹|声音识别|语音识别|听不见|听得懂|认的是|回你|插嘴|接话|联网)|(?:这是|是我)(?:我)?(?:自己|另外)做的(?:一个)?(?:软件|桌宠|助手|系统|程序)|(?:你自己做的|你的电脑有).{0,12}(?:对呀|对啊|是的|嗯对)/;
const NARRATIVE_NOISE_CUE = /他说|我说|不是.{0,8}吗|没听清|不会听|哼哼|为什么|刚才不是/;
const DIRECT_REQUEST_HEAD = /^(?:请|麻烦|先|再|顺便|顺手|那个|呃|嗯)?(?:帮我|给我|替我|查一?下|看一?下|搜一?下|翻一?下|记一?下|提醒我)/;

export function isTalkingAboutPetToOther(text: string): boolean {
  const t = text.trim();
  return Boolean(t) && THIRD_PERSON_ABOUT_PET.test(t);
}

export function isDirectNearbyCommand(text: string, name: string, deviceNames?: readonly string[]): boolean {
  const t = text.trim();
  if (!t) return false;
  if (name && t.includes(name)) return true;
  if (isTalkingAboutPetToOther(t) || NARRATIVE_NOISE_CUE.test(t)) return false;
  if (isMediaGuardCommand(t, deviceNames)) return true;
  if (t.length <= 28 && DIRECT_REQUEST_HEAD.test(t) && !/[他她它]/.test(t)) return true;
  return false;
}

export function shouldBypassGroupSilenceForOwnerCommand(input: {
  text: string;
  petName: string;
  deviceNames?: readonly string[];
  hasDirectVoiceCapability?: boolean;
}): boolean {
  const t = input.text.trim();
  if (!t) return false;
  if (isTalkingAboutPetToOther(t) || NARRATIVE_NOISE_CUE.test(t)) return false;
  if (input.hasDirectVoiceCapability) return true;
  return isDirectNearbyCommand(t, input.petName, input.deviceNames);
}

export function nearbyConversationGuard(
  v: AddressedVerdict,
  i: { text: string; name: string; othersAround: boolean; bargeInStreak: number; deviceNames?: readonly string[] },
): { verdict: AddressedVerdict; why?: string } {
  if (v !== "YES") return { verdict: v };
  if (isTalkingAboutPetToOther(i.text)) {
    return { verdict: "NO", why: "像在向身边人用第三人称介绍/聊起桌宠" };
  }
  const active = i.othersAround || i.bargeInStreak >= BARGE_IN_STREAK_LIMIT;
  if (!active) return { verdict: v };
  if (isDirectNearbyCommand(i.text, i.name, i.deviceNames)) return { verdict: v };
  return {
    verdict: "NO",
    why: i.othersAround
      ? "身边刚听到别人说话，且这句不是直接点名或明确指令"
      : `连续 ${i.bargeInStreak} 轮回复刚开口就被打断，像在跟身边人持续交谈且非明确指令`,
  };
}

export const ADDRESSED_OPTIONS = ["YES", "NO", "WAIT"] as const;
