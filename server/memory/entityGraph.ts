import Database from "better-sqlite3";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";

export type EntityKind =
  | "owner"
  | "person"
  | "place"
  | "course"
  | "project"
  | "device"
  | "org"
  | "topic"
  | "item";

export interface GraphEntity {
  id: number;
  kind: EntityKind;
  canonicalName: string;
  aliases: string[];
  summary: string;
  createdAt: number;
  updatedAt: number;
}

export interface GraphEdge {
  id: number;
  subjectId: number;
  predicate: string;
  objectId: number | null;
  objectValue: string;
  validFrom: number;
  validTo: number | null;
  invalidatedAt: number | null;
  supersededBy: number | null;
  sourceChannel: string;
  confidence: number;
  evidenceRef: string;
  createdAt: number;
}

export interface EnrichedGraphEdge extends GraphEdge {
  subjectName: string;
  subjectKind: EntityKind;
  objectName: string;
}

export interface AssertRelationInput {
  subject: { kind: EntityKind; name: string; aliases?: string[] };
  predicate: string;
  object?: { kind: EntityKind; name: string; aliases?: string[] };
  objectValue?: string;
  validFrom?: number;
  validTo?: number | null;
  sourceChannel: string;
  confidence?: number;
  evidenceRef?: string;
  nowMs?: number;
}

export interface AssertRelationResult {
  edge: GraphEdge;
  deduplicated: boolean;
  supersededEdgeIds: number[];
}

export const EXCLUSIVE_PREDICATES = new Set<string>([
  "lives_in",
  "works_at",
  "studies_at",
  "major_in",
  "relationship_to_owner",
  "current_status",
  "current_course_room",
  "device_area",
  "preferred_calling",
  "home_city",
  "seat_location",
]);

const PREDICATE_LABELS: Record<string, string> = {
  lives_in: "住在",
  works_at: "就职于",
  studies_at: "就读于",
  major_in: "专业是",
  relationship_to_owner: "与你的关系",
  current_status: "当前状态",
  current_course_room: "上课教室",
  device_area: "所在区域",
  preferred_calling: "希望称呼",
  home_city: "所在城市",
  likes: "喜欢",
  dislikes: "不喜欢/避雷",
  allergic_to: "过敏/忌口",
  works_on: "正在推进",
  member_of: "所属群体",
  collaborates_with: "协作对象",
  owns: "拥有",
  has_habit: "习惯",
  related_to: "关联",
  takes_course: "修读课程",
  taught_by: "任课/负责老师",
  has_group_chat: "关联群聊",
  has_folder: "本机资料目录",
  has_email: "常用邮箱",
  assigned_part: "你的分工",
  interested_in_topic: "常看主题",
};

let db: Database.Database | null = null;
let customDbPath: string | null = null;

function normKey(s: string): string {
  return String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function _setEntityGraphPathForTest(p: string | null): void {
  closeEntityGraph();
  customDbPath = p;
}

export function closeEntityGraph(): void {
  if (db) {
    try { db.close(); } catch {  }
    db = null;
  }
}

export function entityGraphReady(): boolean {
  return db !== null;
}

export function entityGraphDb(): Database.Database | null {
  return db;
}

export function initEntityGraph(explicitPath?: string): boolean {
  if (db) return true;
  const file = explicitPath ?? customDbPath ?? dataPath("entity-graph.db");
  try {
    const conn = new Database(file);
    conn.pragma("journal_mode = WAL");
    conn.pragma("busy_timeout = 3000");
    conn.exec(`
      CREATE TABLE IF NOT EXISTS entities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        norm_name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        summary TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(kind, norm_name)
      );
      CREATE INDEX IF NOT EXISTS idx_entities_norm ON entities(norm_name);

      CREATE TABLE IF NOT EXISTS edges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        subject_id INTEGER NOT NULL,
        predicate TEXT NOT NULL,
        object_id INTEGER,
        object_value TEXT NOT NULL DEFAULT '',
        valid_from INTEGER NOT NULL,
        valid_to INTEGER,
        invalidated_at INTEGER,
        superseded_by INTEGER,
        source_channel TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.85,
        evidence_ref TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        FOREIGN KEY(subject_id) REFERENCES entities(id)
      );
      CREATE INDEX IF NOT EXISTS idx_edges_subj_pred ON edges(subject_id, predicate, invalidated_at);
      CREATE INDEX IF NOT EXISTS idx_edges_valid ON edges(valid_from, valid_to);
    `);
    db = conn;
    upsertEntity({ kind: "owner", name: "主人", aliases: ["我", "本人", "owner"] });
    return true;
  } catch (err) {
    console.warn("[实体图谱] 初始化失败：", err instanceof Error ? err.message : err);
    db = null;
    return false;
  }
}

function rowToEntity(r: Record<string, unknown>): GraphEntity {
  let aliases: string[] = [];
  try {
    const parsed = JSON.parse(String(r.aliases_json || "[]"));
    if (Array.isArray(parsed)) aliases = parsed.map((x) => String(x)).filter(Boolean);
  } catch {  }
  return {
    id: Number(r.id),
    kind: String(r.kind) as EntityKind,
    canonicalName: String(r.canonical_name),
    aliases,
    summary: String(r.summary || ""),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function rowToEdge(r: Record<string, unknown>): GraphEdge {
  return {
    id: Number(r.id),
    subjectId: Number(r.subject_id),
    predicate: String(r.predicate),
    objectId: r.object_id == null ? null : Number(r.object_id),
    objectValue: String(r.object_value || ""),
    validFrom: Number(r.valid_from),
    validTo: r.valid_to == null ? null : Number(r.valid_to),
    invalidatedAt: r.invalidated_at == null ? null : Number(r.invalidated_at),
    supersededBy: r.superseded_by == null ? null : Number(r.superseded_by),
    sourceChannel: String(r.source_channel || ""),
    confidence: Number(r.confidence ?? 0.85),
    evidenceRef: String(r.evidence_ref || ""),
    createdAt: Number(r.created_at),
  };
}

export function upsertEntity(input: {
  kind: EntityKind;
  name: string;
  aliases?: readonly string[];
  summary?: string;
  nowMs?: number;
}): GraphEntity | null {
  if (!db) return null;
  const cleanName = String(input.name || "").trim().slice(0, 64);
  const key = normKey(cleanName);
  if (!key) return null;
  const now = input.nowMs ?? Date.now();
  const incomingAliases = [...new Set((input.aliases ?? []).map((a) => String(a || "").trim()).filter((a) => a && normKey(a) !== key))].slice(0, 16);

  let existingRow = db.prepare("SELECT * FROM entities WHERE kind = ? AND norm_name = ?").get(input.kind, key) as Record<string, unknown> | undefined;

  if (!existingRow) {
    const candidates = db.prepare("SELECT * FROM entities WHERE kind = ?").all(input.kind) as Record<string, unknown>[];
    existingRow = candidates.find((row) => {
      const ent = rowToEntity(row);
      return ent.aliases.some((a) => normKey(a) === key);
    });
  }

  if (existingRow) {
    const ent = rowToEntity(existingRow);
    const mergedAliases = [...new Set([...ent.aliases, ...incomingAliases])].filter((a) => normKey(a) !== normKey(ent.canonicalName)).slice(0, 20);
    const nextSummary = input.summary?.trim() ? input.summary.trim().slice(0, 200) : ent.summary;
    db.prepare("UPDATE entities SET aliases_json = ?, summary = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(mergedAliases), nextSummary, now, ent.id);
    return { ...ent, aliases: mergedAliases, summary: nextSummary, updatedAt: now };
  }

  const info = db.prepare(
    "INSERT INTO entities (kind, canonical_name, norm_name, aliases_json, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(input.kind, cleanName, key, JSON.stringify(incomingAliases), (input.summary || "").trim().slice(0, 200), now, now);

  return {
    id: Number(info.lastInsertRowid),
    kind: input.kind,
    canonicalName: cleanName,
    aliases: incomingAliases,
    summary: (input.summary || "").trim().slice(0, 200),
    createdAt: now,
    updatedAt: now,
  };
}

export function assertRelation(input: AssertRelationInput): AssertRelationResult | null {
  if (!db) return null;
  const now = input.nowMs ?? Date.now();
  const validFrom = input.validFrom ?? now;
  const validTo = input.validTo ?? null;
  const predicate = String(input.predicate || "").trim().toLowerCase();
  if (!predicate) return null;

  const subj = upsertEntity({ ...input.subject, nowMs: now });
  if (!subj) return null;

  let objEnt: GraphEntity | null = null;
  if (input.object?.name?.trim()) {
    objEnt = upsertEntity({ ...input.object, nowMs: now });
  }
  const objVal = (input.objectValue ?? objEnt?.canonicalName ?? "").trim().slice(0, 160);
  if (!objEnt && !objVal) return null;

  const conf = Math.max(0.1, Math.min(1, Number(input.confidence ?? 0.85)));
  const activeRows = db.prepare(
    "SELECT * FROM edges WHERE subject_id = ? AND predicate = ? AND invalidated_at IS NULL ORDER BY id DESC",
  ).all(subj.id, predicate) as Record<string, unknown>[];
  const activeEdges = activeRows.map(rowToEdge);

  const dup = activeEdges.find((e) => {
    if (objEnt && e.objectId === objEnt.id) return true;
    return normKey(e.objectValue) === normKey(objVal);
  });
  if (dup) {
    const nextConf = Math.min(0.99, Math.max(dup.confidence, conf) + 0.03);
    db.prepare("UPDATE edges SET confidence = ?, evidence_ref = CASE WHEN ? != '' THEN ? ELSE evidence_ref END WHERE id = ?")
      .run(nextConf, input.evidenceRef || "", input.evidenceRef || "", dup.id);
    return { edge: { ...dup, confidence: nextConf }, deduplicated: true, supersededEdgeIds: [] };
  }

  const tx = db.transaction(() => {
    const ins = db!.prepare(
      `INSERT INTO edges
       (subject_id, predicate, object_id, object_value, valid_from, valid_to, invalidated_at, superseded_by, source_channel, confidence, evidence_ref, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
    ).run(
      subj.id,
      predicate,
      objEnt ? objEnt.id : null,
      objVal,
      validFrom,
      validTo,
      String(input.sourceChannel || "system").slice(0, 48),
      conf,
      String(input.evidenceRef || "").slice(0, 160),
      now,
    );
    const newId = Number(ins.lastInsertRowid);
    const superseded: number[] = [];
    if (EXCLUSIVE_PREDICATES.has(predicate) && activeEdges.length) {
      const upd = db!.prepare(
        "UPDATE edges SET invalidated_at = ?, valid_to = COALESCE(valid_to, ?), superseded_by = ? WHERE id = ?",
      );
      for (const old of activeEdges) {
        upd.run(now, Math.max(old.validFrom, validFrom), newId, old.id);
        superseded.push(old.id);
      }
    }
    return { newId, superseded };
  });

  const { newId, superseded } = tx();
  const created = db.prepare("SELECT * FROM edges WHERE id = ?").get(newId) as Record<string, unknown>;
  return {
    edge: rowToEdge(created),
    deduplicated: false,
    supersededEdgeIds: superseded,
  };
}

export function invalidateEdge(edgeId: number, nowMs = Date.now()): boolean {
  if (!db) return false;
  const info = db.prepare(
    "UPDATE edges SET invalidated_at = ?, valid_to = COALESCE(valid_to, ?) WHERE id = ? AND invalidated_at IS NULL",
  ).run(nowMs, nowMs, edgeId);
  return info.changes > 0;
}

export function queryEdgesAt(subjectId: number, atMs: number, opts?: { includeInvalidated?: boolean }): EnrichedGraphEdge[] {
  if (!db) return [];
  const includeInv = opts?.includeInvalidated !== false;
  const sql = `
    SELECT e.*, s.canonical_name AS subj_name, s.kind AS subj_kind, o.canonical_name AS obj_name
    FROM edges e
    JOIN entities s ON s.id = e.subject_id
    LEFT JOIN entities o ON o.id = e.object_id
    WHERE e.subject_id = ?
      AND e.valid_from <= ?
      AND (e.valid_to IS NULL OR e.valid_to > ?)
      ${includeInv ? "" : "AND e.invalidated_at IS NULL"}
    ORDER BY e.valid_from DESC, e.id DESC
  `;
  const rows = db.prepare(sql).all(subjectId, atMs, atMs) as Record<string, unknown>[];
  return rows.map((r) => ({
    ...rowToEdge(r),
    subjectName: String(r.subj_name || ""),
    subjectKind: String(r.subj_kind || "topic") as EntityKind,
    objectName: String(r.obj_name || r.object_value || ""),
  }));
}

export function queryCurrentEdges(subjectId: number, nowMs = Date.now()): EnrichedGraphEdge[] {
  return queryEdgesAt(subjectId, nowMs, { includeInvalidated: false });
}

export function queryRelatedCurrentEdges(entityId: number, nowMs = Date.now(), limit = 16): EnrichedGraphEdge[] {
  if (!db) return [];
  const sql = `
    SELECT e.*, s.canonical_name AS subj_name, s.kind AS subj_kind, o.canonical_name AS obj_name
    FROM edges e
    JOIN entities s ON s.id = e.subject_id
    LEFT JOIN entities o ON o.id = e.object_id
    WHERE (e.subject_id = ? OR e.object_id = ?)
      AND e.invalidated_at IS NULL
      AND e.valid_from <= ?
      AND (e.valid_to IS NULL OR e.valid_to > ?)
    ORDER BY
      CASE WHEN e.subject_id = ? THEN 0 ELSE 1 END,
      e.confidence DESC,
      e.valid_from DESC,
      e.id DESC
    LIMIT ?
  `;
  const rows = db.prepare(sql).all(entityId, entityId, nowMs, nowMs, entityId, limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    ...rowToEdge(r),
    subjectName: String(r.subj_name || ""),
    subjectKind: String(r.subj_kind || "topic") as EntityKind,
    objectName: String(r.obj_name || r.object_value || ""),
  }));
}

function entityMatchesQuery(ent: GraphEntity, qLower: string): boolean {
  const names = [ent.canonicalName, ...ent.aliases].filter((n) => n.length >= 2);
  for (const name of names) {
    const low = name.toLowerCase();
    if (/^[a-z0-9_+-]+$/i.test(low)) {
      if (low.length < 2) continue;
      const escaped = low.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(qLower)) return true;
    } else if (qLower.includes(low)) {
      return true;
    }
  }
  return false;
}

export function findEntitiesInText(queryText: string, limit = 8): GraphEntity[] {
  if (!db || privacyOn()) return [];
  const qLower = String(queryText || "").trim().toLowerCase();
  if (!qLower) return [];
  const allEntities = (db.prepare("SELECT * FROM entities WHERE kind != 'owner' ORDER BY updated_at DESC LIMIT 500").all() as Record<string, unknown>[])
    .map(rowToEntity);
  const matched: GraphEntity[] = [];
  for (const ent of allEntities) {
    if (entityMatchesQuery(ent, qLower)) {
      matched.push(ent);
      if (matched.length >= limit) break;
    }
  }
  return matched;
}

export function ingestProfileFactToGraph(
  content: string,
  category = "",
  opts?: { sourceChannel?: string; nowMs?: number; evidenceRef?: string },
): AssertRelationResult[] {
  if (!db || privacyOn()) return [];
  const text = String(content || "").trim();
  if (!text || text.length < 3) return [];
  const now = opts?.nowMs ?? Date.now();
  const src = opts?.sourceChannel || "memory_fact";
  const ref = opts?.evidenceRef || text.slice(0, 80);
  const results: AssertRelationResult[] = [];
  const owner = { kind: "owner" as const, name: "主人" };

  const cleanVal = (raw: string) => raw.replace(/[，,。！!？?；;（(].*$/, "").trim().slice(0, 32);

  const patterns: Array<{ re: RegExp; predicate: string; objKind: EntityKind }> = [
    { re: /(?:目前|现在)?(?:住在|居住在|搬到了|搬去|现居)\s*([^\s，,。！!；;]{2,24})/, predicate: "lives_in", objKind: "place" },
    { re: /(?:目前|现在)?(?:在|入职|就职于)\s*([^\s，,。！!；;]{2,24})(?:工作|实习|上班)/, predicate: "works_at", objKind: "org" },
    { re: /(?:就读于|在)\s*([^\s，,。！!；;]{2,24})(?:上学|读书|念书)/, predicate: "studies_at", objKind: "org" },
    { re: /(?:专业是|学的是|主修)\s*([^\s，,。！!；;]{2,24})/, predicate: "major_in", objKind: "topic" },
    { re: /(?:对)([^\s，,。！!；;]{1,16})(?:过敏)/, predicate: "allergic_to", objKind: "item" },
    { re: /(?:不吃|忌口|讨厌吃?|不喜欢|避雷)\s*([^\s，,。！!；;]{2,18})/, predicate: "dislikes", objKind: "topic" },
    { re: /(?:很?喜欢|爱吃|爱喝|偏爱|常玩)\s*([^\s，,。！!；;]{2,18})/, predicate: "likes", objKind: "topic" },
  ];

  for (const p of patterns) {
    const m = p.re.exec(text);
    if (!m) continue;
    const val = cleanVal(m[1]);
    if (val.length < 2) continue;
    const res = assertRelation({
      subject: owner,
      predicate: p.predicate,
      object: { kind: p.objKind, name: val },
      sourceChannel: src,
      confidence: category === "雷区" ? 0.95 : 0.85,
      evidenceRef: ref,
      nowMs: now,
    });
    if (res) results.push(res);
  }
  return results;
}

export function ingestPersonRelationToGraph(input: {
  name: string;
  aliases?: readonly string[];
  relation?: string;
  nowMs?: number;
  sourceChannel?: string;
}): GraphEntity | null {
  if (!db || privacyOn()) return null;
  const now = input.nowMs ?? Date.now();
  const person = upsertEntity({
    kind: "person",
    name: input.name,
    aliases: input.aliases,
    nowMs: now,
  });
  if (person && input.relation?.trim()) {
    assertRelation({
      subject: { kind: "person", name: person.canonicalName },
      predicate: "relationship_to_owner",
      objectValue: input.relation.trim().slice(0, 40),
      sourceChannel: input.sourceChannel || "people_db",
      confidence: 0.92,
      nowMs: now,
    });
  }
  return person;
}

export function queryEntityGraphContext(
  queryText: string,
  nowMs = Date.now(),
  limit = 6,
): string {
  if (!db || privacyOn()) return "";
  const q = String(queryText || "").trim();
  if (!q) return "";
  const qLower = q.toLowerCase();

  const allEntities = (db.prepare("SELECT * FROM entities ORDER BY updated_at DESC LIMIT 500").all() as Record<string, unknown>[])
    .map(rowToEntity);

  const nonOwnerIds: number[] = [];
  let ownerId: number | null = null;
  for (const ent of allEntities) {
    if (ent.kind === "owner") {
      if (/住哪|搬|工作|实习|专业|过敏|忌口|喜欢|讨厌|避雷|关系|之前|原来|以前|课程|上什么课/.test(q)) {
        ownerId = ent.id;
      }
      continue;
    }
    if (entityMatchesQuery(ent, qLower)) {
      nonOwnerIds.push(ent.id);
    }
  }
  const orderedIds = [...nonOwnerIds, ...(ownerId != null ? [ownerId] : [])];
  if (!orderedIds.length) return "";

  const lines: string[] = [];
  const seenEdgeIds = new Set<number>();
  const thirtyDays = 30 * 86_400_000;
  for (const sid of orderedIds) {
    const related = sid === ownerId
      ? queryCurrentEdges(sid, nowMs)
      : queryRelatedCurrentEdges(sid, nowMs, 10);
    for (const edge of related) {
      if (seenEdgeIds.has(edge.id)) continue;
      if (sid !== ownerId && edge.subjectKind === "owner" && (edge.predicate === "takes_course" || edge.predicate === "interested_in_topic")) {
        continue;
      }
      seenEdgeIds.add(edge.id);
      const predLabel = PREDICATE_LABELS[edge.predicate] || edge.predicate;
      let histNote = "";
      if (EXCLUSIVE_PREDICATES.has(edge.predicate)) {
        const prev = db.prepare(
          "SELECT object_value, invalidated_at FROM edges WHERE superseded_by = ? LIMIT 1",
        ).get(edge.id) as { object_value?: string; invalidated_at?: number } | undefined;
        if (prev?.object_value && prev.invalidated_at && nowMs - prev.invalidated_at <= thirtyDays) {
          histNote = `（近期变更，此前为：${prev.object_value}）`;
        }
      }
      const subjLabel = edge.subjectKind === "owner" ? "你" : edge.subjectName;
      lines.push(`${subjLabel}${predLabel}${edge.objectName}${histNote}`);
      if (lines.length >= limit) break;
    }
    if (lines.length >= limit) break;
  }

  return lines.length ? `【实体图谱双时态事实】：${lines.join("；")}。` : "";
}

export function formatEntityDisambiguation(queryText: string, nowMs = Date.now(), limit = 5): string {
  if (!db || privacyOn()) return "";
  const hits = findEntitiesInText(queryText, 4);
  if (!hits.length) return "";
  const lines: string[] = [];
  const seen = new Set<number>();
  const HIGH_VALUE_PREDS = new Set([
    "taught_by", "current_course_room", "has_group_chat", "has_folder",
    "has_email", "assigned_part", "member_of", "relationship_to_owner", "works_on",
  ]);
  for (const ent of hits) {
    const edges = queryRelatedCurrentEdges(ent.id, nowMs, 10);
    for (const edge of edges) {
      if (seen.has(edge.id) || !HIGH_VALUE_PREDS.has(edge.predicate)) continue;
      seen.add(edge.id);
      const predLabel = PREDICATE_LABELS[edge.predicate] || edge.predicate;
      const subj = edge.subjectKind === "owner" ? "你" : edge.subjectName;
      lines.push(`${subj}${predLabel}「${edge.objectName}」`);
      if (lines.length >= limit) break;
    }
    if (lines.length >= limit) break;
  }
  return lines.length ? lines.join("；") : "";
}

export function getEntityGraphSnapshot(limit = 50): {
  ready: boolean;
  privacyMasked: boolean;
  entityCount: number;
  activeEdgeCount: number;
  historicalEdgeCount: number;
  entities: GraphEntity[];
  recentEdges: EnrichedGraphEdge[];
} {
  if (!db) {
    return { ready: false, privacyMasked: false, entityCount: 0, activeEdgeCount: 0, historicalEdgeCount: 0, entities: [], recentEdges: [] };
  }
  if (privacyOn()) {
    return { ready: true, privacyMasked: true, entityCount: 0, activeEdgeCount: 0, historicalEdgeCount: 0, entities: [], recentEdges: [] };
  }
  const entityCount = Number((db.prepare("SELECT COUNT(*) AS c FROM entities").get() as { c: number }).c || 0);
  const activeEdgeCount = Number((db.prepare("SELECT COUNT(*) AS c FROM edges WHERE invalidated_at IS NULL").get() as { c: number }).c || 0);
  const historicalEdgeCount = Number((db.prepare("SELECT COUNT(*) AS c FROM edges WHERE invalidated_at IS NOT NULL").get() as { c: number }).c || 0);
  const entities = (db.prepare("SELECT * FROM entities ORDER BY updated_at DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map(rowToEntity);
  const recentRows = db.prepare(`
    SELECT e.*, s.canonical_name AS subj_name, s.kind AS subj_kind, o.canonical_name AS obj_name
    FROM edges e
    JOIN entities s ON s.id = e.subject_id
    LEFT JOIN entities o ON o.id = e.object_id
    ORDER BY e.id DESC LIMIT ?
  `).all(limit) as Record<string, unknown>[];
  const recentEdges = recentRows.map((r) => ({
    ...rowToEdge(r),
    subjectName: String(r.subj_name || ""),
    subjectKind: String(r.subj_kind || "topic") as EntityKind,
    objectName: String(r.obj_name || r.object_value || ""),
  }));
  return {
    ready: true,
    privacyMasked: false,
    entityCount,
    activeEdgeCount,
    historicalEdgeCount,
    entities,
    recentEdges,
  };
}
