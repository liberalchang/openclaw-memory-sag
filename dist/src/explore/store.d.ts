import type { DatabaseSync } from "node:sqlite";
import { type ExploreCommunityEdge } from "./community.js";
import { type ExploreEdge, type ExploreSharedTerm, type ExploreTermInput } from "./graph.js";
export type ExploreGraphTables = {
    meta: string;
    edges: string;
    communities: string;
    members: string;
    communityEdges: string;
};
export declare const VAULT_EXPLORE_TABLES: ExploreGraphTables;
export declare const LIBRARY_EXPLORE_TABLES: ExploreGraphTables;
export type ExploreSummaryRow = {
    sourceId: string;
    title: string;
    terms: ExploreTermInput[];
    sourceHash: string;
    updatedMs: number;
    /** O-4 page model metadata (only populated for vault page rows). */
    recordType?: string;
    claimCount?: number;
};
export type ExplorePageLink = {
    pageId: string;
    claimId: string;
};
/** Vault-only O-4 page graph source; `null` means legacy document mode. */
export type ExplorePageGraphData = {
    pages: ExploreSummaryRow[];
    links: ExplorePageLink[];
    excludedClaimCount: number;
};
export type ExploreGraphStoreConfig = {
    tables: ExploreGraphTables;
    /** `null` means single-tenant Library-style tables without a partition column. */
    partition: string | null;
    idPrefix: "cluster:v:" | "cluster:l:";
    sourceKind: "vault" | "library";
    loadSummaries: (db: DatabaseSync) => ExploreSummaryRow[];
    countSummaries: (db: DatabaseSync) => number;
    /**
     * O-4 page model loader. Vault configs return `null` when
     * `vault_indexed_records` is empty so summary-only fixtures keep the
     * document model; Library configs omit it entirely.
     */
    loadPageGraph?: (db: DatabaseSync) => ExplorePageGraphData | null;
    /**
     * Cheap page-model probe used before the first reconcile (cold start), so the
     * overview already reports `page` and previews never list claims as nodes.
     */
    detectPageModel?: (db: DatabaseSync) => boolean;
    /** O-10 layout cache table; Library rows are ACL-keyed and never preheated. */
    layoutCacheTable?: "explore" | "library";
};
export type ExploreReconcileOptions = {
    minScore?: number;
    forceFull?: boolean;
    now?: number;
    /** O-10 preheat context supplied by the Vault host (ACL hash + all-scope alias). */
    layoutContext?: {
        aclHash16?: string;
        allScope?: boolean;
    };
};
export type ExploreReconcileResult = {
    graphVersion: number;
    nodeCount: number;
    edgeCount: number;
    communityCount: number;
    mode: "skipped" | "incremental" | "full";
    summaryFingerprint: string;
    summaryCount: number;
};
export type ExploreOverview = {
    graphVersion: number;
    summaryCount: number;
    nodeCount: number;
    edgeCount: number;
    communityCount: number;
    communities: Array<{
        id: string;
        label: string;
        memberCount: number;
        internalEdges: number;
        degree: number;
        topTerms: Array<{
            term: string;
            weight: number;
        }>;
        representativeId: string;
    }>;
    edges: ExploreCommunityEdge[];
    dirty: boolean;
    needsReconcile: boolean;
    coldStart: boolean;
    stale: boolean;
    degraded?: true;
    degradedReason?: "graph_indexing" | "stale_cache";
    hint?: string;
    /** O-4: `page` for real synced Vault stores, `document` for legacy fixtures. */
    graphModel?: "page" | "document";
    /** O-4: active claims intentionally excluded from the global graph. */
    excludedClaimCount?: number;
};
export type ExploreExpandedNode = {
    id: string;
    title: string;
    degree: number;
    recordKind?: "page" | "claim";
    recordType?: string;
    claimCount?: number;
};
export type ExploreExpandedGraph = {
    level: "subgraph";
    focusId: string;
    depth?: number;
    total: number;
    nodes: ExploreExpandedNode[];
    edges: ExploreEdge[];
};
export type ExploreEdgeSummary = {
    fromId: string;
    toId: string;
    score: number;
    terms: ExploreSharedTerm[];
    edgeKind?: "shared_claims" | "semantic";
    weight?: number;
};
export type ExploreSharedClaimRow = {
    id: string;
    title: string;
    claimKind?: string;
    assertionOrigin?: string;
    excerpt?: string;
    updatedAt?: string;
};
export type ExploreSharedClaimsResult = {
    total: number;
    claims: ExploreSharedClaimRow[];
};
export type ExplorePageNodeRow = {
    id: string;
    title: string;
    degree: number;
    recordKind: "page";
    recordType: string;
    claimCount: number;
};
export type ExploreNodesPage = {
    nodes: ExplorePageNodeRow[];
    edges: ExploreEdge[];
    total: number;
};
/** Reconcile one partition/library graph. All writes happen in one immediate transaction. */
export declare function reconcileExploreGraph(db: DatabaseSync, cfg: ExploreGraphStoreConfig, options?: ExploreReconcileOptions): ExploreReconcileResult;
/** O(1) dirty mark for the write hot path; never builds the graph. */
export declare function markExploreDirty(db: DatabaseSync, cfg: ExploreGraphStoreConfig, now?: number): void;
export type ExploreOverviewOptions = {
    limit?: number;
    maxEdges?: number;
};
/** Read the global community layer. Never triggers a build. */
export declare function queryExploreOverview(db: DatabaseSync, cfg: ExploreGraphStoreConfig, options?: ExploreOverviewOptions): ExploreOverview;
export type ExploreExpandOptions = {
    id: string;
    depth?: number;
    limit?: number;
    maxEdges?: number;
    /** Restrict expansion to allowed nodes before LIMIT/BFS (ACL at the storage boundary). */
    filterNode?: (id: string) => boolean;
};
/** Expand a cluster or a node's k-hop neighbourhood (depth <= 2, limit <= 80). */
export declare function queryExploreExpand(db: DatabaseSync, cfg: ExploreGraphStoreConfig, options: ExploreExpandOptions): ExploreExpandedGraph;
/** Point-read one stored edge by its two endpoints. */
export declare function queryExploreEdge(db: DatabaseSync, cfg: ExploreGraphStoreConfig, fromId: string, toId: string): ExploreEdgeSummary | null;
export type ExploreNodesPageOptions = {
    offset?: number;
    limit?: number;
    minScore?: number;
    maxEdges?: number;
    /**
     * O-4: serve an explicit threshold below the persisted adaptive threshold by
     * recomputing page edges live for a small page set. Never writes the tables.
     */
    liveMinScore?: number;
};
/**
 * O-4 node layer: paginate the precomputed page graph directly so small stores
 * and the large-store LOD share the same page-only projection.
 */
export declare function queryExploreNodesPage(db: DatabaseSync, cfg: ExploreGraphStoreConfig, options?: ExploreNodesPageOptions): ExploreNodesPage;
/** Vault store config bound to one partition. */
export declare function vaultExploreStoreConfig(partition: string): ExploreGraphStoreConfig;
/** Library store config (no partition column, `cluster:l:` prefixes). */
export declare function libraryExploreStoreConfig(): ExploreGraphStoreConfig;
export declare function reconcileVaultExploreGraph(db: DatabaseSync, partition: string, options?: ExploreReconcileOptions): ExploreReconcileResult;
export declare function queryVaultExploreOverview(db: DatabaseSync, partition: string, options?: ExploreOverviewOptions): ExploreOverview;
export declare function queryVaultExploreExpand(db: DatabaseSync, partition: string, options: ExploreExpandOptions): ExploreExpandedGraph;
export declare function queryVaultExploreEdge(db: DatabaseSync, partition: string, fromId: string, toId: string): ExploreEdgeSummary | null;
/** Paginate the precomputed Vault page graph (O-4 node layer). */
export declare function queryVaultExploreNodesPage(db: DatabaseSync, partition: string, options?: ExploreNodesPageOptions): ExploreNodesPage;
/**
 * Shared active claims between two pages, ordered by claim `updated_at` desc.
 * Reads the O-4 link index plus the Browse projection; never scans the Vault.
 */
export declare function queryVaultPageSharedClaims(db: DatabaseSync, partition: string, pageA: string, pageB: string, limit?: number): ExploreSharedClaimsResult;
export type ExploreClaimEgoOptions = {
    claimId: string;
    limit?: number;
    fromPageId?: string;
};
export type ExploreClaimEgoNode = {
    id: string;
    title: string;
    degree: number;
    recordKind: "page" | "claim";
    recordType?: string;
    claimCount?: number;
};
export type ExploreClaimEgoEdge = {
    from: string;
    to: string;
    score: number;
    terms: ExploreSharedTerm[];
    edgeKind: "claim_entity" | "claim_relation" | "shared_pages" | "shared_claims" | "semantic";
    weight?: number;
    relation?: string;
};
export type ExploreClaimEgoGraph = {
    nodes: ExploreClaimEgoNode[];
    edges: ExploreClaimEgoEdge[];
    total: number;
    returnPageId?: string;
};
/**
 * O-5: one-hop ego graph around an active claim, assembled from index SQL only.
 * Tiers: direct pages (claim_entity), explicit relations (claim_relation), shared
 * pages (shared_pages), and semantic fallback for an isolated claim. The node
 * list is hard-capped at `limit` (≤30) and induced edges at 60.
 */
export declare function queryVaultClaimEgo(db: DatabaseSync, partition: string, options: ExploreClaimEgoOptions): ExploreClaimEgoGraph;
export declare function markVaultExploreDirty(db: DatabaseSync, partition: string, now?: number): void;
//# sourceMappingURL=store.d.ts.map