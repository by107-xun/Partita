import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { appDayKey } from "../timezone";
import { ranaReady, ranaRequest } from "../rana";
import { privacyOn } from "../privacy";
import { addEpisode } from "../memory";
import { broadcast } from "../ws/hub";
import { spriteVideoPrompt } from "../../shared/embodiment/SpritePrompts";

export interface MotionLearnPrefs {
  enabled: boolean;
  fromRana: boolean;
  allow2dAiGen: boolean;
  dailyQuotaMax: number;
  dailyUsedDay: string;
  dailyUsedCount: number;
}

export type MotionIdeaStatus = "pending" | "learned" | "dismissed";

export interface MotionIdeaItem {
  id: string;
  sourceKey: string;
  title: string;
  platform: string;
  url: string;
  suggestedSlot: string;
  suggestedLabel: string;
  why: string;
  status: MotionIdeaStatus;
  learnedPrompt?: string;
  discoveredAt: number;
  updatedAt: number;
}

interface MotionLearnStoreFile {
  version: 1;
  prefs: MotionLearnPrefs;
  ideas: MotionIdeaItem[];
  lastScanAt: number;
}

const DEFAULT_PREFS: MotionLearnPrefs = {
  enabled: false,
  fromRana: false,
  allow2dAiGen: false,
  dailyQuotaMax: 1,
  dailyUsedDay: "",
  dailyUsedCount: 0,
};

let fileOverride: string | null = null;
export function _setMotionLearnFileForTest(p: string | null): void {
  fileOverride = p;
}

function storePath(): string {
  return fileOverride ?? dataPath("motion-learn-state.json");
}

function loadStore(now = Date.now()): MotionLearnStoreFile {
  const today = appDayKey(now);
  let st: MotionLearnStoreFile = {
    version: 1,
    prefs: { ...DEFAULT_PREFS, dailyUsedDay: today },
    ideas: [],
    lastScanAt: 0,
  };
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<MotionLearnStoreFile>;
    if (raw.prefs) {
      st.prefs = {
        enabled: raw.prefs.enabled === true,
        fromRana: raw.prefs.fromRana === true,
        allow2dAiGen: raw.prefs.allow2dAiGen === true,
        dailyQuotaMax: Math.max(1, Math.min(5, Math.round(Number(raw.prefs.dailyQuotaMax) || 1))),
        dailyUsedDay: typeof raw.prefs.dailyUsedDay === "string" ? raw.prefs.dailyUsedDay : today,
        dailyUsedCount: Math.max(0, Math.round(Number(raw.prefs.dailyUsedCount) || 0)),
      };
    }
    if (Array.isArray(raw.ideas)) {
      st.ideas = raw.ideas.slice(0, 40);
    }
    if (typeof raw.lastScanAt === "number") st.lastScanAt = raw.lastScanAt;
  } catch {  }

  if (st.prefs.dailyUsedDay !== today) {
    st.prefs.dailyUsedDay = today;
    st.prefs.dailyUsedCount = 0;
  }
  return st;
}

function saveStore(st: MotionLearnStoreFile): void {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

export function getMotionLearnState(now = Date.now()) {
  const st = loadStore(now);
  return {
    prefs: st.prefs,
    ranaReady: ranaReady(),
    lastScanAt: st.lastScanAt,
    ideas: st.ideas,
    quotaRemaining: Math.max(0, st.prefs.dailyQuotaMax - st.prefs.dailyUsedCount),
  };
}

export function patchMotionLearnPrefs(
  patch: Partial<Pick<MotionLearnPrefs, "enabled" | "fromRana" | "allow2dAiGen" | "dailyQuotaMax">>,
  now = Date.now(),
): MotionLearnPrefs {
  const st = loadStore(now);
  if (typeof patch.enabled === "boolean") st.prefs.enabled = patch.enabled;
  if (typeof patch.fromRana === "boolean") st.prefs.fromRana = patch.fromRana;
  if (typeof patch.allow2dAiGen === "boolean") st.prefs.allow2dAiGen = patch.allow2dAiGen;
  if (typeof patch.dailyQuotaMax === "number" && Number.isFinite(patch.dailyQuotaMax)) {
    st.prefs.dailyQuotaMax = Math.max(1, Math.min(5, Math.round(patch.dailyQuotaMax)));
  }
  saveStore(st);
  return st.prefs;
}

const PLATFORM_LABEL: Record<string, string> = { bilibili: "B站", douyin: "抖音", wechat: "公众号" };

const MOTION_RULES: Array<{ re: RegExp; slot: string; label: string; why: string }> = [
  { re: /手势舞|比心|手指舞|爱心舞|手指比心/, slot: "heart", label: "比心手势舞", why: "手势舞很适合做成上半身互动动作" },
  { re: /宅舞|摇摆|魔性舞|扭扭|转圈|跳舞|翻跳|mmd|vmd|动作配布|动作数据/i, slot: "dance", label: "开心摇摆舞", why: "节奏明快的动作参考，适合转成桌宠摇摆动作" },
  { re: /挥手|打招呼|招手|拜拜|hello|hi/i, slot: "wave", label: "元气招手", why: "很适合做早安与重逢打招呼动作" },
  { re: /伸懒腰|早安操|拉伸|舒展/, slot: "stretch", label: "舒展伸懒腰", why: "适合久坐提醒和挂机放松时展示" },
  { re: /奶茶|喝水|咖啡|干杯|吨吨/, slot: "drink", label: "悠闲喝饮品", why: "很有生活感的桌面陪伴小动作" },
  { re: /吃播|零食|干饭|投喂|炫饭/, slot: "eat", label: "开心吃零食", why: "适合饭点陪伴和休闲吃零食槽位" },
  { re: /打盹|睡觉|猫猫趴|午睡|犯困|打哈欠/, slot: "nap", label: "安逸打盹", why: "适合深夜或精力低时趴着小憩" },
  { re: /探头|偷看|暗中观察|peek/i, slot: "peek", label: "好奇探头", why: "很适合做窗口边缘探头偷看动作" },
  { re: /揉头|摸头|顺毛|蹭蹭/, slot: "rubhead", label: "蹭手揉头", why: "很适合做摸头/顺毛互动反应" },
  { re: /表情包|动图|gif|live2d|桌宠|动作参考|手书/i, slot: "idle", label: "特色挂机小动作", why: "带有动作/动图参考价值，适合扩充挂机动作池" },
];

const EXCLUDE_NON_MOTION_RE = /教程安装|报错|配置|面试|论文|政治|新闻|财报|代码架构|数学题|考研真题/;

export interface RawRanaSearchItem {
  item?: { id?: string; platform?: string; kind?: string; url?: string; title?: string; author?: string };
  notes?: { preview?: string };
}

export function extractMotionIdeasFromRanaItems(
  rawItems: readonly RawRanaSearchItem[],
  existingSourceKeys: ReadonlySet<string>,
  now = Date.now(),
): MotionIdeaItem[] {
  const out: MotionIdeaItem[] = [];
  const seen = new Set<string>(existingSourceKeys);

  for (const entry of rawItems) {
    const it = entry?.item;
    if (!it) continue;
    const title = String(it.title ?? "").replace(/\s+/g, " ").trim();
    const note = String(entry.notes?.preview ?? "").replace(/\s+/g, " ").trim();
    const combined = `${title} ${note}`.trim();
    if (title.length < 3 || EXCLUDE_NON_MOTION_RE.test(combined)) continue;

    const matched = MOTION_RULES.find((r) => r.re.test(combined));
    if (!matched) continue;

    const sourceKey = String(it.url || it.id || title).trim().slice(0, 200);
    if (!sourceKey || seen.has(sourceKey)) continue;
    seen.add(sourceKey);

    const id = `idea_${crypto.createHash("sha1").update(sourceKey).digest("hex").slice(0, 10)}`;
    const platform = PLATFORM_LABEL[String(it.platform ?? "")] ?? String(it.platform ?? "收藏");
    out.push({
      id,
      sourceKey,
      title: title.slice(0, 72),
      platform,
      url: String(it.url ?? "").trim(),
      suggestedSlot: matched.slot,
      suggestedLabel: matched.label,
      why: matched.why,
      status: "pending",
      discoveredAt: now,
      updatedAt: now,
    });
    if (out.length >= 12) break;
  }
  return out;
}

export async function scanRanaForMotionIdeas(opts?: { force?: boolean; now?: number }): Promise<{
  ok: boolean;
  added: number;
  totalPending: number;
  message: string;
}> {
  const now = opts?.now ?? Date.now();
  if (privacyOn()) {
    return { ok: false, added: 0, totalPending: 0, message: "隐私模式开启中，已跳过访问收藏库" };
  }
  const st = loadStore(now);
  if (!opts?.force && (!st.prefs.enabled || !st.prefs.fromRana)) {
    return { ok: false, added: 0, totalPending: st.ideas.filter((i) => i.status === "pending").length, message: "「自主学动作」或「从收藏发现灵感」开关未打开" };
  }
  if (!ranaReady()) {
    return { ok: false, added: 0, totalPending: st.ideas.filter((i) => i.status === "pending").length, message: "收藏库 rana 当前未连接（云端与本机直连均未就绪）" };
  }

  const r = await ranaRequest("/api/v1/library/search", { q: "", view: "both", limit: "80" });
  if (!r.ok) {
    return { ok: false, added: 0, totalPending: st.ideas.filter((i) => i.status === "pending").length, message: `拉取 rana 收藏失败：${r.error ?? `HTTP ${r.status}`}` };
  }

  const body = (r.body && typeof r.body === "object" ? r.body : {}) as { items?: RawRanaSearchItem[] };
  const rawItems = Array.isArray(body.items) ? body.items : [];
  const existingKeys = new Set(st.ideas.map((i) => i.sourceKey));
  const fresh = extractMotionIdeasFromRanaItems(rawItems, existingKeys, now);
  st.ideas = [...fresh, ...st.ideas].slice(0, 40);
  st.lastScanAt = now;
  saveStore(st);

  const totalPending = st.ideas.filter((i) => i.status === "pending").length;
  if (fresh.length) {
    const first = fresh[0];
    broadcast({
      type: "idle_thought",
      payload: {
        text: `✨ 逛你收藏看到「${first.title.slice(0, 18)}…」，好想学成「${first.suggestedLabel}」动作呀，控制台点一下我就学~`,
        emotion: "curious",
      },
    });
  }
  return {
    ok: true,
    added: fresh.length,
    totalPending,
    message: fresh.length
      ? `从近期收藏里发现了 ${fresh.length} 条可学动作灵感`
      : "近期收藏里暂时没有新的可学动作灵感",
  };
}

export function decideMotionIdea(
  id: string,
  decision: "dismiss" | "learn",
  opts?: { characterDesc?: string; now?: number; recordMemory?: boolean },
): { ok: boolean; item?: MotionIdeaItem; message: string; quotaRemaining: number } {
  const now = opts?.now ?? Date.now();
  const st = loadStore(now);
  const item = st.ideas.find((x) => x.id === id);
  if (!item) {
    return { ok: false, message: "未找到这条动作灵感", quotaRemaining: Math.max(0, st.prefs.dailyQuotaMax - st.prefs.dailyUsedCount) };
  }

  if (decision === "dismiss") {
    item.status = "dismissed";
    item.updatedAt = now;
    saveStore(st);
    return { ok: true, item, message: `已跳过「${item.suggestedLabel}」，不会再重复推荐`, quotaRemaining: Math.max(0, st.prefs.dailyQuotaMax - st.prefs.dailyUsedCount) };
  }

  if (!st.prefs.enabled) {
    return { ok: false, item, message: "请先打开「自主学动作总开关」再批准学习", quotaRemaining: Math.max(0, st.prefs.dailyQuotaMax - st.prefs.dailyUsedCount) };
  }
  if (st.prefs.dailyUsedCount >= st.prefs.dailyQuotaMax) {
    return { ok: false, item, message: `今日自主学习额度已达上限（${st.prefs.dailyQuotaMax} 次/天），明天自动恢复`, quotaRemaining: 0 };
  }

  st.prefs.dailyUsedCount += 1;
  item.status = "learned";
  item.updatedAt = now;
  const basePrompt = spriteVideoPrompt(item.suggestedSlot, opts?.characterDesc || "");
  item.learnedPrompt = `【灵感来源：${item.platform}《${item.title}》】\n${basePrompt}`;
  saveStore(st);

  if (opts?.recordMemory !== false) {
    try {
      addEpisode(
        `从主人的${item.platform}收藏《${item.title}》里挑中了动作灵感，记录并开始练习「${item.suggestedLabel}」（槽位 ${item.suggestedSlot}）`,
        {
          kind: "自我念想",
          emotion: "happy",
          basis: "inner",
        },
      );
    } catch {  }
  }

  const remaining = Math.max(0, st.prefs.dailyQuotaMax - st.prefs.dailyUsedCount);
  const hint2d = st.prefs.allow2dAiGen
    ? "已为 2D 立绘准备好专属图生视频提示词，也可直接把原视频拖入「短视频学动作」一键转成 3D/Live2D 动作"
    : "已记进学习清单（2D 自动生图开关未开，可复制专属动作提示词或拖入原视频一键转成 3D/Live2D 动作）";

  return {
    ok: true,
    item,
    message: `已批准学习「${item.suggestedLabel}」并记入回忆星空！${hint2d}（今日剩余额度 ${remaining} 次）`,
    quotaRemaining: remaining,
  };
}
