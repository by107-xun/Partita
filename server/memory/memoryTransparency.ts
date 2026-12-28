import type http from "node:http";
import { isLoopback } from "../access";
import { listEpisodes, listFacts, unpackEvidence, type Episode, type Fact } from "../memory";
import { evaluateFactFreshness, type FactFreshnessBand } from "../memoryDecay";
import { privacyOn } from "../privacy";
import {
  _setMemoryControlsFileForTest,
  getMemoryControl,
  loadMemoryControlStore,
  memoryControlMultiplier,
  setMemoryControl,
  type MemoryControlEntry,
  type MemoryControlKind,
  type MemoryControlMode,
} from "./memoryControls";

export {
  _setMemoryControlsFileForTest,
  getMemoryControl,
  memoryControlMultiplier,
  setMemoryControl,
  type MemoryControlEntry,
  type MemoryControlKind,
  type MemoryControlMode,
};

export interface TransparentFactView extends Fact {
  control: MemoryControlMode;
  controlNote: string;
  freshness: FactFreshnessBand;
  ageDays: number | null;
  weight: number;
  whyRemembered: string;
}

export interface TransparentEpisodeView extends Episode {
  control: MemoryControlMode;
  controlNote: string;
  weightMultiplier: number;
  basisLabel: string;
  evidenceItems: Array<{ k: string; w: string; at: number }>;
  whyRemembered: string;
}

const BASIS_LABEL: Record<string, string> = {
  tool: "本机工具/事实账本实证",
  said: "对话/见闻亲口提及",
  inner: "桌宠独处念头",
};

export function buildMemoryTransparencyView(opts?: {
  privacy?: boolean;
  nowMs?: number;
  facts?: readonly Fact[];
  episodes?: readonly Episode[];
  episodeLimit?: number;
}): {
  privacyMasked: boolean;
  pinnedCount: number;
  fadedCount: number;
  facts: TransparentFactView[];
  episodes: TransparentEpisodeView[];
} {
  const nowMs = opts?.nowMs ?? Date.now();
  if (opts?.privacy ?? privacyOn()) {
    return { privacyMasked: true, pinnedCount: 0, fadedCount: 0, facts: [], episodes: [] };
  }
  const st = loadMemoryControlStore();
  const rawFacts = opts?.facts ?? (() => { try { return listFacts(); } catch { return []; } })();
  const rawEpisodes = opts?.episodes ?? (() => { try { return listEpisodes(opts?.episodeLimit ?? 120); } catch { return []; } })();

  let pinnedCount = 0;
  let fadedCount = 0;

  const facts: TransparentFactView[] = rawFacts.map((f) => {
    const ctrl = st.facts[String(f.id)];
    const mode: MemoryControlMode = ctrl?.mode === "pinned" || ctrl?.mode === "faded" ? ctrl.mode : "normal";
    if (mode === "pinned") pinnedCount += 1;
    if (mode === "faded") fadedCount += 1;
    const fr = evaluateFactFreshness(f, nowMs);
    const effectiveBand: FactFreshnessBand = mode === "pinned" ? "permanent" : fr.band;
    const weight = mode === "pinned" ? 1.35 : mode === "faded" ? 0.3 : fr.weight;
    const whyRemembered =
      mode === "pinned"
        ? `已由你手动锁死为永久记忆（分类「${f.category}」）`
        : effectiveBand === "permanent"
          ? `核心稳定画像分类（「${f.category}」），默认长期保留`
          : fr.staleHint
            ? `自动抽取的阶段性信息（${fr.staleHint}）`
            : `自动抽取自日常互动（分类「${f.category}」，记录于 ${f.created_at.slice(0, 10)}）`;
    return {
      ...f,
      control: mode,
      controlNote: ctrl?.note ?? "",
      freshness: effectiveBand,
      ageDays: fr.ageDays,
      weight,
      whyRemembered,
    };
  });

  const episodes: TransparentEpisodeView[] = rawEpisodes.map((e) => {
    const ctrl = st.episodes[String(e.id)];
    const mode: MemoryControlMode = ctrl?.mode === "pinned" || ctrl?.mode === "faded" ? ctrl.mode : "normal";
    if (mode === "pinned") pinnedCount += 1;
    if (mode === "faded") fadedCount += 1;
    const evidenceItems = unpackEvidence(e.evidence || "");
    const basisLabel = BASIS_LABEL[e.basis] ?? "日常对话记录";
    const whyRemembered = `${e.kind || "互动"} · ${basisLabel} · 重要度 ${e.importance}/5${evidenceItems.length ? ` · 附 ${evidenceItems.length} 条事实凭证` : ""}`;
    return {
      ...e,
      control: mode,
      controlNote: ctrl?.note ?? "",
      weightMultiplier: mode === "pinned" ? 1.35 : mode === "faded" ? 0.3 : 1,
      basisLabel,
      evidenceItems,
      whyRemembered,
    };
  });

  return { privacyMasked: false, pinnedCount, fadedCount, facts, episodes };
}

export async function handleMemoryTransparencyHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const pathname = (req.url || "").split("?")[0];
  if (pathname !== "/api/memory/transparency" && pathname !== "/api/memory/control") return false;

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
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环操作记忆透明控制" }));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/memory/transparency") {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, ...buildMemoryTransparencyView() }));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/memory/control") {
    let raw = "";
    for await (const chunk of req) {
      raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (raw.length > 8192) break;
    }
    try {
      const b = JSON.parse(raw || "{}") as { kind?: unknown; id?: unknown; mode?: unknown; note?: unknown };
      const kind: MemoryControlKind = b.kind === "episode" ? "episode" : "fact";
      const id = Number(b.id);
      const mode: MemoryControlMode = b.mode === "pinned" || b.mode === "faded" ? b.mode : "normal";
      if (!Number.isInteger(id) || id <= 0) {
        res.writeHead(400, cors);
        res.end(JSON.stringify({ ok: false, error: "无效记忆编号" }));
        return true;
      }
      const entry = setMemoryControl(kind, id, mode, typeof b.note === "string" ? b.note : "");
      res.writeHead(200, cors);
      res.end(JSON.stringify({ ok: true, kind, id, entry, ...buildMemoryTransparencyView() }));
    } catch (err) {
      res.writeHead(400, cors);
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  return false;
}
