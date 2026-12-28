import { parseChatGroupId } from "../channels/protocol";
import { eventChatLines, observedReady } from "../observed/store";
import { privacyOn } from "../privacy";
import { lastTaskChangeAt, openTodos, reopenedByOwner, type TodoRow } from "../todos";
import { fromNote } from "../todoSame";
import { trailSince } from "../whereTrail";
import { eventProgress, linkEvent, type EventLine, type EventLink, type EventProgress, type ScheduledTarget } from "./eventProgress";
import { taskConditions } from "./taskConditions";
import { nearEvent, simpleAttendance } from "./taskEvidence";

const MIN = 60_000;
const projections = new Map<number, Omit<EventProgress, "report">>();
const links = new Map<number, { version: string; at: number; link: EventLink }>();
let lastSweep = 0;

function linesSince(from: number, now: number, owner: boolean): EventLine[] {
  return eventChatLines(from, now, owner).flatMap(({ gid, ...row }) => {
    if (!gid || !/^(?:wx:|ch:)/.test(gid)) return [];
    const parsed = parseChatGroupId(gid);
    return parsed ? [{ ...row, channelId: parsed.platform + ":" + parsed.conversationId }] : [];
  });
}

export function projectEvents(open: readonly TodoRow[], now: number, meetingSource = "") {
  const peers: ScheduledTarget[] = open.filter(t => t.state === "open" && t.origin !== "residue" && !t.originNote.includes("仅本机")).map(t => ({
    id: t.id, what: t.what, dueAt: t.dueAt, createdAt: Date.parse(t.createdAt), original: fromNote(t.originNote).quote,
    protectedUntil: lastTaskChangeAt(t.originNote),
  }));
  const active = peers.filter(t => !reopenedByOwner(t.id) && nearEvent(t, now, 90, 720));
  for (const id of links.keys()) if (!active.some(t => t.id === id)) links.delete(id);
  if (!active.length) return [];
  const reports = linesSince(now - 13 * 60 * MIN, now, true);
  const stays = active.some(t => !taskConditions(t).remote && simpleAttendance(t.what)) ? trailSince(now - 14 * 60 * MIN) : [];
  let schedules: EventLine[] | undefined;
  return active.map(t => {
    const version = JSON.stringify([t.what, t.dueAt, t.createdAt, t.original, t.protectedUntil]);
    let cached = links.get(t.id);
    if (!cached || version !== cached.version || now < cached.at || now - cached.at >= 3 * MIN) {
      const history = simpleAttendance(t.what) || taskConditions(t).session ? (schedules ??= linesSince(now - 14 * 24 * 60 * MIN, now, false)) : [];
      cached = { version, at: now, link: linkEvent(t, history) };
      links.set(t.id, cached);
    }
    return eventProgress(t, peers, cached.link, reports, stays, now, meetingSource);
  });
}

export function progressFor(t: Pick<TodoRow, "id" | "what" | "dueAt">, now = Date.now()) {
  const p = projections.get(t.id);
  if (!p || p.what !== t.what || p.dueAt !== t.dueAt || privacyOn() || reopenedByOwner(t.id)
    || now < lastSweep || now - lastSweep > 2 * MIN) return;
  return p;
}

export function holdDeparture(t: Pick<TodoRow, "id" | "what" | "dueAt">, now: number): boolean {
  return (progressFor(t, now)?.holdUntil ?? 0) > now;
}

export function sweepEvents(now: number, onReport: (p: EventProgress, line: EventLine) => void, meetingSource = ""): boolean {
  const before = JSON.stringify([...projections.values()]);
  if (privacyOn() || !observedReady()) {
    links.clear();
    projections.clear();
    return before !== "[]";
  }
  const events = projectEvents(openTodos(-1), now, meetingSource);
  projections.clear();
  lastSweep = now;
  for (const p of events) {
    const { report, ...current } = p;
    if (report) onReport(p, report);
    else if (p.reason || p.venue || p.conflict || p.noticeAt || p.remote) projections.set(p.id, current);
  }
  return before !== JSON.stringify([...projections.values()]);
}

export function startEventTracking(onChange: () => void, onReport: (p: EventProgress, line: EventLine) => void, meetingSource?: (now: number) => string) {
  function tick() {
    try {
      const now = Date.now();
      let source = "";
      try { if (!privacyOn()) source = meetingSource?.(now) ?? ""; } catch {  }
      if (sweepEvents(now, onReport, source)) onChange();
    } catch (e) {
      console.warn("[待办进度] 这轮未能核对，保留原待办", e instanceof Error ? e.message : e);
    }
  }
  const timer = setInterval(tick, 30_000);
  timer.unref();
  setTimeout(tick, 3500).unref();
}
