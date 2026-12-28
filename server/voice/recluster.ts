import { cosine } from "../vecMath";

export const MIN_CLUSTER_SEC = 2.0;
export const MERGE_AT = 0.30;
export const UNKNOWN_SPEAKER = "";

export interface Seg { from: number; to: number; voiceprint: number[] | null }

export { cosine };

export function agglomerate(items: number[][], thr: number): number[] {
  const clusters = items.map((_, i) => [i]);
  for (;;) {
    let best = -1, bi = -1, bj = -1;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        let s = 0;
        for (const a of clusters[i]) for (const b of clusters[j]) s += cosine(items[a], items[b]);
        s /= clusters[i].length * clusters[j].length;
        if (s > best) { best = s; bi = i; bj = j; }
      }
    }
    if (bi < 0 || best < thr) break;
    clusters[bi] = clusters[bi].concat(clusters[bj]);
    clusters.splice(bj, 1);
  }
  const label = new Array<number>(items.length).fill(-1);
  clusters.forEach((c, k) => c.forEach((i) => { label[i] = k; }));
  return label;
}

export interface ReclusterResult {
  speakers: string[];
  count: number;
  used: number;
  total: number;
}

export function recluster(
  segs: Seg[],
  minSec = MIN_CLUSTER_SEC,
  thr = MERGE_AT,
): ReclusterResult {
  const idx: number[] = [];
  const vs: number[][] = [];
  segs.forEach((s, i) => {
    if (s.voiceprint && s.to - s.from >= minSec) { idx.push(i); vs.push(s.voiceprint); }
  });
  const speakers = new Array<string>(segs.length).fill(UNKNOWN_SPEAKER);
  if (vs.length < 2) return { speakers, count: vs.length, used: vs.length, total: segs.length };
  const lab = agglomerate(vs, thr);
  idx.forEach((si, k) => { speakers[si] = `spk${lab[k]}`; });
  return { speakers, count: new Set(lab).size, used: vs.length, total: segs.length };
}

export function alternation(speakers: string[]): { flips: number; longestRun: number } {
  const xs = speakers.filter((s) => s !== UNKNOWN_SPEAKER);
  let flips = 0, run = 1, longestRun = 1;
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] === xs[i - 1]) { run++; longestRun = Math.max(longestRun, run); }
    else { run = 1; flips++; }
  }
  return { flips, longestRun };
}
