import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";

export interface DshTrail { start: number; end: number; cwd: string; paths: string[] }
const KEEP = 300;
function trailFile(): string { return dataPath("dsh-trail.jsonl"); }

export function noteDshRun(t: DshTrail): void {
  try {
    const lines = fs.existsSync(trailFile()) ? fs.readFileSync(trailFile(), "utf8").split(/\r?\n/).filter(Boolean) : [];
    lines.push(JSON.stringify({ ...t, paths: t.paths.slice(0, 200) }));
    fs.writeFileSync(`${trailFile()}.tmp`, `${lines.slice(-KEEP).join("\n")}\n`, "utf8");
    fs.renameSync(`${trailFile()}.tmp`, trailFile());
  } catch (e) { console.warn("[dsh足迹] 记不下来（不影响干活）：", e instanceof Error ? e.message : e); }
}

export function readDshTrail(): DshTrail[] {
  try {
    return fs.readFileSync(trailFile(), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as DshTrail)
      .filter((t) => Number.isFinite(t.start) && Number.isFinite(t.end) && typeof t.cwd === "string" && Array.isArray(t.paths));
  } catch { return []; }
}

const under = (child: string, parent: string) => {
  const c = path.resolve(child).toLowerCase(), p = path.resolve(parent).toLowerCase().replace(/[\\/]+$/, "");
  return c === p || c.startsWith(`${p}\\`) || c.startsWith(`${p}/`);
};
export function madeByDsh(dir: string, bornAt: number, trails: readonly DshTrail[], slackMs = 60_000): DshTrail | null {
  for (const t of trails) {
    if (bornAt < t.start - slackMs || bornAt > t.end + slackMs) continue;
    if (under(dir, t.cwd) || t.paths.some((p) => under(path.resolve(t.cwd, p), dir))) return t;
  }
  return null;
}
