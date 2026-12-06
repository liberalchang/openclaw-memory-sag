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
import type { ExploreLayoutPayload } from "./layout.js";

export type ExploreScopeValue = "all" | "vault" | "library";
export type ExploreLevelValue = "nodes" | "clusters" | "subgraph" | "ego";
export type ExploreEdgeKindValue =
  | "shared_claims"
  | "semantic"
  | "claim_entity"
  | "claim_relation"
  | "shared_pages";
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
  terms?: ReadonlyArray<{ term: string; score: number }>;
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

export type CompactNodeTuple =
  | [string, CompactNodeTag, string, number]
  | [string, CompactNodeTag, string, number, string | number];

export type CompactEdgeTuple =
  | [number, number, number]
  | [number, number, number, string];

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
  terms: Array<{ term: string; score: number }>;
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

const SAFE_LIMITS = {
  maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
  maxSerializedBytes: SAFE_OUTPUT_BUDGET.maxSerializedBytes,
} as const;

const DEGRADE_HINT =
  "输出超出宿主预算，已降级为紧凑概览；请缩小 scope 或使用 id 展开。";

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10_000) / 10_000;
}

function clampCount(value: number | undefined, fallback = 0): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function clampWeight(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.max(1, Math.floor(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readScope(value: unknown): ExploreScopeValue {
  return value === "vault" || value === "library" || value === "all" ? value : "all";
}

function compactNodeTag(node: FullExploreNode): CompactNodeTag {
  const cluster = node.nodeKind === "cluster" || node.recordKind === "cluster";
  if (node.sourceKind === "library") {
    return cluster ? "lc" : "ll";
  }
  if (node.recordKind === "claim") {
    return "vm";
  }
  return cluster ? "vc" : "vp";
}

function compactNodeMeta(
  node: FullExploreNode,
  tag: CompactNodeTag,
): string | number | undefined {
  if (tag === "vc" || tag === "lc") {
    return node.memberCount === undefined || !Number.isFinite(node.memberCount)
      ? undefined
      : Math.max(0, Math.floor(node.memberCount));
  }
  if (tag === "vp") {
    if (
      node.recordKind !== "page" &&
      node.recordType === undefined &&
      node.claimCount === undefined
    ) {
      return undefined;
    }
    const recordType = node.recordType ?? "";
    return `${recordType}:${clampCount(node.claimCount)}`;
  }
  return undefined;
}

function encodeEdge(
  edge: FullExploreEdge,
  indexOf: ReadonlyMap<string, number>,
): CompactEdgeTuple | null {
  const fromIdx = indexOf.get(edge.from);
  const toIdx = indexOf.get(edge.to);
  if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) {
    return null;
  }
  const score = round4(edge.score);
  let weightTag: string | undefined;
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

function readLayout(value: unknown): ExploreLayoutPayload | undefined {
  if (!isRecord(value)) return undefined;
  const version = readFiniteNumber(value.version);
  const algoVersion = readFiniteNumber(value.algoVersion);
  const width = readFiniteNumber(value.width);
  const height = readFiniteNumber(value.height);
  if (
    version === undefined ||
    algoVersion === undefined ||
    width === undefined ||
    height === undefined ||
    typeof value.cached !== "boolean" ||
    !Array.isArray(value.coords)
  ) {
    return undefined;
  }
  const coords: number[] = [];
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

function assignMeta(
  target: Partial<DecodedExploreGraphShape> & Record<string, unknown>,
  source: Record<string, unknown>,
): void {
  const level = source.level;
  if (level === "nodes" || level === "clusters" || level === "subgraph" || level === "ego") {
    target.level = level;
  }
  const focusId = readString(source.focusId);
  if (focusId !== undefined) target.focusId = focusId;
  const depth = readFiniteNumber(source.depth);
  if (depth !== undefined) target.depth = depth;
  const returnPageId = readString(source.returnPageId);
  if (returnPageId !== undefined) target.returnPageId = returnPageId;
  const graphVersion = readFiniteNumber(source.graphVersion);
  if (graphVersion !== undefined) target.graphVersion = graphVersion;
  const totalRecords = readFiniteNumber(source.totalRecords);
  if (totalRecords !== undefined) target.totalRecords = totalRecords;
  if (source.graphModel === "page" || source.graphModel === "document") {
    target.graphModel = source.graphModel;
  }
  const effectiveMinScore = readFiniteNumber(source.effectiveMinScore);
  if (effectiveMinScore !== undefined) target.effectiveMinScore = effectiveMinScore;
  const excludedClaimCount = readFiniteNumber(source.excludedClaimCount);
  if (excludedClaimCount !== undefined) target.excludedClaimCount = excludedClaimCount;
  if (typeof source.degraded === "boolean") target.degraded = source.degraded;
  const reason = source.degradedReason;
  if (reason === "budget_capped" || reason === "graph_indexing" || reason === "stale_cache") {
    target.degradedReason = reason;
  }
  const hint = readString(source.hint);
  if (hint !== undefined) target.hint = hint;
  const layout = readLayout(source.layout);
  if (layout !== undefined) target.layout = layout;
}

function readCompactNode(tuple: unknown): DecodedExploreNode | null {
  if (!Array.isArray(tuple) || tuple.length < 4) return null;
  const [id, tag, title, degree, meta] = tuple as unknown[];
  if (typeof id !== "string" || typeof title !== "string") return null;
  if (tag !== "vp" && tag !== "vc" && tag !== "vm" && tag !== "ll" && tag !== "lc") {
    return null;
  }
  const sourceKind: "vault" | "library" = tag === "ll" || tag === "lc" ? "library" : "vault";
  const base: DecodedExploreNode = {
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

function readCompactEdge(tuple: unknown): CompactEdgeTuple | null {
  if (!Array.isArray(tuple) || tuple.length < 3) return null;
  const [fromIdx, toIdx, score, tag] = tuple as unknown[];
  const from = readFiniteNumber(fromIdx);
  const to = readFiniteNumber(toIdx);
  const value = readFiniteNumber(score);
  if (from === undefined || to === undefined || value === undefined) return null;
  const fromInt = Math.max(0, Math.floor(from));
  const toInt = Math.max(0, Math.floor(to));
  if (typeof tag !== "string") {
    return [fromInt, toInt, round4(value)];
  }
  return [fromInt, toInt, round4(value), tag];
}

function decodeCompactEdge(
  tuple: CompactEdgeTuple,
  nodes: readonly DecodedExploreNode[],
): DecodedExploreEdge | null {
  const fromNode = nodes[tuple[0]];
  const toNode = nodes[tuple[1]];
  if (!fromNode || !toNode) return null;
  const score = typeof tuple[2] === "number" ? tuple[2] : 0;
  const edge: DecodedExploreEdge = {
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
  } else if (prefix === "s:") {
    edge.edgeKind = "semantic";
    edge.weight = clampWeight(Number(rest));
  } else if (prefix === "e:") {
    edge.edgeKind = "claim_entity";
    edge.weight = clampWeight(Number(rest));
  } else if (prefix === "r:") {
    edge.edgeKind = "claim_relation";
    if (rest.length > 0) edge.relation = rest;
  } else if (prefix === "p:") {
    edge.edgeKind = "shared_pages";
    edge.weight = clampWeight(Number(rest));
  } else {
    edge.edgeKind = "semantic";
  }
  return edge;
}

function decodeFullNode(value: unknown): DecodedExploreNode | null {
  if (!isRecord(value)) return null;
  const id = readString(value.id);
  const title = readString(value.title);
  if (id === undefined || title === undefined) return null;
  const node: DecodedExploreNode = {
    id,
    sourceKind: value.sourceKind === "library" ? "library" : "vault",
    title,
    degree: clampCount(readFiniteNumber(value.degree)),
  };
  if (value.nodeKind === "node" || value.nodeKind === "cluster") node.nodeKind = value.nodeKind;
  const memberCount = readFiniteNumber(value.memberCount);
  if (memberCount !== undefined) node.memberCount = Math.max(0, Math.floor(memberCount));
  const communityId = readString(value.communityId);
  if (communityId !== undefined) node.communityId = communityId;
  if (Array.isArray(value.topTerms)) {
    node.topTerms = value.topTerms.filter((term): term is string => typeof term === "string");
  }
  const recordKind = value.recordKind;
  if (
    recordKind === "page" ||
    recordKind === "claim" ||
    recordKind === "library" ||
    recordKind === "cluster"
  ) {
    node.recordKind = recordKind;
  }
  const recordType = readString(value.recordType);
  if (recordType !== undefined) node.recordType = recordType;
  const claimCount = readFiniteNumber(value.claimCount);
  if (claimCount !== undefined) node.claimCount = Math.max(0, Math.floor(claimCount));
  return node;
}

function decodeFullEdge(value: unknown): DecodedExploreEdge | null {
  if (!isRecord(value)) return null;
  const from = readString(value.from);
  const to = readString(value.to);
  if (from === undefined || to === undefined) return null;
  const edge: DecodedExploreEdge = {
    from,
    to,
    score: round4(readFiniteNumber(value.score) ?? 0),
    terms: [],
  };
  if (Array.isArray(value.terms)) {
    for (const term of value.terms) {
      if (!isRecord(term)) continue;
      const name = readString(term.term);
      const score = readFiniteNumber(term.score);
      if (name !== undefined && score !== undefined) {
        edge.terms.push({ term: name, score });
      }
    }
  }
  const weight = readFiniteNumber(value.weight);
  if (weight !== undefined) edge.weight = Math.max(1, Math.floor(weight));
  const kind = value.edgeKind;
  if (
    kind === "shared_claims" ||
    kind === "semantic" ||
    kind === "claim_entity" ||
    kind === "claim_relation" ||
    kind === "shared_pages"
  ) {
    edge.edgeKind = kind;
  }
  const relation = readString(value.relation);
  if (relation !== undefined) edge.relation = relation;
  return edge;
}

function emptyDecodedGraph(scope: ExploreScopeValue): DecodedExploreGraph {
  return {
    graph: { scope, nodes: [], edges: [], total: 0, offset: 0, nextOffset: null },
    nodes: [],
    edges: [],
  };
}

function decodeNeighborGraph(value: Record<string, unknown>): DecodedExploreGraph {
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
  const focusSource: "vault" | "library" =
    nodeRaw.sourceKind === "library" ? "library" : "vault";
  const neighborNodes: DecodedExploreNode[] = [];
  const edges: DecodedExploreEdge[] = [];
  const seen = new Set<string>([focusId]);
  for (const raw of neighborRaw) {
    if (!isRecord(raw)) continue;
    const id = readString(raw.id);
    const title = readString(raw.title);
    if (id === undefined || title === undefined || seen.has(id)) continue;
    seen.add(id);
    neighborNodes.push({
      id,
      sourceKind: raw.sourceKind === "library" ? "library" : "vault",
      title,
      degree: 0,
    });
    const terms: Array<{ term: string; score: number }> = [];
    if (Array.isArray(raw.terms)) {
      for (const term of raw.terms) {
        if (!isRecord(term)) continue;
        const name = readString(term.term);
        const score = readFiniteNumber(term.score);
        if (name !== undefined && score !== undefined) terms.push({ term: name, score });
      }
    }
    edges.push({
      from: focusId,
      to: id,
      score: round4(readFiniteNumber(raw.score) ?? 0),
      terms,
    });
  }
  const focus: DecodedExploreNode = {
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

function assignMetaCopy(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): void {
  if (
    source.level === "nodes" ||
    source.level === "clusters" ||
    source.level === "subgraph" ||
    source.level === "ego"
  ) {
    target.level = source.level;
  }
  for (const key of [
    "focusId",
    "returnPageId",
    "graphModel",
    "degradedReason",
    "hint",
    "layout",
  ] as const) {
    if (source[key] !== undefined) target[key] = source[key];
  }
  for (const key of [
    "depth",
    "graphVersion",
    "totalRecords",
    "effectiveMinScore",
    "excludedClaimCount",
    "degraded",
  ] as const) {
    if (source[key] !== undefined) target[key] = source[key];
  }
}

/** Encode a full Explore graph payload into the O-9 compact tuple form. */
export function encodeCompactExplorePayload(full: FullExplorePayload): CompactExplorePayload {
  const indexOf = new Map<string, number>();
  full.nodes.forEach((node, index) => indexOf.set(node.id, index));
  const nodes: CompactNodeTuple[] = full.nodes.map((node) => {
    const tag = compactNodeTag(node);
    const meta = compactNodeMeta(node, tag);
    const base = [
      node.id,
      tag,
      node.title,
      clampCount(node.degree),
    ] as [string, CompactNodeTag, string, number];
    return meta === undefined ? base : ([...base, meta] as CompactNodeTuple);
  });
  const edges: CompactEdgeTuple[] = [];
  for (const edge of full.edges) {
    const tuple = encodeEdge(edge, indexOf);
    if (tuple) edges.push(tuple);
  }
  const payload: CompactExplorePayload = {
    format: "compact",
    scope: full.scope,
    nodes,
    edges,
    total: clampCount(full.total),
    offset: clampCount(full.offset),
    nextOffset:
      full.nextOffset === null ? null : clampCount(readFiniteNumber(full.nextOffset)),
  };
  const optional = payload as unknown as Record<string, unknown>;
  const source = full as unknown as Record<string, unknown>;
  assignMetaCopy(optional, source);
  return payload;
}

/**
 * Decode any `explore` return shape into one node/edge object graph:
 * compact (`format: "compact"`), full object arrays, or a single-node
 * `neighbors` payload. Never throws on malformed input; unknown shapes
 * decode to an empty graph.
 */
export function decodeExplorePayload(res: unknown): DecodedExploreGraph {
  if (!isRecord(res)) {
    return emptyDecodedGraph("all");
  }
  if (res.format === "compact" && Array.isArray(res.nodes)) {
    const nodes: DecodedExploreNode[] = [];
    for (const tuple of res.nodes) {
      const node = readCompactNode(tuple);
      if (node) nodes.push(node);
    }
    const edges: DecodedExploreEdge[] = [];
    if (Array.isArray(res.edges)) {
      for (const raw of res.edges) {
        const tuple = readCompactEdge(raw);
        if (!tuple) continue;
        const edge = decodeCompactEdge(tuple, nodes);
        if (edge) edges.push(edge);
      }
    }
    const meta: Partial<DecodedExploreGraphShape> & Record<string, unknown> = {};
    assignMeta(meta, res);
    const graph = {
      scope: readScope(res.scope),
      nodes,
      edges,
      total: clampCount(readFiniteNumber(res.total)),
      offset: clampCount(readFiniteNumber(res.offset)),
      nextOffset:
        res.nextOffset === null
          ? null
          : clampCount(readFiniteNumber(res.nextOffset)),
      ...meta,
    } as DecodedExploreGraphShape;
    return { graph, nodes, edges };
  }
  if (Array.isArray(res.nodes)) {
    const nodes: DecodedExploreNode[] = [];
    for (const raw of res.nodes) {
      const node = decodeFullNode(raw);
      if (node) nodes.push(node);
    }
    const edges: DecodedExploreEdge[] = [];
    if (Array.isArray(res.edges)) {
      for (const raw of res.edges) {
        const edge = decodeFullEdge(raw);
        if (edge) edges.push(edge);
      }
    }
    const meta: Partial<DecodedExploreGraphShape> & Record<string, unknown> = {};
    assignMeta(meta, res);
    const graph = {
      scope: readScope(res.scope),
      nodes,
      edges,
      total: clampCount(readFiniteNumber(res.total)),
      offset: clampCount(readFiniteNumber(res.offset)),
      nextOffset:
        res.nextOffset === null
          ? null
          : clampCount(readFiniteNumber(res.nextOffset)),
      ...meta,
    } as DecodedExploreGraphShape;
    return { graph, nodes, edges };
  }
  return decodeNeighborGraph(res);
}

function edgeScore(tuple: CompactEdgeTuple): number {
  return typeof tuple[2] === "number" ? tuple[2] : 0;
}

function byEdgeScoreDesc(a: CompactEdgeTuple, b: CompactEdgeTuple): number {
  return edgeScore(b) - edgeScore(a) || a[0] - b[0] || a[1] - b[1];
}

function compactFits(payload: CompactExplorePayload): boolean {
  return isPluginJsonValue(payload, SAFE_LIMITS);
}

function remapEdges(
  edges: readonly CompactEdgeTuple[],
  indexMap: ReadonlyMap<number, number>,
): CompactEdgeTuple[] {
  const out: CompactEdgeTuple[] = [];
  for (const tuple of edges) {
    const fromIdx = indexMap.get(tuple[0]);
    const toIdx = indexMap.get(tuple[1]);
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) {
      continue;
    }
    out.push(
      tuple.length === 4
        ? [fromIdx, toIdx, tuple[2], tuple[3]]
        : [fromIdx, toIdx, tuple[2]],
    );
  }
  return out;
}

/**
 * Four-level degradation for the compact payload, mirroring
 * `fitExploreToBudget`: unchanged -> drop `layout` -> halve edges by score ->
 * trim nodes (remapping `fromIdx`/`toIdx`); every degraded level sets the
 * `budget_capped` flags exactly once.
 */
export function fitCompactExploreToBudget(
  payload: CompactExplorePayload,
): CompactExplorePayload {
  if (compactFits(payload)) {
    return payload;
  }

  let current = payload;
  const withLayout = payload as CompactExplorePayload & { layout?: unknown };
  if (withLayout.layout !== undefined) {
    const { layout: _layout, ...rest } = withLayout;
    current = rest as CompactExplorePayload;
    if (compactFits(current)) {
      return current;
    }
  }

  const degraded = {
    degraded: true as const,
    degradedReason: "budget_capped" as const,
    hint: DEGRADE_HINT,
  };
  const sortedEdges = [...current.edges].sort(byEdgeScoreDesc);

  // Level 2: halve edges by score while keeping every node.
  let edges = sortedEdges;
  while (edges.length > 1) {
    edges = edges.slice(0, Math.floor(edges.length / 2));
    const candidate: CompactExplorePayload = { ...current, edges, ...degraded };
    if (compactFits(candidate)) {
      return candidate;
    }
  }

  // Level 3: trim nodes, remapping the full sorted edge set against the
  // retained indices, then halve again only if the trimmed payload still
  // exceeds the budget.
  for (const nodeCount of [100, 50, 25, 10, 0]) {
    if (nodeCount >= current.nodes.length) continue;
    const nodes = current.nodes.slice(0, nodeCount);
    const indexMap = new Map<number, number>();
    for (let index = 0; index < nodeCount; index += 1) {
      indexMap.set(index, index);
    }
    let keptEdges = remapEdges(sortedEdges, indexMap);
    let candidate: CompactExplorePayload = {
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
