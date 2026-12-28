import {
  BELIEF_KINDS,
  BELIEF_REVISION_OPERATIONS,
  BELIEF_STATUSES,
  type BeliefKind,
  type BeliefRevisionOperation,
  type BeliefStatus,
  type BeliefVersion,
  type ReviseBeliefInput,
} from "./BeliefTypes";

export interface ResolvedBeliefRevision {
  statement: string;
  kind: BeliefKind;
  status: BeliefStatus;
  confidence?: number;
  contexts: string[];
  relatedBeliefIds: string[];
  reason: string;
}

function validateConfidence(value: number | undefined): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
    throw new RangeError("Belief confidence must be between 0 and 1");
  }
}

function uniqueText(values: readonly string[], name: string): string[] {
  const normalized = values.map((value) => value.trim()).filter(Boolean);
  if (normalized.length !== values.length) throw new TypeError(`${name} cannot contain empty values`);
  return [...new Set(normalized)];
}

export function resolveBeliefRevision(
  previous: BeliefVersion,
  input: ReviseBeliefInput,
): ResolvedBeliefRevision {
  if (!BELIEF_REVISION_OPERATIONS.includes(input.operation)) {
    throw new TypeError(`Unknown belief revision operation: ${input.operation}`);
  }
  if (input.kind !== undefined && !BELIEF_KINDS.includes(input.kind)) {
    throw new TypeError(`Unknown belief kind: ${input.kind}`);
  }
  if (input.status !== undefined && !BELIEF_STATUSES.includes(input.status)) {
    throw new TypeError(`Unknown belief status: ${input.status}`);
  }

  const statement = input.statement === undefined ? previous.statement : input.statement.trim();
  if (!statement) throw new TypeError("Belief statement must be a non-empty string");
  const kind = input.kind ?? previous.kind;
  const confidence = input.confidence === null ? undefined : input.confidence ?? previous.confidence;
  validateConfidence(confidence);
  const contexts = input.contexts === undefined
    ? [...previous.contexts]
    : uniqueText(input.contexts, "Belief contexts");
  const requestedRelatedBeliefIds = uniqueText(input.relatedBeliefIds ?? [], "Related belief ids");
  const relatedBeliefIds = [...new Set([...previous.relatedBeliefIds, ...requestedRelatedBeliefIds])];
  const reason = input.reason?.trim() ?? "";

  if ((input.operation === "merge" || input.operation === "split") && requestedRelatedBeliefIds.length === 0) {
    throw new Error(`${input.operation} requires at least one related belief`);
  }
  if ((input.operation === "invalidate" || input.operation === "expire")
    && (statement !== previous.statement || kind !== previous.kind)) {
    throw new Error(`${input.operation} may only change belief validity state`);
  }
  if (input.operation === "relabel" && input.kind === undefined) {
    throw new Error("relabel requires a belief kind");
  }

  const defaultStatus: Record<BeliefRevisionOperation, BeliefStatus> = {
    supersede: "active",
    contradict: "uncertain",
    merge: "active",
    split: "active",
    relabel: previous.status,
    invalidate: "invalid",
    expire: "historical",
  };
  const forcedStatus = input.operation === "invalidate" || input.operation === "expire";

  return {
    statement,
    kind,
    status: forcedStatus ? defaultStatus[input.operation] : input.status ?? defaultStatus[input.operation],
    ...(confidence === undefined ? {} : { confidence }),
    contexts,
    relatedBeliefIds,
    reason,
  };
}
