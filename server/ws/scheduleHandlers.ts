import { WebSocket } from "ws";
import { MAX_GIVEN_IMAGE_BYTES } from "../../shared/protocol";
import { importScheduleImage, importScheduleText, importSummary } from "../schedule/import";
import { importScheduleIcs } from "../schedule/icsImport";
import { teachingWeekAt } from "../schedule/logic";
import { lookupSchoolCalendar } from "../schedule/schoolCalendar";
import { currentTermStart, editEntry, onTimetableChanged, periodTimes, removeEntry, setTermConfig, termConfig, timetable } from "../schedule/store";
import { broadcast, type ClientMsg, send } from "./hub";

const view = () => {
  const term = termConfig();
  return {
    type: "timetable" as const,
    payload: {
      entries: timetable().map((e) => ({ id: e.id, course: e.course, weekday: e.weekday, start: e.start ?? "", end: e.end ?? "", periods: e.periods ? [...e.periods] : [], place: e.place ?? "", weeks: e.weeks ?? "", source: e.source })),
      periods: Object.entries(periodTimes()).map(([p, t]) => ({ period: Number(p), start: t.start, end: t.end })).sort((a, b) => a.period - b.period),
      term,
      currentWeek: term?.termStart ? teachingWeekAt(Date.now(), term.termStart) : null,
    },
  };
};

export function wireTimetableBroadcast(): void {
  onTimetableChanged(() => broadcast(view()));
  setTimeout(() => {
    if (timetable().length > 0 && !currentTermStart()) {
      void lookupSchoolCalendar().catch(() => {  });
    }
  }, 12_000).unref();
}

export async function onGetTimetable(socket: WebSocket, _msg: ClientMsg<"get_timetable">) {
  send(socket, view());
}

export async function onScheduleImport(socket: WebSocket, msg: ClientMsg<"schedule_import">) {
  const img = String(msg.payload?.imageDataUrl ?? "");
  const text = String(msg.payload?.text ?? "").trim();
  const icsText = String(msg.payload?.icsText ?? "");
  if (icsText.trim()) {
    const r = importScheduleIcs(icsText);
    const w = currentTermStart() ? teachingWeekAt(Date.now(), currentTermStart()) : null;
    const summary = r.error
      ? `ICS 导入失败：${r.error}`
      : `ICS 导入成功：共 ${r.entries.length} 节课${r.termStart ? `，第 1 周周一 ${r.termStart}${w ? `（本周第 ${w} 周）` : ""}` : ""}`;
    send(socket, { type: "schedule_import_result", payload: { summary, ok: !r.error && r.entries.length > 0 } });
    return;
  }
  if (img && (!img.startsWith("data:image/") || img.length > MAX_GIVEN_IMAGE_BYTES * 1.4)) {
    send(socket, { type: "schedule_import_result", payload: { summary: "这张图太大或不是图片，换一张小一点的", ok: false } });
    return;
  }
  if (!img && !text) return;
  const r = img ? await importScheduleImage(img, "截图") : await importScheduleText(text, "控制台");
  send(socket, {
    type: "schedule_import_result",
    payload: { summary: importSummary(r), ok: !r.error && Boolean(r.entries.length + r.events.length || r.termUpdated || r.weeksUpdated) },
  });
}

export async function onDeleteTimetableEntry(_socket: WebSocket, msg: ClientMsg<"delete_timetable_entry">) {
  removeEntry(String(msg.payload?.id ?? ""));
}

export async function onEditTimetableEntry(_socket: WebSocket, msg: ClientMsg<"edit_timetable_entry">) {
  const p = msg.payload ?? { id: "" };
  editEntry(String(p.id ?? ""), {
    ...(p.course !== undefined ? { course: String(p.course) } : {}), ...(p.place !== undefined ? { place: String(p.place) } : {}),
    ...(p.start !== undefined ? { start: String(p.start) } : {}), ...(p.end !== undefined ? { end: String(p.end) } : {}),
    ...(p.weeks !== undefined ? { weeks: String(p.weeks) } : {}),
  });
}

export async function onSetTermConfig(socket: WebSocket, msg: ClientMsg<"set_term_config">) {
  const p = msg.payload ?? {};
  const saved = setTermConfig({
    ...(p.termStart ? { termStart: String(p.termStart) } : {}),
    ...(p.currentWeek !== undefined ? { currentWeek: Number(p.currentWeek) } : {}),
    source: "manual",
    sourceDetail: "控制台手动设置",
  }, { force: true });
  if (!saved) {
    send(socket, { type: "schedule_import_result", payload: { summary: "教学周日期格式不对，请选择有效的日期。", ok: false } });
    return;
  }
  const w = teachingWeekAt(Date.now(), saved.termStart);
  send(socket, {
    type: "schedule_import_result",
    payload: { summary: `教学周已设置：第 1 周周一 ${saved.termStart}${w ? `（本周第 ${w} 周 · ${w % 2 === 1 ? "单周" : "双周"}）` : ""}`, ok: true },
  });
}

export async function onLookupSchoolCalendar(socket: WebSocket, msg: ClientMsg<"lookup_school_calendar">) {
  const res = await lookupSchoolCalendar({
    force: msg.payload?.force ?? true,
    schoolOverride: msg.payload?.school,
  });
  send(socket, { type: "schedule_import_result", payload: { summary: res.summary, ok: res.ok } });
}
