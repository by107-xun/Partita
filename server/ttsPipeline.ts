export interface TtsPipelineEntry<T> {
  readonly gen: number;
  readonly waitLock: () => boolean;
  readonly canConcurrent: () => boolean;
  readonly isAborted: () => boolean;
  readonly synthesize: () => Promise<T | null>;
  readonly onReady: (result: T) => void;
  readonly onFinally?: () => void;
}

export class OrderedTtsPipeline<T> {
  private readonly maxConcurrency: number;
  private readonly entries: Array<{
    entry: TtsPipelineEntry<T>;
    started: boolean;
    done: boolean;
    result: T | null;
    error: unknown;
    hasError: boolean;
  }> = [];
  private inFlight = 0;
  private draining = false;

  constructor(maxConcurrency = 2) {
    this.maxConcurrency = Math.max(1, Math.min(4, Math.floor(maxConcurrency)));
  }

  enqueue(entry: TtsPipelineEntry<T>): void {
    this.entries.push({
      entry,
      started: false,
      done: false,
      result: null,
      error: null,
      hasError: false,
    });
    this.kick();
  }

  private kick(): void {
    this.flushReadyHead();

    for (let i = 0; i < this.entries.length; i++) {
      const slot = this.entries[i];
      if (slot.done) continue;
      if (slot.started) {
        if (slot.entry.waitLock()) break;
        continue;
      }
      if (slot.entry.isAborted()) {
        slot.started = true;
        slot.done = true;
        continue;
      }
      const blockedByHeadLock = this.entries
        .slice(0, i)
        .some((prev) => !prev.done && prev.entry.gen === slot.entry.gen && prev.entry.waitLock());
      if (blockedByHeadLock) break;

      const limit = slot.entry.canConcurrent() ? this.maxConcurrency : 1;
      if (this.inFlight >= limit) break;

      slot.started = true;
      this.inFlight++;
      Promise.resolve()
        .then(() => slot.entry.synthesize())
        .then(
          (res) => {
            slot.result = res;
            slot.done = true;
          },
          (err) => {
            slot.hasError = true;
            slot.error = err;
            slot.done = true;
          },
        )
        .finally(() => {
          this.inFlight = Math.max(0, this.inFlight - 1);
          this.kick();
        });

      if (slot.entry.waitLock()) break;
    }

    this.flushReadyHead();
  }

  private flushReadyHead(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.entries.length > 0 && this.entries[0].done) {
        const slot = this.entries.shift()!;
        try {
          if (!slot.hasError && slot.result !== null && !slot.entry.isAborted()) {
            slot.entry.onReady(slot.result);
          }
        } catch (err) {
          console.error("[TTS管线] 交付回调异常（已隔离）：", err);
        } finally {
          try {
            slot.entry.onFinally?.();
          } catch {  }
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
