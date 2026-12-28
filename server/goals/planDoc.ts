import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DONE = /✅|☑|✔|\[[xX]\]|（已完成）|\(done\)|【已完成】|~~[^~]+~~/;
const OPEN = /\[ \]|⬜|☐/;
const SKIP = /暂缓|远期|先不做|不做了|搁置|待讨论|以后再|旧版|作废|废弃|备忘|对照|参考|附录/;

export interface PlanItem {
  line: number;
  kind: "h" | "li";
  level: number;
  key: string;
  done: boolean;
  open: boolean;
  parent: number;
  block: number;
}

export function itemKey(line: string): string {
  return line.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s*)?|\d+[.)]\s+)/, "").replace(/\s+/g, "").slice(0, 80);
}

export function shortTitle(key: string): string {
  const t = key.replace(new RegExp(DONE.source, "g"), "").replace(/[⬜☐*`]/g, "").replace(/\[ \]/g, "").trim()
    .replace(/^([A-Za-z\d·.]{1,5})[：:]/, "$1 ");
  const cut = t.split(/[：:（(]/)[0].trim();
  return (cut.length >= 2 ? cut : t).slice(0, 20);
}

export function planItems(md: string): PlanItem[] {
  const out: PlanItem[] = [];
  const heads: number[] = [];
  let fence = false;
  let block = 0;
  md.split(/\r?\n/).forEach((raw, line) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; block++; return; }
    if (fence) return;
    const h = raw.match(/^(#{1,6})\s+\S/);
    const li = raw.match(/^(\s*)([-*+]|\d+[.)])\s+\S/);
    if (!h && !li) {
      if (/^\S/.test(raw)) block++;
      return;
    }
    if (h) block++;
    const key = itemKey(raw);
    if (!key) return;
    const item: PlanItem = { line, kind: h ? "h" : "li", level: h ? h[1].length : li![1].replace(/\t/g, "  ").length, key, done: DONE.test(raw), open: OPEN.test(raw), parent: -1, block: h ? 0 : block };
    if (h) {
      heads.length = item.level - 1;
      for (let l = item.level - 2; l >= 0; l--) if (heads[l] !== undefined) { item.parent = heads[l]; break; }
      heads[item.level - 1] = out.length;
    } else {
      for (let i = out.length - 1; i >= 0; i--) {
        const p = out[i];
        if (p.kind === "h") { item.parent = i; break; }
        if (p.level < item.level) { item.parent = i; break; }
      }
    }
    out.push(item);
  });
  return out;
}

const groupOf = (x: PlanItem) => `${x.parent}|${x.kind}|${x.level}|${x.block}`;

export function pendingNear(items: readonly PlanItem[], newlyDone: readonly string[]): { done: string[]; pending: string[] } {
  const want = new Set(newlyDone);
  const hit = items.map((it, i) => ({ it, i })).filter(({ it }) => it.done && want.has(it.key));
  const done: string[] = [], pending: string[] = [];
  const seenGroups = new Set<string>();
  for (const { it } of hit) {
    done.push(shortTitle(it.key));
    const g = groupOf(it);
    if (seenGroups.has(g)) continue;
    seenGroups.add(g);
    const sibs = items.map((x, i) => ({ x, i })).filter(({ x }) => groupOf(x) === g);
    const lastDone = Math.max(...hit.filter(({ it: h }) => groupOf(h) === g).map(({ i }) => i));
    for (const { x, i } of sibs) if (i > lastDone && !x.done && !SKIP.test(x.key)) pending.push(shortTitle(x.key));
  }
  return { done: [...new Set(done)], pending: [...new Set(pending)] };
}

export function bareKey(key: string): string {
  return key.replace(/✅|☑|✔|\[[ xX]\]|（已完成）|\(done\)|【已完成】|⬜|☐/g, "").replace(/~~/g, "");
}

export function newlyDoneFromDiff(diff: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const removed = new Map<string, Set<string>>();
  const added: { file: string; key: string }[] = [];
  let file = "";
  for (const l of diff.split(/\r?\n/)) {
    const f = l.match(/^\+\+\+ b\/(.+)$/);
    if (f) { file = f[1]; continue; }
    if (/^--- /.test(l) || /^\+\+\+ /.test(l) || !file) continue;
    if (l.startsWith("-") && !DONE.test(l)) {
      const k = bareKey(itemKey(l.slice(1)));
      if (k) (removed.get(file) ?? removed.set(file, new Set()).get(file)!).add(k);
    } else if (l.startsWith("+") && DONE.test(l)) {
      const k = itemKey(l.slice(1));
      if (k) added.push({ file, key: k });
    }
  }
  for (const a of added) if (removed.get(a.file)?.has(bareKey(a.key))) out.set(a.file, [...(out.get(a.file) ?? []), a.key]);
  return out;
}

export interface PlanProgress { doc: string; done: string[]; pending: string[] }

export function repoPlan(dir: string, sinceMs: number): PlanProgress[] {
  if (!dir) return [];
  try {
    const opt = { cwd: dir, encoding: "utf8" as const, timeout: 2000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] as ["ignore", "pipe", "ignore"] };
    const md = ["--", "*.md", "*.markdown"];
    const since = `--since=${Math.floor(sinceMs / 1000)}`;
    const diff = execFileSync("git", ["-c", "core.quotepath=off", "log", since, "-p", "-U0", "--format=", ...md], opt)
      + execFileSync("git", ["-c", "core.quotepath=off", "diff", "HEAD", "-U0", ...md], opt);
    const out: PlanProgress[] = [];
    for (const [file, keys] of newlyDoneFromDiff(diff)) {
      let text = "";
      try { text = fs.readFileSync(path.join(dir, file), "utf8"); } catch { continue; }
      const r = pendingNear(planItems(text), keys);
      if (r.done.length) out.push({ doc: path.basename(file), ...r });
    }
    return out;
  } catch { return []; }
}

export function planClause(ps: readonly PlanProgress[]): string {
  const p = ps.filter((x) => x.pending.length).sort((a, b) => b.pending.length - a.pending.length)[0];
  if (!p) return "";
  const q = (ts: readonly string[], n: number) => ts.slice(0, n).map((t) => `「${t}」`).join("") + (ts.length > n ? ` 等 ${ts.length} 项` : "");
  return `${p.doc} 里刚勾了${q(p.done, 2)}，同一批还有${q(p.pending, 3)}没勾`;
}
