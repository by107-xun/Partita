import type { OngoingView } from "../../../shared/behavior/BehaviorTypes";

export type OngoingSource = "work_task" | "conversation";

export interface OngoingCandidate {
  key: string;
  source: OngoingSource;
  ongoing: OngoingView;
}

const SOURCE_PRIORITY: Readonly<Record<OngoingSource, number>> = Object.freeze({
  work_task: 300,
  conversation: 200,
});

function ongoingIsLive(ongoing: OngoingView): boolean {
  return ongoing.status === "active" || ongoing.status === "waiting";
}

function compareCandidate(a: OngoingCandidate, b: OngoingCandidate): number {
  const source = SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
  if (source) return source;
  const status = Number(b.ongoing.status === "active") - Number(a.ongoing.status === "active");
  if (status) return status;
  const updated = b.ongoing.updatedAt - a.ongoing.updatedAt;
  if (updated) return updated;
  const started = b.ongoing.startedAt - a.ongoing.startedAt;
  if (started) return started;
  return a.key.localeCompare(b.key);
}

/** Keeps upstream ongoing candidates isolated by conversation and exposes one lightweight current view. */
export class OngoingProvider {
  private readonly scopes = new Map<string, Map<string, OngoingCandidate>>();

  upsert(scope: string, candidate: OngoingCandidate): void {
    let candidates = this.scopes.get(scope);
    if (!candidates) {
      candidates = new Map<string, OngoingCandidate>();
      this.scopes.set(scope, candidates);
    }
    candidates.set(candidate.key, {
      ...candidate,
      ongoing: { ...candidate.ongoing },
    });
  }

  remove(scope: string, key: string): void {
    const candidates = this.scopes.get(scope);
    candidates?.delete(key);
    if (candidates?.size === 0) this.scopes.delete(scope);
  }

  replaceSource(
    scope: string,
    source: OngoingSource,
    replacements: readonly OngoingCandidate[],
  ): void {
    for (const candidate of replacements) {
      if (candidate.source !== source) {
        throw new TypeError(`ongoing candidate ${candidate.key} does not belong to source ${source}`);
      }
    }
    const candidates = this.scopes.get(scope);
    if (candidates) {
      for (const [key, candidate] of candidates) {
        if (candidate.source === source) candidates.delete(key);
      }
      if (candidates.size === 0) this.scopes.delete(scope);
    }
    for (const candidate of replacements) {
      this.upsert(scope, candidate);
    }
  }

  current(scope: string, source?: OngoingSource): OngoingView | undefined {
    const candidates = [...(this.scopes.get(scope)?.values() ?? [])]
      .filter((candidate) => (!source || candidate.source === source) && ongoingIsLive(candidate.ongoing))
      .sort(compareCandidate);
    return candidates[0] ? { ...candidates[0].ongoing } : undefined;
  }

  clearScope(scope: string): void {
    this.scopes.delete(scope);
  }
}
