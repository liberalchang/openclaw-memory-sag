import type { AnchorTargetInfo, EvidenceAnchorRow } from "../evidence/anchor.js";
import type { VaultBrowseQueryInput, VaultBrowseQueryResult, VaultRecentQueryInput, VaultRecentQueryResult } from "./browse-store.js";
import type { LibraryClientLike } from "../stores/stores.js";
import type { StoreChangedEvent, StoreClientLike } from "../stores/runtime.js";
import type { AnnotateInput, AnnotateOutput, AttachFileInput, AttachInput, AttachOutput, ConnectionsQueryInput, ConversationPlanInput, ConversationPlanOutput, CorrectInput, CreateRelationshipInput, CreateRelationshipOutput, EditBodyInput, EvidenceReadInput, ExtractSectionInput, ExtractSectionOutput, FinishConversationInput, FinishConversationOutput, MergeInput, MergeOutput, PublishBatchInput, PublishBatchOutput, RecallInput, RecallOutput, ReconcileEvidenceInput, ReconcileEvidenceOutput, RecordsQueryInput, RelinkInput, RelinkOutput, RememberInput, RememberOutput, SavePageInput, ScribeStatusOutput, SourceCheckInput, SourceCheckOutput, SupersedeInput, SupersedeOutput, UnmergeInput, VaultReceipt, VaultStorageAccess, VerifyInput, VerifyOutput, WithdrawInput } from "../vault/storage.js";
import type { OntologyViewInput, OntologyViewOutput } from "../ontology/view.js";
import type { LayoutCacheRequest } from "../explore/layout-cache.js";
import type { SessionActivityRow, StorageHost, VaultFtsSearchInput, VaultHydratedChunk } from "./host.js";
import type { ChronicleOutput, DayQueryInput, TimelineQueryInput } from "../chronicle/contract-types.js";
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
    checkAnchorTarget?(input: {
        sourceKind?: "vault" | "library";
        sourceId: string;
        path?: string;
        sha256?: string;
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }, assertCurrent?: () => void): Promise<AnchorTargetInfo> | AnchorTargetInfo;
};
/**
 * Main-thread RPC client for a Store's dedicated `Storage Worker`, bridging `VaultStorage`,
 * per-partition Contentless FTS5, `evidence_anchors`, `session_activity`, and `LiveState`.
 */
export declare class StorageClient implements StoreClientLike {
    [key: string]: unknown;
    readonly storeKey: string;
    readonly vaultId: string;
    private readonly transport;
    constructor(options: StorageClientOptions);
    /** Subscribe to worker `changed` notifications. */
    onChanged(listener: (event: StoreChangedEvent) => void): () => void;
    private callWithAccess;
    status(access: VaultStorageAccess): ReturnType<StorageHost["status"]>;
    savePage(access: VaultStorageAccess, input: SavePageInput): Promise<VaultReceipt>;
    remember(access: VaultStorageAccess, input: RememberInput): Promise<RememberOutput>;
    scribeStatus(access: VaultStorageAccess): Promise<ScribeStatusOutput>;
    planConversations(access: VaultStorageAccess, input: ConversationPlanInput): Promise<ConversationPlanOutput>;
    finishConversation(access: VaultStorageAccess, input: FinishConversationInput): Promise<FinishConversationOutput>;
    createRelationship(access: VaultStorageAccess, input: CreateRelationshipInput): Promise<CreateRelationshipOutput>;
    publishBatch(access: VaultStorageAccess, input: PublishBatchInput): Promise<PublishBatchOutput>;
    sourceCheck(access: VaultStorageAccess, input: SourceCheckInput): Promise<SourceCheckOutput>;
    annotate(access: VaultStorageAccess, input: AnnotateInput): Promise<AnnotateOutput>;
    relink(access: VaultStorageAccess, input: RelinkInput): Promise<RelinkOutput>;
    extractSection(access: VaultStorageAccess, input: ExtractSectionInput): Promise<ExtractSectionOutput>;
    reconcileEvidence(access: VaultStorageAccess, input: ReconcileEvidenceInput): Promise<ReconcileEvidenceOutput>;
    ontologyView(access: VaultStorageAccess, input?: OntologyViewInput): Promise<OntologyViewOutput>;
    editBody(access: VaultStorageAccess, input: EditBodyInput): Promise<VaultReceipt>;
    correct(access: VaultStorageAccess, input: CorrectInput): Promise<VaultReceipt>;
    withdraw(access: VaultStorageAccess, input: WithdrawInput): Promise<VaultReceipt>;
    supersede(access: VaultStorageAccess, input: SupersedeInput): Promise<SupersedeOutput>;
    mergePages(access: VaultStorageAccess, input: MergeInput): Promise<MergeOutput>;
    unmergePages(access: VaultStorageAccess, input: UnmergeInput): Promise<MergeOutput>;
    setRecall(access: VaultStorageAccess, input: RecallInput): Promise<RecallOutput>;
    verifyRecords(access: VaultStorageAccess, input: VerifyInput): Promise<VerifyOutput>;
    history(access: VaultStorageAccess, input?: {
        offset?: number;
        limit?: number;
        id?: string;
    }): Promise<ReturnType<StorageHost["history"]>>;
    mutation(access: VaultStorageAccess, requestId: string): Promise<ReturnType<StorageHost["mutation"]>>;
    record(access: VaultStorageAccess, input: {
        id: string;
        historical?: boolean;
    }): ReturnType<StorageHost["record"]>;
    records(access: VaultStorageAccess, input?: RecordsQueryInput): ReturnType<StorageHost["records"]>;
    browseRecords(access: VaultStorageAccess, input?: VaultBrowseQueryInput): Promise<VaultBrowseQueryResult>;
    listRecentRecords(access: VaultStorageAccess, input: VaultRecentQueryInput): Promise<VaultRecentQueryResult>;
    connections(access: VaultStorageAccess, input: ConnectionsQueryInput): ReturnType<StorageHost["connections"]>;
    attach(access: VaultStorageAccess, input: AttachInput): Promise<AttachOutput>;
    attachFile(access: VaultStorageAccess, input: AttachFileInput): Promise<AttachOutput>;
    evidenceRead(access: VaultStorageAccess, input: EvidenceReadInput): ReturnType<StorageHost["evidenceRead"]>;
    readRawFile(access: VaultStorageAccess, relPath: string): Promise<string>;
    syncIndex(access: VaultStorageAccess): ReturnType<StorageHost["syncIndex"]>;
    /** Reconcile the rebuildable temporal chronicle projection for `access.scope`. */
    reconcileChronicle(access: VaultStorageAccess): Promise<{
        reconciled: number;
        snapshot: string;
    }>;
    searchFts(access: VaultStorageAccess, input: VaultFtsSearchInput): Promise<VaultHydratedChunk[]>;
    chronicle(access: VaultStorageAccess, input: TimelineQueryInput, day?: DayQueryInput): Promise<ChronicleOutput>;
    hydrateChunks(access: VaultStorageAccess, items: ReadonlyArray<{
        chunkId: string;
        expectedHash?: string;
    }>): Promise<VaultHydratedChunk[]>;
    getVocabulary(access: VaultStorageAccess, opts?: {
        prefix?: string;
        folded?: string;
        limit?: number;
    }): ReturnType<StorageHost["getVocabulary"]>;
    getExploreSummaries(access: VaultStorageAccess, opts?: {
        ids?: string[];
        limit?: number;
        recordKind?: "page";
    }): ReturnType<StorageHost["getExploreSummaries"]>;
    reconcileExploreGraph(access: VaultStorageAccess, opts?: {
        minScore?: number;
        forceFull?: boolean;
    }): ReturnType<StorageHost["reconcileExploreGraph"]>;
    exploreOverview(access: VaultStorageAccess, opts?: {
        limit?: number;
        maxEdges?: number;
    }): ReturnType<StorageHost["exploreOverview"]>;
    exploreLayout(access: VaultStorageAccess, request: LayoutCacheRequest): ReturnType<StorageHost["exploreLayout"]>;
    exploreExpand(access: VaultStorageAccess, opts: {
        id: string;
        depth?: number;
        limit?: number;
        maxEdges?: number;
    }): ReturnType<StorageHost["exploreExpand"]>;
    exploreEdgeSummary(access: VaultStorageAccess, fromId: string, toId: string): ReturnType<StorageHost["exploreEdgeSummary"]>;
    exploreNodesPage(access: VaultStorageAccess, opts?: {
        offset?: number;
        limit?: number;
        minScore?: number;
        maxEdges?: number;
        liveMinScore?: number;
    }): ReturnType<StorageHost["exploreNodesPage"]>;
    exploreClaimEgo(access: VaultStorageAccess, opts: {
        claimId: string;
        limit?: number;
        fromPageId?: string;
    }): ReturnType<StorageHost["exploreClaimEgo"]>;
    exploreSharedClaims(access: VaultStorageAccess, fromId: string, toId: string, limit?: number): ReturnType<StorageHost["exploreSharedClaims"]>;
    exploreSnippets(access: VaultStorageAccess, sourceId: string, term: string, limit?: number): ReturnType<StorageHost["exploreSnippets"]>;
    listReadableTargets(access: VaultStorageAccess): ReturnType<StorageHost["listReadableTargets"]>;
    listEvidenceAnchors(access: VaultStorageAccess, opts?: {
        recordId?: string;
        recordIds?: readonly string[];
    }): Promise<EvidenceAnchorRow[]>;
    upsertEvidenceAnchors(access: VaultStorageAccess, anchors: ReadonlyArray<EvidenceAnchorRow>): Promise<void>;
    /**
     * Reconcile `evidence_anchors` in `state.sqlite`, resolving any `"library"` citations
     * through `libraryClient` (deduplicated per source) while `"vault"` anchors resolve in worker.
     */
    reconcileAnchors(access: VaultStorageAccess, libraryClient?: LibraryAnchorResolverLike | ((anchor: EvidenceAnchorRow) => Promise<AnchorTargetInfo> | AnchorTargetInfo), opts?: {
        recordId?: string;
    }): Promise<EvidenceAnchorRow[]>;
    logActivity(access: VaultStorageAccess, input: {
        action: string;
        summary: string;
        detail?: unknown;
    }): Promise<void>;
    listActivity(access: VaultStorageAccess, opts?: {
        limit?: number;
        offset?: number;
    }): Promise<SessionActivityRow[]>;
    dispose(): Promise<void>;
}
//# sourceMappingURL=client.d.ts.map