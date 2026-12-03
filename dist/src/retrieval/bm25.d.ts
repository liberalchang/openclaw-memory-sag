import type { DatabaseSync } from "node:sqlite";
import { queryFilteredTempFtsBm25, type FtsMatchMode, type FtsRawHit } from "../storage/fts-utils.js";
export type Bm25Candidate = FtsRawHit & {
    via?: string;
    supersededBy?: string;
    isHistorical?: boolean;
};
export type FtsBm25Params = {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    /** DF table name (`"partition_term_df"` for Vault or `"library_term_df"` for Library). */
    termDfTable?: string;
    query: string;
    mode?: FtsMatchMode;
    limit?: number;
    offset?: number;
    groupBySourceId?: boolean;
    disablePruning?: boolean;
    filteredRows?: Parameters<typeof queryFilteredTempFtsBm25>[1]["rows"];
    includeHistory?: boolean;
    historyFtsTable?: string;
    historyEntriesTable?: string;
};
/**
 * Unified Contentless FTS5 Okapi BM25 `(8, 6, 3, 1)` search engine shared across Vault
 * (`partition_term_df`) and Library (`library_term_df`) databases with `all -> any` fallback,
 * `temp.sag_query_fts_v1` filtered isolation, exact `2.2 * sum(IDF_rest)` pruning,
 * Vault `source_id` deduplication, and `history_fts_*` superseded `via` pass-through.
 */
export declare function searchFtsBm25(db: DatabaseSync, params: FtsBm25Params): Promise<Bm25Candidate[]>;
//# sourceMappingURL=bm25.d.ts.map