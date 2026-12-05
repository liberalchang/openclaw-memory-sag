import { FEATURE_BUDGET, truncateTitle } from "../feature-budget.js";
import type { ExploreEdge } from "./graph.js";

/** Truncate Explore node titles to the shared display budget. */
export function truncateExploreTitles<T extends { title: string }>(
  nodes: readonly T[],
): T[] {
  return nodes.map((node) => (node.title.length > FEATURE_BUDGET.titleMaxChars
    ? { ...node, title: truncateTitle(node.title) }
    : node));
}

/**
 * Keep the strongest `maxEdges` edges by score and cap each edge's explanatory
 * terms, so a dense page cannot blow the host JSON node limit. Ordering changes
 * are presentation-only; callers keep the existing page membership.
 */
export function capExploreEdges(
  edges: readonly ExploreEdge[],
  maxTerms: number = FEATURE_BUDGET.maxExploreCoarseEdgeTerms,
  maxEdges: number = FEATURE_BUDGET.maxExploreEdges,
): ExploreEdge[] {
  const termLimit = Math.max(0, Math.floor(maxTerms));
  const edgeLimit = Math.max(0, Math.floor(maxEdges));
  return [...edges]
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to),
    )
    .slice(0, edgeLimit)
    .map((edge) =>
      edge.terms.length > termLimit ? { ...edge, terms: edge.terms.slice(0, termLimit) } : edge,
    );
}
