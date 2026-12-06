import { createHash } from "node:crypto";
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

const V2_CORE_TABLES = [
  "chunks",
  "retrieval_vocabulary",
  "partition_term_df",
  "explore_summaries",
  "evidence_anchors",
  "session_activity",
  "vault_indexed_records",
  "history_fts_entries",
  "metadata",
] as const;

/** Derive a deterministic SQL-identifier-safe 16-hex partition hash for FTS5 isolation. */
export function partitionHash(partition: string): string {
  return createHash("sha256").update(partition, "utf8").digest("hex").slice(0, 16);
}

/** Return the per-partition Contentless FTS5, vocabulary, and history FTS table names. */
export function vaultFtsTableNames(partition: string): {
  partitionHash: string;
  chunkFts: string;
  chunkVocab: string;
  historyFts: string;
} {
  const hash = partitionHash(partition);
  return {
    partitionHash: hash,
    chunkFts: `chunk_fts_vault_${hash}`,
    chunkVocab: `chunk_vocab_vault_${hash}`,
    historyFts: `history_fts_${hash}`,
  };
}

/** Strip combining diacritic marks after NFD decomposition for alias/vocabulary repair. */
export function stripDiacritics(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFKC")
    .toLowerCase();
}

/** Ensure per-partition Contentless FTS5 + `fts5vocab` + `history_fts` virtual tables exist. */
export function ensureVaultPartitionFts(
  db: DatabaseSync,
  partition: string,
): {
  partitionHash: string;
  chunkFts: string;
  chunkVocab: string;
  historyFts: string;
} {
  const names = vaultFtsTableNames(partition);
  if (!tableExists(db, names.chunkFts)) {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS "${names.chunkFts}" USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61');`,
    );
  }
  if (!tableExists(db, names.chunkVocab)) {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS "${names.chunkVocab}" USING fts5vocab("${names.chunkFts}", row);`,
    );
  }
  if (!tableExists(db, names.historyFts)) {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS "${names.historyFts}" USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61');`,
    );
  }
  return names;
}

/**
 * Per-Store operational `state.sqlite` schema definition (`sag_schema`, store `"state"`).
 * - `v1`: core Vault operational, journal, Git outbox, attachment, and tombstone tables.
 * - `v2`: chunks, per-partition Contentless FTS5 tables, vocabulary, DF, explore, anchors, activity, metadata.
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
      if (V2_CORE_TABLES.every((name) => tableExists(db, name))) {
        return 2;
      }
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
    {
      version: 2,
      apply(db: DatabaseSync) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS chunks (
            chunk_id TEXT PRIMARY KEY,
            partition TEXT NOT NULL,
            source_kind TEXT NOT NULL DEFAULT 'vault',
            source_id TEXT NOT NULL,
            title TEXT NOT NULL,
            aliases TEXT NOT NULL DEFAULT '',
            heading TEXT NOT NULL DEFAULT '',
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            spans_json TEXT NOT NULL DEFAULT '{}',
            source_hash TEXT NOT NULL,
            updated_ms INTEGER NOT NULL
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_chunks_partition_source
            ON chunks(partition, source_id);

          CREATE TABLE IF NOT EXISTS retrieval_vocabulary (
            partition TEXT NOT NULL,
            term TEXT NOT NULL,
            folded_term TEXT NOT NULL,
            df INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (partition, term)
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_retrieval_vocabulary_folded
            ON retrieval_vocabulary(partition, folded_term);

          CREATE TABLE IF NOT EXISTS partition_term_df (
            partition TEXT NOT NULL,
            term TEXT NOT NULL,
            df INTEGER NOT NULL,
            PRIMARY KEY (partition, term)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS explore_summaries (
            partition TEXT NOT NULL,
            source_id TEXT NOT NULL,
            title TEXT NOT NULL,
            summary_json TEXT NOT NULL,
            source_hash TEXT NOT NULL,
            updated_ms INTEGER NOT NULL,
            PRIMARY KEY (partition, source_id)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS evidence_anchors (
            anchor_id TEXT PRIMARY KEY,
            partition TEXT NOT NULL,
            record_id TEXT NOT NULL,
            source_kind TEXT NOT NULL CHECK (source_kind IN ('vault', 'library')),
            source_id TEXT NOT NULL,
            path TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            start_byte INTEGER NOT NULL,
            end_byte INTEGER NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            quote TEXT NOT NULL,
            state TEXT NOT NULL DEFAULT 'unverified' CHECK (state IN ('intact', 'moved', 'changed', 'missing', 'unverified')),
            similarity REAL,
            relocated_start_byte INTEGER,
            relocated_end_byte INTEGER,
            relocated_start_line INTEGER,
            relocated_end_line INTEGER,
            checked_at TEXT,
            updated_at TEXT NOT NULL
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_evidence_anchors_partition_record
            ON evidence_anchors(partition, record_id);
          CREATE INDEX IF NOT EXISTS idx_evidence_anchors_source
            ON evidence_anchors(source_kind, source_id);

          CREATE TABLE IF NOT EXISTS session_activity (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            partition TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            session_id TEXT,
            session_key TEXT,
            source TEXT NOT NULL,
            action TEXT NOT NULL,
            summary TEXT NOT NULL,
            detail_json TEXT,
            created_at TEXT NOT NULL
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_session_activity_partition_created
            ON session_activity(partition, created_at DESC, id DESC);

          CREATE TABLE IF NOT EXISTS vault_indexed_records (
            partition TEXT NOT NULL,
            record_id TEXT NOT NULL,
            path TEXT NOT NULL,
            kind TEXT NOT NULL,
            record_type TEXT NOT NULL,
            lifecycle TEXT NOT NULL,
            source_hash TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (partition, record_id)
          ) STRICT;

          CREATE TABLE IF NOT EXISTS history_fts_entries (
            entry_id TEXT PRIMARY KEY,
            partition TEXT NOT NULL,
            record_id TEXT NOT NULL,
            superseded_by TEXT,
            title TEXT NOT NULL,
            aliases TEXT NOT NULL DEFAULT '',
            heading TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            path TEXT NOT NULL,
            revision INTEGER NOT NULL,
            source_hash TEXT NOT NULL,
            updated_ms INTEGER NOT NULL
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_history_fts_partition_record
            ON history_fts_entries(partition, record_id);

          CREATE TABLE IF NOT EXISTS metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          ) STRICT;

          INSERT INTO metadata (key, value)
          VALUES ('version', '2')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value;
        `);
      },
    },
  ],
};

/**
 * Idempotently create the rebuildable temporal chronicle projection tables and indexes.
 * These are derived projections, not a schema version: any missing table is created in
 * place without bumping `sag_schema` or replaying prior migration steps.
 */
export function ensureChronicleSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS temporal_records_v1 (
      binding TEXT NOT NULL,
      id TEXT NOT NULL,
      hash TEXT NOT NULL,
      PRIMARY KEY(binding, id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS temporal_dates_v1 (
      binding TEXT NOT NULL,
      id TEXT NOT NULL,
      field TEXT NOT NULL,
      value TEXT NOT NULL,
      start_ms INTEGER NOT NULL,
      end_ms INTEGER NOT NULL,
      PRIMARY KEY(binding, id, field)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS temporal_range_v1
      ON temporal_dates_v1(binding, field, start_ms, id);

    CREATE TABLE IF NOT EXISTS temporal_entities_v1 (
      binding TEXT NOT NULL,
      id TEXT NOT NULL,
      entity TEXT NOT NULL,
      PRIMARY KEY(binding, id, entity)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS temporal_entity_v1
      ON temporal_entities_v1(binding, entity, id);
  `);
}

/** Idempotently create the rebuildable batch source-receipt projection table. */
export function ensureSourceReceiptsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_receipts_v1 (
      binding TEXT NOT NULL,
      provider TEXT NOT NULL,
      key TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      request_id TEXT NOT NULL,
      receipt_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL,
      PRIMARY KEY(binding, provider, key)
    ) STRICT;
  `);
  const columns = db.prepare("PRAGMA table_info(source_receipts_v1)").all() as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === "payload_hash")) {
    db.exec(
      "ALTER TABLE source_receipts_v1 ADD COLUMN payload_hash TEXT NOT NULL DEFAULT ''",
    );
  }
}

/** Idempotently create the rebuildable conversation-scribe checkpoint projection table. */
export function ensureConversationCheckpointsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_checkpoints_v1 (
      binding TEXT NOT NULL,
      session_key TEXT NOT NULL,
      through INTEGER NOT NULL,
      listed_at INTEGER,
      request_id TEXT NOT NULL,
      receipt_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (binding, session_key)
    ) STRICT;
  `);
}

/** Ensure `state.sqlite` is migrated to the latest schema version (`v2`) and chronicle tables exist. */
export function ensureStateSchema(db: DatabaseSync): void {
  ensureDatabaseSchema(db, STATE_SCHEMA);
  ensureChronicleSchema(db);
  ensureSourceReceiptsSchema(db);
  ensureConversationCheckpointsSchema(db);
  ensureBrowseIndexSchema(db);
  ensureExploreGraphSchema(db);
}

/**
 * Idempotently create the rebuildable Vault Browse/Recent derived projection tables and
 * indexes. These are derived projections, not a schema version: any missing table is created
 * in place without bumping `sag_schema` or replaying prior migration steps.
 */
export function ensureBrowseIndexSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vault_browse_index_v1 (
      partition TEXT NOT NULL,
      record_id TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('page', 'claim', 'relationship')),
      record_type TEXT NOT NULL,
      lifecycle TEXT NOT NULL,
      eligible_active INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL,
      hash TEXT NOT NULL,
      path TEXT NOT NULL,
      assertion_origin TEXT NOT NULL DEFAULT '',
      claim_kind TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      occurred_at TEXT NOT NULL DEFAULT '',
      due_at TEXT NOT NULL DEFAULT '',
      valid_from_ms INTEGER,
      valid_until_ms INTEGER,
      expires_at_ms INTEGER,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      tags_json TEXT NOT NULL DEFAULT '[]',
      excerpt TEXT NOT NULL DEFAULT '',
      superseded_by TEXT NOT NULL DEFAULT '',
      merged_into TEXT NOT NULL DEFAULT '',
      merged_from_json TEXT NOT NULL DEFAULT '[]',
      search_text TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (partition, record_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_vault_browse_recent
      ON vault_browse_index_v1(partition, eligible_active, lifecycle, updated_at DESC, record_id ASC);

    CREATE INDEX IF NOT EXISTS idx_vault_browse_kind_recent
      ON vault_browse_index_v1(partition, lifecycle, kind, updated_at DESC, record_id ASC);

    CREATE INDEX IF NOT EXISTS idx_vault_browse_claim_facets
      ON vault_browse_index_v1(partition, eligible_active, lifecycle, kind, record_type, assertion_origin);

    CREATE INDEX IF NOT EXISTS idx_vault_browse_all_recent
      ON vault_browse_index_v1(partition, updated_at DESC, record_id ASC);

    -- Partial indexes backing the hasBrowseExpiryDue hot-path probe.
    CREATE INDEX IF NOT EXISTS idx_vault_browse_due_valid_until
      ON vault_browse_index_v1(partition, valid_until_ms)
      WHERE eligible_active = 1 AND valid_until_ms IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_vault_browse_due_expires_at
      ON vault_browse_index_v1(partition, expires_at_ms)
      WHERE eligible_active = 1 AND expires_at_ms IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_vault_browse_activation
      ON vault_browse_index_v1(partition, valid_from_ms)
      WHERE eligible_active = 0 AND lifecycle = 'active' AND valid_from_ms IS NOT NULL;

    CREATE TABLE IF NOT EXISTS vault_browse_tags_v1 (
      partition TEXT NOT NULL,
      tag TEXT NOT NULL,
      record_id TEXT NOT NULL,
      PRIMARY KEY (partition, tag, record_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_vault_browse_tags_record
      ON vault_browse_tags_v1(partition, record_id);

    CREATE TABLE IF NOT EXISTS vault_browse_meta_v1 (
      partition TEXT PRIMARY KEY,
      issues_json TEXT NOT NULL DEFAULT '[]',
      synced_ms INTEGER NOT NULL DEFAULT 0
    ) STRICT;
  `);
}

/**
 * Idempotently create the rebuildable Explore graph projection tables. These are
 * derived projections: no `STATE_SCHEMA` version bump and no migration needed.
 */
export function ensureExploreGraphSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS explore_graph_meta_v1 (
      partition TEXT PRIMARY KEY,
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

    CREATE TABLE IF NOT EXISTS explore_edges_v1 (
      partition TEXT NOT NULL,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      score REAL NOT NULL,
      terms_json TEXT NOT NULL,
      PRIMARY KEY (partition, from_id, to_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_explore_edges_from
      ON explore_edges_v1(partition, from_id, score DESC, to_id);
    CREATE INDEX IF NOT EXISTS idx_explore_edges_to
      ON explore_edges_v1(partition, to_id, score DESC, from_id);

    CREATE TABLE IF NOT EXISTS explore_communities_v1 (
      partition TEXT NOT NULL,
      community_id TEXT NOT NULL,
      label TEXT NOT NULL,
      member_count INTEGER NOT NULL,
      internal_edges INTEGER NOT NULL,
      degree INTEGER NOT NULL,
      top_terms_json TEXT NOT NULL,
      representative_id TEXT NOT NULL,
      graph_version INTEGER NOT NULL,
      PRIMARY KEY (partition, community_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_explore_communities_rank
      ON explore_communities_v1(partition, member_count DESC, degree DESC, community_id);

    CREATE TABLE IF NOT EXISTS explore_community_members_v1 (
      partition TEXT NOT NULL,
      node_id TEXT NOT NULL,
      community_id TEXT NOT NULL,
      node_title TEXT NOT NULL,
      node_degree INTEGER NOT NULL,
      source_hash TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (partition, node_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_explore_comm_members_comm
      ON explore_community_members_v1(partition, community_id, node_degree DESC, node_id);

    CREATE TABLE IF NOT EXISTS explore_community_edges_v1 (
      partition TEXT NOT NULL,
      from_community TEXT NOT NULL,
      to_community TEXT NOT NULL,
      weight INTEGER NOT NULL,
      score REAL NOT NULL,
      terms_json TEXT NOT NULL,
      PRIMARY KEY (partition, from_community, to_community)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_explore_comm_edges_rank
      ON explore_community_edges_v1(partition, score DESC, weight DESC, from_community, to_community);

    -- O-4: explicit active page -> active claim links (entities | owner | source_page),
    -- matching VaultStorage.connections() semantics.
    CREATE TABLE IF NOT EXISTS vault_page_claim_links_v1 (
      partition TEXT NOT NULL,
      page_id TEXT NOT NULL,
      claim_id TEXT NOT NULL,
      link_role TEXT NOT NULL CHECK (link_role IN ('entity', 'owner', 'source_page')),
      PRIMARY KEY (partition, page_id, claim_id, link_role)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_vpcl_page
      ON vault_page_claim_links_v1(partition, page_id, claim_id);

    CREATE INDEX IF NOT EXISTS idx_vpcl_claim
      ON vault_page_claim_links_v1(partition, claim_id, page_id);

    -- O-5: explicit active-claim semantic relations (continuity | dependencies | supersedes).
    CREATE TABLE IF NOT EXISTS vault_claim_relations_v1 (
      partition TEXT NOT NULL,
      from_claim_id TEXT NOT NULL,
      to_record_id TEXT NOT NULL,
      relation TEXT NOT NULL CHECK (relation IN ('reaffirms', 'updates', 'contradicts', 'depends_on', 'supersedes')),
      PRIMARY KEY (partition, from_claim_id, to_record_id, relation)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_vcr_to
      ON vault_claim_relations_v1(partition, to_record_id, from_claim_id, relation);

    -- O-10: canonical server-side layout cache (one row per normalized view).
    CREATE TABLE IF NOT EXISTS explore_layout_cache_v1 (
      partition TEXT NOT NULL,
      view_key TEXT NOT NULL,
      graph_version INTEGER NOT NULL,
      aux_version INTEGER NOT NULL DEFAULT 0,
      algo_version INTEGER NOT NULL DEFAULT 1,
      width INTEGER NOT NULL DEFAULT 1000,
      height INTEGER NOT NULL DEFAULT 1000,
      node_count INTEGER NOT NULL,
      positions_json TEXT NOT NULL,
      last_used_ms INTEGER NOT NULL,
      PRIMARY KEY (partition, view_key)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_explore_layout_lru
      ON explore_layout_cache_v1(partition, last_used_ms ASC);
  `);
  // Migrate the O-5 reverse index from the first delivery so Tier 2 relations
  // are answered by a covering index. Inspect the index columns rather than the
  // DDL text: the table name itself contains "relation", so a substring check
  // would falsely treat the old index as already upgraded.
  const vcrIndex = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_vcr_to'")
    .get() as { name: string } | undefined;
  if (vcrIndex) {
    const vcrColumns = db
      .prepare("PRAGMA index_info(idx_vcr_to)")
      .all() as Array<{ name: string | null }>;
    if (!vcrColumns.some((column) => column.name === "relation")) {
      db.exec("DROP INDEX idx_vcr_to");
      db.exec(
        "CREATE INDEX idx_vcr_to ON vault_claim_relations_v1(partition, to_record_id, from_claim_id, relation)",
      );
    }
  }
  addColumnIfMissing(db, "explore_community_members_v1", "source_hash", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, "explore_graph_meta_v1", "max_df_ratio", "REAL NOT NULL DEFAULT 1.0");
  addColumnIfMissing(db, "explore_graph_meta_v1", "graph_model", "TEXT NOT NULL DEFAULT 'document'");
  addColumnIfMissing(db, "explore_graph_meta_v1", "excluded_claim_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "explore_edges_v1", "edge_kind", "TEXT NOT NULL DEFAULT 'semantic'");
  addColumnIfMissing(db, "explore_edges_v1", "weight", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing(db, "explore_community_members_v1", "record_kind", "TEXT NOT NULL DEFAULT 'page'");
  addColumnIfMissing(db, "explore_community_members_v1", "record_type", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, "explore_community_members_v1", "claim_count", "INTEGER NOT NULL DEFAULT 0");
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
