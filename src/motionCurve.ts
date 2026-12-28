export interface MotionSamples {
  duration: number;
  hz: number;
  samples: Record<string, number[]>;
}

function evalAt(seg: number[], t: number): number {
  if (!seg || seg.length < 2) return 0;
  let pt = seg[0], pv = seg[1], i = 2;
  if (t <= pt) return pv;
  while (i < seg.length) {
    const type = seg[i];
    if (type === 1) {
      const c1v = seg[i + 2], c2v = seg[i + 4], t1 = seg[i + 5], v1 = seg[i + 6];
      if (t <= t1) {
        const u = (t - pt) / (t1 - pt || 1), m = 1 - u;
        return m * m * m * pv + 3 * m * m * u * c1v + 3 * m * u * u * c2v + u * u * u * v1;
      }
      pt = t1; pv = v1; i += 7;
    } else if (type === 0) {
      const t1 = seg[i + 1], v1 = seg[i + 2];
      if (t <= t1) { return pv + (v1 - pv) * ((t - pt) / (t1 - pt || 1)); }
      pt = t1; pv = v1; i += 3;
    } else {
      const t1 = seg[i + 1], v1 = seg[i + 2];
      if (t < t1) return type === 2 ? pv : v1;
      pt = t1; pv = v1; i += 3;
    }
  }
  return pv;
}

export async function sampleMotionCurves(motionUrl: string, paramIds: string[], hz = 30): Promise<MotionSamples | null> {
  try {
    const d: any = await (await fetch(motionUrl)).json();
    const duration: number = d?.Meta?.Duration || 0;
    if (!(duration > 0)) return null;
    const want = new Set(paramIds);
    const samples: Record<string, number[]> = {};
    const n = Math.max(2, Math.round(duration * hz));
    for (const c of (d.Curves || [])) {
      if (c.Target === "Parameter" && want.has(c.Id)) {
        const arr: number[] = [];
        for (let k = 0; k < n; k++) arr.push(evalAt(c.Segments || [], (k / n) * duration));
        samples[c.Id] = arr;
      }
    }
    return Object.keys(samples).length ? { duration, hz, samples } : null;
  } catch { return null; }
}
