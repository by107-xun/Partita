import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { RuntimeIdentity } from "../../runtime/state/RuntimeIdentity";
import { v2FoundationMigration } from "../../storage/migrations/001_v2_foundation";
import { runMigrations } from "../../storage/migrations/MigrationRunner";
import { EvidenceStore } from "../evidence/EvidenceStore";
import { BeliefStore } from "./BeliefStore";

const identity: RuntimeIdentity = {
  userId: "local-user",
  companionId: "partita",
  conversationId: "default",
  sessionId: "session-1",
  deviceId: "desktop-pet",
};

function setup(): {
  db: Database.Database;
  evidence: EvidenceStore;
  beliefs: BeliefStore;
} {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  runMigrations(db, [v2FoundationMigration]);
  let evidenceId = 0;
  let beliefId = 0;
  let tick = 0;
  return {
    db,
    evidence: new EvidenceStore(db, {
      createId: () => `evidence-${++evidenceId}`,
      now: () => new Date(1_700_000_000_000 + tick++),
    }),
    beliefs: new BeliefStore(db, {
      createId: () => `belief-${++beliefId}`,
      now: () => new Date(1_700_000_000_000 + tick++),
    }),
  };
}

test("belief revisions append versions and inherit evidence", () => {
  const { db, evidence, beliefs } = setup();
  try {
    const source = evidence.create({
      provenance: "user_explicit",
      content: "Zhang San is my junior",
      identity,
      capturedAt: 1,
      receivedAt: 2,
    });
    const created = beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "Zhang San is a colleague",
      kind: "hypothesis",
      status: "uncertain",
      confidence: 0.4,
      evidence: [{ evidenceId: source.id, relation: "context" }],
    });
    const revised = beliefs.revise({
      beliefId: created.id,
      expectedVersion: 1,
      operation: "supersede",
      statement: "Zhang San is the user's junior",
      confidence: 0.95,
      evidence: [{ evidenceId: source.id, relation: "supports", weight: 1 }],
      reason: "The user clarified the relationship",
    });

    assert.equal(revised.currentVersion, 2);
    assert.equal(revised.version.statement, "Zhang San is the user's junior");
    assert.equal(revised.version.previousVersion, 1);
    assert.deepEqual(revised.version.evidence.map((item) => item.relation), ["context", "supports"]);
    const history = beliefs.getHistory(created.id);
    assert.equal(history.length, 2);
    assert.equal(history[0]?.statement, "Zhang San is a colleague");
    assert.equal(history[0]?.operation, "create");
  } finally {
    db.close();
  }
});

test("explicit preferences require explicit supporting user evidence", () => {
  const { db, evidence, beliefs } = setup();
  try {
    const inferred = evidence.create({
      provenance: "system_inference",
      content: "The user may prefer warm light",
      identity,
      capturedAt: 1,
      receivedAt: 1,
    });
    assert.throws(() => beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "The user explicitly prefers warm light",
      kind: "explicit_preference",
      evidence: [{ evidenceId: inferred.id, relation: "supports" }],
    }), /requires supporting user_explicit evidence/);

    const explicit = evidence.create({
      provenance: "user_explicit",
      content: "I like warm light",
      identity,
      capturedAt: 2,
      receivedAt: 2,
    });
    const preference = beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "The user explicitly prefers warm light",
      kind: "explicit_preference",
      evidence: [{ evidenceId: explicit.id, relation: "supports" }],
    });
    assert.equal(preference.version.kind, "explicit_preference");
  } finally {
    db.close();
  }
});

test("all revision operations preserve history and source chains", () => {
  const { db, evidence, beliefs } = setup();
  try {
    const source = evidence.create({
      provenance: "user_explicit",
      content: "First source",
      identity,
      capturedAt: 1,
      receivedAt: 1,
    });
    const counterSource = evidence.create({
      provenance: "external_metadata",
      content: "Independent counter source",
      identity,
      capturedAt: 2,
      receivedAt: 2,
    });
    const first = beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "First statement",
      kind: "hypothesis",
      evidence: [{ evidenceId: source.id, relation: "supports" }],
    });
    const related = beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "Related statement",
      kind: "observation",
      evidence: [{ evidenceId: counterSource.id, relation: "supports" }],
    });

    beliefs.revise({
      beliefId: first.id,
      expectedVersion: 1,
      operation: "contradict",
      relatedBeliefIds: [related.id],
      evidence: [{ evidenceId: counterSource.id, relation: "contradicts" }],
      reason: "Conflicting interpretation",
    });
    beliefs.revise({
      beliefId: first.id,
      expectedVersion: 2,
      operation: "merge",
      relatedBeliefIds: [related.id],
    });
    beliefs.revise({
      beliefId: first.id,
      expectedVersion: 3,
      operation: "split",
      relatedBeliefIds: [related.id],
    });
    beliefs.revise({
      beliefId: first.id,
      expectedVersion: 4,
      operation: "relabel",
      kind: "pattern",
    });
    beliefs.revise({ beliefId: first.id, expectedVersion: 5, operation: "invalidate" });
    const expired = beliefs.revise({ beliefId: first.id, expectedVersion: 6, operation: "expire" });

    const history = beliefs.getHistory(first.id);
    assert.deepEqual(history.map((version) => version.operation), [
      "create", "contradict", "merge", "split", "relabel", "invalidate", "expire",
    ]);
    assert.equal(expired.version.status, "historical");
    assert.equal(history[4]?.kind, "pattern");
    assert.deepEqual(history[2]?.relatedBeliefIds, [related.id]);
    assert.deepEqual(history[3]?.relatedBeliefIds, [related.id]);
    assert.deepEqual(history[6]?.relatedBeliefIds, [related.id]);
    assert.equal(history[0]?.evidence.length, 1);
    assert.equal(history.slice(1).every((version) => version.evidence.length === 2), true);
    assert.equal(beliefs.getHistory(related.id)[0]?.evidence.length, 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM evidence").get() as { n: number }).n, 2);
  } finally {
    db.close();
  }
});

test("failed revision transaction leaves no partial version", () => {
  const { db, beliefs } = setup();
  try {
    const belief = beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "Stable statement",
      kind: "observation",
    });
    db.exec(`
      CREATE TRIGGER reject_belief_pointer_update
      BEFORE UPDATE ON beliefs
      BEGIN
        SELECT RAISE(ABORT, 'expected pointer failure');
      END;
    `);

    assert.throws(() => beliefs.revise({
      beliefId: belief.id,
      expectedVersion: 1,
      operation: "supersede",
      statement: "Must roll back",
    }), /expected pointer failure/);
    assert.equal(beliefs.getHistory(belief.id).length, 1);
    assert.equal(beliefs.getById(belief.id)?.currentVersion, 1);
  } finally {
    db.close();
  }
});

test("belief revisions reject stale versions and cross-scope evidence", () => {
  const { db, evidence, beliefs } = setup();
  try {
    const source = evidence.create({
      provenance: "user_explicit",
      content: "Scoped evidence",
      identity: { ...identity, userId: "other-user" },
      capturedAt: 1,
      receivedAt: 1,
    });
    const belief = beliefs.create({
      userId: identity.userId,
      companionId: identity.companionId,
      statement: "Original",
      kind: "observation",
    });

    assert.throws(() => beliefs.revise({
      beliefId: belief.id,
      expectedVersion: 1,
      operation: "supersede",
      statement: "Cross-scope attempt",
      evidence: [{ evidenceId: source.id, relation: "supports" }],
    }), /not found in belief scope/);
    assert.throws(() => beliefs.revise({
      beliefId: belief.id,
      expectedVersion: 2,
      operation: "supersede",
      statement: "Stale writer",
    }), /version conflict/);
    assert.equal(beliefs.getHistory(belief.id).length, 1);
  } finally {
    db.close();
  }
});
