export interface SilentWechatItem {
  from: string;
  preview: string;
  kind: "todo" | "help" | "msg";
  atMs: number;
}

export interface FlushedWechatBatch {
  count: number;
  sources: string[];
  summary: string;
  items: SilentWechatItem[];
}

const MAX_BATCH_ITEMS = 40;
let queue: SilentWechatItem[] = [];
const flushListeners: Array<(batch: FlushedWechatBatch) => void> = [];

export function onWorkWechatBatchFlushed(fn: (batch: FlushedWechatBatch) => void): () => void {
  flushListeners.push(fn);
  return () => {
    const i = flushListeners.indexOf(fn);
    if (i >= 0) flushListeners.splice(i, 1);
  };
}

export function enqueueSilentWechatItem(item: SilentWechatItem): number {
  const from = String(item.from || "微信").trim().slice(0, 32);
  const preview = String(item.preview || "").trim().slice(0, 60);
  if (!preview) return queue.length;
  const dup = queue.some((q) => q.from === from && q.preview === preview && Math.abs(q.atMs - item.atMs) < 5 * 60_000);
  if (dup) return queue.length;
  queue.push({ from, preview, kind: item.kind, atMs: item.atMs || Date.now() });
  if (queue.length > MAX_BATCH_ITEMS) queue = queue.slice(-MAX_BATCH_ITEMS);
  return queue.length;
}

export function peekWorkWechatBatch(): { count: number; sources: string[] } {
  const sources = [...new Set(queue.map((q) => q.from))];
  return { count: queue.length, sources };
}

export function formatWorkWechatBatchSummary(items: readonly SilentWechatItem[]): FlushedWechatBatch {
  const sources = [...new Set(items.map((i) => i.from))];
  const shownSources = sources.slice(0, 4).join("、") + (sources.length > 4 ? ` 等 ${sources.length} 个会话` : "");
  const todoCount = items.filter((i) => i.kind === "todo").length;
  const helpCount = items.filter((i) => i.kind === "help").length;
  const detailBits: string[] = [];
  if (todoCount) detailBits.push(`${todoCount} 条疑似待办`);
  if (helpCount) detailBits.push(`${helpCount} 条帮办线索`);
  const tail = detailBits.length ? `（含 ${detailBits.join("、")}，均已整理进控制台待确认）` : "";
  const summary = items.length
    ? `离开办公地点啦，刚才上班期间静默攒下 ${items.length} 条私人微信动态（来自 ${shownSources}）${tail}`
    : "";
  return {
    count: items.length,
    sources,
    summary,
    items: [...items],
  };
}

export function flushWorkWechatBatch(): FlushedWechatBatch | null {
  if (!queue.length) return null;
  const snapshot = queue;
  queue = [];
  const batch = formatWorkWechatBatchSummary(snapshot);
  for (const fn of flushListeners) {
    try { fn(batch); } catch {  }
  }
  return batch;
}

export function _resetWorkWechatBatchForTest(): void {
  queue = [];
  flushListeners.length = 0;
}
