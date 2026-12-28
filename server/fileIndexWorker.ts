import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { importOptionalPackage } from "./system/optionalModules";
import { type DshTrail, madeByDsh } from "./dshTrail";
import {
  DOC_EXTS, READ_MAX_BYTES, SKIP_DIRS, SOFTWARE_FILE,
  appSegment, batchExts, batchSamples, bodyOf, decideDrive, decodeText, extOf, guessOwner, openIndexDb, shapeKeys,
} from "./fileIndexCore";

export interface FileJob {
  db: string;
  mode: "auto" | "force" | "paths";
  userRoots: { dir: string; label: string }[];
  driveChoice: Record<string, boolean>;
  paths?: string[];
  dshTrail?: DshTrail[];
}

const DAY = 24 * 3600_000;
const ACTIVE_EVERY = 20 * 3600_000, STORAGE_EVERY = 6.5 * DAY;
const MAX_DEPTH = 8;

function say(o: Record<string, unknown>): void { process.stdout.write(`${JSON.stringify(o)}\n`); }
let lastTick = 0;
function tick(o: Record<string, unknown>): void {
  const now = Date.now();
  if (now - lastTick < 1000) return;
  lastTick = now;
  say({ step: "tick", ...o });
}
function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: env ?? process.env }, (err, out) => resolve(err ? "" : String(out))));
}

async function fixedDrives(): Promise<string[]> {
  const out = await run("powershell", ["-NoProfile", "-Command", "[System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } | ForEach-Object { $_.Name }"], undefined, 20_000);
  return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^[A-Z]:\\$/i.test(s));
}

async function recentOpened(): Promise<{ path: string; openedAt: number }[]> {
  const dir = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Recent");
  let lnks: { f: string; t: number }[] = [];
  try { lnks = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".lnk")).map((n) => ({ f: path.join(dir, n), t: fs.statSync(path.join(dir, n)).mtimeMs })); } catch { return []; }
  lnks = lnks.sort((a, b) => b.t - a.t).slice(0, 300);
  if (!lnks.length) return [];
  const script = "$sh=New-Object -ComObject WScript.Shell; $env:SL_LNKS -split \"`n\" | ForEach-Object { try { $sh.CreateShortcut($_).TargetPath } catch { '' } }";
  const out = await run("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { ...process.env, SL_LNKS: lnks.map((l) => l.f).join("\n") });
  const targets = out.split(/\r?\n/);
  return lnks.map((l, i) => ({ path: (targets[i] || "").trim(), openedAt: Math.round(l.t) })).filter((r) => /^[A-Z]:\\/i.test(r.path));
}

class Writer {
  private folderId: Database.Statement; private folderIns: Database.Statement; private fileUp: Database.Statement;
  private pending: { dir: string; root: string; batch: string; files: { name: string; size: number; mtime: number }[] }[] = [];
  private oneFolder: Database.Statement;
  constructor(private db: Database.Database, private now: number) {
    this.oneFolder = db.prepare(`INSERT INTO folders (path, root, batch_exts, first_seen, last_seen) VALUES (?, ?, '', ?, ?)
      ON CONFLICT(path) DO UPDATE SET last_seen = excluded.last_seen`);
    this.folderId = db.prepare("SELECT id FROM folders WHERE path = ?");
    this.folderIns = db.prepare(`INSERT INTO folders (path, root, batch_exts, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET root = excluded.root, batch_exts = excluded.batch_exts, last_seen = excluded.last_seen`);
    this.fileUp = db.prepare(`INSERT INTO files (folder_id, name, ext, size, mtime, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(folder_id, name) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, last_seen = excluded.last_seen`);
  }
  add(dir: string, root: string, files: { name: string; size: number; mtime: number }[]): void {
    this.pending.push({ dir, root, batch: [...batchExts(files.map((f) => f.name))].join(","), files });
    if (this.pending.length >= 300) this.flush();
  }
  addOne(dir: string, root: string, f: { name: string; size: number; mtime: number }): void {
    this.oneFolder.run(dir, root, this.now, this.now);
    const id = (this.folderId.get(dir) as { id: number }).id;
    this.fileUp.run(id, f.name, extOf(f.name), f.size, Math.round(f.mtime), this.now, this.now);
  }
  flush(): void {
    const batch = this.pending; this.pending = [];
    this.db.transaction(() => {
      for (const d of batch) {
        this.folderIns.run(d.dir, d.root, d.batch, this.now, this.now);
        const id = (this.folderId.get(d.dir) as { id: number }).id;
        for (const f of d.files) this.fileUp.run(id, f.name, extOf(f.name), f.size, Math.round(f.mtime), this.now, this.now);
      }
    })();
  }
}

function walkRoot(dir: string, root: string, w: Writer, skip: Set<string>): { files: number; docs: number } {
  let files = 0, docs = 0;
  const visit = (d: string, depth: number) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    if (depth > 0 && ents.some((e) => e.isFile() && SOFTWARE_FILE.test(e.name))) return;
    const here: { name: string; size: number; mtime: number }[] = [];
    for (const e of ents) {
      if (!e.isFile() || /^(desktop\.ini|thumbs\.db)$/i.test(e.name) || e.name.startsWith("~$")) continue;
      try { const st = fs.statSync(path.join(d, e.name)); here.push({ name: e.name, size: st.size, mtime: st.mtimeMs }); } catch {  }
    }
    if (here.length) { w.add(d, root, here); files += here.length; docs += here.filter((f) => (DOC_EXTS as readonly string[]).includes(extOf(f.name))).length; }
    tick({ phase: "scan", root, files });
    if (depth >= MAX_DEPTH) return;
    for (const e of ents) {
      if (!e.isDirectory() || SKIP_DIRS.test(e.name) || e.name.startsWith(".") || e.name.startsWith("$")) continue;
      const p = path.join(d, e.name);
      if (!skip.has(p.toLowerCase())) visit(p, depth + 1);
    }
  };
  visit(dir, 0);
  w.flush();
  return { files, docs };
}

function dropGone(db: Database.Database, root: string, now: number): void {
  db.transaction(() => {
    db.prepare("DELETE FROM contents WHERE file_id IN (SELECT f.id FROM files f JOIN folders fo ON fo.id = f.folder_id WHERE fo.root = ? AND f.last_seen < ?)").run(root, now);
    db.prepare("DELETE FROM files WHERE last_seen < ? AND folder_id IN (SELECT id FROM folders WHERE root = ?)").run(now, root);
    db.prepare("DELETE FROM folders WHERE root = ? AND last_seen < ?").run(root, now);
  })();
}
function dropRoot(db: Database.Database, root: string): void {
  db.transaction(() => {
    db.prepare("DELETE FROM contents WHERE file_id IN (SELECT f.id FROM files f JOIN folders fo ON fo.id = f.folder_id WHERE fo.root = ?)").run(root);
    db.prepare("DELETE FROM files WHERE folder_id IN (SELECT id FROM folders WHERE root = ?)").run(root);
    db.prepare("DELETE FROM folders WHERE root = ?").run(root);
  })();
}

const PDF_PAGES = 8, PDF_TIMEOUT_MS = 30_000;
async function pdfHead(file: string): Promise<string> {
  const unpdf = await importOptionalPackage<{ getDocumentProxy: any }>("unpdf", "local-connectors");
  if (!unpdf?.getDocumentProxy) throw new Error("未安装本机文件索引模块（unpdf），跳过 PDF 文本提取");
  const { getDocumentProxy } = unpdf;
  const job = (async () => {
    const doc = await getDocumentProxy(new Uint8Array(fs.readFileSync(file)), { verbosity: 0 } as never);
    try {
      let out = "";
      for (let i = 1; i <= Math.min(doc.numPages, PDF_PAGES) && out.length < 4000; i++) {
        const page = await doc.getPage(i);
        try {
          const tc = await page.getTextContent();
          out += `${tc.items.map((it: any) => ("str" in it ? it.str : "")).join(" ")}\n`;
        } finally {
          try { (page as { cleanup?: () => void }).cleanup?.(); } catch {  }
        }
      }
      if (!out.trim()) throw new Error(`抠不出字，多半是扫描件（共 ${doc.numPages} 页）`);
      return out;
    } finally {
      try { await (doc as { destroy?: () => Promise<void> | void }).destroy?.(); } catch {  }
    }
  })();
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([job, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("读太久没读完")), PDF_TIMEOUT_MS); })]); }
  finally { if (timer) clearTimeout(timer); }
}
async function extract(file: string, ext: string): Promise<string> {
  if (ext === "pdf") return pdfHead(file);
  if (ext === "docx" || ext === "xlsx" || ext === "pptx") {
    const rd = await import("./readDoc");
    return ext === "docx" ? rd.readDocx(file) : ext === "xlsx" ? rd.readXlsx(file) : rd.readPptx(file);
  }
  const fd = fs.openSync(file, "r");
  try { const buf = Buffer.alloc(64 * 1024); const n = fs.readSync(fd, buf, 0, buf.length, 0); return decodeText(buf.subarray(0, n)); }
  finally { fs.closeSync(fd); }
}

async function readDocs(db: Database.Database, roots: readonly string[], now: number): Promise<{ read: number; failed: number }> {
  if (!roots.length) return { read: 0, failed: 0 };
  const rows = db.prepare(`SELECT f.id, f.name, f.ext, f.size, f.mtime, fo.path dir, fo.batch_exts batch, fo.id fid
    FROM files f JOIN folders fo ON fo.id = f.folder_id LEFT JOIN contents c ON c.file_id = f.id
    WHERE fo.root IN (${roots.map(() => "?").join(",")}) AND f.ext IN (${DOC_EXTS.map(() => "?").join(",")})
      AND (c.file_id IS NULL OR c.read_mtime != f.mtime)`).all(...roots, ...DOC_EXTS) as { id: number; name: string; ext: string; size: number; mtime: number; dir: string; batch: string; fid: number }[];
  const namesOf = db.prepare("SELECT name FROM files WHERE folder_id = ?");
  const samples = new Map<string, Set<string>>();
  const put = db.prepare(`INSERT INTO contents (file_id, kind, read_mtime, read_at, body, note, via) VALUES (?, 'doc', ?, ?, ?, ?, '')
    ON CONFLICT(file_id) DO UPDATE SET read_mtime = excluded.read_mtime, read_at = excluded.read_at, body = excluded.body, note = excluded.note`);
  let read = 0, failed = 0;
  const t0 = Date.now();
  say({ step: "tick", phase: "read", done: 0, of: rows.length });
  for (const [i, r] of rows.entries()) {
    tick({ phase: "read", done: i, of: rows.length });
    if (r.batch.split(",").includes(r.ext)) {
      const k = `${r.fid}|${r.ext}`;
      if (!samples.has(k)) samples.set(k, batchSamples((namesOf.all(r.fid) as { name: string }[]).map((x) => x.name), r.ext));
      if (!samples.get(k)!.has(r.name)) continue;
    }
    if (r.size > READ_MAX_BYTES) { put.run(r.id, r.mtime, now, "", "文件太大（超过 20MB），没读"); continue; }
    let body = "", note = "";
    try { body = bodyOf(await extract(path.join(r.dir, r.name), r.ext)); if (!body) note = "里面没读出文字"; }
    catch (e) { note = (e instanceof Error ? e.message : "读不了").replace(/\s+/g, " ").slice(0, 80); failed++; }
    put.run(r.id, r.mtime, now, body, note);
    read++;
    if (read % 500 === 0) say({ step: "read", read, of: rows.length, sec: Math.round((Date.now() - t0) / 1000) });
  }
  return { read, failed };
}

const stamp = (ms: number) => new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
export function markOwners(db: Database.Database, now: number, recentDirs: Set<string>, scannedBefore: Set<string>, trails: readonly DshTrail[], recentFileDirs: Set<string> = new Set()): void {
  const upd = db.prepare("UPDATE folders SET owner = ?, owner_by = ?, owner_reason = ? WHERE id = ?");
  const fresh = db.prepare("SELECT id, path, root FROM folders WHERE first_seen = ? AND owner_by = ''").all(now) as { id: number; path: string; root: string }[];
  db.transaction(() => {
    for (const f of fresh) {
      if (!scannedBefore.has(f.root)) continue;
      let born: number;
      try { born = fs.statSync(f.path).birthtimeMs; } catch { continue; }
      if (now - born > 3 * DAY) continue;
      const t = madeByDsh(f.path, born, trails);
      const app = appSegment(f.path);
      if (t) upd.run("dsh", "new", `桌宠干活时建的（${stamp(born)}）`, f.id);
      else if (app) upd.run("app", "new", `在「${app}」底下，像是软件自己的文件夹`, f.id);
      else upd.run("mine", "new", `看着它出现的：${stamp(born)} 新建，那会儿桌宠没在干活`, f.id);
    }
  })();
  const rows = db.prepare(`SELECT fo.id, fo.path, fo.owner, fo.owner_by by, fo.owner_reason reason, sum(f.ext IN (${DOC_EXTS.map(() => "?").join(",")})) docs
    FROM folders fo LEFT JOIN files f ON f.folder_id = fo.id WHERE fo.owner_by IN ('', 'guess', 'same', 'new') GROUP BY fo.id`).all(...DOC_EXTS) as { id: number; path: string; owner: string; by: string; reason: string; docs: number | null }[];
  const marked = (db.prepare("SELECT path, owner FROM folders WHERE owner_by = 'owner'").all() as { path: string; owner: string }[])
    .map((m) => ({ low: m.path.toLowerCase(), path: m.path, owner: m.owner })).sort((a, b) => b.low.length - a.low.length);
  const openedParents = [...recentDirs].filter((d) => !/^[a-z]:\\?$/.test(d)).sort((a, b) => b.length - a.length);
  type Mark = (typeof marked)[number];
  const byShape = new Map<string, Mark | null>(), bySibling = new Map<string, Mark | null>();
  const put = (map: Map<string, Mark | null>, key: string, m: Mark) => {
    const had = map.get(key);
    if (had === undefined) map.set(key, m);
    else if (had && (had.owner === "not") !== (m.owner === "not")) map.set(key, null);
  };
  for (const m of marked) { const k = shapeKeys(m.path); put(byShape, k.shape, m); if (k.specific) put(bySibling, k.sibling, m); }
  db.transaction(() => {
    for (const r of rows) {
      const low = r.path.toLowerCase();
      const told = marked.find((m) => low.startsWith(`${m.low}\\`));
      const k = told || r.owner === "app" || r.owner === "dsh" ? null : shapeKeys(r.path);
      const exact = k ? byShape.get(k.shape) : undefined;
      const like = !k ? undefined : exact !== undefined ? exact : bySibling.get(k.sibling);
      if (like) {
        const owner = like.owner === "not" ? "not" : "mine";
        const reason = `跟你标过的「${path.basename(like.path)}」是同一种结构，照那次的答案`;
        if (owner !== r.owner || r.by !== "same" || reason !== r.reason) upd.run(owner, "same", reason, r.id);
        continue;
      }
      if (r.by === "new") continue;
      if (told) {
        const reason = `在你说${told.owner === "not" ? "不是" : "是"}你的「${path.basename(told.path)}」里面`;
        const owner = told.owner === "not" ? "not" : "likely";
        if (owner !== r.owner || reason !== r.reason) upd.run(owner, "guess", reason, r.id);
        continue;
      }
      const parent = openedParents.find((d) => low.startsWith(`${d}\\`));
      const g = guessOwner({ path: r.path, docs: r.docs ?? 0, opened: recentDirs.has(low), fileOpened: recentFileDirs.has(low), insideOpened: parent ? path.basename(parent) : undefined });
      if (g.owner !== r.owner || g.reason !== r.reason) upd.run(g.owner, g.owner ? "guess" : "", g.reason, r.id);
    }
  })();
}

export async function runJob(job: FileJob, now = Date.now()): Promise<void> {
  const db = openIndexDb(job.db);
  const setRoot = db.prepare(`INSERT INTO roots (path, label, role, decision, reason, docs, recent, files, last_scan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET label = excluded.label, role = excluded.role, decision = excluded.decision, reason = excluded.reason,
      docs = excluded.docs, recent = excluded.recent, files = excluded.files, last_scan = excluded.last_scan`);
  const w = new Writer(db, now);

  if (job.mode === "paths") {
    const touched = new Set<string>();
    for (const p of job.paths ?? []) {
      const dir = path.dirname(p);
      const rootRow = db.prepare("SELECT root FROM folders WHERE path = ?").get(dir) as { root: string } | undefined;
      let st: fs.Stats; try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile()) continue;
      w.addOne(dir, rootRow?.root ?? "干活时改过", { name: path.basename(p), size: st.size, mtime: st.mtimeMs });
      touched.add(rootRow?.root ?? "干活时改过");
    }
    const r = await readDocs(db, [...touched], now);
    say({ step: "done", mode: "paths", read: r.read });
    db.close();
    return;
  }

  const recent = await recentOpened();
  const userSkip = new Set(job.userRoots.map((r) => r.dir.toLowerCase()));
  const readRoots: string[] = [];
  const scannedBefore = new Set<string>();
  const lastScanOf = db.prepare("SELECT last_scan FROM roots WHERE path = ?");
  const noteBefore = (p: string, label: string) => { if (((lastScanOf.get(p) as { last_scan: number } | undefined)?.last_scan ?? 0) > 0) scannedBefore.add(label); };
  for (const r of job.userRoots) {
    if (!fs.existsSync(r.dir)) continue;
    const t = Date.now();
    noteBefore(r.dir, r.label);
    const n = walkRoot(r.dir, r.label, w, new Set([...userSkip].filter((x) => x !== r.dir.toLowerCase())));
    dropGone(db, r.label, now);
    setRoot.run(r.dir, r.label, "active", "in", "你的桌面 / 文档 / 下载，总是扫", n.docs, 0, n.files, now);
    readRoots.push(r.label);
    if (job.mode === "force") say({ step: "scan", root: r.label, files: n.files, sec: Math.round((Date.now() - t) / 1000) });
  }
  const sys = (process.env.SystemDrive || "C:").toUpperCase();
  for (const drive of await fixedDrives()) {
    const letter = drive.slice(0, 1).toUpperCase();
    if (`${letter}:` === sys) continue;
    const label = `${letter} 盘`;
    const choice = job.driveChoice[letter];
    const recentHere = recent.filter((r) => r.path.toUpperCase().startsWith(`${letter}:`)).length;
    if (choice === false) {
      const d = decideDrive(0, recentHere, false);
      setRoot.run(drive, label, d.role, d.decision, d.reason, 0, recentHere, 0, now);
      dropRoot(db, label);
      continue;
    }
    const prev = db.prepare("SELECT role, decision, docs, last_scan FROM roots WHERE path = ?").get(drive) as { role: string; decision: string; docs: number; last_scan: number } | undefined;
    const every = prev?.role === "active" || recentHere >= 3 ? ACTIVE_EVERY : STORAGE_EVERY;
    if (job.mode !== "force" && prev && now - prev.last_scan < every && prev.decision !== "ask") {
      if (prev.decision === "in") readRoots.push(label);
      continue;
    }
    if (job.mode !== "force" && prev?.decision === "ask" && choice === undefined && now - prev.last_scan < STORAGE_EVERY) continue;
    const t = Date.now();
    noteBefore(drive, label);
    const n = walkRoot(drive, label, w, userSkip);
    const d = decideDrive(n.docs, recentHere, choice);
    setRoot.run(drive, label, d.role, d.decision, d.reason, n.docs, recentHere, d.decision === "in" ? n.files : 0, now);
    if (d.decision === "in") { dropGone(db, label, now); readRoots.push(label); }
    else dropRoot(db, label);
    say({ step: "scan", root: label, files: n.files, docs: n.docs, decision: d.decision, sec: Math.round((Date.now() - t) / 1000) });
  }
  const find = db.prepare("SELECT f.id FROM files f JOIN folders fo ON fo.id = f.folder_id WHERE fo.path = ? AND f.name = ?");
  const setOpened = db.prepare("UPDATE files SET opened_at = ? WHERE id = ? AND (opened_at IS NULL OR opened_at < ?)");
  for (const o of recent) {
    const hit = find.get(path.dirname(o.path), path.basename(o.path)) as { id: number } | undefined;
    if (hit) { setOpened.run(o.openedAt, hit.id, o.openedAt); continue; }
    let st: fs.Stats; try { st = fs.statSync(o.path); } catch { continue; }
    if (!st.isFile()) continue;
    w.addOne(path.dirname(o.path), "最近打开", { name: path.basename(o.path), size: st.size, mtime: st.mtimeMs });
  }
  dropGone(db, "最近打开", now);
  for (const o of recent) { const hit = find.get(path.dirname(o.path), path.basename(o.path)) as { id: number } | undefined; if (hit) setOpened.run(o.openedAt, hit.id, o.openedAt); }
  readRoots.push("最近打开");
  const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const recentDirs = new Set(recent.filter((r) => isDir(r.path)).map((r) => r.path.toLowerCase()));
  const recentFileDirs = new Set(recent.filter((r) => !recentDirs.has(r.path.toLowerCase())).map((r) => path.dirname(r.path).toLowerCase()));
  say({ step: "tick", phase: "owners" });
  markOwners(db, now, recentDirs, scannedBefore, job.dshTrail ?? [], recentFileDirs);

  const t = Date.now();
  const r = await readDocs(db, readRoots, now);
  const total = (db.prepare("SELECT count(*) n FROM files").get() as { n: number }).n;
  db.prepare("INSERT INTO meta (k, v) VALUES ('last_run', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(now));
  say({ step: "done", mode: job.mode, total, read: r.read, failed: r.failed, readSec: Math.round((Date.now() - t) / 1000) });
  db.close();
}

if (process.env.SL_FILE_JOB) {
  runJob(JSON.parse(process.env.SL_FILE_JOB) as FileJob)
    .then(() => process.exit(0))
    .catch((e) => { process.stderr.write(`${e instanceof Error ? e.stack : e}\n`); process.exit(1); });
}
