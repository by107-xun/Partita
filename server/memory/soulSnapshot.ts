import fs from "node:fs";
import type http from "node:http";
import type { PersonaCard } from "../../shared/protocol";
import { isLoopback } from "../access";
import { dataPath, resPath } from "../paths";
import { listFacts, listRules, type Fact } from "../memory";
import { listPersonaCards } from "../persona";

type RuleEntry = ReturnType<typeof listRules>[number];
import { getEntityGraphSnapshot } from "./entityGraph";
import { loadSleepReflection, runSleepReflectionNow, type EmotionalContinuitySnapshot } from "./sleepReflection";
import { getPetLifeSnapshot, type PetCollectible } from "../life/petLife";
import { listPeriodicReports } from "../reports/periodicReports";
import { relationshipLabel } from "../relationship";
import { appDayKey } from "../timezone";

const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/gi;
const KV_SECRET_RE = /((?:api[_-]?key|token|secret|password|passwd|auth[_-]?code)\s*[:=]\s*)([^\s,;'"`]{6,})/gi;

export function scrubSoulText(raw: string): string {
  return String(raw || "")
    .replace(SECRET_TOKEN_RE, "[REDACTED_CREDENTIAL]")
    .replace(KV_SECRET_RE, "$1[REDACTED]");
}

export interface SoulSnapshotV1 {
  schemaVersion: "partita-soul-v1";
  exportedAt: string;
  dayKey: string;
  persona: {
    activeCardName: string;
    soulCore: string;
    soulCustom: string;
    cards: Array<{ id: string; name: string; memoryScope?: string; summary: string }>;
  };
  relationship: {
    summary: string;
  };
  emotionalContinuity: EmotionalContinuitySnapshot | null;
  profileFacts: Array<{ category: string; content: string; updatedAt: string }>;
  longTermRules: Array<{ topic: string; content: string }>;
  entityGraph: {
    entityCount: number;
    edgeCount: number;
    entities: Array<{ name: string; kind: string; aliases: string[] }>;
    relations: Array<{ subject: string; predicate: string; object: string }>;
  };
  keepsakes: Array<{ name: string; from: string; note: string; at: number }>;
  recentDailyHighlights: Array<{ dayKey: string; title: string; summary: string; personaNote: string }>;
}

export interface SoulSnapshotDeps {
  now?: number;
  soulCore?: string;
  soulCustom?: string;
  personaCards?: PersonaCard[];
  activeCardId?: string;
  relationshipSummary?: string;
  emotionalContinuity?: EmotionalContinuitySnapshot | null;
  profileFacts?: Fact[];
  rules?: RuleEntry[];
  entityGraph?: Pick<ReturnType<typeof getEntityGraphSnapshot>, "entities" | "recentEdges">;
  keepsakes?: PetCollectible[];
  dailyReports?: ReturnType<typeof listPeriodicReports>;
}

function safeReadUtf8(file: string, maxChars = 12_000): string {
  try {
    if (!fs.existsSync(file)) return "";
    return fs.readFileSync(file, "utf8").slice(0, maxChars);
  } catch {
    return "";
  }
}

export function buildSoulSnapshot(deps: SoulSnapshotDeps = {}): SoulSnapshotV1 {
  const now = deps.now ?? Date.now();
  const soulCore = scrubSoulText(deps.soulCore ?? safeReadUtf8(resPath("persona", "soul-core.md")));
  const soulCustom = scrubSoulText(deps.soulCustom ?? safeReadUtf8(dataPath("persona", "soul.md")));
  const loadedCards = (() => {
    if (deps.personaCards) return { cards: deps.personaCards, activeId: deps.activeCardId ?? deps.personaCards[0]?.id ?? "default" };
    try { return listPersonaCards(); } catch { return { cards: [] as PersonaCard[], activeId: "default" }; }
  })();
  const cards = loadedCards.cards;
  const activeCard = cards.find((c) => c.id === loadedCards.activeId) ?? cards[0];

  const relSummary = scrubSoulText(
    deps.relationshipSummary ?? (() => { try { return relationshipLabel(); } catch { return ""; } })(),
  );
  const emotionalContinuity = deps.emotionalContinuity !== undefined
    ? deps.emotionalContinuity
    : (loadSleepReflection() ?? (() => { try { return runSleepReflectionNow(now); } catch { return null; } })());

  const facts = deps.profileFacts ?? (() => { try { return listFacts(); } catch { return []; } })();
  const rules = deps.rules ?? (() => { try { return listRules(); } catch { return []; } })();
  const graph = deps.entityGraph ?? (() => { try { return getEntityGraphSnapshot(60); } catch { return { entities: [], recentEdges: [] }; } })();
  const keepsakes = deps.keepsakes ?? (() => { try { return getPetLifeSnapshot(now).collectibles; } catch { return []; } })();
  const dailyReports = deps.dailyReports ?? (() => { try { return listPeriodicReports("daily", 7); } catch { return []; } })();

  const entityNameById = new Map<number, string>();
  for (const e of graph.entities) entityNameById.set(e.id, e.canonicalName);

  return {
    schemaVersion: "partita-soul-v1",
    exportedAt: new Date(now).toISOString(),
    dayKey: appDayKey(now),
    persona: {
      activeCardName: scrubSoulText(activeCard?.name || "Partita"),
      soulCore,
      soulCustom,
      cards: cards.map((c) => ({
        id: c.id,
        name: scrubSoulText(c.name),
        memoryScope: c.memoryScope,
        summary: scrubSoulText([c.personality, c.speakingStyle].filter(Boolean).join("｜").slice(0, 260)),
      })),
    },
    relationship: {
      summary: relSummary,
    },
    emotionalContinuity: emotionalContinuity
      ? {
          ...emotionalContinuity,
          continuitySummary: scrubSoulText(emotionalContinuity.continuitySummary),
          recurringStressors: emotionalContinuity.recurringStressors.map(scrubSoulText),
          warmMoments: emotionalContinuity.warmMoments.map(scrubSoulText),
          unspokenFollowUps: emotionalContinuity.unspokenFollowUps.map(scrubSoulText),
        }
      : null,
    profileFacts: facts.slice(0, 80).map((f) => ({
      category: scrubSoulText(f.category),
      content: scrubSoulText(f.content),
      updatedAt: String(f.updated_at || f.created_at || ""),
    })),
    longTermRules: rules
      .filter((r) => r.scope !== "short")
      .slice(0, 40)
      .map((r) => ({ topic: scrubSoulText(r.topic), content: scrubSoulText(r.content) })),
    entityGraph: {
      entityCount: graph.entities.length,
      edgeCount: graph.recentEdges.length,
      entities: graph.entities.slice(0, 60).map((e) => ({
        name: scrubSoulText(e.canonicalName),
        kind: e.kind,
        aliases: (e.aliases ?? []).map(scrubSoulText),
      })),
      relations: graph.recentEdges.slice(0, 80).map((ed) => ({
        subject: scrubSoulText(ed.subjectName || entityNameById.get(ed.subjectId) || `#${ed.subjectId}`),
        predicate: scrubSoulText(ed.predicate),
        object: scrubSoulText(ed.objectName || (ed.objectId !== null ? entityNameById.get(ed.objectId) : ed.objectValue) || ""),
      })),
    },
    keepsakes: keepsakes.slice(-30).map((k) => ({
      name: scrubSoulText(k.name),
      from: k.from,
      note: scrubSoulText(k.note),
      at: k.at,
    })),
    recentDailyHighlights: dailyReports.slice(0, 7).map((r) => ({
      dayKey: r.periodKey,
      title: scrubSoulText(r.title),
      summary: scrubSoulText((r.summaryText || "").slice(0, 180)),
      personaNote: scrubSoulText((r.personaNote || "").slice(0, 140)),
    })),
  };
}

export function renderSoulSnapshotMarkdown(snap: SoulSnapshotV1): string {
  const lines: string[] = [
    `# ${snap.persona.activeCardName} · 灵魂快照（Model-Agnostic Soul Snapshot）`,
    "",
    `- 协议版本：\`${snap.schemaVersion}\``,
    `- 导出时间：${snap.exportedAt}`,
    `- 关系状态：${snap.relationship.summary || "持续陪伴中"}`,
    "",
  ];
  if (snap.emotionalContinuity) {
    lines.push("## 近 7 天情感连续性", "", `- ${snap.emotionalContinuity.continuitySummary}`);
    if (snap.emotionalContinuity.warmMoments.length) {
      lines.push(`- 亮色瞬间：${snap.emotionalContinuity.warmMoments.join(" / ")}`);
    }
    lines.push("");
  }
  if (snap.profileFacts.length) {
    lines.push("## 长期了解与画像", "");
    for (const f of snap.profileFacts.slice(0, 30)) {
      lines.push(`- [${f.category}] ${f.content}`);
    }
    lines.push("");
  }
  if (snap.longTermRules.length) {
    lines.push("## 约定好的长期边界与规则", "");
    for (const r of snap.longTermRules) {
      lines.push(`- **${r.topic}**：${r.content}`);
    }
    lines.push("");
  }
  if (snap.entityGraph.relations.length) {
    lines.push("## 人物与事务关系图谱", "");
    for (const rel of snap.entityGraph.relations.slice(0, 40)) {
      lines.push(`- ${rel.subject} —(${rel.predicate})→ ${rel.object}`);
    }
    lines.push("");
  }
  if (snap.keepsakes.length) {
    lines.push("## 共同纪念物（Desk Keepsakes）", "");
    for (const k of snap.keepsakes) {
      lines.push(`- **${k.name}**：${k.note}`);
    }
    lines.push("");
  }
  if (snap.recentDailyHighlights.length) {
    lines.push("## 近期日报摘录", "");
    for (const d of snap.recentDailyHighlights) {
      lines.push(`- **${d.dayKey} ${d.title}**：${d.summary}${d.personaNote ? `（她记下：${d.personaNote}）` : ""}`);
    }
    lines.push("");
  }
  if (snap.persona.soulCustom) {
    lines.push("## 自定义灵魂笔记（soul.md）", "", snap.persona.soulCustom.slice(0, 4000), "");
  }
  return lines.join("\n");
}

const SOUL_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function sendJson(res: http.ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, { ...SOUL_CORS, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

export function handleSoulSnapshotHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const urlObj = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = urlObj.pathname;
  const isOurs = pathname === "/api/memory/soul-snapshot"
    || pathname === "/api/memory/sleep-reflection"
    || pathname === "/api/memory/sleep-reflection/run";
  if (!isOurs) return false;

  if (req.method === "OPTIONS") {
    res.writeHead(204, SOUL_CORS);
    res.end();
    return true;
  }
  if (!isLoopback(req.socket?.remoteAddress)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环访问记忆快照与夜间反思" });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/memory/soul-snapshot") {
    const snap = buildSoulSnapshot();
    const fmt = (urlObj.searchParams.get("format") || "json").toLowerCase();
    const download = urlObj.searchParams.get("download") === "1";
    if (fmt === "md" || fmt === "markdown") {
      const md = renderSoulSnapshotMarkdown(snap);
      res.writeHead(200, {
        ...SOUL_CORS,
        "Content-Type": "text/markdown; charset=utf-8",
        ...(download ? { "Content-Disposition": `attachment; filename="partita-soul-${snap.dayKey}.md"` } : {}),
      });
      res.end(md);
      return true;
    }
    res.writeHead(200, {
      ...SOUL_CORS,
      "Content-Type": "application/json; charset=utf-8",
      ...(download ? { "Content-Disposition": `attachment; filename="partita-soul-${snap.dayKey}.json"` } : {}),
    });
    res.end(JSON.stringify(snap, null, 2));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/memory/sleep-reflection") {
    const snap = loadSleepReflection();
    sendJson(res, 200, { ok: true, reflection: snap });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/memory/sleep-reflection/run") {
    const snap = runSleepReflectionNow();
    sendJson(res, 200, { ok: true, reflection: snap });
    return true;
  }

  return false;
}
