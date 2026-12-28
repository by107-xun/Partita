import path from "node:path";
import { fileIndexDb } from "../fileIndex";
import { ledgerFromTodo, slotDisplayLabel } from "../goals/taskDivision";
import { mailConfigView } from "../mail/qqMail";
import { listFacts } from "../memory";
import { observedDb } from "../observed/store";
import { peopleDb, peopleIdentityClusters } from "../people";
import { privacyOn } from "../privacy";
import { ranaKnowledgeStats } from "../ranaKnowledge";
import type { TimetableEntry } from "../schedule/logic";
import { timetable } from "../schedule/store";
import { openTodos, type TodoRow } from "../todos";
import {
  assertRelation,
  entityGraphReady,
  ingestPersonRelationToGraph,
  ingestProfileFactToGraph,
  upsertEntity,
} from "./entityGraph";

export interface EntityHydrationReport {
  factsProcessed: number;
  peopleSynced: number;
  coursesSynced: number;
  courseGroupLinks: number;
  courseFolderLinks: number;
  emailLinks: number;
  ranaTopicLinks: number;
  divisionLinks: number;
}

export interface EntityHydrationDeps {
  nowMs?: number;
  facts?: readonly { category: string; content: string }[];
  peopleClusters?: readonly { label: string; aliases: string[] }[];
  personTags?: readonly { label: string; tag: string }[];
  personCircles?: readonly { label: string; groupName: string; size: number }[];
  groupNames?: readonly string[];
  timetableEntries?: readonly TimetableEntry[];
  folders?: readonly { path: string; root: string }[];
  mailSenders?: readonly string[];
  ranaTopics?: readonly { topic: string; count: number }[];
  todos?: readonly Pick<TodoRow, "what" | "originNote">[];
}

const BOT_MAIL_RE =
  /noreply|no-reply|donotreply|do-not-reply|notification|newsletter|mailer|daemon|postmaster|support@|service@|notice@|system@|alert@|billing@|receipt@|info@|team@|hello@|news@|marketing@|epicgames|steampowered|nvidia|microsoft|apple\.com|google\.com|github\.com|openai\.com|anthropic\.com/i;

const NOISE_FOLDER_RE =
  /(?:^|[\\/])(?:\.git|node_modules|appdata|program files|windows|temp|tmp|cache|\.vscode|\.idea|dist|build|__pycache__)(?:[\\/]|$)/i;

const GENERIC_COURSE_STEM_RE = /^(?:大学|专业|学院|管理|研究|技术|基础|原理|课程|实验|实践|实训|专题|设计|分析|综合|现代|高级|应用|工程|科学|医学|药学|临床|社会|信息|系统|方法|理论|概论|导论)$/;

export function courseShortAliases(courseName: string): string[] {
  const clean = String(courseName || "").trim();
  if (!clean) return [];
  const out = new Set<string>();
  const add = (s: string) => {
    const t = s.trim();
    if (t.length >= 2 && t !== clean && !GENERIC_COURSE_STEM_RE.test(t)) out.add(t);
  };
  const noParen = clean.replace(/[（(][^）)]{1,20}[）)]/g, "").trim();
  add(noParen);
  const noSuffix = noParen
    .replace(/(?:课程|导论|概论|基础|原理|实验|实训|研讨|讨论班|专题|实践|设计|分析|与决策|与应用|与方法|与实践|与管理|听说|写作|阅读|[ⅠⅡⅢⅣⅤ1-4A-D]+)$/g, "")
    .trim();
  add(noSuffix);
  if (noSuffix.length >= 8) {
    add(noSuffix.slice(0, 4));
    add(noSuffix.slice(-4));
  }
  for (const part of noParen.split(/[与和及·\-—/／]+/)) {
    if (part.trim().length >= 3) add(part.trim());
  }
  return [...out];
}

export function parseHumanMailSender(rawFrom: string): { name: string; email: string } | null {
  const s = String(rawFrom || "").trim();
  if (!s || BOT_MAIL_RE.test(s)) return null;
  const angle = /^(.*?)<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]{2,})>/.exec(s);
  if (!angle) return null;
  const email = angle[2].trim().toLowerCase();
  if (BOT_MAIL_RE.test(email)) return null;
  const rawName = angle[1].replace(/^["'\s]+|["'\s]+$/g, "").trim();
  if (!rawName || rawName.length < 2 || rawName.length > 24) return null;
  if (/通知|官方|客服|团队|中心|系统|平台|商城|助手|服务|提醒|订阅|newsletter|team|official|support|store/i.test(rawName)) {
    return null;
  }
  return { name: rawName, email };
}

function loadPeopleExtraFromDb(): {
  tags: Array<{ label: string; tag: string }>;
  circles: Array<{ label: string; groupName: string; size: number }>;
  groups: string[];
} {
  const d = peopleDb();
  if (!d) return { tags: [], circles: [], groups: [] };
  try {
    const tags = d.prepare(`
      SELECT p.label AS label, t.tag AS tag
      FROM person_tags t
      JOIN people p ON p.id = t.person_id
      WHERE t.confirmed = 1 AND p.status != 'ignored'
    `).all() as Array<{ label: string; tag: string }>;
    const circles = d.prepare(`
      SELECT p.label AS label, c.name AS groupName, c.size AS size
      FROM person_circles c
      JOIN people p ON p.id = c.person_id
      WHERE p.status != 'ignored' AND c.size <= 80
      ORDER BY c.size ASC
      LIMIT 600
    `).all() as Array<{ label: string; groupName: string; size: number }>;
    const groups = (d.prepare("SELECT name FROM chat_groups ORDER BY last_seen DESC LIMIT 400").all() as Array<{ name: string }>)
      .map((r) => r.name)
      .filter(Boolean);
    return { tags, circles, groups };
  } catch {
    return { tags: [], circles: [], groups: [] };
  }
}

function loadObservedGroupNamesFromDb(): string[] {
  const d = observedDb();
  if (!d) return [];
  try {
    const rows = d.prepare(`
      SELECT DISTINCT source_label AS name FROM observed_index
      WHERE channel = 'chat' AND source_label <> '' AND (doing LIKE '微信群聊%' OR doing LIKE '%群%')
      LIMIT 300
    `).all() as Array<{ name: string }>;
    return rows.map((r) => String(r.name || "").trim()).filter((n) => n.length >= 2);
  } catch {
    return [];
  }
}

function findCourseFoldersFromDb(keys: readonly string[]): Array<{ path: string; root: string }> {
  const d = fileIndexDb();
  if (!d || !keys.length) return [];
  const seen = new Set<string>();
  const out: Array<{ path: string; root: string }> = [];
  try {
    const stmt = d.prepare(`
      SELECT path, root FROM folders
      WHERE root != '干活时改过' AND lower(path) LIKE ?
      ORDER BY length(path) ASC
      LIMIT 30
    `);
    for (const k of keys) {
      const clean = k.replace(/[%_]/g, "").trim().toLowerCase();
      if (clean.length < 3) continue;
      const rows = stmt.all(`%${clean}%`) as Array<{ path: string; root: string }>;
      for (const r of rows) {
        if (!r?.path || seen.has(r.path) || NOISE_FOLDER_RE.test(r.path)) continue;
        seen.add(r.path);
        out.push(r);
      }
    }
  } catch {  }
  return out;
}

export function hydrateEntityGraph(deps: EntityHydrationDeps = {}): EntityHydrationReport {
  const empty: EntityHydrationReport = {
    factsProcessed: 0,
    peopleSynced: 0,
    coursesSynced: 0,
    courseGroupLinks: 0,
    courseFolderLinks: 0,
    emailLinks: 0,
    ranaTopicLinks: 0,
    divisionLinks: 0,
  };
  if (privacyOn() || !entityGraphReady()) return empty;
  const now = deps.nowMs ?? Date.now();
  const report: EntityHydrationReport = { ...empty };

  try {
    const facts = deps.facts ?? listFacts();
    for (const f of facts) {
      if (!f?.content) continue;
      ingestProfileFactToGraph(f.content, f.category || "", { sourceChannel: "memory_backfill", nowMs: now });
      report.factsProcessed += 1;
    }
  } catch {  }

  const knownPeopleNames = new Map<string, string>();
  let allGroupNames = new Set<string>(deps.groupNames ?? []);
  if (!deps.groupNames) {
    for (const g of loadObservedGroupNamesFromDb()) allGroupNames.add(g);
  }
  try {
    const clusters = deps.peopleClusters ?? peopleIdentityClusters();
    const extra = deps.personTags || deps.personCircles || deps.groupNames
      ? { tags: deps.personTags ?? [], circles: deps.personCircles ?? [], groups: [...allGroupNames] }
      : loadPeopleExtraFromDb();
    for (const g of extra.groups) allGroupNames.add(g);

    const tagMap = new Map<string, string[]>();
    for (const t of extra.tags) {
      if (!t.label || !t.tag) continue;
      const arr = tagMap.get(t.label) ?? [];
      if (!arr.includes(t.tag)) arr.push(t.tag);
      tagMap.set(t.label, arr);
    }

    for (const c of clusters) {
      const label = String(c.label || "").trim();
      if (!label || label.length < 2 || /^(?:我|主人|自己|未知|陌生人)$/.test(label)) continue;
      const tags = tagMap.get(label) ?? [];
      const ent = ingestPersonRelationToGraph({
        name: label,
        aliases: c.aliases,
        relation: tags.length ? tags.slice(0, 2).join(" / ") : undefined,
        sourceChannel: "people_backfill",
        nowMs: now,
      });
      if (ent) {
        report.peopleSynced += 1;
        knownPeopleNames.set(label.toLowerCase(), ent.canonicalName);
        for (const a of c.aliases) {
          if (a && a.length >= 2) knownPeopleNames.set(a.toLowerCase(), ent.canonicalName);
        }
      }
    }

    const perPersonGroupCount = new Map<string, number>();
    for (const row of extra.circles) {
      const label = String(row.label || "").trim();
      const gname = String(row.groupName || "").trim();
      if (!label || !gname || gname.length < 2 || row.size > 80) continue;
      allGroupNames.add(gname);
      const cnt = perPersonGroupCount.get(label) ?? 0;
      if (cnt >= 4) continue;
      perPersonGroupCount.set(label, cnt + 1);
      assertRelation({
        subject: { kind: "person", name: label },
        predicate: "member_of",
        object: { kind: "org", name: gname },
        sourceChannel: "people_circles",
        confidence: row.size <= 15 ? 0.92 : 0.82,
        nowMs: now,
      });
    }
  } catch {  }

  const courseEntriesMap = new Map<string, { name: string; aliases: string[]; teacher: string; place: string }>();
  try {
    const entries = deps.timetableEntries ?? timetable();
    for (const e of entries) {
      const cname = String(e.course || "").trim();
      if (!cname || cname.length < 2) continue;
      const aliases = courseShortAliases(cname);
      const prev = courseEntriesMap.get(cname);
      courseEntriesMap.set(cname, {
        name: cname,
        aliases: [...new Set([...(prev?.aliases ?? []), ...aliases])],
        teacher: e.teacher?.trim() || prev?.teacher || "",
        place: e.place?.trim() || prev?.place || "",
      });
    }

    for (const c of courseEntriesMap.values()) {
      const courseEnt = upsertEntity({ kind: "course", name: c.name, aliases: c.aliases, nowMs: now });
      if (!courseEnt) continue;
      report.coursesSynced += 1;
      assertRelation({
        subject: { kind: "owner", name: "主人" },
        predicate: "takes_course",
        object: { kind: "course", name: courseEnt.canonicalName, aliases: c.aliases },
        sourceChannel: "timetable",
        confidence: 0.95,
        nowMs: now,
      });
      if (c.place) {
        assertRelation({
          subject: { kind: "course", name: courseEnt.canonicalName },
          predicate: "current_course_room",
          object: { kind: "place", name: c.place },
          sourceChannel: "timetable",
          confidence: 0.92,
          nowMs: now,
        });
      }
      if (c.teacher) {
        assertRelation({
          subject: { kind: "course", name: courseEnt.canonicalName },
          predicate: "taught_by",
          object: { kind: "person", name: c.teacher },
          sourceChannel: "timetable",
          confidence: 0.94,
          nowMs: now,
        });
      }
    }
  } catch {  }

  if (courseEntriesMap.size && allGroupNames.size) {
    const groups = [...allGroupNames];
    const COURSE_GROUP_CUE_RE = /群|课|班|作业|汇报|组|教学|实验|讨论|学习|研|专/;
    for (const c of courseEntriesMap.values()) {
      const keys = [c.name, ...c.aliases]
        .filter((k) => k.length >= 2 && !GENERIC_COURSE_STEM_RE.test(k))
        .map((k) => k.toLowerCase());
      const teacherLow = c.teacher && c.teacher.length >= 2 ? c.teacher.toLowerCase() : "";
      if (!keys.length && !teacherLow) continue;
      let linked = 0;
      for (const g of groups) {
        const gLow = g.toLowerCase();
        const hitByCourse = keys.some((k) => (k.length >= 3 ? gLow.includes(k) : gLow.includes(k) && COURSE_GROUP_CUE_RE.test(g)));
        const hitByTeacher = Boolean(teacherLow && gLow.includes(teacherLow) && COURSE_GROUP_CUE_RE.test(g));
        if (hitByCourse || hitByTeacher) {
          const r = assertRelation({
            subject: { kind: "course", name: c.name },
            predicate: "has_group_chat",
            object: { kind: "org", name: g },
            sourceChannel: "cross_course_group",
            confidence: hitByCourse ? 0.9 : 0.84,
            nowMs: now,
          });
          if (r) {
            report.courseGroupLinks += 1;
            linked += 1;
            if (linked >= 2) break;
          }
        }
      }
    }
  }

  try {
    if (courseEntriesMap.size) {
      const injectedFolders = deps.folders
        ? deps.folders.filter((f) => f?.path && !NOISE_FOLDER_RE.test(f.path))
        : null;
      for (const c of courseEntriesMap.values()) {
        const keys = [c.name, ...c.aliases]
          .filter((k) => k.length >= 3 && !GENERIC_COURSE_STEM_RE.test(k))
          .map((k) => k.toLowerCase());
        if (!keys.length) continue;
        const pool = injectedFolders ?? findCourseFoldersFromDb(keys);
        const matches = pool
          .filter((f) => {
            const base = path.basename(f.path).toLowerCase();
            return keys.some((k) => base.includes(k));
          })
          .sort((a, b) => a.path.length - b.path.length);
        if (matches.length) {
          const r = assertRelation({
            subject: { kind: "course", name: c.name },
            predicate: "has_folder",
            objectValue: matches[0].path,
            sourceChannel: "files_index",
            confidence: 0.88,
            nowMs: now,
          });
          if (r) report.courseFolderLinks += 1;
        }
      }
    }
  } catch {  }

  try {
    const senders = deps.mailSenders ?? mailConfigView().inbox.map((m) => m.from);
    for (const raw of senders) {
      const parsed = parseHumanMailSender(raw);
      if (!parsed) continue;
      const canonical = knownPeopleNames.get(parsed.name.toLowerCase()) ?? parsed.name;
      const r = assertRelation({
        subject: { kind: "person", name: canonical },
        predicate: "has_email",
        objectValue: parsed.email,
        sourceChannel: "mail_inbox",
        confidence: 0.9,
        nowMs: now,
      });
      if (r) report.emailLinks += 1;
    }
  } catch {  }

  try {
    const topics = deps.ranaTopics ?? ranaKnowledgeStats().topTopics;
    for (const t of topics.filter((x) => x.count >= 2).slice(0, 8)) {
      const r = assertRelation({
        subject: { kind: "owner", name: "主人" },
        predicate: "interested_in_topic",
        object: { kind: "topic", name: t.topic },
        sourceChannel: "rana_knowledge",
        confidence: Math.min(0.95, 0.75 + t.count * 0.02),
        nowMs: now,
      });
      if (r) report.ranaTopicLinks += 1;
    }
  } catch {  }

  try {
    if (courseEntriesMap.size) {
      const todos = deps.todos ?? openTodos(80);
      for (const td of todos) {
        const text = `${td.what || ""} ${td.originNote || ""}`;
        const ledger = ledgerFromTodo(td.what || "", td.originNote || "");
        if (!ledger.ownerSlots.size) continue;
        const low = text.toLowerCase();
        for (const c of courseEntriesMap.values()) {
          const keys = [c.name, ...c.aliases].filter((k) => k.length >= 2).map((k) => k.toLowerCase());
          if (!keys.some((k) => low.includes(k))) continue;
          for (const slot of ledger.ownerSlots) {
            const r = assertRelation({
              subject: { kind: "course", name: c.name },
              predicate: "assigned_part",
              objectValue: slotDisplayLabel(slot),
              sourceChannel: "todo_division",
              confidence: 0.88,
              nowMs: now,
            });
            if (r) report.divisionLinks += 1;
          }
        }
      }
    }
  } catch {  }

  return report;
}

export function startEntityGraphHydrator(): () => void {
  const runOnce = () => {
    try {
      const r = hydrateEntityGraph();
      const total = r.peopleSynced + r.coursesSynced + r.courseGroupLinks + r.courseFolderLinks + r.emailLinks + r.ranaTopicLinks;
      if (total > 0) {
        console.log(
          `[实体图谱] 跨源自动反哺完成：人物 ${r.peopleSynced}｜课程 ${r.coursesSynced}｜课↔群 ${r.courseGroupLinks}｜课↔目录 ${r.courseFolderLinks}｜邮箱 ${r.emailLinks}｜Rana主题 ${r.ranaTopicLinks}｜分工 ${r.divisionLinks}`,
        );
      }
    } catch {  }
  };
  const first = setTimeout(runOnce, 22_000);
  const timer = setInterval(runOnce, 30 * 60_000);
  first.unref?.();
  timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
