import { randomUUID } from "node:crypto";
import type { MigrationDatabase } from "../../storage/migrations/Migration";
import type { EvidenceProvenance } from "../evidence/EvidenceTypes";
import { resolveBeliefRevision } from "./BeliefRevision";
import {
  BELIEF_KINDS,
  BELIEF_STATUSES,
  type Belief,
  type BeliefEvidenceLink,
  type BeliefEvidenceRelation,
  type BeliefKind,
  type BeliefScope,
  type BeliefStatus,
  type BeliefVersion,
  type BeliefVersionOperation,
  type CreateBeliefInput,
  type ReviseBeliefInput,
} from "./BeliefTypes";

interface BeliefRow {
  id: string;
  user_id: string;
  companion_id: string;
  current_version: number;
  created_at: string;
  updated_at: string;
}

interface BeliefVersionRow {
  belief_id: string;
  version: number;
  statement: string;
  kind: BeliefKind;
  status: BeliefStatus;
  confidence: number | null;
  contexts_json: string;
  operation: BeliefVersionOperation;
  previous_version: number | null;
  related_beliefs_json: string;
  reason: string;
  created_at: string;
}

interface EvidenceLinkRow {
  evidence_id: string;
  relation: BeliefEvidenceRelation;
  weight: number | null;
}

export interface BeliefStoreOptions {
  createId?: () => string;
  now?: () => Date;
}

function requireText(value: string, name: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new TypeError(`${name} must be a non-empty string`);
  return trimmed;
}

function validateConfidence(value: number | undefined): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
    throw new RangeError("Belief confidence must be between 0 and 1");
  }
}

function parseStringArray(value: string, name: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      throw new TypeError(`${name} must contain a string array`);
    }
    return parsed;
  } catch (cause) {
    throw new Error(`Stored ${name} is not valid`, { cause });
  }
}

function normalizeContexts(values: readonly string[] = []): string[] {
  const normalized = values.map((value) => value.trim()).filter(Boolean);
  if (normalized.length !== values.length) throw new TypeError("Belief contexts cannot contain empty values");
  return [...new Set(normalized)];
}

function normalizeLinks(links: readonly BeliefEvidenceLink[] = []): BeliefEvidenceLink[] {
  const seen = new Set<string>();
  return links.map((link) => {
    const evidenceId = requireText(link.evidenceId, "evidenceId");
    if (!(["supports", "contradicts", "context"] as const).includes(link.relation)) {
      throw new TypeError(`Unknown evidence relation: ${link.relation}`);
    }
    if (link.weight !== undefined && (!Number.isFinite(link.weight) || link.weight < 0 || link.weight > 1)) {
      throw new RangeError("Evidence link weight must be between 0 and 1");
    }
    const key = `${evidenceId}\0${link.relation}`;
    if (seen.has(key)) throw new Error(`Duplicate evidence link: ${evidenceId}/${link.relation}`);
    seen.add(key);
    return { evidenceId, relation: link.relation, ...(link.weight === undefined ? {} : { weight: link.weight }) };
  });
}

export class BeliefStore {
  private readonly createId: () => string;
  private readonly now: () => Date;

  constructor(private readonly db: MigrationDatabase, options: BeliefStoreOptions = {}) {
    this.createId = options.createId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  create(input: CreateBeliefInput): Belief {
    if (!BELIEF_KINDS.includes(input.kind)) throw new TypeError(`Unknown belief kind: ${input.kind}`);
    const status = input.status ?? "active";
    if (!BELIEF_STATUSES.includes(status)) throw new TypeError(`Unknown belief status: ${status}`);
    validateConfidence(input.confidence);
    const id = input.id ? requireText(input.id, "belief id") : this.createId();
    const statement = requireText(input.statement, "belief statement");
    const userId = requireText(input.userId, "userId");
    const companionId = requireText(input.companionId, "companionId");
    const contexts = normalizeContexts(input.contexts);
    const links = normalizeLinks(input.evidence);
    const createdAt = this.now().toISOString();

    const insert = this.db.transaction(() => {
      this.validateEvidenceLinks(links, { userId, companionId });
      this.assertExplicitPreferenceHasUserEvidence(input.kind, status, links);
      this.db.prepare(`
        INSERT INTO beliefs(id, user_id, companion_id, current_version, created_at, updated_at)
        VALUES(?,?,?,?,?,?)
      `).run(id, userId, companionId, 1, createdAt, createdAt);
      this.insertVersion({
        beliefId: id,
        version: 1,
        statement,
        kind: input.kind,
        status,
        confidence: input.confidence,
        contexts,
        operation: "create",
        relatedBeliefIds: [],
        reason: input.reason?.trim() ?? "",
        evidence: links,
        createdAt,
      });
    });
    insert();
    return this.requireById(id);
  }

  revise(input: ReviseBeliefInput): Belief {
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new RangeError("expectedVersion must be a positive integer");
    }

    const reviseTransaction = this.db.transaction(() => {
      const beliefRow = this.getBeliefRow(input.beliefId);
      if (!beliefRow) throw new Error(`Belief not found: ${input.beliefId}`);
      if (beliefRow.current_version !== input.expectedVersion) {
        throw new Error(`Belief version conflict: expected ${input.expectedVersion}, current ${beliefRow.current_version}`);
      }
      const previous = this.requireVersion(input.beliefId, input.expectedVersion);
      const resolved = resolveBeliefRevision(previous, input);
      this.validateRelatedBeliefs(resolved.relatedBeliefIds, beliefRow);

      const inheritedLinks = previous.evidence;
      const addedLinks = normalizeLinks(input.evidence);
      const links = this.mergeLinks(inheritedLinks, addedLinks);
      const scope = { userId: beliefRow.user_id, companionId: beliefRow.companion_id };
      this.validateEvidenceLinks(addedLinks, scope);
      this.assertExplicitPreferenceHasUserEvidence(resolved.kind, resolved.status, links);

      const nextVersion = input.expectedVersion + 1;
      const createdAt = this.now().toISOString();
      this.insertVersion({
        beliefId: beliefRow.id,
        version: nextVersion,
        ...resolved,
        operation: input.operation,
        previousVersion: input.expectedVersion,
        evidence: links,
        createdAt,
      });
      const update = this.db.prepare(`
        UPDATE beliefs SET current_version=?, updated_at=?
        WHERE id=? AND current_version=?
      `).run(nextVersion, createdAt, beliefRow.id, input.expectedVersion);
      if (update.changes !== 1) throw new Error("Belief revision lost an optimistic concurrency race");
    });

    reviseTransaction();
    return this.requireById(input.beliefId);
  }

  getById(id: string): Belief | null {
    const row = this.getBeliefRow(id);
    if (!row) return null;
    return this.mapBelief(row, this.requireVersion(row.id, row.current_version));
  }

  getVersion(beliefId: string, version: number): BeliefVersion | null {
    const row = this.db.prepare(`
      SELECT * FROM belief_versions WHERE belief_id=? AND version=?
    `).get(beliefId, version) as BeliefVersionRow | undefined;
    return row ? this.mapVersion(row) : null;
  }

  getHistory(beliefId: string): BeliefVersion[] {
    const rows = this.db.prepare(`
      SELECT * FROM belief_versions WHERE belief_id=? ORDER BY version ASC
    `).all(beliefId) as BeliefVersionRow[];
    return rows.map((row) => this.mapVersion(row));
  }

  listCurrent(scope: BeliefScope, limit = 100): Belief[] {
    const safeLimit = Math.max(1, Math.min(1_000, Math.floor(limit)));
    const rows = this.db.prepare(`
      SELECT * FROM beliefs
      WHERE user_id=? AND companion_id=?
      ORDER BY updated_at DESC, id ASC LIMIT ?
    `).all(scope.userId, scope.companionId, safeLimit) as BeliefRow[];
    return rows.map((row) => this.mapBelief(row, this.requireVersion(row.id, row.current_version)));
  }

  private getBeliefRow(id: string): BeliefRow | null {
    return (this.db.prepare("SELECT * FROM beliefs WHERE id=?").get(id) as BeliefRow | undefined) ?? null;
  }

  private requireById(id: string): Belief {
    const belief = this.getById(id);
    if (!belief) throw new Error(`Belief was not persisted: ${id}`);
    return belief;
  }

  private requireVersion(beliefId: string, version: number): BeliefVersion {
    const result = this.getVersion(beliefId, version);
    if (!result) throw new Error(`Belief version not found: ${beliefId}@${version}`);
    return result;
  }

  private mapBelief(row: BeliefRow, version: BeliefVersion): Belief {
    return {
      id: row.id,
      userId: row.user_id,
      companionId: row.companion_id,
      currentVersion: row.current_version,
      version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapVersion(row: BeliefVersionRow): BeliefVersion {
    const evidenceRows = this.db.prepare(`
      SELECT evidence_id, relation, weight FROM belief_evidence
      WHERE belief_id=? AND belief_version=? ORDER BY evidence_id, relation
    `).all(row.belief_id, row.version) as EvidenceLinkRow[];
    return {
      beliefId: row.belief_id,
      version: row.version,
      statement: row.statement,
      kind: row.kind,
      status: row.status,
      ...(row.confidence === null ? {} : { confidence: row.confidence }),
      contexts: parseStringArray(row.contexts_json, "belief contexts"),
      operation: row.operation,
      ...(row.previous_version === null ? {} : { previousVersion: row.previous_version }),
      relatedBeliefIds: parseStringArray(row.related_beliefs_json, "related beliefs"),
      ...(row.reason ? { reason: row.reason } : {}),
      evidence: evidenceRows.map((link) => ({
        evidenceId: link.evidence_id,
        relation: link.relation,
        ...(link.weight === null ? {} : { weight: link.weight }),
      })),
      createdAt: row.created_at,
    };
  }

  private insertVersion(version: BeliefVersion): void {
    this.db.prepare(`
      INSERT INTO belief_versions(
        belief_id, version, statement, kind, status, confidence, contexts_json,
        operation, previous_version, related_beliefs_json, reason, created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      version.beliefId,
      version.version,
      version.statement,
      version.kind,
      version.status,
      version.confidence ?? null,
      JSON.stringify(version.contexts),
      version.operation,
      version.previousVersion ?? null,
      JSON.stringify(version.relatedBeliefIds),
      version.reason ?? "",
      version.createdAt,
    );
    const insertLink = this.db.prepare(`
      INSERT INTO belief_evidence(belief_id, belief_version, evidence_id, relation, weight)
      VALUES(?,?,?,?,?)
    `);
    for (const link of version.evidence) {
      insertLink.run(version.beliefId, version.version, link.evidenceId, link.relation, link.weight ?? null);
    }
  }

  private validateEvidenceLinks(links: readonly BeliefEvidenceLink[], scope: BeliefScope): void {
    const find = this.db.prepare(`
      SELECT provenance FROM evidence WHERE id=? AND user_id=? AND companion_id=?
    `);
    for (const link of links) {
      if (!find.get(link.evidenceId, scope.userId, scope.companionId)) {
        throw new Error(`Evidence not found in belief scope: ${link.evidenceId}`);
      }
    }
  }

  private assertExplicitPreferenceHasUserEvidence(
    kind: BeliefKind,
    status: BeliefStatus,
    links: readonly BeliefEvidenceLink[],
  ): void {
    if (kind !== "explicit_preference" || (status !== "active" && status !== "superseded")) return;
    const provenance = this.db.prepare("SELECT provenance FROM evidence WHERE id=?");
    const hasExplicitSupport = links.some((link) => {
      if (link.relation !== "supports") return false;
      const row = provenance.get(link.evidenceId) as { provenance: EvidenceProvenance } | undefined;
      return row?.provenance === "user_explicit";
    });
    if (!hasExplicitSupport) {
      throw new Error("An explicit preference requires supporting user_explicit evidence");
    }
  }

  private validateRelatedBeliefs(ids: readonly string[], owner: BeliefRow): void {
    const find = this.db.prepare("SELECT user_id, companion_id FROM beliefs WHERE id=?");
    for (const id of ids) {
      if (id === owner.id) throw new Error("A belief cannot be related to itself in a revision");
      const related = find.get(id) as { user_id: string; companion_id: string } | undefined;
      if (!related || related.user_id !== owner.user_id || related.companion_id !== owner.companion_id) {
        throw new Error(`Related belief not found in belief scope: ${id}`);
      }
    }
  }

  private mergeLinks(
    inherited: readonly BeliefEvidenceLink[],
    added: readonly BeliefEvidenceLink[],
  ): BeliefEvidenceLink[] {
    const merged = new Map<string, BeliefEvidenceLink>();
    for (const link of [...inherited, ...added]) merged.set(`${link.evidenceId}\0${link.relation}`, link);
    return [...merged.values()];
  }
}
