import type { ExploreEdge } from "./graph.js";
/** Truncate Explore node titles to the shared display budget. */
export declare function truncateExploreTitles<T extends {
    title: string;
}>(nodes: readonly T[]): T[];
/**
 * Keep the strongest `maxEdges` edges by score and cap each edge's explanatory
 * terms, so a dense page cannot blow the host JSON node limit. Ordering changes
 * are presentation-only; callers keep the existing page membership.
 */
export declare function capExploreEdges(edges: readonly ExploreEdge[], maxTerms?: number, maxEdges?: number): ExploreEdge[];
//# sourceMappingURL=budget.d.ts.map