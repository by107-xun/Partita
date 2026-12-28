export type ExpParam = { id: string; value: number; blend: string };
export type AvatarExpression = { name: string; file: string; params: ExpParam[] };
export type AvatarMotion = { name: string; file: string; group: string; index: number; dur?: number; moved?: { id: string; peak: number }[]; paramIds?: string[] };
export type AvatarAssets = { expressions: AvatarExpression[]; motions: AvatarMotion[] };

const dirOf = (url: string) => url.slice(0, url.lastIndexOf("/") + 1);
function curvePeakAbs(seg: number[]): number {
  if (!seg || seg.length < 2) return 0;
  let max = Math.abs(seg[1] || 0), i = 2;
  while (i < seg.length) {
    if (seg[i] === 1) { max = Math.max(max, Math.abs(seg[i + 2] || 0), Math.abs(seg[i + 4] || 0), Math.abs(seg[i + 6] || 0)); i += 7; }
    else { max = Math.max(max, Math.abs(seg[i + 2] || 0)); i += 3; }
  }
  return max;
}
const stem = (file: string) => (file.split("/").pop() || file).replace(/\.(exp3|motion3)\.json$/i, "");

export async function extractAvatarAssets(modelUrl: string): Promise<AvatarAssets> {
  const out: AvatarAssets = { expressions: [], motions: [] };
  try {
    const m3: any = await (await fetch(modelUrl)).json();
    const base = dirOf(modelUrl);
    for (const e of (m3?.FileReferences?.Expressions || [])) {
      try {
        const j: any = await (await fetch(base + e.File)).json();
        out.expressions.push({
          name: e.Name || stem(e.File),
          file: e.File,
          params: (j?.Parameters || []).map((p: any) => ({ id: p.Id, value: p.Value, blend: p.Blend || "Add" })),
        });
      } catch {  }
    }
    const motGroups = m3?.FileReferences?.Motions || {};
    for (const g of Object.keys(motGroups)) {
      const arr = motGroups[g] || [];
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        if (!m?.File) continue;
        let dur: number | undefined; let moved: { id: string; peak: number }[] | undefined; let paramIds: string[] | undefined;
        try {
          const mj: any = await (await fetch(base + m.File)).json();
          const d = mj?.Meta?.Duration; if (d > 0) dur = d;
          paramIds = Array.from(new Set<string>((mj?.Curves || []).filter((c: any) => c?.Target === "Parameter" && c?.Id).map((c: any) => c.Id as string)));
          const all = (mj?.Curves || [])
            .filter((c: any) => c?.Target === "Parameter" && c?.Id)
            .map((c: any) => ({ id: c.Id as string, peak: +curvePeakAbs(c.Segments || []).toFixed(2) }))
            .filter((x: any) => x.peak > 0.05)
            .sort((a: any, b: any) => b.peak - a.peak);
          if (all.length) moved = all.slice(0, 12);
        } catch {  }
        out.motions.push({ name: stem(m.File), file: m.File, group: g, index: i, dur, moved, paramIds });
      }
    }
  } catch {  }
  return out;
}
