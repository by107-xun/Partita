import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { peopleDb } from "./people";
import { faceFile } from "./personFace";

export interface FaceSyncEntry { id: number; name: string; image: string }

export function faceManifest(rows: readonly { id: number; label: string }[], fileOf: (id: number) => string | null): FaceSyncEntry[] {
  const withFace = rows.flatMap((r) => {
    const image = fileOf(r.id);
    return image ? [{ id: r.id, label: r.label.trim() || `#${r.id}`, image }] : [];
  });
  const count = new Map<string, number>();
  for (const r of withFace) count.set(r.label, (count.get(r.label) ?? 0) + 1);
  return withFace.map((r) => ({ id: r.id, name: (count.get(r.label) ?? 0) > 1 ? `${r.label}#${r.id}` : r.label, image: r.image }));
}

interface SyncItem { id: number; name: string; reason?: string }
interface SyncResult { added: SyncItem[]; renamed: SyncItem[]; removed: SyncItem[]; failed: SyncItem[]; warnings: SyncItem[]; kept: number }

export function parseSyncResult(stdout: string): SyncResult | null {
  const last = stdout.trim().split(/\r?\n/).pop() ?? "";
  try {
    const r = JSON.parse(last);
    return Array.isArray(r?.added) && Array.isArray(r?.removed) && Array.isArray(r?.failed) ? r : null;
  } catch { return null; }
}

export function describeSync(r: SyncResult): string {
  const who = (xs: SyncItem[]) => xs.map((x) => `#${x.id} ${x.name}${x.reason ? `：${x.reason}` : ""}`).join("；");
  const parts = [
    r.added.length ? `新录 ${r.added.length} 人` : "",
    r.renamed?.length ? `改名 ${r.renamed.length} 人` : "",
    r.removed.length ? `删 ${r.removed.length} 人` : "",
    r.failed.length ? `没录上 ${r.failed.length} 人（${who(r.failed)}）` : "",
    r.warnings?.length ? `提醒（${who(r.warnings)}）` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : `没有变化（${r.kept} 人）`;
}

const DEBOUNCE_MS = 3000;
const TIMEOUT_MS = 120_000;
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false, again = false, lastOk = "";

export function scheduleFaceSync(): void {
  if (!process.env.PARTITA_FACE_SYNC_DIR) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void runFaceSync(); }, DEBOUNCE_MS);
  timer.unref?.();
}

async function runFaceSync(): Promise<void> {
  if (running) { again = true; return; }
  const dir = process.env.PARTITA_FACE_SYNC_DIR ?? "";
  const db = peopleDb();
  if (!dir || !db) return;
  const rows = db.prepare("select id, label from people where is_owner = 0").all() as { id: number; label: string }[];
  const people = faceManifest(rows, faceFile);
  const sig = JSON.stringify(people.map((p) => {
    const st = fs.statSync(p.image, { throwIfNoEntry: false });
    return [p.id, p.name, st?.mtimeMs, st?.size];
  }));
  if (sig === lastOk) return;
  const script = path.join(dir, "sync_people.py");
  if (!fs.existsSync(script)) { console.warn(`[形象同步] 没找到 ${script}，没同步`); return; }

  running = true;
  try {
    const r = await runScript(script, dir, JSON.stringify({ people }));
    if (r) { lastOk = sig; console.log(`[形象同步] ${describeSync(r)}`); }
  } finally {
    running = false;
    if (again) { again = false; scheduleFaceSync(); }
  }
}

function runScript(script: string, cwd: string, input: string): Promise<SyncResult | null> {
  const python = process.env.PARTITA_FACE_SYNC_PYTHON || "python";
  return new Promise((resolve) => {
    const child = spawn(python, ["-B", script], { cwd, windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8" } });
    let out = "", err = "", settled = false;
    const end = (r: SyncResult | null, why = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      if (!r) console.warn(`[形象同步] 没同步成：${why || err.trim().split(/\r?\n/).slice(-3).join(" | ") || "那边没给结果"}`);
      resolve(r);
    };
    const t = setTimeout(() => { child.kill(); end(null, `超过 ${TIMEOUT_MS / 1000} 秒`); }, TIMEOUT_MS);
    child.stdout.setEncoding("utf8"); child.stdout.on("data", (v: string) => { out += v; });
    child.stderr.setEncoding("utf8"); child.stderr.on("data", (v: string) => { err = (err + v).slice(-4000); });
    child.stdin.on("error", () => {}); child.stdin.end(input);
    child.on("error", (e) => end(null, `${python} 起不来：${e.message}`));
    child.on("close", (code) => end(code === 0 ? parseSyncResult(out) : null));
  });
}
