import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { embedBatch, embedReady, VEC_DIM } from "../embed";
import { modelPath } from "../paths";
import { isHypotheticalOrNarrativeCommand } from "../systemHotwords";
import type { PlannedAction } from "../selfControl/dispatcher";
import type { VoiceControlIntent } from "../voiceSettings";
import type { VoiceCapabilityIntent } from "../voice/voiceCapabilities";
import type { HabitPolarity } from "./habitCache";
import {
  loadLinearHeadFromDisk,
  NONE_CLASS_LABEL,
  predictLinearHead,
  type LoadedLinearHead,
} from "./linearHead";
import type { ActCap, ReadCap } from "./vocab";

export interface SemanticDomainSpec {
  id: string;
  label: string;
  fastDirect: boolean;
  routeCap?: ReadCap | ActCap;
  prototypes: readonly string[];
}

export const SEMANTIC_DOMAINS: readonly SemanticDomainSpec[] = [
  {
    id: "pc.volume",
    label: "电脑音量控制",
    fastDirect: true,
    prototypes: [
      "音量大一点",
      "声音小一点",
      "太吵了轻点",
      "听不清调响一点",
      "把电脑静音",
      "取消系统静音",
      "电脑声儿太大了",
      "声音放轻点",
      "把声音调高点",
      "音箱太响了降一点",
    ],
  },
  {
    id: "pc.brightness",
    label: "屏幕亮度控制",
    fastDirect: true,
    prototypes: [
      "屏幕太亮了好刺眼",
      "屏幕太暗了看不清",
      "调暗一点屏幕",
      "把亮度调高一点",
      "有点晃眼暗一点",
      "太黑了亮一点",
      "屏幕亮度调到一半",
      "显示器背光太刺眼了",
    ],
  },
  {
    id: "pc.media",
    label: "音乐媒体与快捷系统控制",
    fastDirect: true,
    prototypes: [
      "下一首歌",
      "切到上一首",
      "音乐暂停一下",
      "继续播放音乐",
      "把歌切了换一首",
      "把电脑锁屏",
      "显示桌面全部最小化",
    ],
  },
  {
    id: "avatar.dock",
    label: "桌宠贴边避让与现身",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "你挡住我写代码了",
      "你遮住我屏幕了靠边站",
      "先躲到边上去",
      "让一让别挡着字",
      "先贴边藏起来",
      "先闪开一下挡视线了",
      "你可以出来了别藏着了",
      "从边上露个脸回来吧",
    ],
  },
  {
    id: "avatar.visible",
    label: "彻底隐藏或显示桌宠形象与角色",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "把桌宠形象彻底隐藏起来",
      "隐藏角色先别显示",
      "暂时隐身消失一下",
      "把桌宠形象重新开启显示",
      "显示角色让人物模型出来",
      "让人物模型现身出来",
    ],
  },
  {
    id: "avatar.scale",
    label: "桌宠体型缩放",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "桌宠体型太大了缩小一点",
      "你个头太小了放大一点",
      "形象稍微变小些",
      "人物模型再大一号",
    ],
  },
  {
    id: "avatar.perch",
    label: "桌宠窗口顶边栖息",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "趴到当前窗口顶边去",
      "跳到窗口上面坐着看我",
      "到窗口上沿探头",
      "从窗口顶上跳下来吧",
    ],
  },
  {
    id: "avatar.position",
    label: "桌宠归位与收敛停闹",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "别闹了乖乖回到原位",
      "老实待着别乱动了",
      "挪到屏幕右下角去",
      "移到左边角落别居中",
    ],
  },
  {
    id: "pet.activity",
    label: "桌宠活跃度与静谧度",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "让我清静会儿别老动来动去",
      "你太闹腾了安静一点",
      "别那么话痨克制点",
      "活跃度调高点活泼一些",
      "多动动别死气沉沉的",
      "活跃度恢复默认",
    ],
  },
  {
    id: "pet.mute",
    label: "桌宠语音静音与恢复说话",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "桌宠先闭嘴别出声",
      "你静音一下别念出来",
      "别说话了只打字",
      "可以出声说话了取消静音",
    ],
  },
  {
    id: "pet.privacy",
    label: "隐私模式开关",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "开启隐私模式别录屏幕",
      "先进入隐私保护状态",
      "关掉隐私模式恢复正常",
    ],
  },
  {
    id: "pet.console",
    label: "控制台打开与主题切换",
    fastDirect: true,
    routeCap: "self_control",
    prototypes: [
      "控制台换成深色暗黑主题",
      "控制台切换成浅色亮色模式",
      "打开桌宠管理控制台",
      "让我看看设置面板",
    ],
  },
  {
    id: "cap.self_control",
    label: "桌宠与控制台高级自我操控",
    fastDirect: false,
    routeCap: "self_control",
    prototypes: [
      "换成别的角色形象",
      "你语速太快了慢一点",
      "换个声音音色听听",
      "把随身吐槽关掉",
      "开启隔空手势操控",
      "查看当前核心设置状态",
      "撤销刚才改的设置",
      "把自动备份打开",
      "调整每日预算上限",
      "打开桌前常驻视觉",
    ],
  },
  {
    id: "cap.skydive",
    label: "桌面与浏览器视觉手眼直操",
    fastDirect: false,
    routeCap: "skydive",
    prototypes: [
      "帮我点击浏览器里的这个按钮",
      "把屏幕上弹出来的广告关掉",
      "打开浏览器顺手搜一下这个词",
      "在当前网页里点进去看看",
      "帮我往下滚动翻页",
      "把刚才打错的字改一下重新搜",
      "点一下任务栏上的浏览器图标",
      "切换到旁边那个标签页",
    ],
  },
  {
    id: "cap.dsh",
    label: "本机文件代码与命令执行",
    fastDirect: false,
    routeCap: "dsh",
    prototypes: [
      "帮我在磁盘建个文件夹整理文档",
      "把这个表格转换成另一个格式",
      "帮我写个脚本修一下报错",
      "把这份长材料整理成演示稿提纲",
      "用Playwright浏览器抓取网页正文",
      "帮我安装配置这个软件环境",
    ],
  },
  {
    id: "cap.open",
    label: "打开应用或网站",
    fastDirect: false,
    routeCap: "open",
    prototypes: [
      "帮我打开微信客户端",
      "启动网易云音乐",
      "打开计算器算个数",
      "开一下视频网站看看",
      "启动记事本",
    ],
  },
  {
    id: "cap.search",
    label: "联网搜索公开事实",
    fastDirect: false,
    routeCap: "search",
    prototypes: [
      "查一下明天上海天气怎么样",
      "最近有什么新发布的热门游戏",
      "帮我搜一下这个名词是什么意思",
      "今天美元兑人民币汇率多少",
      "昨晚比赛的比分结果是什么",
    ],
  },
  {
    id: "cap.wechat_read",
    label: "读取微信聊天与群消息",
    fastDirect: false,
    routeCap: "wechat_read",
    prototypes: [
      "看看微信群里今天说了啥",
      "刚才微信上有没有人找我",
      "帮我翻一下聊天记录确认时间",
      "那个群里通知了什么事",
    ],
  },
  {
    id: "cap.people_card",
    label: "聊天要点卡与沟通建议",
    fastDirect: false,
    routeCap: "people_card",
    prototypes: [
      "等会要找同事谈事聊点啥好",
      "这条请假消息怎么回复比较得体",
      "跟那边怎么沟通推进这件事",
    ],
  },
  {
    id: "cap.files_read",
    label: "本机文件索引查找",
    fastDirect: false,
    routeCap: "files_read",
    prototypes: [
      "上次下载的那份PDF文件放哪了",
      "桌面上有没有开题报告文档",
      "我最近修改过哪些本地文件",
      "找一下包含报销明细的表格",
    ],
  },
  {
    id: "cap.rana_read",
    label: "查询个人收藏视频与文章",
    fastDirect: false,
    routeCap: "rana_read",
    prototypes: [
      "找一下我之前收藏的那个教学视频",
      "我存过的那篇公众号文章写了啥",
      "我收藏夹里有没有讲剪辑技巧的",
    ],
  },
  {
    id: "cap.look",
    label: "截屏理解当前画面",
    fastDirect: false,
    routeCap: "look",
    prototypes: [
      "帮我看看我屏幕上这个报错啥意思",
      "我现在看的这页写的什么内容",
      "瞅一眼画面里这个图表",
    ],
  },
  {
    id: "cap.observed_read",
    label: "回顾会议课堂视频见闻",
    fastDirect: false,
    routeCap: "observed_read",
    prototypes: [
      "早上那场讲座提到了什么要点",
      "刚才视频里推荐的书叫什么名字",
      "刚才开会有没有提到我的任务",
    ],
  },
  {
    id: "cap.worklog_read",
    label: "查询之前交代过的任务进度",
    fastDirect: false,
    routeCap: "worklog_read",
    prototypes: [
      "之前让你整理的文档弄好了吗",
      "刚才后台跑的任务结果怎么样了",
      "上次生成的文件存在哪个路径了",
    ],
  },
  {
    id: "cap.game_teammate",
    label: "联机游戏陪玩与分工",
    fastDirect: false,
    routeCap: "game_teammate",
    prototypes: [
      "一起来玩星露谷种地吧",
      "陪我去我的世界开荒挖矿",
      "游戏里别闲着去帮忙砍点木头",
      "不玩了先关闭联机队友吧",
    ],
  },
];

export const NONE_PROTOTYPES: readonly string[] = [
  "今天好累啊想早点休息",
  "哈哈笑死我了太有意思了",
  "晚安早点睡吧",
  "午饭吃什么好呢",
  "你觉得我该怎么办",
  "周末过得真快啊",
  "天气真不错心情很好",
  "这个电影剧情好感人",
  "刚下班终于回到家了",
  "谢谢你陪我聊天",
  "没啥事就是随便聊聊",
  "吃饱了有点撑",
  "有点饿了想点外卖",
  "太难了写不动了",
  "外面装修电钻声太吵了",
  "楼上邻居说话声音太大了",
  "今天中午太阳好刺眼",
  "外面天好黑要下雨了",
  "我室友游戏声音开得好大",
  "朋友昨天换了个新头像",
  "微信怎么又推送更新了",
  "我的电脑屏幕有点脏了",
  "手机快没电了充会儿电",
  "别人说的我都听不清",
  "教室里好吵学不进去",
  "他整天坐在窗户边发呆",
  "这个游戏里角色隐身技能太强了",
  "什么是隐私模式和语音路由",
  "活跃度这个功能有什么用",
  "如果我让你把屏幕调暗会怎么样",
];

const CACHE_VERSION = "v1";
const CACHE_FILE = modelPath("tfjs-cache", `semantic-router-${CACHE_VERSION}.bin`);

interface IndexedProto {
  domainIdx: number;
  text: string;
}

let protoIndex: IndexedProto[] = [];
let protoMatrix: Float32Array | null = null;
let protoDim = VEC_DIM;
let ready = false;
let warmingPromise: Promise<boolean> | null = null;
let activeLinearHead: LoadedLinearHead | null = null;

export const SEMANTIC_CLASS_LABELS: readonly string[] = [
  ...SEMANTIC_DOMAINS.map((d) => d.id),
  NONE_CLASS_LABEL,
];

export function linearHeadReady(): boolean {
  return activeLinearHead !== null;
}

export function reloadLinearHead(customPaths?: readonly string[]): boolean {
  activeLinearHead = loadLinearHeadFromDisk(SEMANTIC_CLASS_LABELS, customPaths);
  return activeLinearHead !== null;
}

export function setLinearHeadForTest(head: LoadedLinearHead | null): void {
  activeLinearHead = head;
}

function buildProtoList(): IndexedProto[] {
  const list: IndexedProto[] = [];
  for (let d = 0; d < SEMANTIC_DOMAINS.length; d++) {
    for (const p of SEMANTIC_DOMAINS[d].prototypes) {
      list.push({ domainIdx: d, text: p });
    }
  }
  for (const n of NONE_PROTOTYPES) {
    list.push({ domainIdx: -1, text: n });
  }
  return list;
}

function manifestHash(list: readonly IndexedProto[]): string {
  const h = crypto.createHash("sha256");
  h.update(`${CACHE_VERSION}|${VEC_DIM}|${list.length}|`);
  for (const item of list) h.update(`${item.domainIdx}:${item.text}\n`);
  return h.digest("hex");
}

function tryLoadCache(expectedHash: string, expectedCount: number): Float32Array | null {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    const raw = fs.readFileSync(CACHE_FILE);
    const headerLen = 4 + 64 + 4 + 4;
    if (raw.byteLength < headerLen) return null;
    if (raw.subarray(0, 4).toString("ascii") !== "PSRV") return null;
    const hash = raw.subarray(4, 68).toString("ascii");
    if (hash !== expectedHash) return null;
    const count = raw.readUInt32LE(68);
    const dim = raw.readUInt32LE(72);
    if (count !== expectedCount || dim !== VEC_DIM) return null;
    const expectedBytes = headerLen + count * dim * 4;
    if (raw.byteLength !== expectedBytes) return null;
    const aligned = new ArrayBuffer(count * dim * 4);
    new Uint8Array(aligned).set(raw.subarray(headerLen));
    return new Float32Array(aligned);
  } catch {
    return null;
  }
}

function saveCache(hash: string, count: number, dim: number, mat: Float32Array): void {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const header = Buffer.alloc(76);
    header.write("PSRV", 0, "ascii");
    header.write(hash, 4, "ascii");
    header.writeUInt32LE(count, 68);
    header.writeUInt32LE(dim, 72);
    const payload = Buffer.from(mat.buffer, mat.byteOffset, mat.byteLength);
    const tmp = `${CACHE_FILE}.tmp`;
    fs.writeFileSync(tmp, Buffer.concat([header, payload]));
    fs.renameSync(tmp, CACHE_FILE);
  } catch {  }
}

export function semanticRouterReady(): boolean {
  return ready && protoMatrix !== null && protoIndex.length > 0;
}

export async function warmSemanticRouter(
  customBatchEmbed?: (texts: readonly string[]) => Promise<(Float32Array | null)[]>,
  opts?: { skipDiskCache?: boolean },
): Promise<boolean> {
  if (ready && !customBatchEmbed) return true;
  if (warmingPromise && !customBatchEmbed) return warmingPromise;

  const job = (async () => {
    const list = buildProtoList();
    const hash = manifestHash(list);

    if (!opts?.skipDiskCache && !customBatchEmbed) {
      const cached = tryLoadCache(hash, list.length);
      if (cached) {
        protoIndex = list;
        protoMatrix = cached;
        protoDim = VEC_DIM;
        ready = true;
        const headLoaded = reloadLinearHead();
        console.log(`[语义路由] 磁盘缓存秒加载（${SEMANTIC_DOMAINS.length} 域 / ${list.length} 原型，${(cached.byteLength / 1024).toFixed(0)} KB${headLoaded ? " + 0.05ms线性头" : ""}）`);
        return true;
      }
    }

    if (!customBatchEmbed && !embedReady()) return false;
    const t0 = Date.now();
    const embedder = customBatchEmbed ?? embedBatch;
    const vecs = await embedder(list.map((x) => x.text));
    const firstValid = vecs.find((v): v is Float32Array => v !== null && v.length > 0);
    if (!firstValid) return false;

    const dim = firstValid.length;
    const mat = new Float32Array(list.length * dim);
    let validCount = 0;
    for (let i = 0; i < list.length; i++) {
      const v = vecs[i];
      if (!v || v.length !== dim) continue;
      mat.set(v, i * dim);
      validCount++;
    }
    if (validCount < Math.floor(list.length * 0.8)) return false;

    protoIndex = list;
    protoMatrix = mat;
    protoDim = dim;
    ready = true;
    if (!opts?.skipDiskCache && !customBatchEmbed && dim === VEC_DIM) {
      saveCache(hash, list.length, dim, mat);
    }
    const headLoaded = !customBatchEmbed ? reloadLinearHead() : false;
    console.log(`[语义路由] 原型库预热完成（${SEMANTIC_DOMAINS.length} 域 / ${validCount} 原型，${Date.now() - t0}ms${headLoaded ? " + 0.05ms线性头" : ""}）`);
    return true;
  })();

  if (!customBatchEmbed) {
    warmingPromise = job;
    try {
      return await job;
    } finally {
      warmingPromise = null;
    }
  }
  return job;
}

export function resetSemanticRouterForTest(): void {
  protoIndex = [];
  protoMatrix = null;
  protoDim = VEC_DIM;
  ready = false;
  warmingPromise = null;
  activeLinearHead = null;
}

const THIRD_PARTY_ENV_RE =
  /(?:外面|楼上|楼下|隔壁|窗外|大街|马路|装修|施工|电钻|邻居|室友|同学|朋友|老师|太阳|阳光|天气|下雨|天黑|别人|游戏里|电影里|视频里|微信里|手机里|教室里|请问|有什么变化|什么区别|原理是什么)/;
const COMPOUND_MULTI_RE =
  /[，,；;]|(?:并且|顺便|然后|同时|另外|还有|再把|再帮我|再给我|并把|也把)/;

function parseCnPercentInt(raw: string): number | null {
  const s = raw.trim();
  if (/^\d{1,3}$/.test(s)) return Number(s);
  if (s === "一百" || s === "百") return 100;
  const map: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  if (s in map) return map[s];
  if (s.startsWith("十")) {
    const o = map[s.slice(1)];
    return o !== undefined ? 10 + o : null;
  }
  const idx = s.indexOf("十");
  if (idx > 0) {
    const t = map[s.slice(0, idx)];
    const r = s.slice(idx + 1);
    const o = r ? map[r] : 0;
    if (t !== undefined && o !== undefined) return t * 10 + o;
  }
  return null;
}

function parsePercentOrSmallNumber(text: string): number | null {
  const m = /(?:调到|设为|设成|放到|变成|改到|百分之)\s*(?:百分之)?\s*([零〇一二两三四五六七八九十百\d]{1,4})\s*%?/.exec(text);
  if (m) {
    const n = parseCnPercentInt(m[1]);
    if (n !== null && Number.isFinite(n) && n >= 0 && n <= 100) return n;
  }
  if (/一半|百分之五十/.test(text)) return 50;
  if (/拉满|最大|最高|满格|百分之百/.test(text)) return 100;
  return null;
}

export type MaterializedDirectAction =
  | { kind: "voice_cap"; intent: VoiceCapabilityIntent; domainId: string; polarity: HabitPolarity; paramHint?: string }
  | { kind: "voice_ctrl"; intent: VoiceControlIntent; domainId: string; polarity: HabitPolarity; paramHint?: string }
  | { kind: "self_ctrl"; actions: PlannedAction[]; domainId: string; polarity: HabitPolarity; paramHint?: string; label: string };

export function resolveDomainPolarityAction(
  domainId: string,
  rawText: string,
  forcedPolarity?: HabitPolarity,
  paramHint?: string,
): MaterializedDirectAction | null {
  const t = String(rawText || "").trim();
  if (!t) return null;

  const has = (re: RegExp) => re.test(t);

  switch (domainId) {
    case "pc.volume": {
      if (forcedPolarity === "mute") {
        return { kind: "voice_cap", intent: { kind: "pc_volume", op: "mute", mutating: true, label: "电脑系统静音" }, domainId, polarity: "mute" };
      }
      if (forcedPolarity === "unmute") {
        return { kind: "voice_cap", intent: { kind: "pc_volume", op: "unmute", mutating: true, label: "取消电脑静音" }, domainId, polarity: "unmute" };
      }
      if (forcedPolarity === "down") {
        return { kind: "voice_cap", intent: { kind: "pc_volume", op: "delta", value: -15, mutating: true, label: "调低电脑音量" }, domainId, polarity: "down" };
      }
      if (forcedPolarity === "up") {
        return { kind: "voice_cap", intent: { kind: "pc_volume", op: "delta", value: 15, mutating: true, label: "调高电脑音量" }, domainId, polarity: "up" };
      }
      const num = parsePercentOrSmallNumber(t);
      if (num !== null) {
        return { kind: "voice_cap", intent: { kind: "pc_volume", op: "set", value: num, mutating: true, label: `把电脑音量调到 ${num}%` }, domainId, polarity: "none" };
      }
      const isUnmute = has(/取消静音|恢复声音|声音打开|开声音/);
      const isMute = !isUnmute && has(/静音|消音|关掉声音|声音关了|把声音关/);
      if (isUnmute) return { kind: "voice_cap", intent: { kind: "pc_volume", op: "unmute", mutating: true, label: "取消电脑静音" }, domainId, polarity: "unmute" };
      if (isMute) return { kind: "voice_cap", intent: { kind: "pc_volume", op: "mute", mutating: true, label: "电脑系统静音" }, domainId, polarity: "mute" };
      const isQuery = has(/多少|多大|现在音量|当前音量/);
      if (isQuery) return { kind: "voice_cap", intent: { kind: "pc_volume", op: "get", mutating: false, label: "查看电脑音量" }, domainId, polarity: "query" };
      const isDown = has(/太吵|吵死|震得慌|震耳|太大|太响|刺耳|有点吵|有点响|小一?点|轻一?点|调低|降低|调小|减小|降一?点|放轻/);
      const isUp = has(/听不太?清|听不到|听不见|太小|太轻|有点小|有点轻|声儿小|大一?点|响一?点|调高|提高|调大|增大|升一?点|放响/);
      if (isDown && !isUp) return { kind: "voice_cap", intent: { kind: "pc_volume", op: "delta", value: -15, mutating: true, label: "调低电脑音量" }, domainId, polarity: "down" };
      if (isUp && !isDown) return { kind: "voice_cap", intent: { kind: "pc_volume", op: "delta", value: 15, mutating: true, label: "调高电脑音量" }, domainId, polarity: "up" };
      return null;
    }

    case "pc.brightness": {
      if (forcedPolarity === "down") {
        return { kind: "voice_cap", intent: { kind: "pc_brightness", op: "delta", value: -20, mutating: true, label: "调暗屏幕亮度" }, domainId, polarity: "down" };
      }
      if (forcedPolarity === "up") {
        return { kind: "voice_cap", intent: { kind: "pc_brightness", op: "delta", value: 20, mutating: true, label: "调亮屏幕亮度" }, domainId, polarity: "up" };
      }
      const num = parsePercentOrSmallNumber(t);
      if (num !== null) {
        return { kind: "voice_cap", intent: { kind: "pc_brightness", op: "set", value: num, mutating: true, label: `把屏幕亮度调到 ${num}%` }, domainId, polarity: "none" };
      }
      if (has(/多少|多亮|现在亮度|当前亮度/)) {
        return { kind: "voice_cap", intent: { kind: "pc_brightness", op: "get", mutating: false, label: "查看屏幕亮度" }, domainId, polarity: "query" };
      }
      const isDown = has(/太亮|刺眼|晃眼|闪眼|有点亮|有点刺眼|暗一?点|调暗|调低|降低|小一?点|降一?点/);
      const isUp = has(/太暗|太黑|黑漆漆|看不太?清|有点暗|有点黑|亮一?点|调亮|拉亮|调高|提高|大一?点|升一?点/);
      if (isDown && !isUp) return { kind: "voice_cap", intent: { kind: "pc_brightness", op: "delta", value: -20, mutating: true, label: "调暗屏幕亮度" }, domainId, polarity: "down" };
      if (isUp && !isDown) return { kind: "voice_cap", intent: { kind: "pc_brightness", op: "delta", value: 20, mutating: true, label: "调亮屏幕亮度" }, domainId, polarity: "up" };
      return null;
    }

    case "pc.media": {
      if (paramHint === "media_next" || has(/下一首|切歌|换一首|跳下一首/)) {
        return { kind: "voice_cap", intent: { kind: "pc_media", action: "media_next", mutating: true, label: "切换下一首" }, domainId, polarity: "on", paramHint: "media_next" };
      }
      if (paramHint === "media_prev" || has(/上一首|回上一首/)) {
        return { kind: "voice_cap", intent: { kind: "pc_media", action: "media_prev", mutating: true, label: "切换上一首" }, domainId, polarity: "on", paramHint: "media_prev" };
      }
      if (paramHint === "media_play_pause" || has(/暂停|继续播|播放|别放了|停一下歌/)) {
        return { kind: "voice_cap", intent: { kind: "pc_media", action: "media_play_pause", mutating: true, label: "播放/暂停媒体" }, domainId, polarity: "on", paramHint: "media_play_pause" };
      }
      if (paramHint === "lock_pc" || has(/锁屏|锁定电脑/)) {
        return { kind: "voice_cap", intent: { kind: "pc_media", action: "lock_pc", mutating: true, label: "锁定电脑屏幕" }, domainId, polarity: "on", paramHint: "lock_pc" };
      }
      if (paramHint === "show_desktop" || has(/显示桌面|返回桌面|看桌面|全部最小化/)) {
        return { kind: "voice_cap", intent: { kind: "pc_media", action: "show_desktop", mutating: true, label: "显示桌面" }, domainId, polarity: "on", paramHint: "show_desktop" };
      }
      return null;
    }

    case "avatar.dock": {
      if (forcedPolarity === "on") {
        return { kind: "voice_ctrl", intent: { kind: "docked", on: true, safety: true, label: "贴边避让收起" }, domainId, polarity: "on" };
      }
      if (forcedPolarity === "off") {
        return { kind: "voice_ctrl", intent: { kind: "docked", on: false, safety: false, label: "从贴边恢复现身" }, domainId, polarity: "off" };
      }
      const isUndock = has(/出来|回来|露脸|露个脸|现身|别藏|别躲|不要藏|不要躲/);
      const isDock = has(/(?:挡住|遮住|挡着|遮着|靠边|让一让|让开|闪开|退下|贴边|收起来|避让|挡视线|挪开|边上去)|(?<!别|不要|不用)(?:躲|藏)/);
      if (isDock && !isUndock) {
        const side = has(/左/) ? "left" : has(/右/) ? "right" : undefined;
        return { kind: "voice_ctrl", intent: { kind: "docked", on: true, ...(side ? { side } : {}), safety: true, label: "贴边避让收起" }, domainId, polarity: "on" };
      }
      if (isUndock && !isDock) {
        return { kind: "voice_ctrl", intent: { kind: "docked", on: false, safety: false, label: "从贴边恢复现身" }, domainId, polarity: "off" };
      }
      return null;
    }

    case "avatar.visible": {
      if (forcedPolarity === "off") {
        return { kind: "self_ctrl", actions: [{ id: "avatar.visible", params: { visible: false } }], domainId, polarity: "off", label: "彻底隐藏桌宠角色" };
      }
      if (forcedPolarity === "on") {
        return { kind: "self_ctrl", actions: [{ id: "avatar.visible", params: { visible: true } }], domainId, polarity: "on", label: "重新显示桌宠角色" };
      }
      const isHide = has(/隐藏|隐身|关掉|关闭|消失|收掉|藏起/);
      const isShow = has(/开启|显示|现实|现示|现身|恢复|重新显示|出来/);
      if (isHide && !isShow) {
        return { kind: "self_ctrl", actions: [{ id: "avatar.visible", params: { visible: false } }], domainId, polarity: "off", label: "彻底隐藏桌宠角色" };
      }
      if (isShow && !isHide) {
        return { kind: "self_ctrl", actions: [{ id: "avatar.visible", params: { visible: true } }], domainId, polarity: "on", label: "重新显示桌宠角色" };
      }
      return null;
    }

    case "avatar.scale": {
      if (forcedPolarity === "down") {
        return { kind: "voice_ctrl", intent: { kind: "resize", mode: "smaller", safety: false, label: "缩小桌宠体型" }, domainId, polarity: "down" };
      }
      if (forcedPolarity === "up") {
        return { kind: "voice_ctrl", intent: { kind: "resize", mode: "bigger", safety: false, label: "放大桌宠体型" }, domainId, polarity: "up" };
      }
      if (forcedPolarity === "reset" || has(/恢复默认|恢复正常|默认大小|还原大小/)) {
        return { kind: "voice_ctrl", intent: { kind: "resize", mode: "reset", safety: false, label: "恢复桌宠默认大小" }, domainId, polarity: "reset" };
      }
      const isSmall = has(/太大|缩小|变小|小一?点|小些|小一号/);
      const isBig = has(/太小|放大|变大|大一?点|大些|大一号/);
      if (isSmall && !isBig) return { kind: "voice_ctrl", intent: { kind: "resize", mode: "smaller", safety: false, label: "缩小桌宠体型" }, domainId, polarity: "down" };
      if (isBig && !isSmall) return { kind: "voice_ctrl", intent: { kind: "resize", mode: "bigger", safety: false, label: "放大桌宠体型" }, domainId, polarity: "up" };
      return null;
    }

    case "avatar.perch": {
      if (forcedPolarity === "off") {
        return { kind: "self_ctrl", actions: [{ id: "avatar.perch", params: { on: false } }], domainId, polarity: "off", label: "从窗口顶边下来" };
      }
      if (forcedPolarity === "on") {
        return { kind: "self_ctrl", actions: [{ id: "avatar.perch", params: { on: true } }], domainId, polarity: "on", label: "开启窗口顶边栖息" };
      }
      const isOff = has(/下来|别趴|别坐|不要趴|不要坐|取消栖息|关闭栖息|关掉栖息/);
      const isOn = has(/(?:窗顶|窗口上|探头)|(?<!别|不要|不用|取消|关闭|关掉)(?:趴|坐|蹲|跳到|栖息)/);
      if (isOff && !isOn) return { kind: "self_ctrl", actions: [{ id: "avatar.perch", params: { on: false } }], domainId, polarity: "off", label: "从窗口顶边下来" };
      if (isOn && !isOff) return { kind: "self_ctrl", actions: [{ id: "avatar.perch", params: { on: true } }], domainId, polarity: "on", label: "开启窗口顶边栖息" };
      return null;
    }

    case "avatar.position": {
      if (forcedPolarity === "reset" || has(/原位|归位|老实|别闹|别乱动|消停/)) {
        return { kind: "voice_ctrl", intent: { kind: "meta_calm_restore", restoreLight: false, restorePosition: true, safety: true, label: "回到原位并安静待着" }, domainId, polarity: "reset" };
      }
      if (has(/左上/)) return { kind: "voice_ctrl", intent: { kind: "move_anchor", anchor: "top_left", safety: false, label: "移到左上角" }, domainId, polarity: "on", paramHint: "top_left" };
      if (has(/右上/)) return { kind: "voice_ctrl", intent: { kind: "move_anchor", anchor: "top_right", safety: false, label: "移到右上角" }, domainId, polarity: "on", paramHint: "top_right" };
      if (has(/左下/)) return { kind: "voice_ctrl", intent: { kind: "move_anchor", anchor: "bottom_left", safety: false, label: "移到左下角" }, domainId, polarity: "on", paramHint: "bottom_left" };
      if (has(/右下/)) return { kind: "voice_ctrl", intent: { kind: "move_anchor", anchor: "bottom_right", safety: false, label: "移到右下角" }, domainId, polarity: "on", paramHint: "bottom_right" };
      return null;
    }

    case "pet.activity": {
      if (forcedPolarity === "down") {
        return { kind: "self_ctrl", actions: [{ id: "activity.level", params: { level: "down" } }], domainId, polarity: "down", label: "调低活跃度更安静" };
      }
      if (forcedPolarity === "up") {
        return { kind: "self_ctrl", actions: [{ id: "activity.level", params: { level: "up" } }], domainId, polarity: "up", label: "调高活跃度更活泼" };
      }
      if (forcedPolarity === "reset" || has(/恢复默认|恢复正常|默认活跃度/)) {
        return { kind: "self_ctrl", actions: [{ id: "activity.level", params: { level: "normal" } }], domainId, polarity: "reset", label: "恢复默认活跃度" };
      }
      const isDown = has(/清静|安静|克制|别老动|太闹腾|闹腾|少动|话痨|调低|降低|低一?点|别那么活跃/);
      const isUp = has(/活泼|热情|多动|热闹|调高|提高|高一?点|拉满|死气沉沉/);
      if (isDown && !isUp) return { kind: "self_ctrl", actions: [{ id: "activity.level", params: { level: "down" } }], domainId, polarity: "down", label: "调低活跃度更安静" };
      if (isUp && !isDown) {
        const level = has(/拉满|最高/) ? "lively" : "up";
        return { kind: "self_ctrl", actions: [{ id: "activity.level", params: { level } }], domainId, polarity: "up", label: "调高活跃度更活泼" };
      }
      return null;
    }

    case "pet.mute": {
      if (forcedPolarity === "on") {
        return { kind: "voice_ctrl", intent: { kind: "mute", on: true, safety: true, label: "开启桌宠静音" }, domainId, polarity: "on" };
      }
      if (forcedPolarity === "off") {
        return { kind: "voice_ctrl", intent: { kind: "mute", on: false, safety: false, label: "取消桌宠静音" }, domainId, polarity: "off" };
      }
      const isUnmute = has(/取消静音|恢复说话|可以出声|出声吧|开声音|说话吧/);
      const isMute = !isUnmute && has(/闭嘴|别说话|别出声|静音|别念|只打字|别吱声/);
      if (isMute) return { kind: "voice_ctrl", intent: { kind: "mute", on: true, safety: true, label: "开启桌宠静音" }, domainId, polarity: "on" };
      if (isUnmute) return { kind: "voice_ctrl", intent: { kind: "mute", on: false, safety: false, label: "取消桌宠静音" }, domainId, polarity: "off" };
      return null;
    }

    case "pet.privacy": {
      if (has(/开启|打开|进入|进一下|别录/) && !has(/关|退出|取消|解除/)) {
        return { kind: "voice_ctrl", intent: { kind: "privacy", on: true, safety: true, label: "开启隐私模式" }, domainId, polarity: "on" };
      }
      return null;
    }

    case "pet.console": {
      if (paramHint === "dark" || has(/深色|暗黑|黑夜|夜间|暗色/)) {
        return { kind: "self_ctrl", actions: [{ id: "console.theme", params: { theme: "dark" } }], domainId, polarity: "on", paramHint: "dark", label: "切换控制台深色主题" };
      }
      if (paramHint === "light" || has(/浅色|亮色|白天|日间/)) {
        return { kind: "self_ctrl", actions: [{ id: "console.theme", params: { theme: "light" } }], domainId, polarity: "on", paramHint: "light", label: "切换控制台浅色主题" };
      }
      if (paramHint === "system" || has(/跟随系统|自动主题/)) {
        return { kind: "self_ctrl", actions: [{ id: "console.theme", params: { theme: "system" } }], domainId, polarity: "reset", paramHint: "system", label: "控制台主题跟随系统" };
      }
      if (paramHint === "open_admin" || has(/打开|看看|进一下|点开/)) {
        return { kind: "voice_ctrl", intent: { kind: "open_admin", safety: true, label: "打开管理控制台" }, domainId, polarity: "on", paramHint: "open_admin" };
      }
      return null;
    }

    default:
      return null;
  }
}

export interface SemanticDomainHit {
  domainId: string;
  label: string;
  score: number;
  linearProb?: number;
  fusedScore: number;
  routeCap?: ReadCap | ActCap;
  fastDirect: boolean;
}

export interface SemanticRouteDecision {
  zone: "green" | "yellow" | "red";
  top1: SemanticDomainHit | null;
  top2: SemanticDomainHit | null;
  noneScore: number;
  linearNoneProb?: number;
  margin: number;
  noneMargin: number;
  directAction: MaterializedDirectAction | null;
  shortlistCaps?: (ReadCap | ActCap)[];
  usedLinearHead?: boolean;
  reason: string;
}

export interface SemanticClassifyOpts {
  activeSessionDomain?: string;
  hasPending?: boolean;
  running?: boolean;
  activeGame?: boolean;
  hasActionCue?: boolean;
  hasQuestionCue?: boolean;
  useLinearHead?: boolean;
}

const GREEN_MIN_SCORE = 0.78;
const GREEN_MIN_MARGIN = 0.055;
const GREEN_MIN_NONE_MARGIN = 0.065;
const GREEN_LINEAR_RESCUE_PROB = 0.68;
const GREEN_LINEAR_RESCUE_MARGIN = 0.22;
const GREEN_LINEAR_RESCUE_MIN_COS = 0.62;
const RED_MIN_NONE_SCORE = 0.78;
const RED_MAX_TOP1_SCORE = 0.64;
const RED_MIN_ADVANTAGE = 0.10;

export function classifySemanticRoute(
  rawText: string,
  qvec: Float32Array | null | undefined,
  opts: SemanticClassifyOpts = {},
): SemanticRouteDecision {
  if (!ready || !protoMatrix || !qvec || qvec.length !== protoDim) {
    return {
      zone: "yellow",
      top1: null,
      top2: null,
      noneScore: 0,
      margin: 0,
      noneMargin: 0,
      directAction: null,
      reason: "semantic_not_ready",
    };
  }

  const domainMax = new Float32Array(SEMANTIC_DOMAINS.length);
  domainMax.fill(-1);
  let noneScore = -1;

  const mat = protoMatrix;
  const dim = protoDim;
  for (let i = 0; i < protoIndex.length; i++) {
    const base = i * dim;
    let dot = 0;
    for (let j = 0; j < dim; j++) dot += qvec[j] * mat[base + j];
    const dIdx = protoIndex[i].domainIdx;
    if (dIdx < 0) {
      if (dot > noneScore) noneScore = dot;
    } else if (dot > domainMax[dIdx]) {
      domainMax[dIdx] = dot;
    }
  }

  const linPred = opts.useLinearHead !== false && activeLinearHead && activeLinearHead.dim === dim
    ? predictLinearHead(activeLinearHead, qvec)
    : null;

  const ranked: SemanticDomainHit[] = SEMANTIC_DOMAINS.map((d, idx) => {
    const cos = domainMax[idx];
    const linP = linPred ? linPred.probs[idx] : undefined;
    const fused = linP !== undefined ? 0.5 * cos + 0.5 * linP : cos;
    return {
      domainId: d.id,
      label: d.label,
      score: cos,
      ...(linP !== undefined ? { linearProb: linP } : {}),
      fusedScore: fused,
      routeCap: d.routeCap,
      fastDirect: d.fastDirect,
    };
  }).sort((a, b) => b.fusedScore - a.fusedScore);

  const top1 = ranked[0] ?? null;
  const top2 = ranked[1] ?? null;

  let maxOtherCos = -1;
  let maxOtherLin = 0;
  for (let i = 1; i < ranked.length; i++) {
    if (ranked[i].score > maxOtherCos) maxOtherCos = ranked[i].score;
    if ((ranked[i].linearProb ?? 0) > maxOtherLin) maxOtherLin = ranked[i].linearProb ?? 0;
  }
  const margin = top1 ? top1.score - Math.max(0, maxOtherCos) : 0;
  const noneMargin = top1 ? top1.score - noneScore : -1;
  const linP1 = top1?.linearProb;
  const linNone = linPred?.noneProb;

  const text = String(rawText || "").trim();
  const unsafeForGreen =
    Boolean(opts.hasPending)
    || Boolean(opts.running)
    || Boolean(opts.activeGame)
    || text.length < 2
    || text.length > 42
    || COMPOUND_MULTI_RE.test(text)
    || isHypotheticalOrNarrativeCommand(text)
    || THIRD_PARTY_ENV_RE.test(text);

  const cosGreenPass =
    Boolean(top1 && top1.fastDirect)
    && top1!.score >= GREEN_MIN_SCORE
    && margin >= GREEN_MIN_MARGIN
    && noneMargin >= GREEN_MIN_NONE_MARGIN
    && (linP1 === undefined || (linP1 >= 0.42 && (linNone ?? 0) < 0.35));

  const linRescuePass =
    Boolean(top1 && top1.fastDirect && linP1 !== undefined && linNone !== undefined)
    && linP1! >= GREEN_LINEAR_RESCUE_PROB
    && linP1! - maxOtherLin >= GREEN_LINEAR_RESCUE_MARGIN
    && linNone! < 0.15
    && top1!.score >= GREEN_LINEAR_RESCUE_MIN_COS
    && noneMargin >= 0.03;

  if (!unsafeForGreen && top1 && (cosGreenPass || linRescuePass)) {
    const action = resolveDomainPolarityAction(top1.domainId, text);
    if (action) {
      return {
        zone: "green",
        top1,
        top2,
        noneScore,
        ...(linNone !== undefined ? { linearNoneProb: linNone } : {}),
        margin,
        noneMargin,
        directAction: action,
        usedLinearHead: Boolean(linPred),
        reason: `绿灯${linRescuePass && !cosGreenPass ? "·线性头" : ""}命中 ${top1.domainId} (cos=${top1.score.toFixed(2)}${linP1 !== undefined ? `, lin=${linP1.toFixed(2)}` : ""}, none=${noneScore.toFixed(2)})`,
      };
    }
  }

  const cosRedPass =
    Boolean(top1)
    && noneScore >= RED_MIN_NONE_SCORE
    && top1!.score < RED_MAX_TOP1_SCORE
    && noneScore - top1!.score >= RED_MIN_ADVANTAGE
    && (linNone === undefined || linNone >= 0.45);
  const linRedPass =
    Boolean(top1 && linNone !== undefined)
    && linNone! >= 0.80
    && top1!.score < 0.70
    && noneScore >= 0.66;

  if (
    !opts.hasPending
    && !opts.running
    && !opts.activeGame
    && !opts.activeSessionDomain
    && !opts.hasActionCue
    && !opts.hasQuestionCue
    && top1
    && (cosRedPass || linRedPass)
  ) {
    return {
      zone: "red",
      top1,
      top2,
      noneScore,
      ...(linNone !== undefined ? { linearNoneProb: linNone } : {}),
      margin,
      noneMargin,
      directAction: null,
      usedLinearHead: Boolean(linPred),
      reason: `红灯闲聊直通 (none=${noneScore.toFixed(2)}${linNone !== undefined ? `, linNone=${linNone.toFixed(2)}` : ""}, top1=${top1.domainId}:${top1.score.toFixed(2)})`,
    };
  }

  const capScore = new Map<ReadCap | ActCap, number>();
  for (const h of ranked) {
    if (!h.routeCap) continue;
    const boost = opts.activeSessionDomain && h.domainId === opts.activeSessionDomain ? 0.04 : 0;
    const sc = h.fusedScore + boost;
    const prev = capScore.get(h.routeCap);
    if (prev === undefined || sc > prev) capScore.set(h.routeCap, sc);
  }
  const shortlistCaps = [...capScore.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([cap]) => cap);

  return {
    zone: "yellow",
    top1,
    top2,
    noneScore,
    ...(linNone !== undefined ? { linearNoneProb: linNone } : {}),
    margin,
    noneMargin,
    directAction: null,
    shortlistCaps,
    usedLinearHead: Boolean(linPred),
    reason: top1
      ? `黄灯精排 Top=${shortlistCaps.slice(0, 4).join(",")} (${top1.domainId}:cos=${top1.score.toFixed(2)}${linP1 !== undefined ? `/lin=${linP1.toFixed(2)}` : ""})`
      : "黄灯精排",
  };
}
