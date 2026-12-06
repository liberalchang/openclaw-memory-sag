import type { AnchorTargetInfo, EvidenceAnchorRow } from "../evidence/anchor.js";
import type {
  VaultBrowseQueryInput,
  VaultBrowseQueryResult,
  VaultRecentQueryInput,
  VaultRecentQueryResult,
} from "./browse-store.js";
import type { LibraryClientLike } from "../stores/stores.js";
import type { StoreChangedEvent, StoreClientLike } from "../stores/runtime.js";
import type {
  AnnotateInput,
  AnnotateOutput,
  AttachFileInput,
  AttachInput,
  AttachOutput,
  ConnectionsQueryInput,
  ConversationPlanInput,
  ConversationPlanOutput,
  CorrectInput,
  CreateRelationshipInput,
  CreateRelationshipOutput,
  EditBodyInput,
  EvidenceReadInput,
  ExtractSectionInput,
  ExtractSectionOutput,
  FinishConversationInput,
  FinishConversationOutput,
  MergeInput,
  MergeOutput,
  PublishBatchInput,
  PublishBatchOutput,
  RecallInput,
  RecallOutput,
  ReconcileEvidenceInput,
  ReconcileEvidenceOutput,
  RecordsQueryInput,
  RelinkInput,
  RelinkOutput,
  RememberInput,
  RememberOutput,
  SavePageInput,
  ScribeStatusOutput,
  SourceCheckInput,
  SourceCheckOutput,
  SupersedeInput,
  SupersedeOutput,
  UnmergeInput,
  VaultReceipt,
  VaultStorageAccess,
  VerifyInput,
  VerifyOutput,
  WithdrawInput,
} from "../vault/storage.js";
import type { OntologyViewInput, OntologyViewOutput } from "../ontology/view.js";
import type { LayoutCacheRequest } from "../explore/layout-cache.js";
import type {
  SessionActivityRow,
  StorageHost,
  VaultFtsSearchInput,
  VaultHydratedChunk,
} from "./host.js";
import type {
  ChronicleOutput,
  DayQueryInput,
  TimelineQueryInput,
} from "../chronicle/contract-types.js";
import { serializeVaultAccess, WorkerRpcTransport } from "./rpc.js";

const STORAGE_WORKER_ENTRY = "./dist/src/storage/worker.js";

export type StorageClientOptions = {
  storeKey: string;
  vaultId: string;
  storeDir: string;
  stateDbPath: string;
  vaultDir: string;
  writesEnabled?: boolean;
  hubPercentile?: number;
  chunkChars?: number;
  overlapChars?: number;
  gitExecutable?: string;
  idleTimeoutMs?: number;
  sdkUrls?: Record<string, string>;
};

export type LibraryAnchorResolverLike = Pick<LibraryClientLike, "dispose"> & {
  checkAnchorTarget?(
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
  ): Promise<AnchorTargetInfo> | AnchorTargetInfo;
};

/**
 * Main-thread RPC client for a Store's dedicated `Storage Worker`, bridging `VaultStorage`,
 * per-partition Contentless FTS5, `evidence_anchors`, `session_activity`, and `LiveState`.
 */
export class StorageClient implements StoreClientLike {
  [key: string]: unknown;
  readonly storeKey: string;
  readonly vaultId: string;
  private readonly transport: WorkerRpcTransport;

  constructor(options: StorageClientOptions) {
    this.storeKey = options.storeKey;
    this.vaultId = options.vaultId;
    this.transport = new WorkerRpcTransport({
      name: `StorageClient(${options.storeKey})`,
      workerEntry: STORAGE_WORKER_ENTRY,
      idleTimeoutMs: options.idleTimeoutMs,
      sdkUrls: options.sdkUrls,
      buildWorkerData: (sab, sdkUrls) => ({
        storeKey: options.storeKey,
        vaultId: options.vaultId,
        storeDir: options.storeDir,
        stateDbPath: options.stateDbPath,
        vaultDir: options.vaultDir,
        sab,
        writesEnabled: options.writesEnabled,
        hubPercentile: options.hubPercentile,
        chunkChars: options.chunkChars,
        overlapChars: options.overlapChars,
        gitExecutable: options.gitExecutable,
        sdkUrls,
      }),
    });
  }

  /** Subscribe to worker `changed` notifications. */
  onChanged(listener: (event: StoreChangedEvent) => void): () => void {
    return this.transport.onChanged(listener);
  }

  private callWithAccess<T>(
    method: string,
    access: VaultStorageAccess,
    extra: Record<string, unknown> = {},
  ): Promise<T> {
    return this.transport.call<T>(
      method,
      { access: serializeVaultAccess(access), ...extra },
      access.assertCurrent,
    );
  }

  status(access: VaultStorageAccess): ReturnType<StorageHost["status"]> {
    return this.callWithAccess("status", access);
  }

  savePage(access: VaultStorageAccess, input: SavePageInput): Promise<VaultReceipt> {
    return this.callWithAccess("savePage", access, { input });
  }

  remember(access: VaultStorageAccess, input: RememberInput): Promise<RememberOutput> {
    return this.callWithAccess("remember", access, { input });
  }

  scribeStatus(access: VaultStorageAccess): Promise<ScribeStatusOutput> {
    return this.callWithAccess("scribeStatus", access);
  }

  planConversations(
    access: VaultStorageAccess,
    input: ConversationPlanInput,
  ): Promise<ConversationPlanOutput> {
    return this.callWithAccess("planConversations", access, { input });
  }

  finishConversation(
    access: VaultStorageAccess,
    input: FinishConversationInput,
  ): Promise<FinishConversationOutput> {
    return this.callWithAccess("finishConversation", access, { input });
  }

  createRelationship(
    access: VaultStorageAccess,
    input: CreateRelationshipInput,
  ): Promise<CreateRelationshipOutput> {
    return this.callWithAccess("createRelationship", access, { input });
  }

  publishBatch(
    access: VaultStorageAccess,
    input: PublishBatchInput,
  ): Promise<PublishBatchOutput> {
    return this.callWithAccess("publishBatch", access, { input });
  }

  sourceCheck(
    access: VaultStorageAccess,
    input: SourceCheckInput,
  ): Promise<SourceCheckOutput> {
    return this.callWithAccess("sourceCheck", access, { input });
  }

  annotate(access: VaultStorageAccess, input: AnnotateInput): Promise<AnnotateOutput> {
    return this.callWithAccess("annotate", access, { input });
  }

  relink(access: VaultStorageAccess, input: RelinkInput): Promise<RelinkOutput> {
    return this.callWithAccess("relink", access, { input });
  }

  extractSection(
    access: VaultStorageAccess,
    input: ExtractSectionInput,
  ): Promise<ExtractSectionOutput> {
    return this.callWithAccess("extractSection", access, { input });
  }

  reconcileEvidence(
    access: VaultStorageAccess,
    input: ReconcileEvidenceInput,
  ): Promise<ReconcileEvidenceOutput> {
    return this.callWithAccess("reconcileEvidence", access, { input });
  }

  ontologyView(
    access: VaultStorageAccess,
    input?: OntologyViewInput,
  ): Promise<OntologyViewOutput> {
    return this.callWithAccess("ontologyView", access, { input });
  }

  editBody(access: VaultStorageAccess, input: EditBodyInput): Promise<VaultReceipt> {
    return this.callWithAccess("editBody", access, { input });
  }

  correct(access: VaultStorageAccess, input: CorrectInput): Promise<VaultReceipt> {
    return this.callWithAccess("correct", access, { input });
  }

  withdraw(access: VaultStorageAccess, input: WithdrawInput): Promise<VaultReceipt> {
    return this.callWithAccess("withdraw", access, { input });
  }

  supersede(access: VaultStorageAccess, input: SupersedeInput): Promise<SupersedeOutput> {
    return this.callWithAccess("supersede", access, { input });
  }

  mergePages(access: VaultStorageAccess, input: MergeInput): Promise<MergeOutput> {
    return this.callWithAccess("mergePages", access, { input });
  }

  unmergePages(access: VaultStorageAccess, input: UnmergeInput): Promise<MergeOutput> {
    return this.callWithAccess("unmergePages", access, { input });
  }

  setRecall(access: VaultStorageAccess, input: RecallInput): Promise<RecallOutput> {
    return this.callWithAccess("setRecall", access, { input });
  }

  verifyRecords(access: VaultStorageAccess, input: VerifyInput): Promise<VerifyOutput> {
    return this.callWithAccess("verifyRecords", access, { input });
  }

  history(
    access: VaultStorageAccess,
    input?: { offset?: number; limit?: number; id?: string },
  ): Promise<ReturnType<StorageHost["history"]>> {
    return this.callWithAccess("history", access, { input });
  }

  mutation(
    access: VaultStorageAccess,
    requestId: string,
  ): Promise<ReturnType<StorageHost["mutation"]>> {
    return this.callWithAccess("mutation", access, { requestId });
  }

  record(
    access: VaultStorageAccess,
    input: { id: string; historical?: boolean },
  ): ReturnType<StorageHost["record"]> {
    return this.callWithAccess("record", access, { input });
  }

  records(
    access: VaultStorageAccess,
    input?: RecordsQueryInput,
  ): ReturnType<StorageHost["records"]> {
    return this.callWithAccess("records", access, { input });
  }

  browseRecords(
    access: VaultStorageAccess,
    input?: VaultBrowseQueryInput,
  ): Promise<VaultBrowseQueryResult> {
    return this.callWithAccess("browseRecords", access, { input });
  }

  listRecentRecords(
    access: VaultStorageAccess,
    input: VaultRecentQueryInput,
  ): Promise<VaultRecentQueryResult> {
    return this.callWithAccess("listRecentRecords", access, { input });
  }

  connections(
    access: VaultStorageAccess,
    input: ConnectionsQueryInput,
  ): ReturnType<StorageHost["connections"]> {
    return this.callWithAccess("connections", access, { input });
  }

  attach(access: VaultStorageAccess, input: AttachInput): Promise<AttachOutput> {
    return this.callWithAccess("attach", access, { input });
  }

  attachFile(access: VaultStorageAccess, input: AttachFileInput): Promise<AttachOutput> {
    return this.callWithAccess("attachFile", access, { input });
  }

  evidenceRead(
    access: VaultStorageAccess,
    input: EvidenceReadInput,
  ): ReturnType<StorageHost["evidenceRead"]> {
    return this.callWithAccess("evidenceRead", access, { input });
  }

  readRawFile(access: VaultStorageAccess, relPath: string): Promise<string> {
    return this.callWithAccess("readRawFile", access, { relPath });
  }

  syncIndex(access: VaultStorageAccess): ReturnType<StorageHost["syncIndex"]> {
    return this.callWithAccess("syncIndex", access);
  }

  /** Reconcile the rebuildable temporal chronicle projection for `access.scope`. */
  reconcileChronicle(access: VaultStorageAccess): Promise<{ reconciled: number; snapshot: string }> {
    return this.callWithAccess("reconcileChronicle", access);
  }

  searchFts(
    access: VaultStorageAccess,
    input: VaultFtsSearchInput,
  ): Promise<VaultHydratedChunk[]> {
    return this.callWithAccess("searchFts", access, { input });
  }

  chronicle(
    access: VaultStorageAccess,
    input: TimelineQueryInput,
    day?: DayQueryInput,
  ): Promise<ChronicleOutput> {
    return this.callWithAccess("chronicle", access, {
      input,
      ...(day ? { day } : {}),
    });
  }

  hydrateChunks(
    access: VaultStorageAccess,
    items: ReadonlyArray<{ chunkId: string; expectedHash?: string }>,
  ): Promise<VaultHydratedChunk[]> {
    return this.callWithAccess("hydrateChunks", access, { items });
  }

  getVocabulary(
    access: VaultStorageAccess,
    opts?: { prefix?: string; folded?: string; limit?: number },
  ): ReturnType<StorageHost["getVocabulary"]> {
    return this.callWithAccess("getVocabulary", access, { opts });
  }

  getExploreSummaries(
    access: VaultStorageAccess,
    opts?: { ids?: string[]; limit?: number; recordKind?: "page" },
  ): ReturnType<StorageHost["getExploreSummaries"]> {
    return this.callWithAccess("getExploreSummaries", access, { opts });
  }

  reconcileExploreGraph(
    access: VaultStorageAccess,
    opts?: { minScore?: number; forceFull?: boolean },
  ): ReturnType<StorageHost["reconcileExploreGraph"]> {
    return this.callWithAccess("reconcileExploreGraph", access, { opts });
  }

  exploreOverview(
    access: VaultStorageAccess,
    opts?: { limit?: number; maxEdges?: number },
  ): ReturnType<StorageHost["exploreOverview"]> {
    return this.callWithAccess("exploreOverview", access, { opts });
  }

  exploreLayout(
    access: VaultStorageAccess,
    request: LayoutCacheRequest,
  ): ReturnType<StorageHost["exploreLayout"]> {
    return this.callWithAccess("exploreLayout", access, { request });
  }

  exploreExpand(
    access: VaultStorageAccess,
    opts: { id: string; depth?: number; limit?: number; maxEdges?: number },
  ): ReturnType<StorageHost["exploreExpand"]> {
    return this.callWithAccess("exploreExpand", access, { opts });
  }

  exploreEdgeSummary(
    access: VaultStorageAccess,
    fromId: string,
    toId: string,
  ): ReturnType<StorageHost["exploreEdgeSummary"]> {
    return this.callWithAccess("exploreEdgeSummary", access, { fromId, toId });
  }

  exploreNodesPage(
    access: VaultStorageAccess,
    opts?: {
      offset?: number;
      limit?: number;
      minScore?: number;
      maxEdges?: number;
      liveMinScore?: number;
    },
  ): ReturnType<StorageHost["exploreNodesPage"]> {
    return this.callWithAccess("exploreNodesPage", access, { opts });
  }

  exploreClaimEgo(
    access: VaultStorageAccess,
    opts: { claimId: string; limit?: number; fromPageId?: string },
  ): ReturnType<StorageHost["exploreClaimEgo"]> {
    return this.callWithAccess("exploreClaimEgo", access, { opts });
  }

  exploreSharedClaims(
    access: VaultStorageAccess,
    fromId: string,
    toId: string,
    limit?: number,
  ): ReturnType<StorageHost["exploreSharedClaims"]> {
    return this.callWithAccess("exploreSharedClaims", access, { fromId, toId, limit });
  }

  exploreSnippets(
    access: VaultStorageAccess,
    sourceId: string,
    term: string,
    limit?: number,
  ): ReturnType<StorageHost["exploreSnippets"]> {
    return this.callWithAccess("exploreSnippets", access, { sourceId, term, limit });
  }

  listReadableTargets(
    access: VaultStorageAccess,
  ): ReturnType<StorageHost["listReadableTargets"]> {
    return this.callWithAccess("listReadableTargets", access);
  }

  listEvidenceAnchors(
    access: VaultStorageAccess,
    opts?: { recordId?: string; recordIds?: readonly string[] },
  ): Promise<EvidenceAnchorRow[]> {
    return this.callWithAccess("listEvidenceAnchors", access, { opts });
  }

  upsertEvidenceAnchors(
    access: VaultStorageAccess,
    anchors: ReadonlyArray<EvidenceAnchorRow>,
  ): Promise<void> {
    return this.callWithAccess<null>("upsertEvidenceAnchors", access, { anchors }).then(
      () => undefined,
    );
  }

  /**
   * Reconcile `evidence_anchors` in `state.sqlite`, resolving any `"library"` citations
   * through `libraryClient` (deduplicated per source) while `"vault"` anchors resolve in worker.
   */
  async reconcileAnchors(
    access: VaultStorageAccess,
    libraryClient?:
      | LibraryAnchorResolverLike
      | ((anchor: EvidenceAnchorRow) => Promise<AnchorTargetInfo> | AnchorTargetInfo),
    opts?: { recordId?: string },
  ): Promise<EvidenceAnchorRow[]> {
    const anchors = await this.listEvidenceAnchors(access, opts);
    const libTargets: Record<string, AnchorTargetInfo> = {};
    const cache = new Map<string, AnchorTargetInfo>();

    for (const anchor of anchors) {
      if (anchor.sourceKind !== "library") {
        continue;
      }
      const key = `${anchor.sourceId}|${anchor.path}`;
      let resolved = cache.get(key);
      if (!resolved) {
        if (typeof libraryClient === "function") {
          resolved = await libraryClient(anchor);
        } else if (libraryClient?.checkAnchorTarget && access.canReadLibrary === true) {
          resolved = await libraryClient.checkAnchorTarget(
            {
              sourceKind: "library",
              sourceId: anchor.sourceId,
              path: anchor.path,
              sha256: anchor.sha256,
              storeKey: access.storeKey,
              agentId: access.agentId,
              canReadLibrary: true,
            },
            access.assertCurrent,
          );
        } else {
          resolved = { reachable: false, exists: false, text: null, sha256: null };
        }
        cache.set(key, resolved);
      }
      libTargets[key] = resolved;
    }

    return this.callWithAccess("reconcileAnchors", access, {
      libraryTargets: libTargets,
      opts,
    });
  }

  logActivity(
    access: VaultStorageAccess,
    input: { action: string; summary: string; detail?: unknown },
  ): Promise<void> {
    return this.callWithAccess<null>("logActivity", access, { input }).then(() => undefined);
  }

  listActivity(
    access: VaultStorageAccess,
    opts?: { limit?: number; offset?: number },
  ): Promise<SessionActivityRow[]> {
    return this.callWithAccess("listActivity", access, { opts });
  }

  dispose(): Promise<void> {
    return this.transport.dispose();
  }
}
