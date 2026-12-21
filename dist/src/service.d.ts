import type { FeatureEventEmitter, FeatureHandlers } from "openclaw/plugin-sdk/feature-plugin";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { type HostLookup } from "./client/network-policy.js";
import { type MemorySagConfig } from "./config/schema.js";
import type { ContractOutput, FullOutputContract } from "./contract.js";
import { type ExploreSharedTerm } from "./explore/graph.js";
import type { ExploreClaimEgoGraph, ExploreExpandedGraph, ExploreOverview } from "./explore/store.js";
import type { ExploreLayoutPayload } from "./explore/layout.js";
import type { EvidenceAnchorRow } from "./evidence/anchor.js";
import { LibraryClient } from "./library/client.js";
import type { LibraryExploreOverview } from "./library/storage.js";
import { type LifecycleSnapshot } from "./lifecycle.js";
import { FederatedSearchEngine } from "./retrieval/federated.js";
import { type Scorer } from "./retrieval/scorer.js";
import { Stores } from "./stores/stores.js";
import type { ScanIssue } from "./vault/scanner.js";
/** Observable startup-event delivery counters (regression tests and diagnostics). */
export type ChangeEventDeliveryStats = {
    /** True once the plugin Gateway service `start()` has completed. */
    ready: boolean;
    /** Events currently held in the pre-ready queue. */
    queued: number;
    /** Events successfully handed to the host feature event emitter. */
    emitted: number;
    /** Events discarded (queue overflow, emitter failure, or teardown). */
    dropped: number;
};
export type CreateMemorySagServiceOptions = {
    /** Optional DNS lookup override (primarily for SSRF unit tests). */
    lookup?: HostLookup;
};
export type MemorySagService = {
    stores: Stores;
    libraryClient: LibraryClient;
    federated: FederatedSearchEngine;
    handlers: FeatureHandlers<FullOutputContract>;
    getScorer: () => Scorer;
    getConfig: () => MemorySagConfig;
    getChangeEventStats: () => ChangeEventDeliveryStats;
    getLifecycleState: () => LifecycleSnapshot;
    dispose: () => Promise<void>;
};
/**
 * Project lifecycle replacement/merge chain metadata into optional list-summary fields.
 * Malformed metadata is ignored so existing summaries stay byte-identical when absent.
 */
export declare function recordLifecycleFields(metadata: Record<string, unknown>): {
    supersededBy?: string;
    mergedInto?: string;
    mergedFrom?: string[];
};
/** A Vault record as the records summaries read it; migrated records may miss fields. */
export type RecordOutputSource = {
    id?: unknown;
    title?: unknown;
    kind?: unknown;
    type?: unknown;
    path?: unknown;
    lifecycle?: unknown;
    revision?: unknown;
    hash?: unknown;
    metadata?: unknown;
    body?: unknown;
};
/**
 * Project every field the `records` and `records_detail` contracts require the same way. Older
 * or migrated records can miss metadata timestamps or carry malformed values, and a missing
 * required field would fail the host's output-schema check; each field falls back to a value of
 * its contract type. Timestamps prefer `recorded_at`, then `created_at`, then `updated_at`, and
 * are always strings.
 */
export declare function recordOutputFields(record: RecordOutputSource): {
    supersededBy?: string;
    mergedInto?: string;
    mergedFrom?: string[];
    dueAt?: string | undefined;
    occurredAt?: string | undefined;
    assertionOrigin?: string | undefined;
    claimKind?: string | undefined;
    id: string;
    title: string;
    kind: "page" | "claim" | "relationship";
    type: string;
    path: string;
    lifecycle: string;
    revision: number;
    hash: string;
    updatedAt: string;
    recordedAt: string;
    aliases: string[];
    tags: string[];
};
/** Assemble one bounded `records` page from scanned records and their anchors. */
export declare function buildRecordsListOutput(records: ReadonlyArray<RecordOutputSource>, anchors: readonly EvidenceAnchorRow[], meta: {
    total: number;
    offset: number;
    facets: ContractOutput<"records">["facets"];
    issues: ScanIssue[];
}): ContractOutput<"records">;
export type RecordsDetailEntry = {
    record: RecordOutputSource;
    primitive: string;
};
/** Assemble one bounded `records_detail` page, including truncated bodies. */
export declare function buildRecordsDetailOutput(entries: ReadonlyArray<RecordsDetailEntry>, anchors: readonly EvidenceAnchorRow[], meta: {
    vaultId: string | null;
    offset: number;
    limit: number;
    facets: ContractOutput<"records_detail">["facets"];
    issues: ScanIssue[];
    /** When true, `entries` is already the current page (skip the `.slice()`). */
    preSliced?: boolean;
    /** Exact total matching the filters, when the caller paginated in SQL. */
    total?: number;
}): ContractOutput<"records_detail">;
/** Sort, truncate, paginate, and budget one `recent` page. */
export declare function buildRecentOutput(items: ReadonlyArray<ContractOutput<"recent">["items"][number]>, meta: {
    initialized: boolean;
    vaultId: string | null;
    offset: number;
    limit: number;
}): ContractOutput<"recent">;
type ExploreScopeValue = "all" | "vault" | "library";
/**
 * Whether an Explore overview should be rebuilt inside the read path.
 * Cold projections may warm up to 2000 records; an existing projection is only
 * refreshed while <=500 records, so 501-2000 dirty stores keep the stale view.
 */
export declare function shouldSynchronouslyReconcileExplore(overview: {
    graphVersion: number;
    dirty: boolean;
    summaryCount: number;
}): boolean;
export type ExploreClusterSource = {
    sourceKind: "vault" | "library";
    overview: ExploreOverview | LibraryExploreOverview;
};
export type ExploreViewNode = {
    id: string;
    sourceKind: "vault" | "library";
    title: string;
    degree: number;
    nodeKind?: "node" | "cluster";
    memberCount?: number;
    communityId?: string;
    topTerms?: string[];
    recordKind?: "page" | "claim" | "library" | "cluster";
    recordType?: string;
    claimCount?: number;
};
export type ExploreViewEdge = {
    from: string;
    to: string;
    score: number;
    terms: ExploreSharedTerm[];
    weight?: number;
    edgeKind?: "shared_claims" | "semantic" | "claim_entity" | "claim_relation" | "shared_pages";
    relation?: string;
};
export type ExploreGraphViewPayload = {
    scope: ExploreScopeValue;
    nodes: ExploreViewNode[];
    edges: ExploreViewEdge[];
    total: number;
    offset: number;
    nextOffset: number | null;
    level?: "nodes" | "clusters" | "subgraph" | "ego";
    focusId?: string;
    depth?: number;
    returnPageId?: string;
    graphVersion?: number;
    totalRecords?: number;
    graphModel?: "page" | "document";
    excludedClaimCount?: number;
    effectiveMinScore?: number;
    degraded?: boolean;
    degradedReason?: "budget_capped" | "graph_indexing" | "stale_cache";
    hint?: string;
    layout?: ExploreLayoutPayload;
    [key: string]: unknown;
};
export declare function emptyExploreGraph(scope: ExploreScopeValue): ExploreGraphViewPayload;
/** Map a stored O-5 ego graph into the bounded `explore` output contract. */
export declare function buildExploreClaimEgoPayload(scope: ExploreScopeValue, claimId: string, ego: ExploreClaimEgoGraph): ExploreGraphViewPayload;
/**
 * Merge Vault/Library community layers into one bounded `level: "clusters"`
 * payload. Both sources share a hard 200-node / 300-edge ceiling; a two-source
 * `scope: "all"` view keeps the Vault share proportional but never starves the
 * Library when it has visible communities.
 */
export declare function buildExploreClusterPayload(scope: ExploreScopeValue, sources: ReadonlyArray<ExploreClusterSource>, options: {
    offset: number;
    limit: number;
    maxEdges?: number;
    minScore?: number;
}): ExploreGraphViewPayload;
/** Map one bounded `exploreExpand` result into the `level: "subgraph"` contract shape. */
export declare function buildExploreSubgraphPayload(scope: ExploreScopeValue, sourceKind: "vault" | "library", expanded: ExploreExpandedGraph, minScore?: number): ExploreGraphViewPayload;
/**
 * Create the full `memory-sag` plugin service wiring `Stores`, `LibraryClient`,
 * `StorageClient`, dynamic `Scorer`, `FederatedSearchEngine`, all 20 `sag_*` tools,
 * all 15 Control UI operator actions, `MemoryCapability`, `LearnContribution`,
 * both `before_prompt_build` hooks, and `apiVersion: 2` service lifecycle.
 */
export declare function createMemorySagService(api: OpenClawPluginApi, events?: FeatureEventEmitter<FullOutputContract>, options?: CreateMemorySagServiceOptions): MemorySagService;
export {};
//# sourceMappingURL=service.d.ts.map