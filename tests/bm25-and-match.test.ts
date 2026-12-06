import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { searchFtsBm25 } from "../src/retrieval/bm25.js";
import {
  configureRegexMatch,
  matchLinesInAuthorizedFiles,
  type RegexLineTester,
} from "../src/retrieval/match.js";

const localRegexTester: RegexLineTester = async (source, flags, lines) => {
  const matcher = new RegExp(source, flags);
  const matched: number[] = [];
  lines.forEach((line, index) => {
    if (matcher.test(line)) {
      matched.push(index);
    }
  });
  return matched;
};
import { ensureVaultPartitionFts, stripDiacritics } from "../src/storage/state-schema.js";
import { tokenizeForIndex } from "../src/text/tokenizer.js";

describe("Weighted FTS5 BM25, pruning equivalence, and line match", () => {
  it("groups multi-chunk Vault pages to 1 hit per record and matches pruned Top-K (>=8 terms, limit>=100) to exact full-OR", async () => {
    const db = openVerifiedDatabase(":memory:");
    db.exec(`
      CREATE TABLE chunks (chunk_id TEXT PRIMARY KEY, partition TEXT, source_kind TEXT, source_id TEXT, title TEXT, aliases TEXT, heading TEXT, start_line INT, end_line INT, spans_json TEXT, source_hash TEXT, updated_ms INT) STRICT;
      CREATE VIRTUAL TABLE chunk_fts_vault_priv USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61');
      CREATE TABLE partition_term_df (partition TEXT, term TEXT, df INT, PRIMARY KEY(partition, term)) STRICT;
    `);
    for (let i = 0; i < 3; i++) {
      const bodyTok = await tokenizeForIndex(`AGV 导航校准 第 ${i} 段`);
      db.prepare("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
        `c${i}`,
        "private",
        "vault",
        "page-1",
        "AGV 导航",
        "",
        `H${i}`,
        i + 1,
        i + 2,
        "{}",
        "h",
        1000,
      );
      db.prepare(
        "INSERT INTO chunk_fts_vault_priv (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)",
      ).run(i + 1, "agv 导航", "", `h${i}`, bodyTok);
    }

    const hits = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_vault_priv",
      chunksTable: "chunks",
      partition: "private",
      query: "AGV 导航",
      groupBySourceId: true,
      limit: 50,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.sourceId).toBe("page-1");

    // Populate 140 chunks with rare (high-IDF) and common (low-IDF) terms to verify pruning vs exact full-OR
    const dfCounts = new Map<string, number>();
    const rareTerms = ["alpha", "beta", "gamma", "delta", "epsilon"];
    const commonTerms = ["zeta", "eta", "theta"];
    for (let i = 3; i < 143; i++) {
      const idx = i - 3;
      const docTerms: string[] = [];
      if (idx < 110) {
        docTerms.push(rareTerms[idx % rareTerms.length]!);
        if (idx % 7 === 0) docTerms.push("alpha", "beta");
      }
      // Common terms appear in >120 docs so IDF floors at 1e-6
      if (idx >= 5) {
        docTerms.push(...commonTerms);
      }
      for (const t of new Set(docTerms)) {
        dfCounts.set(t, (dfCounts.get(t) ?? 0) + 1);
      }
      const bodyTok = docTerms.join(" ");
      db.prepare("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
        `bulk-${i}`,
        "private",
        "vault",
        `page-bulk-${i}`,
        idx % 10 === 0 ? "alpha" : `Doc ${i}`,
        "",
        "",
        1,
        2,
        "{}",
        "h",
        1000 + i,
      );
      db.prepare(
        "INSERT INTO chunk_fts_vault_priv (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)",
      ).run(i + 1, idx % 10 === 0 ? "alpha" : `doc ${i}`, "", "", bodyTok);
    }
    const insDf = db.prepare(
      "INSERT OR REPLACE INTO partition_term_df (partition, term, df) VALUES (?, ?, ?)",
    );
    for (const [term, df] of dfCounts.entries()) {
      insDf.run("private", term, df);
    }

    // 8+ term query with limit >= 100 must yield identical Top-K order with or without upper-bound pruning
    const longQuery = "alpha beta gamma delta epsilon zeta eta theta";
    const pruned = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_vault_priv",
      chunksTable: "chunks",
      partition: "private",
      query: longQuery,
      mode: "any",
      limit: 100,
      disablePruning: false,
    });
    const exact = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_vault_priv",
      chunksTable: "chunks",
      partition: "private",
      query: longQuery,
      mode: "any",
      limit: 100,
      disablePruning: true,
    });
    expect(pruned).toHaveLength(100);
    expect(pruned.map((h) => h.chunkId)).toEqual(exact.map((h) => h.chunkId));
    db.close();
  });

  it("supports library_term_df without partition, FTS5 special-char sanitization (Review Focus #1), all->any fallback, temp table isolation, and history_fts via pass-through", async () => {
    const db = openVerifiedDatabase(":memory:");
    db.exec(`
      CREATE TABLE library_chunks (chunk_id TEXT PRIMARY KEY, partition TEXT, source_kind TEXT, source_id TEXT, title TEXT, aliases TEXT, heading TEXT, start_line INT, end_line INT, spans_json TEXT, source_hash TEXT, updated_ms INT) STRICT;
      CREATE VIRTUAL TABLE chunk_fts_library USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61');
      CREATE TABLE library_term_df (term TEXT PRIMARY KEY, df INT) STRICT;
    `);

    const docBody = "系统正在部署 deployed AGV-01 调度模块 a b 测试。";
    const bodyTok = await tokenizeForIndex(docBody);
    const titleTok = await tokenizeForIndex("AGV-01 部署指南");
    db.prepare("INSERT INTO library_chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
      "lib-c1",
      "library",
      "library",
      "file-1",
      "AGV-01 部署指南",
      "",
      "",
      1,
      5,
      "{}",
      "sha1",
      2000,
    );
    db.prepare("INSERT INTO chunk_fts_library (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)").run(
      1,
      titleTok,
      "",
      "",
      bodyTok,
    );
    db.prepare("INSERT INTO library_term_df (term, df) VALUES (?, ?)").run("部署", 1);
    db.prepare("INSERT INTO library_term_df (term, df) VALUES (?, ?)").run("deploy", 1);

    // Review Focus #1: special characters + mixed CJK/English + Porter stem ("deploying" -> "deployed")
    const specialHits = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_library",
      chunksTable: "library_chunks",
      termDfTable: "library_term_df",
      query: '部署 deploying "AGV-01": (a*b)',
      limit: 10,
    });
    expect(specialHits).toHaveLength(1);
    expect(specialHits[0]!.chunkId).toBe("lib-c1");

    // all -> any fallback when a query includes an unmatched term alongside matched terms
    const fallbackHits = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_library",
      chunksTable: "library_chunks",
      termDfTable: "library_term_df",
      query: "部署 nonexistenttermxyz",
      limit: 10,
    });
    expect(fallbackHits).toHaveLength(1);
    expect(fallbackHits[0]!.chunkId).toBe("lib-c1");

    // temp.sag_query_fts_v1 filtered isolation
    const filteredHits = await searchFtsBm25(db, {
      ftsTable: "chunk_fts_library",
      chunksTable: "library_chunks",
      query: "部署",
      filteredRows: [
        {
          rowid: 1,
          chunkId: "lib-c1",
          sourceKind: "library",
          sourceId: "file-1",
          title: "AGV-01 部署指南",
          aliases: "",
          heading: "",
          startLine: 1,
          endLine: 5,
          spansJson: "{}",
          sourceHash: "sha1",
          updatedMs: 2000,
          titleTok,
          aliasesTok: "",
          headingTok: "",
          bodyTok,
        },
      ],
      limit: 10,
    });
    expect(filteredHits).toHaveLength(1);
    expect(filteredHits[0]!.chunkId).toBe("lib-c1");
    db.close();

    // history_fts_* superseded via pass-through
    const vdb = openVerifiedDatabase(":memory:");
    vdb.exec(`
      CREATE TABLE chunks (chunk_id TEXT PRIMARY KEY, partition TEXT, source_kind TEXT, source_id TEXT, title TEXT, aliases TEXT, heading TEXT, start_line INT, end_line INT, spans_json TEXT, source_hash TEXT, updated_ms INT) STRICT;
      CREATE TABLE partition_term_df (partition TEXT, term TEXT, df INT, PRIMARY KEY(partition, term)) STRICT;
      CREATE TABLE history_fts_entries (entry_id TEXT PRIMARY KEY, partition TEXT, record_id TEXT, superseded_by TEXT, title TEXT, aliases TEXT, heading TEXT, body TEXT, path TEXT, revision INT, source_hash TEXT, updated_ms INT) STRICT;
    `);
    const names = ensureVaultPartitionFts(vdb, "private");
    const histBodyTok = await tokenizeForIndex("旧版波特率 115200 配置");
    const histRes = vdb
      .prepare(
        "INSERT INTO history_fts_entries VALUES ('e1', 'private', 'claim-old', 'claim-new', '旧配置', '', '', '旧版波特率 115200 配置', 'claims/old.md', 1, 'h1', 900)",
      )
      .run();
    vdb
      .prepare(
        `INSERT INTO "${names.historyFts}" (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)`,
      )
      .run(Number(histRes.lastInsertRowid), stripDiacritics("旧配置"), "", "", histBodyTok);

    const histHits = await searchFtsBm25(vdb, {
      ftsTable: names.chunkFts,
      chunksTable: "chunks",
      partition: "private",
      query: "115200",
      includeHistory: true,
      historyFtsTable: names.historyFts,
      limit: 10,
    });
    expect(histHits).toHaveLength(1);
    expect(histHits[0]!.sourceId).toBe("claim-old");
    expect(histHits[0]!.supersededBy).toBe("claim-new");
    expect(histHits[0]!.via).toBe("claim-new");

    // Pagination (offset > 0) with includeHistory: true and all -> any fallback stability
    const activeTok1 = await tokenizeForIndex("alpha beta active one");
    const activeTok2 = await tokenizeForIndex("alpha beta active two");
    const anyOnlyTok = await tokenizeForIndex("alpha only unmatched beta");
    const rA1 = vdb
      .prepare("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("a1", "private", "vault", "rec-a1", "Alpha One", "", "", 1, 2, "{}", "h1", 2000);
    vdb
      .prepare(`INSERT INTO "${names.chunkFts}" (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)`)
      .run(Number(rA1.lastInsertRowid), "alpha", "", "", activeTok1);
    const rA2 = vdb
      .prepare("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("a2", "private", "vault", "rec-a2", "Alpha Two", "", "", 1, 2, "{}", "h2", 1900);
    vdb
      .prepare(`INSERT INTO "${names.chunkFts}" (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)`)
      .run(Number(rA2.lastInsertRowid), "alpha", "", "", activeTok2);
    const rOnly = vdb
      .prepare("INSERT INTO chunks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("a3", "private", "vault", "rec-a3", "Alpha Only", "", "", 1, 2, "{}", "h3", 1800);
    vdb
      .prepare(`INSERT INTO "${names.chunkFts}" (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)`)
      .run(Number(rOnly.lastInsertRowid), "alpha", "", "", "alpha only");

    // Add a historical row matching "alpha beta" AND a duplicate historical row for rec-a1 (must be deduped against offset-0 active rec-a1!)
    const histABTok = await tokenizeForIndex("alpha beta superseded");
    const hAbRes = vdb
      .prepare(
        "INSERT INTO history_fts_entries VALUES ('e-ab', 'private', 'rec-hist-ab', 'rec-a2', 'Hist AB', '', '', 'alpha beta superseded', 'claims/ab.md', 1, 'hab', 800)",
      )
      .run();
    vdb
      .prepare(`INSERT INTO "${names.historyFts}" (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)`)
      .run(Number(hAbRes.lastInsertRowid), "hist", "", "", histABTok);
    const hDupRes = vdb
      .prepare(
        "INSERT INTO history_fts_entries VALUES ('e-dup', 'private', 'rec-a1', 'rec-a2', 'Dup A1', '', '', 'alpha beta dup', 'claims/dup.md', 1, 'hdup', 700)",
      )
      .run();
    vdb
      .prepare(`INSERT INTO "${names.historyFts}" (rowid,title,aliases,heading,body) VALUES (?,?,?,?,?)`)
      .run(Number(hDupRes.lastInsertRowid), "dup", "", "", histABTok);
    void anyOnlyTok;

    // Query "alpha beta": 2 active ALL hits (rec-a1, rec-a2), 1 non-duplicate historical hit (rec-hist-ab).
    // offset=1, limit=2 with includeHistory=true must return [second active, historical], NOT duplicate rec-a1!
    const pagedHist = await searchFtsBm25(vdb, {
      ftsTable: names.chunkFts,
      chunksTable: "chunks",
      partition: "private",
      query: "alpha beta",
      includeHistory: true,
      historyFtsTable: names.historyFts,
      limit: 2,
      offset: 1,
    });
    expect(pagedHist).toHaveLength(2);
    expect(pagedHist[1]!.sourceId).toBe("rec-hist-ab");
    expect(pagedHist.some((h) => h.chunkId === "e-dup")).toBe(false);

    // Paginating past end of ALL matches (offset=2, limit=2) must NOT falsely fall back to ANY and return rec-a3
    const pastEndAll = await searchFtsBm25(vdb, {
      ftsTable: names.chunkFts,
      chunksTable: "chunks",
      partition: "private",
      query: "alpha beta",
      limit: 2,
      offset: 2,
    });
    expect(pastEndAll).toHaveLength(0);
    vdb.close();
  });

  it("matches exact regex/literal lines with context lines on authorized files and enforces path/symlink/secret guards", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-match-"));
    const rootDir = path.join(dir, "root");
    const outsideDir = path.join(dir, "outside");
    mkdirSync(rootDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    try {
      const fp = path.join(rootDir, "err.log");
      writeFileSync(fp, "line1\nERR_SERVO_401 timeout\nline3\n");
      const wholeFp = path.join(rootDir, "err-whole.log");
      writeFileSync(wholeFp, "line1\nERR_SERVO_401 timeout\nMY_ERR_SERVO_401 ignored\n");
      const envFile = path.join(rootDir, ".env");
      writeFileSync(envFile, "ERR_SERVO_401=secret\n");
      const outsideFile = path.join(outsideDir, "leak.log");
      writeFileSync(outsideFile, "ERR_SERVO_401 outside\n");
      const symlinkFile = path.join(rootDir, "escape.log");
      symlinkSync(outsideFile, symlinkFile);

      configureRegexMatch({ enabled: true, tester: localRegexTester });
      const hits = await matchLinesInAuthorizedFiles(
        [{ id: "f1", sourceKind: "library", path: fp, title: "err.log", rootPath: rootDir }],
        "ERR_SERVO_\\d+",
        { regex: true, beforeLines: 1, afterLines: 1 },
      );
      expect(hits).toHaveLength(1);
      expect(hits[0]!.lineNumber).toBe(2);
      expect(hits[0]!.contextAfter).toEqual(["line3"]);
      expect(hits[0]!.contextBefore).toEqual(["line1"]);

      // -w wholeWord and -i ignoreCase
      const wholeHits = await matchLinesInAuthorizedFiles(
        [{ id: "f2", sourceKind: "library", path: wholeFp, title: "err-whole.log", rootPath: rootDir }],
        "err_servo_401",
        { regex: false, ignoreCase: true, wholeWord: true },
      );
      expect(wholeHits).toHaveLength(1);
      expect(wholeHits[0]!.lineNumber).toBe(2);

      // Security: .env secret files and symlinks must NEVER be matched
      const blockedHits = await matchLinesInAuthorizedFiles(
        [
          { id: "env", sourceKind: "library", path: envFile, relPath: ".env", title: ".env", rootPath: rootDir },
          { id: "sym", sourceKind: "library", path: symlinkFile, relPath: "escape.log", title: "escape.log", rootPath: rootDir },
        ],
        "ERR_SERVO_401",
        { regex: false },
      );
      expect(blockedHits).toHaveLength(0);

      // Symlinked parent rootPath (e.g. /tmp -> /private/tmp) must canonicalize rootPath and succeed
      const symParentRoot = path.join(dir, "sym-root");
      symlinkSync(rootDir, symParentRoot, process.platform === "win32" ? "junction" : "dir");
      const symParentHits = await matchLinesInAuthorizedFiles(
        [
          {
            id: "f1-sym-parent",
            sourceKind: "library",
            path: path.join(symParentRoot, "err.log"),
            title: "err.log",
            rootPath: symParentRoot,
          },
        ],
        "ERR_SERVO_401",
        { regex: false },
      );
      expect(symParentHits).toHaveLength(1);
      expect(symParentHits[0]!.lineNumber).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
