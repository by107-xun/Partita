import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { isLoopback } from "../access";
import { questPanel } from "../appTasks/quests";
import { autoAdvanceStatusView } from "../goals/todoAutoAdvance";
import { dataPath } from "../paths";
import { pushPhoneNotice } from "../phone/notice";
import { writeFileAtomic } from "../system/atomicWrite";
import { privacyOn } from "../privacy";
import { appMdHm } from "../timezone";
import { listSupervisedRuns, type SupervisedRun } from "../work/supervisedExecutor";

export interface ContinuityRevisionNote {
  id: string;
  fromDevice: "phone" | "watch" | "pc";
  instruction: string;
  atMs: number;
  atLabel: string;
  applied: boolean;
}

export interface WorkContinuityCard {
  id: string;
  source: "supervised_run" | "quest" | "auto_advance" | "manual";
  title: string;
  stageLabel: string;
  draftSnippet: string;
  workspace: string;
  todoId?: number;
  status: "active" | "awaiting_approval" | "revised" | "resolved";
  notes: ContinuityRevisionNote[];
  createdAt: number;
  updatedAt: number;
}

interface ContinuityStoreFile {
  version: 1;
  cards: WorkContinuityCard[];
}

const MOBILE_REVISION_RE =
  /^(?:继续改稿|改稿|批注|续做|修改草稿|帮我改一下草稿|把刚才(?:那个)?(?:草稿|文档|方案|汇报))[\s：:，,]*(.+)$/;

let fileOverride: string | null = null;
let cache: ContinuityStoreFile | null = null;

export function _setContinuityFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("work-continuity.json");
}

function loadStore(): ContinuityStoreFile {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<ContinuityStoreFile>;
    cache = {
      version: 1,
      cards: Array.isArray(raw?.cards) ? raw.cards : [],
    };
  } catch {
    cache = { version: 1, cards: [] };
  }
  return cache;
}

function saveStore(st: ContinuityStoreFile): void {
  cache = st;
  try {
    writeFileAtomic(storePath(), JSON.stringify(st, null, 2));
  } catch {  }
}

export function parseMobileRevisionCommand(text: string): { instruction: string } | null {
  const s = String(text || "").trim();
  if (!s) return null;
  const m = MOBILE_REVISION_RE.exec(s);
  if (!m || !m[1]?.trim()) return null;
  return { instruction: m[1].trim().slice(0, 300) };
}

export function registerContinuityCard(input: {
  id?: string;
  source?: WorkContinuityCard["source"];
  title: string;
  stageLabel?: string;
  draftSnippet?: string;
  workspace?: string;
  todoId?: number;
  status?: WorkContinuityCard["status"];
  nowMs?: number;
}): WorkContinuityCard {
  const nowMs = input.nowMs ?? Date.now();
  const st = loadStore();
  const id = input.id || `cont_${crypto.randomBytes(4).toString("hex")}`;
  const existing = st.cards.find((c) => c.id === id);
  if (existing) {
    existing.title = input.title || existing.title;
    if (input.stageLabel !== undefined) existing.stageLabel = input.stageLabel;
    if (input.draftSnippet !== undefined) existing.draftSnippet = input.draftSnippet.slice(0, 400);
    if (input.workspace !== undefined) existing.workspace = input.workspace;
    if (input.status !== undefined) existing.status = input.status;
    existing.updatedAt = nowMs;
    saveStore(st);
    return existing;
  }
  const card: WorkContinuityCard = {
    id,
    source: input.source ?? "manual",
    title: input.title.trim().slice(0, 120),
    stageLabel: input.stageLabel?.trim() || "待继续完善",
    draftSnippet: (input.draftSnippet || "").trim().slice(0, 400),
    workspace: (input.workspace || "").trim(),
    ...(input.todoId ? { todoId: input.todoId } : {}),
    status: input.status ?? "active",
    notes: [],
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  st.cards.unshift(card);
  if (st.cards.length > 40) st.cards.length = 40;
  saveStore(st);
  return card;
}

export function listContinuityCards(opts?: {
  privacy?: boolean;
  includeResolved?: boolean;
  supervisedRuns?: readonly SupervisedRun[];
}): WorkContinuityCard[] {
  if (opts?.privacy ?? privacyOn()) return [];
  const st = loadStore();
  const runs = opts?.supervisedRuns ?? (() => { try { return listSupervisedRuns(12); } catch { return []; } })();
  const byId = new Map<string, WorkContinuityCard>();
  for (const c of st.cards) {
    if (!opts?.includeResolved && c.status === "resolved") continue;
    byId.set(c.id, { ...c, notes: [...c.notes] });
  }
  for (const r of runs) {
    if (r.status !== "running" && r.status !== "awaiting_approval") continue;
    const cid = `run:${r.id}`;
    const prev = byId.get(cid);
    const snippet = r.steps.find((s) => s.preview)?.preview || r.pageTitle || "";
    byId.set(cid, {
      id: cid,
      source: "supervised_run",
      title: r.goal,
      stageLabel: r.status === "awaiting_approval" ? "初稿已就绪 · 等你批复或批注" : "电脑帮办推进中",
      draftSnippet: String(snippet).slice(0, 320),
      workspace: r.draftPath ? path.dirname(r.draftPath) : (prev?.workspace ?? ""),
      ...(r.todoId ? { todoId: r.todoId } : {}),
      status: r.status === "awaiting_approval" ? "awaiting_approval" : "active",
      notes: prev?.notes ?? [],
      createdAt: r.createdAt,
      updatedAt: Math.max(r.updatedAt, prev?.updatedAt ?? 0),
    });
  }
  if (opts?.supervisedRuns === undefined) {
    try {
      const qp = questPanel();
      for (const q of qp?.jobs ?? []) {
        if (q.stage === "closed") continue;
        const cid = `quest:${q.id}`;
        const prev = byId.get(cid);
        if (prev?.status === "resolved" && !opts?.includeResolved) continue;
        const stageText = q.stage === "wait"
          ? "等待补料 / 确认后继续"
          : q.stage === "deliver"
            ? "成品已就绪 · 待验收或批注"
            : "后台任务推进中";
        byId.set(cid, {
          id: cid,
          source: "quest",
          title: q.title,
          stageLabel: prev?.notes.length ? prev.stageLabel : stageText,
          draftSnippet: String(q.artifact || q.reason || "").slice(0, 320),
          workspace: q.folder || prev?.workspace || "",
          status: prev?.status === "revised" ? "revised" : (q.stage === "deliver" ? "awaiting_approval" : "active"),
          notes: prev?.notes ?? [],
          createdAt: prev?.createdAt ?? Date.now(),
          updatedAt: prev?.updatedAt ?? Date.now(),
        });
      }
    } catch {  }
    try {
      const now = Date.now();
      const adv = autoAdvanceStatusView(now);
      for (const r of adv.recent) {
        if (!r.folder || now - r.at > 72 * 3_600_000) continue;
        const cid = `adv:${r.id}`;
        const prev = byId.get(cid);
        if (prev?.status === "resolved" && !opts?.includeResolved) continue;
        byId.set(cid, {
          id: cid,
          source: "auto_advance",
          title: r.what,
          stageLabel: prev?.notes.length ? prev.stageLabel : "筹备文件夹已就绪 · 可直接批注续做",
          draftSnippet: String(r.summary || "").slice(0, 320),
          workspace: r.folder,
          todoId: r.todoId,
          status: prev?.status === "revised" ? "revised" : "awaiting_approval",
          notes: prev?.notes ?? [],
          createdAt: r.at,
          updatedAt: Math.max(r.at, prev?.updatedAt ?? 0),
        });
      }
    } catch {  }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function addContinuityRevisionNote(input: {
  cardId?: string;
  instruction: string;
  fromDevice?: "phone" | "watch" | "pc";
  nowMs?: number;
  supervisedRuns?: readonly SupervisedRun[];
}): { ok: boolean; card?: WorkContinuityCard; note?: ContinuityRevisionNote; error?: string } {
  const clean = String(input.instruction || "").trim();
  if (!clean) return { ok: false, error: "批注内容不能为空" };
  if (privacyOn() && !input.supervisedRuns) {
    return { ok: false, error: "隐私模式已开启，已暂停跨端改稿接力" };
  }
  const nowMs = input.nowMs ?? Date.now();
  const active = listContinuityCards({ privacy: false, supervisedRuns: input.supervisedRuns });
  const target = (input.cardId ? active.find((c) => c.id === input.cardId) : active[0]) ?? null;
  if (!target) return { ok: false, error: "当前没有进行中的跨端草稿或接力任务" };

  const persisted = registerContinuityCard({
    id: target.id,
    source: target.source,
    title: target.title,
    stageLabel: `收到${input.fromDevice === "watch" ? "手表" : input.fromDevice === "phone" ? "手机" : "本机"}改稿批注 · 待续做`,
    draftSnippet: target.draftSnippet,
    workspace: target.workspace,
    todoId: target.todoId,
    status: "revised",
    nowMs,
  });

  const note: ContinuityRevisionNote = {
    id: `note_${crypto.randomBytes(3).toString("hex")}`,
    fromDevice: input.fromDevice ?? "phone",
    instruction: clean.slice(0, 300),
    atMs: nowMs,
    atLabel: appMdHm(nowMs),
    applied: false,
  };
  persisted.notes.push(note);
  persisted.updatedAt = nowMs;
  saveStore(loadStore());
  return { ok: true, card: persisted, note };
}

export function resolveContinuityCard(cardId: string, nowMs = Date.now()): boolean {
  const st = loadStore();
  const hit = st.cards.find((c) => c.id === cardId);
  if (!hit) return false;
  hit.status = "resolved";
  hit.stageLabel = "已完结归档";
  hit.updatedAt = nowMs;
  saveStore(st);
  return true;
}

export function formatContinuityMobilePush(card: WorkContinuityCard): string {
  const parts = [`「${card.title}」— ${card.stageLabel}`];
  if (card.draftSnippet) parts.push(`摘录：${card.draftSnippet.slice(0, 80)}`);
  parts.push("手机回复「继续改稿：你的要求」即可直接批注续改");
  return parts.join("\n");
}

export async function handleWorkContinuityHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts?: { onApplyRevision?: (card: WorkContinuityCard, instruction: string) => Promise<{ ok: boolean; note: string }> | { ok: boolean; note: string } },
): Promise<boolean> {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/continuity")) return false;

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
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问跨端接力" }));
    return true;
  }

  if (req.method === "GET" && pathname === "/api/continuity/cards") {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, privacyMasked: privacyOn(), cards: listContinuityCards() }));
    return true;
  }

  let raw = "";
  for await (const chunk of req) {
    raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (raw.length > 32_768) break;
  }
  let body: Record<string, unknown> = {};
  try { body = raw ? JSON.parse(raw) as Record<string, unknown> : {}; } catch {  }

  if (req.method === "POST" && pathname === "/api/continuity/register") {
    if (privacyOn()) {
      res.writeHead(403, cors);
      res.end(JSON.stringify({ ok: false, error: "隐私模式已开启，已暂停登记跨端接力" }));
      return true;
    }
    const title = String(body.title || "").trim();
    if (!title) {
      res.writeHead(400, cors);
      res.end(JSON.stringify({ ok: false, error: "缺少任务标题" }));
      return true;
    }
    const card = registerContinuityCard({
      title,
      stageLabel: typeof body.stageLabel === "string" ? body.stageLabel : undefined,
      draftSnippet: typeof body.draftSnippet === "string" ? body.draftSnippet : undefined,
      workspace: typeof body.workspace === "string" ? body.workspace : undefined,
      todoId: typeof body.todoId === "number" ? body.todoId : undefined,
    });
    const mobilePushText = formatContinuityMobilePush(card);
    const mobilePushed = body.pushMobile !== false
      ? pushPhoneNotice(mobilePushText, "跨端任务接力", undefined, { id: `cont:${card.id}`, kind: "inform" })
      : false;
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, card, mobilePushText, mobilePushed }));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/continuity/revise") {
    const instruction = String(body.instruction || "").trim();
    const cardId = typeof body.cardId === "string" ? body.cardId : undefined;
    const fromDevice = body.fromDevice === "watch" || body.fromDevice === "pc" ? body.fromDevice : "phone";
    const r = addContinuityRevisionNote({ cardId, instruction, fromDevice });
    if (!r.ok || !r.card) {
      res.writeHead(400, cors);
      res.end(JSON.stringify(r));
      return true;
    }
    let dispatchResult: { ok: boolean; note: string } | null = null;
    if (opts?.onApplyRevision) {
      dispatchResult = await opts.onApplyRevision(r.card, instruction);
    }
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, card: r.card, note: r.note, dispatchResult }));
    return true;
  }

  if (req.method === "POST" && pathname === "/api/continuity/resolve") {
    const cardId = String(body.cardId || "").trim();
    const ok = resolveContinuityCard(cardId);
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok }));
    return true;
  }

  return false;
}
