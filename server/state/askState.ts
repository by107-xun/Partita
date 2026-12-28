import type { Pending } from "./askTypes";

export const askState = {
  pending: null as Pending | null,
};

let setter: ((p: Pending | null) => void) | null = null;
export function registerPendingSetter(fn: (p: Pending | null) => void): void { setter = fn; }
export function clearPendingIf(match: (p: Pending) => boolean): boolean {
  const p = askState.pending;
  if (!p || !match(p) || !setter) return false;
  setter(null);
  return true;
}
