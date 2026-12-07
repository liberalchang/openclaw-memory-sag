import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  fsyncSync,
} from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { inflateSync } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import { AccessDeniedError } from "../access.js";
import {
  DEFAULT_CHUNK_CHARS,
  DEFAULT_MAX_PARSED_TEXT_BYTES,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_OVERLAP_CHARS,
  DEFAULT_PREPARE_BUDGET_BYTES,
} from "../config/defaults.js";
import type { LibraryConfig, MountedRootConfig } from "../config/schema.js";
import { runImmediateTx } from "../host-compat/sqlite.js";
import { buildCommunityEdges } from "../explore/community.js";
import { truncateUtf16Safe } from "../host-compat/text.js";
import type { AnchorTargetInfo } from "../evidence/anchor.js";
import {
  deleteFtsRowsByRowIds,
  queryFilteredTempFtsBm25,
  type FtsMatchMode,
} from "../storage/fts-utils.js";
import { searchFtsBm25 } from "../retrieval/bm25.js";
import { LiveState } from "../storage/live-state.js";
import { stripDiacritics } from "../storage/state-schema.js";
import { tokenizeForIndex } from "../text/tokenizer.js";
import { assertPathInsideRoot, isSecretOrIgnoredPath, validateMountPath } from "./mount-guard.js";
import { decodeTextBuffer, parseLibraryDocument } from "./parser.js";
import {
  inferMediaType,
  isBinaryExtractedFormat,
  MemoryBudgetSemaphore,
  prepareLibraryDocument,
  scanMountedRoot,
  type ExistingScannedFileInfo,
  type MountedRootScanOutcome,
  type PreparedLibraryDocument,
} from "./scanner.js";
import { ensureLibrarySchema } from "./schema.js";
import {
  markLibraryExploreDirty,
  queryLibraryExploreEdge,
  queryLibraryExploreExpand,
  queryLibraryExploreOverview,
  reconcileLibraryExploreGraph,
  type ExploreEdgeSummary,
  type ExploreExpandedGraph,
  type ExploreOverview,
  type ExploreReconcileResult,
} from "./explore-store.js";
import {
  exploreAclHash16,
  resolveExploreLayout,
  type LayoutCacheRequest,
} from "../explore/layout-cache.js";
import type { ExploreLayoutPayload } from "../explore/layout.js";

const UPLOAD_CHUNK_BYTES = 48 * 1024;
const O_NOFOLLOW_SAFE = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/** ACL-filtered Library community layer: `visibleNodeCount` counts visible members only. */
export type LibraryExploreOverview = ExploreOverview & { visibleNodeCount: number };

export type LibraryStorageOptions = {
  libraryRoot: string;
  db: DatabaseSync;
  stateDir: string;
  allowedMountBases?: string[];
  maxUploadBytes?: number;
  chunkChars?: number;
  overlapChars?: number;
  maxParsedTextBytes?: number;
  prepareBudgetBytes?: number;
  mountedRoots?: MountedRootConfig[];
  watch?: boolean;
  onChanged?: (event: { reason: string; payload?: unknown }) => void;
};

export type LibraryUploadChunkInput = {
  requestId: string;
  filename: string;
  mediaType?: string;
  offset: number;
  data: string;
  final: boolean;
  stores?: string[];
  agents?: string[];
  uploadedBy?: string;
  canReadLibrary?: boolean;
};

export type LibraryUploadResult = {
  requestId: string;
  state: "uploading" | "completed";
  receivedBytes: number;
  file?: LibraryFileSummary;
};

export type LibraryAttachWorkspaceInput = {
  requestId?: string;
  filePath: string;
  workspaceDir: string;
  sha256?: string;
  filename?: string;
  mediaType?: string;
  stores?: string[];
  agents?: string[];
  uploadedBy?: string;
  sandboxed?: boolean;
  canReadLibrary?: boolean;
};

export type LibraryFileSummary = {
  fileId: string;
  origin: "upload" | "mounted";
  rootId: string;
  path: string;
  relPath: string;
  absPath: string;
  filename: string;
  mediaType: string;
  format: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  stores: string[];
  agents: string[];
  parseStatus: "ready" | "needs_ocr" | "error" | "pending";
  pageCount?: number;
  issue?: string;
  dirty: boolean;
  firstChunkId: string | null;
  /** Exact SQL `recent_at` sort key; use this — never a JS re-derivation — for recent ordering. */
  recentAt: string;
  uploadedBy?: string;
  uploadedAt?: string;
  indexedAt?: string;
};

export type LibraryFilesPageFilter = {
  storeKey?: string;
  agentId?: string;
  origin?: "upload" | "mounted";
  parseStatus?: string;
  rootId?: string;
  canReadLibrary?: boolean;
  orderBy?: "path" | "recent";
  offset?: number;
  limit?: number;
  /** Only with `orderBy: "recent"`: composite keyset upper bound on `recent_at`. */
  beforeAt?: string;
  beforeId?: string;
  /** When true, use `file_id >= beforeId` at `recent_at = beforeAt`; otherwise `>`. */
  beforeIdInclusive?: boolean;
  /** Compute the exact ACL-filtered total (default true). */
  includeTotal?: boolean;
};

export type LibraryFilesPageResult = {
  files: LibraryFileSummary[];
  total: number;
};

/** Internal safety cap for `listFilesPage`; display callers still clamp to `FEATURE_BUDGET`. */
export const MAX_PAGE_FETCH_LIMIT = 100_000;

export type HydratedLibraryChunk = {
  chunkId: string;
  sourceKind: "library";
  sourceId: string;
  title: string;
  filename: string;
  path: string;
  heading: string;
  startLine: number;
  endLine: number;
  startByte: number;
  endByte: number;
  page?: number;
  sheet?: string;
  sha256: string;
  text: string;
  score?: number;
  bm25?: number;
};

type LibraryFileDbRow = {
  file_id: string;
  origin: "upload" | "mounted";
  root_id: string;
  rel_path: string;
  abs_path: string;
  filename: string;
  media_type: string;
  format: string;
  size_bytes: number;
  mtime_ms: number;
  sha256: string;
  stores_json: string;
  agents_json: string;
  parse_status: "ready" | "needs_ocr" | "error" | "pending";
  page_count: number | null;
  issue: string | null;
  dirty: number;
  uploaded_by: string | null;
  uploaded_at: string | null;
  indexed_at: string | null;
  recent_at?: string | null;
  updated_ms: number;
  first_chunk_id?: string | null;
};

function sanitizeUploadFilename(rawFilename: string): string {
  const base = path.posix.basename(rawFilename.replace(/\\/g, "/")).trim();
  if (
    !base ||
    base === "." ||
    base === ".." ||
    base.includes("/") ||
    base.includes("\\") ||
    base.includes("\0") ||
    isSecretOrIgnoredPath(base)
  ) {
    throw new Error(`Invalid Library upload filename "${rawFilename}".`);
  }
  return base;
}

function parseJsonStringArray(raw: string): string[] {
  if (raw === "[]") {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function isFileVisibleToCaller(
  stores: readonly string[],
  agents: readonly string[],
  storeKey?: string,
  agentId?: string,
): boolean {
  if (storeKey && stores.length > 0 && !stores.includes(storeKey)) {
    return false;
  }
  if (agentId && agents.length > 0 && !agents.includes(agentId)) {
    return false;
  }
  return true;
}

function toLibraryFileSummary(r: LibraryFileDbRow): LibraryFileSummary {
  return {
    fileId: r.file_id,
    origin: r.origin,
    rootId: r.root_id,
    path: r.rel_path,
    relPath: r.rel_path,
    absPath: r.abs_path,
    filename: r.filename,
    mediaType: r.media_type,
    format: r.format,
    sizeBytes: r.size_bytes,
    mtimeMs: r.mtime_ms,
    sha256: r.sha256,
    stores: parseJsonStringArray(r.stores_json),
    agents: parseJsonStringArray(r.agents_json),
    parseStatus: r.parse_status,
    ...(r.page_count !== null ? { pageCount: r.page_count } : {}),
    ...(r.issue !== null ? { issue: r.issue } : {}),
    dirty: Boolean(r.dirty),
    firstChunkId: r.first_chunk_id ?? null,
    recentAt: r.recent_at ?? "",
    ...(r.uploaded_by ? { uploadedBy: r.uploaded_by } : {}),
    ...(r.uploaded_at ? { uploadedAt: r.uploaded_at } : {}),
    ...(r.indexed_at ? { indexedAt: r.indexed_at } : {}),
  };
}

function parseExploreEdgeTerms(raw: string): Array<{ term: string; score: number }> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (term): term is { term: string; score: number } =>
        typeof term === "object" &&
        term !== null &&
        typeof (term as { term?: unknown }).term === "string" &&
        typeof (term as { score?: unknown }).score === "number",
    );
  } catch {
    return [];
  }
}

function assertCanReadLibrary(canReadLibrary?: boolean): void {
  if (canReadLibrary !== true) {
    throw new AccessDeniedError(
      "Library access denied: caller lacks canReadLibrary=true authorization.",
    );
  }
}

function isChildPathSync(rootReal: string, candidateReal: string): boolean {
  const normRoot = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const normCand = process.platform === "win32" ? candidateReal.toLowerCase() : candidateReal;
  if (normRoot === normCand) {
    return true;
  }
  const rel = path.relative(normRoot, normCand);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Shared user-level Library storage engine managing `<stateDir>/memory-sag/library/`,
 * 48 KiB chunked uploads, read-only `mountedRoots` scanning (128 MiB prep budget),
 * Contentless FTS5 (`chunk_fts_library`), compressed binary snapshots, and SHA-256 hydration.
 */
export class LibraryStorage {
  readonly libraryRoot: string;
  readonly uploadsDir: string;
  readonly db: DatabaseSync;
  readonly stateDir: string;

  private allowedMountBases: string[];
  private maxUploadBytes: number;
  private chunkChars: number;
  private overlapChars: number;
  private maxParsedTextBytes: number;
  private prepareBudgetBytes: number;
  private mountedRoots: MountedRootConfig[] = [];
  private readonly watchEnabled: boolean;
  private readonly liveState: LiveState | null;
  private readonly onChanged?: LibraryStorageOptions["onChanged"];

  constructor(options: LibraryStorageOptions) {
    this.db = options.db;
    this.stateDir = options.stateDir;
    this.allowedMountBases = [...(options.allowedMountBases ?? [])];
    this.maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    this.chunkChars = options.chunkChars ?? DEFAULT_CHUNK_CHARS;
    this.overlapChars = options.overlapChars ?? DEFAULT_OVERLAP_CHARS;
    this.maxParsedTextBytes = options.maxParsedTextBytes ?? DEFAULT_MAX_PARSED_TEXT_BYTES;
    this.prepareBudgetBytes = options.prepareBudgetBytes ?? DEFAULT_PREPARE_BUDGET_BYTES;
    this.watchEnabled = options.watch ?? false;
    this.onChanged = options.onChanged;

    ensureLibrarySchema(this.db);
    mkdirSync(options.libraryRoot, { recursive: true });
    const rootStat = lstatSync(options.libraryRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`Unsafe libraryRoot: "${options.libraryRoot}"`);
    }
    this.libraryRoot = realpathSync(options.libraryRoot);
    this.uploadsDir = path.join(this.libraryRoot, "uploads");
    mkdirSync(this.uploadsDir, { recursive: true });

    if (options.mountedRoots) {
      this.mountedRoots = options.mountedRoots.map((r) => ({ ...r }));
    } else {
      this.loadPersistedRoots();
    }

    if (this.watchEnabled) {
      this.liveState = new LiveState({
        coalesceMs: 150,
        ignorePath: (rel) => isSecretOrIgnoredPath(rel),
      });
      this.liveState.onFlush(async (batch) => {
        const rootIds = batch.rootIds.filter((id) => id !== "__uploads__");
        for (const rootId of rootIds) {
          await this.rescan({ rootId }).catch(() => {});
        }
        this.emitChanged("live-watch", { paths: batch.paths, rootIds: batch.rootIds });
      });
      void this.syncLiveWatchRoots();
    } else {
      this.liveState = null;
    }

    void this.backfillFileTerms().catch(() => {});
  }

  /**
   * Populate `library_file_terms` for documents indexed before the table existed.
   * Fail-closed: until a file is backfilled, its terms are absent from ACL-scoped
   * vocabulary lookups.
   */
  private async backfillFileTerms(): Promise<void> {
    const pending = this.db
      .prepare(
        `SELECT f.file_id AS file_id, f.abs_path AS abs_path, f.filename AS filename
         FROM library_files f
         WHERE f.parse_status = 'ready'
           AND NOT EXISTS (SELECT 1 FROM library_file_terms t WHERE t.file_id = f.file_id)`,
      )
      .all() as Array<{ file_id: string; abs_path: string; filename: string }>;
    for (const row of pending) {
      let text = "";
      try {
        const stat = lstatSync(row.abs_path);
        if (!stat.isFile() || stat.size > 64 * 1024 * 1024) continue;
        const parsed = await parseLibraryDocument(readFileSync(row.abs_path), row.filename, {
          maxParsedTextBytes: this.maxParsedTextBytes,
        });
        if (parsed.parseStatus !== "ready" || parsed.normalizedText.length === 0) continue;
        text = parsed.normalizedText;
      } catch {
        continue;
      }
      const tokens = await tokenizeForIndex(text);
      const counts = new Map<string, number>();
      for (const term of tokens.split(" ")) {
        if (term.length === 0) continue;
        counts.set(term, 1);
      }
      const insTerm = this.db.prepare(
        "INSERT OR REPLACE INTO library_file_terms (file_id, term, folded_term, df) VALUES (?, ?, ?, ?)",
      );
      for (const [term, df] of counts) {
        insTerm.run(row.file_id, term, stripDiacritics(term), df);
      }
    }
  }

  private emitChanged(reason: string, payload?: unknown): void {
    this.onChanged?.({ reason, payload });
  }

  private loadPersistedRoots(): void {
    const rows = this.db
      .prepare(
        "SELECT root_id, path, label, stores_json, agents_json, exclude_globs_json, enabled FROM library_mounted_roots",
      )
      .all() as Array<{
      root_id: string;
      path: string;
      label: string | null;
      stores_json: string;
      agents_json: string;
      exclude_globs_json: string;
      enabled: number;
    }>;
    this.mountedRoots = rows.map((r) => ({
      id: r.root_id,
      path: r.path,
      ...(r.label ? { label: r.label } : {}),
      stores: parseJsonStringArray(r.stores_json),
      agents: parseJsonStringArray(r.agents_json),
      excludeGlobs: parseJsonStringArray(r.exclude_globs_json),
      enabled: Boolean(r.enabled),
    }));
  }

  private async syncLiveWatchRoots(): Promise<void> {
    if (!this.liveState) {
      return;
    }
    const reachableMap = new Map(
      (
        this.db
          .prepare("SELECT root_id, reachable FROM library_mounted_roots")
          .all() as Array<{ root_id: string; reachable: number }>
      ).map((r) => [r.root_id, Boolean(r.reachable)]),
    );
    const roots = this.mountedRoots
      .filter((r) => r.enabled && reachableMap.get(r.id) !== false && existsSync(r.path))
      .map((r) => ({ id: r.id, path: r.path }));
    await this.liveState.setRoots(roots);
  }

  private refreshTermVocabulary(): void {
    this.db.exec("DELETE FROM library_term_df;");
    this.db.exec("DELETE FROM library_retrieval_vocabulary;");
    const rows = this.db
      .prepare("SELECT term, doc FROM chunk_vocab_library")
      .all() as Array<{ term: string; doc: number }>;
    const insDf = this.db.prepare("INSERT INTO library_term_df (term, df) VALUES (?, ?)");
    const insVocab = this.db.prepare(
      "INSERT INTO library_retrieval_vocabulary (term, folded_term, df) VALUES (?, ?, ?)",
    );
    for (const row of rows) {
      insDf.run(row.term, row.doc);
      insVocab.run(row.term, stripDiacritics(row.term), row.doc);
    }
  }

  private deleteFileChunksAndIndex(fileId: string): void {
    const rowids = this.db
      .prepare("SELECT rowid FROM library_chunks WHERE source_id = ?")
      .all(fileId) as Array<{ rowid: number }>;
    deleteFtsRowsByRowIds(
      this.db,
      "chunk_fts_library",
      rowids.map((r) => r.rowid),
    );
    this.db.prepare("DELETE FROM library_chunks WHERE source_id = ?").run(fileId);
    this.db.prepare("DELETE FROM library_file_terms WHERE file_id = ?").run(fileId);
    this.db.prepare("DELETE FROM library_extracted_texts WHERE file_id = ?").run(fileId);
    this.db.prepare("DELETE FROM library_explore_summaries WHERE file_id = ?").run(fileId);
    this.db.prepare("DELETE FROM library_files WHERE file_id = ?").run(fileId);
    markLibraryExploreDirty(this.db);
  }

  private persistPreparedDocument(
    doc: PreparedLibraryDocument,
    meta?: { uploadedBy?: string; uploadedAt?: string },
  ): void {
    const nowIso = new Date().toISOString();
    let minOrdinal: number | undefined;
    for (const chunk of doc.chunks) {
      if (minOrdinal === undefined || chunk.ordinal < minOrdinal) {
        minOrdinal = chunk.ordinal;
      }
    }
    const firstChunkId = minOrdinal !== undefined ? `${doc.fileId}::${minOrdinal}` : null;
    const recentAt = nowIso;

    const oldRowids = this.db
      .prepare("SELECT rowid FROM library_chunks WHERE source_id = ?")
      .all(doc.fileId) as Array<{ rowid: number }>;
    deleteFtsRowsByRowIds(
      this.db,
      "chunk_fts_library",
      oldRowids.map((r) => r.rowid),
    );
    this.db.prepare("DELETE FROM library_chunks WHERE source_id = ?").run(doc.fileId);

    this.db
      .prepare(
        `INSERT INTO library_files (
          file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
          size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status,
          page_count, issue, dirty, uploaded_by, uploaded_at, indexed_at, first_chunk_id,
          recent_at, updated_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(file_id) DO UPDATE SET
          abs_path = excluded.abs_path,
          filename = excluded.filename,
          media_type = excluded.media_type,
          format = excluded.format,
          size_bytes = excluded.size_bytes,
          mtime_ms = excluded.mtime_ms,
          sha256 = excluded.sha256,
          stores_json = excluded.stores_json,
          agents_json = excluded.agents_json,
          parse_status = excluded.parse_status,
          page_count = excluded.page_count,
          issue = excluded.issue,
          dirty = 0,
          indexed_at = excluded.indexed_at,
          first_chunk_id = excluded.first_chunk_id,
          recent_at = excluded.recent_at,
          updated_ms = excluded.updated_ms`,
      )
      .run(
        doc.fileId,
        doc.origin,
        doc.rootId,
        doc.relPath,
        doc.absPath,
        doc.filename,
        doc.mediaType,
        doc.format,
        doc.sizeBytes,
        doc.mtimeMs,
        doc.sha256,
        JSON.stringify(doc.stores),
        JSON.stringify(doc.agents),
        doc.parsed.parseStatus,
        doc.parsed.pageCount ?? null,
        doc.parsed.issue ?? null,
        meta?.uploadedBy ?? null,
        meta?.uploadedAt ?? null,
        nowIso,
        firstChunkId,
        recentAt,
        doc.updatedMs,
      );

    const insChunk = this.db.prepare(
      `INSERT INTO library_chunks (
        chunk_id, partition, source_kind, source_id, title, aliases, heading,
        start_line, end_line, spans_json, source_hash, updated_ms,
        ordinal, start_byte, end_byte, page, sheet
      ) VALUES (?, 'library', 'library', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insFts = this.db.prepare(
      "INSERT INTO chunk_fts_library (rowid, title, aliases, heading, body) VALUES (?, ?, ?, ?, ?)",
    );
    insFts.setReadBigInts(true);
    this.db.prepare("DELETE FROM library_file_terms WHERE file_id = ?").run(doc.fileId);
    const fileTerms = new Map<string, number>();

    for (const c of doc.chunks) {
      for (const tok of [c.titleTok, c.aliasesTok, c.headingTok, c.bodyTok]) {
        for (const term of tok.split(" ")) {
          if (term.length === 0) continue;
          // Presence per file: SUM(df) across files is then a document frequency.
          fileTerms.set(term, 1);
        }
      }
      const chunkId = `${doc.fileId}::${c.ordinal}`;
      const res = insChunk.run(
        chunkId,
        doc.fileId,
        doc.filename,
        doc.relPath,
        c.heading,
        c.chunk.span.startLine,
        c.chunk.span.endLine,
        JSON.stringify(c.chunk.span),
        doc.sha256,
        doc.updatedMs,
        c.ordinal,
        c.chunk.span.startByte,
        c.chunk.span.endByte,
        c.chunk.span.page ?? null,
        c.chunk.span.sheet ?? null,
      );
      insFts.run(
        Number(res.lastInsertRowid),
        c.titleTok,
        c.aliasesTok,
        c.headingTok,
        c.bodyTok,
      );
    }
    if (fileTerms.size > 0) {
      const insTerm = this.db.prepare(
        "INSERT INTO library_file_terms (file_id, term, folded_term, df) VALUES (?, ?, ?, ?)",
      );
      for (const [term, df] of fileTerms) {
        insTerm.run(doc.fileId, term, stripDiacritics(term), df);
      }
    }

    if (doc.extractedTextZlib && doc.extractedByteLength !== undefined) {
      this.db
        .prepare(
          `INSERT INTO library_extracted_texts (file_id, source_hash, encoding, normalized_text_zlib, byte_length, updated_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(file_id) DO UPDATE SET
             source_hash = excluded.source_hash,
             encoding = excluded.encoding,
             normalized_text_zlib = excluded.normalized_text_zlib,
             byte_length = excluded.byte_length,
             updated_ms = excluded.updated_ms`,
        )
        .run(
          doc.fileId,
          doc.sha256,
          doc.parsed.encoding,
          doc.extractedTextZlib,
          doc.extractedByteLength,
          doc.updatedMs,
        );
    } else {
      this.db.prepare("DELETE FROM library_extracted_texts WHERE file_id = ?").run(doc.fileId);
    }

    this.db
      .prepare(
        `INSERT INTO library_explore_summaries (file_id, title, summary_json, source_hash, updated_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(file_id) DO UPDATE SET
           title = excluded.title,
           summary_json = excluded.summary_json,
           source_hash = excluded.source_hash,
           updated_ms = excluded.updated_ms`,
      )
      .run(doc.fileId, doc.filename, doc.exploreSummaryJson, doc.sha256, doc.updatedMs);
    markLibraryExploreDirty(this.db);
  }

  /** Validate and apply updated `LibraryConfig` (`mountedRoots`, budgets, chunk params). */
  async reconfigure(config: Partial<LibraryConfig>): Promise<void> {
    const nextBases = config.allowedMountBases
      ? [...config.allowedMountBases]
      : this.allowedMountBases;
    const nextRoots = config.mountedRoots
      ? config.mountedRoots.map((r) => ({ ...r }))
      : this.mountedRoots;

    const validatedRoots = new Map<
      string,
      { realPath: string; reachable: boolean; error?: string }
    >();
    for (const root of nextRoots) {
      if (!root.enabled) {
        continue;
      }
      try {
        const real = await validateMountPath(root.path, {
          stateDir: this.stateDir,
          allowedMountBases: nextBases,
        });
        validatedRoots.set(root.id, { realPath: real, reachable: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") {
          if (nextBases.length > 0) {
            const candidateAbs = path.resolve(root.path);
            const inAllowedBase = nextBases.some((base) => {
              let resolvedBase = path.resolve(base);
              try {
                resolvedBase = realpathSync(resolvedBase);
              } catch {
                /* use lexical base when base itself doesn't exist yet */
              }
              return isChildPathSync(resolvedBase, candidateAbs);
            });
            if (!inAllowedBase) {
              throw new Error(
                `Mount path "${root.path}" is not inside any configured allowedMountBases whitelist.`,
              );
            }
          }
          validatedRoots.set(root.id, {
            realPath: root.path,
            reachable: false,
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        throw err;
      }
    }

    this.allowedMountBases = nextBases;
    if (config.maxUploadBytes !== undefined) this.maxUploadBytes = config.maxUploadBytes;
    if (config.chunkChars !== undefined) this.chunkChars = config.chunkChars;
    if (config.overlapChars !== undefined) this.overlapChars = config.overlapChars;
    if (config.maxParsedTextBytes !== undefined) {
      this.maxParsedTextBytes = config.maxParsedTextBytes;
    }
    if (config.prepareBudgetBytes !== undefined) {
      this.prepareBudgetBytes = config.prepareBudgetBytes;
    }
    this.mountedRoots = nextRoots;

    const activeRootIds = new Set(nextRoots.filter((r) => r.enabled).map((r) => r.id));

    runImmediateTx(this.db, () => {
      const existingRoots = this.db
        .prepare("SELECT root_id FROM library_mounted_roots")
        .all() as Array<{ root_id: string }>;

      for (const old of existingRoots) {
        if (!activeRootIds.has(old.root_id)) {
          const orphanFiles = this.db
            .prepare("SELECT file_id FROM library_files WHERE origin = 'mounted' AND root_id = ?")
            .all(old.root_id) as Array<{ file_id: string }>;
          for (const f of orphanFiles) {
            this.deleteFileChunksAndIndex(f.file_id);
          }
        }
      }

      this.db.exec("DELETE FROM library_mounted_roots;");
      const insRoot = this.db.prepare(
        `INSERT INTO library_mounted_roots (
          root_id, path, real_path, label, stores_json, agents_json, exclude_globs_json, enabled, reachable, error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const root of nextRoots) {
        const info = validatedRoots.get(root.id);
        insRoot.run(
          root.id,
          root.path,
          info?.realPath ?? root.path,
          root.label ?? null,
          JSON.stringify(root.stores ?? []),
          JSON.stringify(root.agents ?? []),
          JSON.stringify(root.excludeGlobs ?? []),
          root.enabled ? 1 : 0,
          root.enabled ? (info?.reachable ? 1 : 0) : 0,
          info?.error ?? null,
        );
      }

      // Sync stores/agents ACL changes onto existing mounted files immediately.
      const updateAcl = this.db.prepare(
        "UPDATE library_files SET stores_json = ?, agents_json = ? WHERE origin = 'mounted' AND root_id = ?",
      );
      for (const root of nextRoots) {
        if (root.enabled) {
          updateAcl.run(
            JSON.stringify(root.stores ?? []),
            JSON.stringify(root.agents ?? []),
            root.id,
          );
        }
      }

      this.refreshTermVocabulary();
    });

    await this.syncLiveWatchRoots();
    this.emitChanged("reconfigure", { rootCount: nextRoots.length });
  }

  /** Incrementally scan enabled `mountedRoots` and re-index any dirty uploaded files. */
  async rescan(opts?: { rootId?: string }): Promise<{
    scannedRoots: number;
    indexedFiles: number;
    removedFiles: number;
  }> {
    const semaphore = new MemoryBudgetSemaphore(this.prepareBudgetBytes);
    const rootsToScan = this.mountedRoots.filter(
      (r) => r.enabled && (!opts?.rootId || r.id === opts.rootId),
    );

    const outcomes: MountedRootScanOutcome[] = [];
    for (const root of rootsToScan) {
      const existingRows = this.db
        .prepare(
          "SELECT file_id, rel_path, size_bytes, mtime_ms, sha256, dirty FROM library_files WHERE origin = 'mounted' AND root_id = ?",
        )
        .all(root.id) as Array<{
        file_id: string;
        rel_path: string;
        size_bytes: number;
        mtime_ms: number;
        sha256: string;
        dirty: number;
      }>;
      const existingMap = new Map<string, ExistingScannedFileInfo>(
        existingRows.map((row) => [
          row.rel_path,
          {
            fileId: row.file_id,
            sizeBytes: row.size_bytes,
            mtimeMs: row.mtime_ms,
            sha256: row.sha256,
            dirty: Boolean(row.dirty),
          },
        ]),
      );

      const outcome = await scanMountedRoot({
        root,
        stateDir: this.stateDir,
        allowedMountBases: this.allowedMountBases,
        existingByRelPath: existingMap,
        semaphore,
        maxFileBytes: this.maxUploadBytes,
        chunkChars: this.chunkChars,
        overlapChars: this.overlapChars,
        maxParsedTextBytes: this.maxParsedTextBytes,
      });
      outcomes.push(outcome);
    }

    // Re-prepare any dirty uploaded files off SQLite write lock.
    const dirtyUploads = opts?.rootId
      ? []
      : (this.db
          .prepare(
            "SELECT file_id, rel_path, abs_path, filename, media_type, stores_json, agents_json FROM library_files WHERE origin = 'upload' AND dirty = 1",
          )
          .all() as Array<{
          file_id: string;
          rel_path: string;
          abs_path: string;
          filename: string;
          media_type: string;
          stores_json: string;
          agents_json: string;
        }>);

    const preparedDirtyUploads: PreparedLibraryDocument[] = [];
    const missingDirtyUploadIds: string[] = [];
    for (const u of dirtyUploads) {
      try {
        const real = await assertPathInsideRoot(this.uploadsDir, u.abs_path);
        const buf = readFileSync(real);
        const st = lstatSync(real);
        preparedDirtyUploads.push(
          await prepareLibraryDocument({
            fileId: u.file_id,
            origin: "upload",
            rootId: "",
            relPath: u.rel_path,
            absPath: real,
            filename: u.filename,
            mediaType: u.media_type,
            buffer: buf,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
            stores: parseJsonStringArray(u.stores_json),
            agents: parseJsonStringArray(u.agents_json),
            chunkChars: this.chunkChars,
            overlapChars: this.overlapChars,
            maxParsedTextBytes: this.maxParsedTextBytes,
          }),
        );
      } catch {
        missingDirtyUploadIds.push(u.file_id);
      }
    }

    let indexedFiles = 0;
    let removedFiles = 0;
    const nowIso = new Date().toISOString();

    runImmediateTx(this.db, () => {
      for (const outcome of outcomes) {
        if (!outcome.reachable) {
          this.db
            .prepare(
              "UPDATE library_mounted_roots SET reachable = 0, error = ?, last_scan_at = ? WHERE root_id = ?",
            )
            .run(outcome.error ?? "Mount root unreachable", nowIso, outcome.rootId);
          continue;
        }

        this.db
          .prepare(
            "UPDATE library_mounted_roots SET real_path = ?, reachable = 1, error = NULL, last_scan_at = ? WHERE root_id = ?",
          )
          .run(outcome.rootRealPath!, nowIso, outcome.rootId);

        const currentFiles = this.db
          .prepare(
            "SELECT file_id, rel_path FROM library_files WHERE origin = 'mounted' AND root_id = ?",
          )
          .all(outcome.rootId) as Array<{ file_id: string; rel_path: string }>;

        for (const existing of currentFiles) {
          if (!outcome.seenRelPaths.has(existing.rel_path)) {
            this.deleteFileChunksAndIndex(existing.file_id);
            removedFiles += 1;
          }
        }

        const updateMeta = this.db.prepare(
          "UPDATE library_files SET size_bytes = ?, mtime_ms = ?, dirty = 0 WHERE file_id = ?",
        );
        for (const meta of outcome.metadataOnlyUpdates) {
          updateMeta.run(meta.sizeBytes, meta.mtimeMs, meta.fileId);
        }

        for (const doc of outcome.prepared) {
          this.persistPreparedDocument(doc);
          indexedFiles += 1;
        }
      }

      for (const id of missingDirtyUploadIds) {
        this.deleteFileChunksAndIndex(id);
        removedFiles += 1;
      }
      for (const doc of preparedDirtyUploads) {
        this.persistPreparedDocument(doc);
        indexedFiles += 1;
      }

      if (indexedFiles > 0 || removedFiles > 0) {
        this.refreshTermVocabulary();
      }
    });

    await this.syncLiveWatchRoots();
    if (indexedFiles > 0 || removedFiles > 0) {
      this.emitChanged("rescan", { indexedFiles, removedFiles });
    }
    return { scannedRoots: outcomes.length, indexedFiles, removedFiles };
  }

  /** Receive a sequential `<= 48 KiB` Base64 upload chunk and index atomically upon `final=true`. */
  async uploadChunk(input: LibraryUploadChunkInput): Promise<LibraryUploadResult> {
    assertCanReadLibrary(input.canReadLibrary);
    const cleanFilename = sanitizeUploadFilename(input.filename);
    const bytes = Buffer.from(input.data, "base64");
    if (bytes.length > UPLOAD_CHUNK_BYTES || (!bytes.length && !input.final)) {
      throw new Error("Library upload chunk must be <= 48 KiB (or empty only when final=true).");
    }

    const mediaType = input.mediaType || inferMediaType(cleanFilename);
    const storesJson = JSON.stringify(input.stores ?? []);
    const agentsJson = JSON.stringify(input.agents ?? []);
    const chunkHash = createHash("sha256").update(bytes).digest("hex");
    const nowMs = Date.now();

    const session = runImmediateTx(this.db, () => {
      let existing = this.db
        .prepare(
          `SELECT filename, media_type, stores_json, agents_json, received_bytes, receipt_json
           FROM library_upload_sessions WHERE request_id = ?`,
        )
        .get(input.requestId) as
        | {
            filename: string;
            media_type: string;
            stores_json: string;
            agents_json: string;
            received_bytes: number;
            receipt_json: string | null;
          }
        | undefined;

      if (!existing) {
        if (input.offset !== 0) {
          throw new Error("Library upload must start at byte offset 0.");
        }
        this.db
          .prepare(
            `INSERT INTO library_upload_sessions (
              request_id, filename, media_type, stores_json, agents_json, received_bytes, updated_ms
            ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
          )
          .run(input.requestId, cleanFilename, mediaType, storesJson, agentsJson, nowMs);
        existing = {
          filename: cleanFilename,
          media_type: mediaType,
          stores_json: storesJson,
          agents_json: agentsJson,
          received_bytes: 0,
          receipt_json: null,
        };
      } else if (
        existing.filename !== cleanFilename ||
        existing.stores_json !== storesJson ||
        existing.agents_json !== agentsJson
      ) {
        throw new Error("Library upload requestId already belongs to different metadata.");
      }

      const existingChunk = this.db
        .prepare("SELECT hash, size, final FROM library_upload_chunks WHERE request_id = ? AND offset = ?")
        .get(input.requestId, input.offset) as
        | { hash: string; size: number; final: number }
        | undefined;

      if (existingChunk) {
        if (
          existingChunk.hash !== chunkHash ||
          existingChunk.size !== bytes.length ||
          existingChunk.final !== Number(input.final)
        ) {
          throw new Error("Library upload chunk replay differs from original chunk.");
        }
      } else {
        if (existing.receipt_json || input.offset !== existing.received_bytes) {
          throw new Error(
            `Library upload offset mismatch: expected ${existing.received_bytes}, got ${input.offset}.`,
          );
        }
        if (existing.received_bytes + bytes.length > this.maxUploadBytes) {
          throw new Error(`Library upload exceeds maxUploadBytes (${this.maxUploadBytes} bytes).`);
        }
        this.db
          .prepare(
            "INSERT INTO library_upload_chunks (request_id, offset, hash, size, final, data) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(input.requestId, input.offset, chunkHash, bytes.length, Number(input.final), bytes);
        existing.received_bytes = input.offset + bytes.length;
        this.db
          .prepare(
            "UPDATE library_upload_sessions SET received_bytes = ?, updated_ms = ? WHERE request_id = ?",
          )
          .run(existing.received_bytes, nowMs, input.requestId);
      }

      return existing;
    });

    if (session.receipt_json) {
      return JSON.parse(session.receipt_json) as LibraryUploadResult;
    }

    if (!input.final) {
      return {
        requestId: input.requestId,
        state: "uploading",
        receivedBytes: session.received_bytes,
      };
    }

    const chunkRows = this.db
      .prepare("SELECT data FROM library_upload_chunks WHERE request_id = ? ORDER BY offset ASC")
      .all(input.requestId) as Array<{ data: Uint8Array }>;
    const fullBuffer = Buffer.concat(chunkRows.map((row) => Buffer.from(row.data)));
    const fileId = `lib-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const fileDir = path.join(this.uploadsDir, fileId);
    mkdirSync(fileDir, { recursive: true });
    const targetAbs = path.join(fileDir, cleanFilename);
    const stageAbs = path.join(fileDir, `.stage-${randomUUID().slice(0, 8)}`);

    const fd = openSync(
      stageAbs,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | O_NOFOLLOW_SAFE,
      0o600,
    );
    try {
      writeFileSync(fd, fullBuffer);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(stageAbs, targetAbs);
    unlinkSync(stageAbs);

    const st = lstatSync(targetAbs);
    const relPath = `uploads/${fileId}/${cleanFilename}`;
    const prepared = await prepareLibraryDocument({
      fileId,
      origin: "upload",
      rootId: "",
      relPath,
      absPath: targetAbs,
      filename: cleanFilename,
      mediaType,
      buffer: fullBuffer,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
      stores: input.stores ?? [],
      agents: input.agents ?? [],
      chunkChars: this.chunkChars,
      overlapChars: this.overlapChars,
      maxParsedTextBytes: this.maxParsedTextBytes,
    });

    const uploadedAt = new Date().toISOString();
    const summary: LibraryFileSummary = {
      fileId,
      origin: "upload",
      rootId: "",
      path: relPath,
      relPath,
      absPath: targetAbs,
      filename: cleanFilename,
      mediaType,
      format: prepared.format,
      sizeBytes: prepared.sizeBytes,
      mtimeMs: prepared.mtimeMs,
      sha256: prepared.sha256,
      stores: prepared.stores,
      agents: prepared.agents,
      parseStatus: prepared.parsed.parseStatus,
      ...(prepared.parsed.pageCount !== undefined ? { pageCount: prepared.parsed.pageCount } : {}),
      ...(prepared.parsed.issue !== undefined ? { issue: prepared.parsed.issue } : {}),
      dirty: false,
      firstChunkId: prepared.chunks.length > 0 ? `${fileId}::0` : null,
      recentAt: uploadedAt,
      ...(input.uploadedBy ? { uploadedBy: input.uploadedBy } : {}),
      uploadedAt,
      indexedAt: uploadedAt,
    };

    const receipt: LibraryUploadResult = {
      requestId: input.requestId,
      state: "completed",
      receivedBytes: fullBuffer.length,
      file: summary,
    };

    runImmediateTx(this.db, () => {
      this.persistPreparedDocument(prepared, {
        uploadedBy: input.uploadedBy,
        uploadedAt,
      });
      this.refreshTermVocabulary();
      this.db
        .prepare("DELETE FROM library_upload_chunks WHERE request_id = ?")
        .run(input.requestId);
      this.db
        .prepare(
          "UPDATE library_upload_sessions SET completed_file_id = ?, receipt_json = ?, updated_ms = ? WHERE request_id = ?",
        )
        .run(fileId, JSON.stringify(receipt), Date.now(), input.requestId);
    });

    this.emitChanged("upload", { fileId, filename: cleanFilename });
    return receipt;
  }

  /** Convenience helper streaming an in-memory `Buffer` through 48 KiB `uploadChunk`. */
  async uploadBuffer(input: {
    filename: string;
    buffer: Buffer;
    mediaType?: string;
    stores?: string[];
    agents?: string[];
    uploadedBy?: string;
    requestId?: string;
    canReadLibrary?: boolean;
  }): Promise<LibraryFileSummary> {
    assertCanReadLibrary(input.canReadLibrary);
    const requestId = input.requestId ?? randomUUID();
    const total = input.buffer.length;
    let offset = 0;

    if (total === 0) {
      const done = await this.uploadChunk({
        requestId,
        filename: input.filename,
        mediaType: input.mediaType,
        offset: 0,
        data: "",
        final: true,
        stores: input.stores,
        agents: input.agents,
        uploadedBy: input.uploadedBy,
        canReadLibrary: input.canReadLibrary,
      });
      return done.file!;
    }

    while (offset < total) {
      const end = Math.min(total, offset + UPLOAD_CHUNK_BYTES);
      const slice = input.buffer.subarray(offset, end);
      const isFinal = end >= total;
      const res = await this.uploadChunk({
        requestId,
        filename: input.filename,
        mediaType: input.mediaType,
        offset,
        data: slice.toString("base64"),
        final: isFinal,
        stores: input.stores,
        agents: input.agents,
        uploadedBy: input.uploadedBy,
        canReadLibrary: input.canReadLibrary,
      });
      if (isFinal) {
        return res.file!;
      }
      offset = end;
    }

    throw new Error("Unexpected end of uploadBuffer loop.");
  }

  /** Safely stream a host workspace file into the shared Library upload pool via 48 KiB chunks. */
  async attachWorkspaceFile(input: LibraryAttachWorkspaceInput): Promise<LibraryFileSummary> {
    assertCanReadLibrary(input.canReadLibrary);
    if (input.sandboxed) {
      throw new AccessDeniedError(
        "Sandboxed callers must use chunked upload instead of host filesystem paths.",
      );
    }

    // Use the async realpath resolver so the workspace root shares the exact
    // canonical form returned by assertPathInsideRoot (UTF-8 long names on Windows,
    // not the 8.3 short form that realpathSync can yield).
    const workspaceReal = await realpath(input.workspaceDir);
    const resolvedTarget = path.resolve(workspaceReal, input.filePath);
    const relLex = path.relative(workspaceReal, resolvedTarget).replace(/\\/g, "/");
    if (!relLex || relLex.startsWith("..") || path.isAbsolute(relLex)) {
      throw new Error(`Source file escapes authorized workspace: "${input.filePath}"`);
    }

    const preStat = await lstat(resolvedTarget);
    if (!preStat.isFile() || preStat.isSymbolicLink() || preStat.nlink !== 1) {
      throw new Error(`Refusing symlink or hardlinked source file: "${input.filePath}"`);
    }
    if (isSecretOrIgnoredPath(relLex)) {
      throw new AccessDeniedError(`Refusing secret or ignored workspace file: "${relLex}"`);
    }

    const realTarget = await assertPathInsideRoot(workspaceReal, resolvedTarget);
    const relReal = path.relative(workspaceReal, realTarget).replace(/\\/g, "/");
    if (isSecretOrIgnoredPath(relReal)) {
      throw new AccessDeniedError(`Refusing secret or ignored workspace file: "${relReal}"`);
    }
    if (preStat.size > this.maxUploadBytes) {
      throw new Error(`Workspace file exceeds maxUploadBytes (${this.maxUploadBytes} bytes).`);
    }

    const requestId = input.requestId ?? randomUUID();
    const filename = input.filename ?? path.basename(resolvedTarget);
    const handle = await open(resolvedTarget, fsConstants.O_RDONLY | O_NOFOLLOW_SAFE);
    let uploadedAnyChunk = false;

    try {
      const openedBefore = await handle.stat();
      if (
        !openedBefore.isFile() ||
        openedBefore.nlink !== 1 ||
        openedBefore.dev !== preStat.dev ||
        openedBefore.ino !== preStat.ino
      ) {
        throw new Error(`Unsafe or concurrently replaced source file: "${input.filePath}"`);
      }

      const hasher = createHash("sha256");
      let offset = 0;
      while (offset < openedBefore.size) {
        const chunkLen = Math.min(UPLOAD_CHUNK_BYTES, openedBefore.size - offset);
        const chunkBuf = Buffer.allocUnsafe(chunkLen);
        let filled = 0;
        while (filled < chunkLen) {
          const { bytesRead } = await handle.read(chunkBuf, filled, chunkLen - filled, offset + filled);
          if (!bytesRead) {
            throw new Error("Source file modified concurrently during attachWorkspaceFile.");
          }
          filled += bytesRead;
        }
        hasher.update(chunkBuf);
        uploadedAnyChunk = true;
        await this.uploadChunk({
          requestId,
          filename,
          mediaType: input.mediaType,
          offset,
          data: chunkBuf.toString("base64"),
          final: false,
          stores: input.stores,
          agents: input.agents,
          uploadedBy: input.uploadedBy,
          canReadLibrary: input.canReadLibrary,
        });
        offset += chunkLen;
      }

      const after = await handle.stat();
      if (
        after.size !== openedBefore.size ||
        after.mtimeMs !== openedBefore.mtimeMs ||
        after.ctimeMs !== openedBefore.ctimeMs
      ) {
        throw new Error("Source file modified concurrently during attachWorkspaceFile.");
      }

      const actualHash = hasher.digest("hex");
      if (input.sha256 && actualHash !== input.sha256.trim().toLowerCase()) {
        throw new Error("Workspace file SHA-256 mismatch.");
      }

      const done = await this.uploadChunk({
        requestId,
        filename,
        mediaType: input.mediaType,
        offset,
        data: "",
        final: true,
        stores: input.stores,
        agents: input.agents,
        uploadedBy: input.uploadedBy,
        canReadLibrary: input.canReadLibrary,
      });
      return done.file!;
    } catch (err) {
      if (uploadedAnyChunk) {
        runImmediateTx(this.db, () => {
          this.db.prepare("DELETE FROM library_upload_chunks WHERE request_id = ?").run(requestId);
          this.db
            .prepare(
              "DELETE FROM library_upload_sessions WHERE request_id = ? AND completed_file_id IS NULL",
            )
            .run(requestId);
        });
      }
      throw err;
    } finally {
      await handle.close();
    }
  }

  /** Physically delete an uploaded file and clean its derived Library index (never mutating Vault records). */
  async deleteUpload(fileId: string, opts?: { canReadLibrary?: boolean }): Promise<{ deleted: boolean }> {
    assertCanReadLibrary(opts?.canReadLibrary);
    const row = this.db
      .prepare("SELECT file_id, abs_path FROM library_files WHERE file_id = ? AND origin = 'upload'")
      .get(fileId) as { file_id: string; abs_path: string } | undefined;

    if (!row) {
      return { deleted: false };
    }

    const uploadDir = path.join(this.uploadsDir, fileId);
    if (existsSync(uploadDir)) {
      rmSync(uploadDir, { recursive: true, force: true });
    }

    runImmediateTx(this.db, () => {
      this.deleteFileChunksAndIndex(fileId);
      this.refreshTermVocabulary();
    });

    this.emitChanged("deleteUpload", { fileId });
    return { deleted: true };
  }

  /** List Library files visible to the caller's `storeKey`/`agentId`. */
  listFiles(filter?: {
    storeKey?: string;
    agentId?: string;
    origin?: "upload" | "mounted";
    parseStatus?: string;
    rootId?: string;
    canReadLibrary?: boolean;
  }): LibraryFileSummary[] {
    assertCanReadLibrary(filter?.canReadLibrary);
    const rows = this.db
      .prepare(
        `SELECT f.* FROM library_files f
         ORDER BY f.origin ASC, f.rel_path ASC, f.file_id ASC`,
      )
      .all() as LibraryFileDbRow[];

    const out: LibraryFileSummary[] = [];
    for (const r of rows) {
      if (filter?.origin && r.origin !== filter.origin) continue;
      if (filter?.parseStatus && r.parse_status !== filter.parseStatus) continue;
      if (filter?.rootId && r.root_id !== filter.rootId) continue;
      const stores = parseJsonStringArray(r.stores_json);
      const agents = parseJsonStringArray(r.agents_json);
      if (!isFileVisibleToCaller(stores, agents, filter?.storeKey, filter?.agentId)) {
        continue;
      }
      out.push(toLibraryFileSummary(r));
    }
    return out;
  }

  /**
   * SQL-level paginated listing with ACL filtering, deterministic ordering, and optional
   * `recent` keyset continuation. `total` is the exact ACL-filtered count.
   */
  listFilesPage(filter?: LibraryFilesPageFilter): LibraryFilesPageResult {
    assertCanReadLibrary(filter?.canReadLibrary);
    const orderBy = filter?.orderBy ?? "path";
    // Display callers clamp to FEATURE_BUDGET.maxVisualRows themselves. The storage layer must
    // accept a larger internal fetch (recent keyset `take = limit + 1`, and dual-source offset
    // jumps up to ~N), capped only by a safety bound so nothing is silently truncated.
    const limit = Math.max(1, Math.min(MAX_PAGE_FETCH_LIMIT, Math.floor(filter?.limit ?? 50)));
    const offset = Math.max(0, Math.floor(filter?.offset ?? 0));
    const includeTotal = filter?.includeTotal !== false;

    const where: string[] = [];
    const whereParams: Array<string | number> = [];
    if (filter?.origin) {
      where.push("f.origin = ?");
      whereParams.push(filter.origin);
    }
    if (filter?.parseStatus) {
      where.push("f.parse_status = ?");
      whereParams.push(filter.parseStatus);
    }
    if (filter?.rootId) {
      where.push("f.root_id = ?");
      whereParams.push(filter.rootId);
    }
    if (filter?.storeKey) {
      // `stores_json = '[]'` first so empty-ACL rows short-circuit before any JSON function runs.
      where.push(
        `(CASE
           WHEN f.stores_json = '[]' THEN 1
           WHEN NOT json_valid(f.stores_json) THEN 1
           WHEN json_type(f.stores_json) != 'array' THEN 1
           WHEN json_array_length(f.stores_json) = 0 THEN 1
           ELSE EXISTS (SELECT 1 FROM json_each(f.stores_json) je WHERE je.type = 'text' AND je.value = ?)
         END) = 1`,
      );
      whereParams.push(filter.storeKey);
    }
    if (filter?.agentId) {
      where.push(
        `(CASE
           WHEN f.agents_json = '[]' THEN 1
           WHEN NOT json_valid(f.agents_json) THEN 1
           WHEN json_type(f.agents_json) != 'array' THEN 1
           WHEN json_array_length(f.agents_json) = 0 THEN 1
           ELSE EXISTS (SELECT 1 FROM json_each(f.agents_json) je WHERE je.type = 'text' AND je.value = ?)
         END) = 1`,
      );
      whereParams.push(filter.agentId);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    const total = includeTotal
      ? (
          this.db
            .prepare(`SELECT COUNT(*) AS total FROM library_files f ${whereSql}`)
            .get(...whereParams) as { total: number }
        ).total
      : 0;

    let rows: LibraryFileDbRow[];
    if (orderBy === "recent") {
      rows = this.fetchRecentPage(whereSql, whereParams, filter, limit, offset);
    } else {
      rows = this.db
        .prepare(
          `SELECT f.* FROM library_files f
           ${whereSql}
           ORDER BY f.origin ASC, f.rel_path ASC, f.file_id ASC
           LIMIT ? OFFSET ?`,
        )
        .all(...whereParams, limit, offset) as LibraryFileDbRow[];
    }

    return { files: rows.map(toLibraryFileSummary), total };
  }

  private fetchRecentPage(
    whereSql: string,
    whereParams: Array<string | number>,
    filter: LibraryFilesPageFilter | undefined,
    limit: number,
    offset: number,
  ): LibraryFileDbRow[] {
    const beforeAt = filter?.beforeAt;
    if (beforeAt === undefined) {
      return this.db
        .prepare(
          `SELECT f.* FROM library_files f
           ${whereSql}
           ORDER BY f.recent_at DESC, f.file_id ASC
           LIMIT ? OFFSET ?`,
        )
        .all(...whereParams, limit, offset) as LibraryFileDbRow[];
    }

    const rows: LibraryFileDbRow[] = [];
    const beforeId = filter?.beforeId;
    if (beforeId) {
      const comparator = filter?.beforeIdInclusive ? ">=" : ">";
      const sameAt = this.db
        .prepare(
          `SELECT f.* FROM library_files f
           ${whereSql}${whereSql ? " AND" : " WHERE"} f.recent_at = ? AND f.file_id ${comparator} ?
           ORDER BY f.file_id ASC
           LIMIT ?`,
        )
        .all(...whereParams, beforeAt, beforeId, limit) as LibraryFileDbRow[];
      rows.push(...sameAt);
    }
    if (rows.length < limit) {
      const remaining = limit - rows.length;
      const older = this.db
        .prepare(
          `SELECT f.* FROM library_files f
           ${whereSql}${whereSql ? " AND" : " WHERE"} f.recent_at < ?
           ORDER BY f.recent_at DESC, f.file_id ASC
           LIMIT ?`,
        )
        .all(...whereParams, beforeAt, remaining) as LibraryFileDbRow[];
      rows.push(...older);
    }
    return rows;
  }

  private getRootRealPath(rootId: string): string | undefined {
    const row = this.db
      .prepare("SELECT real_path, path FROM library_mounted_roots WHERE root_id = ?")
      .get(rootId) as { real_path: string; path: string } | undefined;
    return row?.real_path ?? row?.path;
  }

  private async verifyAndReadDiskFile(file: LibraryFileDbRow): Promise<{
    buffer: Buffer;
    sha256: string;
  } | null> {
    try {
      if (file.origin === "upload") {
        await assertPathInsideRoot(this.uploadsDir, file.abs_path);
      } else {
        const rootPath = this.getRootRealPath(file.root_id);
        if (!rootPath) {
          return null;
        }
        await assertPathInsideRoot(rootPath, file.abs_path);
        if (isSecretOrIgnoredPath(file.rel_path)) {
          return null;
        }
      }
      const st = await lstat(file.abs_path);
      if (!st.isFile() || st.isSymbolicLink() || st.size > this.maxUploadBytes) {
        return null;
      }
      const handle = await open(file.abs_path, fsConstants.O_RDONLY | O_NOFOLLOW_SAFE);
      try {
        const opened = await handle.stat();
        const buf = Buffer.alloc(opened.size);
        let pos = 0;
        while (pos < buf.length) {
          const { bytesRead } = await handle.read(buf, pos, buf.length - pos, pos);
          if (!bytesRead) break;
          pos += bytesRead;
        }
        const finalBuf = pos === buf.length ? buf : buf.subarray(0, pos);
        return {
          buffer: finalBuf,
          sha256: createHash("sha256").update(finalBuf).digest("hex"),
        };
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  private markFileDirty(fileId: string): void {
    this.db.prepare("UPDATE library_files SET dirty = 1 WHERE file_id = ?").run(fileId);
  }

  private async extractNormalizedTextForVerifiedFile(
    file: LibraryFileDbRow,
    buffer: Buffer,
    sha256: string,
  ): Promise<string | null> {
    if (isBinaryExtractedFormat(file.format)) {
      const snap = this.db
        .prepare(
          "SELECT normalized_text_zlib FROM library_extracted_texts WHERE file_id = ? AND source_hash = ?",
        )
        .get(file.file_id, sha256) as { normalized_text_zlib: Uint8Array } | undefined;
      if (snap) {
        return inflateSync(Buffer.from(snap.normalized_text_zlib)).toString("utf8");
      }
    }
    const parsed = await parseLibraryDocument(buffer, file.filename, {
      maxParsedTextBytes: this.maxParsedTextBytes,
    });
    return parsed.parseStatus === "ready" ? parsed.normalizedText : null;
  }

  /**
   * Hydrate Library chunks after verifying current disk SHA-256 and ACL visibility.
   * Stale externally-modified files are skipped cleanly and marked `dirty = 1` for re-indexing.
   */
  async hydrateChunks(
    items: ReadonlyArray<{ chunkId: string; expectedHash?: string }>,
    opts?: { storeKey?: string; agentId?: string; canReadLibrary?: boolean },
  ): Promise<HydratedLibraryChunk[]> {
    assertCanReadLibrary(opts?.canReadLibrary);
    if (items.length === 0) {
      return [];
    }

    const selectChunk = this.db.prepare(
      `SELECT c.chunk_id, c.source_id, c.title, c.heading, c.start_line, c.end_line,
              c.start_byte, c.end_byte, c.page, c.sheet, c.source_hash
       FROM library_chunks c WHERE c.chunk_id = ?`,
    );
    const selectFile = this.db.prepare("SELECT * FROM library_files WHERE file_id = ?");

    const fileTextCache = new Map<string, { file: LibraryFileDbRow; buf: Buffer | null }>();
    const out: HydratedLibraryChunk[] = [];

    for (const item of items) {
      const chunk = selectChunk.get(item.chunkId) as
        | {
            chunk_id: string;
            source_id: string;
            title: string;
            heading: string;
            start_line: number;
            end_line: number;
            start_byte: number;
            end_byte: number;
            page: number | null;
            sheet: string | null;
            source_hash: string;
          }
        | undefined;
      if (!chunk) {
        continue;
      }

      const file = selectFile.get(chunk.source_id) as LibraryFileDbRow | undefined;
      if (!file) {
        continue;
      }

      const stores = parseJsonStringArray(file.stores_json);
      const agents = parseJsonStringArray(file.agents_json);
      if (!isFileVisibleToCaller(stores, agents, opts?.storeKey, opts?.agentId)) {
        continue;
      }

      const expectedHash = item.expectedHash ?? chunk.source_hash;
      const cacheKey = `${file.file_id}|${expectedHash}`;
      let cached = fileTextCache.get(cacheKey);
      if (!cached) {
        const disk = await this.verifyAndReadDiskFile(file);
        if (!disk || disk.sha256 !== expectedHash || disk.sha256 !== file.sha256) {
          this.markFileDirty(file.file_id);
          fileTextCache.set(cacheKey, { file, buf: null });
          continue;
        }
        const normText = await this.extractNormalizedTextForVerifiedFile(
          file,
          disk.buffer,
          disk.sha256,
        );
        if (normText === null) {
          this.markFileDirty(file.file_id);
          fileTextCache.set(cacheKey, { file, buf: null });
          continue;
        }
        cached = { file, buf: Buffer.from(normText, "utf8") };
        fileTextCache.set(cacheKey, cached);
      }

      if (!cached.buf) {
        continue;
      }

      const safeStart = Math.max(0, Math.min(chunk.start_byte, cached.buf.length));
      const safeEnd = Math.max(safeStart, Math.min(chunk.end_byte, cached.buf.length));
      const text = cached.buf.subarray(safeStart, safeEnd).toString("utf8");

      out.push({
        chunkId: chunk.chunk_id,
        sourceKind: "library",
        sourceId: file.file_id,
        title: chunk.title,
        filename: file.filename,
        path: file.rel_path,
        heading: chunk.heading,
        startLine: chunk.start_line,
        endLine: chunk.end_line,
        startByte: chunk.start_byte,
        endByte: chunk.end_byte,
        ...(chunk.page !== null ? { page: chunk.page } : {}),
        ...(chunk.sheet !== null ? { sheet: chunk.sheet } : {}),
        sha256: expectedHash,
        text,
      });
    }

    return out;
  }

  /** Safely read a line/page window of a Library file while verifying ACL and SHA-256 parity. */
  async readFileWindow(input: {
    fileId: string;
    startLine?: number;
    endLine?: number;
    page?: number;
    maxChars?: number;
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): Promise<{
    fileId: string;
    filename: string;
    path: string;
    sha256: string;
    stale: boolean;
    startLine: number;
    endLine: number;
    totalLines: number;
    text: string;
  }> {
    assertCanReadLibrary(input.canReadLibrary);
    const file = this.db
      .prepare("SELECT * FROM library_files WHERE file_id = ?")
      .get(input.fileId) as LibraryFileDbRow | undefined;
    if (!file) {
      throw new Error(`Library file not found: "${input.fileId}"`);
    }

    const stores = parseJsonStringArray(file.stores_json);
    const agents = parseJsonStringArray(file.agents_json);
    if (!isFileVisibleToCaller(stores, agents, input.storeKey, input.agentId)) {
      throw new AccessDeniedError(`Library file "${input.fileId}" is not visible to caller.`);
    }

    const disk = await this.verifyAndReadDiskFile(file);
    if (!disk) {
      throw new Error(`Library file "${file.filename}" is unreachable or unsafe on disk.`);
    }
    const stale = disk.sha256 !== file.sha256;
    if (stale) {
      this.markFileDirty(file.file_id);
    }

    const normText = await this.extractNormalizedTextForVerifiedFile(file, disk.buffer, disk.sha256);
    if (normText === null) {
      throw new Error(`Library file "${file.filename}" has no extractable text.`);
    }

    const lines = normText.split("\n");
    let startLine = Math.max(1, Math.floor(input.startLine ?? 1));
    let endLine = Math.min(lines.length, Math.max(startLine, Math.floor(input.endLine ?? startLine + 99)));

    if (input.page !== undefined) {
      const markerIdx = lines.findIndex((l) => l.trim() === `[Page ${input.page}]`);
      if (markerIdx >= 0) {
        startLine = markerIdx + 1;
        const nextMarker = lines.findIndex(
          (l, idx) => idx > markerIdx && /^\[Page \d+\]$/.test(l.trim()),
        );
        endLine = nextMarker >= 0 ? nextMarker : lines.length;
      }
    }

    endLine = Math.min(endLine, startLine + 199);
    const slice = lines.slice(startLine - 1, endLine).join("\n");
    const maxChars = input.maxChars ?? 16_000;
    const text = truncateUtf16Safe(slice, maxChars);

    return {
      fileId: file.file_id,
      filename: file.filename,
      path: file.rel_path,
      sha256: disk.sha256,
      stale,
      startLine,
      endLine,
      totalLines: lines.length,
      text,
    };
  }

  /** Search shared Library Contentless FTS5 enforcing store/agent ACLs and SHA-256 hydration. */
  async searchFts(input: {
    query: string;
    storeKey?: string;
    agentId?: string;
    mode?: FtsMatchMode;
    limit?: number;
    offset?: number;
    updatedAfterMs?: number;
    updatedBeforeMs?: number;
    canReadLibrary?: boolean;
  }): Promise<HydratedLibraryChunk[]> {
    assertCanReadLibrary(input.canReadLibrary);

    const allFiles = this.db
      .prepare("SELECT * FROM library_files WHERE parse_status = 'ready'")
      .all() as LibraryFileDbRow[];

    const authorizedFileIds = new Set<string>();
    let subsetFiltered =
      input.updatedAfterMs !== undefined || input.updatedBeforeMs !== undefined;

    for (const f of allFiles) {
      const visible = isFileVisibleToCaller(
        parseJsonStringArray(f.stores_json),
        parseJsonStringArray(f.agents_json),
        input.storeKey,
        input.agentId,
      );
      if (!visible) {
        subsetFiltered = true;
        continue;
      }
      if (input.updatedAfterMs !== undefined && f.updated_ms < input.updatedAfterMs) {
        continue;
      }
      if (input.updatedBeforeMs !== undefined && f.updated_ms > input.updatedBeforeMs) {
        continue;
      }
      authorizedFileIds.add(f.file_id);
    }

    if (authorizedFileIds.size === 0) {
      return [];
    }

    const limit = Math.max(1, Math.floor(input.limit ?? 20));
    const offset = Math.max(0, Math.floor(input.offset ?? 0));

    if (!subsetFiltered) {
      const batchSize = Math.max(limit * 2, 32);
      const collected: HydratedLibraryChunk[] = [];
      let batchOffset = 0;

      while (collected.length < offset + limit) {
        const bm25Hits = await searchFtsBm25(this.db, {
          ftsTable: "chunk_fts_library",
          chunksTable: "library_chunks",
          termDfTable: "library_term_df",
          query: input.query,
          mode: input.mode,
          limit: batchSize,
          offset: batchOffset,
          groupBySourceId: false,
        });
        if (bm25Hits.length === 0) {
          break;
        }
        const hydrated = await this.hydrateChunks(
          bm25Hits.map((h) => ({ chunkId: h.chunkId, expectedHash: h.sourceHash })),
          {
            storeKey: input.storeKey,
            agentId: input.agentId,
            canReadLibrary: input.canReadLibrary,
          },
        );
        const hydratedMap = new Map(hydrated.map((h) => [h.chunkId, h]));
        for (const hit of bm25Hits) {
          const item = hydratedMap.get(hit.chunkId);
          if (item) {
            collected.push({ ...item, score: hit.score, bm25: hit.bm25 });
            if (collected.length >= offset + limit) {
              break;
            }
          }
        }
        if (bm25Hits.length < batchSize) {
          break;
        }
        batchOffset += batchSize;
      }

      return collected.slice(offset, offset + limit);
    }

    const allChunks = this.db
      .prepare(
        `SELECT rowid, chunk_id, source_kind, source_id, title, aliases, heading,
                start_line, end_line, spans_json, source_hash, updated_ms
         FROM library_chunks`,
      )
      .all() as Array<{
      rowid: number;
      chunk_id: string;
      source_kind: "library";
      source_id: string;
      title: string;
      aliases: string;
      heading: string;
      start_line: number;
      end_line: number;
      spans_json: string;
      source_hash: string;
      updated_ms: number;
    }>;

    const allowedChunks = allChunks.filter((c) => authorizedFileIds.has(c.source_id));
    const hydrated = await this.hydrateChunks(
      allowedChunks.map((c) => ({ chunkId: c.chunk_id, expectedHash: c.source_hash })),
      {
        storeKey: input.storeKey,
        agentId: input.agentId,
        canReadLibrary: input.canReadLibrary,
      },
    );
    const hydratedMap = new Map(hydrated.map((h) => [h.chunkId, h]));

    const tempRows = [];
    for (const c of allowedChunks) {
      const h = hydratedMap.get(c.chunk_id);
      if (!h) {
        continue;
      }
      tempRows.push({
        rowid: c.rowid,
        chunkId: c.chunk_id,
        sourceKind: "library" as const,
        sourceId: c.source_id,
        title: c.title,
        aliases: c.aliases,
        heading: c.heading,
        startLine: c.start_line,
        endLine: c.end_line,
        spansJson: c.spans_json,
        sourceHash: c.source_hash,
        updatedMs: c.updated_ms,
        titleTok: await tokenizeForIndex(c.title),
        aliasesTok: await tokenizeForIndex(c.aliases),
        headingTok: await tokenizeForIndex(c.heading),
        bodyTok: await tokenizeForIndex(h.text),
      });
    }

    const res = await queryFilteredTempFtsBm25(this.db, {
      rows: tempRows,
      query: input.query,
      mode: input.mode,
      limit,
      offset,
    });

    const results: HydratedLibraryChunk[] = [];
    for (const hit of res.hits) {
      const item = hydratedMap.get(hit.chunkId);
      if (item) {
        results.push({ ...item, score: hit.score, bm25: hit.bm25 });
      }
    }
    return results;
  }

  /**
   * Return `library_retrieval_vocabulary` entries and DF counts.
   *
   * When a caller identity is supplied the result is ACL-scoped: terms and DF
   * counts are computed from chunks of visible files only, so vocabulary from
   * restricted uploads cannot reach query repair or retrieval traces.
   */
  getVocabulary(opts?: {
    prefix?: string;
    folded?: string;
    limit?: number;
    canReadLibrary?: boolean;
    storeKey?: string;
    agentId?: string;
  }): Array<{ term: string; foldedTerm: string; df: number }> {
    assertCanReadLibrary(opts?.canReadLibrary);
    const limit = Math.max(1, Math.min(5000, Math.floor(opts?.limit ?? 500)));

    const scoped = Boolean(opts?.storeKey || opts?.agentId);
    if (!scoped) {
      if (opts?.folded) {
        return this.db
          .prepare(
            `SELECT term, folded_term AS foldedTerm, df
             FROM library_retrieval_vocabulary
             WHERE folded_term = ? ORDER BY df DESC, term ASC LIMIT ?`,
          )
          .all(opts.folded, limit) as Array<{ term: string; foldedTerm: string; df: number }>;
      }
      if (opts?.prefix) {
        const escaped = opts.prefix.replace(/[%_]/g, "");
        return this.db
          .prepare(
            `SELECT term, folded_term AS foldedTerm, df
             FROM library_retrieval_vocabulary
             WHERE term LIKE ? OR folded_term LIKE ? ORDER BY df DESC, term ASC LIMIT ?`,
          )
          .all(`${escaped}%`, `${escaped}%`, limit) as Array<{
          term: string;
          foldedTerm: string;
          df: number;
        }>;
      }
      return this.db
        .prepare(
          `SELECT term, folded_term AS foldedTerm, df
           FROM library_retrieval_vocabulary
           ORDER BY df DESC, term ASC LIMIT ?`,
        )
        .all(limit) as Array<{ term: string; foldedTerm: string; df: number }>;
    }

    const visible = this.listVisibleFileIds(opts?.storeKey, opts?.agentId);
    if (visible.length === 0) {
      return [];
    }
    const params: Array<string | number> = [JSON.stringify(visible)];
    let filter = "";
    if (opts?.folded) {
      filter = "AND t.folded_term = ?";
      params.push(opts.folded);
    } else if (opts?.prefix) {
      const escaped = opts.prefix.replace(/[%_]/g, "");
      filter = "AND (t.term LIKE ? OR t.folded_term LIKE ?)";
      params.push(`${escaped}%`, `${escaped}%`);
    }
    params.push(limit);
    return this.db
      .prepare(
        `SELECT t.term AS term, t.folded_term AS foldedTerm, SUM(t.df) AS df
         FROM library_file_terms t
         WHERE t.file_id IN (SELECT value FROM json_each(?))
           ${filter}
         GROUP BY t.term, t.folded_term
         ORDER BY df DESC, t.term ASC
         LIMIT ?`,
      )
      .all(...params) as Array<{ term: string; foldedTerm: string; df: number }>;
  }

  /** File ids of ready Library documents visible to the caller's ACL. */
  private listVisibleFileIds(storeKey?: string, agentId?: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT file_id, stores_json, agents_json FROM library_files WHERE parse_status = 'ready'",
      )
      .all() as Array<{ file_id: string; stores_json: string; agents_json: string }>;
    const ids: string[] = [];
    for (const row of rows) {
      if (
        isFileVisibleToCaller(
          parseJsonStringArray(row.stores_json),
          parseJsonStringArray(row.agents_json),
          storeKey,
          agentId,
        )
      ) {
        ids.push(row.file_id);
      }
    }
    return ids;
  }

  /**
   * Return Explore summaries visible to the caller's `storeKey`/`agentId`.
   * `ids` narrows to specific file ids; `limit` caps the ACL-filtered result.
   */
  getExploreSummaries(opts?: {
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
    ids?: string[];
    limit?: number;
  }): Array<{ fileId: string; title: string; terms: Array<{ term: string; weight: number }> }> {
    assertCanReadLibrary(opts?.canReadLibrary);
    const ids = opts?.ids?.filter((id) => typeof id === "string" && id.length > 0);
    const rows = (
      ids && ids.length > 0
        ? this.db
            .prepare(
              `SELECT e.file_id, e.title, e.summary_json, f.stores_json, f.agents_json
               FROM library_explore_summaries e
               JOIN library_files f ON f.file_id = e.file_id
               WHERE e.file_id IN (${ids.map(() => "?").join(",")})`,
            )
            .all(...ids)
        : this.db
            .prepare(
              `SELECT e.file_id, e.title, e.summary_json, f.stores_json, f.agents_json
               FROM library_explore_summaries e
               JOIN library_files f ON f.file_id = e.file_id`,
            )
            .all()
    ) as Array<{
      file_id: string;
      title: string;
      summary_json: string;
      stores_json: string;
      agents_json: string;
    }>;

    const out: Array<{
      fileId: string;
      title: string;
      terms: Array<{ term: string; weight: number }>;
    }> = [];
    for (const r of rows) {
      if (
        !isFileVisibleToCaller(
          parseJsonStringArray(r.stores_json),
          parseJsonStringArray(r.agents_json),
          opts?.storeKey,
          opts?.agentId,
        )
      ) {
        continue;
      }
      out.push({
        fileId: r.file_id,
        title: r.title,
        terms: JSON.parse(r.summary_json) as Array<{ term: string; weight: number }>,
      });
    }
    return opts?.limit !== undefined ? out.slice(0, Math.max(0, Math.floor(opts.limit))) : out;
  }

  /** Rebuild the global Library Explore projection (ACL is applied at read time). */
  reconcileExploreGraph(opts?: { canReadLibrary?: boolean }): ExploreReconcileResult {
    assertCanReadLibrary(opts?.canReadLibrary);
    return reconcileLibraryExploreGraph(this.db);
  }

  /**
   * O-10 Library layout cache. The caller supplies only ACL-visible nodes and a
   * view key that embeds its ACL hash; the hash is re-derived here so a forged
   * key can never read (or overwrite) another caller's cached coordinates.
   */
  exploreLayout(opts: LayoutCacheRequest & {
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): ExploreLayoutPayload {
    assertCanReadLibrary(opts.canReadLibrary);
    const aclHash16 = exploreAclHash16(opts.storeKey, opts.agentId);
    if (!opts.viewKey.includes(aclHash16)) {
      throw new AccessDeniedError(
        "Library layout cache key must embed the caller's ACL hash.",
      );
    }
    return resolveExploreLayout(this.db, {
      kind: "library",
      partition: null,
      request: {
        viewKey: opts.viewKey,
        graphVersion: opts.graphVersion,
        auxVersion: opts.auxVersion ?? 0,
        nodes: opts.nodes,
        edges: opts.edges,
      },
    });
  }

  /** ACL-filtered Library community layer: invisible files never contribute members or counts. */
  exploreOverview(opts?: {
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
    maxEdges?: number;
  }): LibraryExploreOverview {
    assertCanReadLibrary(opts?.canReadLibrary);
    const raw = queryLibraryExploreOverview(this.db, { limit: 200, maxEdges: opts?.maxEdges });
    const visibleMembers = this.visibleExploreMembers(opts?.storeKey, opts?.agentId);
    const byCommunity = new Map<string, { count: number; representativeId: string; degree: number }>();
    for (const member of visibleMembers) {
      const bucket = byCommunity.get(member.communityId);
      if (!bucket) {
        byCommunity.set(member.communityId, {
          count: 1,
          representativeId: member.nodeId,
          degree: member.degree,
        });
      } else {
        bucket.count += 1;
        if (
          member.degree > bucket.degree ||
          (member.degree === bucket.degree && member.nodeId < bucket.representativeId)
        ) {
          bucket.representativeId = member.nodeId;
          bucket.degree = member.degree;
        }
      }
    }
    // Re-derive every community statistic from visible members and their edges
    // only. Raw community rows aggregate invisible files, so internalEdges,
    // degree and coarse-edge terms must never be copied through.
    const memberCommunity = new Map(
      visibleMembers.map((member) => [member.nodeId, member.communityId]),
    );
    const communityMembers = new Map<string, string[]>();
    for (const member of visibleMembers) {
      const members = communityMembers.get(member.communityId) ?? [];
      members.push(member.nodeId);
      communityMembers.set(member.communityId, members);
    }
    const internal = new Map<string, number>();
    const external = new Map<string, Set<string>>();
    const visibleEdges: Array<{
      from: string;
      to: string;
      score: number;
      terms: Array<{ term: string; score: number }>;
    }> = [];
    const edgeRows = this.db
      .prepare("SELECT from_id, to_id, score, terms_json FROM library_explore_edges_v1")
      .all() as Array<{ from_id: string; to_id: string; score: number; terms_json: string }>;
    for (const row of edgeRows) {
      const fromCommunity = memberCommunity.get(row.from_id);
      const toCommunity = memberCommunity.get(row.to_id);
      if (!fromCommunity || !toCommunity) continue;
      visibleEdges.push({
        from: row.from_id,
        to: row.to_id,
        score: row.score,
        terms: parseExploreEdgeTerms(row.terms_json),
      });
      if (fromCommunity === toCommunity) {
        internal.set(fromCommunity, (internal.get(fromCommunity) ?? 0) + 1);
        continue;
      }
      const fromSet = external.get(fromCommunity) ?? new Set<string>();
      fromSet.add(toCommunity);
      external.set(fromCommunity, fromSet);
      const toSet = external.get(toCommunity) ?? new Set<string>();
      toSet.add(fromCommunity);
      external.set(toCommunity, toSet);
    }
    const communities = raw.communities
      .flatMap((community) => {
        const bucket = byCommunity.get(community.id);
        if (!bucket) return [];
        return [
          {
            ...community,
            memberCount: bucket.count,
            representativeId: bucket.representativeId,
            internalEdges: internal.get(community.id) ?? 0,
            degree: external.get(community.id)?.size ?? 0,
          },
        ];
      });

    // Re-derive labels and top terms from visible members only, so aggregate
    // terms or a representative title from an invisible file never leak.
    const visibleIds = [...memberCommunity.keys()];
    const titleById = new Map<string, string>();
    const termsByCommunity = new Map<string, Map<string, number>>();
    for (let start = 0; start < visibleIds.length; start += 400) {
      const chunk = visibleIds.slice(start, start + 400);
      const rows = this.db
        .prepare(
          `SELECT file_id, title, summary_json FROM library_explore_summaries
           WHERE file_id IN (${chunk.map(() => "?").join(",")})`,
        )
        .all(...chunk) as Array<{ file_id: string; title: string; summary_json: string }>;
      for (const row of rows) {
        titleById.set(row.file_id, row.title);
        const communityId = memberCommunity.get(row.file_id);
        if (!communityId) continue;
        const weights = termsByCommunity.get(communityId) ?? new Map<string, number>();
        for (const term of JSON.parse(row.summary_json) as Array<{ term: string; weight: number }>) {
          if (!term.term || !Number.isFinite(term.weight) || term.weight <= 0) continue;
          weights.set(term.term, (weights.get(term.term) ?? 0) + term.weight);
        }
        termsByCommunity.set(communityId, weights);
      }
    }
    for (const community of communities) {
      const weights = termsByCommunity.get(community.id);
      community.label = truncateUtf16Safe(
        titleById.get(community.representativeId) ?? "",
        120,
      );
      community.topTerms = weights
        ? [...weights.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, 8)
            .map(([term, weight]) => ({ term, weight }))
        : [];
    }

    const edges = buildCommunityEdges(
      communities.map((community) => ({
        id: community.id,
        memberIds: communityMembers.get(community.id) ?? [],
      })),
      visibleEdges,
      { maxEdges: opts?.maxEdges ?? 300, maxTerms: 4 },
    );
    return {
      ...raw,
      nodeCount: visibleMembers.length,
      communityCount: communities.length,
      communities,
      edges,
      visibleNodeCount: visibleMembers.length,
    };
  }

  /** ACL-filtered Library cluster/node expansion; an invisible focus yields an empty subgraph. */
  exploreExpand(opts: {
    id: string;
    depth?: number;
    limit?: number;
    maxEdges?: number;
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): ExploreExpandedGraph {
    assertCanReadLibrary(opts.canReadLibrary);
    const depth = Math.max(1, Math.min(2, Math.floor(opts.depth ?? 1)));
    if (!opts.id.startsWith("cluster:l:")) {
      if (!this.isExploreNodeVisible(opts.id, opts.storeKey, opts.agentId)) {
        return { level: "subgraph", focusId: opts.id, depth, total: 0, nodes: [], edges: [] };
      }
    }
    const visibilityCache = new Map<string, boolean>();
    const isVisible = (nodeId: string): boolean => {
      let cached = visibilityCache.get(nodeId);
      if (cached === undefined) {
        cached = this.isExploreNodeVisible(nodeId, opts.storeKey, opts.agentId);
        visibilityCache.set(nodeId, cached);
      }
      return cached;
    };
    return queryLibraryExploreExpand(this.db, {
      id: opts.id,
      depth: opts.depth,
      limit: opts.limit,
      maxEdges: opts.maxEdges,
      filterNode: isVisible,
    });
  }

  /** ACL-filtered point-read of one Library edge. */
  exploreEdgeSummary(opts: {
    fromId: string;
    toId: string;
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): ExploreEdgeSummary | null {
    assertCanReadLibrary(opts.canReadLibrary);
    const edge = queryLibraryExploreEdge(this.db, opts.fromId, opts.toId);
    if (!edge) return null;
    if (
      !this.isExploreNodeVisible(edge.fromId, opts.storeKey, opts.agentId) ||
      !this.isExploreNodeVisible(edge.toId, opts.storeKey, opts.agentId)
    ) {
      return null;
    }
    return edge;
  }

  private visibleExploreMembers(
    storeKey?: string,
    agentId?: string,
  ): Array<{ communityId: string; nodeId: string; degree: number }> {
    const rows = this.db
      .prepare(
        `SELECT m.community_id, m.node_id, m.node_degree, f.stores_json, f.agents_json
         FROM library_explore_community_members_v1 m
         JOIN library_files f ON f.file_id = m.node_id`,
      )
      .all() as Array<{
      community_id: string;
      node_id: string;
      node_degree: number;
      stores_json: string;
      agents_json: string;
    }>;
    const out: Array<{ communityId: string; nodeId: string; degree: number }> = [];
    for (const row of rows) {
      if (
        isFileVisibleToCaller(
          parseJsonStringArray(row.stores_json),
          parseJsonStringArray(row.agents_json),
          storeKey,
          agentId,
        )
      ) {
        out.push({
          communityId: row.community_id,
          nodeId: row.node_id,
          degree: row.node_degree,
        });
      }
    }
    return out;
  }

  private visibleExploreNodeIds(
    ids: readonly string[],
    storeKey?: string,
    agentId?: string,
  ): Set<string> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = this.db
      .prepare(
        `SELECT f.file_id, f.stores_json, f.agents_json
         FROM library_files f
         WHERE f.file_id IN (${unique.map(() => "?").join(",")})`,
      )
      .all(...unique) as Array<{ file_id: string; stores_json: string; agents_json: string }>;
    const visible = new Set<string>();
    for (const row of rows) {
      if (
        isFileVisibleToCaller(
          parseJsonStringArray(row.stores_json),
          parseJsonStringArray(row.agents_json),
          storeKey,
          agentId,
        )
      ) {
        visible.add(row.file_id);
      }
    }
    return visible;
  }

  private isExploreNodeVisible(id: string, storeKey?: string, agentId?: string): boolean {
    return this.visibleExploreNodeIds([id], storeKey, agentId).has(id);
  }

  /**
   * Read-only co-occurrence evidence: return up to `limit` chunks of one
   * ACL-visible Library file whose body/heading/title match `term`.
   */
  async exploreSnippets(input: {
    fileId: string;
    term: string;
    limit?: number;
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): Promise<HydratedLibraryChunk[]> {
    assertCanReadLibrary(input.canReadLibrary);
    const query = input.term.trim();
    if (!query || !input.fileId) {
      return [];
    }

    const file = this.db
      .prepare("SELECT * FROM library_files WHERE file_id = ?")
      .get(input.fileId) as LibraryFileDbRow | undefined;
    if (!file || file.parse_status !== "ready") {
      return [];
    }
    if (
      !isFileVisibleToCaller(
        parseJsonStringArray(file.stores_json),
        parseJsonStringArray(file.agents_json),
        input.storeKey,
        input.agentId,
      )
    ) {
      return [];
    }

    const safeLimit = Math.max(1, Math.min(10, Math.floor(input.limit ?? 5)));
    const rows = this.db
      .prepare(
        `SELECT rowid, chunk_id, source_id, title, aliases, heading,
                start_line, end_line, spans_json, source_hash, updated_ms
         FROM library_chunks WHERE source_id = ? ORDER BY rowid ASC`,
      )
      .all(input.fileId) as Array<{
      rowid: number;
      chunk_id: string;
      source_id: string;
      title: string;
      aliases: string;
      heading: string;
      start_line: number;
      end_line: number;
      spans_json: string;
      source_hash: string;
      updated_ms: number;
    }>;
    if (rows.length === 0) {
      return [];
    }

    const hydrated = await this.hydrateChunks(
      rows.map((row) => ({ chunkId: row.chunk_id, expectedHash: row.source_hash })),
      {
        storeKey: input.storeKey,
        agentId: input.agentId,
        canReadLibrary: input.canReadLibrary,
      },
    );
    const hydratedById = new Map(hydrated.map((chunk) => [chunk.chunkId, chunk]));

    const tempRows = [];
    for (const row of rows) {
      const chunk = hydratedById.get(row.chunk_id);
      if (!chunk) {
        continue;
      }
      tempRows.push({
        rowid: row.rowid,
        chunkId: row.chunk_id,
        sourceKind: "library" as const,
        sourceId: row.source_id,
        title: row.title,
        aliases: row.aliases,
        heading: row.heading,
        startLine: row.start_line,
        endLine: row.end_line,
        spansJson: row.spans_json,
        sourceHash: row.source_hash,
        updatedMs: row.updated_ms,
        titleTok: await tokenizeForIndex(row.title),
        aliasesTok: await tokenizeForIndex(row.aliases),
        headingTok: await tokenizeForIndex(row.heading),
        bodyTok: await tokenizeForIndex(chunk.text),
      });
    }
    if (tempRows.length === 0) {
      return [];
    }

    const res = await queryFilteredTempFtsBm25(this.db, {
      rows: tempRows,
      query,
      mode: "all",
      limit: safeLimit,
      offset: 0,
    });
    const out: HydratedLibraryChunk[] = [];
    for (const hit of res.hits) {
      const chunk = hydratedById.get(hit.chunkId);
      if (chunk) {
        out.push({ ...chunk, score: hit.score, bm25: hit.bm25 });
      }
    }
    return out.slice(0, safeLimit);
  }

  /** List authorized readable Library files on disk for exact/regex `match` search. */
  listReadableTargets(opts?: {
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): Array<{ id: string; sourceKind: "library"; path: string; relPath: string; title: string }> {
    assertCanReadLibrary(opts?.canReadLibrary);
    const files = this.listFiles({
      storeKey: opts?.storeKey,
      agentId: opts?.agentId,
      canReadLibrary: opts?.canReadLibrary,
    });
    return files
      .filter((f) => f.parseStatus === "ready" && !isBinaryExtractedFormat(f.format))
      .map((f) => ({
        id: f.fileId,
        sourceKind: "library" as const,
        path: f.absPath,
        relPath: f.relPath,
        title: f.filename,
      }));
  }

  /**
   * Synchronously inspect an anchor target file for 5-state relocation, reading text files
   * via `decodeTextBuffer` and binary formats (`PDF/DOCX/XLSX/PPTX/EPUB`) from `library_extracted_texts`.
   */
  checkAnchorTarget(input: {
    sourceKind?: "vault" | "library";
    sourceId: string;
    path?: string;
    sha256?: string;
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): AnchorTargetInfo {
    assertCanReadLibrary(input.canReadLibrary);
    const file = this.db
      .prepare("SELECT * FROM library_files WHERE file_id = ?")
      .get(input.sourceId) as LibraryFileDbRow | undefined;

    if (!file) {
      if (input.path) {
        const dbRoots = this.db
          .prepare("SELECT root_id, path, enabled, reachable FROM library_mounted_roots")
          .all() as Array<{ root_id: string; path: string; enabled: number; reachable: number }>;
        for (const dbRoot of dbRoots) {
          if (
            dbRoot.enabled &&
            (input.path.startsWith(`${dbRoot.root_id}/`) || input.path.startsWith(dbRoot.path)) &&
            (dbRoot.reachable === 0 || !existsSync(dbRoot.path))
          ) {
            return { reachable: false, exists: false, text: null, sha256: null };
          }
        }
        const matchingRoot = this.mountedRoots.find((r) =>
          input.path!.startsWith(`${r.id}/`),
        );
        if (matchingRoot && !existsSync(matchingRoot.path)) {
          return { reachable: false, exists: false, text: null, sha256: null };
        }
      }
      return { reachable: true, exists: false, text: null, sha256: null };
    }

    const stores = parseJsonStringArray(file.stores_json);
    const agents = parseJsonStringArray(file.agents_json);
    if (!isFileVisibleToCaller(stores, agents, input.storeKey, input.agentId)) {
      throw new AccessDeniedError(`Library anchor target "${input.sourceId}" is not visible to caller.`);
    }

    if (file.origin === "mounted") {
      const rootRow = this.db
        .prepare("SELECT path, real_path, enabled, reachable FROM library_mounted_roots WHERE root_id = ?")
        .get(file.root_id) as
        | { path: string; real_path: string; enabled: number; reachable: number }
        | undefined;
      if (!rootRow || !rootRow.enabled || rootRow.reachable === 0) {
        return { reachable: false, exists: false, text: null, sha256: null };
      }

      let rootReal: string;
      try {
        rootReal = realpathSync(rootRow.real_path);
      } catch {
        return { reachable: false, exists: false, text: null, sha256: null };
      }

      try {
        const preStat = lstatSync(file.abs_path);
        if (preStat.isSymbolicLink() || !preStat.isFile()) {
          return { reachable: true, exists: false, text: null, sha256: null };
        }
        const fileReal = realpathSync(file.abs_path);
        if (!isChildPathSync(rootReal, fileReal) || isSecretOrIgnoredPath(file.rel_path)) {
          return { reachable: true, exists: false, text: null, sha256: null };
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { reachable: true, exists: false, text: null, sha256: null };
        }
        return { reachable: false, exists: false, text: null, sha256: null };
      }
    } else {
      try {
        const preStat = lstatSync(file.abs_path);
        if (preStat.isSymbolicLink() || !preStat.isFile()) {
          return { reachable: true, exists: false, text: null, sha256: null };
        }
        const fileReal = realpathSync(file.abs_path);
        if (!isChildPathSync(this.uploadsDir, fileReal)) {
          return { reachable: true, exists: false, text: null, sha256: null };
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { reachable: true, exists: false, text: null, sha256: null };
        }
        return { reachable: false, exists: false, text: null, sha256: null };
      }
    }

    let rawBuf: Buffer;
    try {
      const st = lstatSync(file.abs_path);
      if (!st.isFile() || st.isSymbolicLink()) {
        return { reachable: true, exists: false, text: null, sha256: null };
      }
      rawBuf = readFileSync(file.abs_path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return { reachable: true, exists: false, text: null, sha256: null };
      }
      return { reachable: false, exists: false, text: null, sha256: null };
    }

    const actualSha = createHash("sha256").update(rawBuf).digest("hex");
    if (isBinaryExtractedFormat(file.format)) {
      const snap = this.db
        .prepare(
          "SELECT normalized_text_zlib FROM library_extracted_texts WHERE file_id = ? AND source_hash = ?",
        )
        .get(file.file_id, actualSha) as { normalized_text_zlib: Uint8Array } | undefined;
      if (snap) {
        const text = inflateSync(Buffer.from(snap.normalized_text_zlib)).toString("utf8");
        return { reachable: true, exists: true, text, sha256: actualSha };
      }
      this.markFileDirty(file.file_id);
      return { reachable: true, exists: true, text: null, sha256: actualSha };
    }

    const decoded = decodeTextBuffer(rawBuf);
    return {
      reachable: true,
      exists: true,
      text: decoded.ok ? decoded.text : null,
      sha256: actualSha,
    };
  }

  /** Async companion to `checkAnchorTarget` that parses modified binary files on demand. */
  async checkAnchorTargetAsync(input: {
    sourceKind?: "vault" | "library";
    sourceId: string;
    path?: string;
    sha256?: string;
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }): Promise<AnchorTargetInfo> {
    const syncRes = this.checkAnchorTarget(input);
    if (syncRes.reachable && syncRes.exists && syncRes.text === null) {
      const file = this.db
        .prepare("SELECT * FROM library_files WHERE file_id = ?")
        .get(input.sourceId) as LibraryFileDbRow | undefined;
      if (file && isBinaryExtractedFormat(file.format)) {
        try {
          const buf = readFileSync(file.abs_path);
          const parsed = await parseLibraryDocument(buf, file.filename, {
            maxParsedTextBytes: this.maxParsedTextBytes,
          });
          if (parsed.parseStatus === "ready") {
            return {
              reachable: true,
              exists: true,
              text: parsed.normalizedText,
              sha256: syncRes.sha256,
            };
          }
        } catch {
          /* Preserve sync result if re-parse fails. */
        }
      }
    }
    return syncRes;
  }

  /** Close `LiveState` watchers and SQLite handle cleanly. */
  async close(): Promise<void> {
    if (this.liveState) {
      await this.liveState.close();
    }
    this.db.close();
  }
}
