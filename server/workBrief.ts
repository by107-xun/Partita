import fs from "node:fs";

export function namedPlaceIn(goal: string, exists: (p: string) => boolean = diskHas): string {
  const text = String(goal || "");
  const at = text.search(/(?<![A-Za-z0-9])[A-Za-z]:[\\/]/);
  if (at < 0) return "";
  const tidy = (p: string) => {
    const q = p.replace(/[.,;:!?'"`)\]}]+$/, "").replace(/[\\/]+$/, "").replace(/\//g, "\\");
    return q.split("\\").filter(Boolean).length >= 2 ? q : "";
  };
  const close = OPEN_QUOTE[text[at - 1] ?? ""];
  if (close) {
    const end = text.indexOf(close, at);
    if (end > at) return tidy(text.slice(at, end).trim());
  }
  const raw = text.slice(at).match(/^[A-Za-z]:[\\/][^"'<>|*?，。；：、！？（）()【】「」“”‘’『』《》\n\r]*/)?.[0] ?? "";
  const segs = raw.slice(3).split(/[\\/]/);
  let p = raw.slice(0, 2);
  let onDisk = true;
  for (const seg of segs) {
    if (onDisk) {
      if (seg && exists(`${p}\\${seg}`)) { p += `\\${seg}`; continue; }
      let hit = "";
      for (let n = seg.length - 1; n > 0; n--) {
        if (!wordBoundary(seg, n)) continue;
        const cut = seg.slice(0, n).trimEnd();
        if (cut && exists(`${p}\\${cut}`)) { hit = cut; break; }
      }
      if (hit) { p += `\\${hit}`; break; }
      onDisk = false;
    }
    const head = seg.match(/^[^\s\u4e00-\u9fff]*/)?.[0] ?? "";
    if (head) p += `\\${head}`;
    if (head !== seg) break;
  }
  return tidy(p);
}

const OPEN_QUOTE: Readonly<Record<string, string>> = { '"': '"', "'": "'", "「": "」", "“": "”", "『": "』", "‘": "’", "《": "》" };
const CJK = /[\u4e00-\u9fff]/;
function wordBoundary(s: string, n: number): boolean {
  const a = s[n - 1], b = s[n];
  return /\s/.test(b) || CJK.test(a) || CJK.test(b);
}
function diskHas(p: string): boolean {
  try { return fs.existsSync(p); } catch { return false; }
}

export function carryPlaceOver(want: string, said: string, lastGoal: string, sameTarget: boolean): string {
  if (!sameTarget) return want;
  if (MENTIONS_A_PLACE.test(want) || MENTIONS_A_PLACE.test(said)) return want;
  const place = namedPlaceIn(lastGoal);
  if (!place) return want;
  return `${want}（放在 ${place}，跟上一次同一个地方）`;
}

const MENTIONS_A_PLACE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/]|桌面/;

export function briefHead(said: string, want: string): string {
  const q = String(said || "").trim().replace(/\s+/g, " ");
  const w = String(want || "").trim();
  if (!q || q === w) return w ? `${w}\n` : "";
  return `主人原话：「${q}」\n`
    + `（你的理解：${w}）\n`
    + `⚠ 两边对不上时**以原话为准**——理解只是帮你想起上下文，不是任务书。\n`;
}

export function observedBlockForWork(observed: readonly string[], ownerMatters: readonly string[]): string {
  const o = observed.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3);
  const m = ownerMatters.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3);
  if (!o.length && !m.length) return "";
  return "【可能相关的见闻（桌宠从他电脑里听到 / 看到的：机器听写 + 本机小模型总结，可能听错。只当线索 —— 用到的要说清出处，跟他的话对不上、拿不准就别当事实写进结果）】\n"
    + o.map((x) => `· ${x}\n`).join("")
    + (m.length ? `· 记下的「他的事」：${m.join("；")}\n` : "");
}

export const WORK_TRANSCRIPT_MAX_CHARS = 8000;

export function transcriptForWork(
  pieces: readonly { atMs: number; text: string; self?: boolean }[],
  label: string,
  hm: (ms: number) => string,
  maxChars = WORK_TRANSCRIPT_MAX_CHARS,
): string {
  const lines = pieces.map((p) => `[${hm(p.atMs)}] ${p.self ? "他：" : ""}${String(p.text || "").trim()}`).filter((l) => !/\]\s*(他：)?$/.test(l));
  if (!lines.length) return "";
  let used = 0, n = 0;
  for (const l of lines) { if (used + l.length + 1 > maxChars && n > 0) break; used += l.length + 1; n++; }
  const rest = lines.slice(n).reduce((s, l) => s + l.length + 1, 0);
  return `【那一段的原始转写：${label}（机器听写，有错字、说话人没分开，标「他：」的是他自己说的；要引用就照原文、标明是转写）】\n`
    + lines.slice(0, n).join("\n") + "\n"
    + (rest > 0 ? `（后面还有约 ${rest} 字没放进来 —— 这不是整场的全部）\n` : "");
}

export function situationBlock(doing: string, goals: readonly string[]): string {
  const d = String(doing || "").trim();
  const g = goals.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3);
  if (!d && !g.length) return "";
  return "【他眼下的情况（桌宠自己看出来的，只用来弄懂他话里的「那个 / 这事」指什么；不是任务 —— 他没提的别顺手去办，跟原话对不上以原话为准）】\n"
    + (d ? `· 他此刻在：${d}\n` : "")
    + (g.length ? `· 他这阵子在忙 / 在关心：${g.join("；")}\n` : "");
}
