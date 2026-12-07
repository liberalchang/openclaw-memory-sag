import { type VaultAccess } from "../access.js";
import type { EvidenceAnchorRow } from "../evidence/anchor.js";
import type { LibraryClient } from "../library/client.js";
import type { LibraryFileSummary } from "../library/storage.js";
import type { StorageClient } from "../storage/client.js";
import type { FtsMatchMode } from "../storage/fts-utils.js";
import type { VaultFtsSearchInput } from "../storage/host.js";
import { type ReadableTarget } from "./match.js";
import { type Sag2SearchTrace } from "./sag2.js";
import { type Scorer, type ScorerBackend } from "./scorer.js";
export type FederatedSearchScope = "all" | "vault" | "library";
export type FederatedSearchMode = "fast" | "deep" | "match";
export type AnchorWarningBadge = {
    anchorId: string;
    recordId: string;
    sourceKind: "vault" | "library";
    sourceId: string;
    path: string;
    state: "missing" | "unverified";
    quote: string;
    label: string;
};
export type FederatedSearchHit = {
    chunkId: string;
    sourceKind: "vault" | "library";
    sourceId: string;
    title: string;
    heading: string;
    path: string;
    startLine: number;
    endLine: number;
    startByte?: number;
    endByte?: number;
    sourceHash?: string;
    sha256?: string;
    filename?: string;
    page?: number;
    sheet?: string;
    text: string;
    score: number;
    bm25?: number;
    supersededBy?: string;
    via?: string;
    hopFound?: number;
    protected?: boolean;
    viaTerms?: string[];
    contextBefore?: string[];
    contextAfter?: string[];
    hasEvidenceWarning?: boolean;
    anchorWarnings?: AnchorWarningBadge[];
};
export type FederatedSearchRequest = {
    query: string;
    scope?: FederatedSearchScope;
    mode?: FederatedSearchMode;
    ftsMode?: FtsMatchMode;
    kind?: string;
    type?: string;
    tag?: string;
    lifecycle?: string;
    assertionOrigin?: string;
    assertion_origin?: string;
    occurredAt?: string;
    occurred_at?: string;
    occurredAfter?: string;
    occurredBefore?: string;
    occurredAfterMs?: number;
    occurredBeforeMs?: number;
    dueAt?: string;
    due_at?: string;
    dueAfter?: string;
    dueBefore?: string;
    dueAfterMs?: number;
    dueBeforeMs?: number;
    includeHistory?: boolean;
    updatedAfterMs?: number;
    updatedBeforeMs?: number;
    limit?: number;
    offset?: number;
    candidateK?: number;
    seedK?: number;
    expansionTermLimit?: number;
    maxHops?: number;
    topK?: number;
    diversify?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    regex?: boolean;
    ignoreCase?: boolean;
    wholeWord?: boolean;
    beforeLines?: number;
    afterLines?: number;
    contextLines?: number;
};
export type FederatedSearchResult = {
    hits: FederatedSearchHit[];
    mode: FederatedSearchMode;
    scope: FederatedSearchScope;
    backend: ScorerBackend;
    degraded: boolean;
    degradedReason?: string;
    trace?: Sag2SearchTrace;
    hasMore?: boolean;
};
type GenericRawHit = {
    chunkId: string;
    sourceKind: "vault" | "library";
    sourceId?: string;
    title: string;
    heading?: string;
    path?: string;
    startLine?: number;
    endLine?: number;
    startByte?: number;
    endByte?: number;
    sourceHash?: string;
    sha256?: string;
    filename?: string;
    page?: number;
    sheet?: string;
    text?: string;
    score?: number;
    bm25?: number;
    supersededBy?: string;
};
export type FederatedSearchDeps = {
    storageClient?: Pick<StorageClient, "searchFts" | "getVocabulary" | "listReadableTargets" | "listEvidenceAnchors">;
    libraryClient?: Pick<LibraryClient, "searchFts" | "getVocabulary" | "listReadableTargets"> & {
        listFiles?: LibraryClient["listFiles"];
    };
    scorer?: Scorer;
    searchVault?: (access: VaultAccess, input: VaultFtsSearchInput) => Promise<ReadonlyArray<GenericRawHit>>;
    searchLibrary?: (input: {
        query: string;
        storeKey?: string;
        agentId?: string;
        mode?: FtsMatchMode;
        limit?: number;
        offset?: number;
        updatedAfterMs?: number;
        updatedBeforeMs?: number;
        canReadLibrary?: boolean;
    }) => Promise<ReadonlyArray<GenericRawHit>>;
    getVaultVocabulary?: (access: VaultAccess, opts?: {
        prefix?: string;
        folded?: string;
        limit?: number;
    }) => Promise<Array<{
        term: string;
        foldedTerm: string;
        df: number;
    }>>;
    getLibraryVocabulary?: (opts?: {
        prefix?: string;
        folded?: string;
        limit?: number;
        canReadLibrary?: boolean;
        storeKey?: string;
        agentId?: string;
    }) => Promise<Array<{
        term: string;
        foldedTerm: string;
        df: number;
    }>>;
    listVaultTargets?: (access: VaultAccess) => Promise<ReadableTarget[]>;
    listLibraryTargets?: (opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }) => Promise<ReadableTarget[]>;
    listLibraryFiles?: (opts?: {
        storeKey?: string;
        agentId?: string;
        canReadLibrary?: boolean;
    }) => Promise<Array<Pick<LibraryFileSummary, "filename" | "relPath" | "parseStatus">>>;
    lookupCorpusTitles?: (access: VaultAccess, includeLibrary: boolean) => Promise<string[]> | string[];
    listEvidenceAnchors?: (access: VaultAccess, opts?: {
        recordId?: string;
        recordIds?: readonly string[];
    }) => Promise<EvidenceAnchorRow[]>;
    getTotalChunks?: (access: VaultAccess, includeLibrary: boolean) => Promise<number>;
};
export declare function hasVaultOnlyFilters(req: FederatedSearchRequest): boolean;
/**
 * Cross-layer federated retrieval orchestrator unifying Vault (`StorageClient`)
 * and authorized shared Library (`LibraryClient`) across `fast`, `deep` (SAG2 V10),
 * and `match` modes, enforcing Vault-only filter exclusion and anchor warning badges.
 */
export declare class FederatedSearchEngine {
    private readonly deps;
    constructor(deps: FederatedSearchDeps);
    /**
     * Look up `missing` / `unverified` `evidence_anchors` warnings for Vault record IDs
     * while keeping cited Vault records `active` and recallable.
     */
    resolveAnchorWarnings(access: VaultAccess, recordIds: readonly string[]): Promise<Map<string, AnchorWarningBadge[]>>;
    private enrichVaultHitsWithWarnings;
    private resolveSearchFns;
    /** Execute federated `fast`, `deep`, or `match` search across authorized Vault & Library layers. */
    search(access: VaultAccess, req: FederatedSearchRequest): Promise<FederatedSearchResult>;
    private resolveTargetFns;
    private buildVaultInput;
    private buildLibraryInput;
    private runFastSearch;
    private runDeepSearch;
    private runMatchSearch;
}
export {};
//# sourceMappingURL=federated.d.ts.map