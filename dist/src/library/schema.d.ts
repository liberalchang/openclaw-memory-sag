import type { DatabaseSync } from "node:sqlite";
import { type SchemaDefinition } from "../host-compat/sqlite.js";
/**
 * Shared user-level `library.sqlite` schema definition (`sag_schema`, store `"library"`).
 * Stores registered uploads & `mountedRoots`, chunks, Contentless FTS5 + `fts5vocab`,
 * vocabulary/DF, zlib-compressed binary text snapshots, and Explore summaries.
 */
export declare const LIBRARY_SCHEMA: SchemaDefinition;
/** Ensure `library.sqlite` is migrated to the latest schema version. */
export declare function ensureLibrarySchema(db: DatabaseSync): void;
//# sourceMappingURL=schema.d.ts.map