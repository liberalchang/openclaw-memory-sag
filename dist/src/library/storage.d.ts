import type { DatabaseSync } from "node:sqlite";
import type { LibraryConfig, MountedRootConfig } from "../config/schema.js";
import type { AnchorTargetInfo } from "../evidence/anchor.js";
import { type FtsMatchMode } from "../storage/fts-utils.js";
import { type ExploreEdgeSummary, type ExploreExpandedGraph, type ExploreOverview, type ExploreReconcileResult } from "./explore-store.js";
import { type LayoutCacheRequest } from "../explore/layout-cache.js";
import type { ExploreLayoutPayload } from "../explore/layout.js";
/** ACL-filtered Library community layer: `visibleNodeCount` counts visible members only. */
export type LibraryExploreOverview = ExploreOverview & {
    visibleNodeCount: number;
};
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
    onChanged?: (event: {
        reason: string;
        payload?: unknown;
    }) => void;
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
export declare const MAX_PAGE_FETCH_LIMIT = 100000;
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
/**
 * Shared user-level Library storage engine managing `<stateDir>/memory-sag/library/`,
 * 48 KiB chunked uploads, read-only `mountedRoots` scanning (128 MiB prep budget),
 * Contentless FTS5 (`chunk_fts_library`), compressed binary snapshots, and SHA-256 hydration.
 */
export declare class LibraryStorage {
    readonly libraryRoot: string;
    readonly uploadsDir: string;
    readonly db: DatabaseSync;
    readonly stateDir: string;
    private allowedMountBases;
    private maxUploadBytes;
    private chunkChars;
    private overlapChars;
    private maxParsedTextBytes;
    private prepareBudgetBytes;
    private mountedRoots;
    private readonly watchEnabled;
    private readonly liveState;
    private readonly onChanged?;
    constructor(options: LibraryStorageOptions);
    /**
     * Populate `library_file_terms` for documents indexed before the table existed.
     * Fail-closed: until a file is backfilled, its terms are absent from ACL-scoped
     * vocabulary lookups.
     */
    private backfillFileTerms;
    private emitChanged;
    private loadPersistedRoots;
    private syncLiveWatchRoots;
    private refreshTermVocabulary;
    private deleteFileChunksAndIndex;
    private persistPreparedDocument;
    /** Validate and apply updated `LibraryConfig` (`mountedRoots`, budgets, chunk params). */
    reconfigure(config: Partial<LibraryConfig>): Promise<void>;
    /** Incrementally scan enabled `mountedRoots` and re-index any dirty uploaded files. */
    rescan(opts?: {
        rootId?: string;
    }): Promise<{
        scannedRoots: number;
        indexedFiles: number;
        removedFiles: number;
    }>;
    /** Receive a sequential `<= 48 KiB` Base64 upload chunk and index atomically upon `final=true`. */
    uploadChunk(input: LibraryUploadChunkInput): Promise<LibraryUploadResult>;
    /** Convenience helper streaming an in-memory `Buffer` through 48 KiB `uploadChunk`. */
    uploadBuffer(input: {
        filename: string;
        buffer: Buffer;
        mediaType?: string;
        stores?: string[];
        agents?: string[];
        uploadedBy?: string;
        requestId?: string;
        canReadLibrary?: boolean;
    }): Promise<LibraryFileSummary>;
    /** Safely stream a host workspace file into the shared Library upload pool via 48 KiB chunks. */
    attachWorkspaceFile(input: LibraryAttachWorkspaceInput): Promise<LibraryFileSummary>;
    /** Physically delete an uploaded file and clean its derived Library index (never mutating Vault records). */
    deleteUpload(fileId: string, opts?: {
        canReadLibrary?: boolean;
    }): Promise<{
        deleted: boolean;
    }>;
    /** List Library files visible to the caller's `storeKey`/`agentId`. */
    listFiles(filter?: {
        storeKey?: string;
        agentId?: string;
        origin?: "upload" | "mounted";
        parseStatus?: string;
        rootId?: string;
        canReadLibrary?: boolean;
    }): LibraryFileSummary[];
    /**
     * SQL-level paginated listing with ACL filtering, deterministic ordering, and optional
     * `recent` keyset continuation. `total` is the exact ACL-filtered count.
     */
    listFilesPage(filter?: LibraryFilesPageFilter): LibraryFilesPageResult;
    private fetchRecentPage;
    private getRootRealPath;
    private verifyAndReadDiskFile;
    private markFileDirty;
    private extractNormalizedTextForVerifiedFile;
    /**
     * Hydrate Library chunks after verifying current disk SHA-256 and ACL visibility.
     * Stale externally-modified files are skipped cleanly and marked `dirty = 1` for re-indexing.
     */
    hydrateChunks(items: ReadonlyArray<{
        chunkId: string;
        expectedHash?: string;
    }>, opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): Promise<HydratedLibraryChunk[]>;
    /** Safely read a line/page window of a Library file while verifying ACL and SHA-256 parity. */
    readFileWindow(input: {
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
    }>;
    /** Search shared Library Contentless FTS5 enforcing store/agent ACLs and SHA-256 hydration. */
    searchFts(input: {
        query: string;
        storeKey?: string;
        agentId?: string;
        mode?: FtsMatchMode;
        limit?: number;
        offset?: number;
        updatedAfterMs?: number;
        updatedBeforeMs?: number;
        canReadLibrary?: boolean;
    }): Promise<HydratedLibraryChunk[]>;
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
    }): Array<{
        term: string;
        foldedTerm: string;
        df: number;
    }>;
    /** File ids of ready Library documents visible to the caller's ACL. */
    private listVisibleFileIds;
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
    }): Array<{
        fileId: string;
        title: string;
        terms: Array<{
            term: string;
            weight: number;
        }>;
    }>;
    /** Rebuild the global Library Explore projection (ACL is applied at read time). */
    reconcileExploreGraph(opts?: {
        canReadLibrary?: boolean;
    }): ExploreReconcileResult;
    /**
     * O-10 Library layout cache. The caller supplies only ACL-visible nodes and a
     * view key that embeds its ACL hash; the hash is re-derived here so a forged
     * key can never read (or overwrite) another caller's cached coordinates.
     */
    exploreLayout(opts: LayoutCacheRequest & {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): ExploreLayoutPayload;
    /** ACL-filtered Library community layer: invisible files never contribute members or counts. */
    exploreOverview(opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
        maxEdges?: number;
    }): LibraryExploreOverview;
    /** ACL-filtered Library cluster/node expansion; an invisible focus yields an empty subgraph. */
    exploreExpand(opts: {
        id: string;
        depth?: number;
        limit?: number;
        maxEdges?: number;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): ExploreExpandedGraph;
    /** ACL-filtered point-read of one Library edge. */
    exploreEdgeSummary(opts: {
        fromId: string;
        toId: string;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): ExploreEdgeSummary | null;
    private visibleExploreMembers;
    private visibleExploreNodeIds;
    private isExploreNodeVisible;
    /**
     * Read-only co-occurrence evidence: return up to `limit` chunks of one
     * ACL-visible Library file whose body/heading/title match `term`.
     */
    exploreSnippets(input: {
        fileId: string;
        term: string;
        limit?: number;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): Promise<HydratedLibraryChunk[]>;
    /** List authorized readable Library files on disk for exact/regex `match` search. */
    listReadableTargets(opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): Array<{
        id: string;
        sourceKind: "library";
        path: string;
        relPath: string;
        title: string;
    }>;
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
    }): AnchorTargetInfo;
    /** Async companion to `checkAnchorTarget` that parses modified binary files on demand. */
    checkAnchorTargetAsync(input: {
        sourceKind?: "vault" | "library";
        sourceId: string;
        path?: string;
        sha256?: string;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }): Promise<AnchorTargetInfo>;
    /** Close `LiveState` watchers and SQLite handle cleanly. */
    close(): Promise<void>;
}
//# sourceMappingURL=storage.d.ts.map