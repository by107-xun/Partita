import { SPRITE_SLOTS, type SpriteSlot } from "./SpriteStates";

export type SpriteGenCapability = "static" | "animated";
export type SpriteAnimatedSubmode = "direct_gif" | "video_i2v";
export type SpritePackTier = "core" | "standard" | "all";

export interface SpritePackTierMeta {
  id: SpritePackTier;
  label: string;
  desc: string;
  keys: readonly string[];
}

const CORE_PACK_KEYS: readonly string[] = [
  "default",
  "petting",
  "rubhead",
  "happy",
  "thinking",
  "speaking",
  "sleepy",
  "idle",
];

const STANDARD_PACK_KEYS: readonly string[] = [
  ...CORE_PACK_KEYS,
  "dragging",
  "working",
  "done",
  "shy",
  "surprised",
  "angry",
  "wave",
  "drink",
];

export const SPRITE_PACK_TIERS: readonly SpritePackTierMeta[] = [
  { id: "core", label: "核心 8 槽", desc: "快速上手", keys: CORE_PACK_KEYS },
  { id: "standard", label: "常用 16 槽", desc: "推荐", keys: STANDARD_PACK_KEYS },
  { id: "all", label: `全套 ${SPRITE_SLOTS.length} 槽`, desc: "完整动作表情", keys: SPRITE_SLOTS.map((s) => s.key) },
];

export function slotsForPackTier(tier: SpritePackTier): readonly SpriteSlot[] {
  if (tier === "all") return SPRITE_SLOTS;
  const meta = SPRITE_PACK_TIERS.find((t) => t.id === tier);
  const keySet = new Set(meta?.keys ?? STANDARD_PACK_KEYS);
  return SPRITE_SLOTS.filter((s) => keySet.has(s.key));
}

export const CHROMA_HEX = "#FF00FF";
export const CHROMA_RGB = { r: 255, g: 0, b: 255 } as const;

export const CHARACTER_PLACEHOLDER = "（在这里描述你的角色：优先选明亮清透的 Q 版二头身萌系角色或圆润小动物，例：奶油白团子小猫戴薄荷绿针织围巾与小金铃，粗净暖棕勾线、清透平涂赛璐珞；尽量避开全黑繁琐绑带、细框眼镜与厚重暗调写实画风）";

export const COMPOSITION_RULES = [
  `纯 ${CHROMA_HEX} 品红色纯色背景，背景不要有任何阴影、渐变、花纹或投影`,
  "1:1 正方形构图，完整全身 Q 版二头身/圆润桌宠正面朝向观众居中，双脚完整落地不裁断",
  "角色占画面高度约 80%，头顶与四周留白均匀，绝不裁掉耳朵、尾巴、手臂或头发",
  "粗净均匀的暖深色外描边 + 明亮清透的平涂赛璐珞/干净像素画风，大色块高对比，在深色与浅色桌面上都清晰耐看，不要细碎杂乱线条",
  "同一角色、同一比例、同一服装配色、同一画风、同一光照",
].join("；");

const POSE_BY_KEY: Record<string, string> = {
  default: "自然站姿，平静微笑，双手自然垂下",
  dragging: "被人从上方拎起来的样子，双脚离地，手脚微微悬空，表情有点无奈又好笑",
  petting: "被摸头的样子，微微低头眯眼，嘴角上扬，一只手抬起碰头顶",
  rubhead: "被持续揉头顺毛的样子，舒服得闭上双眼、脸颊微红、脑袋轻轻歪向一边，嘴角带着猫猫般的满足浅笑",
  tapleft: "俯身敲键盘的俏皮样子，左手向下拍桌面、右手微微抬起，眼神专注又开心",
  tapright: "俯身敲键盘的俏皮样子，右手向下拍桌面、左手微微抬起，嘴角带着轻快笑意",
  done: "刚把事情办完，得意地比一个手势，眼睛发亮",
  failed: "事情没办成，垂着肩膀，尴尬地挠头，眼神躲闪",
  waiting: "偏头看着你等回答，一只手举起像在提问，表情期待",
  working: "专注干活的样子，微微前倾，眼神认真",
  thinking: "手托下巴思考，视线向上偏，眉头轻皱",
  speaking: "正在说话，嘴微张，一只手做出讲解的手势",
  happy: "开心地笑，眼睛弯成月牙，双手轻轻握在胸前",
  excited: "非常兴奋，双手举起，眼睛睁大发亮，身体前倾",
  delighted: "又惊又喜，双手捂嘴，眼睛睁大但嘴角上扬",
  proud: "得意的样子，抬着下巴，双手叉腰，嘴角上扬",
  content: "满足的样子，眯眼浅笑，身体放松",
  tender: "温柔的样子，眼神柔和，微微侧头，手放在胸前",
  coy: "撒娇的样子，歪头，双手在身前交握，眼睛向上看，脸微红",
  shy: "害羞的样子，脸颊泛红，别开视线，双手拽衣角",
  curious: "好奇疑惑，歪头，一只手指抵着脸颊，眉毛一高一低",
  surprised: "吃惊的样子，眼睛睁大，嘴张开，身体微微后仰",
  nervous: "紧张的样子，肩膀缩起，双手在身前绞在一起，冒一滴汗",
  afraid: "害怕的样子，身体后缩，双手护在胸前，眼睛睁大",
  angry: "生气的样子，皱眉鼓腮，双手叉腰",
  speechless: "无语的样子，半闭眼，嘴角平直，微微摊手",
  aggrieved: "委屈的样子，眼眶泛泪，嘴角下撇，低头看着你",
  wry: "苦笑的样子，眉毛下垂但嘴角上扬，眼神无奈",
  sad: "难过的样子，低头，眼神黯淡，双手垂下",
  listening: "认真听你说话，微微前倾，一只手放在耳边，眼神专注",
  sleepy: "困倦的样子，半闭眼，揉眼睛，另一只手掩嘴打哈欠",
  walk: "轻快迈步走路的姿态，一只脚微微抬起、双臂自然摆动，神情悠闲",
  idle: "自己待着打发时间的样子，看着别处发呆，身体放松靠着",
  wave: "元气满满地举起一只手朝镜头挥手打招呼，笑容明亮灿烂，另一只手自然垂放",
  stretch: "双手高高举过头顶舒展大伸懒腰，微微仰头闭眼吐气，一副放松惬意的神情",
  drink: "双手捧着一杯插着吸管的奶茶或热饮小口喝着，眼神满足亮晶晶，腮帮微微鼓起",
  eat: "拿着一块精致小零食或饼干开心咬了一口，嘴角沾着一点幸福笑意，眼神陶醉",
  dance: "踩着轻快节拍左右摇摆转圈起舞，裙摆或衣角微扬，双手随节奏轻抬，神采飞扬",
  phone: "略微低头双手捧着一台小手机认真摸鱼刷屏，眼神带着八卦和笑意，姿态慵懒随意",
  heart: "双手在胸前比出一个可爱的爱心手势朝向观众，歪头眨眼微笑，眼神温柔俏皮",
  sigh: "泄气般肩膀彻底垮下来、双臂软绵绵垂下，半睁眼吐出一口长气，一副想摆烂瘫倒的样子",
  nap: "双臂交叠垫在身前轻轻趴着打盹，闭眼呼吸平稳安详，头顶像在冒小小瞌睡泡",
  sit: "乖巧坐在看不见的边缘台阶上，双腿悬空微微前后晃动，双手撑在身侧，神情悠然自得",
  peek: "从画面一侧探出上半身和半个脑袋好奇偷看观众，双手扒着看不见的边沿，大眼睛闪闪发亮",
};

const VIDEO_MOTION_BY_KEY: Record<string, string> = {
  default: "柔和呼吸起伏，每 2 秒自然眨一次眼，发丝与衣角极轻微飘动，自然回到初始姿势形成无缝循环",
  dragging: "被从上方拎起后双脚悬空轻轻晃动挣扎，表情无奈又可爱，身体微微左右摆动",
  petting: "头顶被轻拍后脑袋轻点一下、眯眼微笑并微微蹭手，随后柔滑回到微笑状态",
  rubhead: "舒服地闭眼左右轻轻晃动脑袋蹭着顺毛，脸颊微红，嘴角翘起满足笑容，无缝循环",
  tapleft: "左手轻快向下拍击桌面一次，身体随节奏微弹，马上抬回准备下一拍",
  tapright: "右手轻快向下拍击桌面一次，身体随节奏微弹，马上抬回准备下一拍",
  done: "开心比出胜利手势并轻轻原地小跳一下，眼里闪光，随后稳定收势",
  failed: "肩膀轻轻一垮、手抬起尴尬挠头并轻微叹气摇头，再回到原地",
  waiting: "微微偏头眨眼望向观众，一只手轻抬轻晃等待回应，呼吸柔和循环",
  working: "微微前倾专注操作，手指轻快微动、眼神偶尔微扫，整体稳重循环",
  thinking: "手指轻点下巴，眼珠轻轻向上转动思考，眉头微动，缓慢无缝循环",
  speaking: "随着说话节拍自然张合嘴唇并配合轻柔单手讲解手势，自然呼吸循环",
  happy: "开心地眯眼笑，身体轻快左右微晃，双手在胸前轻拍，无缝循环",
  excited: "兴奋地双臂举起小幅欢呼晃动，身体充满弹性地轻跳，眼神发亮",
  delighted: "双手捂嘴轻轻惊叹，肩膀微耸后眉眼弯成月牙笑开",
  proud: "双手叉腰微微扬起下巴，自信地点一下头并轻哼微笑，无缝循环",
  content: "安逸地眯眼浅笑，身体随深呼吸柔和起伏，缓慢无缝循环",
  tender: "眼神柔和地轻点一下头，歪头浅笑，发丝轻拂，温柔循环",
  coy: "轻轻歪头晃肩撒娇，双手交握微摆，害羞地抬眼看观众",
  shy: "双手轻轻揪着衣角左右微扭身体，视线短暂躲闪又悄悄瞄回来",
  curious: "脑袋向左轻歪、手指轻点脸颊，眨两下眼充满好奇地打量",
  surprised: "猛地眨眼微微后仰吃惊一下，随后缓缓呼气稳住身形",
  nervous: "肩膀微缩、双手在身前不安地轻轻搓动，眼神微颤，循环",
  afraid: "身体微微后缩、双手护在胸前轻颤，眨眼紧张观望",
  angry: "鼓起腮帮叉腰轻轻跺脚或微微转头生闷气，发丝微颤",
  speechless: "无奈地缓慢眨一下半闭眼，轻轻摊手并微幅摇头叹气",
  aggrieved: "微微低头吸鼻子，双手轻绞，楚楚可怜地抬眼看观众",
  wry: "无奈地扯出苦笑，轻轻摇一下头并微微耸肩",
  sad: "低着头肩膀轻颤，呼吸低沉缓慢，轻轻叹气循环",
  listening: "身体微微前倾，手放在耳边认真倾听，偶尔轻点一下头",
  sleepy: "眼皮沉重地慢慢闭上又点一下头惊醒，抬手揉眼睛打个小哈欠",
  walk: "原地轻快迈步走动循环，双臂自然前后摆动、衣摆微晃，丝滑步态循环",
  idle: "悠闲地左右轻微晃动身体、四处张望一下又发呆眨眼，自然无缝循环",
  wave: "举起一只手朝观众热情左右挥手打招呼，笑容灿烂，自然收放无缝循环",
  stretch: "双手高举过头顶畅快伸大懒腰，挺胸仰头闭眼，随后缓缓放下双臂放松",
  drink: "捧着奶茶/热饮凑到嘴边吸一口，满足地眨眼微笑，再轻轻放下杯子循环",
  eat: "拿起小零食咬一口，鼓起脸颊幸福咀嚼两下并眯眼微笑，无缝循环",
  dance: "跟着欢快节拍左右轻快摇摆、双臂随律动摆动并小幅旋转晃身，丝滑循环",
  phone: "捧着小手机拇指轻轻滑动屏幕，时不时被逗笑弯起嘴角，慵懒循环",
  heart: "双手举到胸前比出爱心并轻轻向观众方向递出，眨一只眼俏皮微笑",
  sigh: "深深吸一口气后整个人肩膀泄气垮下、微微瘫软晃动，无缝循环",
  nap: "趴在交叠的双臂上闭眼平稳呼吸，身体随呼吸极轻起伏，安详循环",
  sit: "坐姿平稳，双腿悬空前后轻快交替晃动，上身随节奏微晃眨眼，无缝循环",
  peek: "从侧面悄悄探出脑袋眨眼偷看观众，稍微停顿微笑后再微微缩回半寸，循环",
};

export const VIDEO_COMPOSITION_RULES = [
  `纯 ${CHROMA_HEX} 品红或 #00FF00 纯绿单色背景，严禁任何背景渐变、阴影、地影或纹理`,
  "严格固定机位（locked-off static camera），禁止推拉摇移缩放镜头",
  "保持原参考图角色五官、描边粗细、服装色块与比例 100% 一致，不要产生线条闪烁或五官畸变，角色居中完整全身不裁切",
  "生成 3 秒左右柔和自然微动作（优先开启首尾同帧无缝循环模式），导出 MP4 / WebM / GIF 后直接拖进控制台自动去背转透明动态 WebP",
].join("；");

export const SHEET_COMPOSITION_RULES = [
  `纯 ${CHROMA_HEX} 品红色纯色背景，严禁渐变与投影`,
  "横排 4~6 帧连续动作精灵表（horizontal sprite sheet, 4x1 or 6x1 grid），等宽格子从左到右排列",
  "每格内角色大小、脚底基线、头身比与线条粗细严格对齐，除目标动作部件外主体稳定不抖动，首尾帧自然循环衔接",
].join("；");

export interface SpritePrompt {
  key: string;
  label: string;
  text: string;
}

export function spritePrompt(key: string, character: string): string {
  const pose = POSE_BY_KEY[key] || "自然站姿";
  const who = character.trim() || CHARACTER_PLACEHOLDER;
  return `${who}。\n${pose}。\n${COMPOSITION_RULES}。`;
}

export function allSpritePrompts(character: string): SpritePrompt[] {
  return SPRITE_SLOTS.map((s) => ({ key: s.key, label: s.label, text: spritePrompt(s.key, character) }));
}

export function spriteVideoPrompt(key: string, character: string): string {
  const motion = VIDEO_MOTION_BY_KEY[key] || "柔和自然呼吸并轻眨眼睛，保持姿态无缝循环";
  const who = character.trim() || CHARACTER_PLACEHOLDER;
  return `以已生成的「默认」立绘为首帧参考图（${who}）。\n动态动作：${motion}。\n约束：${VIDEO_COMPOSITION_RULES}。`;
}

export function allSpriteVideoPrompts(character: string): SpritePrompt[] {
  return SPRITE_SLOTS.map((s) => ({ key: s.key, label: s.label, text: spriteVideoPrompt(s.key, character) }));
}

export function spriteSheetPrompt(key: string, character: string): string {
  const motion = VIDEO_MOTION_BY_KEY[key] || POSE_BY_KEY[key] || "自然呼吸与轻眨眼循环";
  const who = character.trim() || CHARACTER_PLACEHOLDER;
  return `${who}。\n4 帧循环动作：${motion}。\n${SHEET_COMPOSITION_RULES}。`;
}

export function allSpriteSheetPrompts(character: string): SpritePrompt[] {
  return SPRITE_SLOTS.map((s) => ({ key: s.key, label: s.label, text: spriteSheetPrompt(s.key, character) }));
}

export const VIDEO_WORKFLOW_STEPS: readonly string[] = [
  "先用「静图差分」生成并满意「默认」立绘（品红或绿幕纯色底最佳）。",
  "打开任意图生视频工具（可灵 / 即梦 / Seedance / Wan / Veo 等），把默认立绘作为首帧参考图，复制下方对应动作的「图生视频提示词」生成 3 秒左右 MP4 / WebM。",
  "直接把 MP4 / WebM / GIF 拖进下方上传区（按动作命名，如 wave.mp4 / drink.mp4 / idle_2.mp4 即可同槽多变体），大脑会自动识别纯色底并转成轻量透明动态 WebP！",
];

export const WORKFLOW_STEPS: readonly string[] = [
  "先只生成「默认」这一张，反复调到满意为止——它是后面所有图的标准。",
  "把这张存下来当【参考图】。后面每一张都要带上它（img2img / 角色参考 / 垫图，各家工具叫法不同）。",
  "再逐张生成其余状态，提示词直接从下面复制，一张一张来。",
  "全部生成完，一次性拖进上传区就行——文件名按状态命名（happy.png 这样），会自动对号入座。",
  "背景不用你抠：按提示词生成的是品红底，导入时我们自动去掉。",
];

export interface MasterSpritePromptOptions {
  capability: SpriteGenCapability;
  animatedSubmode?: SpriteAnimatedSubmode;
  tier: SpritePackTier;
  character: string;
}

export function buildMasterSpritePrompt(opts: MasterSpritePromptOptions): string {
  const who = opts.character.trim() || CHARACTER_PLACEHOLDER;
  const slots = slotsForPackTier(opts.tier);
  const count = slots.length;
  const submode: SpriteAnimatedSubmode = opts.animatedSubmode ?? "direct_gif";

  if (opts.capability === "static") {
    const slotLines = slots.map((s, idx) => {
      const pose = POSE_BY_KEY[s.key] || "自然站姿";
      return `${idx + 1}. ${s.key}.png（${s.label}）：${pose}`;
    });
    return [
      `请为我的桌面宠物生成一整套【静态差分立绘】（共 ${count} 张），并严格按文件名打包成一个 .zip 压缩包（如 pet_sprites.zip）供我一键下载。`,
      "",
      `【角色设定】`,
      who,
      "",
      `【全局统一规范（每一张都必须严格遵守）】`,
      `1. 先生成 1 号「default.png（默认）」，再始终以它作为唯一参考图生成其余 ${count - 1} 张，确保同一角色、同一脸型发型、同一服装、同一画风和光照，不要跑偏。`,
      `2. 构图锁定：${COMPOSITION_RULES}。`,
      `3. 背景要求：统一使用纯 ${CHROMA_HEX} 品红色纯色背景（不要白底、不要棋盘格假透明、不要投影或渐变），导入桌宠时系统会自动去背。`,
      `4. 交付方式：严格使用下方英文文件名保存每张 PNG，全部生成后调用打包工具（如 Python zipfile）压缩成一个 .zip 下载链接；若当前环境无法打包或一次出不完，请按编号顺序分批生成、标明对应文件名，最后一起打包。`,
      "",
      `【需要生成的 ${count} 个槽位清单】`,
      ...slotLines,
    ].join("\n");
  }

  if (submode === "direct_gif") {
    const slotLines = slots.map((s, idx) => {
      const motion = VIDEO_MOTION_BY_KEY[s.key] || POSE_BY_KEY[s.key] || "柔和自然呼吸并轻眨眼，无缝循环";
      return `${idx + 1}. ${s.key}.gif（${s.label}）：${motion}`;
    });
    return [
      `请为我的桌面宠物直接生成一整套【无缝循环动态图】（共 ${count} 个动作槽，.gif 或透明 .webp），并严格按文件名打包成一个 .zip 压缩包（如 pet_animated_sprites.zip）供我一键下载。`,
      "",
      `【角色设定】`,
      who,
      "",
      `【全局统一规范（每个动作都必须严格遵守）】`,
      `1. 先确定「default」基准形象并全程锁定同一角色外观、粗净外描边、明亮平涂配色、1:1 正方形居中完整全身占比约 80%、固定机位不抖动，保证切换动作时人物位置和大小不跳变。`,
      `2. 动图制作方式：每个槽位输出 2~3 秒柔和无缝循环动图（推荐 6~12 帧连贯赛璐珞/像素精灵帧或部件微动，严禁仅靠 2 张错位图高频鬼畜闪切，严禁用程序糊色块硬盖假眨眼；可出透明底 .gif / .webp 或纯 ${CHROMA_HEX} 品红底 .gif，导入桌宠时会自动去背转透明动态 WebP）。`,
      `3. 背景要求：优先真透明底；若不好出真透明，请统一使用纯 ${CHROMA_HEX} 品红色纯色底（不要白底或棋盘格、不要背景阴影），绝不混用不同底色。`,
      `4. 交付方式：严格按下方英文文件名命名（.gif 或 .webp 均可），全部完成后用 Python / zipfile 打包成一个 .zip 压缩包给我下载；若单轮生成数量受限，请按顺序分批完成并在最后一起打包。`,
      "",
      `【需要生成的 ${count} 个动态槽位清单】`,
      ...slotLines,
    ].join("\n");
  }

  const slotLines = slots.map((s, idx) => {
    const motion = VIDEO_MOTION_BY_KEY[s.key] || "柔和自然呼吸并轻眨眼睛，无缝循环";
    return `${idx + 1}. ${s.key}.mp4（${s.label}）：${motion}`;
  });
  return [
    `请按以下分镜清单，为我的桌面宠物生成一整套【固定机位循环短视频】（共 ${count} 段，每段约 3 秒，导出为 .mp4 或 .webm 并按下方英文名命名；支持打包成 .zip 或整文件夹直接拖入桌宠，系统会自动去背转成透明动态 WebP）。`,
    "",
    `【角色设定与首帧参考】`,
    who,
    `※ 请先准备好「default」基准立绘作为所有视频的首帧/角色参考图，确保每段视频的角色外观、大小和位置完全一致。`,
    "",
    `【每段视频统一约束】`,
    `- ${VIDEO_COMPOSITION_RULES}。`,
    "",
    `【${count} 个动作槽位分镜清单】`,
    ...slotLines,
  ].join("\n");
}

export function slotPromptsForMasterMode(opts: MasterSpritePromptOptions): SpritePrompt[] {
  const slots = slotsForPackTier(opts.tier);
  const submode: SpriteAnimatedSubmode = opts.animatedSubmode ?? "direct_gif";
  return slots.map((s) => {
    if (opts.capability === "static") {
      return { key: s.key, label: s.label, text: spritePrompt(s.key, opts.character) };
    }
    if (submode === "direct_gif") {
      const motion = VIDEO_MOTION_BY_KEY[s.key] || POSE_BY_KEY[s.key] || "自然呼吸并轻眨眼，无缝循环";
      const who = opts.character.trim() || CHARACTER_PLACEHOLDER;
      return {
        key: s.key,
        label: s.label,
        text: `${who}。\n请直接生成该角色的 2~3 秒柔和无缝循环动态图，保存为 ${s.key}.gif（或透明 ${s.key}.webp）：${motion}。\n要求：1:1 完整全身居中占比约 80%、粗净描边清透平涂、固定机位连贯多帧不闪烁、真透明底或纯 ${CHROMA_HEX} 品红纯色底。`,
      };
    }
    return { key: s.key, label: s.label, text: spriteVideoPrompt(s.key, opts.character) };
  });
}

export function parseDroppedSpriteStem(fileName: string): { key: string; variantIdx: number | null } | null {
  const base = fileName.split(/[\\/]/).pop() || "";
  const stem = base.replace(/\.[^.]+$/, "").trim().toLowerCase();
  if (!stem) return null;
  const normalized = stem.replace(/^\d{1,2}[._\-\s]+/, "");
  const m = normalized.match(/^([a-z]+)(?:[_-]([1-9]\d?))?$/);
  if (!m) return null;
  const key = m[1];
  if (!SPRITE_SLOTS.some((s) => s.key === key)) return null;
  const variantIdx = m[2] ? Number(m[2]) : null;
  return { key, variantIdx };
}
