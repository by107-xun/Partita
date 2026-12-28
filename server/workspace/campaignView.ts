import type http from "node:http";
import path from "node:path";
import { isLoopback } from "../access";
import { questPanel } from "../appTasks/quests";
import { fileIndexDb, searchFiles } from "../fileIndex";
import { ledgerFromTodo, slotDisplayLabel } from "../goals/taskDivision";
import { autoAdvanceStatusView } from "../goals/todoAutoAdvance";
import {
  entityGraphReady,
  getEntityGraphSnapshot,
  type EnrichedGraphEdge,
  type GraphEntity,
} from "../memory/entityGraph";
import { courseShortAliases } from "../memory/entityGraphHydrate";
import { listObserved, observedReady } from "../observed/store";
import { privacyOn } from "../privacy";
import { listRanaKnowledge, type RanaKnowledgeRecord } from "../ranaKnowledge";
import type { TimetableEntry } from "../schedule/logic";
import { timetable } from "../schedule/store";
import { listSessions, type SessionRecord } from "../sessions/store";
import { appDayKey, appMdHm } from "../timezone";
import { openTodos, recentlyClosedTodos, type TodoRow } from "../todos";

export type CampaignKind = "course" | "project";

export interface CampaignTodoItem {
  id: number;
  what: string;
  dueAt: string;
  dueLabel: string;
  urgent: boolean;
  originNote: string;
  mySlots: string[];
  teammates: string[];
}

export interface CampaignChatHighlight {
  from: string;
  atLabel: string;
  atMs: number;
  text: string;
}

export interface CampaignFileItem {
  name: string;
  dir: string;
  fullPath: string;
  ext: string;
  mtimeMs: number;
  mtimeLabel: string;
}

export interface CampaignSessionItem {
  id: string;
  kind: string;
  atLabel: string;
  fromMs: number;
  course: string;
  points: string[];
  questionCount: number;
}

export interface CampaignRanaItem {
  itemKey: string;
  title: string;
  platform: string;
  summary: string;
  url: string;
  topics: string[];
}

export interface CampaignSummary {
  id: string;
  kind: CampaignKind;
  title: string;
  aliases: string[];
  teachers: string[];
  rooms: string[];
  scheduleText: string;
  openTodoCount: number;
  doneRecentCount: number;
  nearestDueAt: string;
  nearestDueLabel: string;
  groupNames: string[];
  folderPaths: string[];
  sessionCount: number;
  ranaCount: number;
  myDivisionLabel: string;
  suggestedGoal: string;
  suggestedWorkspace: string;
  urgencyScore: number;
}

export interface CampaignDetail extends CampaignSummary {
  todos: CampaignTodoItem[];
  recentChats: CampaignChatHighlight[];
  recentFiles: CampaignFileItem[];
  sessions: CampaignSessionItem[];
  ranaItems: CampaignRanaItem[];
  activeQuests?: Array<{ id: string; title: string; stage: string; folder: string; artifact: string }>;
  prepRecords?: Array<{ id: string; todoId: number; what: string; summary: string; folder?: string }>;
}

export interface CampaignListResult {
  privacyMasked: boolean;
  generatedAt: number;
  campaigns: CampaignSummary[];
}

export interface CampaignDeps {
  privacy?: boolean;
  nowMs?: number;
  timetableEntries?: readonly TimetableEntry[];
  graphSnapshot?: { entities: GraphEntity[]; edges: EnrichedGraphEdge[] };
  openTodosList?: readonly TodoRow[];
  closedTodosList?: readonly TodoRow[];
  observedItems?: Array<{ sourceLabel: string; fromMs: number; statement: string; channel: string }>;
  folderFilesProvider?: (folderPath: string) => CampaignFileItem[];
  searchFilesProvider?: (q: string) => CampaignFileItem[];
  sessionsList?: readonly SessionRecord[];
  ranaList?: readonly RanaKnowledgeRecord[];
}

const WEEKDAY_CN = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function normKey(s: string): string {
  return String(s || "").trim().toLowerCase().replace(/[\s\-—_·:：,，。！？!?/\\()（）《》【】\[\]]+/g, "");
}

function buildKeywords(title: string, aliases: readonly string[], teachers: readonly string[]): string[] {
  const out = new Set<string>();
  const add = (raw: string) => {
    const clean = String(raw || "").trim();
    if (clean.length >= 2) out.add(clean);
  };
  add(title);
  for (const a of aliases) add(a);
  for (const a of courseShortAliases(title)) add(a);
  for (const t of teachers) {
    const clean = String(t || "").trim();
    if (clean.length >= 2) out.add(clean);
  }
  return [...out];
}

function textMatchesAny(text: string, keywords: readonly string[]): boolean {
  const low = String(text || "").toLowerCase();
  if (!low) return false;
  for (const k of keywords) {
    const kl = k.toLowerCase();
    if (kl.length >= 2 && low.includes(kl)) return true;
  }
  return false;
}

function formatDueLabel(dueAt: string, nowMs: number): { label: string; urgent: boolean; ms: number } {
  const raw = String(dueAt || "").trim();
  if (!raw) return { label: "无明确截止", urgent: false, ms: Number.POSITIVE_INFINITY };
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return { label: raw, urgent: false, ms: Number.POSITIVE_INFINITY };
  const diffH = (ms - nowMs) / 3_600_000;
  const label = appMdHm(ms);
  if (diffH < 0) return { label: `已过 ${label}`, urgent: true, ms };
  if (diffH <= 48) return { label: `临近 ${label}`, urgent: true, ms };
  return { label, urgent: false, ms };
}

function loadRecentFilesInFolder(folderPath: string, limit = 8): CampaignFileItem[] {
  const d = fileIndexDb();
  if (!d || !folderPath) return [];
  try {
    const rows = d.prepare(`
      SELECT f.name AS name, f.ext AS ext, f.mtime AS mtime, fo.path AS dir
      FROM files f
      JOIN folders fo ON fo.id = f.folder_id
      WHERE fo.path = ? OR fo.path LIKE ?
      ORDER BY f.mtime DESC
      LIMIT ?
    `).all(folderPath, `${folderPath}${path.sep}%`, limit) as Array<{
      name: string;
      ext: string;
      mtime: number;
      dir: string;
    }>;
    return rows.map((r) => {
      const ms = Number(r.mtime) || 0;
      return {
        name: String(r.name || ""),
        dir: String(r.dir || folderPath),
        fullPath: path.join(String(r.dir || folderPath), String(r.name || "")),
        ext: String(r.ext || ""),
        mtimeMs: ms,
        mtimeLabel: ms > 0 ? appDayKey(ms) : "",
      };
    });
  } catch {
    return [];
  }
}

function fallbackSearchFiles(query: string, limit = 6): CampaignFileItem[] {
  try {
    const rows = searchFiles(query, limit);
    return rows.map((r) => ({
      name: r.name,
      dir: r.dir,
      fullPath: r.path,
      ext: r.ext,
      mtimeMs: r.mtime,
      mtimeLabel: r.mtime > 0 ? appDayKey(r.mtime) : "",
    }));
  } catch {
    return [];
  }
}

interface CampaignSeed {
  id: string;
  kind: CampaignKind;
  title: string;
  aliases: Set<string>;
  teachers: Set<string>;
  rooms: Set<string>;
  schedules: string[];
  groups: Set<string>;
  folders: Set<string>;
  divisions: Set<string>;
}

function collectCampaignSeeds(deps: CampaignDeps): CampaignSeed[] {
  const byKey = new Map<string, CampaignSeed>();
  const ensure = (kind: CampaignKind, rawTitle: string): CampaignSeed | null => {
    const title = String(rawTitle || "").trim();
    if (title.length < 2) return null;
    const key = `${kind}:${normKey(title)}`;
    let seed = byKey.get(key);
    if (!seed) {
      seed = {
        id: `${kind}:${title}`,
        kind,
        title,
        aliases: new Set<string>(courseShortAliases(title)),
        teachers: new Set<string>(),
        rooms: new Set<string>(),
        schedules: [],
        groups: new Set<string>(),
        folders: new Set<string>(),
        divisions: new Set<string>(),
      };
      byKey.set(key, seed);
    }
    return seed;
  };

  const entries = deps.timetableEntries ?? (() => { try { return timetable(); } catch { return []; } })();
  for (const e of entries) {
    const seed = ensure("course", e.course);
    if (!seed) continue;
    if (e.teacher?.trim()) seed.teachers.add(e.teacher.trim());
    if (e.place?.trim()) seed.rooms.add(e.place.trim());
    const wd = WEEKDAY_CN[e.weekday] ?? `周${e.weekday}`;
    const slot = `${wd} ${e.start}-${e.end}${e.weeks ? `（${e.weeks}）` : ""}`;
    if (!seed.schedules.includes(slot)) seed.schedules.push(slot);
  }

  const snap = deps.graphSnapshot ?? (entityGraphReady()
    ? (() => { const s = getEntityGraphSnapshot(260); return { entities: s.entities, edges: s.recentEdges }; })()
    : { entities: [], edges: [] });
  for (const ent of snap.entities) {
    if (ent.kind !== "course" && ent.kind !== "project") continue;
    const seed = ensure(ent.kind, ent.canonicalName);
    if (!seed) continue;
    for (const al of ent.aliases ?? []) {
      if (al && al !== seed.title) seed.aliases.add(al);
    }
  }
  for (const edge of snap.edges) {
    if (edge.validTo !== null || edge.invalidatedAt !== null) continue;
    if (edge.subjectKind === "course" || edge.subjectKind === "project") {
      const seed = ensure(edge.subjectKind, edge.subjectName);
      if (!seed) continue;
      const obj = String(edge.objectName || edge.objectValue || "").trim();
      if (!obj) continue;
      if (edge.predicate === "taught_by") seed.teachers.add(obj);
      else if (edge.predicate === "current_course_room") seed.rooms.add(obj);
      else if (edge.predicate === "has_group_chat") seed.groups.add(obj);
      else if (edge.predicate === "has_folder") seed.folders.add(obj);
      else if (edge.predicate === "assigned_part") seed.divisions.add(obj);
    }
  }

  const todos = deps.openTodosList ?? (() => { try { return openTodos(80); } catch { return []; } })();
  for (const t of todos) {
    const ledger = ledgerFromTodo(t.what);
    if (!ledger || (ledger.ownerSlots.size === 0 && ledger.peerSlots.size === 0)) continue;
    const topicGuess = String(t.what || "").split(/[：:（(]/)[0].trim().slice(0, 18);
    if (topicGuess.length < 3) continue;
    const matchedExisting = [...byKey.values()].some((s) =>
      textMatchesAny(`${t.what} ${topicGuess}`, buildKeywords(s.title, [...s.aliases], [...s.teachers])),
    );
    if (!matchedExisting) {
      const proj = ensure("project", topicGuess);
      if (proj) {
        for (const s of ledger.ownerSlots) {
          proj.divisions.add(slotDisplayLabel(s));
        }
      }
    }
  }

  return [...byKey.values()];
}

function hydrateCampaignDetail(seed: CampaignSeed, deps: CampaignDeps, nowMs: number): CampaignDetail {
  const aliases = [...seed.aliases].filter((a) => a && a !== seed.title);
  const teachers = [...seed.teachers];
  const rooms = [...seed.rooms];
  const groupNames = [...seed.groups];
  const folderPaths = [...seed.folders];
  const keywords = buildKeywords(seed.title, aliases, teachers);
  const matchKeywords = buildKeywords(seed.title, aliases, []);

  const openList = deps.openTodosList ?? (() => { try { return openTodos(100); } catch { return []; } })();
  const closedList = deps.closedTodosList ?? (() => { try { return recentlyClosedTodos(30 * 86_400_000); } catch { return []; } })();
  const matchedTodos: CampaignTodoItem[] = [];
  let nearestDueMs = Number.POSITIVE_INFINITY;
  let nearestDueAt = "";
  let nearestDueLabel = "";
  const divisionLabels = new Set<string>(seed.divisions);

  for (const t of openList) {
    const hay = `${t.what} ${t.originNote || ""}`;
    const byGroup = groupNames.some((g) => g.length >= 2 && hay.toLowerCase().includes(g.toLowerCase()));
    if (!byGroup && !textMatchesAny(hay, keywords)) continue;
    const due = formatDueLabel(t.dueAt, nowMs);
    const ledger = ledgerFromTodo(t.what);
    const mySlots = ledger
      ? [...ledger.ownerSlots].map((s) => slotDisplayLabel(s))
      : [];
    const teammates = ledger
      ? [...new Set([...ledger.peerSlots.values()].filter(Boolean))]
      : [];
    for (const ms of mySlots) divisionLabels.add(ms);
    if (due.ms < nearestDueMs) {
      nearestDueMs = due.ms;
      nearestDueAt = t.dueAt;
      nearestDueLabel = due.label;
    }
    matchedTodos.push({
      id: t.id,
      what: t.what,
      dueAt: t.dueAt,
      dueLabel: due.label,
      urgent: due.urgent,
      originNote: t.originNote || "",
      mySlots,
      teammates,
    });
  }
  matchedTodos.sort((a, b) => {
    const am = a.dueAt ? Date.parse(a.dueAt) || Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY;
    const bm = b.dueAt ? Date.parse(b.dueAt) || Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY;
    return am - bm;
  });

  const doneRecentCount = closedList.filter((t) => {
    const hay = `${t.what} ${t.originNote || ""}`;
    return groupNames.some((g) => g.length >= 2 && hay.includes(g)) || textMatchesAny(hay, matchKeywords);
  }).length;

  const obsRaw = deps.observedItems
    ?? (observedReady()
      ? [
          ...listObserved({ channel: "chat", sinceMs: nowMs - 21 * 86_400_000, limit: 320 }),
          ...listObserved({ channel: "email", sinceMs: nowMs - 30 * 86_400_000, limit: 120 }),
        ]
          .filter((o) => o.fromMs >= nowMs - 30 * 86_400_000)
          .sort((a, b) => b.fromMs - a.fromMs)
          .map((o) => ({ sourceLabel: o.sourceLabel, fromMs: o.fromMs, statement: o.statement, channel: o.channel }))
      : []);
  const groupSetLow = new Set(groupNames.map((g) => g.toLowerCase()));
  const recentChats: CampaignChatHighlight[] = [];
  for (const o of obsRaw) {
    const inLinkedGroup = groupSetLow.has(String(o.sourceLabel || "").toLowerCase());
    if (!inLinkedGroup && !textMatchesAny(`${o.sourceLabel} ${o.statement}`, matchKeywords)) continue;
    recentChats.push({
      from: o.sourceLabel || "微信聊天",
      atMs: o.fromMs,
      atLabel: appMdHm(o.fromMs),
      text: String(o.statement || "").slice(0, 180),
    });
    if (recentChats.length >= 8) break;
  }

  const fileSeen = new Set<string>();
  const recentFiles: CampaignFileItem[] = [];
  const loadFolder = deps.folderFilesProvider ?? loadRecentFilesInFolder;
  for (const fp of folderPaths) {
    for (const f of loadFolder(fp)) {
      if (fileSeen.has(f.fullPath)) continue;
      fileSeen.add(f.fullPath);
      recentFiles.push(f);
    }
  }
  if (!recentFiles.length) {
    const searchFn = deps.searchFilesProvider ?? fallbackSearchFiles;
    for (const f of searchFn(seed.title)) {
      if (fileSeen.has(f.fullPath)) continue;
      fileSeen.add(f.fullPath);
      recentFiles.push(f);
      if (recentFiles.length >= 6) break;
    }
  }
  recentFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const allSessions = deps.sessionsList ?? (() => { try { return listSessions(); } catch { return []; } })();
  const matchedSessions: CampaignSessionItem[] = [];
  for (const s of allSessions) {
    if (s.blocked || s.status !== "好了") continue;
    const courseHit = s.course && textMatchesAny(s.course, keywords);
    const outline = s.summary?.outline ?? [];
    const pointText = `${s.summary?.topic ?? ""} ${outline.join(" ")}`;
    if (!courseHit && !textMatchesAny(pointText, matchKeywords)) continue;
    matchedSessions.push({
      id: s.id,
      kind: s.kind,
      fromMs: s.fromMs,
      atLabel: appMdHm(s.fromMs),
      course: s.course || seed.title,
      points: (outline.length ? outline : (s.summary?.topic ? [s.summary.topic] : [])).slice(0, 4),
      questionCount: s.summary?.questions?.length ?? 0,
    });
    if (matchedSessions.length >= 5) break;
  }

  const allRana = deps.ranaList ?? (() => { try { return listRanaKnowledge(200); } catch { return []; } })();
  const ranaItems: CampaignRanaItem[] = [];
  for (const r of allRana) {
    const hay = `${r.title} ${r.summary} ${(r.topics ?? []).join(" ")}`;
    if (!textMatchesAny(hay, matchKeywords)) continue;
    ranaItems.push({
      itemKey: r.itemKey,
      title: r.title,
      platform: r.platform,
      summary: r.summary.slice(0, 140),
      url: r.url,
      topics: (r.topics ?? []).slice(0, 5),
    });
    if (ranaItems.length >= 4) break;
  }

  const activeQuests: Array<{ id: string; title: string; stage: string; folder: string; artifact: string }> = [];
  const prepRecords: Array<{ id: string; todoId: number; what: string; summary: string; folder?: string }> = [];
  if (!deps.openTodosList) {
    try {
      const qp = questPanel();
      for (const q of qp?.jobs ?? []) {
        if (q.stage === "closed") continue;
        if (!textMatchesAny(`${q.title} ${q.artifact || ""}`, keywords)) continue;
        activeQuests.push({
          id: q.id,
          title: q.title,
          stage: q.stage,
          folder: q.folder || "",
          artifact: q.artifact || "",
        });
        if (activeQuests.length >= 4) break;
      }
    } catch {  }
    try {
      const todoIds = new Set(matchedTodos.map((t) => t.id));
      for (const r of autoAdvanceStatusView(nowMs).recent) {
        if (!todoIds.has(r.todoId) && !textMatchesAny(r.what, matchKeywords)) continue;
        prepRecords.push({
          id: r.id,
          todoId: r.todoId,
          what: r.what,
          summary: r.summary,
          ...(r.folder ? { folder: r.folder } : {}),
        });
        if (prepRecords.length >= 4) break;
      }
    } catch {  }
  }

  const myDivisionLabel = [...divisionLabels].slice(0, 3).join("、");
  const suggestedWorkspace = folderPaths[0]
    ?? activeQuests.find((q) => q.folder)?.folder
    ?? prepRecords.find((r) => r.folder)?.folder
    ?? recentFiles[0]?.dir
    ?? "";
  const topTodo = matchedTodos[0];
  const suggestedGoal = topTodo
    ? `继续推进「${seed.title}」的待办：${topTodo.what}${myDivisionLabel ? `（我负责：${myDivisionLabel}）` : ""}${topTodo.dueLabel && topTodo.dueLabel !== "无明确截止" ? `，截止 ${topTodo.dueLabel}` : ""}`
    : `整理「${seed.title}」的近期资料、群聊要点与下一步推进清单`;

  const urgencyScore =
    (matchedTodos.some((t) => t.urgent) ? 100 : 0)
    + matchedTodos.length * 18
    + activeQuests.length * 10
    + recentChats.length * 3
    + recentFiles.length * 2
    + matchedSessions.length * 4
    + ranaItems.length * 2;

  return {
    id: seed.id,
    kind: seed.kind,
    title: seed.title,
    aliases,
    teachers,
    rooms,
    scheduleText: seed.schedules.slice(0, 2).join(" / "),
    openTodoCount: matchedTodos.length,
    doneRecentCount,
    nearestDueAt,
    nearestDueLabel,
    groupNames,
    folderPaths,
    sessionCount: matchedSessions.length,
    ranaCount: ranaItems.length,
    myDivisionLabel,
    suggestedGoal,
    suggestedWorkspace,
    urgencyScore,
    todos: matchedTodos,
    recentChats,
    recentFiles: recentFiles.slice(0, 10),
    sessions: matchedSessions,
    ranaItems,
    ...(activeQuests.length ? { activeQuests } : {}),
    ...(prepRecords.length ? { prepRecords } : {}),
  };
}

export function listCampaigns(deps: CampaignDeps = {}): CampaignListResult {
  const nowMs = deps.nowMs ?? Date.now();
  if (deps.privacy ?? privacyOn()) {
    return { privacyMasked: true, generatedAt: nowMs, campaigns: [] };
  }
  const seeds = collectCampaignSeeds(deps);
  const details = seeds.map((s) => hydrateCampaignDetail(s, deps, nowMs));
  details.sort((a, b) => b.urgencyScore - a.urgencyScore || a.title.localeCompare(b.title, "zh-CN"));
  const campaigns: CampaignSummary[] = details.map(({ todos: _t, recentChats: _c, recentFiles: _f, sessions: _s, ranaItems: _r, activeQuests: _q, prepRecords: _p, ...sum }) => sum);
  return { privacyMasked: false, generatedAt: nowMs, campaigns };
}

export function getCampaignDetail(id: string, deps: CampaignDeps = {}): CampaignDetail | null {
  const nowMs = deps.nowMs ?? Date.now();
  if (deps.privacy ?? privacyOn()) return null;
  const target = String(id || "").trim();
  if (!target) return null;
  const seeds = collectCampaignSeeds(deps);
  const hit = seeds.find((s) => s.id === target || s.title === target || normKey(s.title) === normKey(target));
  return hit ? hydrateCampaignDetail(hit, deps, nowMs) : null;
}

export async function handleCampaignHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts?: { onHandoff?: (goal: string, workspace: string) => Promise<{ ok: boolean; note: string }> | { ok: boolean; note: string } },
): Promise<boolean> {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/campaigns")) return false;

  const cors = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, cors);
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问战役视图" }));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/campaigns") {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, ...listCampaigns() }));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/campaigns/detail") {
    const u = new URL(rawUrl, "http://127.0.0.1");
    const id = u.searchParams.get("id") || "";
    const detail = getCampaignDetail(id);
    if (!detail) {
      res.writeHead(404, cors);
      res.end(JSON.stringify({ ok: false, error: privacyOn() ? "隐私模式已开启" : "未找到该课题/课程" }));
      return true;
    }
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, detail }));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/campaigns/handoff") {
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 16_384) break;
    }
    let body: { id?: string; goal?: string; workspace?: string } = {};
    try { body = raw ? JSON.parse(raw) as typeof body : {}; } catch {  }
    const detail = body.id ? getCampaignDetail(body.id) : null;
    const goal = String(body.goal || detail?.suggestedGoal || "").trim();
    const workspace = String(body.workspace || detail?.suggestedWorkspace || "").trim();
    if (!goal) {
      res.writeHead(400, cors);
      res.end(JSON.stringify({ ok: false, error: "缺少要推进的任务说明" }));
      return true;
    }
    if (!opts?.onHandoff) {
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, queued: false, goal, workspace, note: "已生成任务书，可在对话或任务工作台发起执行" }));
      return true;
    }
    const r = await opts.onHandoff(goal, workspace);
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ...r, goal, workspace }));
    return true;
  }

  return false;
}
