import { truncateTitle } from "../feature-budget.js";

export type CommunityNodeInput = {
  id: string;
  title: string;
  terms: ReadonlyArray<{ term: string; weight: number }>;
};

export type CommunityEdgeInput = {
  from: string;
  to: string;
  score: number;
};

export type ExploreCommunity = {
  id: string;
  label: string;
  memberCount: number;
  internalEdges: number;
  degree: number;
  topTerms: Array<{ term: string; weight: number }>;
  representativeId: string;
  memberIds: string[];
};

export type ExploreCommunityEdge = {
  from: string;
  to: string;
  weight: number;
  score: number;
  terms: Array<{ term: string; score: number }>;
};

export type DetectCommunitiesOptions = {
  idPrefix?: string;
  maxCommunities?: number;
  maxTopTerms?: number;
  maxRounds?: number;
};

export type BuildCommunityEdgesOptions = {
  maxEdges?: number;
  maxTerms?: number;
};

const DEFAULT_ID_PREFIX = "cluster:v:";
const DEFAULT_MAX_COMMUNITIES = 200;
const DEFAULT_MAX_TOP_TERMS = 8;
const DEFAULT_MAX_ROUNDS = 15;

/** FNV-1a 32-bit, rendered as 8 lowercase hex characters. */
function hash8(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sumTerms(
  memberIds: ReadonlySet<string>,
  nodesById: ReadonlyMap<string, CommunityNodeInput>,
  maxTopTerms: number,
): Array<{ term: string; weight: number }> {
  const weights = new Map<string, number>();
  for (const id of memberIds) {
    const node = nodesById.get(id);
    if (!node) continue;
    for (const term of node.terms) {
      if (!term.term || !Number.isFinite(term.weight) || term.weight <= 0) continue;
      weights.set(term.term, (weights.get(term.term) ?? 0) + term.weight);
    }
  }
  return [...weights.entries()]
    .map(([term, weight]) => ({ term, weight }))
    .sort((a, b) => b.weight - a.weight || compareText(a.term, b.term))
    .slice(0, maxTopTerms);
}

function labelFor(
  topTerms: ReadonlyArray<{ term: string }>,
  representativeTitle: string,
): string {
  const terms = topTerms.slice(0, 3).map((term) => term.term);
  return truncateTitle(terms.length > 0 ? terms.join(" · ") : representativeTitle);
}

function representativeFor(
  memberIds: ReadonlySet<string>,
  degreeById: ReadonlyMap<string, number>,
): string {
  let best = "";
  let bestDegree = -1;
  for (const id of memberIds) {
    const degree = degreeById.get(id) ?? 0;
    if (degree > bestDegree || (degree === bestDegree && compareText(id, best) < 0)) {
      best = id;
      bestDegree = degree;
    }
  }
  return best;
}

/**
 * Deterministic weighted label propagation. Nodes are visited by id ASC and ties
 * choose the lexicographically smallest label, so the same input always yields the
 * same communities. Isolated nodes share one bucket, and the result is capped at
 * `maxCommunities` by folding the tail into an `other` bucket.
 */
export function detectExploreCommunities(
  nodes: ReadonlyArray<CommunityNodeInput>,
  edges: ReadonlyArray<CommunityEdgeInput>,
  options: DetectCommunitiesOptions = {},
): ExploreCommunity[] {
  const idPrefix = options.idPrefix ?? DEFAULT_ID_PREFIX;
  const maxCommunities = Math.max(1, Math.floor(options.maxCommunities ?? DEFAULT_MAX_COMMUNITIES));
  const maxTopTerms = Math.max(1, Math.floor(options.maxTopTerms ?? DEFAULT_MAX_TOP_TERMS));
  const maxRounds = Math.max(1, Math.floor(options.maxRounds ?? DEFAULT_MAX_ROUNDS));

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const ids = [...nodesById.keys()].sort(compareText);
  const adjacency = new Map<string, Array<{ id: string; weight: number }>>();
  const degreeById = new Map<string, number>();
  const seenEdges = new Set<string>();
  for (const edge of edges) {
    if (edge.from === edge.to || !nodesById.has(edge.from) || !nodesById.has(edge.to)) {
      continue;
    }
    const [from, to] = edge.from <= edge.to ? [edge.from, edge.to] : [edge.to, edge.from];
    const key = `${from}|${to}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    const weight = Number.isFinite(edge.score) && edge.score > 0 ? edge.score : 1e-9;
    const left = adjacency.get(from) ?? [];
    left.push({ id: to, weight });
    adjacency.set(from, left);
    const right = adjacency.get(to) ?? [];
    right.push({ id: from, weight });
    adjacency.set(to, right);
    degreeById.set(from, (degreeById.get(from) ?? 0) + 1);
    degreeById.set(to, (degreeById.get(to) ?? 0) + 1);
  }

  const isolated = ids.filter((id) => (adjacency.get(id)?.length ?? 0) === 0);
  const connectedIds = ids.filter((id) => (adjacency.get(id)?.length ?? 0) > 0);
  const labels = new Map<string, string>(connectedIds.map((id) => [id, id]));

  for (let round = 0; round < maxRounds; round += 1) {
    let changed = false;
    for (const id of connectedIds) {
      const totals = new Map<string, number>();
      for (const neighbor of adjacency.get(id) ?? []) {
        const label = labels.get(neighbor.id)!;
        totals.set(label, (totals.get(label) ?? 0) + neighbor.weight);
      }
      let bestLabel = "";
      let bestWeight = -Infinity;
      for (const [label, weight] of totals) {
        if (weight > bestWeight || (weight === bestWeight && compareText(label, bestLabel) < 0)) {
          bestLabel = label;
          bestWeight = weight;
        }
      }
      if (labels.get(id) !== bestLabel) {
        labels.set(id, bestLabel);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const groups = new Map<string, string[]>();
  for (const id of connectedIds) {
    const label = labels.get(id)!;
    const group = groups.get(label) ?? [];
    group.push(id);
    groups.set(label, group);
  }

  const usedIds = new Set<string>();
  const uniqueId = (base: string): string => {
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let suffix = 2;
    while (usedIds.has(`${base}-${suffix}`)) suffix += 1;
    const id = `${base}-${suffix}`;
    usedIds.add(id);
    return id;
  };

  const communities: ExploreCommunity[] = [];
  for (const memberIds of groups.values()) {
    memberIds.sort(compareText);
    const id = uniqueId(`${idPrefix}${hash8(memberIds.join("|"))}`);
    communities.push({ id, memberIds, ...emptyCommunityFields() });
  }
  if (isolated.length > 0) {
    isolated.sort(compareText);
    communities.push({
      id: uniqueId(`${idPrefix}isolated`),
      memberIds: isolated,
      ...emptyCommunityFields(),
    });
  }

  applyCommunityStats(communities, edges, nodesById, degreeById, maxTopTerms);
  communities.sort(
    (a, b) =>
      b.memberCount - a.memberCount ||
      b.internalEdges - a.internalEdges ||
      b.degree - a.degree ||
      compareText(a.id, b.id),
  );

  return capCommunities(
    communities,
    edges,
    nodesById,
    degreeById,
    idPrefix,
    maxCommunities,
    maxTopTerms,
  );
}

/** Recompute internal edges, cross-community degree, terms, and labels. */
function applyCommunityStats(
  communities: ExploreCommunity[],
  edges: ReadonlyArray<CommunityEdgeInput>,
  nodesById: ReadonlyMap<string, CommunityNodeInput>,
  degreeById: ReadonlyMap<string, number>,
  maxTopTerms: number,
): void {
  const communityOf = new Map<string, string>();
  for (const community of communities) {
    for (const memberId of community.memberIds) {
      communityOf.set(memberId, community.id);
    }
  }
  const internal = new Map<string, number>();
  const externalGroups = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    const fromCommunity = communityOf.get(edge.from);
    const toCommunity = communityOf.get(edge.to);
    if (!fromCommunity || !toCommunity) continue;
    if (fromCommunity === toCommunity) {
      internal.set(fromCommunity, (internal.get(fromCommunity) ?? 0) + 1);
      continue;
    }
    const fromSet = externalGroups.get(fromCommunity) ?? new Set();
    fromSet.add(toCommunity);
    externalGroups.set(fromCommunity, fromSet);
    const toSet = externalGroups.get(toCommunity) ?? new Set();
    toSet.add(fromCommunity);
    externalGroups.set(toCommunity, toSet);
  }
  for (const community of communities) {
    const memberSet = new Set(community.memberIds);
    community.memberCount = community.memberIds.length;
    community.internalEdges = internal.get(community.id) ?? 0;
    community.degree = externalGroups.get(community.id)?.size ?? 0;
    community.topTerms = sumTerms(memberSet, nodesById, maxTopTerms);
    community.representativeId = representativeFor(memberSet, degreeById);
    community.label = labelFor(
      community.topTerms,
      nodesById.get(community.representativeId)?.title ?? "",
    );
  }
}

function emptyCommunityFields(): Pick<
  ExploreCommunity,
  "label" | "memberCount" | "internalEdges" | "degree" | "topTerms" | "representativeId"
> {
  return {
    label: "",
    memberCount: 0,
    internalEdges: 0,
    degree: 0,
    topTerms: [],
    representativeId: "",
  };
}

function capCommunities(
  communities: ExploreCommunity[],
  edges: ReadonlyArray<CommunityEdgeInput>,
  nodesById: ReadonlyMap<string, CommunityNodeInput>,
  degreeById: ReadonlyMap<string, number>,
  idPrefix: string,
  maxCommunities: number,
  maxTopTerms: number,
): ExploreCommunity[] {
  if (communities.length <= maxCommunities) {
    return communities;
  }
  const keepCount = Math.max(0, maxCommunities - 1);
  const keep = communities.slice(0, keepCount);
  const overflow = communities.slice(keepCount);
  const memberIds = overflow.flatMap((community) => community.memberIds);
  const memberSet = new Set(memberIds);
  const existingIds = new Set(communities.map((community) => community.id));
  let otherId = `${idPrefix}other`;
  let suffix = 2;
  while (existingIds.has(otherId)) {
    otherId = `${idPrefix}other-${suffix}`;
    suffix += 1;
  }
  const other: ExploreCommunity = {
    id: otherId,
    label: "",
    memberCount: memberIds.length,
    internalEdges: 0,
    degree: 0,
    topTerms: sumTerms(memberSet, nodesById, maxTopTerms),
    representativeId: representativeFor(memberSet, degreeById),
    memberIds,
  };
  const capped = [...keep, other];
  // Recompute every community's internal edges and cross-community degree against
  // the folded community set, so the overflow bucket counts edges inside itself and
  // kept communities no longer count folded neighbours.
  applyCommunityStats(capped, edges, nodesById, degreeById, maxTopTerms);
  return capped;
}

/**
 * Aggregate stored edges into community-level edges (both endpoints inside one
 * source). `from`/`to` are canonicalized so the pair is stable regardless of input.
 */
export function buildCommunityEdges(
  communities: ReadonlyArray<Pick<ExploreCommunity, "id" | "memberIds">>,
  edges: ReadonlyArray<
    CommunityEdgeInput & { terms?: ReadonlyArray<{ term: string; score: number }> }
  >,
  options: BuildCommunityEdgesOptions = {},
): ExploreCommunityEdge[] {
  const maxEdges = Math.max(0, Math.floor(options.maxEdges ?? 300));
  const maxTerms = Math.max(0, Math.floor(options.maxTerms ?? 4));
  const communityOf = new Map<string, string>();
  for (const community of communities) {
    for (const memberId of community.memberIds) {
      communityOf.set(memberId, community.id);
    }
  }
  const aggregated = new Map<
    string,
    { from: string; to: string; weight: number; scoreSum: number; terms: Map<string, number> }
  >();
  for (const edge of edges) {
    const fromCommunity = communityOf.get(edge.from);
    const toCommunity = communityOf.get(edge.to);
    if (!fromCommunity || !toCommunity || fromCommunity === toCommunity) continue;
    const [from, to] =
      fromCommunity <= toCommunity ? [fromCommunity, toCommunity] : [toCommunity, fromCommunity];
    const key = `${from}|${to}`;
    const entry = aggregated.get(key) ?? {
      from,
      to,
      weight: 0,
      scoreSum: 0,
      terms: new Map<string, number>(),
    };
    entry.weight += 1;
    entry.scoreSum += Number.isFinite(edge.score) ? edge.score : 0;
    for (const term of edge.terms ?? []) {
      if (term.term && Number.isFinite(term.score)) {
        entry.terms.set(term.term, (entry.terms.get(term.term) ?? 0) + term.score);
      }
    }
    aggregated.set(key, entry);
  }
  return [...aggregated.values()]
    .map((entry) => ({
      from: entry.from,
      to: entry.to,
      weight: entry.weight,
      score: entry.weight > 0 ? entry.scoreSum / entry.weight : 0,
      terms: [...entry.terms.entries()]
        .map(([term, score]) => ({ term, score }))
        .sort((a, b) => b.score - a.score || compareText(a.term, b.term))
        .slice(0, maxTerms),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.weight - a.weight ||
        compareText(a.from, b.from) ||
        compareText(a.to, b.to),
    )
    .slice(0, maxEdges);
}

/** Lightweight community-level inverted index between Vault and Library communities. */
export function buildCrossSourceCommunityEdges(
  vaultCommunities: ReadonlyArray<Pick<ExploreCommunity, "id" | "topTerms">>,
  libraryCommunities: ReadonlyArray<Pick<ExploreCommunity, "id" | "topTerms">>,
  maxEdges = 300,
): ExploreCommunityEdge[] {
  const libraryTerms = new Map<
    string,
    Array<{ communityId: string; weight: number; norm: number }>
  >();
  const norms = new Map<string, number>();
  for (const community of libraryCommunities) {
    let norm = 0;
    for (const term of community.topTerms) {
      norm += term.weight * term.weight;
    }
    const root = Math.sqrt(norm);
    norms.set(community.id, root);
    for (const term of community.topTerms) {
      if (!term.term || !Number.isFinite(term.weight) || term.weight <= 0) continue;
      const entries = libraryTerms.get(term.term) ?? [];
      entries.push({ communityId: community.id, weight: term.weight, norm: root });
      libraryTerms.set(term.term, entries);
    }
  }

  const edges: ExploreCommunityEdge[] = [];
  for (const vault of vaultCommunities) {
    let vaultNorm = 0;
    for (const term of vault.topTerms) {
      vaultNorm += term.weight * term.weight;
    }
    vaultNorm = Math.sqrt(vaultNorm);
    if (vaultNorm <= 0) continue;
    const matches = new Map<string, { product: number; terms: Map<string, number> }>();
    for (const term of vault.topTerms) {
      if (!term.term || !Number.isFinite(term.weight) || term.weight <= 0) continue;
      for (const candidate of libraryTerms.get(term.term) ?? []) {
        const entry = matches.get(candidate.communityId) ?? { product: 0, terms: new Map() };
        const product = term.weight * candidate.weight;
        entry.product += product;
        entry.terms.set(term.term, (entry.terms.get(term.term) ?? 0) + product);
        matches.set(candidate.communityId, entry);
      }
    }
    for (const [libraryId, match] of matches) {
      const denominator = vaultNorm * (norms.get(libraryId) ?? 0);
      if (denominator <= 0) continue;
      const score = Math.min(1, match.product / denominator);
      if (score <= 0) continue;
      edges.push({
        from: vault.id,
        to: libraryId,
        weight: 1,
        score,
        terms: [...match.terms.entries()]
          .map(([term, value]) => ({ term, score: value }))
          .sort((a, b) => b.score - a.score || compareText(a.term, b.term))
          .slice(0, 4),
      });
    }
  }
  return edges
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.weight - a.weight ||
        compareText(a.from, b.from) ||
        compareText(a.to, b.to),
    )
    .slice(0, Math.max(0, Math.floor(maxEdges)));
}
