import type http from "node:http";
import { isLoopback } from "../access";
import { entityGraphReady, queryRelatedCurrentEdges, findEntitiesInText } from "../memory/entityGraph";
import { listActiveMemes, listExpressions } from "../meme/store";
import { listObserved, observedReady } from "../observed/store";
import { getPersonProfileCard, peopleDb } from "../people";
import { privacyOn } from "../privacy";
import { listShared, type SharedMemory } from "../sharedMemories";
import { appDayKey, appMdHm } from "../timezone";
import { openTodos, type TodoRow } from "../todos";
import { momentsLine, momentsOf } from "../wechat/moments";

export interface PreMeetPersonRecord {
  id: number;
  label: string;
  relation: string;
  tags: string[];
  commonGroups: string[];
  likes: string[];
  dislikes: string[];
  bio: string;
  lastContactAt: string;
}

export interface PreMeetBrief {
  personId: number;
  name: string;
  headline: string;
  relationLine: string;
  lastTopicLine: string;
  preferencesLine: string;
  pendingLine: string;
  bullets: string[];
  sharedMemories: string[];
  momentsSummary?: string;
  circlePhrases?: string[];
  openTodoItems: Array<{ id: number; what: string; dueAt: string }>;
  generatedAt: number;
}

export interface PreMeetDeps {
  privacy?: boolean;
  nowMs?: number;
  peopleList?: readonly PreMeetPersonRecord[];
  sharedByPerson?: (personId: number) => readonly SharedMemory[];
  observedByName?: (name: string) => Array<{ fromMs: number; statement: string; sourceLabel: string }>;
  openTodosList?: readonly TodoRow[];
  graphAvoidHints?: (name: string) => string[];
  momentsHint?: (personId: number) => string;
  circleHints?: (person: PreMeetPersonRecord) => string[];
}

const PRE_MEET_QUERY_RE =
  /(?:一会儿?|待会|马上|今天|明天|下午|晚上|周末|等下|一会)?(?:要|去|准备|约了|打算|快要)?(?:见|碰面|约|找|拜访|聊聊|开会见|跟.{1,8}(?:见面|吃饭|开会|聊))|见面前|小抄|前情提要|上次.{0,8}聊到哪/;

function loadPeopleFromDb(): PreMeetPersonRecord[] {
  const d = peopleDb();
  if (!d) return [];
  try {
    const rows = d.prepare(`
      SELECT id, label, last_heard_at FROM people
      WHERE status != 'ignored'
      ORDER BY COALESCE(last_heard_at, '') DESC
      LIMIT 400
    `).all() as Array<{ id: number; label: string; last_heard_at: string | null }>;

    const relStmt = d.prepare("SELECT kind FROM person_relation WHERE person_id = ? LIMIT 1");
    const tagStmt = d.prepare("SELECT tag FROM person_tags WHERE person_id = ? AND confirmed = 1 LIMIT 8");
    const grpStmt = d.prepare("SELECT name FROM person_circles WHERE person_id = ? ORDER BY size ASC LIMIT 4");

    return rows.map((r) => {
      const rel = (relStmt.get(r.id) as { kind?: string } | undefined)?.kind ?? "";
      const tags = (tagStmt.all(r.id) as Array<{ tag: string }>).map((x) => x.tag).filter(Boolean);
      const commonGroups = (grpStmt.all(r.id) as Array<{ name: string }>).map((x) => x.name).filter(Boolean);
      let likes: string[] = [];
      let dislikes: string[] = [];
      let bio = "";
      try {
        const card = getPersonProfileCard(r.id);
        if (card) {
          likes = Array.isArray(card.likes) ? card.likes.filter(Boolean) : [];
          dislikes = Array.isArray(card.dislikes) ? card.dislikes.filter(Boolean) : [];
          bio = String(card.bio || "").trim();
        }
      } catch {  }
      return {
        id: r.id,
        label: String(r.label || "").trim(),
        relation: rel,
        tags,
        commonGroups,
        likes,
        dislikes,
        bio,
        lastContactAt: String(r.last_heard_at || ""),
      };
    }).filter((p) => p.label.length >= 1);
  } catch {
    return [];
  }
}

function defaultObservedByName(name: string, nowMs: number): Array<{ fromMs: number; statement: string; sourceLabel: string }> {
  if (!observedReady() || !name) return [];
  try {
    const rows = listObserved({ sinceMs: nowMs - 60 * 86_400_000, limit: 320 }).filter((r) => r.fromMs >= nowMs - 60 * 86_400_000);
    const low = name.toLowerCase();
    return rows
      .filter((r) =>
        (r.channel === "chat" || r.channel === "email")
        && (String(r.sourceLabel || "").toLowerCase().includes(low) || String(r.statement || "").toLowerCase().includes(low)),
      )
      .slice(0, 4)
      .map((r) => ({ fromMs: r.fromMs, statement: r.statement, sourceLabel: r.sourceLabel }));
  } catch {
    return [];
  }
}

function defaultMomentsHint(personId: number): string {
  try {
    const raw = momentsLine(momentsOf(personId));
    return raw ? raw.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  } catch {
    return "";
  }
}

function defaultCircleHints(person: PreMeetPersonRecord): string[] {
  const tokens = [person.label, ...person.commonGroups]
    .map((s) => String(s || "").trim().toLowerCase())
    .filter((s) => s.length >= 2);
  if (!tokens.length) return [];
  const out: string[] = [];
  try {
    const memes = listActiveMemes();
    for (const m of memes) {
      if (m.source !== "personal" && m.source !== "import") continue;
      const hay = `${m.origin} ${m.situations} ${m.tags.join(" ")}`.toLowerCase();
      if (!tokens.some((t) => hay.includes(t))) continue;
      out.push(`「${m.term}」：${m.meaning.slice(0, 28)}`);
      if (out.length >= 2) break;
    }
  } catch {  }
  if (out.length < 2) {
    try {
      for (const ex of listExpressions()) {
        const hay = `${ex.source} ${ex.situation}`.toLowerCase();
        if (!tokens.some((t) => hay.includes(t))) continue;
        out.push(`常聊语境「${ex.situation.slice(0, 18)}」：${ex.style.slice(0, 26)}`);
        if (out.length >= 2) break;
      }
    } catch {  }
  }
  return out;
}

function defaultGraphAvoidHints(name: string): string[] {
  if (!entityGraphReady() || !name) return [];
  try {
    const ents = findEntitiesInText(name, 3);
    const out: string[] = [];
    for (const e of ents) {
      for (const edge of queryRelatedCurrentEdges(e.id, Date.now(), 10)) {
        if (edge.predicate === "dislikes" || edge.predicate === "allergic_to") {
          const val = edge.objectName || edge.objectValue;
          if (val) out.push(val);
        }
      }
    }
    return [...new Set(out)];
  } catch {
    return [];
  }
}

export function buildPreMeetBrief(
  target: { personId?: number; name?: string },
  deps: PreMeetDeps = {},
): PreMeetBrief | null {
  if (deps.privacy ?? privacyOn()) return null;
  const nowMs = deps.nowMs ?? Date.now();
  const people = deps.peopleList ?? loadPeopleFromDb();
  let person: PreMeetPersonRecord | undefined;
  if (typeof target.personId === "number" && target.personId > 0) {
    person = people.find((p) => p.id === target.personId);
  }
  const qName = String(target.name || "").trim();
  if (!person && qName) {
    const low = qName.toLowerCase();
    person = people.find((p) => p.label.toLowerCase() === low)
      ?? people.find((p) => p.label.toLowerCase().includes(low) || low.includes(p.label.toLowerCase()));
  }
  if (!person) return null;

  const shared = (deps.sharedByPerson ?? ((id) => { try { return listShared(id); } catch { return []; } }))(person.id)
    .slice(0, 3)
    .map((s) => `${s.summary}${s.evidenceAt ? `（${appDayKey(s.evidenceAt)}起）` : ""}`);

  const obs = (deps.observedByName ?? ((n) => defaultObservedByName(n, nowMs)))(person.label);
  const todos = (deps.openTodosList ?? (() => { try { return openTodos(80); } catch { return []; } })())
    .filter((t) => `${t.what} ${t.originNote || ""}`.toLowerCase().includes(person!.label.toLowerCase()))
    .slice(0, 4)
    .map((t) => ({ id: t.id, what: t.what, dueAt: t.dueAt }));

  const graphAvoid = (deps.graphAvoidHints ?? defaultGraphAvoidHints)(person.label);
  const allDislikes = [...new Set([...person.dislikes, ...graphAvoid])];
  const isMocked = deps.peopleList !== undefined && deps.momentsHint === undefined && deps.circleHints === undefined;
  const momentsSummary = (deps.momentsHint ?? (isMocked ? () => "" : defaultMomentsHint))(person.id);
  const circlePhrases = (deps.circleHints ?? (isMocked ? () => [] : defaultCircleHints))(person);

  const relParts: string[] = [];
  if (person.relation) relParts.push(person.relation);
  if (person.tags.length) relParts.push(`标签：${person.tags.slice(0, 4).join("、")}`);
  if (person.commonGroups.length) relParts.push(`共同群：${person.commonGroups.slice(0, 2).join("、")}`);
  const relationLine = relParts.join(" · ") || "已收录联系人";

  const lastTopicLine = obs.length
    ? `上次聊到（${appMdHm(obs[0].fromMs)}）：${obs[0].statement.slice(0, 90)}`
    : shared.length
      ? `长期共同记忆：${shared[0]}`
      : person.lastContactAt
        ? `最近互动于 ${appDayKey(Date.parse(person.lastContactAt) || nowMs)}`
        : "近期暂无私聊摘要";

  const prefParts: string[] = [];
  if (person.likes.length) prefParts.push(`喜好：${person.likes.slice(0, 4).join("、")}`);
  if (allDislikes.length) prefParts.push(`避雷/不太聊：${allDislikes.slice(0, 4).join("、")}`);
  if (!prefParts.length && person.bio) prefParts.push(`简介：${person.bio.slice(0, 60)}`);
  const preferencesLine = prefParts.join("；") || "暂无特别忌口或雷区记录";

  const pendingLine = todos.length
    ? `待办/未结（${todos.length} 项）：${todos.map((t) => t.what.slice(0, 40)).join("；")}`
    : "目前没有欠对方未交的待办或文件";

  const bullets = [
    `身份与交集：${relationLine}`,
    lastTopicLine,
    `偏好与边界：${preferencesLine}`,
    pendingLine,
  ];
  if (momentsSummary) bullets.push(`近期朋友圈动态：${momentsSummary}`);
  if (circlePhrases.length) bullets.push(`共同圈子熟梗：${circlePhrases.join("；")}`);

  return {
    personId: person.id,
    name: person.label,
    headline: `见「${person.label}」前 30 秒小抄`,
    relationLine,
    lastTopicLine,
    preferencesLine,
    pendingLine,
    bullets,
    sharedMemories: shared,
    ...(momentsSummary ? { momentsSummary } : {}),
    ...(circlePhrases.length ? { circlePhrases } : {}),
    openTodoItems: todos,
    generatedAt: nowMs,
  };
}

export function queryPreMeetContext(userText: string, deps: PreMeetDeps = {}): string {
  if (deps.privacy ?? privacyOn()) return "";
  const q = String(userText || "").trim();
  if (!q || !PRE_MEET_QUERY_RE.test(q)) return "";
  const people = deps.peopleList ?? loadPeopleFromDb();
  const hit = [...people]
    .filter((p) => p.label.length >= 2)
    .sort((a, b) => b.label.length - a.label.length)
    .find((p) => q.includes(p.label));
  if (!hit) return "";
  const brief = buildPreMeetBrief({ personId: hit.id }, { ...deps, peopleList: people });
  if (!brief) return "";
  return [
    `【${brief.headline}（纯本机档案汇总，只说下列真实信息，绝不编造）】`,
    ...brief.bullets.map((b) => `- ${b}`),
  ].join("\n");
}

export function handlePreMeetHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (pathname !== "/api/social/pre-meet") return false;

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
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环查询社交前情小抄" }));
    return true;
  }
  if (req.method !== "GET") return false;

  const u = new URL(rawUrl, "http://127.0.0.1");
  const idNum = Number(u.searchParams.get("id") || 0);
  const name = u.searchParams.get("name") || "";
  const brief = buildPreMeetBrief({ ...(idNum > 0 ? { personId: idNum } : {}), ...(name ? { name } : {}) });
  if (!brief) {
    res.writeHead(404, cors);
    res.end(JSON.stringify({ ok: false, error: privacyOn() ? "隐私模式已开启" : "未找到该人物档案" }));
    return true;
  }
  res.writeHead(200, cors);
  res.end(JSON.stringify({ ok: true, brief }));
  return true;
}
