import type { SignalScope } from "../attention/signals";

export type ObservationSubject = "owner" | "pet" | "other" | "world";
export type ObservationKind = "activity" | "presence" | "utterance" | "event" | "place";
export type ActivityBasis = "said" | "probed" | "heard" | "phone" | "scene" | "watch";

export interface Observation {
  source: string;
  scope: SignalScope;
  subject: ObservationSubject;
  kind: ObservationKind;
  value: string;
  detail?: string;
  confidence: number;
  at: number;
  since?: number;
  basis?: ActivityBasis;
  extra?: Readonly<Record<string, unknown>>;
}

export interface ObservationSource {
  name: string;
  read(now: number): Observation[];
}

const sources = new Map<string, ObservationSource>();

export function registerObservationSource(src: ObservationSource): () => void {
  sources.set(src.name, src);
  return () => { if (sources.get(src.name) === src) sources.delete(src.name); };
}

export function readObservations(now = Date.now(), filter?: Partial<Pick<Observation, "subject" | "kind">>): Observation[] {
  const out: Observation[] = [];
  for (const src of sources.values()) {
    let got: Observation[] = [];
    try { got = src.read(now); } catch (e) { console.warn(`[观测] 「${src.name}」读坏了（这一轮当没报）：`, e instanceof Error ? e.message : e); }
    for (const o of got) {
      if (filter?.subject && o.subject !== filter.subject) continue;
      if (filter?.kind && o.kind !== filter.kind) continue;
      out.push(o);
    }
  }
  return out;
}

export function observationSourceNames(): string[] { return [...sources.keys()]; }
