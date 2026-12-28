import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { placeKey } from "./dshPool";
import { dataPath } from "./paths";

export const DSH_SAVED_SESSION_TTL_MS = 7 * 24 * 3600_000;
export const DSH_SHARED_DIR_TASK_IDLE_MS = 4 * 3600_000;
export const DSH_ROTATE_SURFACE_TOKENS = 100_000;
export const DSH_ROTATE_PRESSURE_TOKENS = 150_000;
export const DSH_ROTATE_FILE_BYTES = 600_000;
export const DSH_ROTATE_MAX_TURNS = 10;

export interface SavedDshSession {
  sessionId: string;
  cwd: string;
  updatedAt: number;
  createdAt?: number;
  turns?: number;
  taskGoal?: string;
  lastOwner?: string;
  lastSummary?: string;
  lastPaths?: string[];
  lastStopReason?: string;
}

export interface DshSessionHealth {
  surfaceTokens: number;
  pressureTokens: number;
  fileBytes: number;
  lastTurn: number;
}

export interface DshSessionDecision {
  action: "reuse" | "fresh" | "handoff";
  reason: string;
}

export function dshResumeEnabled(): boolean {
  return process.env.PARTITA_DSH_RESUME !== "0";
}

let fileOverride: string | null = null;
let cache: Record<string, SavedDshSession> | null = null;

export function _setDshSessionsFileForTest(p: string | null): void { fileOverride = p; cache = null; }
const storePath = () => fileOverride ?? dataPath("dsh-sessions.json");

function load(now = Date.now()): Record<string, SavedDshSession> {
  if (!cache) {
    try {
      const j = JSON.parse(fs.readFileSync(storePath(), "utf8"));
      cache = j && typeof j === "object" && !Array.isArray(j) ? j as Record<string, SavedDshSession> : {};
    } catch {
      cache = {};
    }
  }
  let dirty = false;
  for (const [k, v] of Object.entries(cache)) {
    if (!v?.sessionId || !Number.isFinite(v.updatedAt) || now - v.updatedAt > DSH_SAVED_SESSION_TTL_MS) {
      delete cache[k];
      dirty = true;
    }
  }
  if (dirty) save(cache);
  return cache;
}

function save(map: Record<string, SavedDshSession>): void {
  cache = map;
  const p = storePath();
  try {
    if (!Object.keys(map).length) { fs.rmSync(p, { force: true }); return; }
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) {
    console.warn("[dsh会话] 没存上（不影响执行）：", e instanceof Error ? e.message : e);
  }
}

export function savedDshSession(cwd: string, now = Date.now()): SavedDshSession | null {
  const key = placeKey(cwd);
  if (!key) return null;
  return load(now)[key] ?? null;
}

export function savedDshSessionId(cwd: string, now = Date.now()): string | null {
  return savedDshSession(cwd, now)?.sessionId ?? null;
}

export function saveDshSession(
  cwd: string,
  sessionId: string,
  now = Date.now(),
  extra?: Partial<Omit<SavedDshSession, "sessionId" | "cwd" | "updatedAt">>,
): void {
  const key = placeKey(cwd);
  const id = String(sessionId || "").trim();
  if (!key || !id) return;
  const curMap = load(now);
  const prev = curMap[key];
  const sameId = prev?.sessionId === id;
  const entry: SavedDshSession = {
    ...(sameId ? prev : {}),
    ...(extra ?? {}),
    sessionId: id,
    cwd,
    updatedAt: now,
    createdAt: extra?.createdAt ?? (sameId ? prev?.createdAt : undefined) ?? now,
  };
  save({ ...curMap, [key]: entry });
}

export function forgetDshSession(cwd: string, now = Date.now()): boolean {
  const key = placeKey(cwd);
  if (!key) return false;
  const map = load(now);
  if (!map[key]) return false;
  const next = { ...map };
  delete next[key];
  save(next);
  return true;
}

export function isSharedDefaultDir(cwd: string): boolean {
  const k = placeKey(cwd);
  if (!k) return true;
  const home = os.homedir();
  const shared = [
    home,
    path.join(home, "Desktop"),
    path.join(home, "Downloads"),
  ].map(placeKey).filter(Boolean);
  return shared.includes(k);
}

const RESET_TASK_CUE =
  /(?:换个|换一个|换一门|换件|另开一个|新开一个|别管(?:刚才|之前|上一个)|新的任务|另一件事|换个科目|换个网站|换个话题)/;

const CONTINUATION_CUE =
  /^(?:好了|行|好|ok|OK|可以|那|然后|现在|我)?[，,、\s]*(?:可以)?(?:继续|接着|再试|再来|重来|重新(?:做|跑|弄|试|搞)|补上|把剩下|剩下的|没提交|未提交|没做完|还没完|刚才|那个|上一(?:个|轮|次)|乱码|不对|有问题|修一下|改一下|加上|我已经(?:打开|登完|扫码|弄好)|登完了|扫完码了)/i;

const TASK_STOP_WORDS = new Set([
  "一下", "帮忙", "帮我", "帮用", "可以", "继续", "现在", "里面", "这个", "那个", "一个", "然后", "已经", "还是", "或者", "没有", "不要", "知道", "一下儿", "这里", "那里",
]);

function taskTokens(s: string): Set<string> {
  const out = new Set<string>();
  const str = String(s || "").toLowerCase();
  for (const m of str.matchAll(/[\u4e00-\u9fff]+|[a-z0-9]+/g)) {
    const seg = m[0];
    if (/^[a-z0-9]+$/.test(seg)) {
      if (seg.length >= 2) out.add(seg);
    } else if (seg.length >= 2) {
      for (let i = 0; i + 1 < seg.length; i++) {
        const g = seg.slice(i, i + 2);
        if (!TASK_STOP_WORDS.has(g)) out.add(g);
      }
    }
  }
  return out;
}

export function isContinuationPrompt(owner: string): boolean {
  const t = String(owner || "").trim();
  if (!t) return false;
  if (RESET_TASK_CUE.test(t)) return false;
  if (CONTINUATION_CUE.test(t)) return true;
  if (t.length <= 28 && /(?:继续|接着|再试|剩下的|没提交|未提交|刚才那个|乱码了|修一下|换一下)/.test(t)) return true;
  return false;
}

export function sameTaskTopic(owner: string, saved: Pick<SavedDshSession, "taskGoal" | "lastOwner" | "lastSummary">): boolean {
  const a = taskTokens(owner);
  const b = taskTokens(`${saved.taskGoal ?? ""} ${saved.lastOwner ?? ""}`);
  if (a.size < 2 || b.size < 2) return false;
  let hit = 0;
  for (const x of a) if (b.has(x)) hit++;
  const dice = (2 * hit) / (a.size + b.size);
  return hit >= 2 && (hit >= 3 || dice >= 0.22);
}

export function inspectDshSessionHealth(dshHome: string, cwd: string, sessionId: string): DshSessionHealth {
  const out: DshSessionHealth = { surfaceTokens: 0, pressureTokens: 0, fileBytes: 0, lastTurn: 0 };
  if (!dshHome || !sessionId) return out;
  try {
    const cacheFile = path.join(dshHome, "storages", "session_projcache", "sessions", `${sessionId}.json`);
    if (fs.existsSync(cacheFile)) {
      const j = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as {
        record?: {
          rows?: {
            contextPressure?: { val?: { surfaceTokens?: number; pressureTokens?: number } };
            turnBoundary?: { val?: { lastTurn?: number } };
          };
        };
      };
      const cp = j?.record?.rows?.contextPressure?.val;
      const tb = j?.record?.rows?.turnBoundary?.val;
      if (Number.isFinite(cp?.surfaceTokens)) out.surfaceTokens = Number(cp!.surfaceTokens);
      if (Number.isFinite(cp?.pressureTokens)) out.pressureTokens = Number(cp!.pressureTokens);
      if (Number.isFinite(tb?.lastTurn)) out.lastTurn = Number(tb!.lastTurn);
    }
  } catch {  }
  try {
    const sessionsRoot = path.join(dshHome, "sessions");
    if (fs.existsSync(sessionsRoot)) {
      for (const dir of fs.readdirSync(sessionsRoot)) {
        const zstd = path.join(sessionsRoot, dir, sessionId, "session.jsonl.zstd");
        if (fs.existsSync(zstd)) {
          out.fileBytes = fs.statSync(zstd).size;
          break;
        }
      }
    }
  } catch {  }
  return out;
}

export function isSessionBloated(
  health: DshSessionHealth | null | undefined,
  savedTurns = 0,
): { bloated: boolean; reason: string } {
  const surface = health?.surfaceTokens ?? 0;
  const pressure = health?.pressureTokens ?? 0;
  const bytes = health?.fileBytes ?? 0;
  const turns = Math.max(health?.lastTurn ?? 0, savedTurns);
  if (surface >= DSH_ROTATE_SURFACE_TOKENS) {
    return { bloated: true, reason: `上下文已达 ${Math.round(surface / 1000)}k token` };
  }
  if (pressure >= DSH_ROTATE_PRESSURE_TOKENS) {
    return { bloated: true, reason: `上下文压力已达 ${Math.round(pressure / 1000)}k token` };
  }
  if (bytes >= DSH_ROTATE_FILE_BYTES) {
    return { bloated: true, reason: `会话文件已达 ${Math.round(bytes / 1024)} KB` };
  }
  if (turns >= DSH_ROTATE_MAX_TURNS) {
    return { bloated: true, reason: `连续跑满 ${turns} 轮` };
  }
  return { bloated: false, reason: "" };
}

export function decideDshSessionAction(
  cwd: string,
  owner: string,
  saved: SavedDshSession | null,
  health: DshSessionHealth | null,
  now = Date.now(),
): DshSessionDecision {
  if (!saved?.sessionId) return { action: "fresh", reason: "首次开会话" };
  const shared = isSharedDefaultDir(cwd);
  if (shared) {
    if (RESET_TASK_CUE.test(owner)) {
      return { action: "fresh", reason: "主人明确切换到新任务" };
    }
    const hasHistory = Boolean((saved.taskGoal || saved.lastOwner || "").trim());
    if (hasHistory) {
      const cont = isContinuationPrompt(owner);
      const same = sameTaskTopic(owner, saved);
      const idleMs = Math.max(0, now - saved.updatedAt);
      if (!cont && !same) {
        return { action: "fresh", reason: "默认目录切到不同任务，避免串台" };
      }
      if (!cont && idleMs > DSH_SHARED_DIR_TASK_IDLE_MS) {
        return { action: "fresh", reason: "默认目录旧任务已闲置超过 4 小时" };
      }
    }
  }
  const bloat = isSessionBloated(health, saved.turns ?? 0);
  if (bloat.bloated) {
    return { action: "handoff", reason: `旧会话${bloat.reason}，带交接摘要换新会话` };
  }
  return { action: "reuse", reason: "同任务且会话健康" };
}

function compactTurnSummary(text: string, stopReason: string, prevSummary?: string): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean) {
    if (clean.length <= 420) return clean;
    return `${clean.slice(0, 260)} … ${clean.slice(-140)}`;
  }
  if (stopReason === "cancelled") {
    return prevSummary ? `${prevSummary}（上一轮被主人中途叫停）`.slice(0, 420) : "上一轮执行中被主人中途叫停。";
  }
  return prevSummary
    ? `${prevSummary}（上一轮返回空输出，可能未完全收尾）`.slice(0, 420)
    : "上一轮返回空输出，请先核实现场实际状态再继续。";
}

export function buildSessionHandoffBlock(saved: SavedDshSession): string {
  const lines: string[] = [];
  if (saved.taskGoal) lines.push(`· 本任务目标：${saved.taskGoal.slice(0, 160)}`);
  if (saved.lastOwner && saved.lastOwner !== saved.taskGoal) {
    lines.push(`· 上一轮指令：${saved.lastOwner.slice(0, 160)}`);
  }
  if (saved.lastSummary) lines.push(`· 上一轮进展：${saved.lastSummary}`);
  if (saved.lastPaths?.length) lines.push(`· 上一轮碰过的路径：${saved.lastPaths.slice(0, 6).join("、")}`);
  if (!lines.length) return "";
  return [
    "【上一会话交接摘要（原会话上下文已过长，已自动换干净新会话以防卡顿，请无缝衔接）】",
    ...lines,
    "· 衔接要求：先核实现场实际状态（如已打开的浏览器标签页或已生成的文件），不要重复已完成步骤，直接接着未完成部分继续。",
  ].join("\n");
}

export function recordDshTurn(
  cwd: string,
  sessionId: string,
  info: { owner: string; stopReason: string; text: string; paths?: readonly string[] },
  now = Date.now(),
): void {
  const prev = savedDshSession(cwd, now);
  const sameId = prev?.sessionId === sessionId;
  const ownerClean = String(info.owner || "").trim().slice(0, 200);
  const keepPrevGoal = sameId && prev?.taskGoal && isContinuationPrompt(ownerClean);
  const taskGoal = keepPrevGoal ? prev!.taskGoal : (ownerClean || prev?.taskGoal || "");
  const lastSummary = compactTurnSummary(info.text, info.stopReason, sameId ? prev?.lastSummary : undefined);
  const lastPaths = [...new Set([...(info.paths ?? []), ...(sameId ? (prev?.lastPaths ?? []) : [])].filter(Boolean))].slice(0, 8);
  const turns = (sameId ? (prev?.turns ?? 0) : 0) + 1;
  saveDshSession(cwd, sessionId, now, {
    turns,
    taskGoal,
    lastOwner: ownerClean || prev?.lastOwner || "",
    lastSummary,
    lastPaths,
    lastStopReason: info.stopReason,
  });
}

export interface TurnTextBuffer {
  order: string[];
  byMsg: Map<string, string[]>;
}

export function createTurnTextBuffer(): TurnTextBuffer {
  return { order: [], byMsg: new Map() };
}

function textOfBlock(block: unknown): string {
  if (!block || typeof block !== "object") return "";
  const b = block as { type?: unknown; text?: unknown };
  return b.type === "text" && typeof b.text === "string" ? b.text : "";
}

export function collectAgentTextUpdate(buf: TurnTextBuffer, update: Record<string, unknown>): void {
  const kind = String(update.sessionUpdate ?? "");
  const msgId = String(update.messageId ?? "__default__");
  if (kind === "agent_message") {
    if (!buf.byMsg.has(msgId)) buf.order.push(msgId);
    const items = Array.isArray(update.content) ? update.content.map(textOfBlock).filter(Boolean) : [];
    buf.byMsg.set(msgId, items);
  } else if (kind === "agent_message_chunk") {
    if (!buf.byMsg.has(msgId)) { buf.order.push(msgId); buf.byMsg.set(msgId, []); }
    const piece = textOfBlock(update.content);
    if (piece) buf.byMsg.get(msgId)!.push(piece);
  }
}

export function readTurnTextBuffer(buf: TurnTextBuffer): string {
  return buf.order.flatMap((id) => buf.byMsg.get(id) ?? []).join("");
}

export async function openOrResumeDshSession<S extends { sessionId: string }>(
  cwd: string,
  ops: {
    resume: (sessionId: string, cwd: string) => Promise<S>;
    create: (cwd: string) => Promise<S>;
    log?: (line: string) => void;
    now?: number;
  },
): Promise<{ session: S; resumed: boolean }> {
  const now = ops.now ?? Date.now();
  const prevId = dshResumeEnabled() ? savedDshSessionId(cwd, now) : null;
  if (prevId) {
    try {
      const session = await ops.resume(prevId, cwd);
      saveDshSession(cwd, session.sessionId, now);
      ops.log?.(`[dsh] 续上上次的会话 ${session.sessionId}（${cwd}）`);
      return { session, resumed: true };
    } catch (e) {
      forgetDshSession(cwd, now);
      ops.log?.(`[dsh] 旧会话 ${prevId} 续不上（${e instanceof Error ? e.message : String(e)}），改开新会话（靠 交接.md 续）`);
    }
  }
  const session = await ops.create(cwd);
  saveDshSession(cwd, session.sessionId, now);
  return { session, resumed: false };
}
