import fs from "node:fs";
import { dataPath } from "./paths";

export const IMAGE_REST_DEFAULT_SEC = 20;
export const IMAGE_REST_MAX_SEC = 300;

interface Saved { phoneCloud?: unknown; restSec?: unknown }
const file = () => dataPath("local-image.json");
function load(): Saved { try { return JSON.parse(fs.readFileSync(file(), "utf8")) as Saved; } catch { return {}; } }

export function clampRest(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(IMAGE_REST_MAX_SEC, Math.max(0, n)) : IMAGE_REST_DEFAULT_SEC;
}

export function phoneImageCloud(): boolean { return load().phoneCloud === true; }
export function imageRestSec(): number { const s = load(); return s.restSec === undefined ? IMAGE_REST_DEFAULT_SEC : clampRest(s.restSec); }

export function setLocalImage(patch: { phoneCloud?: boolean; restSec?: number }): void {
  const next = { phoneCloud: phoneImageCloud(), restSec: imageRestSec(), ...(typeof patch.phoneCloud === "boolean" ? { phoneCloud: patch.phoneCloud } : {}), ...(patch.restSec !== undefined ? { restSec: clampRest(patch.restSec) } : {}) };
  try { fs.writeFileSync(file(), JSON.stringify(next), "utf8"); } catch {  }
  console.log(`[看图] 手机递来的图${next.phoneCloud ? "交给云端看" : "只在本机看"}｜本机看图每张之间歇 ${next.restSec} 秒`);
}

let chain: Promise<unknown> = Promise.resolve();
let lastEnd = 0;

export function waitMs(lastEndMs: number, restSec: number, now: number): number {
  return lastEndMs ? Math.max(0, lastEndMs + restSec * 1000 - now) : 0;
}

export function localImageTurn<T>(fn: () => Promise<T>, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  const run = chain.then(async () => {
    const w = waitMs(lastEnd, imageRestSec(), Date.now());
    if (w > 0) await sleep(w);
    try { return await fn(); } finally { lastEnd = Date.now(); }
  });
  chain = run.catch(() => {  });
  return run;
}
