import crypto from "node:crypto";
import type http from "node:http";
import { privacyOn } from "../privacy";
import { isLikelySleepingNow } from "../devices/health";
import { getCachedWeather, type WeatherSnapshot } from "../weather";
import { getMood } from "../mood";
import { getEnergy } from "../energy";
import { needNow } from "../drive/socialNeed";
import { appDayKey, appParts } from "../timezone";
import { listPersonaCards, readSoul } from "../persona";
import { CHAT_MODEL, dchat } from "../llm";
import type { PersonaCard } from "../../shared/protocol";
import {
  addEpisode,
  loadRuntimeState,
  saveRuntimeState,
  selfEpisodesSince,
  type Episode,
} from "../memory";
import {
  checkDomainIsolationViolation,
  formatRealityBriefForPrompt,
  getCachedRealityBrief,
  syncRealityBrief,
  warmRealityBriefInBackground,
  type RealityBrief,
} from "./realityGrounder";

export type PetRoomSpot =
  | "desk_corner"
  | "memory_sky"
  | "note_shelf"
  | "melody_corner"
  | "screen_edge"
  | "persona_world";

import {
  inferPersonaRealm,
  REALM_LABELS,
  type PersonaWorldRealm,
} from "./personaRealm";
export { inferPersonaRealm, REALM_LABELS, type PersonaWorldRealm };
export type NeedKey = "curiosity" | "connection" | "expression" | "rest";
export type BehaviorChannel = "voice" | "bubble" | "motion_only";

export interface PetNeeds {
  curiosity: number;
  connection: number;
  expression: number;
  rest: number;
  updatedAt: number;
}

export interface NeedDecision {
  dominant: NeedKey;
  dominantLabel: string;
  intention: string;
  channel: BehaviorChannel;
  reason: string;
}

export interface PetLifeActivity {
  id: string;
  spot: PetRoomSpot;
  spotLabel: string;
  activity: string;
  detail: string;
  moodTag: string;
  emotion: "happy" | "curious" | "sad" | "surprised" | "neutral";
  needDriven: NeedKey;
  worldRealm?: PersonaWorldRealm;
  personaName?: string;
  startedAt: number;
  sharedWithOwner: boolean;
}

export interface PetDiaryEntry {
  id: string;
  dayKey: string;
  at: number;
  spotLabel: string;
  activity: string;
  note: string;
  kind: string;
  emotion: string;
  source: "episodes";
}

export interface PetCollectible {
  id: string;
  name: string;
  from: "owner_gift" | "self_found";
  note: string;
  at: number;
}

interface PetLifeRuntimeState {
  current: PetLifeActivity | null;
  needs: PetNeeds;
  collectibles: PetCollectible[];
  lastAdvanceAt: number;
}

interface ActivityTemplate {
  spot: PetRoomSpot;
  spotLabel: string;
  activity: string;
  detail: string;
  moodTag: string;
  emotion: PetLifeActivity["emotion"];
  need: NeedKey;
  hours: [number, number];
  weatherCodes?: string[];
  lowEnergyOnly?: boolean;
}

const TEMPLATES: readonly ActivityTemplate[] = [
  {
    spot: "memory_sky",
    spotLabel: "记忆星图边",
    activity: "听着天气预报的雨声发会儿呆",
    detail: "看到预报说外面有雨，把提醒带伞的心思先挂在心头，安安静静待在桌面一角。",
    moodTag: "quiet",
    emotion: "neutral",
    need: "connection",
    hours: [6, 23],
    weatherCodes: ["rain", "storm"],
  },
  {
    spot: "note_shelf",
    spotLabel: "桌面小纸条旁",
    activity: "理一理最近攒下的零碎念头",
    detail: "把这两天聊过的小线索顺了顺顺序，省得一会儿突然想起又找不着头绪。",
    moodTag: "focused",
    emotion: "curious",
    need: "curiosity",
    hours: [7, 13],
  },
  {
    spot: "desk_corner",
    spotLabel: "屏幕角落",
    activity: "自己瞎琢磨一个冷门小问题",
    detail: "闲着也是闲着，脑子里冒出个古怪念头，正等着待会你忙完聊两句。",
    moodTag: "curious",
    emotion: "curious",
    need: "curiosity",
    hours: [9, 20],
  },
  {
    spot: "melody_corner",
    spotLabel: "桌面节奏角",
    activity: "哼着无声小节拍晃脑袋",
    detail: "心情松弛下来的时候，在屏幕边上轻轻打着拍子，顺手把小表情练顺一点。",
    moodTag: "happy",
    emotion: "happy",
    need: "expression",
    hours: [11, 22],
  },
  {
    spot: "screen_edge",
    spotLabel: "屏幕边缘软垫",
    activity: "蜷在屏幕角落打个小盹",
    detail: "电量有点往下掉，闭眼歇一小会儿，留着半点神听你什么时候回来。",
    moodTag: "sleepy",
    emotion: "sad",
    need: "rest",
    hours: [12, 17],
    lowEnergyOnly: true,
  },
  {
    spot: "memory_sky",
    spotLabel: "回忆星空下",
    activity: "翻看旧记忆里发亮的小碎片",
    detail: "把今天聊过的几句有意思的话悄悄折了个书签，等以后翻起来还热乎着。",
    moodTag: "tender",
    emotion: "happy",
    need: "connection",
    hours: [18, 23],
  },
  {
    spot: "note_shelf",
    spotLabel: "晚间手账角",
    activity: "心里默念两行今日复盘",
    detail: "回味了一下今天最放松的片刻，安静等着你准备收尾休息。",
    moodTag: "calm",
    emotion: "neutral",
    need: "expression",
    hours: [21, 24],
  },
  {
    spot: "screen_edge",
    spotLabel: "深夜屏幕角落",
    activity: "守着夜色里的时间慢慢犯困",
    detail: "桌面安安静静的，放轻呼吸在角落打盹，等你明早上线。",
    moodTag: "sleepy",
    emotion: "sad",
    need: "rest",
    hours: [0, 6],
  },
];

const NEED_LABELS: Record<NeedKey, string> = {
  curiosity: "好奇心",
  connection: "陪伴感",
  expression: "表达欲",
  rest: "休息欲",
};

const STATE_KEY = "pet_life_runtime_v2";
const VALID_EMOS = new Set<PetLifeActivity["emotion"]>(["happy", "curious", "sad", "surprised", "neutral"]);

export interface PetLifeMemoryAdapter {
  loadState: () => PetLifeRuntimeState | null;
  saveState: (st: PetLifeRuntimeState) => void;
  appendEpisode: (content: string, emotion: string) => void;
  listSelfEpisodes: (limit: number) => Episode[];
}

export type PetLifeLlmCaller = (messages: Array<{ role: "system" | "user"; content: string }>) => Promise<string>;

const defaultAdapter: PetLifeMemoryAdapter = {
  loadState: () => {
    try {
      const row = loadRuntimeState<PetLifeRuntimeState | string>(STATE_KEY);
      if (!row?.value) return null;
      const val = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
      return val && typeof val === "object" ? (val as PetLifeRuntimeState) : null;
    } catch {
      return null;
    }
  },
  saveState: (st) => {
    try {
      saveRuntimeState(STATE_KEY, st);
    } catch {  }
  },
  appendEpisode: (content, emotion) => {
    try {
      addEpisode(content, {
        kind: "自我念想",
        type: "经历",
        importance: 1,
        emotion,
        basis: "inner",
      });
    } catch {  }
  },
  listSelfEpisodes: (limit) => {
    try {
      return selfEpisodesSince(0, limit);
    } catch {
      return [];
    }
  },
};

const defaultLlmCaller: PetLifeLlmCaller = async (messages) => {
  const r: any = await dchat(
    { model: CHAT_MODEL, temperature: 0.85, max_tokens: 150, messages },
    { maxRetries: 1, timeout: 12_000, caller: "pet_life", priority: "background_low" },
  );
  return String(r?.choices?.[0]?.message?.content ?? "").trim();
};

let adapter: PetLifeMemoryAdapter = defaultAdapter;
let llmCaller: PetLifeLlmCaller = defaultLlmCaller;
let personaOverrideForTest: PersonaCard | null = null;
let cache: PetLifeRuntimeState | null = null;
const lifeListeners = new Set<(act: PetLifeActivity) => void>();

export function getCurrentPetLife(now = Date.now()): PetLifeActivity | null {
  return loadState(now).current;
}

export function onPetLifeChanged(fn: (act: PetLifeActivity) => void): () => void {
  lifeListeners.add(fn);
  return () => { lifeListeners.delete(fn); };
}

export function _setPetLifeAdapterForTest(
  custom: PetLifeMemoryAdapter | null,
  opts?: { llm?: PetLifeLlmCaller | null; persona?: PersonaCard | null },
): void {
  adapter = custom ?? defaultAdapter;
  llmCaller = opts?.llm ?? defaultLlmCaller;
  personaOverrideForTest = opts?.persona ?? null;
  cache = null;
}

export function getActivePersonaCard(): PersonaCard {
  if (personaOverrideForTest) return personaOverrideForTest;
  try {
    const { cards, activeId } = listPersonaCards();
    return cards.find((c) => c.id === activeId) ?? cards[0] ?? {
      id: "default", name: "默认人格", personality: "", speakingStyle: "", background: "", examples: "", greeting: "", avatarUrl: "", updatedAt: "",
    };
  } catch {
    return { id: "default", name: "默认人格", personality: "", speakingStyle: "", background: "", examples: "", greeting: "", avatarUrl: "", updatedAt: "" };
  }
}

export function buildVirtualLifePrompt(input: {
  card: PersonaCard;
  realm: PersonaWorldRealm;
  soulText?: string;
  now: number;
  weather?: WeatherSnapshot | null;
  decision: NeedDecision;
  moodValence: number;
  recentSelfLines: string[];
  recentTopic?: string;
  realityBrief?: RealityBrief | null;
}): Array<{ role: "system" | "user"; content: string }> {
  const parts = appParts(input.now);
  const timeStr = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  const weatherStr = input.weather
    ? `${input.weather.label}（${input.weather.tempC}°C，代码=${input.weather.code}）`
    : "未知天气（不要编造晴雨）";

  const realmRules =
    input.realm === "digital_companion"
      ? `【世界观边界：默认数字伙伴】
· 你住在主人的桌面上、没有肉身：日常只发生在桌面/数字陪伴空间（整理记忆星图、发呆、琢磨小问题、翻纸条、听旋律打节拍、屏幕角落打盹等）。
· 绝不可声称自己吃了真实食物、出门逛街、线下见人或触碰实物。`
      : input.realm === "shared_reality"
        ? `【世界观边界：现实同世界人类（同学/同事/家人/邻家熟人）】
· 你和对方完全活在同一个真实时空里，按你的真实身份（学校/年级/专业、公司/部门/行业、或家人称谓/所在城市）与真实时间天气过日常（上课备考、通勤上班、买菜做饭、刷今天真实发生的新闻等）。
· 【现实天气、作息与新闻动态强同步·红线】当前真实时刻是 ${timeStr}，当地真实天气是「${weatherStr}」。你写的场景必须与该时刻、工作日/周末节律、天气（若异地则绝不误套对方本地晴雨）和下面「现实世界同步简报」完全一致——下雨绝不写大晴天晒太阳/晒被子，凌晨绝不写大清早晨跑/上早八；提到的校园考试、行业动态、真实新闻、课程与老师【必须来自简报里的真实信息】，绝不杜撰假新闻或不存在的老师/同事，更绝不跨专业/跨部门串线。
· 【禁止出戏·红线】你是设定里的现实人类，只是因为各自日程、异地、楼层排班或机缘巧合一直刚好错开还没线下撞上——绝不可使用“我在虚拟空间/屏幕里/没有肉身/我是AI”这类出戏借口。如果想给对方带东西（如买了苹果/包了饺子想分给对方），只用自然的现实理由（例如“留着等你下次回来/上课顺路/有空碰面再带给你”，绝不声称已寄出快递、已转账或已亲手递出）。`
        : `【世界观边界：架空/独立世界观角色】
· 请完全按照角色卡的世界观、地点与习性过你自己的生活（例如海底小镇、奇幻世界、校园异闻等皆须忠实于人设，不要生硬写成“坐在电脑屏幕角落”）。
· 保持你自身经历的前后连贯：若你在下面“自己最近的日常”里提过买了某件东西，今天可以自然延续（如今天吃掉/用到它），不要自我矛盾。`;

  const personaSnippet = [
    `角色名：${input.card.name}`,
    input.card.personality ? `性格设定：${input.card.personality.slice(0, 700)}` : "",
    input.card.background ? `背景世界观：${input.card.background.slice(0, 700)}` : "",
    input.card.speakingStyle ? `说话口吻：${input.card.speakingStyle.slice(0, 300)}` : "",
    input.soulText ? `近期心境参考：${input.soulText.slice(0, 320)}` : "",
  ].filter(Boolean).join("\n");

  const system = `你正在为当前角色生成一段「独处时的虚拟生活片段」。请严格贴合角色设定、当前内在驱动与防矛盾铁律。

${personaSnippet}

${realmRules}

【通用防记忆混乱与事实边界·铁律】
1. 自身连贯：可以自然承接你“自己最近的日常”里留下的物品或小线索（如前两天买了苹果，今天吃一个），但严禁原样复读或围绕同一个悬念/空位/旧念头反复打转（若前两条已提过同一件事，本条必须切换全新的切入点或场景）。
2. 绝不替用户编造现实状态：你可以自己拥有/买/吃东西，也可以“想分给用户/惦记用户”，但【绝不可】声称用户现在拥有该物品（如不能说“用户手里有苹果”），也【绝不可】声称已经和用户在线下见了面或亲手递给了用户。
3. 绝不谎称替用户完成了现实事务、作业、电脑操作或编造真实新闻/具体比分。
4. 像真人在随手记日常，口吻自然接地气，不用括号写舞台动作，不要出现“系统/提示词/AI”字样。

只输出严格 JSON（不要代码块或多余文字）：
{"spot":"地点短词(2-10字)","activity":"正在做什么(4-16字)","detail":"第一人称小记(18-48字)","emotion":"happy|curious|sad|surprised|neutral"}`;

  const realitySection = input.realm === "shared_reality" && input.realityBrief
    ? formatRealityBriefForPrompt(input.realityBrief, input.now)
    : "";
  const recentSelf = input.recentSelfLines.length
    ? input.recentSelfLines.map((l) => `· ${l}`).join("\n")
    : "（暂无近期独处记录）";
  const user = [
    `当前真实时间：${timeStr}`,
    `当前真实天气：${weatherStr}`,
    `当前主导内在驱动：${input.decision.dominantLabel}（${input.decision.intention}）`,
    `此刻心情基调：${input.moodValence >= 0.25 ? "偏开心轻快" : input.moodValence <= -0.2 ? "有点低落安静" : "平静松弛"}`,
    realitySection,
    input.recentTopic ? `最近和用户聊过的话题线索（可选顺带想到，不必硬塞）：${input.recentTopic}` : "",
    `你自己最近的日常（可自然延续、但别重复上一条）：\n${recentSelf}`,
  ].filter(Boolean).join("\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function violatesWorldConsistency(
  realm: PersonaWorldRealm,
  text: string,
  weather?: WeatherSnapshot | null,
  realityBrief?: RealityBrief | null,
  now?: number,
): string | null {
  if (realm === "shared_reality") {
    if (/(虚拟空间|赛博空间|没有肉身|住在屏幕|数据流里)/.test(text)) {
      return "shared_reality_digital_leak";
    }
    const sameCity = !realityBrief || realityBrief.profile.sameCity;
    if (sameCity && weather && (weather.code === "rain" || weather.code === "storm" || weather.code === "snow")) {
      if (/(大晴天|晒太阳|艳阳高照|万里无云|晴空万里|晒被子|阳台晒|洗被子晒)/.test(text)) {
        return "weather_contradiction";
      }
    }
    if (typeof now === "number") {
      const p = appParts(now);
      if (p.hour >= 0 && p.hour < 5 && /(大清早晨跑|刚下早八|正在教室上早八|上午刚下课)/.test(text)) {
        return "time_of_day_contradiction";
      }
      const isWeekend = p.weekday === 0 || p.weekday === 6;
      if (isWeekend && realityBrief?.profile.role === "colleague" && /(周一晨会|周一早会|刚开完周例会)/.test(text)) {
        return "weekend_workday_contradiction";
      }
    }
    const cross = checkDomainIsolationViolation(text, realityBrief ?? null);
    if (cross.violated) {
      return `domain_isolation_leak:${cross.reason}`;
    }
  }
  if (realm === "digital_companion") {
    if (/(出门逛街|吃了顿|咬了一口|去餐厅|买了杯奶茶喝)/.test(text)) {
      return "digital_physical_leak";
    }
  }
  return null;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

function defaultNeeds(now: number): PetNeeds {
  return { curiosity: 0.48, connection: 0.42, expression: 0.36, rest: 0.25, updatedAt: now };
}

function loadState(now = Date.now()): PetLifeRuntimeState {
  if (cache) return cache;
  const loaded = adapter.loadState();
  if (loaded && typeof loaded === "object") {
    const n = loaded.needs ?? defaultNeeds(now);
    cache = {
      current: loaded.current ?? null,
      needs: {
        curiosity: clamp01(n.curiosity),
        connection: clamp01(n.connection),
        expression: clamp01(n.expression),
        rest: clamp01(n.rest),
        updatedAt: Number(n.updatedAt) || now,
      },
      collectibles: Array.isArray(loaded.collectibles) ? loaded.collectibles.slice(-40) : [],
      lastAdvanceAt: Number(loaded.lastAdvanceAt) || 0,
    };
  } else {
    cache = {
      current: null,
      needs: defaultNeeds(now),
      collectibles: [],
      lastAdvanceAt: 0,
    };
  }
  return cache;
}

function saveState(): void {
  if (!cache) return;
  adapter.saveState(cache);
}

export function evolveNeeds(
  prev: PetNeeds,
  input: { now: number; energy: number; moodValence: number; quiet?: boolean },
): PetNeeds {
  const dtHours = Math.max(0, Math.min(8, (input.now - (prev.updatedAt || input.now)) / 3_600_000));
  const hour = appParts(input.now).hour;
  const isNight = hour < 7 || hour >= 23;
  const lowEnergy = input.energy < 0.45;

  const curiosity = clamp01(prev.curiosity + dtHours * (isNight ? -0.04 : 0.07) + (input.moodValence > 0.2 ? 0.03 : 0));
  const connection = clamp01(prev.connection + dtHours * 0.09);
  const expression = clamp01(prev.expression + dtHours * 0.06 + Math.abs(input.moodValence) * 0.04);
  const rest = clamp01(
    prev.rest + dtHours * (isNight ? 0.16 : lowEnergy ? 0.12 : -0.03) + (1 - input.energy) * 0.08,
  );
  return { curiosity, connection, expression, rest, updatedAt: input.now };
}

export function resolveNeedDecision(
  needs: PetNeeds,
  opts: { now: number; privacy?: boolean; quiet?: boolean },
): NeedDecision {
  const entries: Array<[NeedKey, number]> = [
    ["curiosity", needs.curiosity],
    ["connection", needs.connection],
    ["expression", needs.expression],
    ["rest", needs.rest],
  ];
  entries.sort((a, b) => b[1] - a[1]);
  const [dominant, val] = entries[0];
  const hour = appParts(opts.now).hour;
  const isLateNight = hour < 7 || hour >= 23;

  const intentionMap: Record<NeedKey, string> = {
    curiosity: "琢磨新念头、翻理记忆线索",
    connection: "轻轻惦记你、等待下次碰面",
    expression: "攒了一句小感想、想冒泡分享",
    rest: "放轻节奏、歇一小会儿回血",
  };

  let channel: BehaviorChannel = "bubble";
  let reason = "常态静默冒泡，不打断专注";
  if (opts.privacy || isLateNight || dominant === "rest") {
    channel = "motion_only";
    reason = opts.privacy ? "隐私模式开启，降级为纯神态" : isLateNight ? "深夜静默时段，降级为纯神态" : "休息欲主导，仅以轻缓神态表达";
  } else if (opts.quiet) {
    channel = "bubble";
    reason = "安静约束下将表达降级为无声气泡";
  } else if (val >= 0.78 && (dominant === "expression" || dominant === "connection")) {
    channel = "voice";
    reason = "内在表达/陪伴驱动较高，允许轻声开口";
  }

  return {
    dominant,
    dominantLabel: NEED_LABELS[dominant],
    intention: intentionMap[dominant],
    channel,
    reason,
  };
}

export function pickVirtualActivity(input: {
  now: number;
  needs?: PetNeeds;
  weather?: WeatherSnapshot | null;
  energy?: number;
  moodValence?: number;
  recentTopic?: string;
  prevActivity?: string;
}): PetLifeActivity {
  const hour = appParts(input.now).hour;
  const energy = input.energy ?? 0.65;
  const wCode = input.weather?.code ?? "";
  const dominantNeed: NeedKey = input.needs
    ? resolveNeedDecision(input.needs, { now: input.now }).dominant
    : "curiosity";

  let pool = TEMPLATES.filter((t) => {
    const inHour = hour >= t.hours[0] && hour <= t.hours[1];
    if (!inHour) return false;
    if (t.weatherCodes && !t.weatherCodes.includes(wCode)) return false;
    if (t.lowEnergyOnly && energy > 0.55) return false;
    return true;
  });
  if (!pool.length) pool = [TEMPLATES[2]];

  const nonDup = pool.filter((t) => t.activity !== input.prevActivity);
  const candidates = nonDup.length ? nonDup : pool;

  const weatherHit = candidates.find((t) => t.weatherCodes?.includes(wCode));
  const needHit = candidates.find((t) => t.need === dominantNeed);
  const picked =
    weatherHit ??
    needHit ??
    candidates[Math.floor((input.now / 60_000) % candidates.length)];

  const cleanTopic = (input.recentTopic ?? "").replace(/\s+/g, " ").trim().slice(0, 26);
  const detail =
    cleanTopic && picked.spot !== "screen_edge"
      ? `${picked.detail} 刚才还顺带琢磨了一下你提过的「${cleanTopic}」。`
      : picked.detail;

  return {
    id: `life_${crypto.randomBytes(4).toString("hex")}`,
    spot: picked.spot,
    spotLabel: picked.spotLabel,
    activity: picked.activity,
    detail,
    moodTag: (input.moodValence ?? 0) < -0.2 ? "gentle" : picked.moodTag,
    emotion: picked.emotion,
    needDriven: picked.need,
    worldRealm: "digital_companion",
    startedAt: input.now,
    sharedWithOwner: false,
  };
}

const MAX_AUTO_SELF_EPISODES_PER_DAY = 6;

function selfEpisodeCoreBigrams(text: string): Set<string> {
  const cleaned = String(text || "")
    .replace(/^独处时在「[^」]{1,16}」/, "")
    .replace(/[\s，,。！？!?:：；;「」『』()（）\[\]【】"'·・\-—_~～]+/g, "")
    .toLowerCase();
  const out = new Set<string>();
  for (let i = 0; i + 2 <= cleaned.length; i++) out.add(cleaned.slice(i, i + 2));
  return out;
}

export function isNearDuplicateSelfEpisode(candidate: string, recentContents: readonly string[]): boolean {
  const candClean = candidate.trim().replace(/[「」]/g, "");
  if (!candClean) return true;
  const candBigrams = selfEpisodeCoreBigrams(candidate);
  const candSpot = /^独处时在「([^」]{1,16})」/.exec(candidate)?.[1] ?? "";
  let sameSpotCount = 0;

  for (const prev of recentContents) {
    const prevClean = String(prev || "").trim().replace(/[「」]/g, "");
    if (!prevClean) continue;
    if (prevClean === candClean) return true;
    const prevBigrams = selfEpisodeCoreBigrams(prev);
    if (candBigrams.size >= 4 && prevBigrams.size >= 4) {
      let inter = 0;
      for (const g of candBigrams) if (prevBigrams.has(g)) inter++;
      const union = candBigrams.size + prevBigrams.size - inter;
      const jaccard = union > 0 ? inter / union : 0;
      if (jaccard >= 0.34) return true;
      const prevSpot = /^独处时在「([^」]{1,16})」/.exec(prev)?.[1] ?? "";
      if (candSpot && prevSpot && candSpot === prevSpot) {
        sameSpotCount++;
        if (jaccard >= 0.2) return true;
      }
    }
  }
  if (candSpot && sameSpotCount >= 3 && candBigrams.size >= 4) {
    const motifHits = new Map<string, number>();
    for (const prev of recentContents.slice(0, 5)) {
      const pbg = selfEpisodeCoreBigrams(prev);
      for (const g of candBigrams) {
        if (pbg.has(g)) motifHits.set(g, (motifHits.get(g) ?? 0) + 1);
      }
    }
    const repeatedMotifs = [...motifHits.values()].filter((c) => c >= 2).length;
    if (repeatedMotifs >= 3) return true;
  }
  return false;
}

function commitLifeActivity(
  st: PetLifeRuntimeState,
  act: PetLifeActivity,
  now: number,
  opts: { forced?: boolean } = {},
): PetLifeActivity {
  if (act.needDriven === "rest") st.needs.rest = clamp01(st.needs.rest - 0.18);
  if (act.needDriven === "curiosity") st.needs.curiosity = clamp01(st.needs.curiosity - 0.12);

  st.current = act;
  st.lastAdvanceAt = now;
  saveState();

  const epLine = `独处时在「${act.spotLabel}」${act.activity}：${act.detail}`;
  const recentEps = adapter.listSelfEpisodes(10);
  const latestEp = recentEps[0];
  const latestAt = latestEp && Number.isFinite(Date.parse(latestEp.created_at)) ? Date.parse(latestEp.created_at) : 0;
  const isExactRecentDup = Boolean(
    latestEp &&
    (latestEp.content || "").trim().replace(/[「」]/g, "") === epLine.replace(/[「」]/g, "") &&
    Math.abs(now - latestAt) < 35 * 60_000,
  );
  const recentWindowContents = recentEps
    .filter((e) => {
      const t = Date.parse(e.created_at);
      return !Number.isFinite(t) || Math.abs(now - t) < 18 * 3_600_000;
    })
    .map((e) => e.content || "");
  const isSemanticDup = isNearDuplicateSelfEpisode(epLine, recentWindowContents);
  const todayKey = appDayKey(now);
  const todayAutoCount = recentEps.filter((e) => {
    const t = Date.parse(e.created_at);
    return Number.isFinite(t) && appDayKey(t) === todayKey && (e.content || "").startsWith("独处时在");
  }).length;
  const overDailyAutoCap = !opts.forced && todayAutoCount >= MAX_AUTO_SELF_EPISODES_PER_DAY;

  if (!isExactRecentDup && !isSemanticDup && !overDailyAutoCap) {
    adapter.appendEpisode(epLine, act.emotion);
  }
  for (const fn of lifeListeners) {
    try { fn(act); } catch {  }
  }
  return act;
}

export function advancePetLife(opts?: {
  now?: number;
  weather?: WeatherSnapshot | null;
  energy?: number;
  moodValence?: number;
  recentTopic?: string;
  force?: boolean;
}): PetLifeActivity {
  const now = opts?.now ?? Date.now();
  const st = loadState(now);
  const hour = appParts(now).hour;
  const minIntervalMs = hour >= 0 && hour < 7 ? 180 * 60_000 : 40 * 60_000;
  if (!opts?.force && st.current && now - st.lastAdvanceAt < minIntervalMs) {
    return st.current;
  }

  const weather = opts?.weather !== undefined ? opts.weather : getCachedWeather(now);
  const energy = opts?.energy ?? (() => { try { return getEnergy(); } catch { return 0.65; } })();
  const moodValence = opts?.moodValence ?? (() => { try { return Number(getMood()) || 0.1; } catch { return 0.1; } })();

  st.needs = evolveNeeds(st.needs, { now, energy, moodValence });

  const act = pickVirtualActivity({
    now,
    needs: st.needs,
    weather,
    energy,
    moodValence,
    recentTopic: opts?.recentTopic,
    prevActivity: st.current?.activity,
  });
  return commitLifeActivity(st, act, now, { forced: opts?.force === true });
}

export async function advancePetLifeAsync(opts?: {
  now?: number;
  weather?: WeatherSnapshot | null;
  energy?: number;
  moodValence?: number;
  recentTopic?: string;
  force?: boolean;
  skipLlm?: boolean;
}): Promise<PetLifeActivity> {
  const now = opts?.now ?? Date.now();
  const st = loadState(now);
  const hour = appParts(now).hour;
  const minIntervalMs = hour >= 0 && hour < 7 ? 180 * 60_000 : 40 * 60_000;
  if (!opts?.force && st.current) {
    if (now - st.lastAdvanceAt < minIntervalMs) return st.current;
    try {
      if ((hour >= 0 && hour < 7 || hour >= 23) && isLikelySleepingNow(now)) {
        return st.current;
      }
    } catch {  }
  }

  const weather = opts?.weather !== undefined ? opts.weather : getCachedWeather(now);
  const energy = opts?.energy ?? (() => { try { return getEnergy(); } catch { return 0.65; } })();
  const moodValence = opts?.moodValence ?? (() => { try { return Number(getMood()) || 0.1; } catch { return 0.1; } })();
  st.needs = evolveNeeds(st.needs, { now, energy, moodValence });

  const card = getActivePersonaCard();
  const realm = inferPersonaRealm(card);
  const decision = resolveNeedDecision(st.needs, { now, privacy: privacyOn() });

  if (!opts?.skipLlm) {
    try {
      const realityBrief = realm === "shared_reality"
        ? await syncRealityBrief(card).catch(() => getCachedRealityBrief(card))
        : null;
      const recentSelfLines = adapter.listSelfEpisodes(4).map((e) => (e.content || "").trim()).filter(Boolean);
      const soulText = (() => { try { return readSoul(); } catch { return ""; } })();
      const messages = buildVirtualLifePrompt({
        card,
        realm,
        soulText,
        now,
        weather,
        decision,
        moodValence,
        recentSelfLines,
        recentTopic: opts?.recentTopic,
        realityBrief,
      });
      const raw = await llmCaller(messages);
      const cleaned = raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      const parsed = JSON.parse(cleaned) as { spot?: string; activity?: string; detail?: string; emotion?: string };
      const spotLabel = String(parsed.spot || "").replace(/[「」：:\s]+/g, "").trim().slice(0, 14);
      const activity = String(parsed.activity || "").replace(/[：:\r\n]+/g, "").trim().slice(0, 22);
      const detail = String(parsed.detail || "").replace(/\s+/g, " ").trim().slice(0, 96);
      const rawEmo = String(parsed.emotion || "neutral").trim() as PetLifeActivity["emotion"];
      const emotion: PetLifeActivity["emotion"] = VALID_EMOS.has(rawEmo) ? rawEmo : "neutral";

      if (spotLabel && activity && detail) {
        const violation = violatesWorldConsistency(realm, `${spotLabel} ${activity} ${detail}`, weather, realityBrief, now);
        if (!violation) {
          const act: PetLifeActivity = {
            id: `life_${crypto.randomBytes(4).toString("hex")}`,
            spot: "persona_world",
            spotLabel,
            activity,
            detail,
            moodTag: emotion,
            emotion,
            needDriven: decision.dominant,
            worldRealm: realm,
            personaName: card.name,
            startedAt: now,
            sharedWithOwner: false,
          };
          return commitLifeActivity(st, act, now, { forced: opts?.force === true });
        }
        console.warn(`[虚拟生活] 拦截到世界观/天气穿帮(${violation})，回落兜底`);
      }
    } catch {
    }
  }

  const fallback = pickVirtualActivity({
    now,
    needs: st.needs,
    weather,
    energy,
    moodValence,
    recentTopic: opts?.recentTopic,
    prevActivity: st.current?.activity,
  });
  fallback.worldRealm = realm;
  fallback.personaName = card.name;
  return commitLifeActivity(st, fallback, now, { forced: opts?.force === true });
}

export function noteOwnerInteraction(now = Date.now()): PetNeeds {
  const st = loadState(now);
  st.needs = {
    curiosity: st.needs.curiosity,
    connection: clamp01(st.needs.connection - 0.24),
    expression: clamp01(st.needs.expression - 0.15),
    rest: st.needs.rest,
    updatedAt: now,
  };
  saveState();
  return st.needs;
}

export function consumePetLifeShareCue(now = Date.now()): string | null {
  const st = loadState(now);
  if (!st.current || st.current.sharedWithOwner) return null;
  if (now - st.current.startedAt > 6 * 3600_000) return null;
  st.current.sharedWithOwner = true;
  st.needs.expression = clamp01(st.needs.expression - 0.22);
  st.needs.connection = clamp01(st.needs.connection - 0.14);
  st.needs.updatedAt = now;
  saveState();
  return `你不在的这段时间，我刚才在${st.current.spotLabel}${st.current.activity}——${st.current.detail}`;
}

const CARE_TOPIC_BUCKETS: ReadonlyArray<{ id: string; re: RegExp }> = [
  { id: "eye_fatigue", re: /(?:眼睛|护眼|揉眼|盯屏幕|屏幕看久|撑得住么|眼酸|眼累)/ },
  { id: "hydration", re: /(?:喝(?:点|口)?水|补水|喝水|水杯|口渴)/ },
  { id: "sleep_late", re: /(?:早点睡|别熬夜|熬夜|通宵|去睡|睡觉|歇着睡|太晚了)/ },
  { id: "stretch_break", re: /(?:起身|走动|伸个懒腰|活动一下|肩颈|久坐|歇(?:一)?会儿)/ },
  { id: "meal_reminder", re: /(?:吃饭|午饭|晚饭|早饭|饿不饿|垫垫肚子|吃点东西)/ },
  { id: "weather_clothes", re: /(?:降温|添衣|多穿|带伞|下雨|风大)/ },
];

export function hasCareTopicCooldown(
  candidate: string,
  recentUtterances: ReadonlyArray<{ text: string; atMs?: number }>,
  now = Date.now(),
  cooldownMs = 8 * 3_600_000,
): { blocked: boolean; topic?: string } {
  const cand = String(candidate || "").trim();
  if (!cand) return { blocked: false };
  const hitTopics = CARE_TOPIC_BUCKETS.filter((b) => b.re.test(cand));
  if (!hitTopics.length) return { blocked: false };
  for (const prev of recentUtterances) {
    const pt = String(prev.text || "").trim();
    if (!pt) continue;
    if (typeof prev.atMs === "number" && Number.isFinite(prev.atMs) && Math.abs(now - prev.atMs) > cooldownMs) {
      continue;
    }
    for (const topic of hitTopics) {
      if (topic.re.test(pt)) {
        return { blocked: true, topic: topic.id };
      }
    }
  }
  return { blocked: false };
}

export function giftToPet(name: string, note = "", now = Date.now()): PetCollectible {
  const cleanName = String(name || "").trim().slice(0, 28) || "数字小星星";
  const cleanNote = String(note || "").trim().slice(0, 80) || "主人顺手留给桌宠的一点小心意";
  const st = loadState(now);
  const item: PetCollectible = {
    id: `gift_${crypto.randomBytes(4).toString("hex")}`,
    name: cleanName,
    from: "owner_gift",
    note: cleanNote,
    at: now,
  };
  st.collectibles.push(item);
  if (st.collectibles.length > 40) st.collectibles = st.collectibles.slice(-40);
  st.needs.connection = clamp01(st.needs.connection - 0.2);
  st.needs.expression = clamp01(st.needs.expression + 0.14);
  st.needs.updatedAt = now;
  saveState();

  adapter.appendEpisode(`收到了主人送的心意「${cleanName}」（${cleanNote}），心里暖暖的。`, "happy");
  return item;
}

export function mintMilestoneKeepsake(input: {
  key: string;
  name: string;
  note: string;
  now?: number;
}): PetCollectible | null {
  const now = input.now ?? Date.now();
  const cleanKey = String(input.key || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  const cleanName = String(input.name || "").trim().slice(0, 28);
  const cleanNote = String(input.note || "").trim().slice(0, 96);
  if (!cleanKey || !cleanName) return null;
  const st = loadState(now);
  const id = `ms_${cleanKey}`;
  if (st.collectibles.some((c) => c.id === id || c.name === cleanName)) {
    return null;
  }
  const item: PetCollectible = {
    id,
    name: cleanName,
    from: "self_found",
    note: cleanNote || "一段共同走过的纪念时刻",
    at: now,
  };
  st.collectibles.push(item);
  if (st.collectibles.length > 40) st.collectibles = st.collectibles.slice(-40);
  saveState();
  return item;
}

const KNOWN_SPOT_LABELS = [...new Set(TEMPLATES.map((t) => t.spotLabel))].sort((a, b) => b.length - a.length);

function episodeToDiary(ep: Episode): PetDiaryEntry {
  const at = Number.isFinite(Date.parse(ep.created_at)) ? Date.parse(ep.created_at) : Date.now();
  const raw = (ep.content || "").trim();
  const mNew = /^独处时在「([^」]+)」([^：:]+)[：:](.+)$/.exec(raw);
  if (mNew) {
    return {
      id: `ep_${ep.id}`,
      dayKey: appDayKey(at),
      at,
      spotLabel: mNew[1].trim(),
      activity: mNew[2].trim(),
      note: mNew[3].trim(),
      kind: ep.kind,
      emotion: ep.emotion || "neutral",
      source: "episodes",
    };
  }
  if (raw.startsWith("独处时在")) {
    const rest = raw.slice("独处时在".length);
    const colonIdx = rest.search(/[：:]/);
    if (colonIdx > 0) {
      const head = rest.slice(0, colonIdx);
      const note = rest.slice(colonIdx + 1).trim();
      const hitSpot = KNOWN_SPOT_LABELS.find((s) => head.startsWith(s));
      if (hitSpot) {
        return {
          id: `ep_${ep.id}`,
          dayKey: appDayKey(at),
          at,
          spotLabel: hitSpot,
          activity: head.slice(hitSpot.length).trim() || ep.kind,
          note,
          kind: ep.kind,
          emotion: ep.emotion || "neutral",
          source: "episodes",
        };
      }
    }
  }
  return {
    id: `ep_${ep.id}`,
    dayKey: appDayKey(at),
    at,
    spotLabel: ep.kind === "自我事件" ? "记忆星图" : "独处念头",
    activity: ep.kind,
    note: raw,
    kind: ep.kind,
    emotion: ep.emotion || "neutral",
    source: "episodes",
  };
}

export interface RealitySyncView {
  fetchedAt: number;
  dayKey: string;
  calendarNote: string;
  isolationLabel: string;
  weatherLabel: string;
  profile: RealityBrief["profile"];
  campusNoticeCount: number;
  domainUpdateCount: number;
  worldNewsCount: number;
  courseCount: number;
  verifiedTeachers: string[];
  campusPreview: Array<{ title: string; date: string; source: string }>;
  domainPreview: Array<{ title: string; date: string; source: string }>;
  newsPreview: Array<{ title: string; site: string }>;
}

export function getPetLifeSnapshot(now = Date.now()): {
  current: PetLifeActivity;
  needs: PetNeeds;
  decision: NeedDecision;
  activePersona: { id: string; name: string; realm: PersonaWorldRealm; realmLabel: string };
  realitySync: RealitySyncView | null;
  diary: PetDiaryEntry[];
  collectibles: PetCollectible[];
  unifiedMemory: true;
  todayCount: number;
} {
  const st = loadState(now);
  const card = getActivePersonaCard();
  const realm = inferPersonaRealm(card);
  let realitySync: RealitySyncView | null = null;
  if (realm === "shared_reality") {
    warmRealityBriefInBackground(card);
    const brief = getCachedRealityBrief(card);
    if (brief) {
      realitySync = {
        fetchedAt: brief.fetchedAt,
        dayKey: brief.dayKey,
        calendarNote: brief.calendarNote,
        isolationLabel: brief.isolationLabel,
        weatherLabel: brief.weatherLabel,
        profile: brief.profile,
        campusNoticeCount: brief.campusNotices.length,
        domainUpdateCount: brief.domainUpdates.length,
        worldNewsCount: brief.worldNews.length,
        courseCount: brief.majorCourses.length,
        verifiedTeachers: brief.verifiedTeachers.slice(0, 8),
        campusPreview: brief.campusNotices.slice(0, 3).map((c) => ({ title: c.title, date: c.date, source: c.source })),
        domainPreview: brief.domainUpdates.slice(0, 3).map((c) => ({ title: c.title, date: c.date, source: c.source })),
        newsPreview: brief.worldNews.slice(0, 3).map((n) => ({ title: n.title, site: n.site })),
      };
    }
  }
  const current = st.current ?? advancePetLife({ now, force: true });
  const realConn = (() => { try { return clamp01(needNow(now)); } catch { return st.needs.connection; } })();
  const realRest = (() => { try { return clamp01(1 - getEnergy()); } catch { return st.needs.rest; } })();
  const alignedNeeds: PetNeeds = {
    curiosity: st.needs.curiosity,
    connection: realConn,
    expression: st.needs.expression,
    rest: realRest,
    updatedAt: st.needs.updatedAt,
  };
  const decision = resolveNeedDecision(alignedNeeds, { now, privacy: privacyOn() });
  const eps = adapter.listSelfEpisodes(30);
  const diary: PetDiaryEntry[] = [];
  for (const ep of eps) {
    const item = episodeToDiary(ep);
    const prev = diary[diary.length - 1];
    if (prev && prev.spotLabel === item.spotLabel && prev.activity === item.activity && prev.note === item.note) {
      continue;
    }
    diary.push(item);
    if (diary.length >= 16) break;
  }
  const today = appDayKey(now);
  return {
    current,
    needs: alignedNeeds,
    decision,
    activePersona: {
      id: card.id,
      name: card.name,
      realm,
      realmLabel: REALM_LABELS[realm],
    },
    realitySync,
    diary,
    collectibles: [...st.collectibles].reverse().slice(0, 12),
    unifiedMemory: true,
    todayCount: diary.filter((d) => d.dayKey === today).length,
  };
}

let timer: NodeJS.Timeout | null = null;
export function startPetLifeLoop(): void {
  if (timer) return;
  const st = loadState();
  if (!st.current) {
    try { advancePetLife({ force: false }); } catch {  }
  }
  timer = setInterval(() => {
    if (privacyOn()) return;
    void advancePetLifeAsync().catch(() => {  });
  }, 45 * 60_000);
  timer.unref?.();
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 32_768) chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handlePetLifeHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  const p = u.pathname;
  if (!p.startsWith("/api/pet-life") && !p.startsWith("/api/life/")) return false;
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return true;
  }
  if ((p === "/api/pet-life" || p === "/api/life/state") && req.method === "GET") {
    sendJson(res, 200, { ok: true, ...getPetLifeSnapshot() });
    return true;
  }
  if ((p === "/api/pet-life/advance" || p === "/api/life/advance") && req.method === "POST") {
    const body = await readJsonBody(req);
    const recentTopic = typeof body.recentTopic === "string" ? body.recentTopic : undefined;
    const current = await advancePetLifeAsync({ force: true, recentTopic });
    sendJson(res, 200, { ok: true, ...getPetLifeSnapshot(), current });
    return true;
  }
  if ((p === "/api/pet-life/reality-sync" || p === "/api/life/reality-sync") && req.method === "POST") {
    const card = getActivePersonaCard();
    const realm = inferPersonaRealm(card);
    if (realm === "shared_reality") {
      await syncRealityBrief(card, { force: true });
    }
    sendJson(res, 200, { ok: true, ...getPetLifeSnapshot() });
    return true;
  }
  if ((p === "/api/pet-life/gift" || p === "/api/life/gift") && req.method === "POST") {
    const body = await readJsonBody(req);
    const name = typeof body.name === "string" ? body.name : "";
    const note = typeof body.note === "string" ? body.note : "";
    const item = giftToPet(name, note);
    sendJson(res, 200, { ok: true, item, ...getPetLifeSnapshot() });
    return true;
  }
  return false;
}
