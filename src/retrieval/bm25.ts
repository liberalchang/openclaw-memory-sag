import type { DatabaseSync } from "node:sqlite";
import { tableExists } from "../host-compat/sqlite.js";
import {
  assertSafeIdent,
  buildFtsMatchExpr,
  executeHistoryFtsQuery,
  executeWeightedFtsQuery,
  queryFilteredTempFtsBm25,
  resolveQueryTerms,
  type FtsMatchMode,
  type FtsRawHit,
} from "../storage/fts-utils.js";
import { vaultFtsTableNames } from "../storage/state-schema.js";

const BM25_K1_PLUS_ONE = 2.2;
const HIGH_IDF_SUBSET_RATIO = 0.55;
const PRUNE_MIN_TERMS = 8;
const PRUNE_MIN_LIMIT = 100;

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

function deduplicateBySourceId<T extends { sourceId: string }>(hits: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const hit of hits) {
    if (seen.has(hit.sourceId)) {
      continue;
    }
    seen.add(hit.sourceId);
    out.push(hit);
  }
  return out;
}

function loadTermDfMap(
  db: DatabaseSync,
  termDfTable: string,
  terms: readonly string[],
  partition?: string,
): Map<string, number> | null {
  const dfIdent = assertSafeIdent(termDfTable);
  if (!tableExists(db, dfIdent) || terms.length === 0) {
    return null;
  }

  const columns = db.prepare(`PRAGMA table_info("${dfIdent}")`).all() as Array<{ name: string }>;
  const hasPartitionCol = columns.some((c) => c.name === "partition");
  const placeholders = terms.map(() => "?").join(", ");

  const rows = (
    hasPartitionCol && partition
      ? db
          .prepare(
            `SELECT term, df FROM "${dfIdent}" WHERE partition = ? AND term IN (${placeholders})`,
          )
          .all(partition, ...terms)
      : db
          .prepare(`SELECT term, df FROM "${dfIdent}" WHERE term IN (${placeholders})`)
          .all(...terms)
  ) as Array<{ term: string; df: number }>;

  return new Map(rows.map((r) => [r.term, Number(r.df)]));
}

function countChunksInScope(
  db: DatabaseSync,
  chunksTable: string,
  partition?: string,
): number {
  const chunks = assertSafeIdent(chunksTable);
  const row = (
    partition
      ? db.prepare(`SELECT COUNT(*) AS cnt FROM "${chunks}" WHERE partition = ?`).get(partition)
      : db.prepare(`SELECT COUNT(*) AS cnt FROM "${chunks}"`).get()
  ) as { cnt: number } | undefined;
  return Number(row?.cnt ?? 0);
}

function runUnprunedMatch(
  db: DatabaseSync,
  opts: {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    terms: readonly string[];
    matchMode: FtsMatchMode;
    limit: number;
    offset: number;
    groupBySourceId: boolean;
  },
): Bm25Candidate[] {
  const expr = buildFtsMatchExpr(opts.terms, opts.matchMode);
  if (!expr) {
    return [];
  }

  if (!opts.groupBySourceId) {
    return executeWeightedFtsQuery(db, {
      ftsTable: opts.ftsTable,
      chunksTable: opts.chunksTable,
      partition: opts.partition,
      expr,
      limit: opts.limit,
      offset: opts.offset,
    });
  }

  const targetCount = opts.offset + opts.limit;
  const batchSize = Math.max(targetCount * 4, 64);
  const collected: Bm25Candidate[] = [];
  const seenSources = new Set<string>();
  let batchOffset = 0;

  while (collected.length < targetCount) {
    const batch = executeWeightedFtsQuery(db, {
      ftsTable: opts.ftsTable,
      chunksTable: opts.chunksTable,
      partition: opts.partition,
      expr,
      limit: batchSize,
      offset: batchOffset,
    });
    if (batch.length === 0) {
      break;
    }
    for (const hit of batch) {
      if (seenSources.has(hit.sourceId)) {
        continue;
      }
      seenSources.add(hit.sourceId);
      collected.push(hit);
      if (collected.length >= targetCount) {
        break;
      }
    }
    if (batch.length < batchSize) {
      break;
    }
    batchOffset += batchSize;
  }

  return collected.slice(opts.offset, opts.offset + opts.limit);
}

/**
 * Exact `2.2 * sum(IDF_rest)` upper-bound Top-K pruning over the high-IDF 55% query subset,
 * guaranteeing identical Top-K ranking to full-OR while skipping common-term posting scans.
 */
function runPrunedTopKOrQuery(
  db: DatabaseSync,
  opts: {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    termDfTable: string;
    terms: readonly string[];
    limit: number;
    offset: number;
    groupBySourceId: boolean;
  },
): Bm25Candidate[] | null {
  const totalDocs = countChunksInScope(db, opts.chunksTable, opts.partition);
  if (totalDocs <= 0) {
    return [];
  }

  const dfMap = loadTermDfMap(db, opts.termDfTable, opts.terms, opts.partition);
  if (!dfMap) {
    return null;
  }

  const scoredTerms = opts.terms
    .map((term) => {
      const rawDf = dfMap.get(term) ?? 0;
      const effDf = Math.max(0, Math.min(totalDocs, rawDf));
      const idf = Math.max(1e-6, Math.log((totalDocs - effDf + 0.5) / (effDf + 0.5)));
      return { term, idf };
    })
    .sort((a, b) => b.idf - a.idf || a.term.localeCompare(b.term));

  const subsetCount = Math.max(1, Math.ceil(scoredTerms.length * HIGH_IDF_SUBSET_RATIO));
  if (subsetCount >= scoredTerms.length) {
    return null;
  }

  const highTerms = scoredTerms.slice(0, subsetCount).map((t) => t.term);
  const restBound =
    BM25_K1_PLUS_ONE * scoredTerms.slice(subsetCount).reduce((sum, t) => sum + t.idf, 0);
  const highExpr = buildFtsMatchExpr(highTerms, "any");
  if (!highExpr) {
    return null;
  }

  const targetK = opts.offset + opts.limit;
  const batchSize = Math.max(256, targetK * 2);
  const distinctKeys = new Set<string>();
  const subsetHits: FtsRawHit[] = [];
  let threshold: number | undefined;
  let batchOffset = 0;

  while (true) {
    const batch = executeWeightedFtsQuery(db, {
      ftsTable: opts.ftsTable,
      chunksTable: opts.chunksTable,
      partition: opts.partition,
      expr: highExpr,
      limit: batchSize,
      offset: batchOffset,
    });
    if (batch.length === 0) {
      break;
    }

    for (const hit of batch) {
      subsetHits.push(hit);
      const key = opts.groupBySourceId ? hit.sourceId : hit.chunkId;
      if (threshold === undefined && !distinctKeys.has(key)) {
        distinctKeys.add(key);
        if (distinctKeys.size >= targetK) {
          threshold = Math.max(0, -Number(hit.bm25));
          if (threshold <= restBound) {
            return null;
          }
        }
      }
    }

    const lastMag = Math.max(0, -Number(batch[batch.length - 1]!.bm25));
    if (batch.length < batchSize) {
      break;
    }
    if (threshold !== undefined && lastMag + restBound + 1e-12 < threshold) {
      break;
    }
    batchOffset += batchSize;
  }

  if (threshold === undefined || threshold <= restBound) {
    return null;
  }

  const candidateRowids: number[] = [];
  for (const hit of subsetHits) {
    const mag = Math.max(0, -Number(hit.bm25));
    if (mag + restBound + 1e-12 >= threshold) {
      candidateRowids.push(Number(hit.rowid));
    }
  }
  if (candidateRowids.length === 0) {
    return [];
  }

  const fullExpr = buildFtsMatchExpr(opts.terms, "any");
  const rescored = executeWeightedFtsQuery(db, {
    ftsTable: opts.ftsTable,
    chunksTable: opts.chunksTable,
    partition: opts.partition,
    expr: fullExpr,
    rowids: candidateRowids,
  });

  const finalHits = opts.groupBySourceId ? deduplicateBySourceId(rescored) : rescored;
  return finalHits.slice(opts.offset, opts.offset + opts.limit);
}

function queryHistoryCandidates(
  db: DatabaseSync,
  params: FtsBm25Params,
  terms: readonly string[],
  activeSourceIds: ReadonlySet<string>,
): Bm25Candidate[] {
  const partition = params.partition;
  if (!partition) {
    return [];
  }
  const historyFtsTable =
    params.historyFtsTable ?? vaultFtsTableNames(partition).historyFts;
  if (!tableExists(db, assertSafeIdent(historyFtsTable))) {
    return [];
  }
  const historyEntriesTable = params.historyEntriesTable ?? "history_fts_entries";
  if (!tableExists(db, assertSafeIdent(historyEntriesTable))) {
    return [];
  }

  const runHist = (mode: FtsMatchMode) =>
    executeHistoryFtsQuery(db, {
      historyFtsTable,
      historyEntriesTable,
      partition,
      expr: buildFtsMatchExpr(terms, mode),
    });

  let rows = params.mode === "any" ? runHist("any") : runHist("all");
  if (rows.length === 0 && params.mode !== "all" && params.mode !== "any" && terms.length > 1) {
    rows = runHist("any");
  }

  const seenHist = new Set<string>();
  const out: Bm25Candidate[] = [];
  for (const row of rows) {
    if (activeSourceIds.has(row.recordId) || seenHist.has(row.recordId)) {
      continue;
    }
    seenHist.add(row.recordId);
    const supersededBy = row.supersededBy ?? undefined;
    out.push({
      rowid: 0,
      chunkId: row.entryId,
      sourceKind: "vault",
      sourceId: row.recordId,
      title: row.title,
      aliases: "",
      heading: row.heading,
      startLine: 1,
      endLine: Math.max(1, row.body.split("\n").length),
      spansJson: JSON.stringify({ path: row.path }),
      sourceHash: row.sourceHash,
      updatedMs: row.updatedMs,
      bm25: row.bm25,
      score: row.score,
      isHistorical: true,
      ...(supersededBy ? { supersededBy, via: supersededBy } : {}),
    });
  }
  return out;
}

/**
 * Unified Contentless FTS5 Okapi BM25 `(8, 6, 3, 1)` search engine shared across Vault
 * (`partition_term_df`) and Library (`library_term_df`) databases with `all -> any` fallback,
 * `temp.sag_query_fts_v1` filtered isolation, exact `2.2 * sum(IDF_rest)` pruning,
 * Vault `source_id` deduplication, and `history_fts_*` superseded `via` pass-through.
 */
export async function searchFtsBm25(
  db: DatabaseSync,
  params: FtsBm25Params,
): Promise<Bm25Candidate[]> {
  const limit = Math.max(1, Math.floor(params.limit ?? 50));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const groupBySourceId = params.groupBySourceId ?? false;

  if (params.filteredRows) {
    const res = await queryFilteredTempFtsBm25(db, {
      rows: params.filteredRows,
      query: params.query,
      mode: params.mode,
      limit: Math.max(1, params.filteredRows.length),
      offset: 0,
    });
    const baseHits = groupBySourceId ? deduplicateBySourceId(res.hits) : res.hits;
    let combined: Bm25Candidate[] = baseHits;
    if (params.includeHistory && res.terms.length > 0) {
      const seenIds = new Set(baseHits.map((h) => h.sourceId));
      combined = [...baseHits, ...queryHistoryCandidates(db, params, res.terms, seenIds)];
    }
    return combined.slice(offset, offset + limit);
  }

  assertSafeIdent(params.ftsTable);
  assertSafeIdent(params.chunksTable);
  const terms = await resolveQueryTerms(params.query);
  if (terms.length === 0) {
    return [];
  }

  const termDfTable =
    params.termDfTable ?? (params.partition ? "partition_term_df" : "library_term_df");

  const useWindowPrefix = offset > 0 || Boolean(params.includeHistory);
  const fetchLimit = useWindowPrefix ? offset + limit : limit;
  const fetchOffset = useWindowPrefix ? 0 : offset;

  const runMode = (mode: FtsMatchMode, qLimit: number, qOffset: number): Bm25Candidate[] => {
    if (
      mode === "any" &&
      !params.disablePruning &&
      terms.length >= PRUNE_MIN_TERMS &&
      qLimit >= PRUNE_MIN_LIMIT
    ) {
      const pruned = runPrunedTopKOrQuery(db, {
        ftsTable: params.ftsTable,
        chunksTable: params.chunksTable,
        partition: params.partition,
        termDfTable,
        terms,
        limit: qLimit,
        offset: qOffset,
        groupBySourceId,
      });
      if (pruned !== null) {
        return pruned;
      }
    }

    return runUnprunedMatch(db, {
      ftsTable: params.ftsTable,
      chunksTable: params.chunksTable,
      partition: params.partition,
      terms,
      matchMode: mode,
      limit: qLimit,
      offset: qOffset,
      groupBySourceId,
    });
  };

  let activeWindowHits: Bm25Candidate[];
  if (params.mode === "any") {
    activeWindowHits = runMode("any", fetchLimit, fetchOffset);
  } else if (params.mode === "all") {
    activeWindowHits = runMode("all", fetchLimit, fetchOffset);
  } else {
    activeWindowHits = runMode("all", fetchLimit, fetchOffset);
    if (activeWindowHits.length === 0 && terms.length > 1) {
      activeWindowHits = runMode("any", fetchLimit, fetchOffset);
    }
  }

  if (!params.includeHistory) {
    return useWindowPrefix ? activeWindowHits.slice(offset, offset + limit) : activeWindowHits;
  }

  const seenIds = new Set(activeWindowHits.map((h) => h.sourceId));
  const historyHits = queryHistoryCandidates(db, params, terms, seenIds);
  const combined = [...activeWindowHits, ...historyHits];
  return combined.slice(offset, offset + limit);
}
