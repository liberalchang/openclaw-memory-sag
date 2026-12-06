import type { DatabaseSync } from "node:sqlite";
import type { EvidenceAnchorRow } from "../evidence/anchor.js";
import { type Ontology } from "../vault/ontology.js";
import type { LoadedRecord } from "../vault/model.js";
import type { RecordsQueryInput } from "../vault/storage.js";
import type { ScanIssue } from "../vault/scanner.js";
export declare const EVIDENCE_ANCHOR_BATCH_SIZE = 200;
/** Internal safety cap for browse/recent page fetches; display callers clamp to FEATURE_BUDGET. */
export declare const BROWSE_FETCH_LIMIT = 100000;
/**
 * Batch-load `evidence_anchors` rows for a bounded set of record IDs within one partition.
 * Never falls back to a full-partition scan: an empty input returns `[]` without querying.
 */
export declare function listEvidenceAnchorsByRecordIds(db: DatabaseSync, partition: string, recordIds: readonly string[]): EvidenceAnchorRow[];
/** Normalize text for the `search_text` substring match, mirroring `normalizeQueryText`. */
export declare function normalizeBrowseQueryText(value: string): string;
/** Build the NUL-separated `search_text` used by structured Browse `query` filtering. */
export declare function buildBrowseSearchText(record: LoadedRecord): string;
export type BrowseIndexSyncParams = {
    historicalEligibleRecords: readonly LoadedRecord[];
    activeEligibleIds: ReadonlySet<string>;
    scanIssues: readonly ScanIssue[];
};
/**
 * Reconcile `vault_browse_index_v1` / `vault_browse_tags_v1` / `vault_browse_meta_v1` for
 * `partition` against the desired historical-eligible record set. Diffs on
 * `(hash, lifecycle, eligible_active)` only, so the caller must run this inside a
 * transaction independent of `ftsChanged` (upgrading an existing v2 store leaves
 * `vault_indexed_records` full while the browse tables start empty).
 */
export declare function syncVaultBrowseIndex(db: DatabaseSync, partition: string, params: BrowseIndexSyncParams): void;
/**
 * Return true when the browse projection may newly admit or prune records as of `nowMs`:
 * an active-eligible record's temporal window has closed, or a future-effective active record
 * has reached its `valid_from_ms` since the last sync. In either case
 * `computeEligibleVaultRecords(..., false)` must be recomputed to apply transitive dependency
 * pruning.
 *
 * The `valid_from_ms` branch is gated on `valid_from_ms > synced_ms` so a record that stays
 * ineligible after activation (for example, because its dependency is still missing) does not
 * force a projection rebuild on every read.
 */
export declare function hasBrowseExpiryDue(db: DatabaseSync, partition: string, nowMs: number): boolean;
export type VaultRecentRow = {
    id: string;
    kind: "page" | "claim" | "relationship";
    type: string;
    title: string;
    updatedAt: string;
    path: string;
    revision: number;
};
export type VaultRecentQueryInput = {
    limit: number;
    offset?: number;
    beforeAt?: string;
    beforeId?: string;
    beforeIdInclusive?: boolean;
    includeTotal?: boolean;
    nowMs?: number;
};
export type VaultRecentQueryResult = {
    items: VaultRecentRow[];
    total: number;
};
/**
 * Query active Vault records ordered by `updated_at DESC, record_id ASC` with optional keyset
 * continuation. Identical double-seek shape to `LibraryStorage.listFilesPage` so neither source is
 * silently truncated at the old `limit: 100` boundary.
 */
export declare function queryVaultRecentRecords(db: DatabaseSync, partition: string, input: VaultRecentQueryInput): VaultRecentQueryResult;
export type VaultBrowseQueryInput = RecordsQueryInput & {
    primitive?: string;
};
export type BrowseRecordRow = {
    id: string;
    title: string;
    kind: "page" | "claim" | "relationship";
    type: string;
    path: string;
    lifecycle: string;
    revision: number;
    hash: string;
    metadata: Record<string, unknown>;
    /** The already-truncated excerpt, reused as the list/detail body. */
    body: string;
    /** Primitive grouping (page→ontology primitive, claim→annotation, else concept). */
    primitive: string;
};
export type VaultBrowseQueryResult = {
    records: BrowseRecordRow[];
    total: number;
    offset: number;
    nextOffset: number | null;
    facets: {
        kinds: Record<string, number>;
        origins: Record<string, number>;
        primitives: Record<string, number>;
    };
    issues: ScanIssue[];
};
/**
 * Query the Browse surface from the derived projection with pool/filter/facets/primitives/tag/query
 * all evaluated in SQLite, preserving exact parity with `VaultStorage.records`.
 */
export declare function queryVaultBrowseRecords(db: DatabaseSync, partition: string, input: VaultBrowseQueryInput, ontology: Ontology | null): VaultBrowseQueryResult;
//# sourceMappingURL=browse-store.d.ts.map