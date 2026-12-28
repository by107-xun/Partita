import { randomUUID } from "node:crypto";
import type { MigrationDatabase } from "../../storage/migrations/Migration";
import {
  EVIDENCE_PROVENANCES,
  EVIDENCE_PROVENANCE_WEIGHT,
  type CreateEvidenceInput,
  type Evidence,
  type EvidenceProvenance,
  type EvidenceScope,
} from "./EvidenceTypes";

interface EvidenceRow {
  id: string;
  provenance: EvidenceProvenance;
  content: string;
  payload_json: string;
  user_id: string;
  companion_id: string;
  conversation_id: string;
  session_id: string;
  device_id: string;
  encounter_id: string;
  source_event_id: string;
  captured_at: number;
  received_at: number;
  confidence: number | null;
  context_json: string;
  created_at: string;
}

export interface EvidenceStoreOptions {
  createId?: () => string;
  now?: () => Date;
}

function requireText(value: string, name: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new TypeError(`${name} must be a non-empty string`);
  return trimmed;
}

function stringifyJson(value: unknown, name: string): string {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError(`${name} must be JSON serializable`);
    return serialized;
  } catch (cause) {
    throw new TypeError(`${name} must be JSON serializable`, { cause });
  }
}

function parseJson<T>(value: string, name: string): T {
  try {
    return JSON.parse(value) as T;
  } catch (cause) {
    throw new Error(`Stored ${name} is not valid JSON`, { cause });
  }
}

function mapRow<TPayload>(row: EvidenceRow): Evidence<TPayload> {
  return {
    id: row.id,
    provenance: row.provenance,
    content: row.content,
    payload: parseJson<TPayload>(row.payload_json, "evidence payload"),
    identity: {
      userId: row.user_id,
      companionId: row.companion_id,
      conversationId: row.conversation_id,
      sessionId: row.session_id,
      deviceId: row.device_id,
      ...(row.encounter_id ? { encounterId: row.encounter_id } : {}),
    },
    capturedAt: row.captured_at,
    receivedAt: row.received_at,
    ...(row.confidence === null ? {} : { confidence: row.confidence }),
    context: parseJson(row.context_json, "evidence context"),
    ...(row.source_event_id ? { sourceEventId: row.source_event_id } : {}),
    createdAt: row.created_at,
  };
}

export class EvidenceStore {
  private readonly createId: () => string;
  private readonly now: () => Date;

  constructor(private readonly db: MigrationDatabase, options: EvidenceStoreOptions = {}) {
    this.createId = options.createId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  create<TPayload = Record<string, never>>(input: CreateEvidenceInput<TPayload>): Evidence<TPayload> {
    if (!EVIDENCE_PROVENANCES.includes(input.provenance)) {
      throw new TypeError(`Unknown evidence provenance: ${input.provenance}`);
    }
    if (!Number.isFinite(input.capturedAt) || !Number.isFinite(input.receivedAt)) {
      throw new TypeError("Evidence timestamps must be finite");
    }
    if (input.confidence !== undefined && (
      !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1
    )) {
      throw new RangeError("Evidence confidence must be between 0 and 1");
    }

    const id = input.id ? requireText(input.id, "evidence id") : this.createId();
    const content = input.content?.trim() ?? "";
    const payload = input.payload ?? ({} as TPayload);
    if (!content && input.payload === undefined) {
      throw new TypeError("Evidence requires content or payload");
    }
    const context = input.context ?? {};
    this.assertConfirmationProvenance(input.provenance, context, input.identity.userId, input.identity.companionId);

    const sourceEventId = input.sourceEventId?.trim() ?? "";
    const createdAt = this.now().toISOString();
    this.db.prepare(`
      INSERT INTO evidence(
        id, provenance, content, payload_json,
        user_id, companion_id, conversation_id, session_id, device_id, encounter_id,
        source_event_id, captured_at, received_at, confidence, context_json, created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id,
      input.provenance,
      content,
      stringifyJson(payload, "evidence payload"),
      requireText(input.identity.userId, "userId"),
      requireText(input.identity.companionId, "companionId"),
      input.identity.conversationId,
      input.identity.sessionId,
      input.identity.deviceId,
      input.identity.encounterId ?? "",
      sourceEventId,
      input.capturedAt,
      input.receivedAt,
      input.confidence ?? null,
      stringifyJson(context, "evidence context"),
      createdAt,
    );

    return this.getById<TPayload>(id) as Evidence<TPayload>;
  }

  getById<TPayload = unknown>(id: string): Evidence<TPayload> | null {
    const row = this.db.prepare("SELECT * FROM evidence WHERE id=?").get(id) as EvidenceRow | undefined;
    return row ? mapRow<TPayload>(row) : null;
  }

  listByScope(scope: EvidenceScope, limit = 100): Evidence[] {
    const safeLimit = Math.max(1, Math.min(1_000, Math.floor(limit)));
    const rows = this.db.prepare(`
      SELECT * FROM evidence
      WHERE user_id=? AND companion_id=?
      ORDER BY captured_at DESC, created_at DESC
      LIMIT ?
    `).all(scope.userId, scope.companionId, safeLimit) as EvidenceRow[];
    return rows.map((row) => mapRow(row));
  }

  private assertConfirmationProvenance(
    provenance: EvidenceProvenance,
    context: CreateEvidenceInput["context"],
    userId: string,
    companionId: string,
  ): void {
    if (!context?.userConfirmed || (provenance !== "system_action" && provenance !== "system_inference")) return;
    const confirmationId = context.confirmationEvidenceId?.trim();
    if (!confirmationId) {
      throw new Error(`${provenance} cannot be user-confirmed without user_explicit evidence`);
    }
    const confirmation = this.db.prepare(`
      SELECT provenance FROM evidence
      WHERE id=? AND user_id=? AND companion_id=?
    `).get(confirmationId, userId, companionId) as { provenance: EvidenceProvenance } | undefined;
    if (confirmation?.provenance !== "user_explicit") {
      throw new Error(`${provenance} confirmation must reference user_explicit evidence in the same scope`);
    }
  }
}

export function compareEvidenceStrength(a: Evidence, b: Evidence): number {
  const provenanceDifference = EVIDENCE_PROVENANCE_WEIGHT[b.provenance]
    - EVIDENCE_PROVENANCE_WEIGHT[a.provenance];
  if (provenanceDifference !== 0) return provenanceDifference;
  return (b.confidence ?? 0) - (a.confidence ?? 0);
}
