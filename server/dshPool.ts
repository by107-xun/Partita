import path from "node:path";

export interface PoolConn<T, R> {
  run(turn: T): Promise<R>;
  cancel(): Promise<void>;
  alive(): boolean;
  close(): void;
}

export interface PoolJob {
  id: number;
  cwd: string;
  goal: string;
  state: "queued" | "running";
  since: number;
}

export interface PoolOptions<T, R> {
  open(cwd: string): Promise<PoolConn<T, R>>;
  max: number;
  idleMs: number;
  cancelled(): R;
  log?(line: string): void;
  now?(): number;
}

type Outcome<R> = { ok: true; value: R } | { ok: false; error: unknown };

interface Item<T, R> {
  job: PoolJob;
  turn: T;
  settle(o: Outcome<R>): void;
}

interface Slot<T, R> {
  key: string;
  cwd: string;
  conn: Promise<PoolConn<T, R>> | null;
  queue: Item<T, R>[];
  running: Item<T, R> | null;
  lastUsed: number;
  idle: ReturnType<typeof setTimeout> | null;
  pumping: boolean;
}

const NOTHING_LEFT = "排着的都被叫停了";

export function placeKey(cwd: string): string {
  const s = String(cwd || "").trim();
  if (!s) return "";
  return path.resolve(s).replace(/[\\/]+$/, "").toLowerCase();
}

function baseName(cwd: string): string {
  const s = String(cwd || "").trim().replace(/[\\/]+$/, "");
  return path.basename(s) || s;
}

export function placeLabel(cwd: string, others: readonly string[]): string {
  const mine = baseName(cwd);
  const k = placeKey(cwd);
  const clash = others.some((o) => placeKey(o) !== k && baseName(o).toLowerCase() === mine.toLowerCase());
  return clash ? String(cwd).trim() : mine;
}

export class DshPool<T, R> {
  private readonly o: PoolOptions<T, R>;
  private readonly slots = new Map<string, Slot<T, R>>();
  private readonly waiters: (() => void)[] = [];
  private seq = 0;

  constructor(options: PoolOptions<T, R>) {
    this.o = options;
  }

  submit(cwd: string, goal: string, turn: T): { id: number; done: Promise<R> } {
    const key = placeKey(cwd);
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { key, cwd, conn: null, queue: [], running: null, lastUsed: this.now(), idle: null, pumping: false };
      this.slots.set(key, slot);
    }
    const job: PoolJob = { id: ++this.seq, cwd, goal, state: "queued", since: this.now() };
    let item!: Item<T, R>;
    const done = new Promise<R>((resolve, reject) => {
      let settled = false;
      item = {
        job, turn,
        settle: (o) => {
          if (settled) return;
          settled = true;
          if (o.ok) resolve(o.value); else reject(o.error);
        },
      };
    });
    slot.queue.push(item);
    this.clearIdle(slot);
    void this.pump(slot);
    return { id: job.id, done };
  }

  jobs(): PoolJob[] {
    const out: PoolJob[] = [];
    for (const s of this.slots.values()) {
      if (s.running) out.push({ ...s.running.job });
      for (const it of s.queue) out.push({ ...it.job });
    }
    return out.sort((a, b) => a.id - b.id);
  }

  busy(): boolean {
    for (const s of this.slots.values()) if (s.running || s.queue.length) return true;
    return false;
  }

  ahead(id: number): number {
    for (const s of this.slots.values()) {
      if (s.running?.job.id === id) return 0;
      const i = s.queue.findIndex((it) => it.job.id === id);
      if (i >= 0) return i + (s.running ? 1 : 0);
    }
    return 0;
  }

  openSessions(): number {
    let n = 0;
    for (const s of this.slots.values()) if (s.conn) n++;
    return n;
  }

  async cancel(id?: number): Promise<number> {
    let n = 0;
    const waits: Promise<unknown>[] = [];
    for (const s of this.slots.values()) {
      for (let i = s.queue.length - 1; i >= 0; i--) {
        const it = s.queue[i];
        if (id !== undefined && it.job.id !== id) continue;
        s.queue.splice(i, 1);
        it.settle({ ok: true, value: this.o.cancelled() });
        n++;
      }
      const r = s.running;
      if (r && (id === undefined || r.job.id === id) && s.conn) {
        n++;
        waits.push(s.conn.then((c) => c.cancel()).catch((e: unknown) => {
          this.log(`[dsh] 打断没成：${e instanceof Error ? e.message : String(e)}`);
        }));
      }
    }
    await Promise.all(waits);
    return n;
  }

  closeAll(why = ""): void {
    for (const s of [...this.slots.values()]) {
      for (const it of s.queue.splice(0)) it.settle({ ok: true, value: this.o.cancelled() });
      this.closeConn(s, why || "全部收掉");
    }
    while (this.waiters.length) this.wake();
  }

  private now(): number { return this.o.now ? this.o.now() : Date.now(); }
  private log(s: string): void { this.o.log?.(s); }

  private async pump(slot: Slot<T, R>): Promise<void> {
    if (slot.pumping) return;
    slot.pumping = true;
    try {
      while (slot.queue.length) {
        let conn: PoolConn<T, R>;
        try {
          conn = await this.connFor(slot);
        } catch (e) {
          for (const it of slot.queue.splice(0)) it.settle({ ok: false, error: e });
          break;
        }
        const item = slot.queue.shift();
        if (!item) break;
        slot.running = item;
        item.job.state = "running";
        item.job.since = this.now();
        try {
          item.settle({ ok: true, value: await conn.run(item.turn) });
        } catch (e) {
          item.settle({ ok: false, error: e });
          if (!conn.alive()) this.closeConn(slot, "这一趟里进程没了");
        } finally {
          slot.running = null;
          slot.lastUsed = this.now();
        }
      }
    } finally {
      slot.pumping = false;
      this.drained(slot);
    }
  }

  private async connFor(slot: Slot<T, R>): Promise<PoolConn<T, R>> {
    if (slot.conn) {
      let c: PoolConn<T, R> | null = null;
      try { c = await slot.conn; } catch {  }
      if (c && c.alive()) return c;
      if (c) this.log(`[dsh] ${slot.cwd} 那个会话的进程已经不在了 → 换一个新的`);
      slot.conn = null;
    }
    while (this.openSessions() >= this.o.max) {
      const victim = this.idlest(slot);
      if (victim) { this.closeConn(victim, "给新地方腾位置"); continue; }
      this.log(`[dsh] 已经开着 ${this.o.max} 个地方、个个都在忙 → ${slot.cwd} 这件先等一个空出来`);
      await new Promise<void>((res) => this.waiters.push(res));
      if (!slot.queue.length) throw new Error(NOTHING_LEFT);
    }
    const opening = this.o.open(slot.cwd);
    slot.conn = opening;
    try {
      return await opening;
    } catch (e) {
      if (slot.conn === opening) slot.conn = null;
      this.wake();
      throw e;
    }
  }

  private idlest(except: Slot<T, R>): Slot<T, R> | null {
    let best: Slot<T, R> | null = null;
    for (const s of this.slots.values()) {
      if (s === except || !s.conn || s.running || s.queue.length) continue;
      if (!best || s.lastUsed < best.lastUsed) best = s;
    }
    return best;
  }

  private drained(slot: Slot<T, R>): void {
    if (slot.queue.length || slot.running) return;
    if (!slot.conn) { this.slots.delete(slot.key); this.wake(); return; }
    if (this.waiters.length) { this.closeConn(slot, "有别的地方在等位置"); return; }
    this.clearIdle(slot);
    slot.idle = setTimeout(() => {
      slot.idle = null;
      if (!slot.running && !slot.queue.length) this.closeConn(slot, "闲太久了");
    }, this.o.idleMs);
    slot.idle.unref?.();
  }

  private closeConn(slot: Slot<T, R>, why: string): void {
    this.clearIdle(slot);
    const p = slot.conn;
    slot.conn = null;
    if (p) {
      this.log(`[dsh] 收掉 ${slot.cwd} 那个会话（${why}）`);
      void p.then((c) => c.close(), () => undefined);
    }
    if (!slot.running && !slot.queue.length && !slot.pumping) this.slots.delete(slot.key);
    this.wake();
  }

  private clearIdle(slot: Slot<T, R>): void {
    if (slot.idle) { clearTimeout(slot.idle); slot.idle = null; }
  }

  private wake(): void {
    const w = this.waiters.shift();
    w?.();
  }
}
