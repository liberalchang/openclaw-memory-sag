import type { DatabaseSync } from "node:sqlite";
import type { EvidenceAnchorRow } from "../evidence/anchor.js";
import type { LoadedRecord } from "../vault/model.js";
import type { ScanIssue } from "../vault/scanner.js";
export declare const EVIDENCE_ANCHOR_BATCH_SIZE = 200;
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
 * Return true when the browse projection holds an active-eligible record whose temporal
 * window has since closed, meaning `computeEligibleVaultRecords(..., false)` must be
 * recomputed to apply transitive dependency pruning.
 */
export declare function hasBrowseExpiryDue(db: DatabaseSync, partition: string, nowMs: number): boolean;
//# sourceMappingURL=browse-store.d.ts.map