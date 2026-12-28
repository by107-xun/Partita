import type { ContextCandidate } from "../runtime/context/ContextTypes";
import { listCameraAmbientNotes } from "../cameraAmbient";
import { activityTimelineView } from "../devices/activityTimeline";
import { openEventOffers } from "../goals/eventOffers";
import { listObserved, observedReady } from "../observed/store";
import { ownerDayStateView } from "../ownerDayState";
import { readNowSnapshot, type NowSnapshot } from "../perception/nowSnapshot";
import { calendarEntries } from "../phone/calendarAgenda";
import { phoneUsageNow, SCREEN_FRESH_MS } from "../phone/usage";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import { attentionNow, ATTENTION_FRESH_MS } from "../state/attentionNow";
import { appDayKey, appHm, appMdHm, getAppTimeZone } from "../timezone";
import { openTodos } from "../todos";
import { entityGraphReady, queryEntityGraphContext } from "../memory/entityGraph";
import { wellnessGuardrailContextLine } from "../life/wellnessGuardrail";

export interface PresentLayerView {
  snapshot: NowSnapshot;
  phoneApp: string;
  phoneScreenOn: boolean;
  attentionWinner: {
    source: string;
    label: string;
    signature: string;
    ownerFocus: number;
    fresh: boolean;
  };
  recentCameraSummary: string;
}

export interface PastDayLayerView {
  daySummary: string;
  moodRead: string;
  moodTone: string;
  sceneGuard: string;
  ownerNotes: string[];
  timelineHighlights: string[];
  recentObservedHighlights: string[];
}

export interface FutureLayerView {
  todos: { id: number; what: string; dueAt: string; urgent: boolean }[];
  upcomingCalendar: { title: string; startMs: number; allDay: boolean }[];
  todayClasses: { title: string; start: string; end: string }[];
  pendingOffers: { id: string; ask: string; from: string }[];
}

export interface UnifiedContextSnapshot {
  at: number;
  timeZone: string;
  privacyOn: boolean;
  present: PresentLayerView;
  pastDay: PastDayLayerView;
  future: FutureLayerView;
}

const CAMERA_NOTE_FRESH_MS = 10 * 60_000;
const URGENT_TODO_MS = 6 * 3_600_000;

export function readUnifiedContext(
  now = Date.now(),
  opts?: { privacyEnabled?: boolean; includeTimeline?: boolean; includeObserved?: boolean },
): UnifiedContextSnapshot {
  const priv = opts?.privacyEnabled ?? privacyOn();
  const includeTimeline = opts?.includeTimeline ?? true;
  const includeObserved = opts?.includeObserved ?? true;
  const tz = getAppTimeZone();
  const snap = readNowSnapshot(now, { privacyEnabled: priv });

  let phoneApp = "";
  let phoneScreenOn = false;
  if (!priv) {
    try {
      const pu = phoneUsageNow();
      if (pu.at > 0 && now - pu.at <= SCREEN_FRESH_MS) {
        phoneScreenOn = pu.screenOn;
        phoneApp = pu.screenOn ? (pu.app || "").trim() : "";
      }
    } catch {  }
  }

  const attFresh = attentionNow.at > 0 && now - attentionNow.at <= ATTENTION_FRESH_MS;
  const attentionWinner = {
    source: attFresh ? (attentionNow.winnerSource || "") : "",
    label: attFresh ? (attentionNow.label || "") : "",
    signature: attFresh ? (attentionNow.signature || "") : "",
    ownerFocus: attFresh ? attentionNow.ownerFocus : 0,
    fresh: attFresh,
  };

  let recentCameraSummary = "";
  if (!priv) {
    try {
      const latestCam = listCameraAmbientNotes(1)[0];
      if (latestCam && now - latestCam.at <= CAMERA_NOTE_FRESH_MS && latestCam.summary.trim()) {
        recentCameraSummary = `${latestCam.title ? `${latestCam.title}：` : ""}${latestCam.summary.trim().slice(0, 100)}`;
      }
    } catch {  }
  }

  let daySummary = "";
  let moodRead = "";
  let moodTone = "unknown";
  let sceneGuard = "";
  let ownerNotes: string[] = [];
  let timelineHighlights: string[] = [];
  let recentObservedHighlights: string[] = [];

  if (!priv) {
    try {
      const dayView = ownerDayStateView(now);
      if (dayView) {
        daySummary = (dayView.summary || "").trim();
        moodRead = (dayView.moodRead || "").trim();
        moodTone = dayView.moodTone || "unknown";
        sceneGuard = (dayView.sceneGuard || "").trim();
        ownerNotes = (dayView.ownerNotes ?? []).map((n) => n.text.trim()).filter(Boolean).slice(-4);
      }
    } catch {  }

    if (includeTimeline) {
      try {
        const tl = activityTimelineView(appDayKey(now));
        timelineHighlights = (tl.segments ?? [])
          .filter((s) => !!s.title)
          .slice(-4)
          .map((s) => `${appHm(s.fromMs)} ${s.title}${s.detail ? `（${s.detail.slice(0, 32)}）` : ""}`);
      } catch {  }
    }

    if (includeObserved) {
      try {
        if (observedReady()) {
          const recent = listObserved({ limit: 12 })
            .filter((o) => !o.localOnly && o.channel !== "media" && now - o.toMs <= 6 * 3_600_000)
            .slice(0, 4);
          recentObservedHighlights = recent.map(
            (o) => `${appHm(o.toMs)}[${o.sourceLabel || o.channel}] ${o.statement.replace(/\s+/g, " ").slice(0, 64)}`,
          );
        }
      } catch {  }
    }
  }

  const todos: FutureLayerView["todos"] = [];
  try {
    const rawTodos = openTodos(30);
    rawTodos.sort((a, b) => {
      const da = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
      const db = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
      return da - db;
    });
    for (const t of rawTodos.slice(0, 12)) {
      if (priv && String(t.originNote ?? "").includes("仅本机")) continue;
      const dueMs = t.dueAt ? Date.parse(t.dueAt) : NaN;
      const urgent = Number.isFinite(dueMs) && dueMs - now <= URGENT_TODO_MS;
      todos.push({ id: t.id, what: t.what, dueAt: t.dueAt || "", urgent });
    }
  } catch {  }

  const upcomingCalendar: FutureLayerView["upcomingCalendar"] = [];
  if (!priv) {
    try {
      const horizon = now + 36 * 3_600_000;
      for (const ev of calendarEntries(now)) {
        if (ev.end < now || ev.start > horizon) continue;
        upcomingCalendar.push({ title: ev.title, startMs: ev.start, allDay: ev.allDay });
        if (upcomingCalendar.length >= 6) break;
      }
    } catch {  }
  }

  const todayClasses: FutureLayerView["todayClasses"] = [];
  try {
    const todayDay = new Date(now).toLocaleDateString("en-US", { timeZone: tz, weekday: "short" });
    const weekdayMap: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    const dow = weekdayMap[todayDay] ?? 0;
    const nowHm = appHm(now);
    for (const entry of timetable()) {
      if (entry.weekday !== dow) continue;
      if (entry.end && entry.end < nowHm) continue;
      todayClasses.push({
        title: entry.course || "课程",
        start: entry.start || "",
        end: entry.end || "",
      });
      if (todayClasses.length >= 5) break;
    }
  } catch {  }

  const pendingOffers: FutureLayerView["pendingOffers"] = [];
  if (!priv) {
    try {
      for (const o of openEventOffers(now).slice(0, 4)) {
        pendingOffers.push({ id: o.id, ask: o.ask.slice(0, 60), from: o.from });
      }
    } catch {  }
  }

  return {
    at: now,
    timeZone: tz,
    privacyOn: priv,
    present: {
      snapshot: snap,
      phoneApp,
      phoneScreenOn,
      attentionWinner,
      recentCameraSummary,
    },
    pastDay: {
      daySummary,
      moodRead,
      moodTone,
      sceneGuard,
      ownerNotes,
      timelineHighlights,
      recentObservedHighlights,
    },
    future: {
      todos,
      upcomingCalendar,
      todayClasses,
      pendingOffers,
    },
  };
}

export function buildUnifiedContextCandidates(
  ctx: UnifiedContextSnapshot,
  userText: string,
): ContextCandidate[] {
  if (ctx.privacyOn) return [];
  const out: ContextCandidate[] = [];
  const q = userText || "";

  const presentParts: string[] = [];
  const snap = ctx.present.snapshot;
  if (snap.activeDevice !== "unknown") presentParts.push(`当前活跃设备：${snap.activeDevice}`);
  if (ctx.present.phoneApp) presentParts.push(`手机刚在看：${ctx.present.phoneApp}`);
  if (snap.where?.place) presentParts.push(`当前位置：${snap.where.place}`);
  if (snap.scene?.scene) presentParts.push(`推断场合：${snap.scene.scene}`);
  if (snap.presence.presence !== "unknown") {
    presentParts.push(`在场判断：${snap.presence.presence === "active" ? "在场活跃" : "暂时离开电脑"}（${snap.presence.source}）`);
  }
  if (ctx.present.attentionWinner.fresh && ctx.present.attentionWinner.label) {
    presentParts.push(`当前最牵挂焦点：${ctx.present.attentionWinner.label}`);
  }
  if (ctx.present.recentCameraSummary) {
    presentParts.push(`刚通过镜头看到：${ctx.present.recentCameraSummary}`);
  }
  if (presentParts.length) {
    const asksPresent = /在哪|位置|手机|忙啥|干嘛|刚才看|画面|镜头|表|心率|在干什么/.test(q);
    out.push({
      id: "hub:present-unified",
      kind: "world_state",
      text: `【统一此刻视图（背景参考，非必要不主动抖出显得监控）】：${presentParts.join("；")}。`,
      source: "context_hub_present",
      confidence: 0.9,
      priority: 72,
      contextMatch: asksPresent ? 1 : 0.45,
      freshness: "fresh",
      updatedAt: ctx.at,
    });
  }

  const futureParts: string[] = [];
  for (const c of ctx.future.todayClasses) {
    futureParts.push(`今日课表 ${c.start}${c.end ? `–${c.end}` : ""} ${c.title}`);
  }
  for (const ev of ctx.future.upcomingCalendar) {
    futureParts.push(`手机日历 ${ev.allDay ? "全天" : appMdHm(ev.startMs)} ${ev.title}`);
  }
  if (futureParts.length) {
    const asksFuture = /日程|日历|课表|上课|安排|几点|明天|今天还有|接下来|提醒|待办|计划/.test(q);
    out.push({
      id: "hub:future-schedule",
      kind: "world_state",
      text: `【统一未来日程（课表与手机日历，仅作计划参考不代表一定去）】：${futureParts.slice(0, 6).join("；")}。`,
      source: "context_hub_future",
      confidence: 0.9,
      priority: 70,
      contextMatch: asksFuture ? 1 : 0.4,
      freshness: "fresh",
      updatedAt: ctx.at,
    });
  }

  if (entityGraphReady() && q.trim()) {
    const graphLine = queryEntityGraphContext(q, ctx.at, 5);
    if (graphLine) {
      out.push({
        id: "hub:entity-graph",
        kind: "world_state",
        text: graphLine,
        source: "entity_graph_bitemporal",
        confidence: 0.92,
        priority: 74,
        contextMatch: 0.95,
        freshness: "fresh",
        updatedAt: ctx.at,
      });
    }
  }

  const guardrailLine = wellnessGuardrailContextLine(ctx.at);
  if (guardrailLine) {
    out.push({
      id: "hub:wellness-guardrail",
      kind: "world_state",
      text: guardrailLine,
      source: "wellness_guardrail",
      confidence: 0.9,
      priority: 68,
      contextMatch: 0.85,
      freshness: "fresh",
      updatedAt: ctx.at,
    });
  }

  return out;
}

export function formatUnifiedBriefForProactive(ctx: UnifiedContextSnapshot): string {
  if (ctx.privacyOn) return "";
  const lines: string[] = [];
  const p = ctx.present;
  const nowBits = [
    p.snapshot.activeDevice !== "unknown" ? `设备=${p.snapshot.activeDevice}` : "",
    p.snapshot.owner.basis !== "none" && p.snapshot.owner.label ? `在做=${p.snapshot.owner.label}` : "",
    p.phoneApp ? `手机=${p.phoneApp}` : "",
    p.snapshot.where?.place ? `地点=${p.snapshot.where.place}` : "",
    p.snapshot.scene?.scene ? `场合=${p.snapshot.scene.scene}` : "",
  ].filter(Boolean);
  if (nowBits.length) lines.push(`此刻：${nowBits.join("｜")}`);
  if (ctx.pastDay.daySummary) lines.push(`今日脉络：${ctx.pastDay.daySummary.slice(0, 120)}`);
  if (ctx.pastDay.sceneGuard) lines.push(`沟通分寸：${ctx.pastDay.sceneGuard.slice(0, 90)}`);
  const urgent = ctx.future.todos.filter((t) => t.urgent).slice(0, 3);
  if (urgent.length) {
    lines.push(`临近待办：${urgent.map((t) => `${t.what}${t.dueAt ? `(${appMdHm(Date.parse(t.dueAt))})` : ""}`).join("；")}`);
  }
  return lines.join("\n");
}
