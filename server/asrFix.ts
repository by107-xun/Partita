import type { AsrFix } from "../shared/protocol";

export const ASR_FIX_MAX = 200;
export const ASR_FIX_ENV = "PARTITA_ASR_FIXES";

const squash = (s: string) => s.replace(/\s+/g, "");

export function cleanAsrFixes(v: unknown): AsrFix[] {
  const pairs: [unknown, unknown][] = Array.isArray(v)
    ? v.map((x) => [(x as Partial<AsrFix>)?.wrong, (x as Partial<AsrFix>)?.right])
    : v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).filter(([k]) => !k.startsWith("_")) : [];
  const out: AsrFix[] = [];
  for (const [w, r] of pairs) {
    const wrong = String(w ?? "").trim(), right = String(r ?? "").trim();
    if ([...squash(wrong)].length < 2 || !right || squash(wrong) === squash(right)) continue;
    if (out.some((o) => squash(o.wrong) === squash(wrong))) continue;
    out.push({ wrong, right });
  }
  return out.slice(0, ASR_FIX_MAX);
}

export function applyAsrFixes(text: string, fixes: AsrFix[]): string {
  if (!text || !fixes.length) return text;
  const list = [...fixes].sort((a, b) => squash(b.wrong).length - squash(a.wrong).length);
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(list.map((f) => [...squash(f.wrong)].map(esc).join("\\s*")).join("|"), "giu");
  const to = new Map(list.map((f) => [squash(f.wrong).toLowerCase(), f.right]));
  return text.replace(re, (m) => to.get(squash(m).toLowerCase()) ?? m);
}

export function asrFixesFromEnv(): AsrFix[] {
  try { return cleanAsrFixes(JSON.parse(process.env[ASR_FIX_ENV] ?? "[]")); } catch { return []; }
}
