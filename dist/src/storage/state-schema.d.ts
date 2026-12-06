import type { DatabaseSync } from "node:sqlite";
import { type SchemaDefinition } from "../host-compat/sqlite.js";
/** Derive a deterministic SQL-identifier-safe 16-hex partition hash for FTS5 isolation. */
export declare function partitionHash(partition: string): string;
/** Return the per-partition Contentless FTS5, vocabulary, and history FTS table names. */
export declare function vaultFtsTableNames(partition: string): {
    partitionHash: string;
    chunkFts: string;
    chunkVocab: string;
    historyFts: string;
};
/** Strip combining diacritic marks after NFD decomposition for alias/vocabulary repair. */
export declare function stripDiacritics(value: string): string;
/** Ensure per-partition Contentless FTS5 + `fts5vocab` + `history_fts` virtual tables exist. */
export declare function ensureVaultPartitionFts(db: DatabaseSync, partition: string): {
    partitionHash: string;
    chunkFts: string;
    chunkVocab: string;
    historyFts: string;
};
/**
 * Per-Store operational `state.sqlite` schema definition (`sag_schema`, store `"state"`).
 * - `v1`: core Vault operational, journal, Git outbox, attachment, and tombstone tables.
 * - `v2`: chunks, per-partition Contentless FTS5 tables, vocabulary, DF, explore, anchors, activity, metadata.
 */
export declare const STATE_SCHEMA: SchemaDefinition;
/**
 * Idempotently create the rebuildable temporal chronicle projection tables and indexes.
 * These are derived projections, not a schema version: any missing table is created in
 * place without bumping `sag_schema` or replaying prior migration steps.
 */
export declare function ensureChronicleSchema(db: DatabaseSync): void;
/** Idempotently create the rebuildable batch source-receipt projection table. */
export declare function ensureSourceReceiptsSchema(db: DatabaseSync): void;
/** Idempotently create the rebuildable conversation-scribe checkpoint projection table. */
export declare function ensureConversationCheckpointsSchema(db: DatabaseSync): void;
/** Ensure `state.sqlite` is migrated to the latest schema version (`v2`) and chronicle tables exist. */
export declare function ensureStateSchema(db: DatabaseSync): void;
/**
 * Idempotently create the rebuildable Vault Browse/Recent derived projection tables and
 * indexes. These are derived projections, not a schema version: any missing table is created
 * in place without bumping `sag_schema` or replaying prior migration steps.
 */
export declare function ensureBrowseIndexSchema(db: DatabaseSync): void;
/**
 * Idempotently create the rebuildable Explore graph projection tables. These are
 * derived projections: no `STATE_SCHEMA` version bump and no migration needed.
 */
export declare function ensureExploreGraphSchema(db: DatabaseSync): void;
//# sourceMappingURL=state-schema.d.ts.map