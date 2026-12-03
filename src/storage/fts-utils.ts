import type { DatabaseSync } from "node:sqlite";
import { tokenizeQueryLiterals } from "../text/tokenizer.js";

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
export function buildFtsMatchExpr(literals: readonly string[], mode: FtsMatchMode): string {
  const escaped = literals
    .map((term) => term.trim())
    .filter((term) => term.length > 0)
    .map((term) => `"${term.replace(/"/g, '""')}"`);
  if (escaped.length === 0) {
    return "";
  }
  const joiner = mode === "all" ? " AND " : " OR ";
  return escaped.join(joiner);
}

/** Tokenize a raw query string into FTS5-safe literal terms with stopword fallback. */
export async function resolveQueryTerms(query: string): Promise<string[]> {
  const withoutStops = await tokenizeQueryLiterals(query, true);
  if (withoutStops.length > 0) {
    return withoutStops;
  }
  return tokenizeQueryLiterals(query, false);
}

/** Normalize SQLite FTS5 negative BM25 score into `(0, 1]` descending relevance. */
export function normalizeBm25Score(rawBm25: number): number {
  const magnitude = Math.max(0, -rawBm25);
  return magnitude / (1 + magnitude);
}

/** Validate a SQL table/column identifier against SQL injection. */
export function assertSafeIdent(name: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Invalid SQL identifier: "${name}"`);
  }
  return name;
}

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
export function executeWeightedFtsQuery(
  db: DatabaseSync,
  params: {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    expr: string;
    limit?: number;
    offset?: number;
    rowids?: readonly number[];
  },
): FtsRawHit[] {
  const fts = assertSafeIdent(params.ftsTable);
  const chunks = assertSafeIdent(params.chunksTable);
  if (!params.expr) {
    return [];
  }
  if (params.rowids && params.rowids.length === 0) {
    return [];
  }

  const wherePartition = params.partition ? "AND c.partition = ?" : "";
  const buildSql = (extraWhere: string, withLimitOffset: boolean): string => `
    SELECT
      f.rowid AS rowid,
      c.chunk_id AS chunkId,
      c.source_kind AS sourceKind,
      c.source_id AS sourceId,
      c.title AS title,
      c.aliases AS aliases,
      c.heading AS heading,
      c.start_line AS startLine,
      c.end_line AS endLine,
      c.spans_json AS spansJson,
      c.source_hash AS sourceHash,
      c.updated_ms AS updatedMs,
      bm25("${fts}", 8.0, 6.0, 3.0, 1.0) AS bm25
    FROM "${fts}" AS f
    JOIN "${chunks}" AS c ON c.rowid = f.rowid
    WHERE "${fts}" MATCH ? ${wherePartition} ${extraWhere}
    ORDER BY bm25 ASC, c.updated_ms DESC, c.chunk_id ASC
    ${withLimitOffset ? "LIMIT ? OFFSET ?" : ""}
  `;

  if (params.rowids) {
    const ROWID_BATCH = 400;
    const collected: FtsRawHit[] = [];
    for (let i = 0; i < params.rowids.length; i += ROWID_BATCH) {
      const slice = params.rowids.slice(i, i + ROWID_BATCH);
      const placeholders = slice.map(() => "?").join(", ");
      const sql = buildSql(`AND f.rowid IN (${placeholders})`, false);
      const args: Array<string | number> = params.partition
        ? [params.expr, params.partition, ...slice]
        : [params.expr, ...slice];
      const rows = db.prepare(sql).all(...args) as Array<Omit<FtsRawHit, "score">>;
      for (const row of rows) {
        collected.push({ ...row, score: normalizeBm25Score(Number(row.bm25)) });
      }
    }
    collected.sort(
      (a, b) =>
        Number(a.bm25) - Number(b.bm25) ||
        b.updatedMs - a.updatedMs ||
        a.chunkId.localeCompare(b.chunkId),
    );
    const offset = Math.max(0, Math.floor(params.offset ?? 0));
    const limit = params.limit !== undefined ? Math.max(1, Math.floor(params.limit)) : undefined;
    return limit !== undefined ? collected.slice(offset, offset + limit) : collected.slice(offset);
  }

  const limit = Math.max(1, Math.floor(params.limit ?? 50));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const sql = buildSql("", true);
  const args = params.partition
    ? [params.expr, params.partition, limit, offset]
    : [params.expr, limit, offset];
  const rows = db.prepare(sql).all(...args) as Array<Omit<FtsRawHit, "score">>;
  return rows.map((row) => ({
    ...row,
    score: normalizeBm25Score(Number(row.bm25)),
  }));
}

/**
 * Execute weighted `(8, 6, 3, 1)` FTS5 BM25 over a Vault partition's `history_fts_*` table
 * joined to `history_fts_entries` to surface superseded `via` chains.
 */
export function executeHistoryFtsQuery(
  db: DatabaseSync,
  params: {
    historyFtsTable: string;
    historyEntriesTable?: string;
    partition: string;
    expr: string;
  },
): HistoryFtsRawHit[] {
  if (!params.expr) {
    return [];
  }
  const hFts = assertSafeIdent(params.historyFtsTable);
  const hEntries = assertSafeIdent(params.historyEntriesTable ?? "history_fts_entries");
  const rows = db
    .prepare(
      `SELECT e.entry_id AS entryId, e.record_id AS recordId, e.superseded_by AS supersededBy,
              e.title AS title, e.heading AS heading, e.body AS body,
              e.path AS path, e.source_hash AS sourceHash, e.updated_ms AS updatedMs,
              bm25("${hFts}", 8.0, 6.0, 3.0, 1.0) AS bm25
       FROM "${hFts}" AS hf
       JOIN "${hEntries}" AS e ON e.rowid = hf.rowid
       WHERE "${hFts}" MATCH ? AND e.partition = ?
       ORDER BY bm25 ASC, e.updated_ms DESC, e.entry_id ASC`,
    )
    .all(params.expr, params.partition) as Array<Omit<HistoryFtsRawHit, "score">>;
  return rows.map((row) => ({
    ...row,
    bm25: Number(row.bm25),
    score: normalizeBm25Score(Number(row.bm25)),
  }));
}

/**
 * Reset SQLite's connection-level `last_insert_rowid` after FTS5 `contentless_delete=1` writes
 * so subsequent `node:sqlite` `.run()` calls never hit `ERR_OUT_OF_RANGE` on shadow rowids.
 */
export function resetFtsLastInsertRowid(db: DatabaseSync): void {
  db.exec(
    "CREATE TEMP TABLE IF NOT EXISTS _sag_rowid_reset (id INTEGER PRIMARY KEY); INSERT OR REPLACE INTO temp._sag_rowid_reset (id) VALUES (1);",
  );
}

/** Delete rows from an FTS5 virtual table by `rowid` safely under `node:sqlite`. */
export function deleteFtsRowsByRowIds(
  db: DatabaseSync,
  ftsTable: string,
  rowids: ReadonlyArray<number | bigint>,
): void {
  if (rowids.length === 0) {
    return;
  }
  const fts = assertSafeIdent(ftsTable);
  const stmt = db.prepare(`DELETE FROM "${fts}" WHERE rowid = ?`);
  stmt.setReadBigInts(true);
  for (const rowid of rowids) {
    stmt.run(rowid);
  }
  resetFtsLastInsertRowid(db);
}

/**
 * Execute weighted Contentless FTS5 Okapi BM25 `(8, 6, 3, 1)` against `ftsTable`
 * joined to `chunksTable` via matching SQLite `rowid`, with automatic `all -> any` fallback.
 */
export async function queryWeightedFtsBm25(
  db: DatabaseSync,
  params: {
    ftsTable: string;
    chunksTable: string;
    partition?: string;
    query: string;
    mode?: FtsMatchMode;
    limit?: number;
    offset?: number;
  },
): Promise<{ hits: FtsRawHit[]; terms: string[]; matchMode: FtsMatchMode }> {
  const terms = await resolveQueryTerms(params.query);
  if (terms.length === 0) {
    return { hits: [], terms: [], matchMode: params.mode ?? "all" };
  }

  const limit = Math.max(1, Math.floor(params.limit ?? 50));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const runMatch = (mode: FtsMatchMode): FtsRawHit[] =>
    executeWeightedFtsQuery(db, {
      ftsTable: params.ftsTable,
      chunksTable: params.chunksTable,
      partition: params.partition,
      expr: buildFtsMatchExpr(terms, mode),
      limit,
      offset,
    });

  if (params.mode === "any") {
    return { hits: runMatch("any"), terms, matchMode: "any" };
  }

  const allHits = runMatch("all");
  if (allHits.length > 0 || terms.length <= 1 || params.mode === "all") {
    return { hits: allHits, terms, matchMode: "all" };
  }

  const anyHits = runMatch("any");
  return { hits: anyHits, terms, matchMode: "any" };
}

/**
 * Populate connection-scoped `temp.sag_query_fts_v1` with filtered tokenized passages and
 * compute exact subset BM25 `(8, 6, 3, 1)` without cross-partition/cross-store IDF leakage.
 */
export async function queryFilteredTempFtsBm25(
  db: DatabaseSync,
  params: {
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
  },
): Promise<{ hits: FtsRawHit[]; terms: string[]; matchMode: FtsMatchMode }> {
  const terms = await resolveQueryTerms(params.query);
  if (terms.length === 0 || params.rows.length === 0) {
    return { hits: [], terms, matchMode: params.mode ?? "all" };
  }

  const limit = Math.max(1, Math.floor(params.limit ?? 50));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const byRowId = new Map(params.rows.map((r) => [r.rowid, r]));

  db.exec("DROP TABLE IF EXISTS temp.sag_query_fts_v1;");
  db.exec(
    "CREATE VIRTUAL TABLE temp.sag_query_fts_v1 USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61');",
  );

  try {
    const insert = db.prepare(
      "INSERT INTO temp.sag_query_fts_v1 (rowid, title, aliases, heading, body) VALUES (?, ?, ?, ?, ?)",
    );
    insert.setReadBigInts(true);
    for (const row of params.rows) {
      insert.run(row.rowid, row.titleTok, row.aliasesTok, row.headingTok, row.bodyTok);
    }

    const runTempMatch = (mode: FtsMatchMode): FtsRawHit[] => {
      const expr = buildFtsMatchExpr(terms, mode);
      if (!expr) {
        return [];
      }
      const matched = db
        .prepare(
          "SELECT rowid, bm25(sag_query_fts_v1, 8.0, 6.0, 3.0, 1.0) AS bm25 FROM temp.sag_query_fts_v1 WHERE sag_query_fts_v1 MATCH ? ORDER BY bm25 ASC, rowid ASC LIMIT ? OFFSET ?",
        )
        .all(expr, limit, offset) as Array<{ rowid: number; bm25: number }>;

      return matched
        .map((m) => {
          const meta = byRowId.get(Number(m.rowid));
          if (!meta) {
            return null;
          }
          return {
            rowid: meta.rowid,
            chunkId: meta.chunkId,
            sourceKind: meta.sourceKind,
            sourceId: meta.sourceId,
            title: meta.title,
            aliases: meta.aliases,
            heading: meta.heading,
            startLine: meta.startLine,
            endLine: meta.endLine,
            spansJson: meta.spansJson,
            sourceHash: meta.sourceHash,
            updatedMs: meta.updatedMs,
            bm25: Number(m.bm25),
            score: normalizeBm25Score(Number(m.bm25)),
          };
        })
        .filter((item): item is FtsRawHit => item !== null);
    };

    if (params.mode === "any") {
      return { hits: runTempMatch("any"), terms, matchMode: "any" };
    }

    const allHits = runTempMatch("all");
    if (allHits.length > 0 || terms.length <= 1 || params.mode === "all") {
      return { hits: allHits, terms, matchMode: "all" };
    }
    return { hits: runTempMatch("any"), terms, matchMode: "any" };
  } finally {
    try {
      db.exec("DROP TABLE IF EXISTS temp.sag_query_fts_v1;");
      resetFtsLastInsertRowid(db);
    } catch {
      /* ignore cleanup errors */
    }
  }
}
