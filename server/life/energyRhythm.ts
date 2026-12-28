import type http from "node:http";
import { isLoopback } from "../access";
import { healthSummaryView } from "../devices/health";
import { listObserved, observedReady } from "../observed/store";
import { privacyOn } from "../privacy";
import { screenTimeDb } from "../screentime";
import { appDayKey, appParts } from "../timezone";

export type RhythmBand = "peak" | "steady" | "dip" | "late_night_guard";

export interface HourlyRhythmBucket {
  hour: number;
  workSamples: number;
  mediaSamples: number;
  chatSamples: number;
  focusScore: number;
  band: RhythmBand;
}

export interface EnergyRhythmProfile {
  privacyMasked: boolean;
  generatedAt: number;
  sampleDays: number;
  totalSamples: number;
  hourly: HourlyRhythmBucket[];
  peakHours: number[];
  dipHours: number[];
  procrastinationHours: number[];
  lateNightRatio: number;
  sleepDebtHint: string;
  currentHour: number;
  currentBand: RhythmBand;
  currentAdvice: string;
  nextPeakHour: number | null;
}

export interface RhythmSampleInput {
  fromMs: number;
  channel: string;
  doing: string;
}

export interface EnergyRhythmDeps {
  privacy?: boolean;
  nowMs?: number;
  samples?: readonly RhythmSampleInput[];
  sleepMinutes?: number | null;
  stressLevel?: number | null;
}

const WORK_DOING_RE = /(?:写代码|编程|文档|论文|科研|办公|学习|上课|开会|设计|表格|汇报|阅读|实验|开发|写作|研究|会议)/;
const MEDIA_DOING_RE = /(?:视频|B站|抖音|游戏|直播|刷|听歌|追剧|娱乐|看番|看视频|打游戏|刷网页)/i;

function collectScreenTimeRhythmSamples(nowMs: number): RhythmSampleInput[] {
  const db = screenTimeDb();
  if (!db) return [];
  try {
    const sinceDay = appDayKey(nowMs - 21 * 86_400_000);
    const rows = db.prepare(
      "SELECT category, started_at, ended_at, active_sec FROM sessions WHERE day >= ? AND active_sec >= 120 ORDER BY id DESC LIMIT 1200",
    ).all(sinceDay) as Array<{ category: string; started_at: string; ended_at: string; active_sec: number }>;
    const out: RhythmSampleInput[] = [];
    for (const r of rows) {
      const startMs = Date.parse(r.started_at);
      if (!Number.isFinite(startMs) || startMs < nowMs - 21 * 86_400_000) continue;
      const cat = String(r.category || "").trim();
      const channel = MEDIA_DOING_RE.test(cat)
        ? "media"
        : (cat === "聊天" ? "chat" : "screen");
      const weight = Math.max(1, Math.min(4, Math.round(r.active_sec / 900)));
      for (let i = 0; i < weight; i++) {
        out.push({
          fromMs: startMs + i * 900_000,
          channel,
          doing: cat || "电脑专注",
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function buildEnergyRhythmProfile(deps: EnergyRhythmDeps = {}): EnergyRhythmProfile {
  const nowMs = deps.nowMs ?? Date.now();
  const curHour = appParts(nowMs).hour;
  const emptyHourly: HourlyRhythmBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    workSamples: 0,
    mediaSamples: 0,
    chatSamples: 0,
    focusScore: hour >= 0 && hour < 6 ? 10 : 50,
    band: hour >= 0 && hour < 6 ? "late_night_guard" : "steady",
  }));

  if (deps.privacy ?? privacyOn()) {
    return {
      privacyMasked: true,
      generatedAt: nowMs,
      sampleDays: 21,
      totalSamples: 0,
      hourly: emptyHourly,
      peakHours: [],
      dipHours: [],
      procrastinationHours: [],
      lateNightRatio: 0,
      sleepDebtHint: "",
      currentHour: curHour,
      currentBand: curHour >= 0 && curHour < 6 ? "late_night_guard" : "steady",
      currentAdvice: "隐私模式已开启，暂不读取精力节律曲线。",
      nextPeakHour: null,
    };
  }

  const samples: readonly RhythmSampleInput[] = deps.samples ?? [
    ...collectScreenTimeRhythmSamples(nowMs),
    ...(observedReady()
      ? listObserved({ sinceMs: nowMs - 21 * 86_400_000, limit: 1500 })
          .filter((o) => o.fromMs >= nowMs - 21 * 86_400_000)
          .map((o) => ({ fromMs: o.fromMs, channel: o.channel, doing: o.doing }))
      : []),
  ];

  const hourly: HourlyRhythmBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    workSamples: 0,
    mediaSamples: 0,
    chatSamples: 0,
    focusScore: 0,
    band: "steady",
  }));

  let lateNightCount = 0;
  for (const s of samples) {
    if (!Number.isFinite(s.fromMs)) continue;
    const h = appParts(s.fromMs).hour;
    const b = hourly[h];
    if (!b) continue;
    if (h >= 0 && h < 5) lateNightCount += 1;
    if (s.channel === "media" || MEDIA_DOING_RE.test(s.doing || "")) {
      b.mediaSamples += 1;
    } else if (s.channel === "screen" || s.channel === "recording" || WORK_DOING_RE.test(s.doing || "")) {
      b.workSamples += 1;
    } else if (s.channel === "chat") {
      b.chatSamples += 1;
    }
  }

  const maxWork = Math.max(1, ...hourly.map((b) => b.workSamples));
  for (const b of hourly) {
    const total = b.workSamples + b.mediaSamples + b.chatSamples;
    if (b.hour >= 0 && b.hour < 6) {
      b.focusScore = Math.max(5, Math.min(28, Math.round(18 - b.mediaSamples * 2)));
      b.band = "late_night_guard";
      continue;
    }
    if (total === 0) {
      b.focusScore = (b.hour >= 9 && b.hour <= 11) || (b.hour >= 15 && b.hour <= 17) ? 62 : b.hour === 13 || b.hour >= 22 ? 38 : 50;
      continue;
    }
    const workDensity = b.workSamples / maxWork;
    const workRatio = (b.workSamples + b.chatSamples * 0.35) / total;
    const mediaPenalty = (b.mediaSamples / total) * 38;
    const raw = Math.round(35 + workDensity * 38 + workRatio * 27 - mediaPenalty);
    b.focusScore = Math.max(12, Math.min(98, raw));
  }

  const daytime = hourly.filter((b) => b.hour >= 7 && b.hour <= 22);
  const peakHours = [...daytime]
    .sort((a, b) => b.focusScore - a.focusScore || b.workSamples - a.workSamples)
    .slice(0, 3)
    .filter((b) => b.focusScore >= 58)
    .map((b) => b.hour)
    .sort((a, b) => a - b);

  const dipHours = daytime
    .filter((b) => !peakHours.includes(b.hour) && b.focusScore <= 42)
    .map((b) => b.hour);

  const procrastinationHours = daytime
    .filter((b) => b.mediaSamples >= 2 && b.mediaSamples > b.workSamples)
    .map((b) => b.hour);

  for (const b of hourly) {
    if (b.hour >= 0 && b.hour < 6 || b.hour === 23) b.band = "late_night_guard";
    else if (peakHours.includes(b.hour)) b.band = "peak";
    else if (dipHours.includes(b.hour)) b.band = "dip";
    else b.band = "steady";
  }

  let sleepMin = deps.sleepMinutes;
  let stress = deps.stressLevel;
  if (sleepMin === undefined || stress === undefined) {
    try {
      const hv = healthSummaryView();
      if (sleepMin === undefined) sleepMin = hv.lastSleepMin > 0 ? hv.lastSleepMin : null;
      if (stress === undefined) stress = hv.stressScore ?? null;
    } catch {  }
  }
  const lateNightRatio = samples.length ? Math.round((lateNightCount / samples.length) * 1000) / 1000 : 0;
  let sleepDebtHint = "";
  if (typeof sleepMin === "number" && sleepMin > 0 && sleepMin < 390) {
    sleepDebtHint = `最近睡眠仅约 ${(sleepMin / 60).toFixed(1)} 小时，今天宜减少重任务堆叠`;
  } else if (typeof stress === "number" && stress >= 72) {
    sleepDebtHint = `当前压力偏高（${Math.round(stress)}），非紧急事项建议延后推送`;
  } else if (lateNightRatio >= 0.14) {
    sleepDebtHint = `近期凌晨活跃占比 ${Math.round(lateNightRatio * 100)}%，存在晚睡惯性`;
  }

  const currentBand = hourly[curHour]?.band ?? "steady";
  const nextPeakHour = peakHours.find((h) => h > curHour) ?? peakHours[0] ?? null;

  const currentAdvice =
    currentBand === "late_night_guard"
      ? `深夜护肝时段：非紧急帮办与琐事已建议延后到${nextPeakHour !== null ? `次日 ${String(nextPeakHour).padStart(2, "0")}:00 左右` : "明早"}。`
      : currentBand === "peak"
        ? "正值你的黄金高精力窗口，适合啃硬骨头任务或验收帮办草稿。"
        : currentBand === "dip"
          ? `当前处于精力低谷${sleepDebtHint ? `（${sleepDebtHint}）` : ""}，优先处理轻量收尾或短暂休息。`
          : `节奏平稳${nextPeakHour !== null ? `，下一个黄金专注段约在 ${String(nextPeakHour).padStart(2, "0")}:00` : ""}。`;

  return {
    privacyMasked: false,
    generatedAt: nowMs,
    sampleDays: 21,
    totalSamples: samples.length,
    hourly,
    peakHours,
    dipHours,
    procrastinationHours,
    lateNightRatio,
    sleepDebtHint,
    currentHour: curHour,
    currentBand,
    currentAdvice,
    nextPeakHour,
  };
}

export function shouldDeferNonUrgentOfferByRhythm(
  profile: EnergyRhythmProfile,
): { defer: boolean; reason: string; suggestWindow: string } {
  if (profile.privacyMasked) return { defer: false, reason: "", suggestWindow: "" };
  const nextWin = profile.nextPeakHour !== null ? `${String(profile.nextPeakHour).padStart(2, "0")}:00` : "明早";
  if (profile.currentBand === "late_night_guard") {
    return { defer: true, reason: "深夜护肝窗口，压低非紧急打扰", suggestWindow: nextWin };
  }
  if (profile.currentBand === "dip" && profile.sleepDebtHint) {
    return { defer: true, reason: `当前精力低谷且${profile.sleepDebtHint}`, suggestWindow: nextWin };
  }
  return { defer: false, reason: "", suggestWindow: nextWin };
}

export function energyRhythmPromptHint(profile: EnergyRhythmProfile): string {
  if (profile.privacyMasked || profile.totalSamples < 8) return "";
  const peaks = profile.peakHours.map((h) => `${String(h).padStart(2, "0")}:00`).join("、");
  return `【个人精力节律背景】你平时黄金专注段多在 ${peaks || "上午/下午"}；此刻偏「${profile.currentBand === "peak" ? "高精力" : profile.currentBand === "dip" ? "略疲惫低谷" : profile.currentBand === "late_night_guard" ? "深夜该歇了" : "平稳"}」${profile.sleepDebtHint ? `（${profile.sleepDebtHint}）` : ""}。心里有数即可，不要像监控器一样报统计数据。`;
}

export function handleEnergyRhythmHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (req.method !== "GET" && req.method !== "OPTIONS") return false;
  if (pathname !== "/api/energy-rhythm") return false;

  const cors = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, cors);
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问精力节律画像" }));
    return true;
  }

  const profile = buildEnergyRhythmProfile();
  res.writeHead(200, cors);
  res.end(JSON.stringify({ ok: true, profile, deferCheck: shouldDeferNonUrgentOfferByRhythm(profile) }));
  return true;
}
