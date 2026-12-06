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
import { SAFE_OUTPUT_BUDGET, isPluginJsonValue } from "../feature-budget.js";
const SAFE_LIMITS = {
    maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
    maxSerializedBytes: SAFE_OUTPUT_BUDGET.maxSerializedBytes,
};
const DEGRADE_HINT = "输出超出宿主预算，已降级为紧凑概览；请缩小 scope 或使用 id 展开。";
function round4(value) {
    if (!Number.isFinite(value))
        return 0;
    return Math.round(value * 10_000) / 10_000;
}
function clampCount(value, fallback = 0) {
    if (value === undefined || !Number.isFinite(value))
        return fallback;
    return Math.max(0, Math.floor(value));
}
function clampWeight(value) {
    if (value === undefined || !Number.isFinite(value))
        return 1;
    return Math.max(1, Math.floor(value));
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readString(value) {
    return typeof value === "string" ? value : undefined;
}
function readFiniteNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function readScope(value) {
    return value === "vault" || value === "library" || value === "all" ? value : "all";
}
function compactNodeTag(node) {
    const cluster = node.nodeKind === "cluster" || node.recordKind === "cluster";
    if (node.sourceKind === "library") {
        return cluster ? "lc" : "ll";
    }
    if (node.recordKind === "claim") {
        return "vm";
    }
    return cluster ? "vc" : "vp";
}
function compactNodeMeta(node, tag) {
    if (tag === "vc" || tag === "lc") {
        return node.memberCount === undefined || !Number.isFinite(node.memberCount)
            ? undefined
            : Math.max(0, Math.floor(node.memberCount));
    }
    if (tag === "vp") {
        if (node.recordKind !== "page" &&
            node.recordType === undefined &&
            node.claimCount === undefined) {
            return undefined;
        }
        const recordType = node.recordType ?? "";
        return `${recordType}:${clampCount(node.claimCount)}`;
    }
    return undefined;
}
function encodeEdge(edge, indexOf) {
    const fromIdx = indexOf.get(edge.from);
    const toIdx = indexOf.get(edge.to);
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) {
        return null;
    }
    const score = round4(edge.score);
    let weightTag;
    switch (edge.edgeKind) {
        case "shared_claims":
            weightTag = `c:${clampWeight(edge.weight)}`;
            break;
        case "claim_entity":
            weightTag = `e:${clampWeight(edge.weight)}`;
            break;
        case "claim_relation":
            weightTag = `r:${edge.relation ?? ""}`;
            break;
        case "shared_pages":
            weightTag = `p:${clampWeight(edge.weight)}`;
            break;
        case "semantic":
            weightTag = edge.weight === undefined ? undefined : `s:${clampWeight(edge.weight)}`;
            break;
        default:
            weightTag = edge.weight === undefined ? undefined : `s:${clampWeight(edge.weight)}`;
            break;
    }
    return weightTag === undefined
        ? [fromIdx, toIdx, score]
        : [fromIdx, toIdx, score, weightTag];
}
function readLayout(value) {
    if (!isRecord(value))
        return undefined;
    const version = readFiniteNumber(value.version);
    const algoVersion = readFiniteNumber(value.algoVersion);
    const width = readFiniteNumber(value.width);
    const height = readFiniteNumber(value.height);
    if (version === undefined ||
        algoVersion === undefined ||
        width === undefined ||
        height === undefined ||
        typeof value.cached !== "boolean" ||
        !Array.isArray(value.coords)) {
        return undefined;
    }
    const coords = [];
    for (const coord of value.coords) {
        if (typeof coord !== "number" || !Number.isFinite(coord)) {
            return undefined;
        }
        coords.push(coord);
    }
    return {
        version: Math.max(0, Math.floor(version)),
        algoVersion: Math.max(1, Math.floor(algoVersion)),
        width: Math.max(1, Math.floor(width)),
        height: Math.max(1, Math.floor(height)),
        cached: value.cached,
        coords,
    };
}
function assignMeta(target, source) {
    const level = source.level;
    if (level === "nodes" || level === "clusters" || level === "subgraph" || level === "ego") {
        target.level = level;
    }
    const focusId = readString(source.focusId);
    if (focusId !== undefined)
        target.focusId = focusId;
    const depth = readFiniteNumber(source.depth);
    if (depth !== undefined)
        target.depth = depth;
    const returnPageId = readString(source.returnPageId);
    if (returnPageId !== undefined)
        target.returnPageId = returnPageId;
    const graphVersion = readFiniteNumber(source.graphVersion);
    if (graphVersion !== undefined)
        target.graphVersion = graphVersion;
    const totalRecords = readFiniteNumber(source.totalRecords);
    if (totalRecords !== undefined)
        target.totalRecords = totalRecords;
    if (source.graphModel === "page" || source.graphModel === "document") {
        target.graphModel = source.graphModel;
    }
    const effectiveMinScore = readFiniteNumber(source.effectiveMinScore);
    if (effectiveMinScore !== undefined)
        target.effectiveMinScore = effectiveMinScore;
    const excludedClaimCount = readFiniteNumber(source.excludedClaimCount);
    if (excludedClaimCount !== undefined)
        target.excludedClaimCount = excludedClaimCount;
    if (typeof source.degraded === "boolean")
        target.degraded = source.degraded;
    const reason = source.degradedReason;
    if (reason === "budget_capped" || reason === "graph_indexing" || reason === "stale_cache") {
        target.degradedReason = reason;
    }
    const hint = readString(source.hint);
    if (hint !== undefined)
        target.hint = hint;
    const layout = readLayout(source.layout);
    if (layout !== undefined)
        target.layout = layout;
}
function readCompactNode(tuple) {
    if (!Array.isArray(tuple) || tuple.length < 4)
        return null;
    const [id, tag, title, degree, meta] = tuple;
    if (typeof id !== "string" || typeof title !== "string")
        return null;
    if (tag !== "vp" && tag !== "vc" && tag !== "vm" && tag !== "ll" && tag !== "lc") {
        return null;
    }
    const sourceKind = tag === "ll" || tag === "lc" ? "library" : "vault";
    const base = {
        id,
        sourceKind,
        title,
        degree: clampCount(typeof degree === "number" ? degree : undefined),
    };
    if (tag === "vc" || tag === "lc") {
        base.nodeKind = "cluster";
        base.communityId = id;
        if (typeof meta === "number" && Number.isFinite(meta)) {
            base.memberCount = Math.max(0, Math.floor(meta));
        }
        return base;
    }
    if (tag === "vm") {
        base.recordKind = "claim";
        return base;
    }
    if (tag === "vp" && typeof meta === "string") {
        const split = meta.lastIndexOf(":");
        const recordType = split >= 0 ? meta.slice(0, split) : meta;
        const claimCount = split >= 0 ? Number(meta.slice(split + 1)) : 0;
        base.recordKind = "page";
        base.recordType = recordType;
        base.claimCount = Number.isFinite(claimCount) ? Math.max(0, Math.floor(claimCount)) : 0;
    }
    return base;
}
function readCompactEdge(tuple) {
    if (!Array.isArray(tuple) || tuple.length < 3)
        return null;
    const [fromIdx, toIdx, score, tag] = tuple;
    const from = readFiniteNumber(fromIdx);
    const to = readFiniteNumber(toIdx);
    const value = readFiniteNumber(score);
    if (from === undefined || to === undefined || value === undefined)
        return null;
    const fromInt = Math.max(0, Math.floor(from));
    const toInt = Math.max(0, Math.floor(to));
    if (typeof tag !== "string") {
        return [fromInt, toInt, round4(value)];
    }
    return [fromInt, toInt, round4(value), tag];
}
function decodeCompactEdge(tuple, nodes) {
    const fromNode = nodes[tuple[0]];
    const toNode = nodes[tuple[1]];
    if (!fromNode || !toNode)
        return null;
    const score = typeof tuple[2] === "number" ? tuple[2] : 0;
    const edge = {
        from: fromNode.id,
        to: toNode.id,
        score,
        terms: [],
    };
    const tag = tuple.length === 4 ? tuple[3] : undefined;
    if (tag === undefined) {
        edge.edgeKind = "semantic";
        return edge;
    }
    const prefix = tag.slice(0, 2);
    const rest = tag.slice(2);
    if (prefix === "c:") {
        edge.edgeKind = "shared_claims";
        edge.weight = clampWeight(Number(rest));
    }
    else if (prefix === "s:") {
        edge.edgeKind = "semantic";
        edge.weight = clampWeight(Number(rest));
    }
    else if (prefix === "e:") {
        edge.edgeKind = "claim_entity";
        edge.weight = clampWeight(Number(rest));
    }
    else if (prefix === "r:") {
        edge.edgeKind = "claim_relation";
        if (rest.length > 0)
            edge.relation = rest;
    }
    else if (prefix === "p:") {
        edge.edgeKind = "shared_pages";
        edge.weight = clampWeight(Number(rest));
    }
    else {
        edge.edgeKind = "semantic";
    }
    return edge;
}
function decodeFullNode(value) {
    if (!isRecord(value))
        return null;
    const id = readString(value.id);
    const title = readString(value.title);
    if (id === undefined || title === undefined)
        return null;
    const node = {
        id,
        sourceKind: value.sourceKind === "library" ? "library" : "vault",
        title,
        degree: clampCount(readFiniteNumber(value.degree)),
    };
    if (value.nodeKind === "node" || value.nodeKind === "cluster")
        node.nodeKind = value.nodeKind;
    const memberCount = readFiniteNumber(value.memberCount);
    if (memberCount !== undefined)
        node.memberCount = Math.max(0, Math.floor(memberCount));
    const communityId = readString(value.communityId);
    if (communityId !== undefined)
        node.communityId = communityId;
    if (Array.isArray(value.topTerms)) {
        node.topTerms = value.topTerms.filter((term) => typeof term === "string");
    }
    const recordKind = value.recordKind;
    if (recordKind === "page" ||
        recordKind === "claim" ||
        recordKind === "library" ||
        recordKind === "cluster") {
        node.recordKind = recordKind;
    }
    const recordType = readString(value.recordType);
    if (recordType !== undefined)
        node.recordType = recordType;
    const claimCount = readFiniteNumber(value.claimCount);
    if (claimCount !== undefined)
        node.claimCount = Math.max(0, Math.floor(claimCount));
    return node;
}
function decodeFullEdge(value) {
    if (!isRecord(value))
        return null;
    const from = readString(value.from);
    const to = readString(value.to);
    if (from === undefined || to === undefined)
        return null;
    const edge = {
        from,
        to,
        score: round4(readFiniteNumber(value.score) ?? 0),
        terms: [],
    };
    if (Array.isArray(value.terms)) {
        for (const term of value.terms) {
            if (!isRecord(term))
                continue;
            const name = readString(term.term);
            const score = readFiniteNumber(term.score);
            if (name !== undefined && score !== undefined) {
                edge.terms.push({ term: name, score });
            }
        }
    }
    const weight = readFiniteNumber(value.weight);
    if (weight !== undefined)
        edge.weight = Math.max(1, Math.floor(weight));
    const kind = value.edgeKind;
    if (kind === "shared_claims" ||
        kind === "semantic" ||
        kind === "claim_entity" ||
        kind === "claim_relation" ||
        kind === "shared_pages") {
        edge.edgeKind = kind;
    }
    const relation = readString(value.relation);
    if (relation !== undefined)
        edge.relation = relation;
    return edge;
}
function emptyDecodedGraph(scope) {
    return {
        graph: { scope, nodes: [], edges: [], total: 0, offset: 0, nextOffset: null },
        nodes: [],
        edges: [],
    };
}
function decodeNeighborGraph(value) {
    const scope = readScope(value.scope);
    const neighborRaw = Array.isArray(value.neighbors) ? value.neighbors : [];
    const nodeRaw = isRecord(value.node) ? value.node : null;
    if (!nodeRaw) {
        return emptyDecodedGraph(scope);
    }
    const focusId = readString(nodeRaw.id);
    const focusTitle = readString(nodeRaw.title);
    if (focusId === undefined || focusTitle === undefined) {
        return emptyDecodedGraph(scope);
    }
    const focusSource = nodeRaw.sourceKind === "library" ? "library" : "vault";
    const neighborNodes = [];
    const edges = [];
    const seen = new Set([focusId]);
    for (const raw of neighborRaw) {
        if (!isRecord(raw))
            continue;
        const id = readString(raw.id);
        const title = readString(raw.title);
        if (id === undefined || title === undefined || seen.has(id))
            continue;
        seen.add(id);
        neighborNodes.push({
            id,
            sourceKind: raw.sourceKind === "library" ? "library" : "vault",
            title,
            degree: 0,
        });
        const terms = [];
        if (Array.isArray(raw.terms)) {
            for (const term of raw.terms) {
                if (!isRecord(term))
                    continue;
                const name = readString(term.term);
                const score = readFiniteNumber(term.score);
                if (name !== undefined && score !== undefined)
                    terms.push({ term: name, score });
            }
        }
        edges.push({
            from: focusId,
            to: id,
            score: round4(readFiniteNumber(raw.score) ?? 0),
            terms,
        });
    }
    const focus = {
        id: focusId,
        sourceKind: focusSource,
        title: focusTitle,
        degree: neighborNodes.length,
    };
    const nodes = [focus, ...neighborNodes];
    return {
        graph: {
            scope,
            nodes,
            edges,
            total: nodes.length,
            offset: 0,
            nextOffset: null,
        },
        nodes,
        edges,
    };
}
function assignMetaCopy(target, source) {
    if (source.level === "nodes" ||
        source.level === "clusters" ||
        source.level === "subgraph" ||
        source.level === "ego") {
        target.level = source.level;
    }
    for (const key of [
        "focusId",
        "returnPageId",
        "graphModel",
        "degradedReason",
        "hint",
        "layout",
    ]) {
        if (source[key] !== undefined)
            target[key] = source[key];
    }
    for (const key of [
        "depth",
        "graphVersion",
        "totalRecords",
        "effectiveMinScore",
        "excludedClaimCount",
        "degraded",
    ]) {
        if (source[key] !== undefined)
            target[key] = source[key];
    }
}
/** Encode a full Explore graph payload into the O-9 compact tuple form. */
export function encodeCompactExplorePayload(full) {
    const indexOf = new Map();
    full.nodes.forEach((node, index) => indexOf.set(node.id, index));
    const nodes = full.nodes.map((node) => {
        const tag = compactNodeTag(node);
        const meta = compactNodeMeta(node, tag);
        const base = [
            node.id,
            tag,
            node.title,
            clampCount(node.degree),
        ];
        return meta === undefined ? base : [...base, meta];
    });
    const edges = [];
    for (const edge of full.edges) {
        const tuple = encodeEdge(edge, indexOf);
        if (tuple)
            edges.push(tuple);
    }
    const payload = {
        format: "compact",
        scope: full.scope,
        nodes,
        edges,
        total: clampCount(full.total),
        offset: clampCount(full.offset),
        nextOffset: full.nextOffset === null ? null : clampCount(readFiniteNumber(full.nextOffset)),
    };
    const optional = payload;
    const source = full;
    assignMetaCopy(optional, source);
    return payload;
}
/**
 * Decode any `explore` return shape into one node/edge object graph:
 * compact (`format: "compact"`), full object arrays, or a single-node
 * `neighbors` payload. Never throws on malformed input; unknown shapes
 * decode to an empty graph.
 */
export function decodeExplorePayload(res) {
    if (!isRecord(res)) {
        return emptyDecodedGraph("all");
    }
    if (res.format === "compact" && Array.isArray(res.nodes)) {
        const nodes = [];
        for (const tuple of res.nodes) {
            const node = readCompactNode(tuple);
            if (node)
                nodes.push(node);
        }
        const edges = [];
        if (Array.isArray(res.edges)) {
            for (const raw of res.edges) {
                const tuple = readCompactEdge(raw);
                if (!tuple)
                    continue;
                const edge = decodeCompactEdge(tuple, nodes);
                if (edge)
                    edges.push(edge);
            }
        }
        const meta = {};
        assignMeta(meta, res);
        const graph = {
            scope: readScope(res.scope),
            nodes,
            edges,
            total: clampCount(readFiniteNumber(res.total)),
            offset: clampCount(readFiniteNumber(res.offset)),
            nextOffset: res.nextOffset === null
                ? null
                : clampCount(readFiniteNumber(res.nextOffset)),
            ...meta,
        };
        return { graph, nodes, edges };
    }
    if (Array.isArray(res.nodes)) {
        const nodes = [];
        for (const raw of res.nodes) {
            const node = decodeFullNode(raw);
            if (node)
                nodes.push(node);
        }
        const edges = [];
        if (Array.isArray(res.edges)) {
            for (const raw of res.edges) {
                const edge = decodeFullEdge(raw);
                if (edge)
                    edges.push(edge);
            }
        }
        const meta = {};
        assignMeta(meta, res);
        const graph = {
            scope: readScope(res.scope),
            nodes,
            edges,
            total: clampCount(readFiniteNumber(res.total)),
            offset: clampCount(readFiniteNumber(res.offset)),
            nextOffset: res.nextOffset === null
                ? null
                : clampCount(readFiniteNumber(res.nextOffset)),
            ...meta,
        };
        return { graph, nodes, edges };
    }
    return decodeNeighborGraph(res);
}
function edgeScore(tuple) {
    return typeof tuple[2] === "number" ? tuple[2] : 0;
}
function byEdgeScoreDesc(a, b) {
    return edgeScore(b) - edgeScore(a) || a[0] - b[0] || a[1] - b[1];
}
function compactFits(payload) {
    return isPluginJsonValue(payload, SAFE_LIMITS);
}
function remapEdges(edges, indexMap) {
    const out = [];
    for (const tuple of edges) {
        const fromIdx = indexMap.get(tuple[0]);
        const toIdx = indexMap.get(tuple[1]);
        if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) {
            continue;
        }
        out.push(tuple.length === 4
            ? [fromIdx, toIdx, tuple[2], tuple[3]]
            : [fromIdx, toIdx, tuple[2]]);
    }
    return out;
}
/**
 * Four-level degradation for the compact payload, mirroring
 * `fitExploreToBudget`: unchanged -> drop `layout` -> halve edges by score ->
 * trim nodes (remapping `fromIdx`/`toIdx`); every degraded level sets the
 * `budget_capped` flags exactly once.
 */
export function fitCompactExploreToBudget(payload) {
    if (compactFits(payload)) {
        return payload;
    }
    let current = payload;
    const withLayout = payload;
    if (withLayout.layout !== undefined) {
        const { layout: _layout, ...rest } = withLayout;
        current = rest;
        if (compactFits(current)) {
            return current;
        }
    }
    const degraded = {
        degraded: true,
        degradedReason: "budget_capped",
        hint: DEGRADE_HINT,
    };
    const sortedEdges = [...current.edges].sort(byEdgeScoreDesc);
    // Level 2: halve edges by score while keeping every node.
    let edges = sortedEdges;
    while (edges.length > 1) {
        edges = edges.slice(0, Math.floor(edges.length / 2));
        const candidate = { ...current, edges, ...degraded };
        if (compactFits(candidate)) {
            return candidate;
        }
    }
    // Level 3: trim nodes, remapping the full sorted edge set against the
    // retained indices, then halve again only if the trimmed payload still
    // exceeds the budget.
    for (const nodeCount of [100, 50, 25, 10, 0]) {
        if (nodeCount >= current.nodes.length)
            continue;
        const nodes = current.nodes.slice(0, nodeCount);
        const indexMap = new Map();
        for (let index = 0; index < nodeCount; index += 1) {
            indexMap.set(index, index);
        }
        let keptEdges = remapEdges(sortedEdges, indexMap);
        let candidate = {
            ...current,
            nodes,
            edges: keptEdges,
            ...degraded,
        };
        while (!compactFits(candidate) && keptEdges.length > 1) {
            keptEdges = keptEdges.slice(0, Math.floor(keptEdges.length / 2));
            candidate = { ...current, nodes, edges: keptEdges, ...degraded };
        }
        if (compactFits(candidate)) {
            return candidate;
        }
    }
    return {
        format: "compact",
        scope: current.scope,
        nodes: [],
        edges: [],
        total: current.total,
        offset: current.offset,
        nextOffset: current.nextOffset,
        degraded: true,
        degradedReason: "budget_capped",
        hint: DEGRADE_HINT,
    };
}
//# sourceMappingURL=codec.js.map