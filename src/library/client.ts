import path from "node:path";
import { AccessDeniedError } from "../access.js";
import type { LibraryConfig } from "../config/schema.js";
import type { AnchorTargetInfo } from "../evidence/anchor.js";
import type { FtsMatchMode } from "../storage/fts-utils.js";
import { WorkerRpcTransport } from "../storage/rpc.js";
import type { StoreChangedEvent } from "../stores/runtime.js";
import type { LibraryClientLike } from "../stores/stores.js";
import type {
  ExploreEdgeSummary,
  ExploreExpandedGraph,
  ExploreReconcileResult,
} from "./explore-store.js";
import type { LayoutCacheRequest } from "../explore/layout-cache.js";
import type { ExploreLayoutPayload } from "../explore/layout.js";
import type {
  HydratedLibraryChunk,
  LibraryAttachWorkspaceInput,
  LibraryExploreOverview,
  LibraryFilesPageFilter,
  LibraryFilesPageResult,
  LibraryFileSummary,
  LibraryUploadChunkInput,
  LibraryUploadResult,
} from "./storage.js";

const LIBRARY_WORKER_ENTRY = "./dist/src/library/worker.js";

export type LibraryClientOptions = {
  stateDir: string;
  config?: Partial<LibraryConfig>;
  idleTimeoutMs?: number;
  sdkUrls?: Record<string, string>;
};

function assertClientLibraryAccess(canReadLibrary?: boolean): void {
  if (canReadLibrary !== true) {
    throw new AccessDeniedError(
      "Library access denied: caller lacks canReadLibrary=true authorization.",
    );
  }
}

/**
 * Main-thread RPC client for the single-instance user-level shared `Library Worker`.
 * Implements `LibraryClientLike` for `Stores` hot reconfiguration and shutdown.
 */
export class LibraryClient implements LibraryClientLike {
  [key: string]: unknown;
  readonly libraryRoot: string;
  readonly libraryDbPath: string;
  private readonly transport: WorkerRpcTransport;

  constructor(options: LibraryClientOptions) {
    this.libraryRoot = path.join(options.stateDir, "memory-sag", "library");
    this.libraryDbPath = path.join(this.libraryRoot, "library.sqlite");
    this.transport = new WorkerRpcTransport({
      name: "LibraryClient",
      workerEntry: LIBRARY_WORKER_ENTRY,
      idleTimeoutMs: options.idleTimeoutMs,
      sdkUrls: options.sdkUrls,
      buildWorkerData: (_sab, sdkUrls) => ({
        stateDir: options.stateDir,
        libraryRoot: this.libraryRoot,
        libraryDbPath: this.libraryDbPath,
        config: options.config,
        sdkUrls,
      }),
    });
  }

  /** Subscribe to worker `changed` notifications. */
  onChanged(listener: (event: StoreChangedEvent) => void): () => void {
    return this.transport.onChanged(listener);
  }

  async uploadChunk(
    input: LibraryUploadChunkInput,
    assertCurrent?: () => void,
  ): Promise<LibraryUploadResult> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("uploadChunk", input, assertCurrent);
  }

  async uploadBuffer(
    input: {
      filename: string;
      buffer: Buffer;
      mediaType?: string;
      stores?: string[];
      agents?: string[];
      uploadedBy?: string;
      requestId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<LibraryFileSummary> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call(
      "uploadBuffer",
      {
        filename: input.filename,
        dataBase64: input.buffer.toString("base64"),
        mediaType: input.mediaType,
        stores: input.stores,
        agents: input.agents,
        uploadedBy: input.uploadedBy,
        requestId: input.requestId,
        canReadLibrary: input.canReadLibrary,
      },
      assertCurrent,
    );
  }

  async attachWorkspaceFile(
    input: LibraryAttachWorkspaceInput,
    assertCurrent?: () => void,
  ): Promise<LibraryFileSummary> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("attachWorkspaceFile", input, assertCurrent);
  }

  async deleteUpload(
    fileId: string,
    opts?: { canReadLibrary?: boolean },
    assertCurrent?: () => void,
  ): Promise<{ deleted: boolean }> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call(
      "deleteUpload",
      { fileId, canReadLibrary: opts?.canReadLibrary },
      assertCurrent,
    );
  }

  async listFiles(
    filter?: {
      storeKey?: string;
      agentId?: string;
      origin?: "upload" | "mounted";
      parseStatus?: string;
      rootId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<LibraryFileSummary[]> {
    assertClientLibraryAccess(filter?.canReadLibrary);
    return this.transport.call("listFiles", filter ?? {}, assertCurrent);
  }

  async listFilesPage(
    filter?: LibraryFilesPageFilter,
    assertCurrent?: () => void,
  ): Promise<LibraryFilesPageResult> {
    assertClientLibraryAccess(filter?.canReadLibrary);
    return this.transport.call("listFilesPage", filter ?? {}, assertCurrent);
  }

  async readFileWindow(
    input: {
      fileId: string;
      startLine?: number;
      endLine?: number;
      page?: number;
      maxChars?: number;
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<{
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
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("readFileWindow", input, assertCurrent);
  }

  rescan(opts?: { rootId?: string }): Promise<{
    scannedRoots: number;
    indexedFiles: number;
    removedFiles: number;
  }> {
    return this.transport.call("rescan", opts ?? {});
  }

  reconfigure(config: Partial<LibraryConfig>): Promise<void> {
    return this.transport.call<null>("reconfigure", { config }).then(() => undefined);
  }

  async hydrateChunks(
    items: ReadonlyArray<{ chunkId: string; expectedHash?: string }>,
    opts?: { storeKey?: string; agentId?: string; canReadLibrary?: boolean },
    assertCurrent?: () => void,
  ): Promise<HydratedLibraryChunk[]> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call("hydrateChunks", { items, opts }, assertCurrent);
  }

  async searchFts(
    input: {
      query: string;
      storeKey?: string;
      agentId?: string;
      mode?: FtsMatchMode;
      limit?: number;
      offset?: number;
      updatedAfterMs?: number;
      updatedBeforeMs?: number;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<HydratedLibraryChunk[]> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("searchFts", input, assertCurrent);
  }

  async getVocabulary(
    opts?: {
      prefix?: string;
      folded?: string;
      limit?: number;
      canReadLibrary?: boolean;
      storeKey?: string;
      agentId?: string;
    },
    assertCurrent?: () => void,
  ): Promise<Array<{ term: string; foldedTerm: string; df: number }>> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call("getVocabulary", opts ?? {}, assertCurrent);
  }

  async getExploreSummaries(
    opts?: {
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
      ids?: string[];
      limit?: number;
    },
    assertCurrent?: () => void,
  ): Promise<Array<{ fileId: string; title: string; terms: Array<{ term: string; weight: number }> }>> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call("getExploreSummaries", opts ?? {}, assertCurrent);
  }

  async reconcileExploreGraph(
    opts?: { canReadLibrary?: boolean },
    assertCurrent?: () => void,
  ): Promise<ExploreReconcileResult> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call("reconcileExploreGraph", opts ?? {}, assertCurrent);
  }

  async exploreLayout(
    input: LayoutCacheRequest & {
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<ExploreLayoutPayload> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("exploreLayout", input, assertCurrent);
  }

  async exploreOverview(
    opts?: {
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
      maxEdges?: number;
    },
    assertCurrent?: () => void,
  ): Promise<LibraryExploreOverview> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call("exploreOverview", opts ?? {}, assertCurrent);
  }

  async exploreExpand(
    opts: {
      id: string;
      depth?: number;
      limit?: number;
      maxEdges?: number;
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<ExploreExpandedGraph> {
    assertClientLibraryAccess(opts.canReadLibrary);
    return this.transport.call("exploreExpand", opts, assertCurrent);
  }

  async exploreEdgeSummary(
    opts: {
      fromId: string;
      toId: string;
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<ExploreEdgeSummary | null> {
    assertClientLibraryAccess(opts.canReadLibrary);
    return this.transport.call("exploreEdgeSummary", opts, assertCurrent);
  }

  async listReadableTargets(
    opts?: { storeKey?: string; agentId?: string; canReadLibrary?: boolean },
    assertCurrent?: () => void,
  ): Promise<Array<{ id: string; sourceKind: "library"; path: string; relPath: string; title: string }>> {
    assertClientLibraryAccess(opts?.canReadLibrary);
    return this.transport.call("listReadableTargets", opts ?? {}, assertCurrent);
  }

  async exploreSnippets(
    input: {
      fileId: string;
      term: string;
      limit?: number;
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<HydratedLibraryChunk[]> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("exploreSnippets", input, assertCurrent);
  }

  async checkAnchorTarget(
    input: {
      sourceKind?: "vault" | "library";
      sourceId: string;
      path?: string;
      sha256?: string;
      storeKey?: string;
      agentId?: string;
      canReadLibrary?: boolean;
    },
    assertCurrent?: () => void,
  ): Promise<AnchorTargetInfo> {
    assertClientLibraryAccess(input.canReadLibrary);
    return this.transport.call("checkAnchorTarget", input, assertCurrent);
  }

  dispose(): Promise<void> {
    return this.transport.dispose();
  }
}
