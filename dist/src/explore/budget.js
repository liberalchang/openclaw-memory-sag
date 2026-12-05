import { FEATURE_BUDGET, SAFE_OUTPUT_BUDGET, isPluginJsonValue, truncateTitle, } from "../feature-budget.js";
/** Truncate Explore node titles to the shared display budget. */
export function truncateExploreTitles(nodes) {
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
export function capExploreEdges(edges, maxTerms = FEATURE_BUDGET.maxExploreCoarseEdgeTerms, maxEdges = FEATURE_BUDGET.maxExploreEdges) {
    const termLimit = Math.max(0, Math.floor(maxTerms));
    const edgeLimit = Math.max(0, Math.floor(maxEdges));
    return [...edges]
        .sort((a, b) => b.score - a.score ||
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to))
        .slice(0, edgeLimit)
        .map((edge) => edge.terms.length > termLimit ? { ...edge, terms: edge.terms.slice(0, termLimit) } : edge);
}
const BUDGET_HINT = "输出超出宿主预算，已降级为 Top-50 节点概览；请缩小 scope 或使用 id 展开。";
const SAFE_LIMITS = {
    maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
    maxSerializedBytes: SAFE_OUTPUT_BUDGET.maxSerializedBytes,
};
function byScoreDesc(a, b) {
    return (b.score - a.score ||
        String(a.from).localeCompare(String(b.from)) ||
        String(a.to).localeCompare(String(b.to)));
}
function withTerms(edges, maxTerms) {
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
export function fitExploreToBudget(payload) {
    const base = {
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
        const candidate = { ...base, edges: withTerms(base.edges, maxTerms) };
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
            degradedReason: "budget_capped",
            hint: BUDGET_HINT,
        };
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
            degradedReason: "budget_capped",
            hint: BUDGET_HINT,
        };
        if (isPluginJsonValue(candidate, SAFE_LIMITS)) {
            return candidate;
        }
    }
    const minimal = {
        scope: payload.scope ?? "all",
        nodes: [],
        edges: [],
        total: 0,
        offset: 0,
        nextOffset: null,
        degraded: true,
        degradedReason: "budget_capped",
        hint: BUDGET_HINT,
    };
    return minimal;
}
//# sourceMappingURL=budget.js.map