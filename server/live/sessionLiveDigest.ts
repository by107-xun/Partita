import type http from "node:http";
import { SCENE_LOOKBACK_MS } from "../attention/scene";
import { privacyOn } from "../privacy";
import { sessionLines } from "../sessions/run";
import { attentionNow } from "../state/attentionNow";
import { appHm } from "../timezone";

export interface LiveSessionBullet {
  atMs: number;
  hm: string;
  text: string;
}

export interface LiveSessionDigest {
  active: boolean;
  scene: "上课" | "开会" | null;
  sinceMs: number;
  durationMin: number;
  lineCount: number;
  charCount: number;
  pendingAudio: number;
  points: LiveSessionBullet[];
  heardQuestions: LiveSessionBullet[];
  suggestedAsks: string[];
  privacyBlocked?: boolean;
}

const QUESTION_CUE_RE = /[？?]$|(?:为什么|怎么|如何|能不能|是不是|有没有|大家觉得|大家想想|思考一下|留一个问题|留给大家|请问|哪个|哪里|多少)/;
const KEY_SIGNAL_RE = /(?:核心|重点|关键|结论|总结|第一|第二|第三|首先|其次|最后|注意|方法|机制|指标|数据|样本|实验|方案|路径|问题在于|相比|对比|提升|下降|必须|要求|截止|作业|考试|汇报)/;
const FILLER_PREFIX_RE = /^(?:那|那么|然后|就是|所以|其实|嗯+|啊+|呃+|好的?|好吧|对吧|是吧|你看|我们看|大家看)[，,、\s]*/;

function cleanLine(s: string): string {
  return s.replace(/\s+/g, " ").replace(FILLER_PREFIX_RE, "").trim();
}

function bigramOverlap(a: string, b: string): number {
  const grams = (t: string) => {
    const out = new Set<string>();
    const zh = t.replace(/[^\u4e00-\u9fff]/g, "");
    for (let i = 0; i < zh.length - 1; i++) out.add(zh.slice(i, i + 2));
    return out;
  };
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / Math.min(A.size, B.size);
}

const CLAUSE_SPLIT_RE = /[，,。！？?!；;、\s]+|(?:的是|的是|可以|需要|进行|通过|已经|没有|不能|不是|应该|必须|同时|因此|但是|而且|或者|如果|以及|关于|对于|根据|结合|针对|目前|现在|然后|就是|所以|因为|我们|大家|他们|这个|那个|这些|那些|什么|怎么|如何)|[的了着过在是和与把被将对为于从向到就都也还又才再会要能不没这那个第它他她我你们并且而但因所以若则虽百千万亿]/;

function extractCoreNounPhrase(lines: readonly string[]): string[] {
  const counts = new Map<string, number>();
  const stop = new Set([
    "问题", "方面", "情况", "时候", "老师", "同学", "小组", "内容", "部分", "主要",
    "首先", "其次", "最后", "第一", "第二", "第三", "重点", "核心", "关键", "总结",
    "提出", "明确", "加强", "提高", "提升", "实现", "形成", "存在", "导致", "带来",
    "应用", "过程", "机制", "体系", "系统", "方式", "方法", "措施", "建议", "研究",
    "其中", "这里", "那里", "这样", "那样", "一种", "一些", "很多", "非常", "比较",
  ]);
  for (const line of lines) {
    const clauses = line.split(CLAUSE_SPLIT_RE).map((c) => c.replace(/[^\u4e00-\u9fff]/g, "")).filter((c) => c.length >= 2);
    const seenInLine = new Set<string>();
    for (const c of clauses) {
      if (c.length <= 4) {
        if (!stop.has(c) && !seenInLine.has(c)) {
          seenInLine.add(c);
          counts.set(c, (counts.get(c) ?? 0) + 1);
        }
        continue;
      }
      for (const len of [2, 3, 4]) {
        for (let i = 0; i <= c.length - len; i++) {
          const w = c.slice(i, i + len);
          if (stop.has(w) || seenInLine.has(w)) continue;
          seenInLine.add(w);
          counts.set(w, (counts.get(w) ?? 0) + 1);
        }
      }
    }
  }
  const ranked = [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  const picked: string[] = [];
  for (const [w] of ranked) {
    if (picked.some((p) => p.includes(w) || w.includes(p))) continue;
    picked.push(w);
    if (picked.length >= 4) break;
  }
  return picked;
}

export function buildLiveSessionDigestFromLines(input: {
  scene: "上课" | "开会" | null;
  sinceMs: number;
  now: number;
  lines: ReadonlyArray<{ atMs: number; text: string; self?: boolean }>;
  pendingAudio?: number;
}): LiveSessionDigest {
  const { scene, sinceMs, now, lines, pendingAudio = 0 } = input;
  if (!scene || !sinceMs) {
    return {
      active: false,
      scene: null,
      sinceMs: 0,
      durationMin: 0,
      lineCount: 0,
      charCount: 0,
      pendingAudio: 0,
      points: [],
      heardQuestions: [],
      suggestedAsks: [],
    };
  }

  const cleanAll = lines
    .map((l) => ({ atMs: l.atMs, self: Boolean(l.self), text: cleanLine(l.text) }))
    .filter((l) => l.text.length >= 6);
  const nonSelf = cleanAll.filter((l) => !l.self);
  const charCount = cleanAll.reduce((n, l) => n + l.text.length, 0);

  const heardQuestions: LiveSessionBullet[] = [];
  for (let i = nonSelf.length - 1; i >= 0 && heardQuestions.length < 4; i--) {
    const l = nonSelf[i];
    if (l.text.length < 8 || l.text.length > 140) continue;
    if (!QUESTION_CUE_RE.test(l.text)) continue;
    if (heardQuestions.some((q) => bigramOverlap(q.text, l.text) >= 0.6)) continue;
    heardQuestions.push({ atMs: l.atMs, hm: appHm(l.atMs), text: l.text.slice(0, 90) });
  }
  heardQuestions.reverse();

  const scoredPoints = nonSelf
    .filter((l) => l.text.length >= 16)
    .map((l) => {
      const sigHits = (l.text.match(new RegExp(KEY_SIGNAL_RE.source, "g")) ?? []).length;
      const hasNum = /\d+(?:\.\d+)?%?/.test(l.text) ? 1 : 0;
      return { l, score: sigHits * 2 + hasNum + Math.min(2, l.text.length / 40) };
    })
    .sort((a, b) => b.score - a.score || b.l.atMs - a.l.atMs);

  const pickedPoints: LiveSessionBullet[] = [];
  for (const item of scoredPoints) {
    if (pickedPoints.length >= 6) break;
    if (pickedPoints.some((p) => bigramOverlap(p.text, item.l.text) >= 0.55)) continue;
    pickedPoints.push({ atMs: item.l.atMs, hm: appHm(item.l.atMs), text: item.l.text.slice(0, 96) });
  }
  pickedPoints.sort((a, b) => a.atMs - b.atMs);

  const topics = extractCoreNounPhrase(nonSelf.map((l) => l.text));
  const suggestedAsks: string[] = [];
  if (topics.length >= 2) {
    suggestedAsks.push(`关于「${topics[0]}」和「${topics[1]}」之间的边界或取舍条件，在实际落地中最容易踩坑的点是什么？`);
  } else if (topics.length === 1) {
    suggestedAsks.push(`针对刚提到的「${topics[0]}」，有没有典型的反例或适用前提需要注意？`);
  }
  if (nonSelf.some((l) => /\d+(?:\.\d+)?%|\d+例|样本|数据|实验/.test(l.text))) {
    suggestedAsks.push("刚才引用的关键数据/实验结果，在样本规模或外部场景迁移上有哪些主要局限？");
  } else if (scene === "开会" && pickedPoints.length >= 2) {
    suggestedAsks.push("这部分推进下来，下一步最关键的交付节点和责任分工是否需要先对齐一下？");
  }

  return {
    active: true,
    scene,
    sinceMs,
    durationMin: Math.max(1, Math.round((now - sinceMs) / 60_000)),
    lineCount: cleanAll.length,
    charCount,
    pendingAudio,
    points: pickedPoints,
    heardQuestions,
    suggestedAsks: suggestedAsks.slice(0, 2),
  };
}

export function getLiveSessionDigestNow(now = Date.now()): LiveSessionDigest {
  const s = attentionNow.scene;
  const activeScene = s && (s.scene === "上课" || s.scene === "开会") ? s.scene : null;
  if (!activeScene) {
    return buildLiveSessionDigestFromLines({ scene: null, sinceMs: 0, now, lines: [] });
  }
  if (privacyOn()) {
    return {
      active: true,
      scene: activeScene,
      sinceMs: s!.since,
      durationMin: Math.max(1, Math.round((now - s!.since) / 60_000)),
      lineCount: 0,
      charCount: 0,
      pendingAudio: 0,
      points: [],
      heardQuestions: [],
      suggestedAsks: [],
      privacyBlocked: true,
    };
  }
  const fromMs = Math.max(0, s!.since - SCENE_LOOKBACK_MS);
  const { phone, pc, pending } = sessionLines(fromMs, now);
  const merged = [...phone, ...pc].sort((a, b) => a.atMs - b.atMs);
  return buildLiveSessionDigestFromLines({
    scene: activeScene,
    sinceMs: s!.since,
    now,
    lines: merged,
    pendingAudio: pending,
  });
}

export function handleLiveSessionDigestHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method !== "GET" || url.pathname !== "/api/live/session-digest") return false;
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify({ ok: true, digest: getLiveSessionDigestNow() }));
  return true;
}
