export const STARVED_RATIO = 2;
export const MAX_REARM = 1;

export interface Deadline {
  signal: AbortSignal;
  done(): void;
}

export function starved(budgetMs: number, sleptMs: number): boolean {
  return sleptMs >= budgetMs * STARVED_RATIO;
}

export function deadline(
  budgetMs: number,
  tag = "",
  now: () => number = Date.now,
  schedule: (fn: () => void, ms: number) => NodeJS.Timeout = setTimeout,
  cancel: (t: NodeJS.Timeout) => void = clearTimeout,
): Deadline {
  const ctrl = new AbortController();
  let armedAt = now();
  let left = MAX_REARM;
  let timer: NodeJS.Timeout;

  const ring = (): void => {
    const slept = now() - armedAt;
    if (left > 0 && starved(budgetMs, slept)) {
      left--;
      console.log(`[掐表] ${tag || "这一次"}：闹钟该 ${budgetMs}ms 响，实到 ${slept}ms`
        + "——这段时间事件循环被堵着，对面根本没被问到，不算它超时，重新计时");
      armedAt = now();
      timer = schedule(ring, budgetMs);
      return;
    }
    ctrl.abort();
  };

  timer = schedule(ring, budgetMs);
  return { signal: ctrl.signal, done: () => cancel(timer) };
}
