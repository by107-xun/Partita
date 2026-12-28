export const METERS_PER_HPA = 8.3;
export const FLOOR_HEIGHT_M = 3.2;
export const GROUND_LOOKBACK_MS = 45 * 60_000;
export const CURRENT_FRESH_MS = 30 * 60_000;

interface Sample { hPa: number; atMs: number }
const samples: Sample[] = [];

export function notePressure(hPa: number, atMs: number): void {
  if (!Number.isFinite(hPa) || hPa < 300 || hPa > 1200 || !Number.isFinite(atMs)) return;
  const last = samples[samples.length - 1];
  if (last && last.atMs === atMs) return;
  samples.push({ hPa, atMs });
  const cut = atMs - 3 * 3_600_000;
  while (samples.length && samples[0].atMs < cut) samples.shift();
}

export interface FloorGuess { floor: number; heightM: number }

export function floorFrom(list: readonly Sample[], now: number): FloorGuess | null {
  const recent = list.filter((s) => s.atMs <= now && now - s.atMs <= GROUND_LOOKBACK_MS);
  const cur = [...recent].reverse().find((s) => now - s.atMs <= CURRENT_FRESH_MS);
  if (!cur || recent.length < 2) return null;
  const ground = Math.max(...recent.filter((s) => s.atMs <= cur.atMs).map((s) => s.hPa));
  const heightM = (ground - cur.hPa) * METERS_PER_HPA;
  if (heightM < 2) return null;
  return { floor: 1 + Math.round(heightM / FLOOR_HEIGHT_M), heightM: Math.round(heightM * 10) / 10 };
}

export function floorNow(now = Date.now()): FloorGuess | null { return floorFrom(samples, now); }

export function _resetFloorSamples(): void { samples.length = 0; }

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
export function floorOfPlace(text: string): number | null {
  const direct = /(\d{1,2}|[一二两三四五六七八九十]{1,2})\s*(?:楼|层|F\b)/i.exec(text);
  if (direct) {
    const raw = direct[1];
    const n = /^\d+$/.test(raw) ? Number(raw) : raw === "十" ? 10 : raw.length === 2 && raw[0] === "十" ? 10 + (CN_NUM[raw[1]] ?? 0) : CN_NUM[raw] ?? NaN;
    return Number.isFinite(n) && n >= 1 && n <= 60 ? n : null;
  }
  for (const m of text.matchAll(/(?<![\d:：.月号日年])([A-Za-z]?)(\d{3,4})(?![\d:：.月号日点分])/g)) {
    const digits = m[2];
    if (digits.length === 4 && /^(19|20)\d\d$/.test(digits)) continue;
    const f = digits.length === 3 ? Number(digits[0]) : Number(digits.slice(0, 2));
    if (f >= 1 && f <= 60) return f;
  }
  return null;
}
