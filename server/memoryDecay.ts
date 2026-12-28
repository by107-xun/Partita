export type PersonaMemoryScope = "shared" | "isolated";
export type FactFreshnessBand = "permanent" | "fresh" | "aging" | "stale";

export const CORE_PERMANENT_FACT_CATS = new Set([
  "名字",
  "雷区",
  "在意的人",
  "学校",
  "职业",
]);

export const ISOLATED_PERSONA_KEEP_CATS = new Set([
  "名字",
  "雷区",
]);

export const EPHEMERAL_FACT_CUE_RE =
  /(?:最近|这周|这阵子|这段时间|目前正在|正在学|正在追|正在打|备考|期末|考试|面试|赶项目|赶ddl|打算|准备去|计划去|临时|短期|这学期|这个月)/i;

export const SOFT_DECAY_AGING_DAYS = 21;
export const SOFT_DECAY_STALE_DAYS = 45;

export interface FactLike {
  category: string;
  content: string;
  updated_at?: string;
  created_at?: string;
}

export interface FactFreshnessResult {
  band: FactFreshnessBand;
  ageDays: number | null;
  weight: number;
  staleHint: string;
}

export function normalizePersonaMemoryScope(raw: unknown): PersonaMemoryScope {
  return raw === "isolated" ? "isolated" : "shared";
}

export function isCorePermanentCategory(category: string): boolean {
  return CORE_PERMANENT_FACT_CATS.has(String(category || "").trim());
}

export function isEphemeralFactText(text: string): boolean {
  return EPHEMERAL_FACT_CUE_RE.test(String(text || ""));
}

export function factAgeDays(
  fact: Pick<FactLike, "updated_at" | "created_at">,
  now = Date.now(),
): number | null {
  const raw = String(fact.updated_at || fact.created_at || "").trim();
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((now - parsed) / 86_400_000));
}

export function evaluateFactFreshness(
  fact: FactLike,
  now = Date.now(),
): FactFreshnessResult {
  const ageDays = factAgeDays(fact, now);
  if (isCorePermanentCategory(fact.category)) {
    return { band: "permanent", ageDays, weight: 1, staleHint: "" };
  }
  if (!isEphemeralFactText(fact.content) || ageDays === null) {
    return { band: "fresh", ageDays, weight: 1, staleHint: "" };
  }
  if (ageDays >= SOFT_DECAY_STALE_DAYS) {
    return {
      band: "stale",
      ageDays,
      weight: 0.72,
      staleHint: `已过${ageDays}天，可能已变化，提到时可轻声确认`,
    };
  }
  if (ageDays >= SOFT_DECAY_AGING_DAYS) {
    return {
      band: "aging",
      ageDays,
      weight: 0.88,
      staleHint: "",
    };
  }
  return { band: "fresh", ageDays, weight: 1, staleHint: "" };
}

export function filterFactsForPersonaScope<T extends { category: string }>(
  facts: readonly T[],
  scope: PersonaMemoryScope,
): T[] {
  if (scope !== "isolated") return [...facts];
  return facts.filter((f) => ISOLATED_PERSONA_KEEP_CATS.has(String(f.category || "").trim()));
}

export function findStaleTemporaryFacts<T extends FactLike>(
  facts: readonly T[],
  now = Date.now(),
): Array<T & { ageDays: number; staleHint: string }> {
  const out: Array<T & { ageDays: number; staleHint: string }> = [];
  for (const f of facts) {
    const res = evaluateFactFreshness(f, now);
    if (res.band === "stale" && res.ageDays !== null) {
      out.push({ ...f, ageDays: res.ageDays, staleHint: res.staleHint });
    }
  }
  return out.sort((a, b) => b.ageDays - a.ageDays);
}
