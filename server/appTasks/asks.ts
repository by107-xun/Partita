import fs from "node:fs";
import path from "node:path";
import { bare } from "./check";
import { sourcesIndexPath } from "./folder";
import { appMdHm } from "../timezone";

export interface TaskAsk {
  text: string;
  who?: string;
  status: "open" | "answered" | "skipped";
  answer?: string;
  todoId?: number;
  at: number;
}

const fmt = (ms: number) => appMdHm(ms);

export function parseMissing(handoff: string): { text: string; who?: string }[] {
  const lines = handoff.split(/\r?\n/);
  const out: { text: string; who?: string }[] = [];
  const start = lines.findIndex((l) => /^\s*(?:[-*]|#{1,4})\s*缺的东西/.test(l));
  if (start < 0) return out;
  const asHeading = /^#{1,4}\s/.test(lines[start]);
  const inline = lines[start].split(/[：:]/).slice(1).join("：").trim();
  const items: string[] = inline && !/^[（(]/.test(inline) ? [inline] : [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(l)) break;
    if (!asHeading && /^[-*]\s/.test(l)) break;
    const m = /^\s*(?:\d+[.)、]|[-*·])\s*(.+)$/.exec(l);
    if (m) items.push(m[1].trim());
  }
  for (const raw of items) {
    if (/^[（(]/.test(raw) || /^(无|没有|暂无|—|-)$/.test(raw)) continue;
    const w = /(?:要找|找谁|问谁)[：:]\s*([^，。,；;（()）\s]+)|——\s*找\s*([^，。,；;（()）\s]+)\s*$/.exec(raw);
    const who = w ? (w[1] || w[2]) : undefined;
    const text = raw.replace(/[，。,；;\s]*(?:要找|找谁|问谁)[：:].*$/, "").replace(/\s*——\s*找\s*[^，。,；;（()）\s]+\s*$/, "").replace(/[。.]$/, "").trim();
    if (text) out.push({ text: text.slice(0, 120), ...(who ? { who } : {}) });
  }
  return out;
}

const grams = (s: string) => { const b = bare(s); const g = new Set<string>(); for (let i = 0; i + 1 < b.length; i++) g.add(b.slice(i, i + 2)); return g; };
export function sameAsk(a: string, b: string): boolean {
  if (bare(a) === bare(b)) return true;
  const x = grams(a), y = grams(b);
  if (!x.size || !y.size) return false;
  let n = 0;
  for (const g of x) if (y.has(g)) n++;
  return (2 * n) / (x.size + y.size) >= SAME_ASK_DICE;
}
export const SAME_ASK_DICE = 0.6;

export function mergeAsks(old: readonly TaskAsk[], parsed: readonly { text: string; who?: string }[], now: number): TaskAsk[] {
  const out: TaskAsk[] = [];
  const used = new Set<number>();
  for (const a of old) {
    const k = parsed.findIndex((p, i) => !used.has(i) && sameAsk(a.text, p.text));
    if (k >= 0) used.add(k);
    if (a.status !== "open" || a.todoId) { out.push(a); continue; }
    if (k >= 0) out.push({ ...a, text: parsed[k].text, ...(parsed[k].who ? { who: parsed[k].who } : {}) });
  }
  parsed.forEach((p, i) => { if (!used.has(i)) out.push({ ...p, status: "open", at: now }); });
  return out;
}

export function writeAnswer(folder: string, ask: Pick<TaskAsk, "text">, answer: string, now: number): void {
  const src = sourcesIndexPath(folder);
  fs.mkdirSync(path.dirname(src), { recursive: true });
  let s = fs.existsSync(src) ? fs.readFileSync(src, "utf8") : "# 素材清单\n";
  if (!/^## 主人补的/m.test(s)) s = `${s.replace(/\s*$/, "")}\n\n## 主人补的\n\n他在控制台补的，跟上面的素材一样算出处。\n`;
  s = `${s.replace(/\s*$/, "")}\n- ${fmt(now)} 关于「${ask.text}」：${answer.trim()}\n`;
  fs.writeFileSync(src, s, "utf8");
  appendLog(folder, `主人补了「${ask.text}」（写进了素材清单的「主人补的」）`, now);
}

export function appendLog(folder: string, line: string, now: number): void {
  const f = path.join(folder, "交接.md");
  try { fs.appendFileSync(f, `${fs.existsSync(f) && !fs.readFileSync(f, "utf8").endsWith("\n") ? "\n" : ""}- ${fmt(now)} ${line}\n`, "utf8"); } catch {  }
}

export function readHandoff(folder: string): string {
  try { return fs.readFileSync(path.join(folder, "交接.md"), "utf8"); } catch { return ""; }
}

export function continueInstruction(appTask: string, folder: string, answered: readonly TaskAsk[]): string {
  const got = answered.map((a) => `「${a.text}」`).join("、");
  return `接着办任务文件夹「${folder}」：${appTask}。主人在素材清单（素材/素材清单.md，老文件夹是 素材.md）的「主人补的」里补了${answered.length ? ` ${answered.length} 条（${got}）` : "东西"}。`
    + `先读 交接.md 和素材清单，把现在有出处的【待确认】换成确定内容，还缺的继续留【待确认】；更新 产出 里的东西和 交接.md（做到哪、还缺什么）。`;
}
