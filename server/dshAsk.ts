export type OwnerAnswer = "allow" | "reject";
export type AskOutcome = OwnerAnswer | "cancelled";

export const ASK_TIMEOUT_MS = 3 * 60_000;

interface Pending {
  resolve: (o: AskOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
}

const waiting = new Map<string, Pending>();

export function askCount(): number { return waiting.size; }
export function askIds(): string[] { return [...waiting.keys()]; }

export function askOwner(id: string, signal?: AbortSignal, timeoutMs = ASK_TIMEOUT_MS): Promise<AskOutcome> {
  cancelAsk(id);
  if (signal?.aborted) return Promise.resolve("cancelled");
  return new Promise<AskOutcome>((resolve) => {
    const done = (o: AskOutcome) => {
      const p = waiting.get(id);
      if (!p) return;
      waiting.delete(id);
      clearTimeout(p.timer);
      if (p.signal && p.onAbort) p.signal.removeEventListener("abort", p.onAbort);
      resolve(o);
    };
    const timer = setTimeout(() => done("reject"), Math.max(1, timeoutMs));
    const onAbort = () => done("cancelled");
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    waiting.set(id, { resolve: done, timer, onAbort, signal });
  });
}

export function answerAsk(id: string, answer: OwnerAnswer): boolean {
  const p = waiting.get(id);
  if (!p) return false;
  p.resolve(answer);
  return true;
}

export function latestAskId(): string | null {
  let last: string | null = null;
  for (const k of waiting.keys()) last = k;
  return last;
}

export function cancelAsk(id: string): boolean {
  const p = waiting.get(id);
  if (!p) return false;
  p.resolve("cancelled");
  return true;
}

export function cancelAllAsks(): number {
  const n = waiting.size;
  for (const id of [...waiting.keys()]) cancelAsk(id);
  return n;
}

export function oneAtATime(): <X>(fn: () => Promise<X>) => Promise<X> {
  let tail: Promise<unknown> = Promise.resolve();
  return <X>(fn: () => Promise<X>): Promise<X> => {
    const run = tail.then(fn, fn);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
}
