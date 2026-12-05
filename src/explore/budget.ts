import {
  FEATURE_BUDGET,
  SAFE_OUTPUT_BUDGET,
  isPluginJsonValue,
  truncateTitle,
} from "../feature-budget.js";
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
 *
 * O-1 temporary guard; O-3 service integration switches to `fitExploreToBudget`.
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

export type ExploreBudgetNode = {
  id: string;
  [key: string]: unknown;
};

export type ExploreBudgetEdge = {
  from: string;
  to: string;
  score: number;
  terms?: ReadonlyArray<{ term: string; score: number }>;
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

const BUDGET_HINT =
  "输出超出宿主预算，已降级为 Top-50 节点概览；请缩小 scope 或使用 id 展开。";

const SAFE_LIMITS = {
  maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
  maxSerializedBytes: SAFE_OUTPUT_BUDGET.maxSerializedBytes,
} as const;

function byScoreDesc(a: ExploreBudgetEdge, b: ExploreBudgetEdge): number {
  return (
    b.score - a.score ||
    String(a.from).localeCompare(String(b.from)) ||
    String(a.to).localeCompare(String(b.to))
  );
}

function withTerms(
  edges: ReadonlyArray<ExploreBudgetEdge>,
  maxTerms: number,
): ExploreBudgetEdge[] {
  return edges.map((edge) => ({
    ...edge,
    terms: (edge.terms ?? []).slice(0, maxTerms),
  }));
}

/**
 * Four-level progressive degradation that never throws and always returns a
 * host-bounded JSON payload:
 *   0. unchanged;
 *   1. shrink edge terms 2 -> 1 -> 0;
 *   2. halve edges by score until they fit;
 *   3. Top-50 node overview with no edges plus `degraded` metadata.
 */
export function fitExploreToBudget<T extends ExploreBudgetPayload>(
  payload: T,
): T & ExploreBudgetFlags {
  const base: T & ExploreBudgetFlags = {
    ...payload,
    nodes: payload.nodes.map((node) => ({ ...node })),
    edges: payload.edges.map((edge) => ({
      ...edge,
      terms: (edge.terms ?? []).map((term) => ({ ...term })),
    })),
  };
  if (isPluginJsonValue(base, SAFE_LIMITS)) {
    return base;
  }

  for (const maxTerms of [2, 1, 0]) {
    const candidate = { ...base, edges: withTerms(base.edges, maxTerms) } as T;
    if (isPluginJsonValue(candidate, SAFE_LIMITS)) {
      return candidate;
    }
  }

  let edges = withTerms(base.edges, 0).sort(byScoreDesc);
  while (edges.length > 1) {
    const kept = Math.floor(edges.length / 2);
    edges = edges.slice(0, kept);
    const candidate = {
      ...base,
      edges,
      degraded: true,
      degradedReason: "budget_capped" as const,
      hint: BUDGET_HINT,
    } as T & ExploreBudgetFlags;
    if (isPluginJsonValue(candidate, SAFE_LIMITS)) {
      return candidate;
    }
  }

  for (const nodeCount of [50, 25, 10, 0]) {
    const candidate = {
      ...base,
      nodes: base.nodes.slice(0, nodeCount),
      edges: [],
      degraded: true,
      degradedReason: "budget_capped" as const,
      hint: BUDGET_HINT,
    } as T & ExploreBudgetFlags;
    if (isPluginJsonValue(candidate, SAFE_LIMITS)) {
      return candidate;
    }
  }

  const minimal = {
    scope: (payload as { scope?: unknown }).scope ?? "all",
    nodes: [],
    edges: [],
    total: 0,
    offset: 0,
    nextOffset: null,
    degraded: true,
    degradedReason: "budget_capped" as const,
    hint: BUDGET_HINT,
  };
  return minimal as unknown as T & ExploreBudgetFlags;
}
