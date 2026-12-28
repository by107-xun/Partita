import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { appDayKey, appParts, getAppTimeZone } from "../timezone";
import { listEpisodes, type Episode } from "../memory";
import { listPeriodicReports, type PeriodicReport } from "../reports/periodicReports";
import { healthSummaryView, isLikelySleepingNow } from "../devices/health";
import { mintMilestoneKeepsake } from "../life/petLife";
import { relationshipLabel } from "../relationship";

export type MoodTrajectory = "rising" | "steady" | "strained" | "recovering";

export interface EmotionalContinuitySnapshot {
  version: 1;
  dayKey: string;
  generatedAt: number;
  windowDays: number;
  moodTrajectory: MoodTrajectory;
  moodAvg: number | null;
  avgSleepMinutes: number | null;
  recurringStressors: string[];
  warmMoments: string[];
  unspokenFollowUps: string[];
  continuitySummary: string;
}

export interface SleepReflectionInputs {
  now?: number;
  episodes: ReadonlyArray<Pick<Episode, "content" | "emotion" | "created_at" | "importance" | "kind">>;
  dailyReports: ReadonlyArray<Pick<PeriodicReport, "periodKey" | "title" | "summaryText" | "moodScore" | "metrics" | "highlights">>;
  avgSleepMinutes?: number | null;
  relationshipSummary?: string;
}

let stateFileOverride: string | null = null;
let cachedSnapshot: EmotionalContinuitySnapshot | null = null;

export function _setSleepReflectionFileForTest(p: string | null): void {
  stateFileOverride = p;
  cachedSnapshot = null;
}

function stateFilePath(): string {
  return stateFileOverride ?? dataPath("sleep-reflection.json");
}

const STRESSOR_BUCKETS: ReadonlyArray<{ id: string; label: string; re: RegExp }> = [
  { id: "sleep_debt", label: "熬夜/睡眠不足", re: /(?:熬夜|通宵|失眠|没睡好|很困|太困|睡不够|睡眠偏少)/ },
  { id: "deadline_crunch", label: "任务与截止时间集中", re: /(?:ddl|截止|赶稿|赶作业|汇报|答辩|考试|复习|排期|来不及|积压)/i },
  { id: "physical_strain", label: "用眼或肩颈疲劳", re: /(?:眼睛酸|眼累|肩颈|头疼|头痛|发烧|感冒|嗓子|不舒服|胃疼)/ },
  { id: "emotional_low", label: "情绪偏累或压力感", re: /(?:焦虑|烦躁|压力大|崩溃|难受|沮丧|委屈|提不起劲|心累)/ },
];

const POSITIVE_EMOTIONS = new Set(["happy", "excited", "content", "warm", "proud", "relieved", "playful"]);
const NEGATIVE_EMOTIONS = new Set(["sad", "anxious", "tired", "angry", "stressed", "worried", "frustrated", "lonely"]);

function inferTrajectory(moodScores: readonly number[], negRatio: number): MoodTrajectory {
  if (moodScores.length >= 3) {
    const recent = moodScores.slice(0, 2).reduce((a, b) => a + b, 0) / 2;
    const earlier = moodScores.slice(2).reduce((a, b) => a + b, 0) / (moodScores.length - 2);
    const delta = recent - earlier;
    if (earlier < -0.15 && delta >= 0.2) return "recovering";
    if (delta >= 0.22) return "rising";
    if (recent <= -0.2 || delta <= -0.25) return "strained";
    return "steady";
  }
  if (negRatio >= 0.45) return "strained";
  if (negRatio <= 0.15 && moodScores.length > 0 && moodScores[0] >= 0.2) return "rising";
  return "steady";
}

const TRAJECTORY_LABEL: Record<MoodTrajectory, string> = {
  rising: "整体回暖上升",
  steady: "整体平稳",
  strained: "近期偏紧绷疲惫",
  recovering: "从前几天的疲惫里缓过来了",
};

export function synthesizeEmotionalContinuity(input: SleepReflectionInputs): EmotionalContinuitySnapshot {
  const now = input.now ?? Date.now();
  const cutoff = now - 7 * 86_400_000;
  const freshEps = input.episodes.filter((e) => {
    const t = Date.parse(e.created_at || "");
    return !Number.isFinite(t) || t >= cutoff;
  });

  const stressorCounts = new Map<string, { label: string; count: number }>();
  let posCount = 0;
  let negCount = 0;
  const warmCandidates: Array<{ text: string; score: number }> = [];
  const followUpCandidates: string[] = [];

  for (const ep of freshEps) {
    const content = String(ep.content || "").trim();
    if (!content || content.startsWith("独处时在")) continue;
    const emo = String(ep.emotion || "").toLowerCase();
    if (POSITIVE_EMOTIONS.has(emo)) posCount++;
    if (NEGATIVE_EMOTIONS.has(emo)) negCount++;

    for (const b of STRESSOR_BUCKETS) {
      if (b.re.test(content)) {
        const cur = stressorCounts.get(b.id) ?? { label: b.label, count: 0 };
        cur.count++;
        stressorCounts.set(b.id, cur);
      }
    }

    if (
      (POSITIVE_EMOTIONS.has(emo) || /(?:完成|搞定|通过|拿到|开心|顺利|惊喜|表扬|做完了)/.test(content))
      && !/(?:没完成|失败|报错|卡死|取消)/.test(content)
      && content.length >= 6
    ) {
      warmCandidates.push({ text: content.slice(0, 42), score: Number(ep.importance || 1) + (POSITIVE_EMOTIONS.has(emo) ? 1 : 0) });
    }

    if (/(?:下周|回头|改天|过几天|等有空|打算|计划着|想去|想吃)/.test(content) && content.length <= 60) {
      followUpCandidates.push(content.slice(0, 38));
    }
  }

  const recentReports = input.dailyReports.slice(0, 7);
  const moodScores: number[] = [];
  const sleepMins: number[] = [];
  for (const r of recentReports) {
    if (typeof r.moodScore === "number" && Number.isFinite(r.moodScore)) {
      moodScores.push(r.moodScore);
    }
    if (typeof r.metrics?.sleepMin === "number" && r.metrics.sleepMin > 0) {
      sleepMins.push(r.metrics.sleepMin);
    }
    for (const h of r.highlights ?? []) {
      const ht = String(h.text || "").trim();
      if (ht && /(?:完成|突破|顺利|开心|拿下|交付)/.test(ht)) {
        warmCandidates.push({ text: ht.slice(0, 42), score: 3 });
      }
    }
  }

  const avgSleepMinutes = input.avgSleepMinutes !== undefined
    ? input.avgSleepMinutes
    : sleepMins.length
      ? Math.round(sleepMins.reduce((a, b) => a + b, 0) / sleepMins.length)
      : null;

  if (avgSleepMinutes !== null && avgSleepMinutes < 360) {
    const cur = stressorCounts.get("sleep_debt") ?? { label: "近期睡眠偏少（<6h）", count: 0 };
    cur.count = Math.max(cur.count + 1, 2);
    stressorCounts.set("sleep_debt", cur);
  }

  const recurringStressors = [...stressorCounts.values()]
    .filter((v) => v.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((v) => v.label);

  const seenWarm = new Set<string>();
  const warmMoments = warmCandidates
    .sort((a, b) => b.score - a.score)
    .map((w) => w.text)
    .filter((t) => {
      const k = t.slice(0, 12);
      if (seenWarm.has(k)) return false;
      seenWarm.add(k);
      return true;
    })
    .slice(0, 3);

  const unspokenFollowUps = [...new Set(followUpCandidates)].slice(0, 2);

  const totalEmo = posCount + negCount;
  const negRatio = totalEmo > 0 ? negCount / totalEmo : 0;
  const moodTrajectory = inferTrajectory(moodScores, negRatio);
  const moodAvg = moodScores.length
    ? Number((moodScores.reduce((a, b) => a + b, 0) / moodScores.length).toFixed(2))
    : null;

  const summaryParts: string[] = [`近7天状态${TRAJECTORY_LABEL[moodTrajectory]}`];
  if (avgSleepMinutes !== null) summaryParts.push(`日均睡眠约${(avgSleepMinutes / 60).toFixed(1)}h`);
  if (recurringStressors.length) summaryParts.push(`持续消耗源：${recurringStressors.join("、")}`);
  if (warmMoments.length) summaryParts.push(`亮色瞬间：${warmMoments[0]}`);
  if (unspokenFollowUps.length) summaryParts.push(`念叨过：${unspokenFollowUps[0]}`);

  return {
    version: 1,
    dayKey: appDayKey(now),
    generatedAt: now,
    windowDays: 7,
    moodTrajectory,
    moodAvg,
    avgSleepMinutes,
    recurringStressors,
    warmMoments,
    unspokenFollowUps,
    continuitySummary: summaryParts.join("；").slice(0, 160),
  };
}

export function loadSleepReflection(): EmotionalContinuitySnapshot | null {
  if (cachedSnapshot) return cachedSnapshot;
  try {
    const raw = JSON.parse(fs.readFileSync(stateFilePath(), "utf8")) as EmotionalContinuitySnapshot;
    if (raw && raw.version === 1 && typeof raw.continuitySummary === "string") {
      cachedSnapshot = raw;
      return raw;
    }
  } catch {  }
  return null;
}

function saveSleepReflection(snap: EmotionalContinuitySnapshot): void {
  cachedSnapshot = snap;
  const file = stateFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), "utf8");
  try { fs.renameSync(tmp, file); } catch {
    fs.copyFileSync(tmp, file);
    try { fs.rmSync(tmp, { force: true }); } catch {  }
  }
}

export function formatEmotionalContinuityForPrompt(now = Date.now()): string {
  const snap = loadSleepReflection();
  if (!snap || now - snap.generatedAt > 4 * 86_400_000) return "";
  if (!snap.continuitySummary) return "";
  return `【近7天情感连续性·夜间离线沉淀】${snap.continuitySummary}（作为温和的背景默契，不必生硬复述）`;
}

export function runSleepReflectionNow(now = Date.now()): EmotionalContinuitySnapshot {
  let episodes: Episode[] = [];
  try { episodes = listEpisodes(80); } catch { episodes = []; }
  let dailyReports: PeriodicReport[] = [];
  try { dailyReports = listPeriodicReports("daily", 7); } catch { dailyReports = []; }
  let sleepMin: number | null | undefined = undefined;
  try {
    const hv = healthSummaryView(now);
    if (typeof hv.lastSleepMin === "number" && hv.lastSleepMin > 0) {
      sleepMin = hv.lastSleepMin;
    }
  } catch {  }

  const snap = synthesizeEmotionalContinuity({
    now,
    episodes,
    dailyReports,
    avgSleepMinutes: sleepMin,
    relationshipSummary: (() => { try { return relationshipLabel(); } catch { return ""; } })(),
  });
  saveSleepReflection(snap);

  if (snap.warmMoments.length > 0 && !stateFileOverride) {
    try {
      const topWin = snap.warmMoments[0];
      mintMilestoneKeepsake({
        key: `win_${snap.dayKey}`,
        name: `「${topWin.slice(0, 12)}」纪念章`,
        note: `${snap.dayKey} 夜间复盘记下的一次亮色时刻：${topWin}`,
        now,
      });
    } catch {  }
  }
  return snap;
}

let loopTimer: NodeJS.Timeout | null = null;

export function startSleepReflectionLoop(): void {
  if (loopTimer) return;
  const tick = () => {
    const now = Date.now();
    const today = appDayKey(now);
    const existing = loadSleepReflection();
    if (existing && existing.dayKey === today) return;
    const p = appParts(now, getAppTimeZone());
    const inNightWindow = p.hour >= 1 && p.hour <= 6;
    const staleOver24h = !existing || now - existing.generatedAt > 24 * 3_600_000;
    if (inNightWindow || isLikelySleepingNow(now) || staleOver24h) {
      try {
        const snap = runSleepReflectionNow(now);
        console.log(`[夜间反思·SleepTime] 已更新近7天情感连续性：${snap.continuitySummary}`);
      } catch (e) {
        console.warn("[夜间反思·SleepTime] 运行异常：", e instanceof Error ? e.message : e);
      }
    }
  };
  const first = setTimeout(tick, 45_000);
  first.unref?.();
  loopTimer = setInterval(tick, 30 * 60_000);
  loopTimer.unref?.();
}
