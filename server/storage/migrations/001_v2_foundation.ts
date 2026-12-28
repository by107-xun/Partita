import type { Migration } from "./Migration";

export const v2FoundationMigration: Migration = {
  version: 1,
  name: "v2_foundation",
  up(db) {
    db.exec(`
      CREATE TABLE evidence (
        id                  TEXT PRIMARY KEY,
        provenance          TEXT NOT NULL,
        content             TEXT NOT NULL DEFAULT '',
        payload_json        TEXT NOT NULL DEFAULT '{}',
        user_id             TEXT NOT NULL,
        companion_id        TEXT NOT NULL,
        conversation_id     TEXT NOT NULL DEFAULT '',
        session_id          TEXT NOT NULL DEFAULT '',
        device_id           TEXT NOT NULL DEFAULT '',
        encounter_id        TEXT NOT NULL DEFAULT '',
        source_event_id     TEXT NOT NULL DEFAULT '',
        captured_at         INTEGER NOT NULL,
        received_at         INTEGER NOT NULL,
        confidence          REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
        context_json        TEXT NOT NULL DEFAULT '{}',
        created_at          TEXT NOT NULL
      );

      CREATE TABLE beliefs (
        id                  TEXT PRIMARY KEY,
        user_id             TEXT NOT NULL,
        companion_id        TEXT NOT NULL,
        current_version     INTEGER NOT NULL,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL
      );

      CREATE TABLE belief_versions (
        belief_id           TEXT NOT NULL,
        version             INTEGER NOT NULL,
        statement           TEXT NOT NULL,
        kind                TEXT NOT NULL,
        status              TEXT NOT NULL,
        confidence          REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
        contexts_json       TEXT NOT NULL DEFAULT '[]',
        operation           TEXT NOT NULL,
        previous_version    INTEGER,
        related_beliefs_json TEXT NOT NULL DEFAULT '[]',
        reason              TEXT NOT NULL DEFAULT '',
        created_at          TEXT NOT NULL,
        PRIMARY KEY (belief_id, version),
        FOREIGN KEY (belief_id) REFERENCES beliefs(id)
      );

      CREATE TABLE belief_evidence (
        belief_id           TEXT NOT NULL,
        belief_version      INTEGER NOT NULL,
        evidence_id         TEXT NOT NULL,
        relation            TEXT NOT NULL,
        weight              REAL,
        PRIMARY KEY (belief_id, belief_version, evidence_id, relation),
        FOREIGN KEY (belief_id, belief_version)
          REFERENCES belief_versions(belief_id, version),
        FOREIGN KEY (evidence_id) REFERENCES evidence(id)
      );

      CREATE INDEX idx_evidence_captured_at
        ON evidence(captured_at);
      CREATE INDEX idx_evidence_source_event_id
        ON evidence(source_event_id);
      CREATE INDEX idx_evidence_identity
        ON evidence(user_id, companion_id);
      CREATE INDEX idx_belief_versions_status_kind
        ON belief_versions(status, kind);
      CREATE INDEX idx_belief_evidence_evidence_id
        ON belief_evidence(evidence_id);
    `);
  },
};

export const V2_FOUNDATION_MIGRATIONS: readonly Migration[] = [v2FoundationMigration];
