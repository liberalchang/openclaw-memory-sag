/**
 * O-10 layout cache read/write helpers.
 *
 * Node-only (`node:crypto` + `node:sqlite` types): the Control UI never imports
 * this module — it only decodes the `layout` payload produced from here.
 */
import type { DatabaseSync } from "node:sqlite";
import { type CanonicalLayoutEdge, type CanonicalLayoutNode, type ExploreLayoutPayload } from "./layout.js";
export type LayoutCacheTableKind = "explore" | "library";
export type LayoutCacheRequest = {
    viewKey: string;
    graphVersion: number;
    auxVersion?: number;
    nodes: ReadonlyArray<CanonicalLayoutNode>;
    edges: ReadonlyArray<CanonicalLayoutEdge>;
};
/** SHA-256(storeKey + NUL + agentId) truncated to 16 hex chars (Library ACL key). */
export declare function exploreAclHash16(storeKey: string | undefined, agentId: string | undefined): string;
export type LayoutViewScope = "vault" | "library" | "all";
export type LayoutViewKeyInput = {
    scope: LayoutViewScope;
    aclHash16?: string;
    level: "clusters" | "nodes" | "subgraph" | "ego";
    offset?: number;
    limit: number;
    minScore?: number;
    focusId?: string;
    depth?: number;
};
/** 2-decimal score segment; adaptive defaults are already 2-decimal. */
export declare function formatLayoutScore(score: number | undefined): string;
/** Canonical `view_key` shared by the writer (preheat/read-through) and reader. */
export declare function buildExploreLayoutViewKey(input: LayoutViewKeyInput): string;
/**
 * Cache hit or compute-and-store. The caller must supply the already
 * ACL-filtered visible nodes/edges; coordinates are keyed by node id, so the
 * result is independent of this request's node order.
 */
export declare function resolveExploreLayout(db: DatabaseSync, params: {
    kind: LayoutCacheTableKind;
    partition: string | null;
    request: LayoutCacheRequest;
}): ExploreLayoutPayload;
/** Drop layouts bound to a superseded graph version so the next read recomputes. */
export declare function invalidateExploreLayouts(db: DatabaseSync, params: {
    kind: LayoutCacheTableKind;
    partition: string | null;
    currentVersion: number;
}): void;
//# sourceMappingURL=layout-cache.d.ts.map