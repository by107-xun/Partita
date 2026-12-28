import fs from "node:fs";
import path from "node:path";
import { recluster, alternation, UNKNOWN_SPEAKER } from "./recluster";
import type { Utterance } from "./transcribe";

interface Row extends Utterance { [k: string]: unknown }

export function readRows(file: string): Row[] {
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Row);
}

export function biggestShare(speakers: string[]): number {
  const named = speakers.filter((s) => s !== UNKNOWN_SPEAKER);
  if (!named.length) return 0;
  const n = new Map<string, number>();
  for (const s of named) n.set(s, (n.get(s) ?? 0) + 1);
  return Math.max(...n.values()) / named.length;
}

export function shapeOf(speakers: string[]): string {
  const named = speakers.filter((s) => s !== UNKNOWN_SPEAKER);
  const { flips, longestRun } = alternation(speakers);
  return `${new Set(named).size} 个人｜参与 ${named.length}/${speakers.length} 段｜交替 ${flips} 次`
    + `｜最长游程 ${longestRun}｜最大一簇 ${(biggestShare(speakers) * 100).toFixed(0)}%`;
}

export const MEGA_SHARE = 0.7;
export function megaCluster(speakers: string[]): boolean {
  return biggestShare(speakers) >= MEGA_SHARE;
}

export function isSpeakersReliable(speakers: string[]): boolean {
  const named = speakers.filter((s) => s !== UNKNOWN_SPEAKER);
  if (named.length < 2) return false;
  const counts = new Map<string, number>();
  for (const s of named) counts.set(s, (counts.get(s) ?? 0) + 1);
  if (counts.size < 2) return false;
  const sorted = [...counts.values()].sort((a, b) => b - a);
  const topShare = sorted[0] / named.length;
  if (topShare < MEGA_SHARE) return true;
  const second = sorted[1];
  const secondShare = second / named.length;
  const { flips } = alternation(speakers);
  return topShare < 0.85 && second >= 8 && secondShare >= 0.15 && flips >= 6 && flips / named.length >= 0.18;
}

function main(): void {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const target = args.find((a) => !a.startsWith("--"));
  if (!target) {
    console.error('用法：npm run relabel -- "<文件夹或 _转写.jsonl>" [--write]');
    process.exit(1);
  }
  const files = fs.statSync(target).isDirectory()
    ? fs.readdirSync(target).filter((f) => f.endsWith("_转写.jsonl")).map((f) => path.join(target, f))
    : [target];

  if (!write) console.log("★ 干跑（不动文件）。确认没问题再加 --write。\n");

  for (const file of files) {
    const rows = readRows(file);
    const before = rows.map((r) => r.speaker ?? UNKNOWN_SPEAKER);
    const res = recluster(rows.map((r) => ({ from: r.from, to: r.to, voiceprint: r.voiceprint })));

    console.log(`【${path.basename(file).replace("_转写.jsonl", "")}】${rows.length} 段`);
    console.log(`   改前：${shapeOf(before)}`);
    console.log(`   改后：${shapeOf(res.speakers)}`);
    const mega = megaCluster(res.speakers);
    if (mega) console.log(`   ⚠ 并成一坨了（最大一簇 ${(biggestShare(res.speakers) * 100).toFixed(0)}%），**别信这个结果**`);

    if (!write) { console.log(""); continue; }
    if (mega) { console.log("   ⛔ 并成一坨的不写回 —— 写回去只是把「看着像对话」的假标签坐实\n"); continue; }
    const bak = `${file}.bak`;
    if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
    const out = rows.map((r, i) => JSON.stringify({ ...r, speaker: res.speakers[i] })).join("\n");
    fs.writeFileSync(file, `${out}\n`, "utf8");
    console.log(`   ✔ 写回（原件备份在 ${path.basename(bak)}）\n`);
  }
}

if (process.argv[1]?.endsWith("relabel.ts")) main();
