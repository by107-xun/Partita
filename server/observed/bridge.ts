import { cnToNum } from "../judge/todoJudge";
import { groundPoint } from "../screenrec/logic";
import { ownerQuotes, type QuotePiece } from "../screenrec/ownerQuotes";

export interface RelatedPoint { point: string; why: "named" | "quoted" }

export function ownerRelatedPoints(points: readonly string[], pieces: readonly QuotePiece[], ownerNames: readonly string[]): RelatedPoint[] {
  const names = ownerNames.map((n) => n.trim()).filter((n) => n.length >= 2);
  const quoted = ownerQuotes(pieces, names).map((q) => q.text).join("\n");
  const out: RelatedPoint[] = [];
  for (const point of points) {
    if (names.some((n) => point.includes(n))) { out.push({ point, why: "named" }); continue; }
    if (quoted && groundPoint(point, quoted, cnToNum).ok) out.push({ point, why: "quoted" });
  }
  return out;
}

export const RELATED_WHY: Record<RelatedPoint["why"], string> = { named: "会上点到你", quoted: "会上跟你说的 / 你答应的" };
export function ownerMatterText(where: string, doing: string, r: RelatedPoint): string {
  return `[${where}]（${RELATED_WHY[r.why]}）${doing ? `${doing}：` : ""}${r.point}`;
}
