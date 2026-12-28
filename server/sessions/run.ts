import { SCENE_LOOKBACK_MS, onSceneChange, takeSceneEndedWhileDown, type Scene } from "../attention/scene";
import { WHAT_MIN_OVERLAP, cnToNum, whatOverlap } from "../judge/todoJudge";
import type { JudgeChat } from "../judge/JudgeChat";
import { privateLongJudge } from "../judge/privateLong";
import { privateJudge } from "../llm";
import { decideCanSend } from "../privacyGate";
import type { SessionView } from "../../shared/protocol";
import { autoCourse, knownCourses, maybeCourse, sameSlot } from "./course";
import { timetable } from "../schedule/store";
import { findMaterial, sessionBlock, sessionBriefText, sessionContextText, todoLinkLine, todoMatch } from "./link";
import { dropPcEcho, dropPetTalkEcho, pcMicLinesIn, recentPetLines } from "../phone/mic";
import { privacyOn } from "../privacy";
import { phoneRecordingsIn, readTranscript } from "../recordings";
import { meetingNoteExcerpts, reviewSpokenPoints } from "../screenrec/spokenPoints";
import { nearbySpeech, reviewSpokenTodos } from "../goals/spokenTodo";
import { applyFollowups, openItemsFrom, sharesConcreteTopic } from "../goals/chatFollowup";
import { runFollowupReferee, type RefereeChatFn } from "../goals/followupReferee";
import { addChatTodoOffer, buildOffer, offerFor } from "../screenrec/offers";
import { keepNewChatPicks } from "../todoMerge";
import { listSame } from "../todoSame";
import { screenrecPieces } from "../screenrec/recorder";
import { attentionNow } from "../state/attentionNow";
import { onTodoAdded, openTodos } from "../todos";
import { heardAliases, polishAmbientText } from "../asr";
import { groundedQuestions, type SessionQuestion, CHUNK_SYSTEM, CLASS_TODO_SYSTEM, CUE_SYSTEM, GROUP_NOTE, MEETING_TODO_SYSTEM, MERGE_SYSTEM, type MaybeItem, type MeetingTodoPick, type SessionKind, type SessionLine, afterLine, assemble, buildMeetingTodoInput, chunksOf, cueLines, dedupeMaybe, groundChunk, groundCues, parseChunk, parseMeetingTodos, parseMerge, quoteTime, sampleSessionExcerpt, sessionContentGate, sessionRange } from "./logic";
import { NATURE_SYS, parseNature } from "../screenrec/callNature";
import { findMeetingProjectContext, formatProjectContextBlock, type ProjectFolderHint } from "./projectContext";
import { type SessionRecord, listSessions, newSessionId, pruneSessions, readSessionText, sessionById, textFileOf, upsertSession, writeSessionText } from "./store";
import { appStartOfDay, appTimeAt } from "../timezone";

export function sessionNotesOn(): boolean { return process.env.PARTITA_SESSION_NOTES === "1"; }

export const MIN_SESSION_MS = 15 * 60_000;
export const MIN_MANUAL_MEETING_MS = 3 * 60_000;
const SETTLE_MS = 5 * 60_000;
const RESUME_DELAY_MS = 30_000;
const MAX_TRIES = 6;
const MIN_CHARS = 300;

export function sessionLines(fromMs: number, toMs: number): { phone: SessionLine[]; pc: SessionLine[]; pending: number } {
  const recs = phoneRecordingsIn(fromMs - 60_000, toMs);
  const pending = recs.filter((r) => r.state === "queued" || r.state === "transcribing").length;
  const aliases = heardAliases();
  const rawPhone: SessionLine[] = [];
  for (const r of recs) {
    if (r.state !== "done") continue;
    const t = readTranscript(r.id);
    if ("error" in t) continue;
    for (const l of t.lines) {
      const at = Date.parse(l.at);
      if (Number.isFinite(at) && at >= fromMs && at <= toMs) {
        const text = polishAmbientText(l.text, aliases);
        rawPhone.push({ atMs: at, text, self: l.isOwner, device: r.device, ...(l.speaker ? { speaker: l.speaker } : {}) });
      }
    }
  }
  try {
    for (const p of pcMicLinesIn(fromMs, toMs)) {
      rawPhone.push({ atMs: p.atMs, text: p.text, self: !!p.self, device: "pc_mic", ...(p.who ? { speaker: p.who } : {}) });
    }
  } catch {  }
  const phone = dropPetTalkEcho(rawPhone, recentPetLines(fromMs - 60_000));
  let pc: SessionLine[] = [];
  try { pc = screenrecPieces(fromMs).filter((p) => p.atMs <= toMs).map((p) => ({ atMs: p.atMs, text: p.text, self: !!p.self })); } catch {  }
  return { phone, pc, pending };
}

const sessionJudge: JudgeChat = privateLongJudge;

export async function summarize(
  lines: readonly SessionLine[],
  text: string,
  judge: JudgeChat = sessionJudge,
  projectHints: readonly ProjectFolderHint[] = [],
  kind: SessionKind = "上课",
): Promise<SessionRecord["summary"]> {
  const questions: SessionQuestion[] = [];
  const allPoints: string[] = [];
  const notes: { topic: string; point: string; quote: string; atMs: number }[] = [];
  const evidence: { point: string; atMs: number; quote: string }[] = [];
  const maybe: MaybeItem[] = [];
  const dropped: { text: string; why: string }[] = [];
  for (const chunk of chunksOf(text)) {
    const raw = await judge({ system: CHUNK_SYSTEM, user: chunk, maxTokens: 1150, json: true });
    for (const q of groundedQuestions(raw, chunk, lines)) {
      if (questions.filter(x => x.kind === q.kind).length < 3 && !questions.some(x => x.question === q.question)) questions.push(q);
    }
    const g = groundChunk(parseChunk(raw), chunk, cnToNum);
    if (kind === "开会") {
      for (const item of await meetingNoteExcerpts(judge, chunk)) {
        if (notes.some(n => n.quote === item.quote || (item.topic && n.topic === item.topic))) continue;
        const atMs = quoteTime(item.quote, lines) ?? 0;
        const point = item.summary || item.topic;
        if (!point) continue;
        notes.push({ ...item, point, atMs });
      }
    } else for (const row of await reviewSpokenPoints(judge, g.points, chunk)) {
      allPoints.push(row.point);
      const line = lines.find(l => l.text.includes(row.quote));
      evidence.push({ ...row, atMs: line?.atMs ?? quoteTime(row.quote, lines) ?? 0 });
    }
    dropped.push(...g.dropped);
    for (const m of g.maybe) { const at = quoteTime(m.quote, lines); maybe.push({ ...m, ...(at ? { atMs: at } : {}) }); }
  }
  const cands = cueLines(lines, maybe);
  if (cands.length) {
    const raw = await judge({ system: CUE_SYSTEM, user: cands.map((c) => `${c.n}. ${c.text}`).join("\n"), maxTokens: 400, json: true });
    const g = groundCues(raw, cands);
    maybe.push(...g.maybe);
    dropped.push(...g.dropped);
  }
  let topic = "", outline: string[] = [];
  if (allPoints.length) {
    const projBlock = formatProjectContextBlock(projectHints);
    const mergeUser = `${allPoints.map((p) => `- ${p}`).join("\n")}${projBlock ? `\n\n${projBlock}` : ""}`;
    const raw = await judge({ system: MERGE_SYSTEM, user: mergeUser, maxTokens: 650, json: true });
    const m = parseMerge(raw, allPoints, cnToNum, text, projBlock);
    topic = m.topic; outline = m.outline.length ? m.outline : allPoints.slice(0, 8);
    dropped.push(...m.dropped);
  }
  const reviewed = await reviewSpokenPoints(judge, outline, evidence.map(e => e.quote).join("\n"));
  const safeOutline = reviewed.length ? reviewed : evidence.filter((e, i) =>
    evidence.findIndex(other => other.quote === e.quote || other.point === e.point) === i).slice(0, 8);
  const outlineEvidence = safeOutline.flatMap(({ point, quote }) => {
    const hit = evidence.find(e => e.quote.includes(quote));
    return hit?.atMs ? [{ point, atMs: hit.atMs, quote }] : [];
  });
  const possible = dedupeMaybe(maybe);
  const whatOf = (m: MaybeItem) => m.what.replace(GROUP_NOTE, "");
  const checked = await reviewSpokenPoints(judge, possible.map(whatOf), possible.map(m => m.quote).join("\n"), "可能的事");
  const keptMaybe = possible.filter(m => checked.some(c => c.point === whatOf(m) && m.quote.includes(c.quote)));
  if (kind === "开会") {
    const candidates = notes.slice(0, 8);
    const verified = await reviewSpokenPoints(judge, candidates.map(n => n.point), candidates.map(n => n.quote).join("\n"));
    const selected = candidates.flatMap(n => {
      const supported = verified.some(v => v.point === n.point && n.quote.includes(v.quote));
      const point = supported ? n.point : n.topic;
      return point ? [{ ...n, point }] : [];
    });
    return { ...(questions.length ? { questions } : {}), topic: selected.map(n => n.topic).filter(Boolean).slice(0, 3).join("、"), outline: selected.map(n => n.point),
      outlineEvidence: selected.filter(n => n.atMs).map(({ point, atMs, quote }) => ({ point, atMs, quote })), maybe: keptMaybe, dropped };
  }
  return { ...(questions.length ? { questions } : {}), topic, outline: safeOutline.map(r => r.point), outlineEvidence, maybe: keptMaybe, dropped };
}

export async function extractMeetingSessionTodos(
  lines: readonly SessionLine[],
  text: string,
  outline: readonly string[],
  judge: JudgeChat = sessionJudge,
  projectHints: readonly ProjectFolderHint[] = [],
  kind: SessionKind = "开会",
): Promise<MeetingTodoPick[]> {
  if (!lines.length || !text.trim()) return [];
  const projBlock = formatProjectContextBlock(projectHints);
  const user = buildMeetingTodoInput(outline, lines, 6500, projBlock, kind);
  const raw = await judge({ system: kind === "上课" ? CLASS_TODO_SYSTEM : MEETING_TODO_SYSTEM, user, maxTokens: 750, json: true });
  return parseMeetingTodos(raw, text, lines);
}

type Say = (line: string) => void;
let say: Say = () => {};
let onSessionOffer: (() => void) | null = null;

export async function verifySessionContent(
  kind: SessionKind,
  text: string,
  opts?: { manual?: boolean; judge?: JudgeChat },
): Promise<{ ok: boolean; why?: string }> {
  if (opts?.manual) return { ok: true };
  const gate = sessionContentGate(kind, text);
  if (!gate.ok) return { ok: false, why: gate.why };
  if (gate.ambiguous && kind === "开会" && opts?.judge) {
    try {
      const raw = await opts.judge({ system: NATURE_SYS, user: sampleSessionExcerpt(text), maxTokens: 6, temperature: 0 });
      const verdict = parseNature(raw);
      if (verdict === "game" || verdict === "casual") {
        return { ok: false, why: verdict === "game" ? "整场复核判定为游戏开黑，跳过会议纪要" : "整场复核判定为日常闲聊，跳过会议纪要" };
      }
    } catch {  }
  }
  return { ok: true };
}

export async function noteSession(kind: SessionKind, fromMs: number, toMs: number, tries = 0, manual = false): Promise<SessionRecord | null> {
  if (privacyOn()) { console.log("[场次] 隐私模式开着，这场不收"); return null; }
  const id = newSessionId(kind, fromMs);
  const { phone, pc, pending } = sessionLines(fromMs, toMs);
  const prev = sessionById(id);
  const auto = prev?.course ? null : autoCourse({ kind, fromMs }, listSessions().filter((s) => s.id !== id), openTodos(50), timetable());
  const base: SessionRecord = {
    id, kind, fromMs, toMs, chars: 0, status: "等转写", createdAt: Date.now(),
    ...(prev?.course ? { course: prev.course, ...(prev.courseFrom ? { courseFrom: prev.courseFrom } : {}) } : auto ? { course: auto.course, courseFrom: auto.from } : {}),
  };
  if (pending && tries < MAX_TRIES) {
    console.log(`[场次] ${id}：还有 ${pending} 段录音没转完，5 分钟后再收`);
    upsertSession(base);
    setTimeout(() => { void noteSession(kind, fromMs, toMs, tries + 1, manual); }, SETTLE_MS).unref?.();
    return base;
  }
  const { lines, text } = assemble(phone, pc, dropPcEcho);
  if (text.replace(/\[\d\d:\d\d\]\s*/g, "").length < MIN_CHARS) {
    console.log(`[场次] ${id}：只听到 ${text.length} 字，不总结`);
    const r: SessionRecord = { ...base, chars: text.length, status: "没听到多少" };
    upsertSession(r);
    return r;
  }
  writeSessionText(id, text);
  const check = await verifySessionContent(kind, text, { manual, judge: privateJudge });
  if (!check.ok) {
    console.log(`[场次] ${id}：内容复核未通过（${check.why}），跳过总结`);
    const r: SessionRecord = { ...base, chars: text.length, status: "非正式场次", ...(check.why ? { error: check.why } : {}) };
    upsertSession(r);
    return r;
  }
  return finishSummary({ ...base, chars: text.length, status: "总结中" }, lines, text, true);
}

const finishing = new Map<string, Promise<SessionRecord>>();
function finishSummary(start: SessionRecord, lines: readonly SessionLine[], text: string, announce: boolean, judge: JudgeChat = sessionJudge): Promise<SessionRecord> {
  const running = finishing.get(start.id);
  if (running) return running;
  const job = finishSession(start, lines, text, announce, judge).finally(() => finishing.delete(start.id));
  finishing.set(start.id, job);
  return job;
}
async function finishSession(start: SessionRecord, lines: readonly SessionLine[], text: string, announce: boolean, judge: JudgeChat): Promise<SessionRecord> {
  let r: SessionRecord = { ...start, status: "总结中" };
  delete r.error; delete r.reviewRetryAt;
  upsertSession(r);
  try {
    const t0 = Date.now();
    const projectHints = r.kind === "开会" ? findMeetingProjectContext(text.slice(0, 8000), r.toMs) : [];
    const summary = await summarize(lines, text, judge, projectHints, r.kind);
    r = {
      ...r,
      status: "好了",
      ...(summary ? { summary } : {}),
      ...(projectHints.length ? { projectDirs: projectHints.map((h) => ({ dir: h.dir, files: h.files })) } : {}),
    };
    if (summary) {
      delete r.blocked; delete r.blockWhy;
      const v = await decideCanSend(privateJudge, sessionBlock(r), privacyOn()).catch(() => ({ send: false, why: "隐私闸没跑成" }));
      if (!v.send) { r = { ...r, blocked: true, blockWhy: v.why }; console.log(`[场次] ${r.id}：总结被隐私闸拦下（${v.why}），只在本机留着`); }
    }
    if (!sessionById(r.id)) return r;
    upsertSession(r);
    console.log(`[场次] ${r.id}：${text.length} 字 → 提纲 ${summary?.outline.length ?? 0} 条、可能的事 ${summary?.maybe.length ?? 0} 件（核对丢掉 ${summary?.dropped.length ?? 0} 条${projectHints.length ? `，命中项目目录 ${projectHints.length} 个` : ""}），用时 ${Math.round((Date.now() - t0) / 1000)} 秒`);
    if ((r.kind === "开会" || r.kind === "上课") && lines.length > 0) {
      const offlineSource = r.kind === "上课" ? "课堂录音（随身听）" : "线下会议（随身听）";
      const offerSource = r.kind === "上课" ? (r.course ? `课堂纪要·${r.course}` : "课堂纪要·上下文") : "会议纪要·上下文";
      const updatedTodoWhats: string[] = [];
      try {
        const evalNow = Math.max(Date.now(), r.toMs);
        const sessionPoints = lines.map((l) => `${l.self ? "我（主人自己）：" : "现场："}${l.text.trim()}`);
        const pointTimes = lines.map((l) => l.atMs);
        const open = openItemsFrom(offerSource, evalNow, text, sessionPoints);
        if (open.length) {
          const refChat: RefereeChatFn = (_slot, messages, maxTokens) => judge({
            system: messages.find((m) => m.role === "system")?.content ?? "",
            user: messages.find((m) => m.role === "user")?.content ?? "",
            maxTokens,
            temperature: 0,
            json: true,
          });
          const refRes = await runFollowupReferee({
            from: offerSource,
            points: sessionPoints,
            pointTimes,
            items: open,
            saidAt: r.toMs,
            now: evalNow,
            chat: judge === sessionJudge ? undefined : refChat,
          });
          if (refRes.followups.length) {
            applyFollowups(refRes.followups, offerSource);
            for (const f of refRes.followups) {
              if (f.item.kind === "todo") updatedTodoWhats.push(f.item.what);
            }
          }
        }
      } catch (e) {
        console.warn(r.kind === "上课" ? "[场次·课后待办更新]" : "[场次·会后待办更新]", "检查已有待办更新出错（不影响新待办抽取）：", e instanceof Error ? e.message : e);
      }
      try {
        const candidates = await extractMeetingSessionTodos(lines, text, summary?.outline ?? [], judge, projectHints, r.kind);
        const kept = await reviewSpokenTodos(judge, candidates, p => nearbySpeech(lines, p.atMs, p.quote));
        const primaryDir = projectHints[0]?.dir;
        if (!sessionById(r.id)) return r;
        const previous = offerFor(r.fromMs);
        const fresh = kept.filter(p =>
          !updatedTodoWhats.some(w => whatOverlap(p.what, w) >= WHAT_MIN_OVERLAP || sharesConcreteTopic(p.what, w)) &&
          (previous?.source !== offlineSource || !previous.items.some(item =>
            item.title === p.what || (p.quote.length >= 6 && item.text.includes(p.quote)) || (item.text.length >= 6 && p.quote.includes(item.text)))));
        const deduped = fresh.length
          ? await keepNewChatPicks(
              offerSource,
              fresh,
              r.fromMs,
              judge === sessionJudge ? undefined : (f, pool) => listSame(f, pool, judge),
              text,
            ).catch(() => fresh)
          : fresh;
        if (deduped.length && addChatTodoOffer(offerSource,
          deduped.map(t => ({ ...t, ...(primaryDir ? { projectDir: primaryDir } : {}) })), r.fromMs)) onSessionOffer?.();
      } catch (e) {
        r.reviewRetryAt = Date.now() + SETTLE_MS;
        r.error = "待办核对中断，已保留纪要，稍后自动重试";
        console.warn(r.kind === "上课" ? "[场次·课后待办]" : "[场次·会后待办]", r.error, e instanceof Error ? e.message : e);
      }
    }
    const line = announce && summary ? afterLine(r.kind, r.fromMs, r.toMs, summary) : "";
    if (line) say(line);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    r = { ...r, status: /local|ollama|本机|ECONNREFUSED|fetch failed|abort/i.test(msg) ? "本机模型没开" : "出错", error: msg.slice(0, 200) };
    r.reviewRetryAt = Date.now() + SETTLE_MS;
    console.warn(`[场次] ${r.id}：全文存下了，总结没做成（${r.status}）：${msg}`);
  }
  if (!sessionById(r.id)) return r;
  if (r.reviewRetryAt && (r.kind === "开会" || r.kind === "上课") && !offerFor(r.fromMs)) {
    const offlineSource = r.kind === "上课" ? "课堂录音（随身听）" : "线下会议（随身听）";
    try {
      if (await buildOffer({ since: r.fromMs, until: r.toMs, source: offlineSource }, lines, false)) onSessionOffer?.();
    } catch (e) { console.warn("[场次] 离线清单未生成，保留重试", e instanceof Error ? e.message : e); }
  }
  upsertSession(r);
  return r;
}

export function linesFromText(text: string, fromMs: number): SessionLine[] {
  const day0 = appStartOfDay(fromMs);
  return text.split("\n").flatMap((l) => {
    const m = l.match(/^\[(\d\d):(\d\d)\]\s*(?:(我：)|\[([^\]]+)\]\s*)?(.*)$/);
    if (!m) return [];
    let at = appTimeAt(day0, Number(m[1]), Number(m[2]));
    if (at < fromMs - 3600_000) at = appTimeAt(day0, Number(m[1]) + 24, Number(m[2]));
    return [{ atMs: at, text: m[5], self: !!m[3], ...(m[4] ? { speaker: m[4] } : {}) }];
  });
}

export function unfinishedSessions(all: readonly SessionRecord[]): SessionRecord[] {
  return all.filter((s) => s.status === "等转写" || s.status === "总结中");
}

function queueSession(kind: SessionKind, fromMs: number, toMs: number, delayMs: number, manual = false): void {
  const id = newSessionId(kind, fromMs);
  const prev = sessionById(id);
  upsertSession({ ...prev, id, kind, fromMs, toMs, chars: prev?.chars ?? 0, status: "等转写", createdAt: prev?.createdAt ?? Date.now() });
  setTimeout(() => { void noteSession(kind, fromMs, toMs, 0, manual); }, delayMs).unref?.();
}

let started = false;
export function startSessionNotes(sayFn: Say, opts?: { onOffer?: () => void }): void {
  if (started || !sessionNotesOn()) return;
  started = true;
  say = sayFn;
  onSessionOffer = opts?.onOffer ?? null;
  pruneSessions();
  setInterval(() => pruneSessions(), 6 * 3600_000).unref?.();
  for (const s of unfinishedSessions(listSessions())) {
    console.log(`[场次] ${s.id}：上次没做完，接着收拢`);
    setTimeout(() => {
      if (privacyOn()) return;
      if (s.status === "总结中" && readSessionText(s.id)) void redoSession(s.id);
      else void noteSession(s.kind, s.fromMs, s.toMs);
    }, RESUME_DELAY_MS).unref?.();
  }
  setInterval(() => void retrySessionReview().catch(e => console.warn("[场次] 自动重试中断：", e)), 60_000).unref?.();
  const missed = takeSceneEndedWhileDown();
  if (missed && missed.scene !== "考试" && missed.lastAt - missed.since >= MIN_SESSION_MS) {
    const { fromMs, toMs } = sessionRange(missed.since, missed.lastAt, SCENE_LOOKBACK_MS);
    if (!sessionById(newSessionId(missed.scene, fromMs))) {
      console.log(`[场次] 大脑停着时${missed.scene}结束了（${Math.round((missed.lastAt - missed.since) / 60_000)} 分钟），补一份总结`);
      queueSession(missed.scene, fromMs, toMs, RESUME_DELAY_MS);
    }
  }
  let cur: { scene: Scene | null; since: number; manual: boolean } = {
    scene: attentionNow.scene?.scene ?? null,
    since: attentionNow.scene?.since ?? Date.now(),
    manual: !!attentionNow.scene?.basis.includes("手表标记"),
  };
  onSceneChange((next) => {
    const now = Date.now();
    const minDur = cur.manual ? MIN_MANUAL_MEETING_MS : MIN_SESSION_MS;
    if (cur.scene && cur.scene !== "考试" && next.scene !== cur.scene && now - cur.since >= minDur) {
      const { fromMs, toMs } = sessionRange(cur.since, now, SCENE_LOOKBACK_MS);
      const kind = cur.scene;
      console.log(`[场次] ${kind}结束了（${Math.round((now - cur.since) / 60_000)} 分钟），${SETTLE_MS / 60_000} 分钟后收拢全文、出总结`);
      queueSession(kind, fromMs, toMs, SETTLE_MS, cur.manual);
    }
    cur = { scene: next.scene, since: next.since, manual: next.basis.includes("手表标记") };
  });
  onTodoAdded((t) => noteTodoAdded(t.what));
  console.log("[场次] 下课 / 散会自动总结：开");
}

export function sessionContextLine(userText: string, now = Date.now()): string {
  if (!sessionNotesOn() || privacyOn()) return "";
  const all = listSessions();
  return sessionContextText(findMaterial(userText, all, now), knownCourses(all));
}

export function sessionBriefLine(text: string, now = Date.now()): string {
  if (!sessionNotesOn() || privacyOn()) return "";
  const all = listSessions();
  return sessionBriefText(findMaterial(text, all, now), textFileOf, knownCourses(all));
}

export function noteTodoAdded(what: string, now = Date.now()): void {
  if (!sessionNotesOn() || privacyOn()) return;
  const all = listSessions();
  const hit = todoMatch(what, all, now);
  if (!hit) return;
  console.log(`[场次] 新待办「${what.slice(0, 20)}」跟 ${hit.s.id} 的可能的事「${hit.m.what}」对得上`);
  say(todoLinkLine(hit, knownCourses(all)));
}

export function sessionsView(): { items: SessionView[]; courses: string[] } {
  const all = listSessions();
  const courses = knownCourses(all);
  return {
    courses,
    items: all.map((s) => ({
      id: s.id, kind: s.kind, fromMs: s.fromMs, toMs: s.toMs, chars: s.chars, status: s.status,
      course: s.course ?? "", courseFrom: s.courseFrom ?? "", blocked: !!s.blocked, error: s.error ?? "",
      questions: s.summary?.questions,
      topic: s.summary?.topic ?? "", outline: s.summary?.outline ?? [],
      maybe: (s.summary?.maybe ?? []).map((m) => ({ what: m.what, quote: m.quote, atMs: m.atMs ?? 0, course: maybeCourse(m, s, courses) })),
    })),
  };
}

export function setSessionCourse(id: string, course: string): number {
  const s = sessionById(id);
  if (!s) return 0;
  const name = course.trim().slice(0, 20);
  if (!name) { const r = { ...s }; delete r.course; delete r.courseFrom; upsertSession(r); return 1; }
  upsertSession({ ...s, course: name, courseFrom: "他起的" });
  let n = 1;
  for (const o of listSessions()) {
    if (o.id === id || o.courseFrom === "他起的" || !sameSlot(o, s)) continue;
    upsertSession({ ...o, course: name, courseFrom: "同一时段" });
    n++;
  }
  console.log(`[场次] ${id} 起名「${name}」，同一时段跟着改了 ${n - 1} 场`);
  return n;
}

export async function retrySessionReview(now = Date.now(), judge: JudgeChat = sessionJudge): Promise<SessionRecord | null> {
  if (privacyOn() || finishing.size) return null;
  const pending = listSessions().filter(s => s.reviewRetryAt && s.reviewRetryAt <= now)
    .sort((a, b) => a.reviewRetryAt! - b.reviewRetryAt!)[0];
  if (!pending) return null;
  const recovered = await redoSession(pending.id, judge);
  if (!recovered) upsertSession({ ...pending, reviewRetryAt: undefined, error: "原转写已清理，无法重新核对" });
  return recovered;
}

export async function redoSession(id: string, judge: JudgeChat = sessionJudge): Promise<SessionRecord | null> {
  const s = sessionById(id);
  const text = s ? readSessionText(id) : "";
  if (!s || !text) return null;
  return finishSummary(s, linesFromText(text, s.fromMs), text, false, judge);
}
