export type FloorHolder = "idle" | "owner" | "pet";

export const QUIET_MS = 1500;
export const MUST_WAIT_CAP_MS = 3 * 60000;
export const OPTIONAL_WAIT_CAP_MS = 20000;

export interface FloorRequest {
  key: string;
  policy: "must" | "optional";
  say: () => void;
  fallback?: () => void;
}

interface Waiting extends FloorRequest { since: number }

export class ConversationFloor {
  private holder: FloorHolder = "idle";
  private since = 0;
  private queue: Waiting[] = [];

  get current(): FloorHolder { return this.holder; }
  get waitingCount(): number { return this.queue.length; }

  setHolder(holder: FloorHolder, now: number): void {
    if (holder === this.holder) return;
    this.holder = holder;
    this.since = now;
  }

  request(req: FloorRequest, now: number): void {
    const i = this.queue.findIndex((w) => w.key === req.key);
    const item: Waiting = { ...req, since: i >= 0 ? this.queue[i].since : now };
    if (i >= 0) this.queue[i] = item; else this.queue.push(item);
  }

  dropOptional(): void {
    this.queue = this.queue.filter((w) => w.policy === "must");
  }

  clear(): void { this.queue = []; }

  tick(now: number): void {
    if (!this.queue.length) return;

    const keep: Waiting[] = [];
    for (const w of this.queue) {
      const waited = now - w.since;
      const cap = w.policy === "must" ? MUST_WAIT_CAP_MS : OPTIONAL_WAIT_CAP_MS;
      if (waited < cap) { keep.push(w); continue; }
      if (w.policy === "must") w.fallback?.();
    }
    this.queue = keep;
    if (!this.queue.length) return;

    if (this.holder !== "idle") return;
    if (now - this.since < QUIET_MS) return;

    const next = this.queue.shift();
    next?.say();
  }
}
