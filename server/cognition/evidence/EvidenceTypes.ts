import type { RuntimeIdentity } from "../../runtime/state/RuntimeIdentity";

export const EVIDENCE_PROVENANCES = [
  "user_explicit",
  "user_action",
  "environment_observation",
  "audio_observation",
  "visual_observation",
  "external_metadata",
  "system_action",
  "system_inference",
] as const;

export type EvidenceProvenance = (typeof EVIDENCE_PROVENANCES)[number];

export const EVIDENCE_PROVENANCE_WEIGHT: Readonly<Record<EvidenceProvenance, number>> = Object.freeze({
  user_explicit: 1,
  user_action: 0.8,
  environment_observation: 0.7,
  audio_observation: 0.65,
  visual_observation: 0.65,
  external_metadata: 0.6,
  system_action: 0.35,
  system_inference: 0.25,
});

export interface EvidenceContext extends Record<string, unknown> {
  userConfirmed?: boolean;
  confirmationEvidenceId?: string;
}

export interface Evidence<TPayload = unknown> {
  id: string;
  provenance: EvidenceProvenance;
  content: string;
  payload: TPayload;
  identity: RuntimeIdentity;
  capturedAt: number;
  receivedAt: number;
  confidence?: number;
  context: EvidenceContext;
  sourceEventId?: string;
  createdAt: string;
}

export interface CreateEvidenceInput<TPayload = unknown> {
  id?: string;
  provenance: EvidenceProvenance;
  content?: string;
  payload?: TPayload;
  identity: RuntimeIdentity;
  capturedAt: number;
  receivedAt: number;
  confidence?: number;
  context?: EvidenceContext;
  sourceEventId?: string;
}

export interface EvidenceScope {
  userId: string;
  companionId: string;
}
