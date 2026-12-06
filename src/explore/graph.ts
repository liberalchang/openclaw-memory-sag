/**
 * Pure-local Explore association graph over Top-64 weighted summaries.
 *
 * Computes document vectors with `w = weight * idf`, L2-normalises them, builds
 * an inverted index truncated to the strongest 101 postings per term, then
 * derives undirected cosine edges while keeping only each node's Top-5 edges.
 * High-DF terms are pruned before vectors (see `docs/explore-scoring-defaults.md`).
 * No I/O, no LLM, no persistence.
 */

export type ExploreSourceKind = "vault" | "library";

export type ExploreTermInput = {
  term: string;
  weight: number;
};

export type ExploreNodeInput = {
  id: string;
  sourceKind: ExploreSourceKind;
  title: string;
  terms: ReadonlyArray<ExploreTermInput>;
};

export type ExploreGraphNode = {
  id: string;
  sourceKind: ExploreSourceKind;
  title: string;
  degree: number;
};

export type ExploreSharedTerm = {
  term: string;
  score: number;
};

export type ExploreEdge = {
  from: string;
  to: string;
  score: number;
  terms: ExploreSharedTerm[];
  /** O-4: `shared_claims` evidence edge or `semantic` fallback (default). */
  edgeKind?: "shared_claims" | "semantic";
  /** O-4: exact shared-claim count for `shared_claims`; 1 otherwise. */
  weight?: number;
};

export type ExploreNeighbor = {
  id: string;
  sourceKind: ExploreSourceKind;
  title: string;
  score: number;
  terms: ExploreSharedTerm[];
};

export type ExploreGraphResult = {
  nodes: ExploreGraphNode[];
  edges: ExploreEdge[];
  neighborsById: Map<string, ExploreNeighbor[]>;
};

export type BuildExploreGraphOptions = {
  minScore?: number;
  maxNeighbors?: number;
  maxTerms?: number;
  postingLimit?: number;
  candidateLimit?: number;
  /**
   * Prune terms whose document frequency exceeds this ratio of the corpus.
   * Defaults to {@link resolveExploreMaxDfRatio} for the corpus size.
   */
  maxDfRatio?: number;
  /** Full-corpus document count when scoring an incremental subset. */
  corpusDocCount?: number;
  /** Full-corpus term document frequencies when scoring an incremental subset. */
  corpusDocumentFrequency?: ReadonlyMap<string, number>;
};

export const EXPLORE_MAX_NEIGHBORS = 5;
export const EXPLORE_MAX_TERMS = 16;
export const EXPLORE_POSTING_LIMIT = 101;
export const EXPLORE_CANDIDATE_LIMIT = 100;
/**
 * Historical baseline (`N <= 100`) and the floor of the scale-adaptive
 * threshold; derivation and bands: `docs/explore-scoring-defaults.md`.
 */
export const EXPLORE_DEFAULT_MIN_SCORE = 0.05;
export const EXPLORE_ADAPTIVE_ANCHOR_DOCS = 100;
export const EXPLORE_ADAPTIVE_SLOPE = 0.08;
export const EXPLORE_ADAPTIVE_MAX_MIN_SCORE = 0.28;

/**
 * Scale-adaptive default edge threshold. The 0.05 baseline, the 0.08 logarithmic
 * slope and the 0.28 ceiling are derived and justified in
 * `docs/explore-scoring-defaults.md`.
 */
export function resolveAdaptiveMinScore(docCount: number): number {
  if (!Number.isFinite(docCount) || docCount <= EXPLORE_ADAPTIVE_ANCHOR_DOCS) {
    return EXPLORE_DEFAULT_MIN_SCORE;
  }
  const raw =
    EXPLORE_DEFAULT_MIN_SCORE +
    EXPLORE_ADAPTIVE_SLOPE * Math.log10(docCount / EXPLORE_ADAPTIVE_ANCHOR_DOCS);
  return Math.min(EXPLORE_ADAPTIVE_MAX_MIN_SCORE, Math.round(raw * 100) / 100);
}

/**
 * Scale-adaptive document-frequency pruning ratio. The bands and their sources
 * are documented in `docs/explore-scoring-defaults.md`; `N < 20` keeps pruning
 * off so tiny corpora and the 0.2.11 baselines are unchanged.
 */
export function resolveExploreMaxDfRatio(docCount: number): number {
  if (!Number.isFinite(docCount) || docCount < 20) {
    return 1;
  }
  if (docCount < 200) {
    return 0.5;
  }
  if (docCount < 2000) {
    return 0.3;
  }
  return 0.15;
}

/** Count the documents in which each term occurs (first occurrence per doc). */
export function collectDocumentFrequency(
  inputs: ReadonlyArray<ExploreNodeInput>,
): Map<string, number> {
  const documentFrequency = new Map<string, number>();
  for (const input of inputs) {
    const seen = new Set<string>();
    for (const term of input.terms) {
      if (!term.term || !finitePositive(term.weight) || seen.has(term.term)) {
        continue;
      }
      seen.add(term.term);
      documentFrequency.set(term.term, (documentFrequency.get(term.term) ?? 0) + 1);
    }
  }
  return documentFrequency;
}

type DocVector = {
  input: ExploreNodeInput;
  weights: Map<string, number>;
};

type PairCandidate = {
  other: number;
  score: number;
};

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSharedTerms(a: ExploreSharedTerm, b: ExploreSharedTerm): number {
  return b.score - a.score || a.term.localeCompare(b.term);
}

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/** `idf = max(1e-6, ln((N - df + 0.5) / (df + 0.5)))` from the Phase 2 design. */
function inverseDocumentFrequency(df: number, docCount: number): number {
  return Math.max(1e-6, Math.log((docCount - df + 0.5) / (df + 0.5)));
}

/**
 * Build the Explore graph. Input order is irrelevant: nodes are returned sorted
 * by `degree DESC, id ASC` and edges are de-duplicated by undirected id pair.
 */
export function buildExploreGraph(
  inputs: ReadonlyArray<ExploreNodeInput>,
  options: BuildExploreGraphOptions = {},
): ExploreGraphResult {
  const minScore = Number.isFinite(options.minScore)
    ? Math.max(0, options.minScore as number)
    : EXPLORE_DEFAULT_MIN_SCORE;
  const maxNeighbors = Math.max(
    1,
    Math.floor(options.maxNeighbors ?? EXPLORE_MAX_NEIGHBORS),
  );
  const maxTerms = Math.max(1, Math.floor(options.maxTerms ?? EXPLORE_MAX_TERMS));
  const postingLimit = Math.max(1, Math.floor(options.postingLimit ?? EXPLORE_POSTING_LIMIT));
  const candidateLimit = Math.max(
    1,
    Math.floor(options.candidateLimit ?? EXPLORE_CANDIDATE_LIMIT),
  );

  const docCount = inputs.length;
  if (docCount === 0) {
    return { nodes: [], edges: [], neighborsById: new Map() };
  }

  const corpusDocCount =
    Number.isFinite(options.corpusDocCount) && (options.corpusDocCount as number) > 0
      ? Math.floor(options.corpusDocCount as number)
      : docCount;
  const maxDfRatio = Number.isFinite(options.maxDfRatio)
    ? Math.max(0, Math.min(1, options.maxDfRatio as number))
    : resolveExploreMaxDfRatio(corpusDocCount);
  const documentFrequency = collectDocumentFrequency(inputs);
  const corpusDocumentFrequency = options.corpusDocumentFrequency;
  const frequencyOf = (term: string): number =>
    corpusDocumentFrequency?.get(term) ?? documentFrequency.get(term) ?? 0;
  const isPruned = (term: string): boolean =>
    frequencyOf(term) / corpusDocCount > maxDfRatio;

  // Drop high-DF generic terms before vectors are built so they cannot dilute
  // L2 norms or crowd the truncated posting lists.
  const docs: DocVector[] = inputs.map((input) => {
    const weights = new Map<string, number>();
    for (const term of input.terms) {
      if (!term.term || !finitePositive(term.weight) || isPruned(term.term)) {
        continue;
      }
      const idf = inverseDocumentFrequency(frequencyOf(term.term), corpusDocCount);
      weights.set(term.term, (weights.get(term.term) ?? 0) + term.weight * idf);
    }
    let sumSquares = 0;
    for (const weight of weights.values()) {
      sumSquares += weight * weight;
    }
    const norm = Math.sqrt(sumSquares);
    if (norm > 0) {
      for (const [term, weight] of weights) {
        weights.set(term, weight / norm);
      }
    } else {
      weights.clear();
    }
    return { input, weights };
  });

  // Inverted index truncated to the strongest postings per term.
  const inverted = new Map<string, Array<{ docIndex: number; weight: number }>>();
  docs.forEach((doc, docIndex) => {
    for (const [term, weight] of doc.weights) {
      const postings = inverted.get(term);
      if (postings) {
        postings.push({ docIndex, weight });
      } else {
        inverted.set(term, [{ docIndex, weight }]);
      }
    }
  });
  for (const postings of inverted.values()) {
    postings.sort(
      (a, b) =>
        b.weight - a.weight ||
        compareIds(docs[a.docIndex]!.input.id, docs[b.docIndex]!.input.id),
    );
    if (postings.length > postingLimit) {
      postings.length = postingLimit;
    }
  }

  // Pass 1: accumulate undirected candidate pair scores only.
  const pairScores = new Map<string, number>();
  const forEachCoPostingPair = (
    visit: (key: string, term: string, left: { docIndex: number; weight: number }, right: { docIndex: number; weight: number }, product: number) => void,
  ): void => {
    for (const [term, postings] of inverted) {
      for (let i = 0; i < postings.length; i += 1) {
        const left = postings[i]!;
        for (let j = i + 1; j < postings.length; j += 1) {
          const right = postings[j]!;
          const product = left.weight * right.weight;
          if (product <= 0) {
            continue;
          }
          const lo = Math.min(left.docIndex, right.docIndex);
          const hi = Math.max(left.docIndex, right.docIndex);
          visit(`${lo}|${hi}`, term, left, right, product);
        }
      }
    }
  };

  forEachCoPostingPair((key, _term, _left, _right, product) => {
    pairScores.set(key, (pairScores.get(key) ?? 0) + product);
  });

  const incident: Array<PairCandidate[]> = docs.map(() => []);
  for (const [key, score] of pairScores) {
    const [loRaw, hiRaw] = key.split("|");
    const lo = Number(loRaw);
    const hi = Number(hiRaw);
    incident[lo]!.push({ other: hi, score });
    incident[hi]!.push({ other: lo, score });
  }

  // Cap each node's candidate list at 100 score-sorted neighbours before
  // materialising shared-term maps (reference implementation's budget).
  const survivors = new Set<string>();
  incident.forEach((candidates, docIndex) => {
    candidates.sort(
      (a, b) =>
        b.score - a.score ||
        compareIds(docs[a.other]!.input.id, docs[b.other]!.input.id),
    );
    for (const candidate of candidates.slice(0, candidateLimit)) {
      const lo = Math.min(docIndex, candidate.other);
      const hi = Math.max(docIndex, candidate.other);
      survivors.add(`${lo}|${hi}`);
    }
  });

  // Pass 2: build shared-term maps only for surviving candidate pairs.
  const pairShared = new Map<string, Map<string, number>>();
  forEachCoPostingPair((key, term, _left, _right, product) => {
    if (!survivors.has(key)) {
      return;
    }
    let shared = pairShared.get(key);
    if (!shared) {
      shared = new Map();
      pairShared.set(key, shared);
    }
    shared.set(term, product);
  });

  // Every node keeps its own Top-5 edges; the undirected union is retained.
  const retained = new Set<string>();
  incident.forEach((candidates, docIndex) => {
    for (const candidate of candidates.slice(0, maxNeighbors)) {
      const lo = Math.min(docIndex, candidate.other);
      const hi = Math.max(docIndex, candidate.other);
      retained.add(`${lo}|${hi}`);
    }
  });

  const edges: ExploreEdge[] = [];
  for (const key of retained) {
    const score = pairScores.get(key) ?? 0;
    if (score < minScore) {
      continue;
    }
    const [loRaw, hiRaw] = key.split("|");
    const lo = Number(loRaw);
    const hi = Number(hiRaw);
    const leftId = docs[lo]!.input.id;
    const rightId = docs[hi]!.input.id;
    const [from, to] = leftId <= rightId ? [leftId, rightId] : [rightId, leftId];

    const sharedEntries = [...(pairShared.get(key) ?? new Map<string, number>())]
      .filter(([, product]) => product > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    // Design §6.3(6): drop substring-redundant terms before the 16-term cap.
    const selected: Array<[string, number]> = [];
    for (const entry of sharedEntries) {
      if (selected.length >= maxTerms) {
        break;
      }
      const candidate = entry[0];
      if (
        selected.some(
          ([kept]) => kept.includes(candidate) || candidate.includes(kept),
        )
      ) {
        continue;
      }
      selected.push(entry);
    }

    let terms: ExploreSharedTerm[];
    if (selected.length === 1 && selected[0]![0].length < 4) {
      // A lone token shorter than 4 characters is not explanatory; keep the edge.
      terms = [];
    } else {
      terms = selected.map(([term, termScore]) => ({ term, score: termScore }));
    }

    edges.push({ from, to, score, terms });
  }
  edges.sort((a, b) => compareIds(a.from, b.from) || compareIds(a.to, b.to));

  const degree = new Map<string, number>();
  for (const input of inputs) {
    degree.set(input.id, degree.get(input.id) ?? 0);
  }
  for (const edge of edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }

  const nodes: ExploreGraphNode[] = inputs
    .map((input) => ({
      id: input.id,
      sourceKind: input.sourceKind,
      title: input.title,
      degree: degree.get(input.id) ?? 0,
    }))
    .sort((a, b) => b.degree - a.degree || compareIds(a.id, b.id));

  const neighborsById = new Map<string, ExploreNeighbor[]>();
  const byId = new Map(inputs.map((input) => [input.id, input]));
  for (const edge of edges) {
    const fromNode = byId.get(edge.from);
    const toNode = byId.get(edge.to);
    if (!fromNode || !toNode) {
      continue;
    }
    const neighbors = neighborsById.get(edge.from) ?? [];
    neighbors.push({
      id: edge.to,
      sourceKind: toNode.sourceKind,
      title: toNode.title,
      score: edge.score,
      terms: edge.terms,
    });
    neighborsById.set(edge.from, neighbors);

    const reverse = neighborsById.get(edge.to) ?? [];
    reverse.push({
      id: edge.from,
      sourceKind: fromNode.sourceKind,
      title: fromNode.title,
      score: edge.score,
      terms: edge.terms,
    });
    neighborsById.set(edge.to, reverse);
  }
  for (const neighbors of neighborsById.values()) {
    neighbors.sort((a, b) => b.score - a.score || compareIds(a.id, b.id));
    if (neighbors.length > maxNeighbors) {
      neighbors.length = maxNeighbors;
    }
  }

  return { nodes, edges, neighborsById };
}

/** Return the Top-5 neighbours for one node, or `[]` when the node is absent. */
export function getExploreNeighbors(
  graph: ExploreGraphResult,
  id: string,
): ExploreNeighbor[] {
  return graph.neighborsById.get(id) ?? [];
}
