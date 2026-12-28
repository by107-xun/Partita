export interface ShutdownHookEntry {
  name: string;
  fn: () => void;
}

const hooks: ShutdownHookEntry[] = [];
let executed = false;

export function registerShutdownHook(name: string, fn: () => void): () => void {
  const entry: ShutdownHookEntry = { name: String(name || "unnamed"), fn };
  hooks.push(entry);
  return () => {
    const idx = hooks.indexOf(entry);
    if (idx >= 0) hooks.splice(idx, 1);
  };
}

export function runGracefulShutdown(reason = "shutdown"): {
  ran: boolean;
  reason: string;
  okHooks: string[];
  failedHooks: Array<{ name: string; error: string }>;
} {
  if (executed) {
    return { ran: false, reason, okHooks: [], failedHooks: [] };
  }
  executed = true;
  const okHooks: string[] = [];
  const failedHooks: Array<{ name: string; error: string }> = [];
  for (let i = hooks.length - 1; i >= 0; i--) {
    const h = hooks[i];
    try {
      h.fn();
      okHooks.push(h.name);
    } catch (e) {
      failedHooks.push({ name: h.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { ran: true, reason, okHooks, failedHooks };
}

export function _resetShutdownForTest(): void {
  hooks.length = 0;
  executed = false;
}
