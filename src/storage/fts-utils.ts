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

function normalizeBm25Score(rawBm25: number): number {
  const magnitude = Math.max(0, -rawBm25);
  return magnitude / (1 + magnitude);
}

function assertSafeIdent(name: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Invalid SQL identifier: "${name}"`);
  }
  return name;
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
  const fts = assertSafeIdent(params.ftsTable);
  const chunks = assertSafeIdent(params.chunksTable);
  const terms = await resolveQueryTerms(params.query);
  if (terms.length === 0) {
    return { hits: [], terms: [], matchMode: params.mode ?? "all" };
  }

  const limit = Math.max(1, Math.floor(params.limit ?? 50));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const runMatch = (mode: FtsMatchMode): FtsRawHit[] => {
    const expr = buildFtsMatchExpr(terms, mode);
    if (!expr) {
      return [];
    }
    const wherePartition = params.partition ? "AND c.partition = ?" : "";
    const sql = `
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
      WHERE "${fts}" MATCH ? ${wherePartition}
      ORDER BY bm25 ASC, c.updated_ms DESC, c.chunk_id ASC
      LIMIT ? OFFSET ?
    `;
    const args = params.partition ? [expr, params.partition, limit, offset] : [expr, limit, offset];
    const rows = db.prepare(sql).all(...args) as Array<Omit<FtsRawHit, "score">>;
    return rows.map((row) => ({
      ...row,
      score: normalizeBm25Score(Number(row.bm25)),
    }));
  };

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
          "SELECT rowid, bm25(sag_query_fts_v1, 8.0, 6.0, 3.0, 1.0) AS bm25 FROM temp.sag_query_fts_v1 WHERE sag_query_fts_v1 MATCH ? ORDER BY bm25 ASC LIMIT ? OFFSET ?",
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
