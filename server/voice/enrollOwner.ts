import fs from "node:fs";
import path from "node:path";
import { cosine } from "../speaker";
import { dataPath } from "../paths";

export const OFFLINE_PROFILE = dataPath("owner-voiceprint-offline.json");

export const ENROLL_SOURCES = dataPath("owner-voiceprint-offline.sources.json");

export function loadOfflineOwner(): Float32Array | null {
  try { return new Float32Array(JSON.parse(fs.readFileSync(OFFLINE_PROFILE, "utf8")) as number[]); } catch { return null; }
}

interface Row { from: number; to: number; ownerSim: number | null; voiceprint: number[] | null; text: string }

const mmss = (sec: number): string =>
  `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

export function readRows(file: string): Row[] {
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as Row);
}

export function meanPrint(vs: number[][]): Float32Array {
  const dim = vs[0].length;
  const out = new Float32Array(dim);
  for (const v of vs) {
    let n = 0;
    for (const x of v) n += x * x;
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < dim; i++) out[i] += v[i] / n;
  }
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < dim; i++) out[i] /= n;
  return out;
}

export function pickByMarks(rows: Row[], marks: string[]): { row: Row; mark: string }[] {
  const out: { row: Row; mark: string }[] = [];
  for (const mark of marks) {
    const m = /^(\d+):(\d+)$/.exec(mark.trim());
    const sec = m ? Number(m[1]) * 60 + Number(m[2]) : Number(mark);
    if (!Number.isFinite(sec)) continue;
    let best: Row | null = null, bestD = Infinity;
    for (const r of rows) {
      const d = Math.abs(r.from - sec);
      if (d < bestD && d <= 2 && r.voiceprint) { best = r; bestD = d; }
    }
    if (best) out.push({ row: best, mark });
    else console.log(`  ⚠ ${mark} 附近没找到带声纹的段，跳过`);
  }
  return out;
}

function stats(xs: number[]): string {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.max(0, Math.min(s.length - 1, Math.ceil(p * s.length) - 1))];
  return `最高 ${s[s.length - 1].toFixed(3)}｜99% ${q(0.99).toFixed(3)}｜95% ${q(0.95).toFixed(3)}｜中位 ${q(0.5).toFixed(3)}`;
}

function score(files: string[], print: Float32Array, enrolledFrom?: Set<number>): void {
  for (const f of files) {
    if (!fs.existsSync(f)) { console.log(`  （${path.basename(f)} 不在，跳过）`); continue; }
    const rows = readRows(f).filter((r) => r.voiceprint);
    if (!rows.length) continue;
    const sims = rows.map((r) => ({ r, sim: cosine(new Float32Array(r.voiceprint!), print) }));
    const fair = enrolledFrom ? sims.filter(({ r }) => !enrolledFrom.has(r.from)) : sims;
    console.log(`\n  【${path.basename(f).replace("_转写.jsonl", "")}】${fair.length} 段`
      + (enrolledFrom && fair.length !== sims.length ? `（已排掉用来录声纹的 ${sims.length - fair.length} 段）` : ""));
    console.log(`    旧声纹：${stats(rows.map((r) => r.ownerSim ?? 0))}`);
    console.log(`    新声纹：${stats(fair.map((x) => x.sim))}`);
    const top = [...fair].sort((a, b) => b.sim - a.sim).slice(0, 5);
    for (const { r, sim } of top) console.log(`      ${mmss(r.from)}  ${sim.toFixed(3)}  ${r.text.slice(0, 24)}`);
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const scoreOnly = args.includes("--score");
  const ai = args.indexOf("--at");
  const marks = ai >= 0 ? (args[ai + 1] ?? "").split(",").map((x) => x.trim()).filter(Boolean) : [];
  const files = args.filter((a, i) => !a.startsWith("--") && i !== ai + 1);

  if (scoreOnly) {
    if (!fs.existsSync(OFFLINE_PROFILE)) { console.error(`还没录过这个域的声纹（${OFFLINE_PROFILE}）`); process.exit(1); }
    const print = new Float32Array(JSON.parse(fs.readFileSync(OFFLINE_PROFILE, "utf8")) as number[]);
    score(files, print);
    return;
  }
  if (!files[0] || !marks.length) {
    console.error('用法：npm run owner:enroll -- "<…_转写.jsonl>" --at 27:58,28:17,…');
    process.exit(1);
  }
  const rows = readRows(files[0]);
  const picked = pickByMarks(rows, marks);
  if (!picked.length) { console.error("一段都没挑中，不录"); process.exit(1); }
  const add = args.includes("--add");
  let before: number[][] = [];
  if (add) {
    try { before = JSON.parse(fs.readFileSync(ENROLL_SOURCES, "utf8")) as number[][]; } catch { before = []; }
    console.log(`  ＋ 追加档：已有 ${before.length} 段样本，这次再加 ${picked.length} 段`);
  }
  console.log(`★ 拿这 ${picked.length} 段重录「手机裤兜」这个域的主人声纹：`);
  for (const { row, mark } of picked) {
    console.log(`  ${mark} → ${mmss(row.from)}  旧相似度 ${row.ownerSim}  ${row.text.slice(0, 26)}`);
  }
  const samples = before.concat(picked.map(({ row }) => row.voiceprint!));
  const print = meanPrint(samples);
  fs.writeFileSync(OFFLINE_PROFILE, JSON.stringify(Array.from(print)), "utf8");
  fs.writeFileSync(ENROLL_SOURCES, JSON.stringify(samples), "utf8");
  console.log(`  声纹由 ${samples.length} 段样本算出来`);
  console.log(`\n  → 存到 ${OFFLINE_PROFILE}`);
  console.log("  ⚠ 线上那份 owner-voiceprint.json 一个字节没动（近场是另一个域）");

  const dir = path.dirname(files[0]);
  const all = fs.readdirSync(dir).filter((f) => f.endsWith("_转写.jsonl")).map((f) => path.join(dir, f));
  console.log("\n★ 用新声纹重新打分（★★ 用来录声纹的那几段已排掉，否则是循环论证）：");
  score(all, print, new Set(picked.map(({ row }) => row.from)));
  console.log("\n⚠ 最要紧的一栏是【主人确认没说话】那份录音的『新声纹』——");
  console.log("   那是完全独立的负例，它涨上去就说明新声纹在乱认人。");
}

if (process.argv[1]?.endsWith("enrollOwner.ts")) main();
