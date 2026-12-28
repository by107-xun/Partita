export const REFLECT_WEIGHT = 24;

export const DEFAULT_IMPORTANCE = 3;

export function eventWeight(importance: unknown): number {
  const n = typeof importance === "number" && Number.isFinite(importance) ? importance : DEFAULT_IMPORTANCE;
  return Math.max(1, Math.min(5, Math.round(n)));
}

export function shouldReflect(accumulated: number): boolean {
  return accumulated >= REFLECT_WEIGHT;
}
