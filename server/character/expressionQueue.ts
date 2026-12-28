import crypto from "node:crypto";
import { loadRuntimeState, saveRuntimeState } from "../memory";

export type DeferredKind = "inner_share" | "care" | "remark" | "curious" | "agent_observe";
export type DegradedChannel = "motion_only" | "bubble";

export interface DeferredExpression {
  id: string;
  kind: DeferredKind;
  text: string;
  emotion: "happy" | "curious" | "sad" | "surprised" | "neutral";
  suppressedBy: string;
  degradedTo: DegradedChannel;
  createdAt: number;
  expiresAt: number;
}

const STATE_KEY = "character_expression_queue_v1";
const MAX_ITEMS = 5;
const DEFAULT_TTL_MS = 2 * 3600_000;

export interface ExpressionQueueStoreAdapter {
  load: () => DeferredExpression[];
  save: (items: DeferredExpression[]) => void;
}

const defaultAdapter: ExpressionQueueStoreAdapter = {
  load: () => {
    try {
      const row = loadRuntimeState<DeferredExpression[] | string>(STATE_KEY);
      if (!row?.value) return [];
      const arr = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
      return Array.isArray(arr) ? (arr as DeferredExpression[]) : [];
    } catch {
      return [];
    }
  },
  save: (items) => {
    try {
      saveRuntimeState(STATE_KEY, items);
    } catch {  }
  },
};

let adapter: ExpressionQueueStoreAdapter = defaultAdapter;
let cache: DeferredExpression[] | null = null;

export function _setExpressionQueueAdapterForTest(custom: ExpressionQueueStoreAdapter | null): void {
  adapter = custom ?? defaultAdapter;
  cache = null;
}

function loadItems(now = Date.now()): DeferredExpression[] {
  if (!cache) cache = adapter.load();
  const live = cache.filter((x) => x && typeof x.text === "string" && x.expiresAt > now);
  if (live.length !== cache.length) {
    cache = live;
    adapter.save(cache);
  }
  return cache;
}

function saveItems(items: DeferredExpression[]): void {
  cache = items.slice(-MAX_ITEMS);
  adapter.save(cache);
}

export function enqueueDeferredExpression(input: {
  kind: DeferredKind;
  text: string;
  emotion?: DeferredExpression["emotion"];
  suppressedBy: string;
  degradedTo?: DegradedChannel;
  ttlMs?: number;
  now?: number;
}): DeferredExpression | null {
  const clean = (input.text || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) return null;
  const now = input.now ?? Date.now();
  const items = loadItems(now);
  const dup = items.find((x) => x.text === clean || (x.kind === input.kind && now - x.createdAt < 10 * 60_000));
  if (dup) return dup;

  const entry: DeferredExpression = {
    id: `eq_${crypto.randomBytes(4).toString("hex")}`,
    kind: input.kind,
    text: clean,
    emotion: input.emotion ?? "neutral",
    suppressedBy: (input.suppressedBy || "busy").slice(0, 40),
    degradedTo: input.degradedTo ?? "motion_only",
    createdAt: now,
    expiresAt: now + Math.max(5 * 60_000, Math.min(6 * 3600_000, input.ttlMs ?? DEFAULT_TTL_MS)),
  };
  items.push(entry);
  saveItems(items);
  return entry;
}

export function listDeferredExpressions(now = Date.now()): DeferredExpression[] {
  return [...loadItems(now)].reverse();
}

export function consumeDeferredExpression(opts?: {
  now?: number;
  minAgeMs?: number;
  kinds?: DeferredKind[];
}): DeferredExpression | null {
  const now = opts?.now ?? Date.now();
  const minAge = opts?.minAgeMs ?? 0;
  const items = loadItems(now);
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (now - it.createdAt < minAge) continue;
    if (opts?.kinds && !opts.kinds.includes(it.kind)) continue;
    items.splice(i, 1);
    saveItems(items);
    return it;
  }
  return null;
}

export function clearDeferredExpressions(): number {
  const prev = loadItems(Date.now()).length;
  saveItems([]);
  return prev;
}

export function formatDeferredPromptCue(item: DeferredExpression, now = Date.now()): string {
  const mins = Math.max(1, Math.round((now - item.createdAt) / 60_000));
  const ago = mins < 60 ? `大约 ${mins} 分钟前` : `刚才那一会儿`;
  if (item.kind === "agent_observe") {
    return `${ago}你注意到一件替他办妥/推进了的小成果（${item.text}），当时没急着播报；如果现在聊得顺手，可以像熟人一样顺嘴夸一句或提一嘴，别像系统通知那样念稿。`;
  }
  return `${ago}你原本有句话想跟他说（「${item.text}」），但因为当时他${item.suppressedBy}，你体贴地忍住没打扰；现在聊上了，如果顺口可以自然带一嘴（不顺口就不用硬提）。`;
}
