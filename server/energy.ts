import fs from "node:fs";
import { dataPath } from "./paths";
import { getAppTimeZone } from "./timezone";
import { getMood } from "./mood";

const ENERGY_PATH = dataPath("energy.json");

const BASE_MID = 0.55;
const BASE_AMP = 0.30;
const PEAK_HOUR = 15;
const FATIGUE_W = 0.60;
const MOOD_W = 0.15;
const DRAIN_PER_H = 0.028;
const RECOVER_HL_DAY = 5.0;
const RECOVER_HL_NIGHT = 1.6;
const NIGHT_START = 0, NIGHT_END = 7;
const TICK_CAP_MIN = 10;
export const SPEND = { work: 0.12, quickGui: 0.03, inner: 0.03, chatBurst: 0.015 } as const;

let fatigue = 0.15;
let vigor = 0;
let updatedAt = Date.now();
let lastAwakeTick = Date.now();

(function load() {
  try {
    const j = JSON.parse(fs.readFileSync(ENERGY_PATH, "utf8"));
    if (typeof j.fatigue === "number") fatigue = Math.max(0, Math.min(1, j.fatigue));
    if (typeof j.vigor === "number") vigor = Math.max(-0.3, Math.min(0.3, j.vigor));
    if (typeof j.updatedAt === "number") updatedAt = j.updatedAt;
  } catch {  }
})();

function save() {
  try { fs.writeFileSync(ENERGY_PATH, JSON.stringify({ fatigue, vigor, updatedAt }), "utf8"); } catch {  }
}

function hourBJ(atMs: number): number {
  const s = new Date(atMs).toLocaleString("en-US", { timeZone: getAppTimeZone(), hour12: false, hour: "2-digit", minute: "2-digit" });
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (!m) return 12;
  let h = Number(m[1]); if (h === 24) h = 0;
  return h + Number(m[2]) / 60;
}

function circadianBase(h: number): number {
  return BASE_MID + BASE_AMP * Math.cos(((h - PEAK_HOUR) / 24) * 2 * Math.PI);
}

function syncRecovery(now: number): void {
  if (now <= updatedAt) return;
  let t = updatedAt;
  const STEP = 30 * 60000;
  for (let i = 0; t < now && i < 200; i++) {
    const step = Math.min(now - t, STEP);
    const h = hourBJ(t + step / 2);
    const isNight = h >= NIGHT_START && h < NIGHT_END;
    const hl = isNight ? RECOVER_HL_NIGHT : RECOVER_HL_DAY;
    fatigue = Math.max(0, fatigue * Math.pow(0.5, (step / 3600000) / hl));
    t += step;
    if (fatigue < 0.004) break;
  }
  updatedAt = now;
}

export function initEnergy(): void {
  syncRecovery(Date.now());
  lastAwakeTick = Date.now();
  save();
  console.log(`[精力] 已就绪：${energyLabel()}（${energyDebug()}）`);
}

export function getEnergy(atMs = Date.now()): number {
  syncRecovery(atMs);
  const e = circadianBase(hourBJ(atMs)) + vigor + MOOD_W * getMood() - FATIGUE_W * fatigue;
  return Math.max(0, Math.min(1, e));
}

export function tickAwake(atMs = Date.now()): void {
  syncRecovery(atMs);
  const dtH = Math.min(TICK_CAP_MIN, Math.max(0, (atMs - lastAwakeTick) / 60000)) / 60;
  lastAwakeTick = atMs;
  if (dtH > 0) { fatigue = Math.min(1, fatigue + dtH * DRAIN_PER_H); save(); }
}

export function spendEnergy(amount: number, reason = ""): void {
  if (!(amount > 0)) return;
  syncRecovery(Date.now());
  fatigue = Math.min(1, fatigue + amount);
  save();
  console.log(`[精力] 消耗 +${amount.toFixed(2)}${reason ? `（${reason}）` : ""} → ${energyLabel()}（${energyDebug()}）`);
}

export function setVigor(v: number): void { vigor = Math.max(-0.3, Math.min(0.3, v)); save(); }
export function getVigor(): number { return vigor; }

export function energyLabel(): string {
  const e = getEnergy();
  if (e >= 0.75) return "此刻精神很好、干劲十足";
  if (e >= 0.55) return "此刻精神正常";
  if (e >= 0.38) return "此刻有点乏、没那么精神";
  if (e >= 0.22) return "此刻挺累的、提不太起劲";
  return "此刻很困/精疲力尽，只想歇着";
}

export function energyDebug(): string {
  return `energy ${getEnergy().toFixed(2)}｜疲劳 ${fatigue.toFixed(2)}｜基线 ${circadianBase(hourBJ(Date.now())).toFixed(2)}｜vigor ${vigor.toFixed(2)}`;
}
