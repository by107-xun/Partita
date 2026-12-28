import fs from "node:fs";
import { cnToNum } from "../judge/todoJudge";
import { ollamaNativeChat } from "../modelRouter";
import { privateJudge } from "../llm";
import { privateViaCloudOn, localJudgeOn } from "../localModel";
import { addEpisode } from "../memory";
import { embedEpisode } from "../memoryVec";
import { privacyOn } from "../privacy";
import { decideCanSend } from "../privacyGate";
import { groundPoint, whenNote } from "../screenrec/logic";
import { analyzeFrameLocal } from "../vision";
import { CHANNELS } from "./channels";
import { recordObserved } from "./store";
import { appDayKey } from "../timezone";

export interface FrameJob { file: string; atMs: number; app: string; title: string; category: string; categorySince: number }

export const LOOK_CATEGORIES: ReadonlySet<string> = new Set(["看文档/办公", "看图片", "上网"]);
export const BROWSER_CONTENT_ACTIVITIES: ReadonlySet<string> = new Set(["看文档/办公"]);
export const SCREEN_LOOK = {
  STABLE_MS: 60_000,
  PER_TITLE_GAP_MS: 2 * 60_000,
  MAX_PER_HOUR: 20,
  QUEUE_MAX: 3,
  NOW_TTL_MS: 10 * 60_000,
  MIN_COVER: 0.3,
} as const;

const SELF_CONSOLE_TITLE_RE = /(?:Partita\s*(?:管理台|控制台)|localhost:\d+\/admin\.html)/i;

export function shouldLook(job: FrameJob, lastLookByTitle: ReadonlyMap<string, number>, looksAt: readonly number[], now: number): boolean {
  if (!LOOK_CATEGORIES.has(job.category) || !job.title.trim()) return false;
  if (SELF_CONSOLE_TITLE_RE.test(job.title)) return false;
  if (now - job.categorySince < SCREEN_LOOK.STABLE_MS) return false;
  const last = lastLookByTitle.get(job.title);
  if (last !== undefined && now - last < SCREEN_LOOK.PER_TITLE_GAP_MS) return false;
  return looksAt.filter((t) => now - t < 3_600_000).length < SCREEN_LOOK.MAX_PER_HOUR;
}

export function groundedFacts(facts: readonly string[], text: string, title: string): string[] {
  const src = `${title}\n${text}`;
  return facts.map((f) => f.trim().replace(/[。；;，,\s]+$/, "")).filter((f) => f.length >= 4)
    .filter((f) => groundPoint(f, src, cnToNum, SCREEN_LOOK.MIN_COVER).ok
      || ((f.match(/[A-Za-z]{3,}/g) ?? []).length >= 2 && groundPoint(f, src, cnToNum, 0).ok))
    .slice(0, 3);
}

const SUMMARY_SYS = `下面是主人电脑屏幕上正在看的资料里能看清的字（机器从截图里抄的，可能缺字）。
规矩：
- points：最多 3 条，这一页讲了什么要点，每条不超过 40 字（英文不超过 25 个词）。只根据这些字写，没有的一个字都不许补。
- 用下面指定的语言写，尽量用原文里的词；数字、命令、代码照原样写。
- 只有目录、按钮、菜单这种界面字、没有正文的，给空数组。`;

export function docLanguage(text: string): "中文" | "英文" {
  const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, "");
  const cjk = (letters.match(/[一-龥]/g) ?? []).length;
  return letters.length && cjk / letters.length >= 0.3 ? "中文" : "英文";
}

export async function summarizeScreenText(text: string, title: string): Promise<string[]> {
  try {
    const raw = await ollamaNativeChat({
      slot: "extract",
      localOnly: true,
      format: { type: "object", properties: { points: { type: "array", items: { type: "string" }, maxItems: 3 } }, required: ["points"] },
      temperature: 0,
      maxTokens: 300,
      timeoutMs: 60_000,
      messages: [
        { role: "system", content: `${SUMMARY_SYS}\n- 这份资料是${docLanguage(text)}，points 用${docLanguage(text)}写。` },
        { role: "user", content: `窗口：${title}\n抄下来的字：\n${text}` },
      ],
    });
    const j = JSON.parse(raw || "{}") as { points?: unknown };
    const cap = (p: string) => p.slice(0, (p.match(/[一-龥]/g) ?? []).length * 2 >= p.length ? 60 : 160);
    return Array.isArray(j.points) ? j.points.filter((p): p is string => typeof p === "string").map((p) => cap(p.trim())) : [];
  } catch { return []; }
}

const queue: FrameJob[] = [];
const lastLookByTitle = new Map<string, number>();
const looksAt: number[] = [];
const recordedToday = new Set<string>();
let busy = false;
let seenNow: { title: string; summary: string; at: number } | null = null;
const refinedByTitle = new Map<string, { activity: string; at: number }>();

export function refinedActivityFor(title: string, now = Date.now()): string {
  const r = refinedByTitle.get(title);
  return r && now - r.at < SCREEN_LOOK.NOW_TTL_MS ? r.activity : "";
}

export function screenSeenFor(title: string, now = Date.now()): string {
  return seenNow && seenNow.title === title && now - seenNow.at < SCREEN_LOOK.NOW_TTL_MS ? seenNow.summary : "";
}

export function offerFrame(job: FrameJob, now = Date.now()): void {
  if (!(localJudgeOn() || privateViaCloudOn()) || !shouldLook(job, lastLookByTitle, looksAt, now)) return;
  queue.push(job);
  while (queue.length > SCREEN_LOOK.QUEUE_MAX) queue.shift();
  void drain();
}

async function drain(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (let job = queue.shift(); job; job = queue.shift()) await lookAt(job);
  } finally { busy = false; }
}

async function lookAt(job: FrameJob): Promise<void> {
  const now = Date.now();
  if (!shouldLook(job, lastLookByTitle, looksAt, now)) return;
  lastLookByTitle.set(job.title, now);
  if (lastLookByTitle.size > 256) {
    for (const [t, at] of lastLookByTitle) {
      if (now - at > 3_600_000 || lastLookByTitle.size > 256) lastLookByTitle.delete(t);
    }
  }
  looksAt.push(now);
  while (looksAt.length && now - looksAt[0] > 3_600_000) looksAt.shift();
  let seen;
  try {
    const b64 = fs.readFileSync(job.file).toString("base64");
    seen = await analyzeFrameLocal(`data:image/jpeg;base64,${b64}`);
  } catch (e) {
    console.warn("[看画面] 这一帧没看成（下次再说）：", e instanceof Error ? e.message : e);
    return;
  }
  if (seen.sensitive) { console.log(`[看画面] 「${job.title.slice(0, 20)}」画面里有敏感内容，整张不要`); return; }
  if (job.category === "上网") {
    if (seen.activity && seen.activity !== "上网") {
      refinedByTitle.set(job.title, { activity: seen.activity, at: now });
      for (const [t, r] of refinedByTitle) if (now - r.at > SCREEN_LOOK.NOW_TTL_MS) refinedByTitle.delete(t);
      console.log(`[看画面] 浏览器里「${job.title.slice(0, 20)}」其实在：${seen.activity}`);
    }
    if (!BROWSER_CONTENT_ACTIVITIES.has(seen.activity)) return;
  }
  const fromText = seen.text.length >= 40 ? groundedFacts(await summarizeScreenText(seen.text, job.title), seen.text, job.title) : [];
  const points = fromText.length ? fromText : groundedFacts(seen.facts, seen.text, job.title);
  const summary = seen.summary && groundPoint(seen.summary, `${job.title}\n${seen.text}`, cnToNum, 0).ok ? seen.summary.replace(/[。\s]+$/, "") : "";
  if (!summary && !points.length) { console.log(`[看画面] 「${job.title.slice(0, 20)}」没看出站得住的东西`); return; }
  const where = `${job.app}「${job.title.slice(0, 40)}」`;
  const content = [summary, ...points].filter(Boolean).join("；");
  const priv = await decideCanSend(privateJudge, `${where}：${content}`, privacyOn());
  if (!priv.send) { console.log(`[看画面] 隐私闸拦下（${priv.why}），只当没看过`); return; }
  seenNow = { title: job.title, summary: summary || points[0], at: now };
  const day = appDayKey(job.atMs);
  if (points.length) recordObserved({ channel: "screen", points, sourceLabel: where, doing: summary, fromMs: job.atMs, toMs: job.atMs, groupId: `scr:${day}:${job.title.slice(0, 60)}` });
  const key = `${day}|${job.title}`;
  if (!recordedToday.has(key)) {
    if (recordedToday.size > 256) {
      for (const k of recordedToday) if (!k.startsWith(`${day}|`)) recordedToday.delete(k);
      while (recordedToday.size > 256) {
        const first = recordedToday.values().next().value;
        if (!first) break;
        recordedToday.delete(first);
      }
    }
    recordedToday.add(key);
    const ep = addEpisode(`[${CHANNELS.screen.label}]（你在看的）${where}${summary ? `：${summary}` : ""}`, {
      kind: "他的事", type: CHANNELS.screen.label, basis: "said", entities: "你在看的资料 你在读",
      importance: CHANNELS.screen.importance, happened_at: new Date(job.atMs).toISOString(), time_note: whenNote(job.atMs),
    });
    embedEpisode(ep);
  }
  console.log(`[看画面] 「${job.title.slice(0, 20)}」看懂了：${(summary || points[0]).slice(0, 40)}${points.length ? `（${points.length} 条进见闻库）` : ""}`);
}

export function resetScreenSeenForTest(): void { queue.length = 0; lastLookByTitle.clear(); looksAt.length = 0; recordedToday.clear(); refinedByTitle.clear(); seenNow = null; busy = false; }
