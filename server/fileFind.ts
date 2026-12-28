import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { filesBrief, initFileIndex, searchFiles } from "./fileIndex";
import { detectWechatFileSourceDir } from "./wechat/syncView";

export interface FreshFileHit {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
}

const normCompact = (s: string): string => s.toLowerCase().replace(/[\s\u3000]+/g, "");

export function searchFreshDirs(query: string, dirs: readonly string[], limit = 6): FreshFileHit[] {
  const rawTokens = query.trim().split(/\s+/).map(normCompact).filter(Boolean);
  const fullCompact = normCompact(query);
  if (!rawTokens.length && !fullCompact) return [];
  const seen = new Set<string>();
  const hits: FreshFileHit[] = [];
  for (const dir of dirs) {
    if (!dir) continue;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile()) continue;
      const nameNorm = normCompact(e.name);
      const matched = (fullCompact && nameNorm.includes(fullCompact))
        || (rawTokens.length > 0 && rawTokens.every((t) => nameNorm.includes(t)));
      if (!matched) continue;
      const fullPath = path.join(dir, e.name);
      const key = fullPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const st = fs.statSync(fullPath);
        hits.push({ path: fullPath, name: e.name, size: st.size, mtimeMs: st.mtimeMs });
      } catch {  }
    }
  }
  return hits.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

export function hotLookupDirs(): string[] {
  const out: string[] = [];
  try {
    const wxFiles = detectWechatFileSourceDir();
    if (wxFiles && fs.existsSync(wxFiles)) {
      const months = fs.readdirSync(wxFiles, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^\d{4}-\d{2}$/.test(d.name))
        .map((d) => d.name)
        .sort()
        .slice(-2)
        .reverse();
      for (const m of months) out.push(path.join(wxFiles, m));
    }
  } catch {  }
  const home = os.homedir();
  for (const rel of ["Desktop", "Downloads"]) {
    const p = path.join(home, rel);
    if (fs.existsSync(p)) out.push(p);
  }
  return [...new Set(out)];
}

export function formatFreshHits(hits: readonly FreshFileHit[]): string {
  if (!hits.length) return "";
  const fmtSize = (b: number) => b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
  const lines = hits.map((h) => {
    const dt = new Date(h.mtimeMs).toLocaleString("zh-CN", { hour12: false });
    return `· ${h.path}（${fmtSize(h.size)}｜${dt}）`;
  });
  return `【近期下载 / 微信收件直查（刚落地、可能尚未入索引）】\n${lines.join("\n")}`;
}

if (/fileFind\.(ts|mjs)$/.test(process.argv[1] ?? "")) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--db");
  const db = at >= 0 ? args[at + 1] : "";
  const q = args.filter((_, i) => i !== at && i !== at + 1).join(" ").trim();
  const dbOk = Boolean(db && initFileIndex(db));
  const indexed = dbOk ? searchFiles(q, 8) : [];
  const indexedPaths = new Set(indexed.map((h) => h.path.toLowerCase()));
  const fresh = searchFreshDirs(q, hotLookupDirs(), 6).filter((h) => !indexedPaths.has(h.path.toLowerCase()));
  if (!dbOk && !fresh.length) {
    process.stdout.write("文件索引打不开（库不在，或者还没扫过）\n");
    process.exit(1);
  }
  const parts: string[] = [];
  if (indexed.length) parts.push(filesBrief(q, indexed));
  if (fresh.length) parts.push(formatFreshHits(fresh));
  process.stdout.write(`${parts.length ? parts.join("\n\n") : filesBrief(q, [])}\n`);
  process.exit(0);
}
