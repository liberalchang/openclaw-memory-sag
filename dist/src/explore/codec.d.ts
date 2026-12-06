/**
 * O-9 compact wire codec for Explore graph payloads.
 *
 * Browser-safe (zero `node:*` imports) so both `src/service.ts` and the
 * Control UI (`src/control-ui/views/explore-view.ts`) share one encoder and
 * decoder. The compact form keeps the host-JSON budget flat by indexing nodes
 * and dropping per-edge `terms`, which are fetched on demand via
 * `explore_evidence`.
 *
 * Node tuple (5 elements): `[id, tag, title, degree, meta?]`
 *   tag  — "vp" vault page, "vc" vault cluster, "vm" vault claim,
 *          "ll" library file, "lc" library cluster.
 *   meta — omitted when default; clusters carry `memberCount` (integer),
 *          pages carry `"<recordType>:<claimCount>"`.
 *
 * Edge tuple (3 or 4 elements): `[fromIdx, toIdx, score]` or
 * `[fromIdx, toIdx, score, weightTag]`
 *   weightTag — "c:<n>" shared_claims, "s:<n>" weighted semantic,
 *               "e:<n>" claim_entity, "r:<relation>" claim_relation,
 *               "p:<n>" shared_pages.
 *
 * `terms` is never inlined: the Control UI requests it on demand.
 */
import type { ExploreLayoutPayload } from "./layout.js";
export type ExploreScopeValue = "all" | "vault" | "library";
export type ExploreLevelValue = "nodes" | "clusters" | "subgraph" | "ego";
export type ExploreEdgeKindValue = "shared_claims" | "semantic" | "claim_entity" | "claim_relation" | "shared_pages";
export type ExploreDegradedReason = "budget_capped" | "graph_indexing" | "stale_cache";
export type ExploreRecordKind = "page" | "claim" | "library" | "cluster";
export type FullExploreNode = {
    id: string;
    sourceKind: "vault" | "library";
    title: string;
    degree: number;
    nodeKind?: "node" | "cluster";
    memberCount?: number;
    communityId?: string;
    topTerms?: string[];
    recordKind?: ExploreRecordKind;
    recordType?: string;
    claimCount?: number;
};
export type FullExploreEdge = {
    from: string;
    to: string;
    score: number;
    terms?: ReadonlyArray<{
        term: string;
        score: number;
    }>;
    weight?: number;
    edgeKind?: ExploreEdgeKindValue;
    relation?: string;
};
export type FullExplorePayload = {
    scope: ExploreScopeValue;
    nodes: ReadonlyArray<FullExploreNode>;
    edges: ReadonlyArray<FullExploreEdge>;
    total: number;
    offset: number;
    nextOffset: number | null;
    level?: ExploreLevelValue;
    focusId?: string;
    depth?: number;
    returnPageId?: string;
    graphVersion?: number;
    totalRecords?: number;
    graphModel?: "page" | "document";
    effectiveMinScore?: number;
    excludedClaimCount?: number;
    degraded?: boolean;
    degradedReason?: ExploreDegradedReason;
    hint?: string;
    layout?: ExploreLayoutPayload;
};
export type CompactNodeTag = "vp" | "vc" | "vm" | "ll" | "lc";
export type CompactNodeTuple = [string, CompactNodeTag, string, number] | [string, CompactNodeTag, string, number, string | number];
export type CompactEdgeTuple = [number, number, number] | [number, number, number, string];
export type CompactExplorePayload = {
    format: "compact";
    scope: ExploreScopeValue;
    nodes: CompactNodeTuple[];
    edges: CompactEdgeTuple[];
    total: number;
    offset: number;
    nextOffset: number | null;
    level?: ExploreLevelValue;
    focusId?: string;
    depth?: number;
    returnPageId?: string;
    graphVersion?: number;
    totalRecords?: number;
    graphModel?: "page" | "document";
    effectiveMinScore?: number;
    excludedClaimCount?: number;
    degraded?: boolean;
    degradedReason?: ExploreDegradedReason;
    hint?: string;
    layout?: ExploreLayoutPayload;
};
export type DecodedExploreNode = FullExploreNode;
export type DecodedExploreEdge = {
    from: string;
    to: string;
    score: number;
    terms: Array<{
        term: string;
        score: number;
    }>;
    weight?: number;
    edgeKind?: ExploreEdgeKindValue;
    relation?: string;
};
export type DecodedExploreGraphShape = {
    scope: ExploreScopeValue;
    nodes: DecodedExploreNode[];
    edges: DecodedExploreEdge[];
    total: number;
    offset: number;
    nextOffset: number | null;
    level?: ExploreLevelValue;
    focusId?: string;
    depth?: number;
    returnPageId?: string;
    graphVersion?: number;
    totalRecords?: number;
    graphModel?: "page" | "document";
    effectiveMinScore?: number;
    excludedClaimCount?: number;
    degraded?: boolean;
    degradedReason?: ExploreDegradedReason;
    hint?: string;
    layout?: ExploreLayoutPayload;
};
export type DecodedExploreGraph = {
    graph: DecodedExploreGraphShape;
    nodes: DecodedExploreNode[];
    edges: DecodedExploreEdge[];
};
/** Encode a full Explore graph payload into the O-9 compact tuple form. */
export declare function encodeCompactExplorePayload(full: FullExplorePayload): CompactExplorePayload;
/**
 * Decode any `explore` return shape into one node/edge object graph:
 * compact (`format: "compact"`), full object arrays, or a single-node
 * `neighbors` payload. Never throws on malformed input; unknown shapes
 * decode to an empty graph.
 */
export declare function decodeExplorePayload(res: unknown): DecodedExploreGraph;
/**
 * Four-level degradation for the compact payload, mirroring
 * `fitExploreToBudget`: unchanged -> drop `layout` -> halve edges by score ->
 * trim nodes (remapping `fromIdx`/`toIdx`); every degraded level sets the
 * `budget_capped` flags exactly once.
 */
export declare function fitCompactExploreToBudget(payload: CompactExplorePayload): CompactExplorePayload;
//# sourceMappingURL=codec.d.ts.map