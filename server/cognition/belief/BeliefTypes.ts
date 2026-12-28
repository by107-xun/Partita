export const BELIEF_KINDS = [
  "observation",
  "pattern",
  "hypothesis",
  "explicit_preference",
  "constraint",
] as const;

export type BeliefKind = (typeof BELIEF_KINDS)[number];

export const BELIEF_STATUSES = [
  "active",
  "uncertain",
  "superseded",
  "invalid",
  "historical",
] as const;

export type BeliefStatus = (typeof BELIEF_STATUSES)[number];

export const BELIEF_REVISION_OPERATIONS = [
  "supersede",
  "contradict",
  "merge",
  "split",
  "relabel",
  "invalidate",
  "expire",
] as const;

export type BeliefRevisionOperation = (typeof BELIEF_REVISION_OPERATIONS)[number];
export type BeliefVersionOperation = "create" | BeliefRevisionOperation;
export type BeliefEvidenceRelation = "supports" | "contradicts" | "context";

export interface BeliefEvidenceLink {
  evidenceId: string;
  relation: BeliefEvidenceRelation;
  weight?: number;
}

export interface BeliefVersion {
  beliefId: string;
  version: number;
  statement: string;
  kind: BeliefKind;
  status: BeliefStatus;
  confidence?: number;
  contexts: string[];
  operation: BeliefVersionOperation;
  previousVersion?: number;
  relatedBeliefIds: string[];
  reason?: string;
  evidence: BeliefEvidenceLink[];
  createdAt: string;
}

export interface Belief {
  id: string;
  userId: string;
  companionId: string;
  currentVersion: number;
  version: BeliefVersion;
  createdAt: string;
  updatedAt: string;
}

export interface BeliefScope {
  userId: string;
  companionId: string;
}

export interface CreateBeliefInput extends BeliefScope {
  id?: string;
  statement: string;
  kind: BeliefKind;
  status?: BeliefStatus;
  confidence?: number;
  contexts?: string[];
  evidence?: BeliefEvidenceLink[];
  reason?: string;
}

export interface ReviseBeliefInput {
  beliefId: string;
  expectedVersion: number;
  operation: BeliefRevisionOperation;
  statement?: string;
  kind?: BeliefKind;
  status?: BeliefStatus;
  confidence?: number | null;
  contexts?: string[];
  evidence?: BeliefEvidenceLink[];
  relatedBeliefIds?: string[];
  reason?: string;
}
