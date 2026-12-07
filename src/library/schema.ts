import type { DatabaseSync } from "node:sqlite";
import { ensureDatabaseSchema, tableExists, type SchemaDefinition } from "../host-compat/sqlite.js";

const V1_LIBRARY_TABLES = [
  "library_files",
  "library_chunks",
  "chunk_fts_library",
  "chunk_vocab_library",
  "library_retrieval_vocabulary",
  "library_term_df",
  "library_extracted_texts",
  "library_explore_summaries",
  "library_upload_sessions",
  "library_upload_chunks",
  "library_mounted_roots",
  "metadata",
] as const;

/**
 * Shared user-level `library.sqlite` schema definition (`sag_schema`, store `"library"`).
 * Stores registered uploads & `mountedRoots`, chunks, Contentless FTS5 + `fts5vocab`,
 * vocabulary/DF, zlib-compressed binary text snapshots, and Explore summaries.
 */
export const LIBRARY_SCHEMA: SchemaDefinition = {
  store: "library",
  detect(db: DatabaseSync): number | undefined {
    const userTables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ name: string }>;
    if (userTables.length === 0) {
      return 0;
    }
    if (V1_LIBRARY_TABLES.every((name) => tableExists(db, name))) {
      return 1;
    }
    return undefined;
  },
  steps: [
    {
      version: 1,
      apply(db: DatabaseSync) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS library_files (
            file_id TEXT PRIMARY KEY,
            origin TEXT NOT NULL CHECK (origin IN ('upload', 'mounted')),
            root_id TEXT NOT NULL DEFAULT '',
            rel_path TEXT NOT NULL,
            abs_path TEXT NOT NULL,
            filename TEXT NOT NULL,
            media_type TEXT NOT NULL DEFAULT 'application/octet-stream',
            format TEXT NOT NULL DEFAULT 'text',
            size_bytes INTEGER NOT NULL,
            mtime_ms INTEGER NOT NULL,
            sha256 TEXT NOT NULL,
            stores_json TEXT NOT NULL DEFAULT '[]',
            agents_json TEXT NOT NULL DEFAULT '[]',
            parse_status TEXT NOT NULL CHECK (parse_status IN ('ready', 'needs_ocr', 'error', 'pending')),
            page_count INTEGER,
            issue TEXT,
            dirty INTEGER NOT NULL DEFAULT 0,
            uploaded_by TEXT,
            uploaded_at TEXT,
            indexed_at TEXT,
            updated_ms INTEGER NOT NULL,
            UNIQUE (origin, root_id, rel_path)
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_library_files_dirty ON library_files(dirty);
          CREATE INDEX IF NOT EXISTS idx_library_files_origin ON library_files(origin, root_id);

          CREATE TABLE IF NOT EXISTS library_chunks (
            chunk_id TEXT PRIMARY KEY,
            partition TEXT NOT NULL DEFAULT 'library',
            source_kind TEXT NOT NULL DEFAULT 'library',
            source_id TEXT NOT NULL,
            title TEXT NOT NULL,
            aliases TEXT NOT NULL DEFAULT '',
            heading TEXT NOT NULL DEFAULT '',
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            spans_json TEXT NOT NULL DEFAULT '{}',
            source_hash TEXT NOT NULL,
            updated_ms INTEGER NOT NULL,
            ordinal INTEGER NOT NULL,
            start_byte INTEGER NOT NULL,
            end_byte INTEGER NOT NULL,
            page INTEGER,
            sheet TEXT
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_library_chunks_source ON library_chunks(source_id, ordinal);

          CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts_library USING fts5(
            title,
            aliases,
            heading,
            body,
            content='',
            contentless_delete=1,
            tokenize='unicode61'
          );

          CREATE VIRTUAL TABLE IF NOT EXISTS chunk_vocab_library USING fts5vocab(
            chunk_fts_library,
            row
          );

          CREATE TABLE IF NOT EXISTS library_retrieval_vocabulary (
            term TEXT PRIMARY KEY,
            folded_term TEXT NOT NULL,
            df INTEGER NOT NULL DEFAULT 1
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_library_retrieval_vocabulary_folded
            ON library_retrieval_vocabulary(folded_term);

          CREATE TABLE IF NOT EXISTS library_term_df (
            term TEXT PRIMARY KEY,
            df INTEGER NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS library_extracted_texts (
            file_id TEXT PRIMARY KEY REFERENCES library_files(file_id) ON DELETE CASCADE,
            source_hash TEXT NOT NULL,
            encoding TEXT NOT NULL,
            normalized_text_zlib BLOB NOT NULL,
            byte_length INTEGER NOT NULL,
            updated_ms INTEGER NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS library_explore_summaries (
            file_id TEXT PRIMARY KEY REFERENCES library_files(file_id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            summary_json TEXT NOT NULL,
            source_hash TEXT NOT NULL,
            updated_ms INTEGER NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS library_upload_sessions (
            request_id TEXT PRIMARY KEY,
            filename TEXT NOT NULL,
            media_type TEXT NOT NULL,
            stores_json TEXT NOT NULL DEFAULT '[]',
            agents_json TEXT NOT NULL DEFAULT '[]',
            received_bytes INTEGER NOT NULL DEFAULT 0,
            completed_file_id TEXT,
            receipt_json TEXT,
            updated_ms INTEGER NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS library_upload_chunks (
            request_id TEXT NOT NULL REFERENCES library_upload_sessions(request_id) ON DELETE CASCADE,
            offset INTEGER NOT NULL,
            hash TEXT NOT NULL,
            size INTEGER NOT NULL,
            final INTEGER NOT NULL,
            data BLOB NOT NULL,
            PRIMARY KEY (request_id, offset)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS library_mounted_roots (
            root_id TEXT PRIMARY KEY,
            path TEXT NOT NULL,
            real_path TEXT NOT NULL,
            label TEXT,
            stores_json TEXT NOT NULL DEFAULT '[]',
            agents_json TEXT NOT NULL DEFAULT '[]',
            exclude_globs_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            reachable INTEGER NOT NULL DEFAULT 1,
            last_scan_at TEXT,
            error TEXT
          ) STRICT;

          CREATE TABLE IF NOT EXISTS metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          ) STRICT;

          INSERT INTO metadata (key, value)
          VALUES ('version', '1')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value;
        `);
      },
    },
  ],
};

/** Ensure `library.sqlite` is migrated to the latest schema version. */
export function ensureLibrarySchema(db: DatabaseSync): void {
  ensureDatabaseSchema(db, LIBRARY_SCHEMA);
  ensureLibraryListExtensions(db);
  ensureLibraryExploreGraphSchema(db);
  ensureLibraryFileTermsSchema(db);
}

/**
 * Per-file term index used to scope Library vocabulary by caller ACL.
 * Kept outside the versioned schema steps: an existing v1 library upgrades on open.
 */
export function ensureLibraryFileTermsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_file_terms (
      file_id TEXT NOT NULL REFERENCES library_files(file_id) ON DELETE CASCADE,
      term TEXT NOT NULL,
      folded_term TEXT NOT NULL,
      df INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (file_id, term)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_library_file_terms_folded
      ON library_file_terms(folded_term);
  `);
}

/**
 * Idempotently add the `listFilesPage` support columns to `library_files`, backfill historical
 * rows, and create the Recent/Path ordering indexes. No `LIBRARY_SCHEMA` version bump: an
 * existing v1 library upgrades on open.
 */
export function ensureLibraryListExtensions(db: DatabaseSync): void {
  addColumnIfMissing(db, "library_files", "first_chunk_id", "TEXT");
  addColumnIfMissing(db, "library_files", "recent_at", "TEXT");

  // Backfill the first chunk id for rows that already have chunks.
  db.exec(`
    UPDATE library_files
    SET first_chunk_id = (
      SELECT c.chunk_id
      FROM library_chunks c
      WHERE c.source_id = library_files.file_id
      ORDER BY c.ordinal ASC
      LIMIT 1
    )
    WHERE first_chunk_id IS NULL
      AND EXISTS (
        SELECT 1 FROM library_chunks c WHERE c.source_id = library_files.file_id
      );
  `);

  // Backfill `recent_at` with the same precedence used by service.ts:
  // indexed_at ?? uploaded_at ?? new Date(mtime_ms).toISOString().
  db.exec(`
    UPDATE library_files
    SET recent_at = COALESCE(
      indexed_at,
      uploaded_at,
      strftime('%Y-%m-%dT%H:%M:%fZ', mtime_ms / 1000.0, 'unixepoch'),
      ''
    )
    WHERE recent_at IS NULL;
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_library_files_recent
      ON library_files(recent_at DESC, file_id ASC);
    CREATE INDEX IF NOT EXISTS idx_library_files_path
      ON library_files(origin ASC, rel_path ASC, file_id ASC);
  `);
}

/**
 * Idempotently create the rebuildable Library Explore graph projection tables.
 * No `LIBRARY_SCHEMA` version bump: old libraries get empty tables on open.
 */
export function ensureLibraryExploreGraphSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_explore_graph_meta_v1 (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      graph_version INTEGER NOT NULL DEFAULT 0,
      summary_fingerprint TEXT NOT NULL DEFAULT '',
      node_count INTEGER NOT NULL DEFAULT 0,
      edge_count INTEGER NOT NULL DEFAULT 0,
      community_count INTEGER NOT NULL DEFAULT 0,
      min_score REAL NOT NULL DEFAULT 0.05,
      dirty INTEGER NOT NULL DEFAULT 1,
      incremental_runs INTEGER NOT NULL DEFAULT 0,
      updated_ms INTEGER NOT NULL DEFAULT 0
    ) STRICT;

    CREATE TABLE IF NOT EXISTS library_explore_edges_v1 (
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      score REAL NOT NULL,
      terms_json TEXT NOT NULL,
      PRIMARY KEY (from_id, to_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_library_explore_edges_from
      ON library_explore_edges_v1(from_id, score DESC, to_id);
    CREATE INDEX IF NOT EXISTS idx_library_explore_edges_to
      ON library_explore_edges_v1(to_id, score DESC, from_id);

    CREATE TABLE IF NOT EXISTS library_explore_communities_v1 (
      community_id TEXT NOT NULL PRIMARY KEY,
      label TEXT NOT NULL,
      member_count INTEGER NOT NULL,
      internal_edges INTEGER NOT NULL,
      degree INTEGER NOT NULL,
      top_terms_json TEXT NOT NULL,
      representative_id TEXT NOT NULL,
      graph_version INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_library_explore_communities_rank
      ON library_explore_communities_v1(member_count DESC, degree DESC, community_id);

    CREATE TABLE IF NOT EXISTS library_explore_community_members_v1 (
      node_id TEXT NOT NULL PRIMARY KEY,
      community_id TEXT NOT NULL,
      node_title TEXT NOT NULL,
      node_degree INTEGER NOT NULL,
      source_hash TEXT NOT NULL DEFAULT ''
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_library_explore_comm_members_comm
      ON library_explore_community_members_v1(community_id, node_degree DESC, node_id);

    CREATE TABLE IF NOT EXISTS library_explore_community_edges_v1 (
      from_community TEXT NOT NULL,
      to_community TEXT NOT NULL,
      weight INTEGER NOT NULL,
      score REAL NOT NULL,
      terms_json TEXT NOT NULL,
      PRIMARY KEY (from_community, to_community)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_library_explore_comm_edges_rank
      ON library_explore_community_edges_v1(score DESC, weight DESC, from_community, to_community);

    -- O-10: Library layout cache; every view_key embeds the caller's aclHash.
    CREATE TABLE IF NOT EXISTS library_explore_layout_cache_v1 (
      view_key TEXT NOT NULL PRIMARY KEY,
      graph_version INTEGER NOT NULL,
      algo_version INTEGER NOT NULL DEFAULT 1,
      width INTEGER NOT NULL DEFAULT 1000,
      height INTEGER NOT NULL DEFAULT 1000,
      node_count INTEGER NOT NULL,
      positions_json TEXT NOT NULL,
      last_used_ms INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_library_explore_layout_lru
      ON library_explore_layout_cache_v1(last_used_ms ASC);
  `);
  addColumnIfMissing(db, "library_explore_community_members_v1", "source_hash", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, "library_explore_graph_meta_v1", "max_df_ratio", "REAL NOT NULL DEFAULT 1.0");
}

function addColumnIfMissing(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((entry) => entry.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
