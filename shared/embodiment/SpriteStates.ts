export type SpriteTier = "基础" | "交互" | "干活 / 认知" | "表达" | "表达 · 情绪" | "感知" | "生活 / 待机" | "日常 · 动作";

export interface SpriteSlot {
  key: string;
  label: string;
  tier: SpriteTier;
  hint?: string;
}

export const SPRITE_SLOTS: readonly SpriteSlot[] = [
  { key: "default", label: "默认（必选）", tier: "基础", hint: "所有状态的兜底。只传这一张也能用" },

  { key: "dragging", label: "被拖动", tier: "交互", hint: "没配也有 CSS 摇摆兜底" },
  { key: "petting", label: "被摸头", tier: "交互", hint: "轻点身体或头顶短暂切过去，1.5 秒后落回" },
  { key: "rubhead", label: "被揉头", tier: "交互", hint: "鼠标在头顶来回顺毛揉头时触发，眯眼享受/摇晃，支持动图" },
  { key: "tapleft", label: "敲键左爪", tier: "交互", hint: "开启键鼠伴奏时打字交替切换（BongoCat 玩法，可选）" },
  { key: "tapright", label: "敲键右爪", tier: "交互", hint: "与左爪交替敲击节奏（可选，不传则自动弹跳兜底）" },

  { key: "done", label: "办成了", tier: "干活 / 认知", hint: "刚办完一件事，短暂闪一下" },
  { key: "failed", label: "办砸了", tier: "干活 / 认知", hint: "刚没办成，短暂闪一下" },
  { key: "waiting", label: "等你点头", tier: "干活 / 认知", hint: "问了「要我现在就去弄吗」，等你回答的那段" },
  { key: "working", label: "干活中", tier: "干活 / 认知" },
  { key: "thinking", label: "思考中", tier: "干活 / 认知" },

  { key: "speaking", label: "说话中", tier: "表达" },
  { key: "happy", label: "开心", tier: "表达 · 情绪" },
  { key: "excited", label: "兴奋", tier: "表达 · 情绪" },
  { key: "delighted", label: "惊喜", tier: "表达 · 情绪", hint: "又惊又喜，不是「惊讶」也不是「开心」" },
  { key: "proud", label: "得意", tier: "表达 · 情绪" },
  { key: "content", label: "满足", tier: "表达 · 情绪" },
  { key: "tender", label: "温柔", tier: "表达 · 情绪" },
  { key: "coy", label: "撒娇", tier: "表达 · 情绪" },
  { key: "shy", label: "害羞", tier: "表达 · 情绪" },
  { key: "curious", label: "疑惑 / 好奇", tier: "表达 · 情绪" },
  { key: "surprised", label: "惊讶", tier: "表达 · 情绪" },
  { key: "nervous", label: "紧张", tier: "表达 · 情绪" },
  { key: "afraid", label: "害怕", tier: "表达 · 情绪" },
  { key: "angry", label: "生气", tier: "表达 · 情绪" },
  { key: "speechless", label: "无语", tier: "表达 · 情绪" },
  { key: "aggrieved", label: "委屈", tier: "表达 · 情绪" },
  { key: "wry", label: "苦笑", tier: "表达 · 情绪", hint: "笑中带苦，不是「开心」也不是「难过」" },
  { key: "sad", label: "难过", tier: "表达 · 情绪" },

  { key: "listening", label: "听你说", tier: "感知" },

  { key: "sleepy", label: "犯困", tier: "生活 / 待机", hint: "精力低了会自己切过来，也是一种情绪" },
  { key: "walk", label: "漫步", tier: "生活 / 待机", hint: "开启空闲沿任务栏漫步时切换，支持 GIF / WebP 动图" },
  { key: "idle", label: "挂机生活", tier: "生活 / 待机", hint: "闲够 45 秒，它在过自己的日子（支持多张动图随机轮播）" },

  { key: "wave", label: "挥手打招呼", tier: "日常 · 动作", hint: "打招呼/早安/重逢时挥手致意，支持循环动图" },
  { key: "stretch", label: "伸懒腰", tier: "日常 · 动作", hint: "挂机放松或久坐提醒时舒展身体，支持动图" },
  { key: "drink", label: "喝水 / 奶茶", tier: "日常 · 动作", hint: "休闲喝水喝奶茶或提醒补水时切换，支持动图" },
  { key: "eat", label: "吃零食", tier: "日常 · 动作", hint: "挂机吃小零食/饭点陪伴时切换，支持动图" },
  { key: "dance", label: "开心摇摆", tier: "日常 · 动作", hint: "开心庆祝/放歌/挂机玩耍时小幅摇摆转圈，支持动图" },
  { key: "phone", label: "摸鱼刷手机", tier: "日常 · 动作", hint: "挂机自己抱着手机玩/刷动态，支持动图" },
  { key: "heart", label: "比心", tier: "日常 · 动作", hint: "夸夸/感谢/亲密互动时比心，支持动图" },
  { key: "sigh", label: "叹气瘫倒", tier: "日常 · 动作", hint: "累了/无语/瘫着发呆时切换，支持动图" },
  { key: "nap", label: "趴桌打盹", tier: "日常 · 动作", hint: "深夜或长时挂机时趴着打瞌睡，支持动图" },
  { key: "sit", label: "坐着晃腿", tier: "日常 · 动作", hint: "休闲坐姿晃腿（后续窗口边缘栖息优先用此槽），支持动图" },
  { key: "peek", label: "探头偷看", tier: "日常 · 动作", hint: "从边角或窗口旁探出半个脑袋偷看，支持动图" },
];

export const SPRITE_STATE_KEYS: readonly string[] = SPRITE_SLOTS.map((s) => s.key);
const KEY_SET = new Set(SPRITE_STATE_KEYS);
export function isSpriteState(key: string): boolean { return KEY_SET.has(key); }

export function spriteSlotGroups(): { name: SpriteTier; slots: SpriteSlot[] }[] {
  const out: { name: SpriteTier; slots: SpriteSlot[] }[] = [];
  for (const s of SPRITE_SLOTS) {
    let g = out.find((x) => x.name === s.tier);
    if (!g) { g = { name: s.tier, slots: [] }; out.push(g); }
    g.slots.push(s);
  }
  return out;
}

export const SPRITE_EMOTION_KEYS: readonly string[] =
  SPRITE_SLOTS.filter((s) => s.tier === "表达 · 情绪").map((s) => s.key);

export const SPRITE_DAILY_ACTION_KEYS: readonly string[] =
  SPRITE_SLOTS.filter((s) => s.tier === "日常 · 动作").map((s) => s.key);
