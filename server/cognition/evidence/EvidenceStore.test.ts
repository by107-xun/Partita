import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { RuntimeIdentity } from "../../runtime/state/RuntimeIdentity";
import { v2FoundationMigration } from "../../storage/migrations/001_v2_foundation";
import { runMigrations } from "../../storage/migrations/MigrationRunner";
import { compareEvidenceStrength, EvidenceStore } from "./EvidenceStore";

const identity: RuntimeIdentity = {
  userId: "local-user",
  companionId: "partita",
  conversationId: "default",
  sessionId: "session-1",
  deviceId: "desktop-pet",
};

function setup(): { db: Database.Database; store: EvidenceStore } {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  runMigrations(db, [v2FoundationMigration]);
  let id = 0;
  return {
    db,
    store: new EvidenceStore(db, {
      createId: () => `evidence-${++id}`,
      now: () => new Date("2026-08-11T10:00:00.000Z"),
    }),
  };
}

test("evidence preserves provenance, identity, timestamps, payload, and context", () => {
  const { db, store } = setup();
  try {
    const evidence = store.create({
      provenance: "visual_observation",
      content: "User is facing the screen",
      payload: { pose: "front", coverage: 0.7 },
      identity: { ...identity, encounterId: "encounter-1" },
      capturedAt: 1_000,
      receivedAt: 1_080,
      confidence: 0.74,
      context: { application: "editor" },
      sourceEventId: "event-1",
    });

    assert.equal(evidence.id, "evidence-1");
    assert.equal(evidence.provenance, "visual_observation");
    assert.deepEqual(evidence.payload, { pose: "front", coverage: 0.7 });
    assert.deepEqual(evidence.context, { application: "editor" });
    assert.equal(evidence.identity.encounterId, "encounter-1");
    assert.equal(evidence.capturedAt, 1_000);
    assert.equal(evidence.receivedAt, 1_080);
    assert.equal(store.listByScope(identity).length, 1);
  } finally {
    db.close();
  }
});

test("system inference cannot impersonate user confirmation", () => {
  const { db, store } = setup();
  try {
    assert.throws(() => store.create({
      provenance: "system_inference",
      content: "User likes warm light",
      identity,
      capturedAt: 1,
      receivedAt: 2,
      context: { userConfirmed: true },
    }), /user_explicit evidence/);

    const confirmation = store.create({
      provenance: "user_explicit",
      content: "I prefer warm light at night",
      identity,
      capturedAt: 3,
      receivedAt: 4,
    });
    const inference = store.create({
      provenance: "system_inference",
      content: "Warm evening lighting may be preferred",
      identity,
      capturedAt: 5,
      receivedAt: 6,
      context: { userConfirmed: true, confirmationEvidenceId: confirmation.id },
    });

    assert.equal(inference.context.confirmationEvidenceId, confirmation.id);
  } finally {
    db.close();
  }
});

test("explicit user evidence ranks above system inference", () => {
  const { db, store } = setup();
  try {
    const inference = store.create({
      provenance: "system_inference",
      content: "Inferred",
      identity,
      capturedAt: 1,
      receivedAt: 1,
      confidence: 0.99,
    });
    const explicit = store.create({
      provenance: "user_explicit",
      content: "Explicit",
      identity,
      capturedAt: 2,
      receivedAt: 2,
      confidence: 0.5,
    });

    assert.deepEqual([inference, explicit].sort(compareEvidenceStrength).map((item) => item.id), [
      explicit.id,
      inference.id,
    ]);
  } finally {
    db.close();
  }
});
