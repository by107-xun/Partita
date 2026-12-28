import fs from "node:fs";
import path from "node:path";
import { OFF_LIMITS } from "./dshBrief";
import { FORBIDDEN_DIRS, isExecutable } from "./filePolicy";
import { dataPath } from "./paths";

export type PermitTier = "once" | "this_run" | "24h";
export type ReadbackKind = "file_stat" | "folder_check" | "delivery_receipt" | "state_readback" | "custom";

export interface ReadbackSpec {
  action: string;
  kind: ReadbackKind;
  label: string;
}

export interface TimedWorkGrant {
  id: string;
  scope: string;
  tier: "24h";
  grantedAt: number;
  until: number;
  note?: string;
}

export interface WorkPermitEvent {
  at: number;
  title: string;
  plan: "auto" | "ask" | "floor";
  why: string;
  outcome: "auto" | "allow" | "deny" | "cancelled";
  scope?: string;
  tier?: PermitTier;
}

export const GRANT_24H_MS = 24 * 3_600_000;
const MAX_PERMIT_LOGS = 80;

const DEFAULT_READBACKS: readonly ReadbackSpec[] = [
  { action: "file_write", kind: "file_stat", label: "核文件落盘存在与大小" },
  { action: "deliver_folder", kind: "folder_check", label: "产出文件夹与素材出处核对" },
  { action: "send_reminder", kind: "delivery_receipt", label: "手机通知展示回执" },
  { action: "device_control", kind: "state_readback", label: "指令下发后读回设备状态" },
  { action: "phone_calendar_write", kind: "state_readback", label: "写入手机系统日历后自动回读校验" },
  { action: "qq_mail_draft", kind: "state_readback", label: "写入邮箱草稿箱后 IMAP 回读校验" },
  { action: "qq_mail_send", kind: "delivery_receipt", label: "SMTP 投递回执与记账（硬地板：每次必确认）" },
  { action: "gui_action", kind: "state_readback", label: "桌面控件操作后 UIA 状态/界面变化读回校验" },
];

const readbacks = new Map<string, ReadbackSpec>(DEFAULT_READBACKS.map((r) => [r.action, r]));

export function registerWriteReadback(spec: ReadbackSpec): void {
  const key = String(spec.action || "").trim();
  if (!key) return;
  readbacks.set(key, { ...spec, action: key });
}

export function unregisterWriteReadbackForTest(action: string): void {
  readbacks.delete(action);
}

export function hasWriteReadback(action: string): boolean {
  return readbacks.has(String(action || "").trim());
}

export function listWriteReadbacks(): ReadbackSpec[] {
  return [...readbacks.values()];
}

export function canWriteActionAuto(action: string): { allowed: true; readback: ReadbackSpec } | { allowed: false; reason: string } {
  const key = String(action || "").trim();
  const spec = readbacks.get(key);
  if (!spec) {
    return { allowed: false, reason: `写动作「${key || "未知"}」未登记读回校验，不许进免问档` };
  }
  return { allowed: true, readback: spec };
}

interface GrantsFile {
  grants: TimedWorkGrant[];
  events: WorkPermitEvent[];
}

let fileOverride: string | null = null;
let cache: GrantsFile | null = null;

export function _setWorkGrantsFileForTest(p: string | null): void { fileOverride = p; cache = null; }
const storePath = () => fileOverride ?? dataPath("work-grants.json");

function normPath(p: string): string {
  const s = String(p || "").trim().replace(/^["']|["']$/g, "");
  return s ? path.resolve(s).replace(/[\\/]+$/, "").toLowerCase() : "";
}

function underPath(child: string, parent: string): boolean {
  const c = normPath(child), p = normPath(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}${path.sep}`.toLowerCase());
}

function isDriveRoot(p: string): boolean {
  return /^[a-z]:[\\/]?$/i.test(String(p || "").trim());
}

function load(now = Date.now()): GrantsFile {
  if (!cache) {
    try {
      const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<GrantsFile>;
      cache = {
        grants: Array.isArray(j?.grants) ? j.grants : [],
        events: Array.isArray(j?.events) ? j.events.slice(-MAX_PERMIT_LOGS) : [],
      };
    } catch {
      cache = { grants: [], events: [] };
    }
  }
  const before = cache.grants.length;
  cache.grants = cache.grants.filter((g) => g && g.scope && Number.isFinite(g.until) && g.until > now);
  if (cache.grants.length !== before) save(cache);
  return cache;
}

function save(data: GrantsFile): void {
  cache = data;
  const p = storePath();
  try {
    if (!data.grants.length && !data.events.length) { fs.rmSync(p, { force: true }); return; }
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch (e) {
    console.warn("[权限总览] 没存上（不影响运行）：", e instanceof Error ? e.message : e);
  }
}

export function grant24hScope(
  scope: string,
  note = "",
  now = Date.now(),
): { ok: true; grant: TimedWorkGrant } | { ok: false; reason: string } {
  const clean = String(scope || "").trim();
  if (!clean) return { ok: false, reason: "目录为空" };
  if (isDriveRoot(clean)) return { ok: false, reason: "不许直接放行整个磁盘根目录" };
  if (isExecutable(clean)) return { ok: false, reason: "硬地板：可执行文件不许加入 24 小时免问" };
  if (OFF_LIMITS.some((off) => underPath(clean, off))) return { ok: false, reason: "硬地板：AgentHub 禁区不许授权" };
  if (FORBIDDEN_DIRS().some((d) => underPath(clean, d))) return { ok: false, reason: "硬地板：系统目录不许授权" };
  const resolved = path.resolve(clean);
  const data = load(now);
  const key = normPath(resolved);
  data.grants = data.grants.filter((g) => normPath(g.scope) !== key);
  const grant: TimedWorkGrant = {
    id: `g:${now}:${Math.random().toString(36).slice(2, 6)}`,
    scope: resolved,
    tier: "24h",
    grantedAt: now,
    until: now + GRANT_24H_MS,
    ...(note.trim() ? { note: note.trim().slice(0, 60) } : {}),
  };
  data.grants.push(grant);
  save(data);
  return { ok: true, grant };
}

export function activeWorkGrants(now = Date.now()): TimedWorkGrant[] {
  return [...load(now).grants].sort((a, b) => a.until - b.until);
}

export function activeGrantScopes(now = Date.now()): string[] {
  return activeWorkGrants(now).map((g) => g.scope);
}

export function revokeWorkGrant(id: string, now = Date.now()): boolean {
  const data = load(now);
  const next = data.grants.filter((g) => g.id !== id);
  if (next.length === data.grants.length) return false;
  data.grants = next;
  save(data);
  return true;
}

export function revokeAllWorkGrants(): number {
  const data = load();
  const n = data.grants.length;
  if (!n) return 0;
  data.grants = [];
  save(data);
  return n;
}

export function recordPermitEvent(ev: WorkPermitEvent): void {
  const data = load(ev.at);
  data.events.push({
    ...ev,
    title: String(ev.title || "").slice(0, 120),
    why: String(ev.why || "").slice(0, 120),
  });
  if (data.events.length > MAX_PERMIT_LOGS) data.events = data.events.slice(-MAX_PERMIT_LOGS);
  save(data);
}

export function recentPermitEvents(limit = 30): WorkPermitEvent[] {
  return load().events.slice(-limit).reverse();
}

export function workGrantsView(now = Date.now()) {
  return {
    grants: activeWorkGrants(now),
    events: recentPermitEvents(25),
    readbacks: listWriteReadbacks(),
  };
}
