/**
 * O-10 canonical force layout for Explore graphs.
 *
 * Browser-safe (zero `node:*` imports) so the storage worker, the plugin
 * service and the Control UI all share one deterministic layout. The browser
 * renderer delegates its legacy `computeForceLayout` here and maps the cached
 * canonical coordinates onto the current canvas instead of recomputing.
 */
export declare const CANONICAL_LAYOUT_WIDTH = 1000;
export declare const CANONICAL_LAYOUT_HEIGHT = 1000;
/** Bump when the algorithm changes so every stored layout row is invalidated. */
export declare const LAYOUT_ALGO_VERSION = 1;
/** Per-partition / per-library cap; the oldest `computed_ms` rows are evicted. */
export declare const MAX_LAYOUT_CACHE_ENTRIES = 64;
export declare const MIN_LAYOUT_MARGIN = 24;
export type CanonicalLayoutNode = {
    id: string;
    degree: number;
};
export type CanonicalLayoutEdge = {
    from: string;
    to: string;
    score: number;
};
export type CanonicalLayoutOptions = {
    width?: number;
    height?: number;
    iterations?: number;
};
/** `[nodeId, x, y]` integer coordinates inside `[margin, width - margin]`. */
export type CanonicalLayoutPoint = [id: string, x: number, y: number];
/** Normalized layout payload returned by `explore` when `includeLayout` is on. */
export type ExploreLayoutPayload = {
    version: number;
    algoVersion: number;
    width: number;
    height: number;
    cached: boolean;
    coords: number[];
};
/**
 * Compute the canonical layout once. Deterministic: a golden-spiral seed ordered
 * by (degree DESC, id ASC), 160 cooling iterations, then integer coordinates
 * clamped to `[MIN_LAYOUT_MARGIN, width - MIN_LAYOUT_MARGIN]`.
 */
export declare function computeCanonicalForceLayout(nodes: ReadonlyArray<CanonicalLayoutNode>, edges: ReadonlyArray<CanonicalLayoutEdge>, options?: CanonicalLayoutOptions): CanonicalLayoutPoint[];
//# sourceMappingURL=layout.d.ts.map