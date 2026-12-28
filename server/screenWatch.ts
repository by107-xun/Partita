export const BIG_CHANGE = 0.30;
export const FATIGUE_MS = 3 * 60_000;
export const RESTLESS_WINDOW_MS = 15 * 60_000;
export const RESTLESS_HITS = 4;
export const RESTLESS_MS = 30 * 60_000;
export const RESTLESS_TIMER_MS = 15 * 60_000;

export interface WatchInput {
  now: number;
  delta: number;
  busy: boolean;
}

export type WatchVerdict =
  | { look: false; why: string }
  | { look: true; reason: "change" | "timer"; why: string };

export class ScreenWatchState {
  private lastLookAt = 0;
  private changeHits: number[] = [];
  private restlessUntil = 0;

  noteLook(now: number, byChange = false): void {
    this.lastLookAt = now;
    if (!byChange) return;
    this.changeHits = this.changeHits.filter((t) => now - t < RESTLESS_WINDOW_MS);
    this.changeHits.push(now);
    if (this.changeHits.length >= RESTLESS_HITS) {
      this.restlessUntil = now + RESTLESS_MS;
      this.changeHits = [];
    }
  }

  isRestless(now: number): boolean { return now < this.restlessUntil; }
  sinceLook(now: number): number { return this.lastLookAt ? now - this.lastLookAt : Number.POSITIVE_INFINITY; }
  reset(): void { this.lastLookAt = 0; this.changeHits = []; this.restlessUntil = 0; }
}

export function decideWatch(input: WatchInput, st: ScreenWatchState): WatchVerdict {
  if (input.busy) return { look: false, why: "这会儿不方便看（主人在说话或有判断在跑）" };

  const idle = st.sinceLook(input.now);

  if (st.isRestless(input.now)) {
    if (idle >= RESTLESS_TIMER_MS) return { look: true, reason: "timer", why: "画面一直在动，按点看一眼" };
    return { look: false, why: "画面一直在动，还没到下次看的点" };
  }

  if (idle < FATIGUE_MS) return { look: false, why: "刚看过没多久，歇会儿" };
  if (input.delta >= BIG_CHANGE) return { look: true, reason: "change", why: `画面换了（${Math.round(input.delta * 100)}%）` };
  return { look: false, why: "画面没什么变化" };
}
