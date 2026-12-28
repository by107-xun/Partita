import fs from "node:fs";
import { overlap } from "../observed/revise";
import { dataPath } from "../paths";
import { appDayKey, appDayKeyToMs, appMdSlash } from "../timezone";

export type GoalSource = "猜的" | "待办" | "连着几天在做";

export type OwnerGoalKind = "deadline" | "ongoing_project" | "follow_interest" | "habit_or_life";

export interface OwnerGoal {
  id: string;
  statement: string;
  source: GoalSource;
  kind?: OwnerGoalKind;
  evidence: string;
  confidence: number;
  firstSeen: number;
  lastSeen: number;
  dueAt?: number;
  follow?: boolean;
}

const HABIT_OR_LIFE_RE = /(运动|跑步|健身|早睡|吃药|练琴|吉他|做饭|红烧肉|学做|读书|记账|背单词|减肥|喝水|减脂|散步|休息|作息)/;

export function classifyOwnerGoalKind(input: {
  source: GoalSource;
  statement: string;
  follow?: boolean;
  dueAt?: number;
  activity?: string;
}): OwnerGoalKind {
  if (input.source === "待办" || (typeof input.dueAt === "number" && Number.isFinite(input.dueAt))) {
    return "deadline";
  }
  if (input.follow || (input.activity && FOLLOW_ACTIVITIES.has(input.activity)) || /^在(?:追|玩)「/.test(input.statement)) {
    return "follow_interest";
  }
  if (HABIT_OR_LIFE_RE.test(input.statement)) {
    return "habit_or_life";
  }
  return "ongoing_project";
}

export const SUSTAIN = { DAY_MIN: 15, DAYS: 2, WINDOW_DAYS: 7 } as const;
export const INFERRED_STALE_MS = 14 * 86_400_000;
export const TODO_HORIZON_MS = 14 * 86_400_000;

export type SustainTracker = Record<string, Record<string, number>>;

const dayOf = (ms: number) => appDayKey(ms);

export function addSustained(t: SustainTracker, key: string, minutes: number, now: number): void {
  const d = dayOf(now);
  const row = (t[key] ??= {});
  row[d] = Math.round(((row[d] ?? 0) + minutes) * 10) / 10;
  const cutoff = dayOf(now - SUSTAIN.WINDOW_DAYS * 86_400_000);
  for (const [k, days] of Object.entries(t)) {
    for (const d of Object.keys(days)) if (d < cutoff) delete days[d];
    if (!Object.keys(days).length) delete t[k];
  }
}

export const EDITED_DAY_MIN = 5;
let editedDaysOf: () => Record<string, readonly string[]> = () => ({});
export function setEditedDaysSource(fn: () => Record<string, readonly string[]>): void { editedDaysOf = fn; }

export function sustainedGoals(t: SustainTracker, now: number, editedDays: Record<string, readonly string[]> = {}): OwnerGoal[] {
  const out: OwnerGoal[] = [];
  const cutoff = dayOf(now - SUSTAIN.WINDOW_DAYS * 86_400_000);
  for (const [key, days] of Object.entries(t)) {
    const recent = Object.entries(days).filter(([d]) => d >= cutoff);
    const ed = new Set(editedDays[key] ?? []);
    const solid = recent.filter(([d, m]) => m >= SUSTAIN.DAY_MIN || (ed.has(d) && m >= EDITED_DAY_MIN));
    const editedSolid = solid.filter(([d]) => ed.has(d)).length;
    if (solid.length < SUSTAIN.DAYS) continue;
    const total = Math.round(recent.reduce((s, [, m]) => s + m, 0));
    const at = key.indexOf("：");
    const subject = at >= 0 ? key.slice(at + 1) : key;
    const act = at >= 0 ? key.slice(0, at) : "";
    const follow = FOLLOW_ACTIVITIES.has(act);
    const dates = solid.map(([d]) => d).sort();
    const statement = follow ? `在追「${subject}」` : act === "打游戏" ? `在玩「${subject}」` : `在推进「${subject}」`;
    const kind = classifyOwnerGoalKind({ source: "连着几天在做", statement, follow, activity: act });
    out.push({
      id: `sustained:${key}`, statement,
      source: "连着几天在做", kind, ...(follow ? { follow: true } : {}),
      evidence: `近 ${SUSTAIN.WINDOW_DAYS} 天里有 ${solid.length} 天在做「${key}」，共 ${total} 分钟${editedSolid ? `（其中 ${editedSolid} 天动手改过）` : ""}`,
      confidence: Math.min(0.9, 0.4 + 0.1 * solid.length),
      firstSeen: appDayKeyToMs(dates[0]), lastSeen: now,
    });
  }
  return out;
}

export function detailOfLabel(label: string): string | undefined {
  const at = label.indexOf("：");
  if (at < 0) return undefined;
  const d = stripTrailingNote(label.slice(at + 1));
  return d || undefined;
}

export function stripTrailingNote(raw: string): string {
  let s = raw.trim();
  for (;;) {
    if (s.endsWith("）")) {
      let depth = 0, cut = -1;
      for (let i = s.length - 1; i >= 0; i--) {
        if (s[i] === "）") depth++;
        else if (s[i] === "（" && --depth === 0) { cut = i; break; }
      }
      if (cut < 0) return s;
      s = s.slice(0, cut).trim();
      continue;
    }
    const open = s.indexOf("（");
    if (open >= 0 && !s.includes("）", open) && /^（(刚|在|正在)/.test(s.slice(open))) { s = s.slice(0, open).trim(); continue; }
    return s;
  }
}

const NOT_A_THING = /^(Program Manager|系统托盘溢出窗口。?|任务切换|任务视图|开始|搜索|通知中心|操作中心|桌面|Partita 管理台|.*扫码(支付|登录).*|.*(登录|付款|支付)$)$/;

export function isRealThing(detail: string | undefined): detail is string {
  return !!detail && detail.length >= 2 && !NOT_A_THING.test(detail);
}

export function normalizeTracker(t: SustainTracker): SustainTracker {
  const out: SustainTracker = {};
  for (const [key, days] of Object.entries(t)) {
    const at = key.indexOf("：");
    if (at < 0) continue;
    const act = key.slice(0, at);
    let detail: string | undefined = stripTrailingNote(key.slice(at + 1));
    if (FOLLOW_ACTIVITIES.has(act)) detail = topicOfTitle(detail);
    if (!isRealThing(detail)) continue;
    const row = (out[`${act}：${detail}`] ??= {});
    for (const [d, m] of Object.entries(days)) row[d] = Math.round(((row[d] ?? 0) + m) * 10) / 10;
  }
  return out;
}

const GENERIC_TAG = /^(直播回放|直播|回放|录播|官方|高清|4K|1080P|中字|熟肉|生肉|合集|完整版|全场|集锦|精彩集锦|首发|独家)$/i;

export function topicOfTitle(raw: string): string | undefined {
  let t = raw.replace(/…$/, "").trim()
    .replace(/\s*[_\-|—]\s*(哔哩哔哩|bilibili|YouTube|优酷|爱奇艺|腾讯视频|抖音|虎牙|斗鱼|Twitch)[^「」]*$/i, "").trim();
  if (!t || /干杯|首页|^(哔哩哔哩|bilibili|YouTube|虎牙|斗鱼|Twitch)$/i.test(t)) return undefined;
  const tags = [...t.matchAll(/【([^】]{2,20})】/g)].map((m) => m[1].trim()).filter((x) => !GENERIC_TAG.test(x));
  if (tags.length) return tags[0];
  const named = t.match(/《([^》]{2,20})》/)?.[1]?.trim();
  if (named) return named;
  t = t.replace(/【[^】]*】/g, "")
    .replace(/\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}月\d{1,2}日|\d{1,2}点场|\d{1,2}:\d{2}|第\s*\d+\s*[集期话场]|\bP\d+\b/g, "")
    .replace(/\s+/g, " ").trim();
  const colon = t.search(/[：:|｜]/);
  if (colon >= 4) t = t.slice(0, colon).replace(/\s*\d+$/, "").trim();
  return t.length >= 2 ? t.slice(0, 24) : undefined;
}

export const FOLLOW_ACTIVITIES = new Set(["看视频", "听音乐"]);

export function goalDetailOf(owner: { basis?: string; label: string; activity?: string; freshness?: string }): string | undefined {
  if (owner.freshness !== "active") return undefined;
  if (owner.basis === "probed") return detailOfLabel(owner.label);
  if (owner.basis === "heard" && owner.activity && FOLLOW_ACTIVITIES.has(owner.activity)) {
    const title = owner.label.match(/「(.+)」/)?.[1];
    return title ? topicOfTitle(title) : undefined;
  }
  return undefined;
}

export function ownerGoalsLine(goals: readonly OwnerGoal[], owner: { basis?: string; label: string; activity?: string; freshness?: string }): string {
  const detail = goalDetailOf(owner);
  const picked = goals
    .filter((g) => g.source !== "待办")
    .map((g) => ({ g, hit: owner.label ? relevantToNow(g, { label: owner.label, detail }) : false }))
    .sort((a, b) => Number(b.hit) - Number(a.hit) || b.g.confidence - a.g.confidence)
    .slice(0, 3);
  if (!picked.length) return "";
  const items = picked.map(({ g, hit }) => `${g.statement}（${g.source === "猜的" ? "他话里提过" : "你看他电脑看出来的"}${hit ? "，眼下正在做" : ""}）`);
  return `他这阵子在忙 / 在关心的事（你自己推断的，不一定全对 —— 他说「那个」「这事」时拿来对一对；别主动念叨、别当成他亲口告诉你的）：${items.join("；")}`;
}

export function relevantToNow(goal: Pick<OwnerGoal, "statement">, owner: { label: string; detail?: string }): boolean {
  if (owner.detail && owner.detail.length >= 2 && goal.statement.includes(owner.detail)) return true;
  return overlap(goal.statement, owner.label) >= 0.3;
}

export function upsertInferred(list: OwnerGoal[], g: { statement: string; evidence: string; confidence: number }, now: number): OwnerGoal[] {
  const same = list.find((x) => overlap(x.statement, g.statement) >= 0.6);
  if (same) {
    same.lastSeen = now;
    same.confidence = Math.max(same.confidence, g.confidence);
    same.evidence = g.evidence;
    same.kind = classifyOwnerGoalKind(same);
    return list;
  }
  const kind = classifyOwnerGoalKind({ source: "猜的", statement: g.statement });
  return [...list, { id: `inferred:${now}`, statement: g.statement, source: "猜的", kind, evidence: g.evidence, confidence: g.confidence, firstSeen: now, lastSeen: now }];
}

export interface GoalTouch { mentioned?: number; offered?: number; declined?: number }
interface GoalFile { inferred: OwnerGoal[]; sustained: SustainTracker; touched?: Record<string, GoalTouch>; dismissed?: Record<string, number>; lastSeen?: Record<string, number> }
const file = () => dataPath("owner-goals.json");
let cache: GoalFile | null = null;
let persist = true;
let dirtyTicks = 0;

function load(): GoalFile {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), "utf8")) as GoalFile; } catch { cache = { inferred: [], sustained: {} }; }
  cache.inferred ??= []; cache.sustained ??= {}; cache.touched ??= {}; cache.dismissed ??= {}; cache.lastSeen ??= {};
  cache.sustained = normalizeTracker(cache.sustained);
  return cache;
}
function save(): void {
  if (!persist) return;
  const f = file();
  try { fs.writeFileSync(`${f}.tmp`, JSON.stringify(load(), null, 1), "utf8"); fs.renameSync(`${f}.tmp`, f); }
  catch (e) { console.warn("[目标·影子] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

export function noteInferredGoal(g: { statement: string; evidence: string; confidence: number | null }, now = Date.now()): void {
  const f = load();
  f.inferred = upsertInferred(f.inferred, { ...g, confidence: g.confidence ?? 0.5 }, now);
  save();
}

export interface SwitchIn { key: string; activity: string; detail: string; gapMs: number | null }
let lastTickKey = "";

export const STRETCH_BREAK_MS = 3 * 60_000;
const stretch = new Map<string, { activity: string; detail: string; start: number; last: number }>();

export interface LeftThing { key: string; activity: string; detail: string; stretchMs: number; leftAt: number }

export function takeLeft(now = Date.now()): LeftThing[] {
  const out: LeftThing[] = [];
  for (const [key, s] of stretch) {
    if (now - s.last < STRETCH_BREAK_MS) continue;
    stretch.delete(key);
    out.push({ key, activity: s.activity, detail: s.detail, stretchMs: s.last - s.start, leftAt: s.last });
  }
  return out;
}

export function noteSustainTick(owner: { activity?: string; detail?: string }, minutes: number, now = Date.now()): SwitchIn | null {
  if (!owner.activity || !isRealThing(owner.detail)) { lastTickKey = ""; return null; }
  const key = `${owner.activity}：${owner.detail}`;
  const f = load();
  const prev = f.lastSeen![key];
  const switched = key !== lastTickKey;
  lastTickKey = key;
  const s = stretch.get(key);
  if (!s || now - s.last > STRETCH_BREAK_MS) stretch.set(key, { activity: owner.activity, detail: owner.detail, start: now, last: now });
  else s.last = now;
  addSustained(f.sustained, key, minutes, now);
  f.lastSeen![key] = now;
  for (const [k, t] of Object.entries(f.lastSeen!)) if (now - t > 14 * 86_400_000) delete f.lastSeen![k];
  if (switched) { dirtyTicks = 0; save(); }
  else if (++dirtyTicks >= 10) { dirtyTicks = 0; save(); }
  return switched ? { key, activity: owner.activity, detail: owner.detail, gapMs: prev ? now - prev : null } : null;
}

export function ownerGoalsNow(todos: readonly { id: number; what: string; dueAt?: string }[], now = Date.now()): OwnerGoal[] {
  const f = load();
  const inferred = f.inferred
    .filter((g) => now - g.lastSeen < INFERRED_STALE_MS)
    .map((g) => (g.kind ? g : { ...g, kind: classifyOwnerGoalKind(g) }));
  const fromTodos: OwnerGoal[] = todos.flatMap((t) => {
    const due = t.dueAt ? Date.parse(t.dueAt) : NaN;
    if (!Number.isFinite(due) || due < now || due - now > TODO_HORIZON_MS) return [];
    return [{ id: `todo:${t.id}`, statement: t.what, source: "待办" as const, kind: "deadline" as const, evidence: `待办：${t.what}`, confidence: 0.9, firstSeen: now, lastSeen: now, dueAt: due }];
  });
  return [...fromTodos, ...inferred, ...sustainedGoals(f.sustained, now, editedDaysOf()).filter((g) => !f.dismissed?.[g.id])];
}

export type OwnerGoalExitKind = "suppress" | "mention" | "offer" | "due_reminder";

export interface OwnerGoalExitDecision {
  goal: OwnerGoal;
  kind: OwnerGoalKind;
  exit: OwnerGoalExitKind;
  reason: string;
}

export function resolveOwnerGoalExit(
  goal: OwnerGoal,
  now: number,
  opts: {
    allowOffer?: boolean;
    touch?: GoalTouch;
    lastAnyMentionAt?: number;
    lastAnyOfferAt?: number;
    offerAnyGapMs?: number;
  } = {},
): OwnerGoalExitDecision {
  const kind = goal.kind ?? classifyOwnerGoalKind(goal);
  const touch = opts.touch ?? {};
  const lastAnyMentionAt = opts.lastAnyMentionAt ?? 0;
  const lastAnyOfferAt = opts.lastAnyOfferAt ?? 0;
  const offerAnyGapMs = opts.offerAnyGapMs ?? 86_400_000;
  const canOfferGlobal = Boolean(opts.allowOffer) && (now - lastAnyOfferAt >= offerAnyGapMs);
  const canMentionGlobal = now - lastAnyMentionAt >= GOAL_COOLDOWN.ANY_MENTION_MS;

  if (kind === "deadline") {
    if (canOfferGlobal && !goal.follow && goalCoolOk(touch, "offer", now)) {
      return { goal, kind, exit: "offer", reason: "有截止待办目标，在帮办冷却外可主动提议协助" };
    }
    return { goal, kind, exit: "due_reminder", reason: "有截止待办归到点提醒链，不走普通目标提及" };
  }

  if (kind === "follow_interest") {
    if (canMentionGlobal && goalCoolOk(touch, "mention", now)) {
      return { goal, kind, exit: "mention", reason: "追更/兴趣目标仅作轻松聊起，不触发帮办" };
    }
    return { goal, kind, exit: "suppress", reason: "追更/兴趣目标处于冷却期" };
  }

  if (kind === "ongoing_project") {
    if (canOfferGlobal && !goal.follow && goalCoolOk(touch, "offer", now)) {
      return { goal, kind, exit: "offer", reason: "持续推进项目过冷却，可提议帮忙" };
    }
    if (canMentionGlobal && goalCoolOk(touch, "mention", now)) {
      return { goal, kind, exit: "mention", reason: "持续推进项目过冷却，可轻提进度" };
    }
    return { goal, kind, exit: "suppress", reason: "持续推进项目处于冷却期" };
  }

  if (canMentionGlobal && goalCoolOk(touch, "mention", now)) {
    return { goal, kind, exit: "mention", reason: "习惯/生活目标仅做温和提及" };
  }
  return { goal, kind, exit: "suppress", reason: "习惯/生活目标处于冷却期" };
}

export function pickOwnerGoalExits(
  goals: readonly OwnerGoal[],
  now: number,
  opts: {
    allowOffer?: boolean;
    touchOf?: (id: string) => GoalTouch;
    lastAnyMentionAt?: number;
    lastAnyOfferAt?: number;
    offerAnyGapMs?: number;
  } = {},
): { mention?: OwnerGoalExitDecision; offer?: OwnerGoalExitDecision } {
  const sorted = [...goals].sort((a, b) => b.confidence - a.confidence);
  const touchOf = opts.touchOf ?? ((id: string) => goalTouch(id));
  let mention: OwnerGoalExitDecision | undefined;
  let offer: OwnerGoalExitDecision | undefined;

  for (const g of sorted) {
    const decision = resolveOwnerGoalExit(g, now, {
      allowOffer: opts.allowOffer,
      touch: touchOf(g.id),
      lastAnyMentionAt: opts.lastAnyMentionAt,
      lastAnyOfferAt: opts.lastAnyOfferAt,
      offerAnyGapMs: opts.offerAnyGapMs,
    });
    if (decision.exit === "offer" && !offer) {
      offer = decision;
    } else if (decision.exit === "mention" && !mention) {
      mention = decision;
    }
    if (mention && (!opts.allowOffer || offer)) break;
  }
  return { mention, offer };
}

export function goalsForHelp(todos: readonly { id: number; what: string; dueAt?: string }[], now = Date.now()): string[] {
  return ownerGoalsNow(todos, now)
    .filter((g) => !g.follow)
    .slice(0, 5)
    .map((g) => (g.dueAt ? `${g.statement}（${appMdSlash(g.dueAt)}截止）` : g.statement));
}

export const GOAL_COOLDOWN = { MENTION_MS: 86_400_000, OFFER_MS: 3 * 86_400_000, DECLINED_MS: 7 * 86_400_000, ANY_MENTION_MS: 4 * 3600_000 } as const;

export function lastGoalMentionAt(): number {
  return Math.max(0, ...Object.values(load().touched ?? {}).map((t) => t.mentioned ?? 0));
}

export function lastOfferAt(): number {
  return Math.max(0, ...Object.values(load().touched ?? {}).map((t) => t.offered ?? 0));
}

export function goalTouch(id: string): GoalTouch { return { ...(load().touched?.[id] ?? {}) }; }

export function goalCoolOk(t: GoalTouch, what: "mention" | "offer", now: number): boolean {
  if (t.declined && now - t.declined < GOAL_COOLDOWN.DECLINED_MS) return false;
  if (what === "offer") return !t.offered || now - t.offered >= GOAL_COOLDOWN.OFFER_MS;
  return !t.mentioned || now - t.mentioned >= GOAL_COOLDOWN.MENTION_MS;
}

export function noteGoalTouched(id: string, what: keyof GoalTouch, now = Date.now()): void {
  const f = load();
  f.touched![id] = { ...(f.touched![id] ?? {}), [what]: now };
  save();
}

export function dismissOwnerGoal(id: string, now = Date.now()): boolean {
  const f = load();
  if (id.startsWith("inferred:")) {
    const n = f.inferred.length;
    f.inferred = f.inferred.filter((g) => g.id !== id);
    if (f.inferred.length === n) return false;
  } else if (id.startsWith("sustained:")) {
    if (!sustainedGoals(f.sustained, now, editedDaysOf()).some((g) => g.id === id)) return false;
    f.dismissed![id] = now;
  } else return false;
  save();
  return true;
}

export function resetGoalsForTest(f: GoalFile = { inferred: [], sustained: {}, touched: {} }): void { cache = { ...f, touched: f.touched ?? {}, dismissed: f.dismissed ?? {}, lastSeen: f.lastSeen ?? {} }; persist = false; dirtyTicks = 0; lastTickKey = ""; stretch.clear(); }
