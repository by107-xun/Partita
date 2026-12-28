import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { cloudJudge } from "./llm";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { type DshTrail, readDshTrail } from "./dshTrail";
import { DOC_EXTS, gramsOf } from "./fileIndexCore";
import { getAppTimeZone } from "./timezone";

export interface HabitRule { scene: string; where: string; naming: string; why: string; evidence: string[] }
export interface HabitCard { at: number; folders: number; rules: HabitRule[] }

const DATE_FORMATS: [string, RegExp][] = [
  ["2026-10-21", /20\d\d-\d{1,2}-\d{1,2}/], ["2026.10.21", /20\d\d\.\d{1,2}\.\d{1,2}/], ["20261021", /20\d\d[01]\d[0-3]\d/],
  ["2026年10月", /20\d\d年\d{1,2}月/], ["10月21日", /\d{1,2}月\d{1,2}日/], ["1021", /(?<!\d)[01]\d[0-3]\d(?!\d)/],
];
const VERSION = /(终版|最终|定稿|修改稿|修订|改稿|初稿|二稿|第[一二三四五\d]+版|[vV]\d+(\.\d+)?|\(\d\)|（\d）|_改|-改)/;
export function namingTraits(names: readonly string[]): string {
  const stems = names.map((n) => n.replace(/\.[A-Za-z0-9]{1,6}$/, ""));
  if (!stems.length) return "";
  const n = stems.length;
  const bits: string[] = [];
  const dated = DATE_FORMATS.map(([label, re]) => [label, stems.filter((s) => re.test(s)).length] as const).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  const anyDate = stems.filter((s) => DATE_FORMATS.some(([, re]) => re.test(s))).length;
  bits.push(anyDate ? `${anyDate}/${n} 个带日期（最多的写法像「${dated[0][0]}」）` : "都不带日期");
  const ver = stems.filter((s) => VERSION.test(s)).length;
  if (ver) bits.push(`${ver}/${n} 个标了版本（${[...new Set(stems.map((s) => VERSION.exec(s)?.[0]).filter(Boolean))].slice(0, 3).join("、")}）`);
  const seps = (["_", "-", " "] as const).map((c) => [c, stems.filter((s) => s.includes(c)).length] as const).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  if (seps.length) bits.push(`分隔多用「${seps[0][0] === " " ? "空格" : seps[0][0]}」（${seps[0][1]}/${n}）`);
  const cjk = stems.filter((s) => /[㐀-鿿]/.test(s)).length;
  bits.push(cjk === n ? "全是中文名" : cjk === 0 ? "全是英文 / 数字名" : `${cjk}/${n} 个中文名`);
  return bits.join("；");
}

const PROJECT_MARKS = [".git", "package.json", "Cargo.toml", "pyproject.toml", "go.mod", "pom.xml"];
const MAX_PROJECT_CACHE = 5000;
const projectCache = new Map<string, boolean>();
function cacheProject(dir: string, val: boolean): void {
  if (projectCache.size >= MAX_PROJECT_CACHE && !projectCache.has(dir)) projectCache.clear();
  projectCache.set(dir, val);
}
export function inCodeProject(dir: string): boolean {
  let d = dir;
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) {
    const hit = projectCache.get(d);
    if (hit !== undefined) { for (const x of seen) cacheProject(x, hit); return hit; }
    seen.push(d);
    if (PROJECT_MARKS.some((m) => fs.existsSync(path.join(d, m)))) { for (const x of seen) cacheProject(x, true); return true; }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  for (const x of seen) cacheProject(x, false);
  return false;
}
interface Sample { folder: string; traits: string; files: { name: string; at: string; head: string }[] }
const SAMPLE_FOLDERS = 30, SAMPLE_FILES = 6;
const day = (ms: number) => new Date(ms).toLocaleDateString("zh-CN", { timeZone: getAppTimeZone() });
export function pickHabitSamples(db: Database.Database, trails: readonly DshTrail[] = readDshTrail()): Sample[] {
  const byDsh = new Set(trails.flatMap((t) => t.paths.map((p) => p.toLowerCase())));
  const roots = (db.prepare("SELECT label FROM roots WHERE decision = 'in' AND role = 'active'").all() as { label: string }[]).map((r) => r.label);
  if (!roots.length) return [];
  const folders = db.prepare(`SELECT fo.id, fo.path, max(max(f.mtime, coalesce(f.opened_at, 0))) last, count(f.id) n,
      sum(f.ext IN (${DOC_EXTS.map(() => "?").join(",")}, 'doc', 'xls', 'ppt', 'wps')) d
    FROM folders fo JOIN files f ON f.folder_id = fo.id
    WHERE fo.owner IN ('mine', 'likely') AND fo.root IN (${roots.map(() => "?").join(",")}) GROUP BY fo.id HAVING d >= 2 AND d * 3 >= n
    ORDER BY fo.owner = 'mine' DESC, last DESC LIMIT ?`).all(...DOC_EXTS, ...roots, SAMPLE_FOLDERS * 5) as { id: number; path: string }[];
  const picked = folders.filter((fo) => !inCodeProject(fo.path)).slice(0, SAMPLE_FOLDERS);
  const filesOf = db.prepare(`SELECT f.name, f.mtime, f.opened_at, c.body FROM files f LEFT JOIN contents c ON c.file_id = f.id
    WHERE f.folder_id = ? ORDER BY f.ext IN (${DOC_EXTS.map(() => "?").join(",")}) DESC, max(f.mtime, coalesce(f.opened_at, 0)) DESC LIMIT 60`);
  return picked.map((fo) => {
    const all = (filesOf.all(fo.id, ...DOC_EXTS) as { name: string; mtime: number; opened_at: number | null; body: string | null }[])
      .filter((f) => !byDsh.has(path.join(fo.path, f.name).toLowerCase()));
    return {
      folder: fo.path,
      traits: namingTraits(all.map((f) => f.name)),
      files: all.slice(0, SAMPLE_FILES).map((f) => ({ name: f.name, at: day(Math.max(f.mtime, f.opened_at ?? 0)), head: (f.body ?? "").replace(/\s+/g, " ").slice(0, 100) })),
    };
  }).filter((s) => s.files.length >= 2);
}

const SYSTEM = [
  "你在帮一个桌面助手了解主人平常怎么放文件、怎么起名。下面是主人自己建的几个文件夹，每个附上：代码数出来的命名规律、几份文件（名字、日期、开头一小段内容）。",
  "请总结主人的习惯，重点是【为什么】：什么场景、什么内容的东西，他放在哪、怎么起名，为什么这么起（比如要发给别人所以带姓名和日期、改了好几轮所以标版本）。",
  "只根据给你的样本说，不要编；样本少、看不出规律的就不写。最多 10 条。",
  "只输出 JSON：{ \"rules\": [ { \"scene\": \"什么场景 / 什么内容的东西\", \"where\": \"放在哪（写样本里的文件夹路径，或它们共同的上一层）\", \"naming\": \"名字长什么样（用一个像样本的例子）\", \"why\": \"为什么这么放 / 这么起名\", \"evidence\": [\"样本里的文件名，一到三个，原样抄\"] } ] }",
  "不要输出 Markdown。",
].join("\n");

export function checkRules(raw: unknown, samples: readonly Sample[]): HabitRule[] {
  const rules = (raw as { rules?: unknown })?.rules;
  if (!Array.isArray(rules)) return [];
  const names = new Set(samples.flatMap((s) => s.files.map((f) => f.name)));
  const dirs = samples.map((s) => s.folder.toLowerCase());
  const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
  return rules.flatMap((r: Record<string, unknown>) => {
    const evidence = (Array.isArray(r.evidence) ? r.evidence : []).map((e) => str(e, 200)).filter((e) => names.has(e)).slice(0, 3);
    const where = str(r.where, 200).replace(/[\\/]+$/, "");
    const whereOk = where && dirs.some((d) => d === where.toLowerCase() || d.startsWith(`${where.toLowerCase()}\\`) || d.startsWith(`${where.toLowerCase()}/`));
    if (!evidence.length || !whereOk) return [];
    return [{ scene: str(r.scene, 60), where, naming: str(r.naming, 80), why: str(r.why, 100), evidence }];
  }).filter((r) => r.scene).slice(0, 10);
}

function cardFile(): string { return dataPath("file-habits.json"); }
export function habitCard(): HabitCard | null {
  try { const j = JSON.parse(fs.readFileSync(cardFile(), "utf8")) as HabitCard; return Array.isArray(j.rules) ? j : null; } catch { return null; }
}

const REDO_MS = 7 * 24 * 3600_000;
let making = false;
export function habitsMaking(): boolean { return making; }
export async function refreshHabits(db: Database.Database, force = false, ask = cloudJudge): Promise<HabitCard | null> {
  const old = habitCard();
  if (making || privacyOn() || (!force && old && Date.now() - old.at < REDO_MS)) return old;
  const samples = pickHabitSamples(db);
  if (samples.length < 2) return old;
  making = true;
  try {
    const user = samples.map((s, i) => `【${i + 1}】${s.folder}\n命名规律（代码数的）：${s.traits}\n${s.files.map((f) => `- ${f.name}（${f.at}）${f.head ? `：${f.head}` : ""}`).join("\n")}`).join("\n\n");
    const raw = await ask({ system: SYSTEM, user, temperature: 0.2, maxTokens: 3500 });
    const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    const rules = checkRules(JSON.parse(json), samples);
    const card: HabitCard = { at: Date.now(), folders: samples.length, rules };
    fs.writeFileSync(`${cardFile()}.tmp`, JSON.stringify(card, null, 2), "utf8");
    fs.renameSync(`${cardFile()}.tmp`, cardFile());
    console.log(`[文件习惯] 看了 ${samples.length} 个他的文件夹，总结出 ${rules.length} 条（模型写了的、举不出真文件的已丢掉）`);
    return card;
  } catch (e) {
    console.warn("[文件习惯] 这次没总结成（下次再来）：", e instanceof Error ? e.message : e);
    return old;
  } finally { making = false; }
}

export function habitsFor(task: string, rules: readonly HabitRule[]): HabitRule[] {
  const want = new Set(gramsOf(task).split(" ").filter((g) => g.length >= 2));
  const score = (r: HabitRule) => gramsOf(`${r.scene} ${r.naming} ${r.why}`).split(" ").filter((g) => want.has(g)).length;
  const scored = rules.map((r) => ({ r, s: score(r) })).sort((a, b) => b.s - a.s);
  const hit = scored.filter((x) => x.s > 0).slice(0, 3).map((x) => x.r);
  return hit.length ? hit : rules.slice(0, 2);
}
export function habitsBlock(task: string): string {
  const card = habitCard();
  if (!card?.rules.length || privacyOn()) return "";
  const picked = habitsFor(task, card.rules);
  return [`【他平常怎么放、怎么起名】（出处：文件索引从他自己的文件夹里看出来的，${new Date(card.at).toLocaleDateString("zh-CN", { timeZone: getAppTimeZone() })} 总结）`,
    ...picked.map((r) => `- ${r.scene} → 放在 ${r.where}，名字像「${r.naming}」（${r.why}；例：${r.evidence.join("、")}）`),
    "他这次没说放哪、叫什么的话，就照这个来：在工作目录里按他的习惯建文件夹、起名字，汇报时说清放哪了、按的哪条习惯。他说了的就听他的。",
  ].join("\n");
}

