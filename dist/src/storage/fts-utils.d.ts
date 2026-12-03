import type { DatabaseSync } from "node:sqlite";
export type FtsMatchMode = "all" | "any";
export type FtsRawHit = {
    rowid: number;
    chunkId: string;
    sourceKind: "vault" | "library";
    sourceId: string;
    title: string;
    aliases: string;
    heading: string;
    startLine: number;
    endLine: number;
    spansJson: string;
    sourceHash: string;
    updatedMs: number;
    bm25: number;
    score: number;
};
/** Build an FTS5-safe boolean match expression from pre-tokenized literals. */
export declare function buildFtsMatchExpr(literals: readonly string[], mode: FtsMatchMode): string;
/** Tokenize a raw query string into FTS5-safe literal terms with stopword fallback. */
export declare function resolveQueryTerms(query: string): Promise<string[]>;
/** Normalize SQLite FTS5 negative BM25 score into `(0, 1]` descending relevance. */
export declare function normalizeBm25Score(rawBm25: number): number;
/** Validate a SQL table/column identifier against SQL injection. */
export declare function assertSafeIdent(name: string): string;
export type HistoryFtsRawHit = {
    entryId: string;
    recordId: string;
    supersededBy: string | null;
    title: string;
    heading: string;
    body: string;
    path: string;
    sourceHash: string;
    updatedMs: number;
    bm25: number;
    score: number;
};
/**
 * Execute weighted Contentless FTS5 Okapi BM25 `(8, 6, 3, 1)` against `ftsTable`
 * joined to `chunksTable` for a pre-built FTS5 match expression and optional `rowids` filter.
 */
export declare function executeWeightedFtsQuery(db: DatabaseSync, params: {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    expr: string;
    limit?: number;
    offset?: number;
    rowids?: readonly number[];
}): FtsRawHit[];
/**
 * Execute weighted `(8, 6, 3, 1)` FTS5 BM25 over a Vault partition's `history_fts_*` table
 * joined to `history_fts_entries` to surface superseded `via` chains.
 */
export declare function executeHistoryFtsQuery(db: DatabaseSync, params: {
    historyFtsTable: string;
    historyEntriesTable?: string;
    partition: string;
    expr: string;
}): HistoryFtsRawHit[];
/**
 * Reset SQLite's connection-level `last_insert_rowid` after FTS5 `contentless_delete=1` writes
 * so subsequent `node:sqlite` `.run()` calls never hit `ERR_OUT_OF_RANGE` on shadow rowids.
 */
export declare function resetFtsLastInsertRowid(db: DatabaseSync): void;
/** Delete rows from an FTS5 virtual table by `rowid` safely under `node:sqlite`. */
export declare function deleteFtsRowsByRowIds(db: DatabaseSync, ftsTable: string, rowids: ReadonlyArray<number | bigint>): void;
/**
 * Execute weighted Contentless FTS5 Okapi BM25 `(8, 6, 3, 1)` against `ftsTable`
 * joined to `chunksTable` via matching SQLite `rowid`, with automatic `all -> any` fallback.
 */
export declare function queryWeightedFtsBm25(db: DatabaseSync, params: {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    query: string;
    mode?: FtsMatchMode;
    limit?: number;
    offset?: number;
}): Promise<{
    hits: FtsRawHit[];
    terms: string[];
    matchMode: FtsMatchMode;
}>;
/**
 * Populate connection-scoped `temp.sag_query_fts_v1` with filtered tokenized passages and
 * compute exact subset BM25 `(8, 6, 3, 1)` without cross-partition/cross-store IDF leakage.
 */
export declare function queryFilteredTempFtsBm25(db: DatabaseSync, params: {
    rows: ReadonlyArray<{
        rowid: number;
        chunkId: string;
        sourceKind: "vault" | "library";
        sourceId: string;
        title: string;
        aliases: string;
        heading: string;
        startLine: number;
        endLine: number;
        spansJson: string;
        sourceHash: string;
        updatedMs: number;
        titleTok: string;
        aliasesTok: string;
        headingTok: string;
        bodyTok: string;
    }>;
    query: string;
    mode?: FtsMatchMode;
    limit?: number;
    offset?: number;
}): Promise<{
    hits: FtsRawHit[];
    terms: string[];
    matchMode: FtsMatchMode;
}>;
//# sourceMappingURL=fts-utils.d.ts.map