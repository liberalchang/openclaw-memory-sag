import type { DatabaseSync } from "node:sqlite";
import { ensureDatabaseSchema, tableExists, type SchemaDefinition } from "../host-compat/sqlite.js";

const V1_CORE_TABLES = [
  "identities",
  "mutations",
  "history",
  "observations",
  "git_jobs",
  "git_files",
  "attachment_uploads",
  "attachment_chunks",
  "lifecycle_guards",
  "withdrawals",
] as const;

/**
 * Per-Store operational `state.sqlite` schema definition (`sag_schema`, store `"state"`).
 * v1 installs core Vault operational, journal, Git outbox, attachment, and tombstone tables.
 */
export const STATE_SCHEMA: SchemaDefinition = {
  store: "state",
  detect(db: DatabaseSync): number | undefined {
    const userTables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ name: string }>;
    if (userTables.length === 0) {
      return 0;
    }
    if (V1_CORE_TABLES.every((name) => tableExists(db, name))) {
      return 1;
    }
    return undefined;
  },
  steps: [
    {
      version: 1,
      apply(db: DatabaseSync) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS identities (
            agent_key TEXT PRIMARY KEY,
            manifest TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS mutations (
            scope TEXT NOT NULL,
            request TEXT NOT NULL,
            intent TEXT NOT NULL,
            state TEXT NOT NULL,
            plan TEXT NOT NULL,
            receipt TEXT NOT NULL,
            PRIMARY KEY (scope, request)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS history (
            sequence INTEGER PRIMARY KEY,
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            provenance TEXT NOT NULL,
            at TEXT NOT NULL,
            path TEXT NOT NULL,
            revision INTEGER NOT NULL,
            hash TEXT NOT NULL,
            raw TEXT NOT NULL,
            agent_id TEXT
          ) STRICT;

          CREATE INDEX IF NOT EXISTS history_record_snapshot
            ON history(scope, id, hash, revision, provenance, sequence);
          CREATE INDEX IF NOT EXISTS history_scope_sequence
            ON history(scope, sequence);
          CREATE INDEX IF NOT EXISTS history_record_sequence
            ON history(scope, id, sequence);

          CREATE TABLE IF NOT EXISTS observations (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            path TEXT NOT NULL,
            hash TEXT NOT NULL,
            revision INTEGER NOT NULL,
            raw TEXT NOT NULL,
            PRIMARY KEY (scope, id)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS git_jobs (
            sequence INTEGER PRIMARY KEY,
            scope TEXT NOT NULL,
            token TEXT NOT NULL UNIQUE,
            batch TEXT NOT NULL,
            state TEXT NOT NULL,
            commit_id TEXT,
            message TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS git_files (
            scope TEXT NOT NULL,
            path TEXT NOT NULL,
            hash TEXT NOT NULL,
            PRIMARY KEY (scope, path)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS attachment_uploads (
            scope TEXT NOT NULL,
            request TEXT NOT NULL,
            metadata TEXT NOT NULL,
            received INTEGER NOT NULL,
            receipt TEXT,
            PRIMARY KEY (scope, request)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS attachment_chunks (
            scope TEXT NOT NULL,
            request TEXT NOT NULL,
            offset INTEGER NOT NULL,
            hash TEXT NOT NULL,
            size INTEGER NOT NULL,
            final INTEGER NOT NULL,
            data BLOB,
            PRIMARY KEY (scope, request, offset)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS lifecycle_guards (
            binding TEXT NOT NULL,
            id TEXT NOT NULL,
            lifecycle TEXT NOT NULL,
            metadata TEXT NOT NULL,
            PRIMARY KEY (binding, id)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS withdrawals (
            binding TEXT NOT NULL,
            id TEXT NOT NULL,
            PRIMARY KEY (binding, id)
          ) STRICT;
        `);
      },
    },
  ],
};

/** Ensure `state.sqlite` is migrated to the latest schema version (`v1` core Vault tables). */
export function ensureStateSchema(db: DatabaseSync): void {
  ensureDatabaseSchema(db, STATE_SCHEMA);
}
