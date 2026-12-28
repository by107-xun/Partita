import { localJudgeConfig, makeLocalJudge } from "../judge/LocalJudge";
import type { JudgeChat } from "../judge/JudgeChat";
import { bgFastJudge } from "../llm";
import { privateViaCloudOn } from "../localModel";
import { resolveSlotPlan } from "../modelRouter";
import { peopleDb } from "../people";
import { readRoomPresence } from "../perception/roomPresence";
import { calendarEntries, calendarLatestSyncAt, type CalendarEntry } from "../phone/calendarAgenda";
import { privacyOn } from "../privacy";
import { PROBED_FRESH_MS, SAID_GONE_MS } from "../ownerState";
import { heardInput } from "../screenrec/recorder";
import { SCHEDULE_AFTER_MS, SCHEDULE_LEAD_MS, SCHEDULE_WORDS } from "./scheduleWindow";
import { screenTimeHabitAt } from "../screentime";
import { attentionNow, sceneNow } from "../state/attentionNow";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { terminalAgentWorking, terminalProject } from "../terminalProject";
import { openTodos } from "../todos";
import { entryAt } from "../schedule/logic";
import { currentTermStart, timetable } from "../schedule/store";
import { watchHealthEvidence } from "../devices/health";
import { isClassEntry } from "./scene";
import { type Evidence, type Situation, evidenceLine, externalEvidence, judgeSituation, needsJudge } from "./situation";
import { getAppTimeZone } from "../timezone";

const BEFORE_MS = SCHEDULE_LEAD_MS, AFTER_MS = SCHEDULE_AFTER_MS;
const hm = (ms: number) => new Date(ms).toLocaleTimeString("zh-CN", { timeZone: getAppTimeZone(), hour: "2-digit", minute: "2-digit", hour12: false });

export function calendarEvidenceAt(entries: readonly Pick<CalendarEntry, "title" | "start" | "end" | "allDay">[], now: number, syncedAt = now): { evidence: Evidence[]; scheduleNow: boolean } {
  const out: Evidence[] = [];
  let scheduleNow = false;
  for (const e of entries) {
    if (e.allDay) continue;
    if (!Number.isFinite(e.start) || !Number.isFinite(e.end) || e.end < e.start) continue;
    if (now < e.start - BEFORE_MS || now > e.end) continue;
    scheduleNow = true;
    out.push({
      source: "手机日历",
      device: "手机",
      claim: `${hm(e.start)}–${hm(e.end)} ${String(e.title || "日程").slice(0, 24)}`,
      at: syncedAt > 0 ? syncedAt : e.start,
      note: "计划，不代表真去了",
    });
    if (out.length >= 3) break;
  }
  return { evidence: out, scheduleNow };
}

function othersHeardCount(now: number): { n: number; at: number } {
  try {
    const r = peopleDb()?.prepare("select count(*) n, max(heard_at) last from utterances where heard_at >= ? and blocked = 0").get(new Date(now - 5 * 60_000).toISOString()) as { n: number; last: string | null } | undefined;
    return { n: r?.n ?? 0, at: r?.last ? Date.parse(r.last) : now };
  } catch { return { n: 0, at: now }; }
}

export function collectEvidence(now: number, activity: string): { evidence: Evidence[]; scheduleNow: boolean; othersHeard: number; fullscreenOther: boolean } {
  const ev: Evidence[] = [];
  const pcFresh = envState.envUpdatedAt > 0 && now - envState.envUpdatedAt <= PROBED_FRESH_MS;
  if (pcFresh) {
    const cat = envState.envRawCategory || envState.envCategory;
    ev.push({ source: "前台窗口", device: "电脑", claim: cat ? `在「${cat}」（${envState.envLastApp || "?"}）` : `认不出在干嘛（前台程序 ${envState.envLastApp || "?"}）`, at: envState.envUpdatedAt });
    ev.push({ source: "键鼠", device: "电脑", claim: envState.envIdleSec < 30 ? "刚在动" : `${Math.round(envState.envIdleSec / 60)} 分钟没动`, at: envState.envUpdatedAt, note: "只说明这台电脑前，人可能在别处" });
    if (envState.envFullscreen) ev.push({ source: "全屏", device: "电脑", claim: `前台窗口是全屏（${envState.envLastApp || "?"}）`, at: envState.envUpdatedAt });
  }
  if (envState.envOpenWindowsAt && now - envState.envOpenWindowsAt < 3 * 60_000) {
    const bg = [...new Map(envState.envOpenWindows.filter((w) => w.app !== envState.envLastApp).map((w) => [w.app, w])).values()].slice(0, 5);
    if (bg.length) ev.push({ source: "后台窗口", device: "电脑", claim: `还开着 ${bg.map((w) => `${w.app.replace(/\.exe$/, "")}${w.category ? `（${w.category}）` : ""}${w.minimized ? "·最小化" : ""}`).join("、")}`, at: envState.envOpenWindowsAt, note: "后台开着，不代表在看" });
  }
  const h = heardInput(now);
  if (h) ev.push({ source: "电脑声音", device: "电脑", claim: h.label, at: h.updatedAt });
  if (focus.currentFocus && now - focus.focusAt < SAID_GONE_MS) ev.push({ source: "你说的", device: "—", claim: `说过在「${focus.currentFocus.slice(0, 24)}」`, at: focus.focusAt });
  let scheduleNow = false;
  for (const t of openTodos(30)) {
    const due = Date.parse(t.dueAt);
    if (!Number.isFinite(due) || !SCHEDULE_WORDS.test(t.what) || now < due - BEFORE_MS || now > due + AFTER_MS) continue;
    scheduleNow = true;
    ev.push({ source: "待办", device: "—", claim: `${hm(due)} ${t.what.slice(0, 24)}`, at: Date.parse(t.createdAt) || now, note: "计划，不代表真去了" });
  }
  try {
    const cal = calendarEvidenceAt(calendarEntries(now), now, calendarLatestSyncAt());
    if (cal.scheduleNow) scheduleNow = true;
    ev.push(...cal.evidence);
  } catch {  }
  try {
    const e = entryAt(timetable(), now, 15, currentTermStart());
    if (isClassEntry(e)) { scheduleNow = true; ev.push({ source: "课表", device: "—", claim: `${e!.start}–${e!.end} 有课`, at: now, note: "计划，不代表真去了" }); }
  } catch {  }
  if (activity === "敲命令行" && terminalAgentWorking(now)) ev.push({ source: "终端会话", device: "电脑", claim: `终端里的 AI 正在跑${terminalProject(now) ? `（${terminalProject(now)}）` : ""}`, at: now });
  const habit = screenTimeHabitAt(now);
  if (habit) ev.push({ source: "屏幕时间", device: "电脑", claim: `过去 7 天这个钟点多半在「${habit.category}」（${habit.days} 天）`, at: now, note: "习惯，不代表今天" });
  const others = othersHeardCount(now);
  if (others.n) ev.push({ source: "麦克风", device: "电脑", claim: `最近 5 分钟听到别人说了 ${others.n} 句`, at: others.at, note: "多人时声纹分人不稳，也可能是外放的视频" });
  const room = readRoomPresence(now);
  if (room.participants.length) {
    ev.push({
      source: "在场声纹",
      device: "电脑",
      claim: `屋里刚有 ${room.participants.length} 位别人在说话`,
      at: room.updatedAt || now,
      note: "多人时声纹分人不稳",
    });
  }
  const sc = sceneNow(now);
  if (sc?.scene) ev.push({ source: "场合", device: "—", claim: `像在${sc.scene}`, at: sc.since, note: `代码按 ${sc.basis.join("、")} 判的` });
  ev.push(...watchHealthEvidence(now));
  ev.push(...externalEvidence(now));
  const playing = h?.phase === "ongoing" && (h.kind === "video" || h.kind === "music");
  const fullscreenOther = pcFresh && envState.envFullscreen && activity !== "看视频" && activity !== "打游戏";
  const othersSignal = others.n + (room.participants.length ? 3 : 0);
  return { evidence: ev, scheduleNow, othersHeard: playing ? 0 : othersSignal, fullscreenOther };
}

export function selectSituationJudge(cloudJudge: JudgeChat, localJudge: JudgeChat, viaCloud: () => boolean, isPrivacy: () => boolean): JudgeChat {
  return (req) => (!isPrivacy() && viaCloud() ? cloudJudge(req) : localJudge(req));
}

const localSituationJudge: JudgeChat = (req) => {
  const base = localJudgeConfig();
  const plan = resolveSlotPlan("fast_judge", { localOnly: true });
  const host = plan.primary.baseUrl ? plan.primary.baseUrl.replace(/\/v1\/?$/i, "") : base.host;
  return makeLocalJudge({
    ...base,
    model: plan.primary.model || base.model,
    host,
    timeoutMs: 10_000,
  })(req);
};
const situationJudge: JudgeChat = selectSituationJudge(bgFastJudge, localSituationJudge, privateViaCloudOn, privacyOn);
const REJUDGE_CHANGED_MS = 2 * 60_000;
const REJUDGE_STABLE_MS = 15 * 60_000;
let inflight = false;
let lastKey = "";
let lastEvidenceSig = "";
let lastLogged = "";

function evidenceSignature(ev: readonly Evidence[]): string {
  return ev
    .filter((e) => e.source === "前台窗口" || e.source === "全屏" || e.source === "课表" || e.source === "待办" || e.source === "在场声纹" || e.source === "场合")
    .map((e) => `${e.source}:${e.claim}`)
    .join("|");
}

export function refreshSituation(now: number, activity: string, activityKnown: boolean): void {
  if (process.env.PARTITA_SITUATION === "0" || privacyOn()) { attentionNow.situation = null; return; }
  const { evidence, scheduleNow, othersHeard, fullscreenOther } = collectEvidence(now, activity);
  const why = needsJudge({ scheduleNow, activityKnown, othersHeard, fullscreenOther });
  if (!why.length) { if (attentionNow.situation) console.log("[处境] 没有要掂量的了，回到按前台分档"); attentionNow.situation = null; lastKey = ""; lastEvidenceSig = ""; return; }
  if (envState.envIdleSec >= 15 * 60 && othersHeard === 0 && !scheduleNow) return;
  const key = why.join("|");
  const sig = evidenceSignature(evidence);
  const cur = attentionNow.situation;
  const ttl = (key === lastKey && sig === lastEvidenceSig) ? REJUDGE_STABLE_MS : REJUDGE_CHANGED_MS;
  if (inflight || (cur && now - cur.at < ttl)) return;
  inflight = true; lastKey = key; lastEvidenceSig = sig;
  void judgeSituation(situationJudge, evidence, now)
    .then((s: Situation) => {
      attentionNow.situation = s;
      const line = `${s.verdict}|${s.doing}`;
      if (line !== lastLogged) {
        lastLogged = line;
        const say = { quiet: "先别出声（只放要紧气泡）", hold: "拿不准，先别出声（气泡照常）", free: "没理由拦" }[s.verdict];
        console.log(`[处境] 要掂量：${why.join("、")} → ${say}${s.doing ? `｜多半在：${s.doing}` : ""}｜${s.why}\n${evidence.map((e) => `   ${evidenceLine(e, now)}`).join("\n")}`);
      }
    })
    .catch(() => {  })
    .finally(() => { inflight = false; });
}
