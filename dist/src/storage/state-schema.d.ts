import type { DatabaseSync } from "node:sqlite";
import { type SchemaDefinition } from "../host-compat/sqlite.js";
/**
 * Per-Store operational `state.sqlite` schema definition (`sag_schema`, store `"state"`).
 * v1 installs core Vault operational, journal, Git outbox, attachment, and tombstone tables.
 */
export declare const STATE_SCHEMA: SchemaDefinition;
/** Ensure `state.sqlite` is migrated to the latest schema version (`v1` core Vault tables). */
export declare function ensureStateSchema(db: DatabaseSync): void;
//# sourceMappingURL=state-schema.d.ts.map