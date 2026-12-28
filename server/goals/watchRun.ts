import type { JudgeChat } from "../judge/JudgeChat";
import { localJudgeConfig, makeLocalJudge } from "../judge/LocalJudge";
import { apiKey, cloudJudge } from "../llm";
import { privacyOn } from "../privacy";
import { backgroundExtractCloudAllowed } from "../observed/eventTodos";
import { observedDb } from "../observed/store";
import { peopleDb } from "../people";
import { searchEnabled, webSearch } from "../search";
import { mergeIntoTodo, openTodos, recentlyClosedTodos } from "../todos";
import { listFacts } from "../memory";
import { readyParcels } from "../parcels/store";
import { calendarEntries } from "../phone/calendarAgenda";
import { sendSmartWatchesToPhone } from "../phone/dashboardSync";
import { appDayKey } from "../timezone";
import { timetable } from "../schedule/store";
import { reconcileGoalPlansWithSignals } from "../life/goalPlans";
import { ownerGoalsNow } from "./ownerGoals";
import { aboutOwnerLine, fetchSchoolAttachmentText, fetchSchoolPage, noticesTick } from "./notices";
import { addPrepared } from "./prepared";
import { listSmartWatchers, smartWatchersTick } from "./smartWatchers";
import { watchTick, type LocalLine, type WatchDeps } from "./watch";

const TICK_MS = 60_000;
let local: JudgeChat | null = null;

function judge(): JudgeChat {
  if (backgroundExtractCloudAllowed() && apiKey) return cloudJudge;
  local ??= makeLocalJudge({ ...localJudgeConfig(), timeoutMs: 60_000 });
  return local;
}

export function localLinesFromObserved(since: number, keywords: readonly string[], limit: number): LocalLine[] {
  const db = observedDb();
  if (!db || !keywords.length) return [];
  const where = keywords.map(() => "content like ?").join(" or ");
  const rows = db.prepare(`select content, captured_at, context_json from evidence where captured_at > ?
    and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.channel'), '') else '' end) <> 'email'
    and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.localOnly'), 0) else 0 end) = 0
    and (${where}) order by captured_at limit ?`)
    .all(since, ...keywords.map((k) => `%${k}%`), limit * 2) as { content: string; captured_at: number; context_json: string | null }[];
  const out: LocalLine[] = [];
  for (const r of rows) {
    if (/^我（主人自己）/.test(r.content)) continue;
    let source = "身边的消息";
    try { source = (JSON.parse(r.context_json ?? "{}") as { sourceLabel?: string }).sourceLabel || source; } catch {  }
    out.push({ at: r.captured_at, text: r.content.replace(/\s+/g, " ").slice(0, 300), source });
    if (out.length >= limit) break;
  }
  return out;
}

export function groupLinesFromObserved(since: number): { at: number; text: string; group: string }[] {
  const db = observedDb();
  if (!db) return [];
  const rows = db.prepare(`select content, captured_at, context_json from evidence where captured_at > ?
    and context_json like '%@chatroom%'
    and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.localOnly'), 0) else 0 end) = 0
    order by captured_at desc limit 5000`)
    .all(since) as { content: string; captured_at: number; context_json: string | null }[];
  return rows.map((r) => {
    let group = "群";
    try { group = (JSON.parse(r.context_json ?? "{}") as { sourceLabel?: string }).sourceLabel || group; } catch {  }
    return { at: r.captured_at, text: r.content, group };
  });
}

export function startWatch(p: {
  notify: (text: string, opts?: { title?: string; id?: string }) => boolean;
  onChange?: () => void;
}): void {
  if (process.env.PARTITA_WATCH === "0") return;
  const deps = (): WatchDeps => ({
    judge: judge(),
    openTodos: () => openTodos(200).map((t) => ({ id: t.id, what: t.what, dueAt: t.dueAt, origin: t.origin, originNote: t.originNote })),
    personNames: () => ((peopleDb()?.prepare("select label from people where is_owner = 0").all() ?? []) as { label: string }[]).map((r) => r.label),
    localLines: localLinesFromObserved,
    ...(!privacyOn() && searchEnabled() ? { search: (q: string) => webSearch(q, 5, q) } : {}),
    record: (w, n) => {
      if (!w.standalone) mergeIntoTodo(w.todoId, { note: `${n.what}（${n.source}）` }, "盯到了新情况");
      addPrepared({ kind: "盯着的事", q: w.what, answer: `${n.what}（「${n.quote}」）${n.url ? ` ${n.url}` : ""}`, from: n.source, at: n.at });
      p.onChange?.();
    },
    notify: p.notify,
  });
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      try { if (await watchTick(deps())) p.onChange?.(); } catch (e) { console.warn("[盯] 出错（下趟再来）：", e instanceof Error ? e.message : e); }
    if (!privacyOn()) {
      try {
        const recentObs = (() => {
          const db = observedDb();
          if (!db) return [];
          const since = Date.now() - 14 * 86_400_000;
          const rows = db.prepare(`select content, captured_at, context_json from evidence where captured_at > ?
            and (case when json_valid(context_json) then coalesce(json_extract(context_json, '$.localOnly'), 0) else 0 end) = 0
            order by captured_at desc limit 120`).all(since) as { content: string; captured_at: number; context_json: string | null }[];
          return rows.map((r) => {
            let source = "身边消息";
            try { source = (JSON.parse(r.context_json ?? "{}") as { sourceLabel?: string }).sourceLabel || source; } catch {  }
            return { at: r.captured_at, text: r.content.slice(0, 260), source };
          });
        })();
        const parcelSummaries = (() => {
          try { return readyParcels().map((x) => `${x.itemSummary || ""} ${x.carrier || ""} ${x.station || ""}`.trim()).filter(Boolean); }
          catch { return []; }
        })();
        const swRes = await smartWatchersTick({
          ...(!privacyOn() && searchEnabled() ? { search: (q: string) => webSearch(q, 5, q) } : {}),
          facts: listFacts().map((f) => f.content),
          openTodos: openTodos(120).map((t) => ({ id: t.id, what: t.what, dueAt: t.dueAt, originNote: t.originNote })),
          observedLines: recentObs,
          calendarItems: calendarEntries().map((c) => ({ title: c.title, start: c.start, end: c.end })),
          parcelSummaries,
          recordPrepared: (title, detail, source, at) => {
            addPrepared({ kind: "盯着的事", q: title, answer: detail, from: source, at });
            p.onChange?.();
          },
          notify: (msg, watcher) => p.notify(msg, {
            title: `智能盯守·${watcher.title.slice(0, 14)}`,
            id: `smart-watch:${watcher.id}:${Math.floor(Date.now() / 1_800_000)}`,
          }),
        });
        const planMoves = reconcileGoalPlansWithSignals({
          smartWatchers: listSmartWatchers(),
          recentDoneTodos: recentlyClosedTodos(30).map((t) => ({ what: t.what })),
          observedLines: recentObs,
        });
        for (const mv of planMoves) {
          const msg = mv.planCompleted
            ? `🎉 多步目标「${mv.planTitle}」已全部完成！（最后一步：${mv.stepTitle}）`
            : `🗺️ 目标「${mv.planTitle}」自动核销一步「${mv.stepTitle}」（${mv.reason}）`;
          addPrepared({ kind: "盯着的事", q: mv.planTitle, answer: msg, from: mv.reason, at: Date.now() });
          p.notify(msg, {
            title: "生活目标进展",
            id: `goal-plan:${mv.planTitle.slice(0, 24)}:${mv.stepTitle.slice(0, 24)}:${appDayKey(Date.now())}`,
          });
        }
        if (swRes.changed) sendSmartWatchesToPhone();
        if (swRes.changed || planMoves.length) p.onChange?.();
      } catch (e) { console.warn("[智能盯守] 出错（下趟再来）：", e instanceof Error ? e.message : e); }
    }
    if (!privacyOn() && searchEnabled()) {
      try {
        await noticesTick({
          judge: judge(),
          facts: () => listFacts().map((f) => f.content),
          aboutOwner: () => aboutOwnerLine(listFacts().map((f) => f.content)),
          courses: () => [...new Set(timetable().map((e) => e.course).filter(Boolean))],
          timetableEntries: () => timetable().map((e) => ({ course: e.course, teacher: e.teacher, place: e.place })),
          interests: () => [...listFacts().map((f) => f.content), ...ownerGoalsNow(openTodos()).filter((g) => g.source !== "待办").map((g) => g.statement)].map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 80),
          personNames: () => ((peopleDb()?.prepare("select label from people where is_owner = 0").all() ?? []) as { label: string }[]).map((r) => r.label),
          groupLines: groupLinesFromObserved,
          favLines: async (since) => (await import("../rana")).ranaRecentLines(since),
          search: (q) => webSearch(q, 8, q),
          fetchPage: fetchSchoolPage,
          fetchAttachment: (att, anyPublicSite) => fetchSchoolAttachmentText(att.url, att.ext, anyPublicSite),
          record: (n) => { addPrepared({ kind: "留意到的", q: n.title, answer: `${n.detail ? `${n.detail} · ` : ""}${n.date ? `${n.date} ` : ""}${n.url}`, from: n.source, at: n.at }); p.onChange?.(); },
          notify: p.notify,
        });
      } catch (e) { console.warn("[学校公告] 出错（下趟再来）：", e instanceof Error ? e.message : e); }
    }
    } finally {
      busy = false;
    }
  };
  setTimeout(() => { void tick(); setInterval(() => void tick(), TICK_MS).unref?.(); }, 90_000).unref?.();
}
