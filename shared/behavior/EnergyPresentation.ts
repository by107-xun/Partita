export interface EnergyPresentation {
  energy: number;
  sleepiness: number;
  baseOpenness: number;
  blinkDurationScale: number;
  blinkIntervalScale: number;
  gazeResponseScale: number;
}

function clampUnit(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const x = clampUnit((value - edge0) / (edge1 - edge0), 0);
  return x * x * (3 - 2 * x);
}

/** Shared renderer policy: normal energy stays fully awake; only genuinely low energy adds sleepiness. */
export function energyPresentation(energyValue: number | undefined): EnergyPresentation {
  const energy = clampUnit(energyValue, 0.6);
  const sleepiness = 1 - smoothstep(0.08, 0.38, energy);
  return {
    energy,
    sleepiness,
    baseOpenness: 1 - sleepiness * 0.38,
    blinkDurationScale: 1 + sleepiness * 0.55,
    blinkIntervalScale: 1 + sleepiness * 0.2,
    gazeResponseScale: 1 - sleepiness * 0.35,
  };
}
