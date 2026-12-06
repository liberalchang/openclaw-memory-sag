import type { ExploreEdge } from "./graph.js";
/** Truncate Explore node titles to the shared display budget. */
export declare function truncateExploreTitles<T extends {
    title: string;
}>(nodes: readonly T[]): T[];
/**
 * Keep the strongest `maxEdges` edges by score and cap each edge's explanatory
 * terms, so a dense page cannot blow the host JSON node limit. Ordering changes
 * are presentation-only; callers keep the existing page membership.
 *
 * O-1 temporary guard; O-3 service integration switches to `fitExploreToBudget`.
 */
export declare function capExploreEdges(edges: readonly ExploreEdge[], maxTerms?: number, maxEdges?: number): ExploreEdge[];
export type ExploreBudgetNode = {
    id: string;
    [key: string]: unknown;
};
export type ExploreBudgetEdge = {
    from: string;
    to: string;
    score: number;
    terms?: ReadonlyArray<{
        term: string;
        score: number;
    }>;
    [key: string]: unknown;
};
export type ExploreBudgetFlags = {
    degraded?: boolean;
    degradedReason?: "budget_capped";
    hint?: string;
};
export type ExploreBudgetPayload = {
    nodes: ReadonlyArray<ExploreBudgetNode>;
    edges: ReadonlyArray<ExploreBudgetEdge>;
    [key: string]: unknown;
};
/**
 * Four-level progressive degradation that never throws and always returns a
 * host-bounded JSON payload:
 *   0. unchanged;
 *   1. shrink edge terms 2 -> 1 -> 0;
 *   2. halve edges by score until they fit;
 *   3. Top-50 node overview with no edges plus `degraded` metadata.
 */
export declare function fitExploreToBudget<T extends ExploreBudgetPayload>(payload: T): T & ExploreBudgetFlags;
//# sourceMappingURL=budget.d.ts.map