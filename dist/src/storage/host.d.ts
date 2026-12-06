import type { DatabaseSync } from "node:sqlite";
import { type AnchorTargetInfo, type EvidenceAnchorRow } from "../evidence/anchor.js";
import { buildExploreSummary } from "../text/tokenizer.js";
import type { ChronicleOutput, DayQueryInput, TimelineQueryInput } from "../chronicle/contract-types.js";
import { type LoadedRecord } from "../vault/model.js";
import { VaultStorage, type AttachFileInput, type AttachInput, type AnnotateInput, type AnnotateOutput, type ConnectionsQueryInput, type ConversationPlanInput, type ConversationPlanOutput, type CorrectInput, type CreateRelationshipInput, type CreateRelationshipOutput, type EditBodyInput, type EvidenceReadInput, type ExtractSectionInput, type ExtractSectionOutput, type FinishConversationInput, type FinishConversationOutput, type MergeInput, type MergeOutput, type PublishBatchInput, type PublishBatchOutput, type RecallInput, type RecallOutput, type ReconcileEvidenceInput, type ReconcileEvidenceOutput, type RecordsQueryInput, type RelinkInput, type RelinkOutput, type RememberInput, type SavePageInput, type ScribeStatusOutput, type SourceCheckInput, type SourceCheckOutput, type SupersedeInput, type SupersedeOutput, type UnmergeInput, type VaultStorageAccess, type VerifyInput, type VerifyOutput, type WithdrawInput } from "../vault/storage.js";
import { type ExploreClaimEgoGraph, type ExploreEdgeSummary, type ExploreExpandedGraph, type ExploreNodesPage, type ExploreOverview, type ExploreReconcileResult, type ExploreSharedClaimsResult } from "../explore/store.js";
import { type LayoutCacheRequest } from "../explore/layout-cache.js";
import type { ExploreLayoutPayload } from "../explore/layout.js";
import { type VaultBrowseQueryInput, type VaultBrowseQueryResult, type VaultRecentQueryInput, type VaultRecentQueryResult } from "./browse-store.js";
import type { OntologyViewInput, OntologyViewOutput } from "../ontology/view.js";
import { type FtsMatchMode } from "./fts-utils.js";
export type StorageHostOptions = {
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
    onChanged?: (event: {
        storeKey: string;
        scope?: string;
        reason?: string;
        payload?: unknown;
    }) => void;
};
export type VaultFtsSearchInput = {
    query: string;
    mode?: FtsMatchMode;
    kind?: string;
    type?: string;
    tag?: string;
    lifecycle?: string;
    assertionOrigin?: string;
    occurredAfterMs?: number;
    occurredBeforeMs?: number;
    dueAfterMs?: number;
    dueBeforeMs?: number;
    updatedAfterMs?: number;
    updatedBeforeMs?: number;
    groupBySourceId?: boolean;
    includeHistory?: boolean;
    limit?: number;
    offset?: number;
};
export type VaultHydratedChunk = {
    chunkId: string;
    sourceKind: "vault";
    sourceId: string;
    title: string;
    heading: string;
    path: string;
    startLine: number;
    endLine: number;
    startByte: number;
    endByte: number;
    sourceHash: string;
    text: string;
    score?: number;
    bm25?: number;
    supersededBy?: string;
};
export type SessionActivityRow = {
    id: number;
    partition: string;
    agentId: string;
    sessionId?: string;
    sessionKey?: string;
    source: string;
    action: string;
    summary: string;
    detail?: unknown;
    createdAt: string;
};
/**
 * Worker-side Store coordinator wrapping `VaultStorage`, lazy per-partition Contentless FTS5
 * indexing, `evidence_anchors`, `session_activity`, and 150ms coalesced `LiveState` watching.
 */
export declare class StorageHost {
    readonly storeKey: string;
    readonly vaultId: string;
    readonly db: DatabaseSync;
    readonly vault: VaultStorage;
    private readonly vaultDir;
    private readonly chunkChars;
    private readonly overlapChars;
    private readonly liveState;
    private readonly onChanged?;
    private readonly dirtyPartitions;
    private readonly syncedPartitions;
    private readonly partitionDirStamps;
    private readonly partitionOntologies;
    private readonly scanner;
    constructor(options: StorageHostOptions);
    private emitChanged;
    private recordActivityRow;
    /**
     * Cheap (<0.3ms) directory-tree freshness stamp for a partition. Only `lstat`s directories
     * (never `.md` files) so externally written/removed records trigger a resync without the
     * 150ms `LiveState` debounce.
     */
    private computePartitionDirStamp;
    private syncIfNeeded;
    /** Incrementally sync Contentless FTS5, vocab, DF, explore, and `evidence_anchors` for `access.scope`. */
    syncIndex(access: VaultStorageAccess): Promise<{
        indexedRecords: number;
        removedRecords: number;
    }>;
    /**
     * Read the temporal chronicle for `access.scope`: sync the derived index, rescan so
     * externally written records are visible, then reconcile and query inside one transaction.
     * Read-only: never triggers Git or writes Markdown.
     */
    chronicle(access: VaultStorageAccess, input: TimelineQueryInput, day?: DayQueryInput): Promise<ChronicleOutput>;
    /** Forward `VaultStorage.status()`. */
    status(access: VaultStorageAccess): Promise<{
        vaultId: string;
        scope: string;
        writesEnabled: boolean;
        pendingMutations: number;
        conflictMutations: number;
        ontologyFingerprint: string;
        git: import("../vault/git-history.js").GitStatusSnapshot;
        recordCounts: {
            total: number;
            active: number;
        };
        issues: import("../vault/scanner.js").ScanIssue[];
    }>;
    /**
     * Reconcile the rebuildable temporal chronicle projection for `access.scope`.
     * Scans the partition, applies lifecycle guards, then rewrites changed date rows
     * in one immediate transaction. Never writes Markdown or triggers Git.
     */
    reconcileChronicle(access: VaultStorageAccess): Promise<{
        reconciled: number;
        snapshot: string;
    }>;
    /** Publish a page and update FTS5, `evidence_anchors`, and `session_activity`. */
    savePage(access: VaultStorageAccess, input: SavePageInput): Promise<import("../vault/storage.js").VaultReceipt>;
    /** Remember claims and update FTS5, `evidence_anchors`, and `session_activity`. */
    remember(access: VaultStorageAccess, input: RememberInput): Promise<import("../vault/storage.js").RememberOutput>;
    /** List conversation-scribe checkpoints for a private scope (read-only). */
    scribeStatus(access: VaultStorageAccess): Promise<ScribeStatusOutput>;
    /** Plan in-scope conversation sources against saved checkpoints (read-only). */
    planConversations(access: VaultStorageAccess, input: ConversationPlanInput): Promise<ConversationPlanOutput>;
    /** Finish a conversation window and refresh derived indexes on a fresh publication. */
    finishConversation(access: VaultStorageAccess, input: FinishConversationInput): Promise<FinishConversationOutput>;
    /** Create an evidenced Relationship and refresh derived indexes after a published change. */
    createRelationship(access: VaultStorageAccess, input: CreateRelationshipInput): Promise<CreateRelationshipOutput>;
    /** Publish a batch atomically and refresh derived indexes after a published change. */
    publishBatch(access: VaultStorageAccess, input: PublishBatchInput): Promise<PublishBatchOutput>;
    /** Read the last batch receipt for a source identity without changing state. */
    sourceCheck(access: VaultStorageAccess, input: SourceCheckInput): Promise<SourceCheckOutput>;
    /** Annotate metadata and refresh derived indexes after a published change. */
    annotate(access: VaultStorageAccess, input: AnnotateInput): Promise<AnnotateOutput>;
    /** Move one section and refresh derived indexes after a published change. */
    extractSection(access: VaultStorageAccess, input: ExtractSectionInput): Promise<ExtractSectionOutput>;
    /** Replace or preview a page evidence set and refresh indexes after a published change. */
    reconcileEvidence(access: VaultStorageAccess, input: ReconcileEvidenceInput): Promise<ReconcileEvidenceOutput>;
    /** Plan or apply zero-model claim relinking and refresh indexes after published links. */
    relink(access: VaultStorageAccess, input: RelinkInput): Promise<RelinkOutput>;
    /** Read-only ontology projection; never mutates or syncs indexes. */
    ontologyView(access: VaultStorageAccess, input?: OntologyViewInput): Promise<OntologyViewOutput>;
    /** Edit page body and update FTS5, `evidence_anchors`, and `session_activity`. */
    editBody(access: VaultStorageAccess, input: EditBodyInput): Promise<import("../vault/storage.js").VaultReceipt>;
    /** Correct a claim/relationship and update FTS5, `history_fts`, `evidence_anchors`, and activity. */
    correct(access: VaultStorageAccess, input: CorrectInput): Promise<import("../vault/storage.js").VaultReceipt>;
    /** Withdraw a record and prune it from FTS5, `history_fts`, and `evidence_anchors`. */
    withdraw(access: VaultStorageAccess, input: WithdrawInput): Promise<import("../vault/storage.js").VaultReceipt>;
    /** Supersede claims and refresh derived indexes after a published change. */
    supersede(access: VaultStorageAccess, input: SupersedeInput): Promise<SupersedeOutput>;
    /** Merge pages and refresh derived indexes after a published change. */
    mergePages(access: VaultStorageAccess, input: MergeInput): Promise<MergeOutput>;
    /** Unmerge a page and refresh derived indexes after a published change. */
    unmergePages(access: VaultStorageAccess, input: UnmergeInput): Promise<MergeOutput>;
    /** Set or clear recall metadata and refresh derived indexes after a published change. */
    setRecall(access: VaultStorageAccess, input: RecallInput): Promise<RecallOutput>;
    /** Read-only structural record verification. */
    verifyRecords(access: VaultStorageAccess, input: VerifyInput): Promise<VerifyOutput>;
    history(access: VaultStorageAccess, input?: {
        offset?: number;
        limit?: number;
        id?: string;
    }): {
        git: import("../vault/git-history.js").GitStatusSnapshot;
        entries: Array<{
            sequence: number;
            id: string;
            provenance: string;
            at: string;
            path: string;
            revision: number;
            hash: string;
        }>;
        mutations: import("../vault/storage.js").VaultReceipt[];
        nextOffset: number | null;
    };
    mutation(access: VaultStorageAccess, requestId: string): {
        receipt: import("../vault/storage.js").VaultReceipt | null;
        files: Array<{
            path: string;
            before: string | null;
            proposed: string;
            displaced: string | null;
        }>;
    };
    record(access: VaultStorageAccess, input: {
        id: string;
        historical?: boolean;
    }): Promise<{
        record: LoadedRecord | null;
        issues: import("../vault/scanner.js").ScanIssue[];
    }>;
    records(access: VaultStorageAccess, input?: RecordsQueryInput): Promise<{
        records: LoadedRecord[];
        total: number;
        offset: number;
        nextOffset: number | null;
        facets: {
            kinds: Record<string, number>;
            origins: Record<string, number>;
        };
        issues: import("../vault/scanner.js").ScanIssue[];
    }>;
    /**
     * Query the derived browse projection for Browse reads (no full-partition scan). Syncs first so
     * the projection reflects on-disk records.
     */
    browseRecords(access: VaultStorageAccess, input?: VaultBrowseQueryInput): Promise<VaultBrowseQueryResult>;
    /** Query active Vault records for the cross-source Recent timeline with keyset continuation. */
    listRecentRecords(access: VaultStorageAccess, input: VaultRecentQueryInput): Promise<VaultRecentQueryResult>;
    private loadPartitionOntology;
    connections(access: VaultStorageAccess, input: ConnectionsQueryInput): Promise<{
        connections: Array<{
            direction: string;
            id: string;
            kind: import("../vault/model.js").RecordKind;
            type: string;
            title: string;
            label?: string;
        }>;
        total: number;
        offset: number;
        nextOffset: number | null;
    }>;
    attach(access: VaultStorageAccess, input: AttachInput): Promise<import("../vault/storage.js").AttachOutput>;
    attachFile(access: VaultStorageAccess, input: AttachFileInput): Promise<import("../vault/storage.js").AttachOutput>;
    evidenceRead(access: VaultStorageAccess, input: EvidenceReadInput): Promise<{
        record: {
            id: string;
            revision: number;
            hash: string;
        };
        source: {
            filename: string;
            sha256: string;
            sourceKind: "vault" | "library";
        };
        range: {
            startLine: number;
            endLine: number;
        };
        text: string;
        offset: number;
        verification: {
            hashMatches: boolean;
            rangeValid: boolean;
        };
    }>;
    readRawFile(access: VaultStorageAccess, relPath: string): Promise<string>;
    /** Hydrate Vault chunks after verifying current disk SHA-256; skips stale hits and marks dirty. */
    hydrateChunks(access: VaultStorageAccess, items: ReadonlyArray<{
        chunkId: string;
        expectedHash?: string;
    }>): VaultHydratedChunk[];
    /** Search per-partition Contentless FTS5 with optional subset temp-table BM25 and SHA-256 hydration. */
    searchFts(access: VaultStorageAccess, input: VaultFtsSearchInput): Promise<VaultHydratedChunk[]>;
    /** Return partition-scoped `retrieval_vocabulary` and DF statistics. */
    getVocabulary(access: VaultStorageAccess, opts?: {
        prefix?: string;
        folded?: string;
        limit?: number;
    }): Promise<Array<{
        term: string;
        foldedTerm: string;
        df: number;
    }>>;
    /** Return Explore summaries for records in the authorized partition (all, by id, or Top-N). */
    getExploreSummaries(access: VaultStorageAccess, opts?: {
        ids?: string[];
        limit?: number;
        recordKind?: "page";
    }): Promise<Array<{
        sourceId: string;
        title: string;
        terms: Array<{
            term: string;
            weight: number;
        }>;
    }>>;
    /** Rebuild the Vault Explore graph projection for `access.scope` (maintenance or small-library lazy build). */
    reconcileExploreGraph(access: VaultStorageAccess, opts?: {
        minScore?: number;
        forceFull?: boolean;
    }): Promise<ExploreReconcileResult>;
    /**
     * O-10 read-through layout cache. The service supplies the already
     * ACL-filtered visible nodes/edges plus a normalized view key; a hit is an
     * index point read, a miss computes once and stores with a 64-row LRU cap.
     */
    exploreLayout(access: VaultStorageAccess, request: LayoutCacheRequest): Promise<ExploreLayoutPayload>;
    /** Read the precomputed Vault community layer; never builds the graph. */
    exploreOverview(access: VaultStorageAccess, opts?: {
        limit?: number;
        maxEdges?: number;
    }): Promise<ExploreOverview>;
    /** Expand a Vault cluster or a node's bounded neighbourhood from the projection. */
    exploreExpand(access: VaultStorageAccess, opts: {
        id: string;
        depth?: number;
        limit?: number;
        maxEdges?: number;
    }): Promise<ExploreExpandedGraph>;
    /** Point-read one precomputed Vault edge. */
    exploreEdgeSummary(access: VaultStorageAccess, fromId: string, toId: string): Promise<ExploreEdgeSummary | null>;
    /** Paginate the precomputed Vault page graph (O-4 node layer). */
    exploreNodesPage(access: VaultStorageAccess, opts?: {
        offset?: number;
        limit?: number;
        minScore?: number;
        maxEdges?: number;
        liveMinScore?: number;
    }): Promise<ExploreNodesPage>;
    /** O-5 one-hop ego graph around an active claim. */
    exploreClaimEgo(access: VaultStorageAccess, opts: {
        claimId: string;
        limit?: number;
        fromPageId?: string;
    }): Promise<ExploreClaimEgoGraph>;
    /** Shared active claims between two Vault pages, for the O-4 evidence drawer. */
    exploreSharedClaims(access: VaultStorageAccess, fromId: string, toId: string, limit?: number): Promise<ExploreSharedClaimsResult>;
    /**
     * Read-only co-occurrence evidence: return up to `limit` chunks of one
     * partition-scoped source whose body/heading/title match `term`.
     */
    exploreSnippets(access: VaultStorageAccess, sourceId: string, term: string, limit?: number): Promise<VaultHydratedChunk[]>;
    /** Return authorized readable Vault Markdown files for exact/regex `match` search. */
    listReadableTargets(access: VaultStorageAccess): Promise<Array<{
        id: string;
        sourceKind: "vault";
        path: string;
        relPath: string;
        title: string;
    }>>;
    /** List `evidence_anchors` rows in the caller's authorized partition. */
    listEvidenceAnchors(access: VaultStorageAccess, opts?: {
        recordId?: string;
        recordIds?: readonly string[];
    }): EvidenceAnchorRow[];
    /** Insert or update `evidence_anchors` rows in `state.sqlite` for `access.scope`. */
    upsertEvidenceAnchors(access: VaultStorageAccess, anchors: ReadonlyArray<EvidenceAnchorRow>): void;
    /**
     * Reconcile `evidence_anchors` for `access.scope`, reading `"vault"` artifacts via
     * `PublicationFiles` (enforcing full ancestor-directory `realpath` containment) and
     * applying `libraryTargets` for `"library"` anchors.
     */
    reconcileAnchors(access: VaultStorageAccess, libraryTargets?: Record<string, AnchorTargetInfo>, opts?: {
        recordId?: string;
    }): Promise<EvidenceAnchorRow[]>;
    /** Append a `session_activity` audit row in `state.sqlite`. */
    logActivity(access: VaultStorageAccess, input: {
        action: string;
        summary: string;
        detail?: unknown;
    }): void;
    /** Query `session_activity` rows strictly within `access.scope`. */
    listActivity(access: VaultStorageAccess, opts?: {
        limit?: number;
        offset?: number;
    }): SessionActivityRow[];
    /** Close `LiveState` watchers and SQLite handle cleanly. */
    close(): Promise<void>;
}
export { buildExploreSummary };
//# sourceMappingURL=host.d.ts.map