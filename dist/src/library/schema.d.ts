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
/**
 * Per-file term index used to scope Library vocabulary by caller ACL.
 * Kept outside the versioned schema steps: an existing v1 library upgrades on open.
 */
export declare function ensureLibraryFileTermsSchema(db: DatabaseSync): void;
/**
 * Idempotently add the `listFilesPage` support columns to `library_files`, backfill historical
 * rows, and create the Recent/Path ordering indexes. No `LIBRARY_SCHEMA` version bump: an
 * existing v1 library upgrades on open.
 */
export declare function ensureLibraryListExtensions(db: DatabaseSync): void;
/**
 * Idempotently create the rebuildable Library Explore graph projection tables.
 * No `LIBRARY_SCHEMA` version bump: old libraries get empty tables on open.
 */
export declare function ensureLibraryExploreGraphSchema(db: DatabaseSync): void;
//# sourceMappingURL=schema.d.ts.map