import type { DatabaseSync } from "node:sqlite";
import type { LoadedRecord } from "../vault/model.js";
/**
 * Sync `evidence_anchors` for active eligible records in `partition` without touching
 * Vault Markdown files or Git history, preserving existing relocation states on unchanged anchors.
 */
export declare function syncPartitionEvidenceAnchors(db: DatabaseSync, partition: string, eligibleRecords: readonly LoadedRecord[]): void;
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
}): Promise<{
    indexedRecords: number;
    removedRecords: number;
}>;
//# sourceMappingURL=fts-sync.d.ts.map