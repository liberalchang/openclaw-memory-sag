import type { LibraryConfig } from "../config/schema.js";
import type { AnchorTargetInfo } from "../evidence/anchor.js";
import type { FtsMatchMode } from "../storage/fts-utils.js";
import type { StoreChangedEvent } from "../stores/runtime.js";
import type { LibraryClientLike } from "../stores/stores.js";
import type { ExploreEdgeSummary, ExploreExpandedGraph, ExploreReconcileResult } from "./explore-store.js";
import type { LayoutCacheRequest } from "../explore/layout-cache.js";
import type { ExploreLayoutPayload } from "../explore/layout.js";
import type { HydratedLibraryChunk, LibraryAttachWorkspaceInput, LibraryExploreOverview, LibraryFilesPageFilter, LibraryFilesPageResult, LibraryFileSummary, LibraryUploadChunkInput, LibraryUploadResult } from "./storage.js";
export type LibraryClientOptions = {
    stateDir: string;
    config?: Partial<LibraryConfig>;
    idleTimeoutMs?: number;
    sdkUrls?: Record<string, string>;
};
/**
 * Main-thread RPC client for the single-instance user-level shared `Library Worker`.
 * Implements `LibraryClientLike` for `Stores` hot reconfiguration and shutdown.
 */
export declare class LibraryClient implements LibraryClientLike {
    [key: string]: unknown;
    readonly libraryRoot: string;
    readonly libraryDbPath: string;
    private readonly transport;
    constructor(options: LibraryClientOptions);
    /** Subscribe to worker `changed` notifications. */
    onChanged(listener: (event: StoreChangedEvent) => void): () => void;
    uploadChunk(input: LibraryUploadChunkInput, assertCurrent?: () => void): Promise<LibraryUploadResult>;
    uploadBuffer(input: {
        filename: string;
        buffer: Buffer;
        mediaType?: string;
        stores?: string[];
        agents?: string[];
        uploadedBy?: string;
        requestId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<LibraryFileSummary>;
    attachWorkspaceFile(input: LibraryAttachWorkspaceInput, assertCurrent?: () => void): Promise<LibraryFileSummary>;
    deleteUpload(fileId: string, opts?: {
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<{
        deleted: boolean;
    }>;
    listFiles(filter?: {
        storeKey?: string;
        agentId?: string;
        origin?: "upload" | "mounted";
        parseStatus?: string;
        rootId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<LibraryFileSummary[]>;
    listFilesPage(filter?: LibraryFilesPageFilter, assertCurrent?: () => void): Promise<LibraryFilesPageResult>;
    readFileWindow(input: {
        fileId: string;
        startLine?: number;
        endLine?: number;
        page?: number;
        maxChars?: number;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<{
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
    rescan(opts?: {
        rootId?: string;
    }): Promise<{
        scannedRoots: number;
        indexedFiles: number;
        removedFiles: number;
    }>;
    reconfigure(config: Partial<LibraryConfig>): Promise<void>;
    hydrateChunks(items: ReadonlyArray<{
        chunkId: string;
        expectedHash?: string;
    }>, opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<HydratedLibraryChunk[]>;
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
    }, assertCurrent?: () => void): Promise<HydratedLibraryChunk[]>;
    getVocabulary(opts?: {
        prefix?: string;
        folded?: string;
        limit?: number;
        canReadLibrary?: boolean;
        storeKey?: string;
        agentId?: string;
    }, assertCurrent?: () => void): Promise<Array<{
        term: string;
        foldedTerm: string;
        df: number;
    }>>;
    getExploreSummaries(opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
        ids?: string[];
        limit?: number;
    }, assertCurrent?: () => void): Promise<Array<{
        fileId: string;
        title: string;
        terms: Array<{
            term: string;
            weight: number;
        }>;
    }>>;
    reconcileExploreGraph(opts?: {
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<ExploreReconcileResult>;
    exploreLayout(input: LayoutCacheRequest & {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<ExploreLayoutPayload>;
    exploreOverview(opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
        maxEdges?: number;
    }, assertCurrent?: () => void): Promise<LibraryExploreOverview>;
    exploreExpand(opts: {
        id: string;
        depth?: number;
        limit?: number;
        maxEdges?: number;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<ExploreExpandedGraph>;
    exploreEdgeSummary(opts: {
        fromId: string;
        toId: string;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<ExploreEdgeSummary | null>;
    listReadableTargets(opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<Array<{
        id: string;
        sourceKind: "library";
        path: string;
        relPath: string;
        title: string;
    }>>;
    exploreSnippets(input: {
        fileId: string;
        term: string;
        limit?: number;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<HydratedLibraryChunk[]>;
    checkAnchorTarget(input: {
        sourceKind?: "vault" | "library";
        sourceId: string;
        path?: string;
        sha256?: string;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<AnchorTargetInfo>;
    dispose(): Promise<void>;
}
//# sourceMappingURL=client.d.ts.map