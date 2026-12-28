import type http from "node:http";
import { getEnergy } from "../energy";
import { getMood } from "../mood";
import { needNow } from "../drive/socialNeed";
import { getPetLifeSnapshot } from "../life/petLife";
import {
  getRelationshipSnapshot,
  recordOwnerOverride,
  recordReturnAfterOverride,
} from "../relationship";
import { privacyOn } from "../privacy";
import {
  clearDeferredExpressions,
  consumeDeferredExpression,
  enqueueDeferredExpression,
  formatDeferredPromptCue,
  listDeferredExpressions,
  type DeferredExpression,
} from "./expressionQueue";
import { listSoulHistory } from "./soulHistory";

export type OutputChannelKind = "agent_system" | "character_soul";

const AGENT_SYSTEM_SOURCES = new Set([
  "todo_discharge",
  "todo_reminder",
  "smarthome_automation",
  "supervised_executor",
  "exec_approval",
  "backup",
  "health_alert",
  "calendar_sync",
  "file_index",
]);

export function classifyOutputChannel(source: string): OutputChannelKind {
  const s = (source || "").trim().toLowerCase();
  if (AGENT_SYSTEM_SOURCES.has(s) || /^(agent|system|todo|smarthome|exec|cron)_/.test(s)) {
    return "agent_system";
  }
  return "character_soul";
}

export function detectOwnerBoundaryOverride(text: string): string | null {
  const t = (text || "").trim();
  if (!t || t.length > 60) return null;
  if (/(别吵|先闭嘴|安静点|别说话|别打扰|不要说话|别出声|先别唠)/.test(t)) return "当下需要安静免打扰";
  if (/(别再?提醒|不要再?提醒|别管这个|不用你管|不用管了|停掉这个)/.test(t)) return "拒绝某项主动提醒";
  if (/(按我说的做|别劝我|直接执行|听我的|强制|照做就行)/.test(t)) return "主人明确拍板覆盖建议";
  return null;
}

export function noteCharacterChatTurn(ownerText: string, now = Date.now()): {
  overrideDetected: string | null;
  safetyRecovered: boolean;
} {
  const ov = detectOwnerBoundaryOverride(ownerText);
  if (ov) {
    recordOwnerOverride(ov, now);
    return { overrideDetected: ov, safetyRecovered: false };
  }
  const safetyRecovered = recordReturnAfterOverride(now);
  return { overrideDetected: null, safetyRecovered };
}

export function noteAgentOutcomeForCharacter(summary: string, now = Date.now()): DeferredExpression | null {
  const clean = (summary || "").replace(/\s+/g, " ").trim().slice(0, 90);
  if (!clean) return null;
  return enqueueDeferredExpression({
    kind: "agent_observe",
    text: clean,
    emotion: "happy",
    suppressedBy: "系统静默办妥",
    degradedTo: "motion_only",
    ttlMs: 3 * 3600_000,
    now,
  });
}

export function consumeCharacterDeferredCue(now = Date.now()): string | null {
  const item = consumeDeferredExpression({ now, minAgeMs: 20_000 });
  if (!item) return null;
  return formatDeferredPromptCue(item, now);
}

export function getCharacterCoreSnapshot(now = Date.now()) {
  const energy = (() => { try { return getEnergy(); } catch { return 0.65; } })();
  const mood = (() => { try { return getMood(); } catch { return { valence: 0.1, arousal: 0.3 }; } })();
  const socialConnection = (() => { try { return needNow(now); } catch { return 0.3; } })();
  const life = getPetLifeSnapshot(now);
  const rel = getRelationshipSnapshot();
  const queue = listDeferredExpressions(now);
  const soulHistory = listSoulHistory(12);

  const unifiedNeeds = {
    connection: Number(Math.max(0, Math.min(1, socialConnection)).toFixed(3)),
    rest: Number(Math.max(0, Math.min(1, 1 - energy)).toFixed(3)),
    curiosity: life.needs.curiosity,
    expression: Number(Math.min(1, Math.max(life.needs.expression, queue.length * 0.22)).toFixed(3)),
  };

  return {
    ok: true,
    privacy: privacyOn(),
    unifiedNeeds,
    mood,
    energy: Number(energy.toFixed(3)),
    relationship: rel,
    decision: life.decision,
    currentLife: life.current,
    expressionQueue: queue,
    soulHistory,
    channelPolicy: {
      agentSystem: "待办销账、家居自动化、帮办卡片、多端审批走极简结构化事务通道，不套人设卖萌",
      characterSoul: "对话陪伴、重逢分享、Expression Queue 延迟释放与旁观 Agent 成果走完整角色通道",
    },
  };
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

export function handleCharacterHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const u = new URL(req.url ?? "/", "http://127.0.0.1");
  const p = u.pathname;
  if (!p.startsWith("/api/character/")) return false;
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return true;
  }
  if (req.method === "GET" && p === "/api/character/state") {
    sendJson(res, 200, getCharacterCoreSnapshot());
    return true;
  }
  if (req.method === "GET" && p === "/api/character/soul-history") {
    const limit = Math.max(1, Math.min(50, Number(u.searchParams.get("limit")) || 20));
    sendJson(res, 200, { ok: true, entries: listSoulHistory(limit) });
    return true;
  }
  if (req.method === "POST" && p === "/api/character/expression-queue/clear") {
    const cleared = clearDeferredExpressions();
    sendJson(res, 200, { ok: true, cleared, expressionQueue: listDeferredExpressions() });
    return true;
  }
  return false;
}
