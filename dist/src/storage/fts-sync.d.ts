import type { DatabaseSync } from "node:sqlite";
import type { LoadedRecord } from "../vault/model.js";
import type { ScanIssue } from "../vault/scanner.js";
/**
 * Sync `evidence_anchors` for active eligible records in `partition` without touching
 * Vault Markdown files or Git history, preserving existing relocation states on unchanged anchors.
 */
export declare function syncPartitionEvidenceAnchors(db: DatabaseSync, partition: string, eligibleRecords: readonly LoadedRecord[]): void;
/**
 * Derive the active page -> active claim links that back the O-4 page graph.
 * Link roles mirror `VaultStorage.connections()`: claim `entities`, `owner`, and
 * `source_page`. Returns whether the stored rows changed; callers mark Explore dirty.
 */
export declare function syncVaultPageClaimGraphLinks(db: DatabaseSync, partition: string, activeRecords: readonly LoadedRecord[]): boolean;
/**
 * Derive explicit active-claim relations for the O-5 ego graph from claim
 * `continuity` / `dependencies` / `supersedes`. Targets must be active records.
 * Returns whether the stored rows changed; callers mark Explore dirty.
 */
export declare function syncVaultClaimRelations(db: DatabaseSync, partition: string, activeRecords: readonly LoadedRecord[]): boolean;
/**
 * Incrementally sync a Vault partition's Contentless FTS5 (`chunk_fts_vault_<hash>`),
 * `history_fts_<hash>`, `partition_term_df`, `retrieval_vocabulary`, `explore_summaries`,
 * and `evidence_anchors` against scanned records.
 */
export declare function syncVaultPartitionIndex(params: {
    db: DatabaseSync;
    partition: string;
    eligibleRecords: readonly LoadedRecord[];
    supersededRecords: readonly LoadedRecord[];
    withdrawnIds: ReadonlySet<string>;
    chunkChars?: number;
    overlapChars?: number;
    historicalEligibleRecords?: readonly LoadedRecord[];
    scanIssues?: readonly ScanIssue[];
}): Promise<{
    indexedRecords: number;
    removedRecords: number;
}>;
//# sourceMappingURL=fts-sync.d.ts.map