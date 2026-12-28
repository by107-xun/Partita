import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isLoopback } from "../access";
import { resPath } from "../paths";
import { getEnvironmentState } from "../devices/envState";
import { searchFiles } from "../fileIndex";
import { listSmartWatchers } from "../goals/smartWatchers";
import { activeLifeGoalPlans, listLifeGoalPlans } from "../life/goalPlans";
import { ledgerFromTodo, slotDisplayLabel } from "../goals/taskDivision";
import { watchesView } from "../goals/watch";
import { listEpisodes, listFacts, listRules } from "../memory";
import { entityGraphReady, getEntityGraphSnapshot } from "../memory/entityGraph";
import { loadSleepReflection } from "../memory/sleepReflection";
import { listLifeWishes } from "../life/lifeWishlist";
import { listObserved, observedReady } from "../observed/store";
import { readyParcels } from "../parcels/store";
import { calendarEntries } from "../phone/calendarAgenda";
import { privacyOn } from "../privacy";
import { ranaReady, ranaRequest } from "../rana";
import { searchRanaKnowledge } from "../ranaKnowledge";
import {
  currentPeriodKey,
  getPeriodicReport,
  listPeriodicReports,
  previewDailyReportReadOnly,
  renderReportMarkdown,
  REPORT_GRANULARITIES,
  type PeriodicReport,
  type ReportGranularity,
} from "../reports/periodicReports";
import { timetable } from "../schedule/store";
import { filterSecrets } from "../secretFilter";
import { listSessions } from "../sessions/store";
import { buildPreMeetBrief } from "../social/preMeetBrief";
import { envState } from "../state/envState";
import { appAddDays, appDayKey, appIsoLocal, appMdHm, appStartOfDay, getAppTimeZone } from "../timezone";
import { openTodos, recentlyClosedTodos } from "../todos";
import { getCachedWeather } from "../weather";
import { getCampaignDetail, listCampaigns } from "../workspace/campaignView";

export interface ContextMcpEventBundle {
  query: string;
  matchedCampaign: { id: string; title: string; kind: string; myDivisionLabel: string; suggestedWorkspace: string } | null;
  todos: Array<{
    id: number;
    what: string;
    dueAt: string;
    origin: string;
    originNote: string;
    mySlots: string[];
    teammates: string[];
  }>;
  recentObserved: Array<{ at: string; source: string; text: string }>;
  sessions: Array<{ id: string; kind: string; at: string; course: string; points: string[] }>;
  files: Array<{ name: string; fullPath: string; ext: string }>;
  ranaKnowledge: Array<{ title: string; platform: string; summary: string; url: string; topics: string[] }>;
  watches: Array<{ id: string; title: string; state: string; latest: string }>;
  markdownBrief: string;
}

const clean = (s: unknown, max = 260) => filterSecrets(String(s ?? "")).replace(/\s+/g, " ").trim().slice(0, max);

function tokenizeQuery(q: string): string[] {
  return q
    .split(/[\s,，、；;|｜/\\]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x.length >= 2)
    .slice(0, 8);
}

function textMatchesQuery(text: string, q: string, tokens: readonly string[]): boolean {
  const low = text.toLowerCase();
  if (!q) return true;
  if (low.includes(q.toLowerCase())) return true;
  return tokens.length > 0 && tokens.some((t) => low.includes(t));
}

export function buildContextEventBundle(opts: { query?: string; todoId?: number; nowMs?: number }): ContextMcpEventBundle {
  const now = opts.nowMs ?? Date.now();
  let query = String(opts.query ?? "").trim().slice(0, 120);
  const allOpen = openTodos(120);
  const allRecent = recentlyClosedTodos(30);

  if (!query && opts.todoId) {
    const hit = allOpen.find((t) => t.id === opts.todoId) ?? allRecent.find((t) => t.id === opts.todoId);
    if (hit) query = hit.what.slice(0, 60);
  }
  const tokens = tokenizeQuery(query);

  let matchedCampaign: ContextMcpEventBundle["matchedCampaign"] = null;
  let campDetail: ReturnType<typeof getCampaignDetail> = null;
  if (query) {
    try {
      const list = listCampaigns({ nowMs: now });
      const found = list.campaigns.find(
        (c) => textMatchesQuery(`${c.title} ${c.aliases.join(" ")}`, query, tokens),
      );
      if (found) {
        campDetail = getCampaignDetail(found.id, { nowMs: now });
        if (campDetail) {
          matchedCampaign = {
            id: campDetail.id,
            title: campDetail.title,
            kind: campDetail.kind,
            myDivisionLabel: campDetail.myDivisionLabel,
            suggestedWorkspace: campDetail.suggestedWorkspace,
          };
        }
      }
    } catch {  }
  }

  const matchedTodos = (campDetail?.todos?.length
    ? campDetail.todos.map((t) => ({
        id: t.id,
        what: clean(t.what, 140),
        dueAt: t.dueAt,
        origin: "campaign",
        originNote: clean(t.originNote, 180),
        mySlots: t.mySlots,
        teammates: t.teammates,
      }))
    : allOpen
        .filter((t) => (opts.todoId ? t.id === opts.todoId : true) || textMatchesQuery(`${t.what} ${t.originNote ?? ""}`, query, tokens))
        .slice(0, 12)
        .map((t) => {
          const led = ledgerFromTodo(t.what, t.originNote ?? "");
          const mySlots = [...led.ownerSlots].map((s) => slotDisplayLabel(s));
          const teammates = [...new Set([...led.peerSlots.values()].filter(Boolean))];
          return {
            id: t.id,
            what: clean(t.what, 140),
            dueAt: t.dueAt || "",
            origin: t.origin || "",
            originNote: clean(t.originNote ?? "", 180),
            mySlots,
            teammates,
          };
        }));

  const recentObserved: ContextMcpEventBundle["recentObserved"] = [];
  if (campDetail?.recentChats?.length) {
    for (const c of campDetail.recentChats.slice(0, 10)) {
      recentObserved.push({ at: c.atLabel, source: clean(c.from, 40), text: clean(c.text, 220) });
    }
  } else if (observedReady()) {
    try {
      const obs = listObserved({ limit: 80, ...(query ? { q: query.slice(0, 40) } : {}) });
      for (const o of obs) {
        if (recentObserved.length >= 10) break;
        const text = clean(o.statement, 220);
        if (!text) continue;
        recentObserved.push({ at: appMdHm(o.fromMs), source: clean(o.sourceLabel || o.channel, 40), text });
      }
    } catch {  }
  }

  const sessions: ContextMcpEventBundle["sessions"] = [];
  if (campDetail?.sessions?.length) {
    for (const s of campDetail.sessions.slice(0, 5)) {
      sessions.push({ id: s.id, kind: s.kind, at: s.atLabel, course: clean(s.course, 40), points: s.points.slice(0, 4).map((p) => clean(p, 120)) });
    }
  } else {
    try {
      for (const s of listSessions().slice(0, 40)) {
        if (s.blocked || s.status !== "好了") continue;
        const outline = s.summary?.outline ?? [];
        const hay = `${s.course || ""} ${s.summary?.topic || ""} ${outline.join(" ")}`;
        if (query && !textMatchesQuery(hay, query, tokens)) continue;
        const pts = (outline.length ? outline : (s.summary?.topic ? [s.summary.topic] : [])).slice(0, 4).map((p) => clean(p, 120));
        sessions.push({
          id: s.id,
          kind: s.kind,
          at: appMdHm(s.fromMs),
          course: clean(s.course || "", 40),
          points: pts,
        });
        if (sessions.length >= 5) break;
      }
    } catch {  }
  }

  const files: ContextMcpEventBundle["files"] = [];
  if (campDetail?.recentFiles?.length) {
    for (const f of campDetail.recentFiles.slice(0, 8)) {
      files.push({ name: f.name, fullPath: f.fullPath, ext: f.ext });
    }
  } else if (query) {
    try {
      for (const f of searchFiles(query, 8)) {
        files.push({ name: f.name, fullPath: f.path, ext: f.ext });
      }
    } catch {  }
  }

  const ranaKnowledge: ContextMcpEventBundle["ranaKnowledge"] = [];
  if (campDetail?.ranaItems?.length) {
    for (const r of campDetail.ranaItems.slice(0, 6)) {
      ranaKnowledge.push({ title: clean(r.title, 80), platform: r.platform, summary: clean(r.summary, 180), url: r.url, topics: r.topics });
    }
  } else if (query) {
    try {
      for (const hit of searchRanaKnowledge(query, null, { limit: 6, recordHits: false })) {
        const r = hit.record;
        ranaKnowledge.push({ title: clean(r.title, 80), platform: r.platform, summary: clean(r.summary, 180), url: r.url, topics: r.topics });
      }
    } catch {  }
  }

  const watches: ContextMcpEventBundle["watches"] = [];
  for (const w of watchesView(now)) {
    if (query && !textMatchesQuery(`${w.what} ${w.lookFor} ${w.keywords.join(" ")}`, query, tokens)) continue;
    watches.push({
      id: w.id,
      title: clean(w.what, 80),
      state: w.state,
      latest: w.news.length ? clean(w.news[w.news.length - 1].what, 120) : "尚无新进展",
    });
  }
  for (const sw of listSmartWatchers()) {
    if (query && !textMatchesQuery(`${sw.title} ${sw.rawText}`, query, tokens)) continue;
    watches.push({
      id: sw.id,
      title: clean(sw.title, 80),
      state: sw.state,
      latest: sw.alerts.length ? clean(sw.alerts[sw.alerts.length - 1].message, 120) : (sw.stopWhy || "运行中"),
    });
  }

  const md: string[] = [`# Partita 事件上下文材料包${query ? `：${query}` : ""}`];
  if (matchedCampaign) {
    md.push(`- 命中课题/项目：**${matchedCampaign.title}**（分工：${matchedCampaign.myDivisionLabel || "未拆分"}${matchedCampaign.suggestedWorkspace ? `｜目录：${matchedCampaign.suggestedWorkspace}` : ""}）`);
  }
  if (matchedTodos.length) {
    md.push("## 活跃待办与分工");
    for (const t of matchedTodos.slice(0, 8)) {
      const div = t.mySlots.length ? `［我的分工：${t.mySlots.join(" / ")}］` : "";
      md.push(`- #${t.id} ${t.what}${t.dueAt ? `（截止 ${t.dueAt}）` : ""}${div}`);
    }
  }
  if (recentObserved.length) {
    md.push("## 关联聊天与见闻线索");
    for (const o of recentObserved.slice(0, 6)) md.push(`- [${o.at} ${o.source}] ${o.text}`);
  }
  if (sessions.length) {
    md.push("## 课堂/会议转写要点");
    for (const s of sessions.slice(0, 4)) md.push(`- [${s.at} ${s.course || s.kind}] ${s.points.join("；")}`);
  }
  if (files.length) {
    md.push("## 相关本机文件");
    for (const f of files.slice(0, 6)) md.push(`- ${f.name}（\`${f.fullPath}\`）`);
  }
  if (ranaKnowledge.length) {
    md.push("## Rana 收藏相关知识");
    for (const r of ranaKnowledge.slice(0, 4)) md.push(`- [${r.platform}] ${r.title}：${r.summary}`);
  }
  if (watches.length) {
    md.push("## 相关在盯进度");
    for (const w of watches.slice(0, 5)) md.push(`- [${w.state}] ${w.title}：${w.latest}`);
  }

  return {
    query,
    matchedCampaign,
    todos: matchedTodos,
    recentObserved,
    sessions,
    files,
    ranaKnowledge,
    watches,
    markdownBrief: md.join("\n"),
  };
}

export function buildNowContextSnapshot(now = Date.now()) {
  const env = getEnvironmentState(now);
  const weather = getCachedWeather(now);
  const todos = openTodos(15);
  const cals = calendarEntries(now).filter((c) => c.start >= now - 2 * 3_600_000 && c.start <= now + 48 * 3_600_000).slice(0, 10);
  const todayDay = appDayKey(now);
  const parcels = (() => { try { return readyParcels(now); } catch { return []; } })();
  const smartW = listSmartWatchers({ state: "active" });
  const genericW = watchesView(now).filter((w) => w.state === "active");
  const goalPlans = activeLifeGoalPlans();
  const latestDaily = (() => {
    try {
      const r = listPeriodicReports("daily", 1)[0];
      if (!r) return null;
      return {
        periodKey: r.periodKey,
        title: clean(r.title, 60),
        moodLabel: clean(r.moodLabel, 24),
        sleepMin: r.metrics.sleepMin,
        summaryText: clean(r.summaryText, 180),
      };
    } catch { return null; }
  })();
  const emotionalContinuity = (() => {
    try {
      const snap = loadSleepReflection();
      if (!snap) return null;
      return {
        dayKey: snap.dayKey,
        moodTrajectory: snap.moodTrajectory,
        avgSleepMinutes: snap.avgSleepMinutes,
        recurringStressors: snap.recurringStressors.map((s) => clean(s, 40)),
        warmMoments: snap.warmMoments.map((w) => clean(w, 60)),
        continuitySummary: clean(snap.continuitySummary, 160),
      };
    } catch { return null; }
  })();
  const openWishlist = (() => {
    try {
      return listLifeWishes(false).slice(0, 6).map((w) => ({
        kind: w.kind,
        title: clean(w.title, 60),
        ...(w.note ? { note: clean(w.note, 60) } : {}),
      }));
    } catch { return []; }
  })();

  return {
    nowIso: appIsoLocal(now),
    dayKey: todayDay,
    timezone: getAppTimeZone(),
    activity: env.activity,
    homeState: env.home.state,
    activeAppCategory: envState.envCategory || "",
    weather: weather ? { label: weather.label, tempC: weather.tempC, highC: weather.highC, lowC: weather.lowC } : null,
    openTodoCount: todos.length,
    topTodos: todos.slice(0, 8).map((t) => ({ id: t.id, what: clean(t.what, 120), dueAt: t.dueAt || "" })),
    upcomingCalendar: cals.map((c) => ({ title: clean(c.title, 80), start: appIsoLocal(c.start), end: appIsoLocal(c.end) })),
    timetableCount: timetable().length,
    readyParcelsCount: parcels.length,
    activeWatchCount: genericW.length + smartW.length,
    activeSmartWatches: smartW.slice(0, 6).map((w) => ({ id: w.id, kind: w.kind, title: w.title, state: w.state })),
    activeGoalPlans: goalPlans.slice(0, 5).map((p) => {
      const done = p.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
      const next = p.steps.find((s) => s.status === "active") ?? p.steps.find((s) => s.status === "pending");
      return { id: p.id, title: p.title, category: p.category, progress: `${done}/${p.steps.length}`, nextStep: next?.title || "" };
    }),
    latestDailyReport: latestDaily,
    emotionalContinuity,
    openWishlist,
  };
}

export interface SanitizedMcpReport {
  granularity: ReportGranularity;
  periodKey: string;
  title: string;
  moodLabel: string;
  moodScore: number;
  metrics: PeriodicReport["metrics"];
  highlights: Array<{
    episodeId: number;
    at: string;
    text: string;
    emotion: string;
    valence: number;
    kind: string;
    entities: string[];
  }>;
  summaryText: string;
  personaNote: string;
  ownerNote: string;
  autoGenerated: boolean;
  isLivePreview: boolean;
  updatedAt: string;
  markdown?: string;
}

function sanitizeReportForMcp(
  r: PeriodicReport,
  opts: { includeMarkdown?: boolean; isLivePreview?: boolean } = {},
): SanitizedMcpReport {
  const sanitizedMetrics: PeriodicReport["metrics"] = {
    ...r.metrics,
    topCategories: (r.metrics.topCategories ?? []).map((c) => ({ category: clean(c.category, 32), min: c.min })),
    ...(r.metrics.topPhoneApps
      ? { topPhoneApps: r.metrics.topPhoneApps.map((a) => ({ name: clean(a.name, 40), min: a.min })) }
      : {}),
    topEntities: (r.metrics.topEntities ?? []).map((e) => ({ name: clean(e.name, 32), count: e.count })),
    ...(r.metrics.financeDigest
      ? {
          financeDigest: {
            ...r.metrics.financeDigest,
            summaryLine: clean(r.metrics.financeDigest.summaryLine, 220),
          },
        }
      : {}),
  };
  const base: SanitizedMcpReport = {
    granularity: r.granularity,
    periodKey: r.periodKey,
    title: clean(r.title, 80),
    moodLabel: clean(r.moodLabel, 24),
    moodScore: r.moodScore,
    metrics: sanitizedMetrics,
    highlights: (r.highlights ?? []).map((h) => ({
      episodeId: h.episodeId,
      at: appIsoLocal(h.atMs),
      text: clean(h.text, 160),
      emotion: clean(h.emotion, 24),
      valence: h.valence,
      kind: clean(h.kind, 24),
      entities: (h.entities ?? []).map((e) => clean(e, 24)),
    })),
    summaryText: clean(r.summaryText, 600),
    personaNote: clean(r.personaNote, 360),
    ownerNote: clean(r.ownerNote, 600),
    autoGenerated: r.autoGenerated,
    isLivePreview: opts.isLivePreview === true,
    updatedAt: r.updatedAt,
  };
  if (opts.includeMarkdown !== false) {
    base.markdown = filterSecrets(renderReportMarkdown(r));
  }
  return base;
}

export function buildDailyReportForMcp(opts: {
  date?: string;
  includeMarkdown?: boolean;
  nowMs?: number;
} = {}) {
  const now = opts.nowMs ?? Date.now();
  const tz = getAppTimeZone();
  const rawDate = String(opts.date ?? "").trim().toLowerCase();
  const includeMarkdown = opts.includeMarkdown !== false;
  const recentStored = listPeriodicReports("daily", 14);
  const availableDailyKeys = recentStored.map((r) => r.periodKey);

  let targetKey = "";
  let wantLatest = !rawDate || rawDate === "latest" || rawDate === "最新";
  if (!wantLatest) {
    if (rawDate === "today" || rawDate === "今日" || rawDate === "今天") {
      targetKey = appDayKey(now, tz);
    } else if (rawDate === "yesterday" || rawDate === "昨日" || rawDate === "昨天") {
      targetKey = appDayKey(appAddDays(appStartOfDay(now, tz), -1, tz), tz);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      targetKey = rawDate;
    } else {
      return {
        found: false,
        error: "日期参数格式应为 YYYY-MM-DD、today、yesterday 或 latest",
        availableDailyKeys,
        report: null,
      };
    }
  }

  let report: PeriodicReport | null = null;
  let isLivePreview = false;

  if (wantLatest) {
    report = recentStored[0] ?? null;
    if (!report) {
      const todayKey = appDayKey(now, tz);
      const preview = previewDailyReportReadOnly(todayKey, { now, tz });
      if (preview && (preview.metrics.episodeCount > 0 || preview.metrics.todosDone > 0 || preview.metrics.screenTotalMin > 0 || preview.metrics.sleepMin)) {
        report = preview;
        isLivePreview = true;
      }
    }
  } else {
    report = getPeriodicReport("daily", targetKey);
    if (!report) {
      const todayKey = appDayKey(now, tz);
      const yestKey = appDayKey(appAddDays(appStartOfDay(now, tz), -1, tz), tz);
      const preview = previewDailyReportReadOnly(targetKey, { now, tz });
      const hasAnyData = Boolean(
        preview &&
        (preview.metrics.episodeCount > 0 ||
          preview.metrics.todosDone > 0 ||
          preview.metrics.todosCreated > 0 ||
          preview.metrics.screenTotalMin > 0 ||
          (preview.metrics.phoneScreenMin ?? 0) > 0 ||
          preview.metrics.sleepMin),
      );
      if (preview && (targetKey === todayKey || (targetKey === yestKey && hasAnyData) || hasAnyData)) {
        report = preview;
        isLivePreview = true;
      }
    }
  }

  return {
    found: Boolean(report),
    requestedDate: wantLatest ? "latest" : targetKey,
    todayKey: appDayKey(now, tz),
    availableDailyKeys,
    report: report ? sanitizeReportForMcp(report, { includeMarkdown, isLivePreview }) : null,
  };
}

export function buildPeriodicReportsListForMcp(opts: {
  granularity?: string;
  periodKey?: string;
  limit?: number;
  includeMarkdown?: boolean;
  nowMs?: number;
} = {}) {
  const now = opts.nowMs ?? Date.now();
  const tz = getAppTimeZone();
  const granRaw = String(opts.granularity ?? "daily").trim().toLowerCase();
  const periodKey = String(opts.periodKey ?? "").trim();
  const limit = Math.max(1, Math.min(30, Number(opts.limit) || 7));
  const currentKeys = {
    daily: currentPeriodKey("daily", now, tz),
    weekly: currentPeriodKey("weekly", now, tz),
    monthly: currentPeriodKey("monthly", now, tz),
    quarterly: currentPeriodKey("quarterly", now, tz),
    yearly: currentPeriodKey("yearly", now, tz),
  };

  const validGran = REPORT_GRANULARITIES.includes(granRaw as ReportGranularity)
    ? (granRaw as ReportGranularity)
    : undefined;
  if (granRaw && granRaw !== "all" && !validGran) {
    return {
      ok: false as const,
      error: "granularity 参数仅支持 daily / weekly / monthly / quarterly / yearly / all",
      currentKeys,
      reports: [] as SanitizedMcpReport[],
    };
  }

  if (periodKey) {
    const gran = validGran ?? "daily";
    const found = getPeriodicReport(gran, periodKey);
    const includeMd = opts.includeMarkdown !== false;
    if (found) {
      return {
        ok: true as const,
        granularity: gran,
        currentKeys,
        count: 1,
        reports: [sanitizeReportForMcp(found, { includeMarkdown: includeMd, isLivePreview: false })],
      };
    }
    if (gran === "daily") {
      const preview = previewDailyReportReadOnly(periodKey, { now, tz });
      if (preview && (preview.metrics.episodeCount > 0 || preview.metrics.todosDone > 0 || preview.metrics.screenTotalMin > 0 || preview.metrics.sleepMin)) {
        return {
          ok: true as const,
          granularity: gran,
          currentKeys,
          count: 1,
          reports: [sanitizeReportForMcp(preview, { includeMarkdown: includeMd, isLivePreview: true })],
        };
      }
    }
    return {
      ok: true as const,
      granularity: gran,
      currentKeys,
      count: 0,
      reports: [] as SanitizedMcpReport[],
    };
  }

  const rows = listPeriodicReports(validGran, limit);
  const includeMd = opts.includeMarkdown === true;
  return {
    ok: true as const,
    granularity: validGran ?? "all",
    currentKeys,
    count: rows.length,
    reports: rows.map((r) => sanitizeReportForMcp(r, { includeMarkdown: includeMd, isLivePreview: false })),
  };
}

export function buildMemorySearchSnapshot(q: string, limit = 12) {
  const tokens = tokenizeQuery(q);
  const facts = listFacts()
    .filter((f) => textMatchesQuery(`${f.category} ${f.content}`, q, tokens))
    .slice(0, limit)
    .map((f) => ({ id: f.id, category: f.category, content: clean(f.content, 200) }));
  const episodes = listEpisodes(120)
    .filter((e) => textMatchesQuery(`${e.content} ${e.entities} ${e.self_gist}`, q, tokens))
    .slice(0, limit)
    .map((e) => ({ id: e.id, at: e.created_at, summary: clean(e.content, 220) }));
  const rules = listRules()
    .filter((r) => textMatchesQuery(r.content, q, tokens))
    .slice(0, 10)
    .map((r) => ({ id: r.id, content: clean(r.content, 160) }));

  const graphEdges: Array<{ subject: string; predicate: string; object: string }> = [];
  if (entityGraphReady()) {
    try {
      const snap = getEntityGraphSnapshot(80);
      for (const e of snap.recentEdges) {
        if (q && !textMatchesQuery(`${e.subjectName} ${e.predicate} ${e.objectName}`, q, tokens)) continue;
        graphEdges.push({ subject: clean(e.subjectName, 40), predicate: clean(e.predicate, 30), object: clean(e.objectName, 60) });
        if (graphEdges.length >= 12) break;
      }
    } catch {  }
  }

  return { query: q, facts, episodes, rules, graphEdges };
}

export function buildMcpConfigSnippet() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const packagedScript = resPath("partitaContextMcp.mjs");
  const packagedSkill = resPath("skills", "partita-context", "SKILL.md");
  const scriptPath = process.env.PARTITA_PACKAGED === "1" && fs.existsSync(packagedScript)
    ? packagedScript
    : path.resolve(here, "..", "partitaContextMcp.mjs");
  const skillPath = process.env.PARTITA_PACKAGED === "1" && fs.existsSync(packagedSkill)
    ? packagedSkill
    : path.resolve(here, "..", "..", "skills", "partita-context", "SKILL.md");
  return {
    mcpServerName: "partita-context",
    mcpScriptPath: scriptPath,
    skillMarkdownPath: skillPath,
    claudeCodeOrCursorJson: {
      mcpServers: {
        "partita-context": {
          command: "node",
          args: [scriptPath],
          env: { PARTITA_BRAIN_PORT: String(process.env.PARTITA_BRAIN_PORT || 18765) },
        },
      },
    },
    httpBaseUrl: `http://127.0.0.1:${process.env.PARTITA_BRAIN_PORT || 18765}/api/context-mcp`,
  };
}

export async function handlePartitaContextMcpHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const fullUrl = req.url || "/";
  const pathname = fullUrl.split("?")[0];
  if (!pathname.startsWith("/api/context-mcp/")) return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return true; }
  if (req.method !== "GET") return false;

  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  if (!isLoopback(req.socket?.remoteAddress)) {
    json(403, { ok: false, error: "Partita Context MCP 仅允许本机回环访问" });
    return true;
  }

  if (pathname === "/api/context-mcp/config-snippet") {
    json(200, { ok: true, ...buildMcpConfigSnippet() });
    return true;
  }

  if (privacyOn()) {
    json(423, { ok: false, privacyLocked: true, error: "Partita 当前开启了隐私模式，已暂停向外部智能体提供个人上下文" });
    return true;
  }

  const qs = new URL(fullUrl, "http://127.0.0.1").searchParams;

  if (pathname === "/api/context-mcp/now") {
    json(200, { ok: true, data: buildNowContextSnapshot() });
    return true;
  }

  if (pathname === "/api/context-mcp/todos") {
    const q = (qs.get("q") || "").trim();
    const includeDone = qs.get("includeDone") === "1";
    const limit = Math.max(1, Math.min(80, Number(qs.get("limit")) || 30));
    const tokens = tokenizeQuery(q);
    const open = openTodos(120)
      .filter((t) => textMatchesQuery(`${t.what} ${t.originNote ?? ""}`, q, tokens))
      .slice(0, limit)
      .map((t) => {
        const led = ledgerFromTodo(t.what, t.originNote ?? "");
        return {
          id: t.id,
          what: clean(t.what, 160),
          dueAt: t.dueAt || "",
          origin: t.origin || "",
          originNote: clean(t.originNote ?? "", 200),
          mySlots: [...led.ownerSlots].map((s) => slotDisplayLabel(s)),
          teammates: [...new Set([...led.peerSlots.values()].filter(Boolean))],
        };
      });
    const recentDone = includeDone
      ? recentlyClosedTodos(20).filter((t) => textMatchesQuery(t.what, q, tokens)).slice(0, 10).map((t) => ({ id: t.id, what: clean(t.what, 120), dueAt: t.dueAt || "" }))
      : [];
    json(200, { ok: true, data: { open, recentDone } });
    return true;
  }

  if (pathname === "/api/context-mcp/event-bundle") {
    const q = (qs.get("q") || "").trim();
    const todoId = Number(qs.get("todoId")) || undefined;
    const bundle = buildContextEventBundle({ query: q, todoId });
    json(200, { ok: true, data: bundle });
    return true;
  }

  if (pathname === "/api/context-mcp/memory") {
    const q = (qs.get("q") || "").trim();
    const limit = Math.max(1, Math.min(30, Number(qs.get("limit")) || 12));
    json(200, { ok: true, data: buildMemorySearchSnapshot(q, limit) });
    return true;
  }

  if (pathname === "/api/context-mcp/person") {
    const name = (qs.get("name") || "").trim();
    if (!name) {
      json(400, { ok: false, error: "请提供 name 参数（联系人姓名或称呼）" });
      return true;
    }
    const brief = buildPreMeetBrief({ name });
    if (!brief) {
      json(404, { ok: false, error: `未在人物库找到「${name}」` });
      return true;
    }
    json(200, { ok: true, data: brief });
    return true;
  }

  if (pathname === "/api/context-mcp/watches") {
    json(200, {
      ok: true,
      data: {
        smartWatchers: listSmartWatchers(),
        eventWatches: watchesView(),
      },
    });
    return true;
  }

  if (pathname === "/api/context-mcp/goal-plans") {
    json(200, {
      ok: true,
      data: {
        plans: listLifeGoalPlans(),
      },
    });
    return true;
  }

  if (pathname === "/api/context-mcp/daily-report") {
    const date = (qs.get("date") || qs.get("periodKey") || "").trim();
    const includeMarkdown = qs.get("includeMarkdown") !== "0";
    const data = buildDailyReportForMcp({ date, includeMarkdown });
    if ("error" in data && data.error) {
      json(400, { ok: false, error: data.error, availableDailyKeys: data.availableDailyKeys });
      return true;
    }
    json(200, { ok: true, data });
    return true;
  }

  if (pathname === "/api/context-mcp/reports") {
    const granularity = (qs.get("granularity") || "daily").trim();
    const periodKey = (qs.get("periodKey") || "").trim();
    const limit = Number(qs.get("limit")) || 7;
    const includeMarkdownParam = qs.get("includeMarkdown");
    const includeMarkdown = includeMarkdownParam === null
      ? Boolean(periodKey)
      : includeMarkdownParam !== "0";
    const resData = buildPeriodicReportsListForMcp({ granularity, periodKey, limit, includeMarkdown });
    if (!resData.ok) {
      json(400, { ok: false, error: resData.error });
      return true;
    }
    json(200, { ok: true, data: resData });
    return true;
  }

  if (pathname === "/api/context-mcp/rana") {
    const q = (qs.get("q") || "").trim();
    const limit = String(Math.max(1, Math.min(20, Number(qs.get("limit")) || 8)));
    const localHits = q
      ? searchRanaKnowledge(q, null, { limit: Number(limit), recordHits: false }).map((h) => ({
          title: clean(h.record.title, 100),
          platform: h.record.platform,
          summary: clean(h.record.summary, 240),
          url: h.record.url,
          topics: h.record.topics,
        }))
      : [];
    let liveItems: unknown = null;
    if (ranaReady()) {
      const r = await ranaRequest("/api/v1/library/search", { q, view: "both", limit }).catch(() => null);
      if (r?.ok) liveItems = r.body;
    }
    json(200, { ok: true, data: { query: q, ranaReady: ranaReady(), localKnowledge: localHits, liveSearch: liveItems } });
    return true;
  }

  return false;
}
