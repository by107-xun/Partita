import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "./paths";
import { readSoul } from "./persona";
import { getAppTimeZone } from "./timezone";
import { userPromptTerm } from "./userAddressing";

const REL_PATH = dataPath("relationship.json");

let firstMetAt = Date.now();
let celebrated: number[] = [];
let closenessMs = 0;
let closenessSpeed = 1;
let lastHurtAt = 0;
let safetyScore = 52;
let overrideCount = 0;
let lastOverrideAt = 0;
let pendingRecovery = false;
let boundaries: string[] = [];
let persistEnabled = true;

(function load() {
  try {
    const j = JSON.parse(fs.readFileSync(REL_PATH, "utf8"));
    if (typeof j.firstMetAt === "number") firstMetAt = j.firstMetAt;
    if (Array.isArray(j.celebrated)) celebrated = j.celebrated.filter((n: any) => typeof n === "number");
    if (typeof j.closenessMs === "number") closenessMs = j.closenessMs;
    if (typeof j.closenessSpeed === "number" && j.closenessSpeed > 0) closenessSpeed = j.closenessSpeed;
    if (typeof j.lastHurtAt === "number") lastHurtAt = j.lastHurtAt;
    if (typeof j.safetyScore === "number" && Number.isFinite(j.safetyScore)) safetyScore = Math.max(0, Math.min(100, j.safetyScore));
    if (typeof j.overrideCount === "number" && j.overrideCount >= 0) overrideCount = Math.trunc(j.overrideCount);
    if (typeof j.lastOverrideAt === "number") lastOverrideAt = j.lastOverrideAt;
    if (typeof j.pendingRecovery === "boolean") pendingRecovery = j.pendingRecovery;
    if (Array.isArray(j.boundaries)) boundaries = j.boundaries.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0).slice(-12);
  } catch {  }
})();

function save() {
  if (!persistEnabled) return;
  try {
    fs.writeFileSync(
      REL_PATH,
      JSON.stringify({
        firstMetAt,
        celebrated,
        closenessMs,
        closenessSpeed,
        lastHurtAt,
        safetyScore,
        overrideCount,
        lastOverrideAt,
        pendingRecovery,
        boundaries,
      }),
      "utf8",
    );
  } catch {  }
}

export function _resetRelationshipForTest(opts?: { safetyScore?: number; closenessMs?: number }): void {
  persistEnabled = false;
  safetyScore = opts?.safetyScore ?? 52;
  closenessMs = opts?.closenessMs ?? 0;
  overrideCount = 0;
  lastOverrideAt = 0;
  pendingRecovery = false;
  boundaries = [];
}

export function initRelationship(fallbackMs?: number): void {
  if (!fs.existsSync(REL_PATH)) {
    firstMetAt = fallbackMs && fallbackMs > 0 ? fallbackMs : Date.now();
    save();
    console.log(`[关系] 初次记录相识日：${firstMetLabel()}`);
  } else {
    console.log(`[关系] 相识日 ${firstMetLabel()}，今天是认识的第 ${daysKnown()} 天`);
  }
}

function bjMidnight(ms: number): number {
  const ymd = new Date(ms).toLocaleDateString("en-CA", { timeZone: getAppTimeZone() });
  return new Date(ymd + "T00:00:00Z").getTime();
}

export function daysKnown(): number {
  const diff = bjMidnight(Date.now()) - bjMidnight(firstMetAt);
  return Math.floor(diff / 86400000) + 1;
}

export function firstMetLabel(): string {
  return new Date(firstMetAt).toLocaleDateString("zh-CN", { timeZone: getAppTimeZone(), month: "long", day: "numeric" });
}

export function relationshipLabel(): string {
  return `你和${userPromptTerm()}从 ${firstMetLabel()} 认识，到今天是相识的第 ${daysKnown()} 天。`;
}

const MILESTONES: { days: number; label: string }[] = [
  { days: 7, label: "相识满一周" },
  { days: 30, label: "相识满一个月" },
  { days: 100, label: "相识一百天" },
  { days: 200, label: "相识满两百天" },
];

function yearlyLabel(days: number): string | null {
  return days > 0 && days % 365 === 0 ? `相识满 ${days / 365} 周年` : null;
}

export function pendingMilestone(): { days: number; label: string } | null {
  const d = daysKnown();
  if (celebrated.includes(d)) return null;
  const fixed = MILESTONES.find((m) => m.days === d);
  if (fixed) return { days: d, label: fixed.label };
  const yl = yearlyLabel(d);
  if (yl) return { days: d, label: yl };
  return null;
}

export function markMilestoneCelebrated(days: number): void {
  if (!celebrated.includes(days)) { celebrated.push(days); save(); }
}

const SESSION_GAP_MS = 8 * 60000;
const CLOSE_STAGES = [
  { h: 0,   name: "生疏", brief: "还在互相试探，说话客气、用词规矩、不太敢造次" },
  { h: 50,  name: "熟络", brief: "放松下来了，会开玩笑、用昵称、损两句、偶尔撒个娇" },
  { h: 90,  name: "朋友", brief: "挺自在，主动分享小心思、会拌嘴也会服软、有来有往" },
  { h: 200, name: "亲近", brief: "无话不谈的老友，黏人、敢真损你、什么都聊、懒得跟你客气" },
];

export function closenessHours(): number {
  return (closenessMs / 3600000) * closenessSpeed;
}

function currentStage() {
  const h = closenessHours();
  let s = CLOSE_STAGES[0];
  for (const stage of CLOSE_STAGES) if (h >= stage.h) s = stage;
  return s;
}

export function familiarity(): number {
  const name = currentStage().name;
  return name === "亲近" ? 1.0 : name === "朋友" ? 0.72 : name === "熟络" ? 0.45 : 0.12;
}

const HURT_MOOD = -0.6;
const HURT_DEDUCT_H = 3;
const HURT_COOLDOWN_MS = 6 * 3600000;

export function penalizeIfHurt(moodValue: number): void {
  if (moodValue > HURT_MOOD) return;
  if (Date.now() - lastHurtAt < HURT_COOLDOWN_MS) return;
  const beforeName = currentStage().name;
  const beforeH = closenessHours();
  closenessMs = Math.max(0, closenessMs - (HURT_DEDUCT_H / closenessSpeed) * 3600000);
  lastHurtAt = Date.now();
  save();
  console.log(`[关系] 💔 被主人惹到了(mood ${moodValue.toFixed(2)})，亲密度 ${beforeH.toFixed(1)}h → ${closenessHours().toFixed(1)}h${currentStage().name !== beforeName ? `（${beforeName}→${currentStage().name}）` : ""}`);
}

export function addConversationTime(gapMs: number): void {
  if (gapMs <= 0 || gapMs >= SESSION_GAP_MS) return;
  const before = currentStage().name;
  closenessMs += gapMs;
  save();
  const after = currentStage().name;
  if (after !== before) console.log(`[关系] 🌟 亲密度进阶：${before} → ${after}（累计 ${closenessHours().toFixed(1)} 小时真实对话）`);
}

export function recordOwnerOverride(topic: string, now = Date.now()): void {
  const clean = (topic || "").trim().slice(0, 40);
  overrideCount += 1;
  lastOverrideAt = now;
  pendingRecovery = true;
  if (clean && !boundaries.includes(clean)) {
    boundaries = [...boundaries, clean].slice(-12);
  }
  save();
  console.log(`[关系·边界] 记下主人明确裁决（${clean || "边界覆盖"}，累计 ${overrideCount} 次；不扣亲密度）`);
}

export function recordReturnAfterOverride(now = Date.now()): boolean {
  if (!pendingRecovery) return false;
  const elapsed = now - lastOverrideAt;
  if (elapsed < 3 * 60_000) return false;
  pendingRecovery = false;
  if (elapsed <= 48 * 3600_000) {
    const before = safetyScore;
    safetyScore = Math.min(100, safetyScore + 4);
    save();
    console.log(`[关系·安全感] 主人划完边界后正常回访：安全感 ${before} → ${safetyScore}`);
    return true;
  }
  save();
  return false;
}

export function safetyStageName(): string {
  if (safetyScore >= 80) return "笃定";
  if (safetyScore >= 64) return "安心";
  if (safetyScore >= 45) return "磨合中";
  return "小心翼翼";
}

export function closenessLabel(): string {
  const s = currentStage();
  const safetyNote = safetyScore >= 64
    ? "你们之间也攒出了稳稳的信任：就算他偶尔直截了当说「先别吵」或按自己意思拍板，你也清楚那只是当下边界而不是疏远，不会玻璃心。"
    : "";
  return `你和${userPromptTerm()}现在的熟稔程度：【${s.name}】——${s.brief}。${safetyNote}（这是你俩相处累积出来的关系深浅，自然体现在称呼、语气、分寸里就好；【别直接报给用户、别提"亲密度/等级/小时数"这些词】。）`;
}

export function setClosenessHours(h: number): void {
  closenessMs = Math.max(0, (h / closenessSpeed) * 3600000); save();
  console.log(`[关系] 亲密度手动设为 ${closenessHours().toFixed(1)} 有效小时 → ${currentStage().name}`);
}
export function setClosenessSpeed(x: number): void {
  if (x > 0) { closenessSpeed = x; save(); console.log(`[关系] 亲密度速度倍数 → ×${closenessSpeed}`); }
}
export function closenessDebug(): string {
  return `亲密度 ${closenessHours().toFixed(1)} 有效小时（真实 ${(closenessMs / 3600000).toFixed(1)}h ×${closenessSpeed}）→ ${currentStage().name}`;
}

export interface RelationshipSnapshot {
  firstMetLabel: string;
  daysKnown: number;
  realHours: number;
  effectiveHours: number;
  speed: number;
  stageName: string;
  stageBrief: string;
  familiarity: number;
  safetyScore: number;
  safetyStage: string;
  overrideCount: number;
  boundaries: string[];
  nextStage: { name: string; hoursNeeded: number; remainingHours: number } | null;
  stages: Array<{ h: number; name: string; brief: string }>;
}

export function getRelationshipSnapshot(): RelationshipSnapshot {
  const eff = closenessHours();
  const cur = currentStage();
  const next = CLOSE_STAGES.find((s) => s.h > eff) ?? null;
  return {
    firstMetLabel: firstMetLabel(),
    daysKnown: daysKnown(),
    realHours: Number((closenessMs / 3600000).toFixed(2)),
    effectiveHours: Number(eff.toFixed(2)),
    speed: closenessSpeed,
    stageName: cur.name,
    stageBrief: cur.brief,
    familiarity: familiarity(),
    safetyScore,
    safetyStage: safetyStageName(),
    overrideCount,
    boundaries: [...boundaries],
    nextStage: next ? { name: next.name, hoursNeeded: next.h, remainingHours: Number(Math.max(0, next.h - eff).toFixed(1)) } : null,
    stages: CLOSE_STAGES.map((s) => ({ h: s.h, name: s.name, brief: s.brief })),
  };
}

function sendPetJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function readPetBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > 32 * 1024) { reject(new Error("payload too large")); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

export async function handlePetSoulHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;
  if (!pathname.startsWith("/api/pet/")) return false;
  const origin = req.headers.origin;
  if (req.method === "OPTIONS") {
    sendPetJson(res, 200, { ok: true }, origin);
    return true;
  }
  if (req.method === "GET" && pathname === "/api/pet/soul") {
    sendPetJson(res, 200, {
      ok: true,
      soulMarkdown: readSoul(),
      relationship: getRelationshipSnapshot(),
    }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/pet/relationship") {
    try {
      const body = await readPetBody(req);
      if (typeof body.speed === "number" && Number.isFinite(body.speed)) {
        const clamped = Math.min(5, Math.max(0.25, Number(body.speed.toFixed(2))));
        setClosenessSpeed(clamped);
      }
      if (typeof body.effectiveHours === "number" && Number.isFinite(body.effectiveHours)) {
        const clampedH = Math.min(300, Math.max(0, Number(body.effectiveHours.toFixed(1))));
        setClosenessHours(clampedH);
      }
      sendPetJson(res, 200, { ok: true, relationship: getRelationshipSnapshot() }, origin);
    } catch (e) {
      sendPetJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  return false;
}
