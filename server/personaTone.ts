import fs from "node:fs";
import path from "node:path";
import type { PersonaCard } from "../shared/protocol";
import { forwardedChat } from "./goals/ownLine";
import { CHAT_MODEL, dchat } from "./llm";
import { isProfanityOrVenting } from "./meme/learn";
import { ownerAliases } from "./ownerAliases";
import { dataPath } from "./paths";
import { peopleAliasTable } from "./people";
import { isCleanStyleSample, looksLikeLedgerTalk } from "./persona";
import { privacyOn } from "./privacy";
import { filterSecrets } from "./secretFilter";
import { chatEvidence } from "./observed/store";

export type ToneSampleSource = "wechat" | "pet_chat";

export interface ToneSampleRecord {
  text: string;
  source: ToneSampleSource;
  at: number;
}

export interface HumanToneProfile {
  samples: ToneSampleRecord[];
  newSinceDistill: number;
  distilledHabits: string[];
  lastObservedAt: number;
  lastDistilledAt: number;
  updatedAt: number;
}

export interface HumanToneStats {
  sampleCount: number;
  medianLen: number;
  p25Len: number;
  p75Len: number;
  noTrailingPeriodRate: number;
  topParticles: string[];
  topReactions: string[];
}

export interface PersonaToneView {
  sampleCount: number;
  distilledHabits: string[];
  stats: HumanToneStats;
  lastDistilledAt: number;
}

const MAX_STORED_SAMPLES = 120;
const DISTILL_MIN_NEW_SAMPLES = 18;
const DISTILL_COOLDOWN_MS = 6 * 3_600_000;

const FORMAL_OR_NOISE_RE =
  /https?:\/\/|@所有人|@全体成员|\[图片|\[语音|\[视频|\[文件|\[表情|\[位置|\[小程序|发来文件[：:]|发了图片[：:]|转发了聊天记录|验证码|校验码|订单号|会议号|腾讯会议|请各位|各位同学|全体成员|通知[：:]|公告[：:]|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b1[3-9]\d{9}\b|\d{6,}/i;
const PURE_ACK_RE =
  /^(?:收到|好的?|好嘞|行|嗯+|ok+|okay|1|\+1|谢谢|多谢|辛苦了?|明白|了解|知道了?)[。！？!?~～\s]*$/i;
const CODE_OR_PATH_RE = /[A-Za-z]:\\|```|\b(?:function|const|import|select|http|npm|git)\b/i;

const CLEAN_REACTIONS = [
  "哈哈", "笑死", "确实", "行吧", "好耶", "那行", "没事", "还好", "懂了", "可以呀",
  "有点意思", "咋说", "算了", "真假的", "离谱", "稳了", "难绷", "绝了", "还行", "好像是",
] as const;

const CLEAN_TAIL_PARTICLES = ["吧", "呢", "呀", "呗", "咯", "嘛", "啦", "哦", "哇", "哈"] as const;

const DRIFT_OR_ASSISTANT_RE =
  /客服|助手|为您服务|乐意效劳|请问还有|随时告诉我|总而言之|一方面.{0,20}另一方面|劳逸结合|括号|动作描写|赛博空间|数据流|电子梦|必须每句|强制反问|说脏话|爆粗|骂人/;

let profilePathOverride: string | null = null;
let cachedProfile: HumanToneProfile | null = null;
let distillInFlight: Promise<string[]> | null = null;

export function _setToneProfilePathForTest(p: string | null): void {
  profilePathOverride = p;
  cachedProfile = null;
  distillInFlight = null;
}

function profilePath(): string {
  return profilePathOverride ?? dataPath("persona-tone-profile.json");
}

function emptyProfile(): HumanToneProfile {
  return {
    samples: [],
    newSinceDistill: 0,
    distilledHabits: [],
    lastObservedAt: 0,
    lastDistilledAt: 0,
    updatedAt: 0,
  };
}

export function loadHumanToneProfile(): HumanToneProfile {
  if (cachedProfile) return cachedProfile;
  try {
    const raw = JSON.parse(fs.readFileSync(profilePath(), "utf8")) as Partial<HumanToneProfile>;
    cachedProfile = {
      samples: Array.isArray(raw.samples)
        ? raw.samples
            .filter((s) => s && typeof s.text === "string" && s.text.trim().length >= 3)
            .slice(-MAX_STORED_SAMPLES)
            .map((s) => ({
              text: String(s.text).trim().slice(0, 75),
              source: s.source === "wechat" ? "wechat" : "pet_chat",
              at: Number(s.at) || 0,
            }))
        : [],
      newSinceDistill: Number(raw.newSinceDistill) || 0,
      distilledHabits: Array.isArray(raw.distilledHabits)
        ? raw.distilledHabits.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 4)
        : [],
      lastObservedAt: Number(raw.lastObservedAt) || 0,
      lastDistilledAt: Number(raw.lastDistilledAt) || 0,
      updatedAt: Number(raw.updatedAt) || 0,
    };
    return cachedProfile;
  } catch {
    cachedProfile = emptyProfile();
    return cachedProfile;
  }
}

function saveHumanToneProfile(p: HumanToneProfile): void {
  cachedProfile = p;
  try {
    const file = profilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch {  }
}

function sanitizeToneText(raw: string): string {
  let s = filterSecrets(String(raw ?? ""))
    .replace(/^我（主人自己）[：:]\s*/, "")
    .replace(/@[^\s@，,。！？!?：:]{1,24}\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  try {
    const names = [
      ...ownerAliases().map((x) => x.alias),
      ...peopleAliasTable().map((x) => x.alias),
    ].filter((x) => x.length >= 2);
    for (const n of names) {
      if (s.includes(n)) s = s.split(n).join("某人");
    }
  } catch {  }
  return s.replace(/\s+/g, " ").trim();
}

export function isCleanHumanToneLine(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s || forwardedChat(s)) return false;
  if (FORMAL_OR_NOISE_RE.test(s) || CODE_OR_PATH_RE.test(s)) return false;
  const cleaned = s.replace(/^我（主人自己）[：:]\s*/, "").replace(/@[^\s@，,。！？!?：:]{1,24}\s*/g, "").trim();
  if (cleaned.length < 4 || cleaned.length > 70) return false;
  if (PURE_ACK_RE.test(cleaned)) return false;
  if (!/[\u4e00-\u9fff]/.test(cleaned)) return false;
  if (isProfanityOrVenting(cleaned)) return false;
  if (!isCleanStyleSample(cleaned)) return false;
  return true;
}

export function isSafeDistilledToneHabit(habit: string): boolean {
  const s = String(habit || "").trim();
  if (s.length < 6 || s.length > 68) return false;
  if (isProfanityOrVenting(s)) return false;
  if (DRIFT_OR_ASSISTANT_RE.test(s)) return false;
  if (looksLikeLedgerTalk(s) || FORMAL_OR_NOISE_RE.test(s)) return false;
  return true;
}

export function observeHumanChatTone(
  texts: readonly string[],
  source: ToneSampleSource,
  opts?: { now?: number; autoDistill?: boolean },
): number {
  if (privacyOn() || process.env.PARTITA_TONE_LEARN === "0") return 0;
  if (!texts.length) return 0;
  const now = opts?.now ?? Date.now();
  const profile = loadHumanToneProfile();
  const existingSet = new Set(profile.samples.map((s) => s.text));
  let added = 0;

  for (const raw of texts) {
    if (!isCleanHumanToneLine(raw)) continue;
    const clean = sanitizeToneText(raw);
    if (clean.length < 4 || clean.length > 70 || existingSet.has(clean)) continue;
    existingSet.add(clean);
    profile.samples.push({ text: clean, source, at: now });
    added++;
  }
  if (!added) return 0;

  if (profile.samples.length > MAX_STORED_SAMPLES) {
    profile.samples = profile.samples.slice(-MAX_STORED_SAMPLES);
  }
  profile.newSinceDistill += added;
  profile.lastObservedAt = now;
  profile.updatedAt = now;
  saveHumanToneProfile(profile);

  if (
    opts?.autoDistill !== false
    && profile.newSinceDistill >= DISTILL_MIN_NEW_SAMPLES
    && (!profile.lastDistilledAt || now - profile.lastDistilledAt >= DISTILL_COOLDOWN_MS)
  ) {
    void distillHumanToneProfile({ now }).catch(() => {  });
  }
  return added;
}

export function analyzeHumanToneStats(samples: readonly ToneSampleRecord[]): HumanToneStats {
  if (!samples.length) {
    return {
      sampleCount: 0,
      medianLen: 0,
      p25Len: 0,
      p75Len: 0,
      noTrailingPeriodRate: 0,
      topParticles: [],
      topReactions: [],
    };
  }
  const lens = samples.map((s) => s.text.length).sort((a, b) => a - b);
  const pickQ = (q: number) => lens[Math.min(lens.length - 1, Math.max(0, Math.floor((lens.length - 1) * q)))];

  let noPeriod = 0;
  const particleCounts = new Map<string, number>();
  const reactionCounts = new Map<string, number>();

  for (const s of samples) {
    const t = s.text.trim();
    if (!/[。.]$/.test(t)) noPeriod++;
    const tail = t.replace(/[！!？?~～…\s]+$/, "");
    for (const p of CLEAN_TAIL_PARTICLES) {
      if (tail.endsWith(p)) particleCounts.set(p, (particleCounts.get(p) ?? 0) + 1);
    }
    for (const r of CLEAN_REACTIONS) {
      if (t.includes(r)) reactionCounts.set(r, (reactionCounts.get(r) ?? 0) + 1);
    }
  }

  const minHit = samples.length >= 12 ? 2 : 1;
  const topParticles = [...particleCounts.entries()]
    .filter(([, c]) => c >= minHit)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k]) => k);
  const topReactions = [...reactionCounts.entries()]
    .filter(([, c]) => c >= minHit)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k]) => k);

  return {
    sampleCount: samples.length,
    medianLen: pickQ(0.5),
    p25Len: pickQ(0.25),
    p75Len: pickQ(0.75),
    noTrailingPeriodRate: Number((noPeriod / samples.length).toFixed(2)),
    topParticles,
    topReactions,
  };
}

export interface DistillToneDeps {
  chat?: (system: string, user: string) => Promise<string>;
  personaName?: string;
  personaDirection?: string;
  now?: number;
}

export async function distillHumanToneProfile(deps?: DistillToneDeps): Promise<string[]> {
  if (privacyOn()) return [];
  if (distillInFlight && !deps?.chat) return distillInFlight;

  const run = async (): Promise<string[]> => {
    const now = deps?.now ?? Date.now();
    const profile = loadHumanToneProfile();
    if (profile.samples.length < 6) return profile.distilledHabits;

    const recent = profile.samples.slice(-36).map((s) => `· ${s.text}`).join("\n");
    const stats = analyzeHumanToneStats(profile.samples);
    const system = `你是对话语感提炼器。请从下面这批真实日常中文短句中，提炼 2~4 条【贴近真人的说话节奏、断句与接话习惯】，供桌宠在保持自身人设的前提下吸收自然的口语感。

严格禁令：
1. 只提炼「说话方式 / 节奏 / 反应习惯」（例如「先抛简短直觉反应再补半句」「日常短句少用书面连接词、自然收尾」），绝不抄录具体话题、具体人名、具体事件或文件路径；
2. 严禁提炼任何脏话、攻击性口癖、客服/助手套话、括号动作描写或强行卖萌；
3. 每条 10~45 字，简洁具体，能和任意温和/松弛/吐槽人设自然融合。

只输出 JSON：{"habits":["习惯1","习惯2","习惯3"]}`;

    const user = [
      deps?.personaDirection ? `当前人设方向参考：${deps.personaDirection.slice(0, 120)}` : "",
      `统计参考：中位句长约 ${stats.medianLen} 字，不加末尾句号比例 ${Math.round(stats.noTrailingPeriodRate * 100)}%${stats.topParticles.length ? `，常见轻尾词：${stats.topParticles.join("、")}` : ""}`,
      `真实日常短句样本：\n${recent}`,
    ].filter(Boolean).join("\n\n");

    const chatFn = deps?.chat ?? (async (sys: string, usr: string) => {
      const r = await dchat({
        model: CHAT_MODEL,
        temperature: 0.2,
        max_tokens: 240,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: usr },
        ],
      });
      return r.choices?.[0]?.message?.content ?? "";
    });

    const raw = await chatFn(system, user);
    const m = raw.trim().match(/\{[\s\S]*\}/);
    if (!m) return profile.distilledHabits;
    let parsed: { habits?: unknown };
    try {
      parsed = JSON.parse(m[0]) as { habits?: unknown };
    } catch {
      return profile.distilledHabits;
    }
    const cleanHabits = Array.isArray(parsed.habits)
      ? parsed.habits
          .map((x) => String(x ?? "").replace(/^[\d.\-·•\s]+/, "").trim())
          .filter(isSafeDistilledToneHabit)
          .slice(0, 4)
      : [];
    if (!cleanHabits.length) return profile.distilledHabits;

    profile.distilledHabits = cleanHabits;
    profile.newSinceDistill = 0;
    profile.lastDistilledAt = now;
    profile.updatedAt = now;
    saveHumanToneProfile(profile);
    console.log(`[拟人语气] 提炼 ${cleanHabits.length} 条真实聊天节奏习惯：${cleanHabits.join("｜")}`);
    return cleanHabits;
  };

  if (deps?.chat) return run();
  distillInFlight = run().finally(() => { distillInFlight = null; });
  return distillInFlight;
}

function summarizeCardDirection(card: PersonaCard | null | undefined): string {
  if (!card) return "";
  const segs: string[] = [];
  if (card.id !== "default" && card.name) segs.push(`人设卡「${card.name}」`);
  const persLine = (card.personality || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*·]\s*/, "").trim())
    .find((l) => l.length >= 6 && !l.startsWith("你叫")) ?? "";
  if (persLine) segs.push(`性格底色：${persLine.slice(0, 56)}`);
  const styleLine = (card.speakingStyle || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*·]\s*/, "").trim())
    .find((l) => l.length >= 4) ?? "";
  if (styleLine) segs.push(`表达方向：${styleLine.slice(0, 56)}`);
  return segs.join("；");
}

export interface InstantAlignmentInput {
  card: PersonaCard | null | undefined;
  styleSamples?: readonly string[];
  recentTurnCount: number;
  idleGapMs?: number;
  justSwitchedPersona?: boolean;
  toneProfile?: HumanToneProfile;
}

export function buildInstantPersonaAlignmentBlock(input: InstantAlignmentInput): string {
  const profile = input.toneProfile ?? loadHumanToneProfile();
  const stats = analyzeHumanToneStats(profile.samples);
  const isEntryMoment =
    input.recentTurnCount <= 2
    || input.justSwitchedPersona === true
    || (typeof input.idleGapMs === "number" && input.idleGapMs >= 30 * 60_000);

  const lines: string[] = [];
  const dir = summarizeCardDirection(input.card);
  if (isEntryMoment) {
    lines.push(
      `【刚接上聊天·瞬间入戏对齐】第一句就直接进入你的性格底色与真人说话节奏，不要先客套预热、不要端着回客服开场白${dir ? `（${dir}）` : ""}。`,
    );
  } else if (dir) {
    lines.push(`【人设方向锚点】${dir}`);
  }

  const cleanEgs = (input.styleSamples ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length >= 4 && isCleanStyleSample(s))
    .slice(0, 2);
  if (cleanEgs.length) {
    lines.push(`【你的语气镜子（只学这份节奏与分寸，绝不照抄内容）】${cleanEgs.map((s) => `「${s.slice(0, 44)}」`).join(" / ")}`);
  }

  const cadenceParts: string[] = [];
  if (stats.sampleCount >= 4) {
    const lenBand = `${Math.max(5, stats.p25Len)}~${Math.min(28, Math.max(stats.p75Len, stats.medianLen + 4))}字`;
    cadenceParts.push(`日常口语多为 ${lenBand} 短句`);
    if (stats.noTrailingPeriodRate >= 0.65) cadenceParts.push("普通短句常自然省去末尾句号");
    if (stats.topParticles.length) cadenceParts.push(`轻语气收尾可用「${stats.topParticles.slice(0, 3).join("/")}」`);
    if (stats.topReactions.length) cadenceParts.push(`熟人圈常用自然反应词如「${stats.topReactions.slice(0, 4).join("/")}」（顺口才用、绝不硬塞）`);
  }
  if (profile.distilledHabits.length) {
    cadenceParts.push(...profile.distilledHabits.slice(0, 3));
  }
  if (cadenceParts.length) {
    lines.push(
      `【从真实聊天学到的拟人语感（按你当前人设性格自然化用，不背离人设、不复读他人原话）】${cadenceParts.join("；")}。`,
    );
  }

  return lines.join("\n");
}

export function personaToneView(): PersonaToneView {
  const p = loadHumanToneProfile();
  return {
    sampleCount: p.samples.length,
    distilledHabits: [...p.distilledHabits],
    stats: analyzeHumanToneStats(p.samples),
    lastDistilledAt: p.lastDistilledAt,
  };
}

export function warmToneProfileFromObserved(now = Date.now()): number {
  if (privacyOn() || process.env.PARTITA_TONE_LEARN === "0") return 0;
  const profile = loadHumanToneProfile();
  if (profile.samples.length >= 12) return 0;
  try {
    const rows = chatEvidence("", now - 30 * 86_400_000, now + 1, 400);
    const ownerLines = rows
      .map((r) => r.text.trim())
      .filter((t) => t.startsWith("我（主人自己）：") || t.startsWith("我（主人自己）:"));
    if (!ownerLines.length) return 0;
    const added = observeHumanChatTone(ownerLines, "wechat", { now, autoDistill: true });
    if (added > 0) console.log(`[拟人语气] 首次从近期聊天冷启动预热 ${added} 条干净口语样本`);
    return added;
  } catch {
    return 0;
  }
}
